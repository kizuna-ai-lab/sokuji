/**
 * Session presets (spec 2026-12-15 §5): named sets of the settings on "Session and audio" and "Word list and
 * background", stored as one value on this device. The current preset is kept up to date as each of its settings is
 * written (the recorder, below); switching writes another preset's values and has the stores read them again.
 *
 * Two open copies of the app share the stored list. Each change here reads it, changes it and writes it back, so the
 * other copy's presets and names survive; each copy records into its own current preset.
 */
import { create } from 'zustand';
import { appTrack } from '../../app/appTrack';
import { reloadSessionStores } from '../../app/loadStores';
import { onSettingWritten, persistSetting, persistSettings, settled } from '../../services/persistSetting';
import { PROVIDERS } from '../../providers/registry';
import { ServiceFactory } from '../../services/ServiceFactory';
import { loadVault, useKeyStore } from '../../stores/keyStore';
import { readStoredSettings } from '../../stores/providerStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { speedSaved } from '../../stores/settingsStore';
import { describeCause, reportWarning } from '../diagnostics/report';
import { migrateAll } from '../keys/migrate';
import { keyRef, placeOf } from '../keys/types';
import { isPresetKey, presetKeys } from './keys';
import { changedValues, cleanName, parseStoredPresets, readValues, sameValue } from './values';

export const PRESETS_KEY = 'settings.sessionPresets';
export const MAX_PRESETS = 20;
/** How long after the last preset setting heard the current preset is written. */
export const RECORD_DEBOUNCE_MS = 300;

export interface SessionPreset {
  id: string;
  name: string;
  /** Each preset key's value; a key absent is one the preset never saw (a setting added later). */
  values: Record<string, unknown>;
}

export interface StoredPresets {
  version: 1;
  /** The preset last made current by any copy of the app: the one a launch starts with. */
  current: string | null;
  presets: SessionPreset[];
}

export type PresetResult = 'done' | 'locked' | 'invalid' | 'full' | 'missing' | 'failed';
export type PresetSurface = 'settings' | 'footer';

export interface PresetStore {
  loaded: boolean;
  /** This copy's current preset: the one the settings it writes are recorded into. */
  current: string | null;
  presets: readonly SessionPreset[];
  /** A switch is under way: Start waits until it is done. */
  busy: boolean;
  load(): Promise<void>;
  create(name: string): Promise<PresetResult>;
  rename(id: string, name: string): Promise<PresetResult>;
  remove(id: string): Promise<PresetResult>;
  switchTo(id: string, surface: PresetSurface): Promise<PresetResult>;
}

const report = (what: string, error: unknown) =>
  reportWarning('SessionPresets', `${what}: ${describeCause(error)}`, { cause: error, dedupeKey: `presets:${what}` });

/** The Web Locks name every open copy of the app takes to read or change the list. */
export const PRESETS_LOCK = 'sokuji.sessionPresets';

/**
 * The list's reads and read-modify-writes, one at a time: in this copy by a queue, and across open copies (side panels
 * in two tabs share the extension's storage) by a Web Lock where the API exists, so two changes never overwrite each
 * other.
 */
let queue: Promise<unknown> = Promise.resolve();
function serially<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  const run = queue.then(() => (locks ? (locks.request(PRESETS_LOCK, task) as Promise<T>) : task()));
  queue = run.catch(() => {});
  return run;
}

/**
 * The list as stored. A read that fails, or a list this version cannot read (another version, a damaged preset),
 * rejects, so such a list is never written over.
 */
async function readList(): Promise<StoredPresets> {
  const raw = await ServiceFactory.getSettingsService().getSetting<unknown>(PRESETS_KEY, null, { strict: true });
  const list = parseStoredPresets(raw);
  if (!list) throw new Error('the stored presets are of another version or damaged');
  return list;
}

/** Shows a list read or written, with this copy's current preset (`current`, or the one it had); none once it is gone. */
function show(list: StoredPresets, current: string | null = usePresetStore.getState().current): void {
  const listed = current !== null && list.presets.some((p) => p.id === current);
  usePresetStore.setState({ presets: list.presets, current: listed ? current : null });
}

/** What a change makes of the list read: the list to store, with this copy's current preset after it, or a refusal. */
type Change = { list: StoredPresets; current?: string | null } | 'invalid' | 'full' | 'missing';

/**
 * Reads the list, changes it, writes it when it changed, and shows what storage holds. Never rejects: a read, a
 * change or a write that failed answers 'failed', reported once (a write by `persistSetting`).
 */
function edit(change: (list: StoredPresets) => Change | Promise<Change>): Promise<PresetResult> {
  return serially(async () => {
    try {
      const list = await readList();
      const next = await change(list);
      if (typeof next === 'string') {
        show(list);
        return next;
      }
      if (next.list !== list && !(await persistSetting(PRESETS_KEY, next.list))) {
        show(list);
        return 'failed';
      }
      show(next.list, next.current);
      return 'done';
    } catch (error) {
      report('Could not change the presets', error);
      return 'failed';
    }
  });
}

// The recorder: preset settings written by this copy, recorded into the preset current when each was heard.

/** Heard before the list has loaded, by key: recorded into the preset it loads as current. */
const early = new Map<string, unknown>();
/** A value heard, with its place in what was heard: the newer one wins, whichever flush carries it. */
interface Heard { value: unknown; seq: number }

/** Heard and not recorded yet: by the preset current when each was heard, then by key. */
const pending = new Map<string, Map<string, Heard>>();
/** The latest place heard per preset and key, held in `pending` or by a flush under way. */
const latest = new Map<string, Map<string, number>>();
let heardSeq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let hearing = false;

function tag(presetId: string, key: string, value: unknown): void {
  const seq = ++heardSeq;
  let values = pending.get(presetId);
  if (!values) pending.set(presetId, (values = new Map()));
  values.set(key, { value, seq });
  let seen = latest.get(presetId);
  if (!seen) latest.set(presetId, (seen = new Map()));
  seen.set(key, seq);
}

/** Puts back a value a failed write did not record, at the place it was heard. */
function requeue(presetId: string, key: string, heard: Heard): void {
  let values = pending.get(presetId);
  if (!values) pending.set(presetId, (values = new Map()));
  values.set(key, heard);
}

function recordSoon(): void {
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flushRecording();
  }, RECORD_DEBOUNCE_MS);
}

function hear(key: string, value: unknown): void {
  if (!isPresetKey(key)) return;
  const { loaded, current } = usePresetStore.getState();
  if (!loaded) {
    early.set(key, value);
    return;
  }
  // With none current there is no preset to record into, now or later.
  if (current === null) return;
  tag(current, key, value);
  recordSoon();
}

/** The list with each value heard put into the preset it was heard under: the same list when that changes nothing. */
function recorded(list: StoredPresets, heard: ReadonlyMap<string, ReadonlyMap<string, Heard>>): Change {
  let changed = false;
  const presets = list.presets.map((preset) => {
    let values: Record<string, unknown> | null = null;
    // A preset deleted meanwhile is not in the list, and takes nothing.
    for (const [key, { value }] of heard.get(preset.id) ?? []) {
      if (sameValue(preset.values[key], value)) continue;
      if (!values) values = { ...preset.values };
      values[key] = value;
    }
    if (!values) return preset;
    changed = true;
    return { ...preset, values };
  });
  // The stored current and every other preset as stored.
  return { list: changed ? { ...list, presets } : list };
}

/** The recording under way, so a second call waits for its outcome and sees what it put back. */
let flushing: Promise<boolean> | null = null;

/**
 * Records every preset setting heard so far, now; answers whether the list holds them (true when nothing was heard).
 * What a failed read or write of the list did not record is kept, and recorded with the next recording: under the
 * preset it was heard under, unless a newer value of that setting was heard meanwhile (in `pending` or in another
 * flush under way); that newer value is the one kept.
 */
export function flushRecording(): Promise<boolean> {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  const run = (flushing ?? Promise.resolve(true)).then(() => {
    if (pending.size === 0) return true;
    const heard = new Map(pending);
    pending.clear();
    return edit((list) => recorded(list, heard)).then((result) => {
      if (result !== 'failed') return true;
      for (const [presetId, values] of heard) {
        for (const [key, value] of values) {
          if (latest.get(presetId)?.get(key) === value.seq) requeue(presetId, key, value);
        }
      }
      return false;
    });
  });
  flushing = run;
  return run.finally(() => { if (flushing === run) flushing = null; });
}

/**
 * Every setting write under way has landed and is recorded into the preset it was heard under: the speed and line-up
 * writes still queued in their stores, then every write through `persistSetting`, then the recording. False when the
 * recording could not be written: a preset switch waits for it, so nothing it would apply over is left unrecorded.
 */
async function writesLanded(): Promise<boolean> {
  await Promise.all([speedSaved(), useLineUpStore.getState().saved()]);
  await settled();
  return flushRecording();
}

/**
 * Changes the values of every preset at once, over what was heard before; one whose values come back equal is left as it
 * is. 'failed' when what was heard, or the change, could not be written.
 */
export async function editPresetValues(
  change: (values: Readonly<Record<string, unknown>>, current: boolean) => Record<string, unknown>,
): Promise<PresetResult> {
  if (!await writesLanded()) return 'failed';
  return edit((list) => withValues(list, change));
}

function withValues(list: StoredPresets, change: Parameters<typeof editPresetValues>[0]): Change {
  const { current } = usePresetStore.getState();
  let changed = false;
  const presets = list.presets.map((preset) => {
    const values = change(preset.values, preset.id === current);
    if (sameValue(values, preset.values)) return preset;
    changed = true;
    return { ...preset, values };
  });
  return { list: changed ? { ...list, presets } : list };
}

/**
 * Presets made before they held keys get one: this copy's current preset the key in use, the others the one that was
 * stored when every preset shared it, each with the settings that go with the key. A place nothing is known of stays out,
 * and a switch keeps its key. After the vault is read, for which the system may be asking the user.
 */
async function giveKeys(): Promise<void> {
  const own = PROVIDERS.filter((p) => p.credentials.keys.length > 0);
  await migrateAll(own);
  await loadVault();
  const { state, document } = useKeyStore.getState();
  if (state !== 'ok') return;
  const lacks = (values: Readonly<Record<string, unknown>>) => own.some((p) => !(keyRef(placeOf(p)) in values));
  if (!usePresetStore.getState().presets.some((p) => lacks(p.values))) return;
  await edit(async (list) => {
    const service = ServiceFactory.getSettingsService();
    /** What to give for each provider: under its keys, the key's name and the settings that go with it. */
    const inUse: Record<string, unknown>[] = [];
    const shared: Record<string, unknown>[] = [];
    for (const p of own) {
      const ref = keyRef(placeOf(p));
      const bound = (from: Readonly<Record<string, unknown>>) =>
        Object.fromEntries((p.credentials.boundSettings ?? []).map((f) => [`settings.${p.settings.key}.${f}`, from[f]]));
      const chosen = await service.getSetting<unknown>(ref, undefined, { strict: true });
      if (chosen !== undefined && chosen !== null) {
        inUse.push({ [ref]: String(chosen), ...bound(await readStoredSettings(p, { strict: true })) });
      }
      const entry = document.keys.find((k) => k.id === document.migrated[placeOf(p)]);
      if (entry) shared.push({ [ref]: entry.id, ...bound({ ...(p.settings.defaults as Record<string, unknown>), ...entry.with }) });
    }
    return withValues(list, (values, current) => {
      const given = (current ? inUse : shared).filter((g) => !(Object.keys(g)[0] in values));
      return given.length === 0 ? values : { ...Object.assign({}, ...given), ...values };
    });
  });
}

export const usePresetStore = create<PresetStore>()((set, get) => ({
  loaded: false,
  current: null,
  presets: [],
  busy: false,

  async load() {
    if (!hearing) {
      hearing = true;
      onSettingWritten(hear);
    }
    let list: StoredPresets | null = null;
    try {
      list = await serially(readList);
    } catch (error) {
      // Shown as none; a change reads the list again before it writes, so the stored presets are not written over.
      report('Could not read the presets', error);
    }
    set({ loaded: true, presets: list?.presets ?? get().presets, current: list?.current ?? null });
    const { current } = get();
    if (current !== null) for (const [key, value] of early) tag(current, key, value);
    early.clear();
    if (pending.size > 0) recordSoon();
    if (list) await giveKeys();
  },

  async create(name) {
    const clean = cleanName(name);
    if (clean === null) return 'invalid';
    // The snapshot is of the settings as shown: a write still under way lands first (and is recorded where it was heard).
    await writesLanded();
    const id = crypto.randomUUID();
    const result = await edit(async (list) => {
      if (list.presets.length >= MAX_PRESETS) return 'full';
      const values = await readValues(presetKeys(), ServiceFactory.getSettingsService());
      return { list: { ...list, current: id, presets: [...list.presets, { id, name: clean, values }] }, current: id };
    });
    if (result === 'done') appTrack('session_preset_created', { preset_count: get().presets.length });
    return result;
  },

  async rename(id, name) {
    const clean = cleanName(name);
    if (clean === null) return 'invalid';
    await flushRecording();
    return edit((list) => {
      const preset = list.presets.find((p) => p.id === id);
      if (!preset) return 'missing';
      if (preset.name === clean) return { list };
      return { list: { ...list, presets: list.presets.map((p) => (p === preset ? { ...p, name: clean } : p)) } };
    });
  },

  async remove(id) {
    await flushRecording();
    // The settings stay as they are; this copy's current preset, deleted, is none (`show`).
    return edit((list) => {
      if (!list.presets.some((p) => p.id === id)) return 'missing';
      return { list: { ...list, current: list.current === id ? null : list.current, presets: list.presets.filter((p) => p.id !== id) } };
    });
  },

  async switchTo(id, surface) {
    // A switch already under way holds the lock too: two would interleave their writes.
    if (useLineUpStore.getState().locked || get().busy) return 'locked';
    if (!get().presets.some((p) => p.id === id)) return 'missing';
    set({ busy: true });
    try {
      // The old preset's writes land and are recorded into it before anything of the new one is written; when one
      // cannot be recorded the switch stops here, with the old preset still current.
      if (!await writesLanded()) return 'failed';
      // What is in effect is read strictly before the target becomes current: a failed read leaves the old one current.
      // It is read with the list in hand, before the list is written, so the values compared are those in effect as the
      // target becomes current.
      const keys = presetKeys();
      let inEffect: Record<string, unknown> | null = null;
      const made = await edit(async (list) => {
        if (!list.presets.some((p) => p.id === id)) return 'missing';
        inEffect = await readValues(keys, ServiceFactory.getSettingsService());
        return { list: list.current === id ? list : { ...list, current: id }, current: id };
      });
      if (made !== 'done' || !inEffect) return made === 'done' ? 'failed' : made;
      // A setting edited while the list was being made current is newer than the snapshot: read what is in effect now.
      inEffect = await readValues(keys, ServiceFactory.getSettingsService());
      const preset = get().presets.find((p) => p.id === id)!;
      // Made current: its own writes are heard under it and equal what it holds, so they record nothing.
      const ok = await persistSettings(changedValues(preset.values, inEffect, keys));
      const reloaded = await reloadSessionStores();
      appTrack('session_preset_switched', { preset_count: get().presets.length, surface });
      // Either way the preset stays current: what landed is live, and a failure is reported already.
      return ok && reloaded ? 'done' : 'failed';
    } catch (error) {
      report('Could not switch presets', error);
      return 'failed';
    } finally {
      set({ busy: false });
    }
  },
}));
