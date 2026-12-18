// src/stores/lineUpStore.ts
//
// The line-up: which provider serves each stage. Stored as one value,
// `settings.lineup`, and what a session runs: the plan is composed from it
// (`src/lib/plan/fromStores.ts`). When none is stored it is worked out once
// from today's values and written (the one migration, owner 2026-11-15);
// until then the provider that ran before runs, alone (`unstoredProvider`).
//
// Stored as `{ version: 2, stages }`. Version 1 is still read: it was written
// by a version of the app that stored the provider before the line-up, so a
// version-1 line-up its stored provider does not run is worked out again from
// the provider, once, and written as version 2. A version-2 line-up is used as
// stored. An older version of the app does not accept version 2: it shows its
// own values and leaves the stored line-up alone.
import { useMemo } from 'react';
import { create } from 'zustand';
import { choose as chooseIn, type Choice } from '../lib/plan/choose';
import { caps, hostDefaults, optionFor, runsByItself, belongsTo } from '../lib/lineup/catalog';
import { localStagesOf, type LocalStages } from '../lib/lineup/localStages';
import { lineUpFromToday } from '../lib/lineup/migrate';
import type { LineUp, RunStage, StageName } from '../lib/lineup/types';
import type { AnalyticsEvents } from '../lib/analytics';
import { describeCause, reportWarning } from '../lib/diagnostics/report';
import type { Selections } from '../lib/local-inference/selection/types';
import { choiceInput } from '../lib/plan/choice';
import { presentHosts } from '../lib/plan/present';
import { transcribesAlone } from '../lib/plan/transcribesAlone';
import { selectionFromStored } from '../lib/session/storedSettings';
import { translateSidesOf, withTranslateSides, type SideName } from '../lib/lineup/translateSides';
import { guardAstCrossStage } from '../services/providers/astGuard';
import { persistSetting } from '../services/persistSetting';
import { ServiceFactory } from '../services/ServiceFactory';
import { useModelStore } from './modelStore';
import { useProviderStore } from './providerStore';

export const LINEUP_KEY = 'settings.lineup';
/**
 * The provider an older version of the app opens, and the one that runs until a line-up is stored. Read once, by
 * `load`; written after a choice or a replace has stored its line-up, with the provider that transcribes.
 */
export const PROVIDER_KEY = 'settings.common.provider';

interface StoredLineUp { version: 1 | 2; stages: LineUp }

export interface LineUpStore {
  /**
   * What the settings show: the stored line-up; while none is stored, today's values for the provider that runs
   * (for this device, the local host's defaults until the scan has told today's choices). Null before the load.
   */
  lineUp: LineUp | null;
  /** True once a line-up is in storage (read, migrated, or chosen): it is then what a session runs. */
  stored: boolean;
  /**
   * The provider that runs while no line-up is stored: the stored provider after today's fallback for an id that is
   * retired, unknown or not offered here (the first offered provider). Null before the load, and once a line-up is
   * stored: the line-up then says what runs.
   */
  unstoredProvider: string | null;
  /** True while a run is not idle (the app session's `attach()` keeps it): the line-up, and so what runs, is fixed then. */
  locked: boolean;
  setLocked(locked: boolean): void;
  load(): Promise<void>;
  /**
   * A session preset was applied: the line-up is read again and decided as `load` decides it, as if nothing were
   * stored or run in memory before (a line-up worked out from the stored provider is written, as at a first start).
   * The line-up shown changes once, from the old to the new. Refused (false, nothing changed) during a run or while
   * the setup wizard replaces the line-up. A line-up worked out from the local provider's choices reads them from its
   * entry once `entriesRead` resolves: the entries are read again after the line-up, and until then hold the previous
   * preset's choices; `false` (the read failed) leaves it as it stands. Local work begun by an earlier reload is left
   * unused once a newer reload starts.
   */
  reload(entriesRead?: Promise<unknown>): Promise<boolean>;
  /** Resolves once the choices queued and a migration write under way have settled. */
  saved(): Promise<void>;
  /**
   * Refused (null, nothing written) during a run, or while no line-up is shown. The first choice on a line-up that
   * is shown but not stored yet stores it.
   */
  choose(stage: StageName, providerId: string | null): Promise<Choice | null>;
  /**
   * The setup wizard's whole line-up (Plan 6): the stored notes choice kept, the line-up then stored, so a local
   * migration still waiting on its scan writes nothing over it. False, and nothing kept, during a run (also one
   * that starts before the line-up is shown) or when the write did not land: the line-up of before is then put
   * back, once the run ends when one started on the new line-up meanwhile.
   */
  replace(stages: Pick<LineUp, RunStage>): Promise<boolean>;
  /**
   * Turns Translate off (`true`: the session only transcribes) or back on. Refused (false, nothing written) during a
   * run, or while no line-up is shown, and turning Translate off also when the line-up's transcriber, as it stands
   * when this runs, cannot transcribe alone; otherwise the line-up is stored with the flag, as a choice stores it.
   */
  setTranscriptionOnly(on: boolean): Promise<boolean>;
  /**
   * Turns one side's Translate off or back on (spec 2026-12-12 per-side Translate §4): my side (`speaker`) or the
   * other side's (`participant`). Refused (false, nothing written) during a run, or while no line-up is shown, and
   * turning a side off also when the line-up's transcriber cannot transcribe alone; needs nothing turned on.
   */
  setSideTranslate(side: SideName, on: boolean): Promise<boolean>;
}

const STAGE_NAMES: readonly StageName[] = ['transcription', 'translation', 'speech', 'summarisation'];

function isStoredLineUp(value: unknown): value is StoredLineUp {
  if (!value || typeof value !== 'object') return false;
  const v = value as { version?: unknown; stages?: Record<string, unknown> };
  if ((v.version !== 1 && v.version !== 2) || !v.stages || typeof v.stages !== 'object') return false;
  if (v.stages.transcriptionOnly !== undefined && typeof v.stages.transcriptionOnly !== 'boolean') return false;
  const sides = v.stages.translateBySide as { speaker?: unknown; participant?: unknown } | null | undefined;
  if (sides !== undefined && (!sides || typeof sides !== 'object' || typeof sides.speaker !== 'boolean' || typeof sides.participant !== 'boolean')) return false;
  // Every run stage names a provider this build knows (the notes stage is not in the catalog yet).
  return STAGE_NAMES.every((s) => v.stages![s] === null || (typeof v.stages![s] === 'string' && (s === 'summarisation' || caps(v.stages![s] as string) !== undefined)));
}

async function write(lineUp: LineUp): Promise<boolean> {
  return persistSetting(LINEUP_KEY, { version: 2, stages: lineUp } satisfies StoredLineUp);
}

/**
 * After a choice or a replace has stored its line-up: the provider that transcribes is written beside it, so that an
 * older version of the app, which reads no version-2 line-up, opens that provider. Never written at launch: a
 * line-up worked out from the stored provider says nothing new about it. A write that does not land is reported by
 * `persistSetting` and changes nothing here: this version reads the line-up.
 */
async function writeProvider(lineUp: LineUp): Promise<void> {
  const host = lineUp.transcription === null ? undefined : caps(lineUp.transcription)?.host;
  if (host !== undefined) await persistSetting(PROVIDER_KEY, host);
}

/** The provider today's values name: the stored one when it is offered here, the default managed one for a retired managed id, else the first offered; null when none is offered. */
function providerFromToday(stored: unknown): string | null {
  // Only a provider that serves every stage by itself: the retired OpenAI Compatible's stored id is now a text model's.
  const offered = presentHosts().filter((p) => runsByItself(p.id));
  // The pickers list the native engine above the WASM/WebGPU one, but whether the native engine runs on this machine is
  // answered later, over IPC: a fallback to it could store a line-up that never starts. The WASM/WebGPU engine runs
  // wherever it is offered, so it takes the native engine's place in this list; the line-up notice offers the move later.
  const ids = offered.map((p) => p.id);
  const native = ids.indexOf('local_native');
  const wasm = ids.indexOf('local_inference');
  if (native !== -1 && wasm > native) [ids[native], ids[wasm]] = [ids[wasm], ids[native]];
  return selectionFromStored(stored, ids, offered.find((p) => p.kind === 'managed')?.id ?? null)?.id ?? null;
}

/** What the settings show for a provider while no line-up is stored. */
function shownFor(provider: string): LineUp {
  return provider === 'local_inference' ? { ...hostDefaults('local_inference'), summarisation: null } : lineUpFromToday({ provider, local: null });
}

/**
 * What today's local choices resolve to, Bing and Edge included, in both directions of the current pair, as a
 * session resolves them (with the AST guard). One line-up serves both directions: where either direction uses
 * Bing or Edge today, the line-up keeps them, so both directions go on working (owner, 2026-11-15).
 */
function todayLocal(): { translation: string | null; tts: string | null } {
  const entry = useProviderStore.getState().entries.local_inference;
  const selections = ((entry?.settings as { selections?: Selections } | undefined)?.selections) ?? {};
  const pair = entry?.pair ?? { source: '', target: '' };
  const direction = (src: string, tgt: string) => {
    const resolve = (masked: Selections) => useModelStore.getState().resolve(src, tgt, masked);
    return guardAstCrossStage(src, tgt, selections, resolve(selections), resolve);
  };
  const results = [direction(pair.source, pair.target), direction(pair.target, pair.source)];
  const either = (pick: (r: (typeof results)[number]) => string | null | undefined, cloud: string) =>
    results.some((r) => pick(r) === cloud) ? cloud : (pick(results[0]) ?? null);
  return {
    translation: either((r) => r.translation?.modelId, 'bing-translator'),
    tts: either((r) => r.tts?.modelId, 'edge-tts'),
  };
}

/**
 * The line-up today's local choices make (`lineUpFromToday`), once the scan of downloaded models has ended; null
 * after a failed scan, which reports no downloaded model: worked out then, every local choice would read as Bing and
 * Edge. Today's choices are read from the local provider's own settings and pair: its entry is loaded first.
 */
async function localLineUpFromToday(provider: string): Promise<LineUp | null> {
  await useModelStore.getState().initialize();
  if (!useModelStore.getState().initialized) return null;
  const local = presentHosts().find((p) => p.id === provider);
  if (local && !useProviderStore.getState().entries[provider]) await useProviderStore.getState().load(local);
  return lineUpFromToday({ provider, local: todayLocal() });
}

/** The stored line-up and the stored provider, as `load` and `reload` read them. */
function readStored(): Promise<[unknown, unknown]> {
  const service = ServiceFactory.getSettingsService();
  return Promise.all([service.getSetting<unknown>(LINEUP_KEY, null), service.getSetting<unknown>(PROVIDER_KEY, '')]);
}

/** Replaces in progress (the setup wizard's Finish): the local migration writes nothing while one runs. */
let replacing = 0;
/** The local migration's write while it is in flight: a replace waits for it, so its own write lands last. */
let migrationWrite: Promise<boolean> | null = null;
/** Counts the line-up reloads begun: work worked out for an earlier one lands nothing and shows nothing. */
let derivationGeneration = 0;
/** Counts the choices and switches a user made: a reload that read before one lands nothing over it. */
let edits = 0;

export const useLineUpStore = create<LineUpStore>()((set, get) => {
  /** A line-up stored, being replaced, or another provider that came to run: what was worked out for `provider` is left unused. */
  const superseded = (provider: string) => get().stored || replacing > 0 || get().unstoredProvider !== provider;
  /**
   * The one migration's write, of the line-up worked out for `provider`. A line-up stored meanwhile (the setup
   * wizard) stands: none is written over it, and one stored while this write is in flight is not replaced in
   * memory either (the wizard waits for this write, so its own lands last in storage). The same for another
   * provider that came to run meanwhile (`runUnstored`): the line-up was worked out for a provider that no longer
   * runs, and what runs now is left as it is.
   */
  const migrate = async (provider: string, lineUp: LineUp, generation = derivationGeneration): Promise<void> => {
    if (generation !== derivationGeneration || superseded(provider)) return;
    migrationWrite = write(lineUp);
    const landed = await migrationWrite;
    migrationWrite = null;
    if (generation !== derivationGeneration || superseded(provider)) return;
    // A run that locked the store during the write froze what is shown: it is shown once the run ends, if still
    // current. What was written stays in storage, and the next load reads it.
    // Not awaited: the launch's loading must not wait for a run.
    whenUnlocked(() => {
      if (generation === derivationGeneration && !superseded(provider)) set(landed ? { lineUp, stored: true, unstoredProvider: null } : { lineUp, stored: false });
    });
  };
  /**
   * Runs `apply` once the store is not locked: at once when it is not, otherwise on the first unlock, which also
   * ends the wait. A run froze what is shown and stored, so a result worked out during it waits for it to end.
   */
  const whenUnlocked = (apply: () => void): void => {
    if (!get().locked) { apply(); return; }
    const unsubscribe = useLineUpStore.subscribe((state) => {
      if (state.locked) return;
      unsubscribe();
      apply();
    });
  };
  /**
   * The local provider's line-up from today's choices, worked out once the scan has ended and then `use`d; nothing
   * after a failed scan, so the next start tries again. A scan or a local entry's load that fails is reported, and
   * changes nothing.
   */
  const workOutLocal = (provider: string, use: (lineUp: LineUp) => Promise<void> | void, entriesRead: Promise<unknown> | undefined, generation: number): void => {
    void (async () => {
      // Entries that could not be read are the previous preset's: nothing is worked out from them.
      if (entriesRead && (await entriesRead) === false) return;
      if (generation !== derivationGeneration) return;
      const lineUp = await localLineUpFromToday(provider);
      if (lineUp && generation === derivationGeneration) await use(lineUp);
    })().catch((error: unknown) => {
      reportWarning('LineUpStore', `Working out the line-up of this device failed: ${describeCause(error)}`, { cause: error, dedupeKey: 'line-up:local-migration' });
    });
  };
  /**
   * What a read of the stored line-up and provider decides, with nothing stored or run in memory before it: the
   * stored line-up, or the one worked out from the stored provider (the one migration). `load` and `reload` both;
   * `entriesRead` as `reload` takes it.
   */
  const decide = async (value: unknown, storedProvider: unknown, entriesRead?: Promise<unknown>, generation = derivationGeneration): Promise<void> => {
    const provider = providerFromToday(storedProvider);
    if (isStoredLineUp(value)) {
      // Version 2 is used as stored, whatever the stored provider says: a line-up that cannot run here is still the
      // user's, to be changed on the line-up page. Version 1 was written after its provider, so a save cut short by
      // a restart (or a provider changed in an older version of the app) leaves an older line-up beside a newer
      // provider: a line-up that provider does not run is worked out again from it, as on the first start.
      if (value.version === 2 || !provider || belongsTo(value.stages, provider)) {
        set({ lineUp: value.stages, stored: true, unstoredProvider: null });
        return;
      }
    } else if (value !== null && value !== undefined) {
      if (!provider) return;
      // Stored, but not a line-up this build can read (another version, a provider it does not know): shown as
      // today's values, never overwritten by the migration; a session runs today's provider. For this device,
      // today's values are its own choices, known after the scan: until then the local host's defaults are shown,
      // and after it what the migration would store is shown and runs, never written (a failed scan leaves the
      // defaults).
      set({ lineUp: shownFor(provider), stored: false, unstoredProvider: provider });
      if (provider === 'local_inference') {
        workOutLocal(provider, (lineUp) => {
          // What runs may have changed during the waits: as `migrate`, only for the provider this started for. A run
          // froze the line-up shown: the result waits, once, for the run to end, and is checked again then.
          whenUnlocked(() => { if (generation === derivationGeneration && !superseded(provider)) set({ lineUp, stored: false }); });
        }, entriesRead, generation);
      }
      return;
    }
    if (!provider) return;
    // A provider the catalog does not hold (a development build's fake) has no line-up to store: it runs as it
    // is, and the settings show what they showed before.
    if (!caps(provider)) {
      set({ lineUp: shownFor(provider), stored: false, unstoredProvider: provider });
      return;
    }
    // The line-up shown stays until the one worked out replaces it.
    set({ stored: false, unstoredProvider: provider });
    if (provider !== 'local_inference') {
      await migrate(provider, lineUpFromToday({ provider, local: null }));
      return;
    }
    // The local provider: what today's automatic choices pick is known only after the scan of downloaded
    // models. Until then the settings show the local host's defaults and a session resolves as today.
    set({ lineUp: shownFor(provider), stored: false });
    // A failed scan writes nothing: worked out then, every local choice would read as Bing and Edge for good. What
    // runs may have changed during the waits: `migrate` writes only for the provider this started for.
    // A run holding the lock waits it out: `migrate` checks again, then.
    workOutLocal(provider, (lineUp) => whenUnlocked(() => { if (generation === derivationGeneration) void migrate(provider, lineUp, generation); }), entriesRead, generation);
  };
  return {
  lineUp: null,
  stored: false,
  unstoredProvider: null,
  locked: false,
  setLocked(locked) {
    // Called on every runner state change: an unchanged value notifies no one.
    if (get().locked === locked) return;
    set({ locked });
  },

  async load() {
    const [value, storedProvider] = await readStored();
    // The wizard stored a line-up while this was reading: what it read is older, and changes nothing.
    if (get().stored || replacing > 0) return;
    // A provider the page already runs in memory (the development preview's) stays: nothing stored is applied over
    // it, and nothing is written.
    const already = get().unstoredProvider;
    if (already !== null) {
      if (!get().lineUp) set({ lineUp: shownFor(already) });
      return;
    }
    await decide(value, storedProvider);
  },

  async reload(entriesRead) {
    if (get().locked || replacing > 0) return false;
    // Older local work is left unused from here on: its choices are not this preset's.
    const generation = ++derivationGeneration;
    const readAt = edits;
    const [value, storedProvider] = await readStored();
    // A run that started, a replace that began, or a choice or switch the user made while this read: what is shown
    // and stored now is theirs, and the line-up stays as it stands.
    if (get().locked || replacing > 0 || edits !== readAt) return false;
    await decide(value, storedProvider, entriesRead, generation);
    return true;
  },

  async saved() {
    // A choice queued, or a migration that started writing, while this waits is waited for too.
    while (pending || migrationWrite) await Promise.all([pending, migrationWrite]);
  },

  async replace(stages) {
    if (get().locked) return false;
    // Claimed at once, before any wait: a migration whose scan ends from here on writes nothing, and one already
    // writing is waited for, so this write lands last in storage.
    edits += 1;
    replacing += 1;
    try {
      if (migrationWrite) await migrationWrite;
      const value = await ServiceFactory.getSettingsService().getSetting<unknown>(LINEUP_KEY, null);
      // A run that started during the waits above froze the line-up as it stood: nothing is shown or written over it.
      if (get().locked) return false;
      const summarisation = isStoredLineUp(value) ? value.stages.summarisation : get().lineUp?.summarisation ?? null;
      const lineUp: LineUp = { ...stages, summarisation, transcriptionOnly: false };
      const before = { lineUp: get().lineUp, stored: get().stored, unstoredProvider: get().unstoredProvider };
      set({ lineUp, stored: true, unstoredProvider: null });
      if (await write(lineUp)) {
        await writeProvider(lineUp);
        return true;
      }
      // Not stored: the line-up of before is put back, so what is shown is what is kept. A run that started
      // meanwhile froze the new line-up and locks it: it stays what the run started with until the run ends.
      const undo = () => {
        if (get().lineUp !== lineUp) return;
        set(before);
      };
      if (!get().locked) undo();
      else {
        const off = useLineUpStore.subscribe((s) => { if (!s.locked) { off(); undo(); } });
      }
      return false;
    } finally {
      replacing -= 1;
    }
  },

  setTranscriptionOnly(on) {
    return serialised(() => setTranscriptionOnlyNow(on));
  },

  setSideTranslate(side, on) {
    return serialised(() => setSideTranslateNow(side, on));
  },

  choose(stage, providerId) {
    // One choice at a time: a second waits for the first's save, so each undo puts back what it replaced. With
    // none pending, a choice shows at once.
    const now = () => chooseNow(stage, providerId);
    const next = pending ? pending.then(now) : now();
    const settled = next.then(() => undefined, () => undefined);
    pending = settled;
    void settled.then(() => { if (pending === settled) pending = null; });
    return next;
  },
  };
});

/** The choices still being saved, settled: a new choice waits for them. */
let pending: Promise<void> | null = null;

/**
 * Shows `next` before its save, as a choice is: a run starting while the line-up is being written runs the new one,
 * and a line-up shown but not stored yet is stored by this. When the save fails the write is undone, so what is shown
 * is what is kept (a run that started meanwhile freezes the new line-up until it ends). True when it was stored.
 */
async function showThenStore(before: Pick<LineUpStore, 'lineUp' | 'stored' | 'unstoredProvider'>, next: LineUp): Promise<boolean> {
  const { getState: get, setState: set } = useLineUpStore;
  edits += 1;
  set({ lineUp: next, stored: true, unstoredProvider: null });
  if (await write(next)) {
    await writeProvider(next);
    return true;
  }
  const undo = () => {
    if (get().lineUp !== next) return;
    set({ lineUp: before.lineUp, stored: before.stored, unstoredProvider: before.unstoredProvider });
  };
  if (!get().locked) undo();
  else {
    const off = useLineUpStore.subscribe((s) => { if (!s.locked) { off(); undo(); } });
  }
  return false;
}

async function chooseNow(stage: StageName, providerId: string | null): Promise<Choice | null> {
  const { getState: get } = useLineUpStore;
  const { lineUp, stored, unstoredProvider } = get();
  if (get().locked || !lineUp) return null;
  const choice = chooseIn(lineUp, stage, providerId, choiceInput(presentHosts(), useProviderStore.getState().entries));
  return (await showThenStore({ lineUp, stored, unstoredProvider }, choice.lineUp)) ? choice : null;
}

/** Serialised with the choices: one write at a time, so each undo puts back what it replaced. */
function serialised<T>(write: () => Promise<T>): Promise<T> {
  const next = pending ? pending.then(write) : write();
  const settled = next.then(() => undefined, () => undefined);
  pending = settled;
  void settled.then(() => { if (pending === settled) pending = null; });
  return next;
}

/** Turning a side's Translate off: the transcriber now must transcribe alone (turning it on needs nothing). */
function canTurnOff(off: boolean): boolean {
  if (!off) return true;
  const { getState: get } = useLineUpStore;
  // The Translate switch checked the transcriber it showed, but a choice queued ahead of this one may have changed
  // it: turning Translate off is checked again by the switch's own rule, against the transcriber now.
  const transcriberId = stageProviderIn(get(), 'transcription');
  const transcriber = transcriberId === null ? undefined : presentHosts().find((p) => p.id === transcriberId);
  return !!transcriber && transcribesAlone(transcriber);
}

async function setTranscriptionOnlyNow(on: boolean): Promise<boolean> {
  const { getState: get } = useLineUpStore;
  const { lineUp, stored, unstoredProvider } = get();
  if (get().locked || !lineUp) return false;
  if (!canTurnOff(on)) return false;
  return showThenStore({ lineUp, stored, unstoredProvider }, withTranslateSides(lineUp, { speaker: !on, participant: !on }));
}

async function setSideTranslateNow(side: SideName, on: boolean): Promise<boolean> {
  const { getState: get } = useLineUpStore;
  const { lineUp, stored, unstoredProvider } = get();
  if (get().locked || !lineUp) return false;
  if (!canTurnOff(!on)) return false;
  const sides = { ...translateSidesOf(lineUp), [side]: on };
  return showThenStore({ lineUp, stored, unstoredProvider }, withTranslateSides(lineUp, sides));
}

/**
 * For the development preview and its picker only: `providerId` runs alone with no line-up stored, in memory, as a
 * launch leaves a provider whose line-up is not written yet (the only way to run a provider the catalog does not
 * hold). A pick also writes the provider an older version of the app opens. The stored line-up is never touched: the
 * next launch runs it again when there is one. Refused (false) during a run.
 */
export function runUnstored(providerId: string, how: 'load' | 'pick' = 'load'): boolean {
  if (useLineUpStore.getState().locked) return false;
  useLineUpStore.setState({ lineUp: shownFor(providerId), stored: false, unstoredProvider: providerId });
  if (how === 'pick') void persistSetting(PROVIDER_KEY, providerId);
  return true;
}

/**
 * The id of the provider that serves `stage` as a line-up store state stands, by the catalog alone, so it is known
 * before that provider's entry has loaded and when the composer refuses the line-up: the host of the stored
 * line-up's option for the stage; while none is stored, the provider that runs meanwhile. Null before the load, and
 * for a stage the stored line-up leaves out. A surface that needs what the provider can do reads the plan instead.
 */
export function stageProviderIn(s: Pick<LineUpStore, 'lineUp' | 'stored' | 'unstoredProvider'>, stage: RunStage): string | null {
  if (!s.stored) return s.unstoredProvider;
  return (s.lineUp && optionFor(s.lineUp, stage)?.host) ?? null;
}

/**
 * The line-up that runs as the store stands, and whether it names the stages of the run (`stored`): the stored one;
 * before one is stored, the one the settings show where this device runs, which the plan is composed from
 * (`planFromStores`). While another provider runs alone with no line-up stored, `stored` is false: the line-up shown
 * names nothing about the run.
 */
export function lineUpThatRuns(): { lineUp: LineUp | null; stored: boolean } {
  return lineUpThatRunsIn(useLineUpStore.getState());
}

/** `lineUpThatRuns` as a line-up store state stands. */
function lineUpThatRunsIn(s: Pick<LineUpStore, 'lineUp' | 'stored' | 'unstoredProvider'>): { lineUp: LineUp | null; stored: boolean } {
  const { lineUp, stored, unstoredProvider } = s;
  return { lineUp, stored: stored || (unstoredProvider === 'local_inference' && lineUp !== null) };
}

/** `stageProviderIn` over the store as it stands. */
export function stageProviderId(stage: RunStage): string | null {
  return stageProviderIn(useLineUpStore.getState(), stage);
}

/** The line-up asks for transcription only (owner, 2026-12-08): a component re-renders when it changes. */
export function useTranscriptionOnly(): boolean {
  return useLineUpStore((s) => s.lineUp?.transcriptionOnly === true);
}

/** Whether one side translates, from the stored line-up (spec 2026-12-12 per-side Translate). */
export function useTranslateSide(side: SideName): boolean {
  return useLineUpStore((s) => translateSidesOf(s.lineUp)[side]);
}

/** `stageProviderId` for a component: it re-renders when the answer changes. */
export function useStageProviderId(stage: RunStage): string | null {
  return useLineUpStore((s) => stageProviderIn(s, stage));
}

/** The same, for a component: it re-renders when the line-up that runs changes. */
export function useStoredLocalStages(): LocalStages | null {
  const lineUp = useLineUpStore((s) => s.lineUp);
  const runs = useLineUpStore((s) => lineUpThatRunsIn(s).stored);
  return useMemo(() => (runs ? localStagesOf(lineUp) : null), [lineUp, runs]);
}

/**
 * The local stages of the line-up that runs (`lineUpThatRuns`), so a local surface resolves the stages the session
 * will: the stored line-up's, or before one is stored the shown one's where this device runs. Null while that
 * line-up names nothing about the run (another provider runs alone) or gives this provider no stage. The name is
 * older than the unstored line-up's running.
 */
export function storedLocalStages(): LocalStages | null {
  const { lineUp, stored } = lineUpThatRuns();
  return stored ? localStagesOf(lineUp) : null;
}

/** The analytics event for a choice, sent by the screen that made it: provider ids per stage, never content. */
export function lineUpChangedEvent(stage: StageName, before: LineUp, choice: Choice): AnalyticsEvents['lineup_changed'] {
  return { stage, from: before[stage], to: choice.lineUp[stage], moved: choice.moved, during_session: false };
}
