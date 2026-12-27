/**
 * What a run reads, loaded before the first start (roadmap 1e-1): the turn
 * mode, the routing switches, the punctuation pack's phase, the line-up, and
 * the entry of every provider it names (or, until one is stored, of the
 * provider that runs meanwhile). The turn mode is migrated once, its one
 * write, a key the old path never reads (plan 1e-3b-1 ruling 9); the line-up
 * is worked out once when none is stored. A launch that changes nothing
 * writes nothing. After a session preset is applied the same stores read
 * storage again (`reloadSessionStores`).
 */
import { useWordList } from '../lib/words/list';
import { describeCause, reportWarning } from '../lib/diagnostics/report';
import { optionFor } from '../lib/lineup/catalog';
import { RUN_STAGES } from '../lib/lineup/types';
import type { AnyProvider } from '../lib/provider/types';
import { legacyTurnModeKey, migrateTurnMode } from '../lib/session/storedSettings';
import { planFromStores } from '../lib/plan/fromStores';
import { asSonioxRegion } from '../lib/soniox/regions';
import { awaitsKeys, migrateAll } from '../lib/keys/migrate';
import { isMissing, readCredentials } from '../lib/provider/credentials';
import type { Clock } from '../lib/contract/clock';
import { realClock } from '../lib/contract/clock';
import type { AuthContext } from '../lib/run/types';
import { textModelList } from '../lib/textModel/modelList';
import { optimizeAsked, optimizeBlockedBy } from '../lib/textModel/optimizeScope';
import { rememberOptimizeModelIds, TEXT_MODEL_IDS } from '../lib/textModel/optimizeTarget';
import { migrateTextModelSettings } from '../lib/textModel/unit';
import { presentProviders, PROVIDERS } from '../providers/registry';
import { reconcileSonioxVoiceField } from '../providers/soniox/voiceFieldReconcile';
import type { ISettingsService } from '../services/interfaces/ISettingsService';
import { ServiceFactory } from '../services/ServiceFactory';
import useAudioStore from '../stores/audioStore';
import { loadedProvider, useProviderStore } from '../stores/providerStore';
import { useLineUpStore } from '../stores/lineUpStore';
import { useRoutingStore } from '../stores/routingStore';
import { useSegmentationStore } from '../stores/segmentationStore';
import useSettingsStore from '../stores/settingsStore';
import { loadTurnDetection } from '../stores/turnDetectionStore';
import { PUSH_KEY, useTurnModeStore } from '../stores/turnModeStore';
import { storedPushKey } from '../lib/turn/pushKey';
import { currentAuth } from './currentAuth';

/**
 * The loads `loadLineUpProviders` has started and not seen settle, by provider id. An entry appears only when its
 * load ends, so a call made meanwhile still sees it missing: it waits for the load under way instead of starting
 * another, whose values would replace settings written since the first one landed.
 */
const lineUpLoads = new Map<string, { p: AnyProvider; load: Promise<void> }>();

function loadOnce(p: AnyProvider): Promise<void> {
  const under = lineUpLoads.get(p.id);
  if (under) return under.load;
  const started = useProviderStore.getState().load(p).finally(() => {
    if (lineUpLoads.get(p.id)?.load === started) lineUpLoads.delete(p.id);
  });
  lineUpLoads.set(p.id, { p, load: started });
  return started;
}

/**
 * The entry of every provider the line-up names is loaded, and that of the provider that runs while no line-up is
 * stored: each provider of the plan has its settings at hand for the plan, the start and the settings that show
 * them. A provider already loaded, or not offered here, is left alone; one being
 * loaded by an earlier call is waited for, not loaded again. With `keysCanWait`, one held up by a question about the
 * keychain is not waited for: it lands once that is answered.
 */
export async function loadLineUpProviders(offered: readonly AnyProvider[], keysCanWait = false): Promise<void> {
  const { lineUp, unstoredProvider } = useLineUpStore.getState();
  // The provider that runs while no line-up is stored is not always one the line-up shown names.
  const named = lineUp ? RUN_STAGES.map((stage) => optionFor(lineUp, stage)?.host) : [];
  const hosts = new Set<string>([...named, unstoredProvider].filter((id): id is string => typeof id === 'string'));
  const { entries } = useProviderStore.getState();
  await Promise.all(offered.filter((p) => hosts.has(p.id) && !entries[p.id]).map((p) => {
    const held = keysCanWait && awaitsKeys(p);
    const load = loadOnce(p);
    if (!held) return load;
    void load.catch(reportLoadFailure);
    return undefined;
  }));
}

/** How long `prepareSpeechOptimize` waits for one optional text-model provider's entry/keychain load. */
export const OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS = 5_000;
/** Deadline on the run clock for one optimizer model-list wait (never waits past this even if the transport ignores abort). */
export const OPTIMIZE_MODEL_LIST_TIMEOUT_MS = 15_000;

/** Settles `work` immediately when `signal` aborts (an underlying list/load still finishes on its own timer, ignored). */
function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener('abort', onAbort); resolve(undefined); };
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

/** Bounds `work` on `clock` and `signal`, cancelling the deadline timer whenever `work` settles first. */
function boundedOnClock<T>(work: Promise<T>, ms: number, clock: Clock, signal?: AbortSignal): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const finish = (fn: () => void) => {
      cancel();
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => resolve(undefined));
    const cancel = clock.setTimeout(() => finish(() => resolve(undefined)), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
  });
}

/** Bounds one optional provider load on `clock`: resolves either when it settles or when the bound passes. */
function boundedProviderLoad(p: AnyProvider, ms: number, clock: Clock, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      cancel();
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => done();
    const cancel = clock.setTimeout(() => {
      reportWarning('AppSession', `Loading ${p.id} for speech optimization timed out; translations are spoken as they are`, { dedupeKey: `load:optimize-timeout:${p.id}` });
      done();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    loadOnce(p).then(done, (error) => {
      reportWarning('AppSession', `Loading ${p.id} for speech optimization failed: ${describeCause(error)}`, { cause: error, dedupeKey: `load:optimize:${p.id}` });
      done();
    });
  });
}

/**
 * Before a run's shape is frozen (`optimizeSpeechProvider`): loads the chosen provider's entry and credentials (also
 * outside the line-up) and fetches its model list where `Automatic` needs one. A failure is reported and left to
 * bypass optimization; it never blocks Start. Providers held up by a keychain
 * question are not awaited (`loadLineUpProviders` keysCanWait rule), and any other load is bounded on `clock`.
 * `signal` (the start's abort signal) settles the whole wait promptly on Stop/abandon.
 */
export async function prepareSpeechOptimize(auth: AuthContext, clock: Clock = realClock, signal?: AbortSignal): Promise<void> {
  const settings = useSettingsStore.getState();
  const { optimizeSpeechProvider } = settings;
  if (!optimizeAsked(settings) || signal?.aborted) return;
  // A translation that is never optimized needs no text model: nothing to read or wait for.
  const planned = planFromStores();
  if (planned.state === 'ready' && optimizeBlockedBy(planned.plan) !== null) return;
  const offered = presentProviders().filter((p) => p.id === optimizeSpeechProvider);
  await abortable(Promise.all(offered.map(async (p) => {
    if (useProviderStore.getState().entries[p.id]) return;
    if (awaitsKeys(p)) {
      // Keychain-held load: lands when answered, never holds the session start.
      void loadOnce(p).catch(reportLoadFailure);
      return;
    }
    await boundedProviderLoad(p, OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS, clock, signal);
  })), signal);
  if (signal?.aborted) return;
  await abortable(Promise.all(offered.map(async (p) => {
    const service = TEXT_MODEL_IDS[p.id]!;
    if (service === 'compatible') return;
    const entry = useProviderStore.getState().entries[p.id];
    if (!entry) return;
    const settings = migrateTextModelSettings(entry.settings as Record<string, unknown>);
    const model = settings.optimizeModel;
    if (model.typed.trim() !== '' || model.listed !== '') return;
    const read = readCredentials(p, settings, entry.credentials, auth);
    if (isMissing(read)) return;
    try {
      const result = await boundedOnClock(
        textModelList({ service, ...(read.apiKey !== undefined ? { apiKey: read.apiKey } : {}) }, false, clock),
        OPTIMIZE_MODEL_LIST_TIMEOUT_MS,
        clock,
        signal,
      );
      if (signal?.aborted) return;
      if (result?.ok) rememberOptimizeModelIds(p.id, read.apiKey, result.ids);
    } catch (error) {
      reportWarning('AppSession', `Listing text models for speech optimization failed: ${describeCause(error)}`, { cause: error, dedupeKey: `load:optimize-models:${p.id}` });
    }
  })), signal);
}

/** Stops the watch of the line-up a previous `loadSessionStores` started. */
let stopWatchingLineUp: (() => void) | null = null;

/**
 * Keeps `loadLineUpProviders` true as the line-up changes: a choice may name a provider that was never opened.
 * Installed before a launch's first load of them, so no change falls between the two.
 */
function watchLineUpProviders(offered: readonly AnyProvider[]): void {
  stopWatchingLineUp?.();
  stopWatchingLineUp = useLineUpStore.subscribe((now, before) => {
    if (now.lineUp === before.lineUp && now.unstoredProvider === before.unstoredProvider) return;
    void loadLineUpProvidersReported(offered);
  });
}

const reportLoadFailure = (error: unknown) =>
  reportWarning('AppSession', `Loading the line-up's providers failed: ${describeCause(error)}`, { cause: error, dedupeKey: 'load:line-up-providers' });

/** `loadLineUpProviders`, a failure reported under its own name; never rejects. False when it failed. */
async function loadLineUpProvidersReported(offered: readonly AnyProvider[], keysCanWait = false): Promise<boolean> {
  try {
    await loadLineUpProviders(offered, keysCanWait);
    return true;
  } catch (error) {
    reportLoadFailure(error);
    return false;
  }
}

/**
 * The global turn mode, migrated once from the stored provider's slice (1e-3 ruling 3); written only by that migration.
 * The push key comes with it.
 */
export async function loadTurnMode(service: Pick<ISettingsService, 'getSetting'>): Promise<void> {
  const [common, storedProvider, pushKey] = await Promise.all([
    service.getSetting('settings.common.turnMode', ''),
    service.getSetting('settings.common.provider', ''),
    service.getSetting<unknown>(PUSH_KEY, ''),
  ]);
  // The key that holds a turn: read, never written here; one a hold cannot take reads as Space.
  useTurnModeStore.setState({ pushKey: storedPushKey(pushKey) });
  const key = legacyTurnModeKey(storedProvider);
  const legacy = key ? await service.getSetting(key, '') : undefined;
  const { turnMode, write } = migrateTurnMode(common, legacy);
  if (write) useTurnModeStore.getState().setTurnMode(turnMode);
  else useTurnModeStore.setState({ turnMode });
}

export async function loadSessionStores(): Promise<void> {
  const service = ServiceFactory.getSettingsService();
  const offered = presentProviders();
  // Heard from before the first load on: a line-up that changes while the loads below are awaited (the line-up
  // store's own load landing, a choice on the settings page) still gets every provider it names loaded. A load
  // under way is shared with the launch's own below, so no provider is loaded twice.
  watchLineUpProviders(offered);
  // Every service's keys, those nobody opens and those this device does not offer included: none stays in the plain
  // settings. Not waited for: the system may be asking the user to unlock its keychain. A provider's own load waits.
  void migrateAll(PROVIDERS);
  const loads: Array<[string, () => Promise<void>]> = [
    ['word list', () => useWordList.getState().load()],
    ['turn mode', () => loadTurnMode(service)],
    ['turn detection', () => loadTurnDetection(service)],
    ['routing switches', () => useRoutingStore.getState().load()],
    ['punctuation pack', () => useSegmentationStore.getState().refresh()],
    // The line-up says what runs; when none is stored it is worked out from the stored provider (the one
    // migration). Then the entry of every provider it names, without which there is no plan to start: also after
    // a load that failed, which may have named them already (in this launch or an earlier one) and then changes
    // nothing for the watch to hear. The load's own failure is still reported below, once.
    ['line-up', async () => {
      try {
        await useLineUpStore.getState().load();
      } finally {
        await loadLineUpProvidersReported(offered);
      }
    }],
  ];
  await Promise.all(loads.map(async ([what, load]) => {
    try {
      await load();
    } catch (error) {
      reportWarning('AppSession', `Loading the ${what} failed: ${describeCause(error)}`, { cause: error, dedupeKey: `load:${what}` });
    }
  }));
}

/** The providers whose custom voice belongs to an account or a key, checked again after a preset is applied. */
const SONIOX_PROVIDERS = ['soniox', 'kizunaai_soniox'] as const;

/**
 * A session preset was applied: its values are in storage, and every store a run reads reads them again, in the
 * order a launch loads them (spec §5.3.3): the settings store's session fields, the devices, the turn mode and push
 * key, turn detection, the routing switches, the line-up, every loaded provider entry, the entries the new line-up
 * names, the word list. A provider load still under way lands first, unless a question about the keychain holds it up.
 * Each step's failure is reported, and the next step still runs. Then each loaded Soniox provider's custom voice is checked, as after a region change: one recorded
 * under another account or key is replaced. True when every step succeeded and the line-up was read again.
 */
export async function reloadSessionStores(): Promise<boolean> {
  await Promise.allSettled([...lineUpLoads.values()].filter(({ p }) => !awaitsKeys(p)).map(({ load }) => load));
  const service = ServiceFactory.getSettingsService();
  let ok = true;
  const step = async <T>(what: string, read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read();
    } catch (error) {
      ok = false;
      reportWarning('AppSession', `Reading the ${what} again failed: ${describeCause(error)}`, { cause: error, dedupeKey: `reload:${what}` });
      return undefined;
    }
  };
  await step('session settings', () => useSettingsStore.getState().reloadSessionFields());
  await step('devices', () => useAudioStore.getState().refreshDevices({ reread: true }));
  await step('turn mode', () => loadTurnMode(service));
  await step('turn detection', () => loadTurnDetection(service));
  await step('routing switches', () => useRoutingStore.getState().load());
  // A line-up worked out from the local provider's choices (none stored) reads them from its entry: after the entries
  // are read again, not from the previous preset's.
  let entriesRead!: (read: boolean) => void;
  const entries = new Promise<boolean>((resolve) => { entriesRead = resolve; });
  if (await step('line-up', () => useLineUpStore.getState().reload(entries)) !== true) ok = false;
  // A failed read is no entries to work the line-up out from: it keeps what it shows rather than the old preset's.
  const read = await step('provider settings', async () => { await useProviderStore.getState().reload(); return true; });
  entriesRead(read === true);
  if (!await loadLineUpProvidersReported(presentProviders(), true)) ok = false;
  await step('word list', () => useWordList.getState().load());
  for (const id of SONIOX_PROVIDERS) {
    const p = loadedProvider(id);
    const entry = useProviderStore.getState().entries[id];
    if (p && entry) void reconcileSonioxVoiceField(p, asSonioxRegion((entry.settings as { region?: unknown }).region), currentAuth);
  }
  return ok;
}
