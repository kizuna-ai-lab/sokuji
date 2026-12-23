/**
 * One store for every provider in the new registry: its settings, its
 * credentials, loaded and saved generically from its definition (spec:
 * "Settings belong to the provider", "Credentials are not settings",
 * "Languages are two functions"). Values persist under today's
 * `settings.<key>.<field>` keys; the language pair persists once, for every
 * provider, under `settings.common.sourceLanguage/targetLanguage`.
 */
import { create } from 'zustand';
import type { LegName } from '../lib/conversation/types';
import type { RunStage } from '../lib/lineup/types';
import { describeCause, reportError } from '../lib/diagnostics/report';
import { isMissing, readCredentials } from '../lib/provider/credentials';
import { normalizePair } from '../lib/provider/languages';
import type { AnyProvider, CredentialValues, Readiness } from '../lib/provider/types';
import type { AuthContext, LanguagePair, ModelOption } from '../lib/run/types';
import { capabilitiesAlone } from '../lib/plan/wholeUnit';
import { languageContext, type Speaking, type SpeechInputs } from '../lib/session/shape';
import { namingProvider } from '../lib/session/codes';
import { migratePlace, removeOldValues } from '../lib/keys/migrate';
import { keyRef, placeOf, type KeyEntry } from '../lib/keys/types';
import { persistSetting } from '../services/persistSetting';
import type { GetSettingOptions } from '../services/interfaces/ISettingsService';
import { ServiceFactory } from '../services/ServiceFactory';
import { vaultBackend } from '../services/vault/backend';
import { changeVault, entryOf, landVault, loadRef, loadVault, readRefsAgain, setRef, showRefs, useKeyStore, type KeyStoreState } from './keyStore';
import { localModels } from './localModels';
import { nativeModels } from './nativeModels';

/** One provider's saved state. */
export interface ProviderEntry {
  /** The provider's `S`; generic code never looks inside. */
  settings: unknown;
  /** Every key in `credentials.keys`; '' where nothing is saved. */
  credentials: CredentialValues;
  /** The pair the surfaces show and a run starts: the global intent, within what this provider offers in the store's language context. */
  pair: LanguagePair;
}

export type { Readiness } from '../lib/provider/types';

export const UNKNOWN: Readiness = { state: 'unknown' };

export const NO_MODELS: readonly ModelOption[] = Object.freeze([]);

/** What a readiness check reads: the live entry's by default, or a run's frozen shape. */
export interface ReadinessInputs {
  settings: unknown;
  credentials: Readonly<Record<string, string>>;
  pair: LanguagePair;
  /** The legs a run would open, speaker first. */
  legs: readonly LegName[];
  /** The stages the provider serves in the plan, when another provider serves the rest (`CheckContext.stages`). Absent: all it can serve. */
  stages?: readonly RunStage[];
  /** The stages it serves in each leg, when the legs run different plans (`CheckContext.legStages`). Absent: one plan for every leg. */
  legStages?: Readonly<Partial<Record<LegName, readonly RunStage[]>>>;
}

export interface ProviderStore {
  /** Loaded providers, by id; a provider is absent until `load` resolves. */
  entries: Readonly<Record<string, ProviderEntry>>;
  /** One readiness per provider, by id; absent means unknown. */
  readiness: Readonly<Record<string, Readiness>>;
  /** The models the latest ready answer found, per provider (F2; choice 3): kept while a re-check runs and through a check that threw, so a model list does not empty on every edit or while offline; emptied when the provider said no or the credentials are missing. */
  models: Readonly<Record<string, readonly ModelOption[]>>;
  /** The pair the user picked, for every provider: undefined until storage is read, null when nothing was ever picked. Only `setPair` changes it. */
  intent: LanguagePair | null | undefined;
  /**
   * Reads `p`'s entry from storage, once: an entry already there stays. A load whose reads began before the latest
   * `reload` reads again before it lands, so it never lands values from before a session preset was applied.
   */
  load(p: AnyProvider): Promise<void>;
  /**
   * A session preset was applied: every loaded entry reads its settings and the global pair again, as `load` reads
   * them, after every load still under way has landed. Each takes the key the preset names, with its settings in one step, shows the
   * pair derived from the stored one, and forgets its readiness; a write of the keys read that did not land is not
   * written again by a later `flush`. Nothing is written.
   */
  reload(): Promise<void>;
  updateSettings(p: AnyProvider, patch: Readonly<Record<string, unknown>>): void;
  /**
   * Makes `change`, which has another key be in use (or changes the one in use), with the settings that go with that key:
   * `p`'s entry never shows one without the other. The settings are written as `updateSettings` writes them.
   */
  changeWithKey(p: AnyProvider, patch: Readonly<Record<string, unknown>>, change: () => void): void;
  setCredential(p: AnyProvider, key: string, value: string): void;
  setPair(p: AnyProvider, pair: LanguagePair): void;
  /**
   * Writes again every value whose last write did not land, then waits for
   * every write started so far, those included. True when nothing it answers
   * for is left unsaved. With `p`, only `p`'s own settings are written again
   * and answered for, and so are the global pair keys (every provider reads
   * them); with `fields` too, only those of `p`'s fields (`PAIR_FIELDS` for
   * its pair, which are the global pair keys). A value this caller did not
   * write is not its to fail on.
   */
  flush(p?: AnyProvider, fields?: readonly string[]): Promise<boolean>;
  /**
   * Runs the provider's `check` on the live entry (with the store's `legs`),
   * or on a run's shape (`from`), and records the answer. A run's check
   * returns its own answer even when a newer check began meanwhile; that one
   * only keeps it out of the store. A check its `signal` cancelled answers
   * unknown and reports nothing.
   */
  refreshReadiness(p: AnyProvider, auth: AuthContext, from?: ReadinessInputs, signal?: AbortSignal): Promise<Readiness>;
  /**
   * The pair a provider's check is asked about: the transcriber's when another provider transcribes in the plan,
   * otherwise its own entry's. Undefined while it is not loaded. What a surface resolves against to agree with the check.
   */
  checkedPair(id: string): LanguagePair | undefined;
  /** Forgets `p`'s readiness — a sign-in flip, for a managed provider: it is unknown, and a check still in flight no longer counts. The last ready answer, kept with its inputs, stays: a check for exactly those inputs is served from it. */
  forgetReadiness(p: Pick<AnyProvider, 'id'>): void;
  /** The legs a start would open now, speaker first (appShape's `watchLegsFromStores` keeps them); the speaker alone until then. */
  legs: readonly LegName[];
  /** Other legs change what a check that reads them answers (`checkReadsDirection`): that provider's readiness is forgotten, and each pair derived again from the intent for the new language context. The same legs change nothing. */
  setLegs(legs: readonly LegName[]): void;
  /** Whether a run would speak besides its legs (appShape's `watchSpeechFromStores` keeps it): with the legs, each provider's language context (Stage 2 Volcengine AST2, choice 1). Nothing speaks until it is kept. */
  speech: SpeechInputs;
  /** Every loaded entry's pair is derived again from the intent, nothing written; a provider whose pair moved forgets its readiness when its check reads the pair. The same inputs change nothing. */
  setSpeech(inputs: SpeechInputs): void;
  /**
   * Whether each provider of the plan a start would run speaks, by id (appShape's `watchSpeechFromStores` keeps
   * them): the speech unit's rules for the provider that serves the speech stage, never for a provider another
   * one's voice reads. A provider's language context is whether that provider would speak, so one that only
   * transcribes and translates shows its text offer. A provider that is absent answers with its own rules.
   */
  speakers: Readonly<Record<string, Speaking>>;
  /** Every loaded entry's pair is derived again for the new speakers, nothing written. The same rules change nothing. */
  setSpeakers(speakers: Readonly<Record<string, Speaking>>): void;
  /**
   * The stages each provider serves in the plan a start would run, by id, for the providers that serve only a
   * part of it (the readiness driver keeps them); a provider that is absent serves every stage it can. A live
   * check is told them, and a kept answer is keyed on them.
   */
  stages: Readonly<Record<string, readonly RunStage[]>>;
  /** A provider whose stages changed forgets its readiness, as after an edit: a check that reads them answered about the others. The same stages change nothing. */
  setStages(stages: Readonly<Record<string, readonly RunStage[]>>): void;
  /**
   * The stages each provider serves in each leg of the plans a start would run, by id, while the legs run different
   * plans (a Both run where one side only transcribes, spec 2026-12-12 per-side Translate §7.3); a provider that is
   * absent runs one plan for every leg. A live check is told them, and a kept answer is keyed on them.
   */
  legStages: Readonly<Record<string, Readonly<Partial<Record<LegName, readonly RunStage[]>>>>>;
  /** As `setStages`: a provider whose per-leg stages changed forgets its readiness; the same ones change nothing. */
  setLegStages(legStages: Readonly<Record<string, Readonly<Partial<Record<LegName, readonly RunStage[]>>>>>): void;
}

/** The legs in the order a key of per-leg stages lists them. */
const LEG_ORDER: readonly LegName[] = ['speaker', 'participant'];

const SOURCE = 'sourceLanguage';
const TARGET = 'targetLanguage';
/** The pair persists once, for every provider (spec "Unified language codes" §5). */
export const PAIR_KEYS = { source: 'settings.common.sourceLanguage', target: 'settings.common.targetLanguage' } as const;
/** The fields a pair is stored under, for a caller that flushes what it wrote: `flush(p, PAIR_FIELDS)` answers for the global keys. */
export const PAIR_FIELDS = [SOURCE, TARGET] as const;

function storageKey(p: AnyProvider, field: string): string {
  return `settings.${p.settings.key}.${field}`;
}

/** What a credential's write is known by, for `flush`: its place and field. The value itself goes to the key vault. */
function credentialKey(p: AnyProvider, key: string): string {
  return `settings.${placeOf(p)}.${key}`;
}

/** `p`'s credentials: those of the entry its place uses, '' where it has none. */
function credentialsOf(p: AnyProvider, state?: Pick<KeyStoreState, 'document' | 'refs'>): Record<string, string> {
  const values = entryOf(placeOf(p), state)?.values ?? {};
  return Object.fromEntries(p.credentials.keys.map((k) => [k, values[k] ?? '']));
}

/** A legacy key: a field under the provider's prefix, or — starting with `settings.` — a whole storage key, a global the provider now owns a copy of (Stage 2 Gemini, choice 1). */
function legacyStorageKey(p: AnyProvider, key: string): string {
  return key.startsWith('settings.') ? key : storageKey(p, key);
}

/** The latest check per provider: a check that finishes after a newer one began, or after its inputs changed, stays out of the store (a run's own check still gets its answer back). */
const checkSeq = new Map<string, number>();
/** The last answer per network provider, with the inputs it answered. */
const lastAnswer = new Map<string, { inputs: string; readiness: Readiness }>();
/** The definition each entry was loaded from: what a language context change derives its pair with. */
const loadedProviders = new Map<string, AnyProvider>();

/** The definition an entry was loaded from, for code that cannot import the registry (a cycle). */
export function loadedProvider(id: string): AnyProvider | undefined {
  return loadedProviders.get(id);
}

/** `p`'s key, moved into the vault where an older version stored it plainly, is there to be read (`credentialsOf`). */
async function readKey(p: AnyProvider): Promise<void> {
  if (p.credentials.keys.length === 0) return;
  await migratePlace(p);
  await loadVault();
  await loadRef(placeOf(p));
}

/**
 * `p`'s settings exactly as `load` makes them: each field with its default, the legacy keys, then `migrate` with the
 * credentials known so far. Nothing set, nothing written. `load` and `reload` read through it, so the three agree. Asked
 * `strict`, a read that fails rejects (a session preset is never made or compared from defaults standing in for it).
 * It does not wait for the key: the system may be asking the user to unlock the keychain.
 */
export async function readStoredSettings(p: AnyProvider, options?: GetSettingOptions): Promise<Record<string, unknown>> {
  const service = ServiceFactory.getSettingsService();
  const read = <T,>(key: string, defaultValue: T): Promise<T> =>
    (options ? service.getSetting(key, defaultValue, options) : service.getSetting(key, defaultValue));
  const defaults = p.settings.defaults as Record<string, unknown>;
  const fields = Object.keys(defaults);
  const legacyKeys = p.settings.legacyKeys ?? [];
  // Every value is read with a default of its own type: getSetting returns
  // a stored string untouched only when the default is a string, and
  // JSON-parses it otherwise — a key "123456" would come back a number.
  const [values, legacyValues] = await Promise.all([
    Promise.all(fields.map((f) => read<unknown>(storageKey(p, f), defaults[f]))),
    // No default: `undefined` tells "never stored" from "stored as the default" (F5).
    Promise.all(legacyKeys.map((k) => read<unknown>(legacyStorageKey(p, k), undefined))),
  ]);
  const stored = Object.fromEntries(fields.map((f, i) => [f, values[i]]));
  if (!p.settings.migrate) return stored;
  const legacy = Object.fromEntries(legacyKeys.map((k, i) => [k, legacyValues[i]]));
  return p.settings.migrate(stored, { legacy, credentials: credentialsOf(p) }) as Record<string, unknown>;
}

/** The global pair as stored: '' for a side never picked. Asked `strict`, a read that fails rejects. */
async function readStoredPair(options?: GetSettingOptions): Promise<LanguagePair> {
  const service = ServiceFactory.getSettingsService();
  const read = <T,>(key: string, defaultValue: T) =>
    (options ? service.getSetting(key, defaultValue, options) : service.getSetting(key, defaultValue));
  const [source, target] = await Promise.all([read(PAIR_KEYS.source, ''), read(PAIR_KEYS.target, '')]);
  return { source, target };
}

/** The intent a stored pair stands for: none picked when both sides are empty. */
const intentOf = (pair: LanguagePair): LanguagePair | null => (pair.source || pair.target ? pair : null);

/** Counts the reloads begun: a load whose reads began before the latest one reads again before it lands. */
let reloads = 0;

export const useProviderStore = create<ProviderStore>()((set, get) => {
  /** Writing to a provider before `load` resolves is a bug in the caller. */
  const loaded = (p: AnyProvider): ProviderEntry => {
    const entry = get().entries[p.id];
    if (!entry) throw new Error(`Provider "${p.id}" is not loaded`);
    return entry;
  };
  const put = (p: AnyProvider, entry: ProviderEntry) => set((st) => ({ entries: { ...st.entries, [p.id]: entry } }));
  /** Writes in flight, and the last value per key whose write did not land (a later write of the key replaces it). */
  const writing = new Set<Promise<boolean>>();
  /** By key, how to write again what did not land. */
  const unsaved = new Map<string, () => Promise<boolean>>();
  const latest = new Map<string, number>();
  let writes = 0;
  /** Every write this store makes goes through here, so `flush` can wait for it. */
  const write = (key: string, value: unknown): void => { track(key, () => persistSetting(key, value)); };
  /** Starts a write known by `key`: `start` never rejects, reports a failure itself, and is run again by `flush` when it did not land. */
  const track = (key: string, start: () => Promise<boolean>, again = start): void => {
    const mine = ++writes;
    latest.set(key, mine);
    unsaved.delete(key);
    const done = start().then((ok) => {
      if (!ok && latest.get(key) === mine) unsaved.set(key, again);
      return ok;
    });
    writing.add(done);
    void done.then(() => { writing.delete(done); });
  };
  /** Storage holds a newer value of `key` than any write of it so far: none of them is written again, even one still under way that fails. */
  const supersedeWrites = (key: string): void => {
    latest.set(key, ++writes);
    unsaved.delete(key);
  };
  /** The loads under way, for `reload` to wait on. */
  const loading = new Set<Promise<void>>();
  /**
   * The reloads under way, each with what was edited since it began (fields by provider id, and whether a pair was
   * picked): an edit is newer than what the reload reads, and stays. The settings controls stay enabled while a
   * session preset is applied.
   */
  const editedSinceReload = new Set<{ fields: Map<string, Set<string>>; pair: boolean }>();
  /** `load`'s reads, read again until no reload began while they ran. */
  const readSinceReload = async (p: AnyProvider) => {
    for (;;) {
      const generation = reloads;
      await readKey(p);
      const [settings, pair] = await Promise.all([readStoredSettings(p), readStoredPair()]);
      if (generation === reloads) return { settings, pair };
    }
  };
  const persistPair = (before: LanguagePair | null | undefined, after: LanguagePair) => {
    if (after.source !== before?.source) write(PAIR_KEYS.source, after.source);
    if (after.target !== before?.target) write(PAIR_KEYS.target, after.target);
  };
  const setReadiness = (p: Pick<AnyProvider, 'id'>, readiness: Readiness): Readiness => {
    set((st) => ({ readiness: { ...st.readiness, [p.id]: readiness } }));
    return readiness;
  };
  /** Starts a new check generation for `p`; whatever check is still running no longer counts. */
  const supersede = (p: Pick<AnyProvider, 'id'>): number => {
    const seq = (checkSeq.get(p.id) ?? 0) + 1;
    checkSeq.set(p.id, seq);
    return seq;
  };
  /** What `check` answered no longer describes these settings or credentials. */
  const forgetReadiness = (p: Pick<AnyProvider, 'id'>) => {
    supersede(p);
    setReadiness(p, UNKNOWN);
  };
  /** A pair or legs change outdates only the answer of a check that reads them (`checkReadsDirection`): a network one validates the credentials alone. */
  const readsDirection = (p: Pick<AnyProvider, 'checkReadsDirection'> | undefined) => p?.checkReadsDirection === true;
  /** What a provider shows: the intent, else its initial; within its offer for the store's context. Nothing is written. */
  const derive = (p: AnyProvider, settings: unknown): LanguagePair => {
    const intent = get().intent;
    const initial = p.languages.initial?.(settings) ?? {};
    return normalizePair(p, settings, { source: intent?.source || initial.source, target: intent?.target || initial.target }, languageContext(get().speakers[p.id] ?? capabilitiesAlone(p, 'speech'), get().legs, get().speech));
  };
  /**
   * The pair a provider is checked for when another provider transcribes in the plan (its stages are told, and
   * transcription is not among them): the transcription provider's pair, which is the one Start runs, not the nearest
   * its own lists offer. That is the transcriber's own entry's pair, where it is known and loaded (the pick held to
   * what the transcriber offers), and otherwise the pair as picked. Undefined for a provider that transcribes, or
   * serves everything, or while no pair is picked.
   */
  const heardElsewhere = (id: string): LanguagePair | undefined => {
    const served = get().stages[id];
    const intent = get().intent;
    if (!served || served.includes('transcription') || !intent?.source || !intent.target) return undefined;
    const transcriber = Object.entries(get().stages).find(([other, stages]) => other !== id && stages.includes('transcription'))?.[0];
    const heard = transcriber === undefined ? undefined : get().entries[transcriber]?.pair;
    return heard?.source && heard.target ? heard : intent;
  };
  /** The intent or the context moved: every loaded entry's pair derived again, nothing written. */
  const rederive = () => {
    for (const [id, entry] of Object.entries(get().entries)) {
      const p = loadedProviders.get(id);
      if (!p) continue;
      const pair = derive(p, entry.settings);
      if (pair.source === entry.pair.source && pair.target === entry.pair.target) continue;
      put(p, { settings: entry.settings, credentials: entry.credentials, pair });
      // A check that reads the pair answered about the other one.
      if (readsDirection(p)) forgetReadiness(p);
      // So did the check of a provider that is checked for this one's pair, because this one transcribes.
      if (get().stages[id]?.includes('transcription')) {
        for (const other of Object.keys(get().stages)) {
          const q = loadedProviders.get(other);
          if (q && other !== id && heardElsewhere(other) && readsDirection(q)) forgetReadiness(q);
        }
      }
    }
  };

  /** The settings that change with the key while `changeWithKey` changes it. */
  let withKey: { id: string; patch: Readonly<Record<string, unknown>> } | null = null;

  // Another key is in use, or the one in use changed (through another service of its place, or on another computer).
  useKeyStore.subscribe((now, before) => {
    // Not read yet: there is nothing to say about any key.
    if (now.state === 'loading' || (now.document === before.document && now.refs === before.refs)) return;
    for (const p of loadedProviders.values()) {
      const entry = get().entries[p.id];
      if (!entry) continue;
      const values = credentialsOf(p, now);
      const was = credentialsOf(p, before);
      if (p.credentials.keys.every((k) => values[k] === was[k] || values[k] === entry.credentials[k])) continue;
      const settings = withKey?.id === p.id ? { ...(entry.settings as Record<string, unknown>), ...withKey.patch } : entry.settings;
      put(p, { settings, credentials: { ...entry.credentials, ...values }, pair: settings === entry.settings ? entry.pair : derive(p, settings) });
      forgetReadiness(p);
    }
  });

  return {
    entries: {},
    intent: undefined,
    readiness: {},
    models: {},
    legs: ['speaker'],

    setLegs(legs) {
      const now = get().legs;
      if (legs.length === now.length && legs.every((leg, i) => leg === now[i])) return;
      set({ legs });
      // Other legs change only what a check that reads them answers.
      for (const id of Object.keys(get().entries)) if (readsDirection(loadedProviders.get(id))) forgetReadiness({ id });
      rederive();
    },
    stages: {},
    setStages(stages) {
      const now = get();
      const key = (list: readonly RunStage[] | undefined) => (list ?? []).join(',');
      const changed = [...new Set([...Object.keys(now.stages), ...Object.keys(stages)])]
        .filter((id) => key(now.stages[id]) !== key(stages[id]));
      if (changed.length === 0) return;
      set({ stages });
      for (const id of changed) forgetReadiness({ id });
    },
    legStages: {},
    setLegStages(legStages) {
      const now = get();
      const key = (byLeg: Readonly<Partial<Record<LegName, readonly RunStage[]>>> | undefined) =>
        byLeg ? JSON.stringify(LEG_ORDER.map((leg) => byLeg[leg] ?? null)) : '';
      const changed = [...new Set([...Object.keys(now.legStages), ...Object.keys(legStages)])]
        .filter((id) => key(now.legStages[id]) !== key(legStages[id]));
      if (changed.length === 0) return;
      set({ legStages });
      for (const id of changed) forgetReadiness({ id });
    },
    speech: { textOnly: false, participantSpeech: false },
    setSpeech(inputs) {
      const now = get().speech;
      if (now.textOnly === inputs.textOnly && now.participantSpeech === inputs.participantSpeech) return;
      set({ speech: { textOnly: inputs.textOnly, participantSpeech: inputs.participantSpeech } });
      rederive();
    },

    speakers: {},
    setSpeakers(speakers) {
      const now = get().speakers;
      const key = (rule: Speaking | undefined) => (rule ? `${rule.speech}|${rule.participantSpeech !== false}` : '');
      const ids = [...new Set([...Object.keys(now), ...Object.keys(speakers)])];
      if (ids.every((id) => key(now[id]) === key(speakers[id]))) return;
      set({ speakers });
      rederive();
    },

    load(p) {
      const landing = (async () => {
        const { settings, pair } = await readSinceReload(p);
        // A second load racing the first (a remounted panel) must not undo an
        // edit made after the first one landed.
        if (get().entries[p.id]) return;
        // As the key store has them now: a key changed while this load read storage is the newer one.
        const credentials = credentialsOf(p);
        // The first load to land reads the intent; a pick made meanwhile is newer and stays.
        if (get().intent === undefined) set({ intent: intentOf(pair) });
        loadedProviders.set(p.id, p);
        put(p, { settings, credentials, pair: derive(p, settings) });
      })();
      loading.add(landing);
      const done = () => { loading.delete(landing); };
      void landing.then(done, done);
      return landing;
    },

    async reload() {
      // Begun before waiting: a load still reading reads again, so none lands what storage held before.
      reloads += 1;
      const edited = { fields: new Map<string, Set<string>>(), pair: false };
      editedSinceReload.add(edited);
      try {
        await Promise.allSettled([...loading]);
        const providers = [...loadedProviders.values()].filter((p) => get().entries[p.id]);
        // Strict: a read that fails rejects before anything shown or queued is replaced, and the switch reports it.
        const [settings, pair, refsRead] = await Promise.all([Promise.all(providers.map((p) => readStoredSettings(p, { strict: true }))), readStoredPair({ strict: true }), readRefsAgain()]);
        const refs = refsRead();
        const keys = { document: useKeyStore.getState().document, refs: { ...useKeyStore.getState().refs, ...refs } };
        if (!edited.pair) set({ intent: intentOf(pair) });
        providers.forEach((p, i) => {
          const entry = get().entries[p.id];
          if (!entry) return;
          const kept = edited.fields.get(p.id) ?? new Set<string>();
          const now = entry.settings as Record<string, unknown>;
          const next = { ...settings[i], ...Object.fromEntries([...kept].map((field) => [field, now[field]])) };
          put(p, { settings: next, credentials: credentialsOf(p, keys), pair: derive(p, next) });
          forgetReadiness(p);
          // A field edited meanwhile keeps its own write, which is newer than what storage held.
          for (const field of Object.keys(p.settings.defaults as Record<string, unknown>)) {
            if (!kept.has(field)) supersedeWrites(storageKey(p, field));
          }
        });
        showRefs(refs);
        for (const place of Object.keys(refs)) supersedeWrites(keyRef(place));
        if (!edited.pair) {
          supersedeWrites(PAIR_KEYS.source);
          supersedeWrites(PAIR_KEYS.target);
        }
      } finally {
        editedSinceReload.delete(edited);
      }
    },

    updateSettings(p, patch) {
      const entry = loaded(p);
      const settings = { ...(entry.settings as Record<string, unknown>), ...patch };
      // New settings can change the languages on offer: the pair shown follows them, and the intent is not written (spec §5).
      const pair = derive(p, settings);
      put(p, { settings, credentials: entry.credentials, pair });
      for (const [field, value] of Object.entries(patch)) write(storageKey(p, field), value);
      for (const { fields } of editedSinceReload) {
        let mine = fields.get(p.id);
        if (!mine) fields.set(p.id, (mine = new Set()));
        for (const field of Object.keys(patch)) mine.add(field);
      }
      // The answer holds while the check would read the same inputs (ruling 9): no field it reads was edited, and, for a check that reads it, the run's pair did not move.
      const touched = p.checkReads === undefined || Object.keys(patch).some((field) => p.checkReads!.includes(field));
      const moved = readsDirection(p) && (pair.source !== entry.pair.source || pair.target !== entry.pair.target);
      if (touched || moved) forgetReadiness(p);
    },

    changeWithKey(p, patch, change) {
      withKey = { id: p.id, patch };
      try {
        change();
      } finally {
        withKey = null;
      }
      if (get().entries[p.id] && Object.keys(patch).length > 0) get().updateSettings(p, patch);
    },

    setCredential(p, key, value) {
      const entry = loaded(p);
      if (!p.credentials.keys.includes(key)) throw new Error(`Provider "${p.id}" has no credential "${key}"`);
      const credentials = { ...entry.credentials, [key]: value };
      put(p, { ...entry, credentials });
      forgetReadiness(p);
      const place = placeOf(p);
      const id = entryOf(place)?.id ?? crypto.randomUUID();
      const isNew = entryOf(place) === null;
      const label = credentialKey(p, key);
      if (Object.values(credentials).every((v) => v.trim() === '')) {
        // Nothing is left of the key: it is removed, and none is in use.
        track(label, () => changeVault((d) => ({ ...d, keys: d.keys.filter((k) => k.id !== id) })), landVault);
        // The extension's plain copies, kept for another computer, go with it.
        track(`${label} (plain)`, () => removeOldValues(p));
      } else {
        const settings = entry.settings as Record<string, unknown>;
        const made: KeyEntry = {
          id, place, values: credentials,
          with: Object.fromEntries((p.credentials.boundSettings ?? []).map((field) => [field, settings[field]])),
        };
        track(label, () => changeVault((d) => (d.keys.some((k) => k.id === id)
          ? { ...d, keys: d.keys.map((k) => (k.id === id ? { ...k, values: { ...k.values, [key]: value } } : k)) }
          : { ...d, keys: [...d.keys, made] }), {
          // The migration may have stopped short of these; left there, the next launch would put the old key back in use.
          after: async () => !vaultBackend().removesOld || entryOf(place)?.id !== id || (await setRef(place, id) && removeOldValues(p)),
        }), landVault);
        if (isNew) track(keyRef(place), () => setRef(place, id));
        return;
      }
      if (!isNew) track(keyRef(place), () => setRef(place, ''));
    },

    setPair(p, pair) {
      const entry = loaded(p);
      // A pick is kept as picked, within this provider's widest offer — both sides as shown — and every provider derives from it.
      const kept = normalizePair(p, entry.settings, pair);
      const before = get().intent;
      set({ intent: kept });
      for (const edited of editedSinceReload) edited.pair = true;
      // Put `p`'s own entry first: one never `load`ed (seeded by a test) stays in step, and `rederive` walks only loaded entries.
      put(p, { settings: entry.settings, credentials: entry.credentials, pair: derive(p, entry.settings) });
      persistPair(before, kept);
      rederive();
      if (readsDirection(p)) forgetReadiness(p);
      // A provider that is checked for the pair as picked (another one transcribes) answered about the other pair,
      // whether or not its own entry's pair moved.
      if (before?.source !== kept.source || before?.target !== kept.target) {
        for (const id of Object.keys(get().stages)) {
          const other = loadedProviders.get(id);
          if (other && other.id !== p.id && heardElsewhere(id) && readsDirection(other)) forgetReadiness(other);
        }
      }
    },

    async flush(p, fields) {
      const pairKey = (field: string) => (field === SOURCE ? PAIR_KEYS.source : field === TARGET ? PAIR_KEYS.target : undefined);
      // Which key is in use goes with the key itself.
      const ref = p && keyRef(placeOf(p));
      const covers = (key: string) => !p
        || (fields
          ? fields.some((field) => key === storageKey(p, field) || key === pairKey(field)
            || (p.credentials.keys.includes(field) && (key === credentialKey(p, field) || key === ref)))
          : key.startsWith(`settings.${p.settings.key}.`) || key === PAIR_KEYS.source || key === PAIR_KEYS.target
            // Its credentials too, where they are kept elsewhere (the one OpenAI key).
            || key === ref || p.credentials.keys.some((k) => key === credentialKey(p, k)));
      for (const [key, again] of [...unsaved]) {
        if (covers(key)) track(key, again);
      }
      await Promise.all([...writing]);
      return ![...unsaved.keys()].some(covers);
    },

    checkedPair(id) {
      return heardElsewhere(id) ?? get().entries[id]?.pair;
    },

    async refreshReadiness(p, auth, from, signal) {
      const served = get().stages[p.id];
      const servedByLeg = get().legStages[p.id];
      const heard = heardElsewhere(p.id);
      const inputs: ReadinessInputs = from ?? {
        ...loaded(p), ...(heard ? { pair: heard } : {}), legs: get().legs,
        ...(served ? { stages: served } : {}), ...(servedByLeg ? { legStages: servedByLeg } : {}),
      };
      // A run's check (`from`) asks about its own shape: it starts no new
      // generation, so a panel check or an edit meanwhile keeps its answer
      // out of the store, but never replaces the answer the run gets back.
      const seq = from ? (checkSeq.get(p.id) ?? 0) : supersede(p);
      const newest = () => (checkSeq.get(p.id) ?? 0) === seq;
      /** Records an answer: its readiness, and the models it found — none when the provider said no; unchanged when the check could not find out (choice 3). */
      const answered = (readiness: Readiness, foundOut = true): Readiness => {
        if (foundOut && (readiness.state === 'ready' || readiness.state === 'not-ready')) {
          // One write: a subscriber never sees the models land while readiness is still unknown (the readiness driver would ask again).
          set((st) => ({
            models: { ...st.models, [p.id]: readiness.state === 'ready' ? readiness.models : NO_MODELS },
            readiness: { ...st.readiness, [p.id]: readiness },
          }));
          return readiness;
        }
        return setReadiness(p, readiness);
      };
      const credentials = readCredentials(p, inputs.settings, inputs.credentials, auth);
      // The provider's own code (a managed provider's `sign_in_required`), or the runner's own for the same gap.
      if (isMissing(credentials)) {
        const code = credentials.code ?? 'credentials_missing';
        // A missing key or sign-in names its provider: the notice made of it opens that provider's account row.
        const params = namingProvider(code, credentials.params, p.id);
        return answered({
          state: 'not-ready', reason: credentials.missing, code,
          ...(params ? { params } : {}),
        });
      }
      // The fields these settings show, for the cache key below.
      const values = Object.fromEntries(p.credentials.fields(inputs.settings).map((f) => [f.key, inputs.credentials[f.key] ?? '']));
      // A network check gives the same ready answer to the same inputs, so a
      // ready answer is kept; a refusal is asked again, and a local engine's
      // readiness changes as models download. Only a managed provider's
      // answer turns on the sign-in and the account; an own-key one checks its key.
      const account = p.kind === 'managed' ? [auth.signedIn, auth.userId ?? null] : [];
      // Only the fields the check reads key its answer (ruling 9), so a run started after an edit elsewhere is served from it.
      const read = p.checkReads === undefined
        ? inputs.settings
        : Object.fromEntries(p.checkReads.map((field) => [field, (inputs.settings as Record<string, unknown>)[field]]));
      // The pair and legs key it only for a check that reads them: another pair or audio mode is served from the same answer otherwise.
      const direction = readsDirection(p) ? [inputs.pair, inputs.legs] : [];
      // The stages it serves key it whenever they are a part: the answer for every stage is not the answer for some.
      const stages = inputs.stages ? [inputs.stages] : [];
      // So do the stages per leg, when the legs run different plans.
      const legStages = inputs.legStages ? [LEG_ORDER.map((leg) => inputs.legStages?.[leg] ?? null)] : [];
      const key = JSON.stringify([read, values, ...account, ...direction, ...stages, ...legStages]);
      const kept = p.kind === 'local' ? undefined : lastAnswer.get(p.id);
      if (kept && kept.inputs === key) return answered(kept.readiness);

      setReadiness(p, { state: 'checking' });
      // Cancelled (a Stop while checking): it found nothing out, whichever
      // way it settled — no report, nothing kept, and unknown again.
      const cancelled = (): Readiness => (newest() ? setReadiness(p, UNKNOWN) : UNKNOWN);
      let answer: Readiness;
      let threw = false;
      try {
        // This device's models go to a local provider's check alone: another kind's context is as it was.
        const result = await p.check(credentials, inputs.settings, {
          pair: inputs.pair, legs: inputs.legs, ...(inputs.stages ? { stages: inputs.stages } : {}),
          ...(inputs.legStages ? { legStages: inputs.legStages } : {}),
          ...(p.kind === 'local' ? { localModels, nativeModels } : {}), signal,
        });
        if (signal?.aborted) return cancelled();
        answer = result.ok
          // No models found: the one shared empty list, so a component's `models` keeps its identity across answers.
          ? { state: 'ready', models: result.models?.length ? result.models : NO_MODELS }
          : { state: 'not-ready', reason: result.reason, ...(result.code ? { code: result.code } : {}), ...(result.params ? { params: result.params } : {}) };
        if (p.kind !== 'local' && result.ok) lastAnswer.set(p.id, { inputs: key, readiness: answer });
      } catch (error) {
        if (signal?.aborted) return cancelled();
        threw = true;
        // A check that threw did not find out; show it, never keep it.
        reportError('ProviderStore', `The readiness check for ${p.id} failed: ${describeCause(error)}`, {
          cause: error,
          dedupeKey: `readiness:${p.id}`,
        });
        answer = { state: 'not-ready', reason: describeCause(error) };
      }
      if (!newest()) return from ? answer : get().readiness[p.id] ?? UNKNOWN;
      return answered(answer, !threw);
    },

    forgetReadiness,
  };
});
