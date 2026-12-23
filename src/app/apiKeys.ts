/**
 * What the user does to the saved keys (spec 2026-12-24 §4): add, choose, replace, remove. Each one changes the vault,
 * the key in use, the settings that go with it and the presets; every screen goes through here.
 *
 * What is shown and what a start uses change at once, together. What is stored follows in an order that can stop
 * anywhere: the vault first, and only then the names of keys, so a key that was not stored is named nowhere that lasts.
 */
import { removeOldValues } from '../lib/keys/migrate';
import { keyRef, placeOf, sameValues, type KeyEntry, type VaultDocument } from '../lib/keys/types';
import { editPresetValues, usePresetStore, type PresetStore, type SessionPreset } from '../lib/presets/store';
import { sameValue } from '../lib/presets/values';
import type { AnyProvider } from '../lib/provider/types';
import { requestRegionChange } from '../lib/region/regionChange';
import { vaultBackend } from '../services/vault/backend';
import { changeVault, entriesOf, entryOf, setRef, showRef, useKeyStore, type KeyStoreState } from '../stores/keyStore';
import { useProviderStore } from '../stores/providerStore';
import { currentAuth } from './currentAuth';
import { currentRunPhase } from './runPhase';

/**
 * `locked`: a session runs or a preset is being applied; nothing changed. `declined`: the user kept the Soniox region;
 * nothing changed. `failed`: there was no such key, or it could not be stored (then it is in use until the app closes,
 * and the page offers to try again).
 */
export type KeyResult = 'done' | 'locked' | 'declined' | 'failed';

export interface KeyInput {
  /** By credential field, all of the key's. */
  values: Record<string, string>;
  /** The settings that go with it, where they are not those in effect. */
  with?: Record<string, unknown>;
}

type Values = Readonly<Record<string, unknown>>;

interface Step {
  /** The key's place in the vault afterwards; none when the vault stays as it is. */
  change?(document: VaultDocument): VaultDocument;
  /** The key in use afterwards, when that changes. */
  ref?: string;
  /** The settings in effect afterwards, where they go with the key in use. */
  bound?: Values;
  /** The presets that are not current, once stored: the values that change, given which key each names. */
  presets(ref: unknown): Values | undefined;
  /** The key that goes, with its plain copy. */
  removed?: string;
}

const locked = () => currentRunPhase() !== 'idle' || usePresetStore.getState().busy || useKeyStore.getState().state === 'loading';
const find = (place: string, id: string) => entriesOf(place).find((k) => k.id === id);

/** The settings that go with a key of `p`, from `from`; one never stored is the default. */
function boundOf(p: AnyProvider, from: Values): Record<string, unknown> {
  const defaults = p.settings.defaults as Values;
  return Object.fromEntries((p.credentials.boundSettings ?? []).map((field) => [field, from[field] ?? defaults[field]]));
}

const inEffect = (p: AnyProvider) => (useProviderStore.getState().entries[p.id]?.settings ?? p.settings.defaults) as Values;

/** What a preset holds for a key: its name, and the settings that go with it. */
const presetValues = (p: AnyProvider, id: string, bound: Values): Values => ({
  [keyRef(placeOf(p))]: id,
  ...Object.fromEntries(Object.entries(bound).map(([field, value]) => [`settings.${p.settings.key}.${field}`, value])),
});

/** The input as it is saved: trimmed, without empty fields; null when nothing is left. */
function clean(p: AnyProvider, input: KeyInput): { values: Record<string, string>; bound: Record<string, unknown> } | null {
  const values = Object.fromEntries(p.credentials.keys.map((k) => [k, (input.values[k] ?? '').trim()]).filter(([, v]) => v !== ''));
  if (Object.keys(values).length === 0) return null;
  return { values, bound: boundOf(p, { ...inEffect(p), ...input.with }) };
}

async function take(p: AnyProvider, step: Step): Promise<KeyResult> {
  const place = placeOf(p);
  const refKey = keyRef(place);
  // The key in use so far: presets that name none yet used it, and keep it.
  const before = useKeyStore.getState().refs[place];

  const follow = async (): Promise<boolean> => {
    let ok = await editPresetValues((values, current) => {
      // The current one records what changes in effect.
      if (current) return { ...values };
      const held = refKey in values || before === undefined ? values : { ...values, [refKey]: before };
      return { ...held, ...step.presets(values[refKey] ?? before) };
    }) === 'done';
    // Another key was chosen since: that is newer.
    if (step.ref !== undefined && useKeyStore.getState().refs[place] === step.ref) ok = await setRef(place, step.ref) && ok;
    const backend = vaultBackend();
    // The desktop's plain copy would be moved over this change at the next launch. The extension's belongs to the key made from it.
    const { migrated } = useKeyStore.getState().document;
    if (backend.removesOld || (step.removed !== undefined && (step.removed === backend.migratedId(place) || step.removed === migrated[place]))) {
      ok = await removeOldValues(p) && ok;
    }
    return ok;
  };

  let storing: Promise<boolean> | undefined;
  const apply = (): boolean => {
    if (locked()) return false;
    useProviderStore.getState().changeWithKey(p, step.bound ?? {}, () => {
      const { ref } = step;
      const store = () => { storing = step.change && changeVault(step.change, { after: follow }); };
      const name = () => { if (ref !== undefined) showRef(place, ref); };
      // A new key is there before it is named, and one that goes is named no more before it does: never a moment without.
      if (ref && !find(place, ref)) { store(); name(); } else { name(); store(); }
    });
    storing ??= follow();
    return true;
  };

  const region = step.bound?.region;
  if (typeof region === 'string' && region !== boundOf(p, inEffect(p)).region) {
    // The custom voice belongs to the region: the user is asked about it, and the key goes with the answer.
    const changed = await requestRegionChange({ providerId: p.id, to: region, origin: 'select', auth: currentAuth(), apply });
    if (!changed) return locked() ? 'locked' : 'declined';
  } else if (!apply()) return 'locked';
  return await storing ? 'done' : 'failed';
}

/** Has the key be used, its settings with it. The presets that are not current keep theirs. */
const use = (p: AnyProvider, id: string, bound: Values, change?: Step['change']) =>
  take(p, { change, ref: id, bound, presets: () => undefined });

const withBound = (id: string, bound: Values) => (d: VaultDocument): VaultDocument =>
  ({ ...d, keys: d.keys.map((k) => (k.id === id ? { ...k, with: { ...bound } } : k)) });

/** Saves a key and uses it; one that is saved already is used as it is. The first of its place goes to every preset without one. */
export async function addKey(p: AnyProvider, input: KeyInput): Promise<KeyResult> {
  if (locked()) return 'locked';
  const place = placeOf(p);
  const key = clean(p, input);
  if (!key) return 'failed';
  const saved = entriesOf(place);
  const same = saved.find((k) => sameValues(k.values, key.values));
  if (same) return use(p, same.id, key.bound, sameValue(boundOf(p, same.with), key.bound) ? undefined : withBound(same.id, key.bound));
  const made: KeyEntry = { id: crypto.randomUUID(), place, values: key.values, with: key.bound };
  return take(p, {
    change: (d) => (d.keys.some((k) => k.id === made.id) ? d : { ...d, keys: [...d.keys, made] }),
    ref: made.id,
    bound: key.bound,
    presets: (ref) => (saved.length === 0 && !ref ? presetValues(p, made.id, key.bound) : undefined),
  });
}

/** Whether there is nothing to choose between: at most one key, in use, and no preset. One field stands for it then. */
export function isOnlyKey(place: string, presets: readonly unknown[], keys: Pick<KeyStoreState, 'document' | 'refs'>): boolean {
  const saved = entriesOf(place, keys.document);
  return presets.length === 0 && (saved.length === 0 || (saved.length === 1 && keys.refs[place] === saved[0].id));
}

/**
 * Saves what stands in the one field. With nothing to choose between, the key there is changes, the fields not in the
 * input staying as they are; otherwise it is another key, unless it is the one in use.
 */
export async function saveKey(p: AnyProvider, input: KeyInput): Promise<KeyResult> {
  const place = placeOf(p);
  const inUse = entryOf(place);
  if (!inUse) return addKey(p, input);
  const merged = { ...input, values: { ...inUse.values, ...input.values } };
  if (isOnlyKey(place, usePresetStore.getState().presets, useKeyStore.getState())) return replaceKey(p, inUse.id, merged);
  return addKey(p, sameValues(merged.values, inUse.values) ? merged : input);
}

/** Uses a saved key, with the settings that go with it. */
export async function chooseKey(p: AnyProvider, id: string): Promise<KeyResult> {
  if (locked()) return 'locked';
  const entry = find(placeOf(p), id);
  return entry ? use(p, id, boundOf(p, entry.with)) : 'failed';
}

/** Puts another key in place of a saved one, for every preset that names it. Another saved key joins the two. */
export async function replaceKey(p: AnyProvider, id: string, input: KeyInput): Promise<KeyResult> {
  if (locked()) return 'locked';
  const place = placeOf(p);
  const key = clean(p, input);
  if (!key || !find(place, id)) return 'failed';
  const inUse = useKeyStore.getState().refs[place] === id;
  const other = entriesOf(place).find((k) => k.id !== id && sameValues(k.values, key.values));
  const to = other?.id ?? id;
  return take(p, {
    change: other
      ? (d) => withBound(to, key.bound)({ ...d, keys: d.keys.filter((k) => k.id !== id) })
      : (d) => ({ ...d, keys: d.keys.map((k) => (k.id === id ? { ...k, values: key.values, with: key.bound } : k)) }),
    ...(inUse ? { ref: to, bound: key.bound } : {}),
    presets: (ref) => (ref === id ? presetValues(p, to, key.bound) : undefined),
    ...(other ? { removed: id } : {}),
  });
}

/** Removes a saved key. What names it names none: never another. */
export async function removeKey(p: AnyProvider, id: string): Promise<KeyResult> {
  if (locked()) return 'locked';
  const place = placeOf(p);
  if (!find(place, id)) return 'failed';
  return take(p, {
    change: (d) => ({ ...d, keys: d.keys.filter((k) => k.id !== id) }),
    ...(useKeyStore.getState().refs[place] === id ? { ref: '' } : {}),
    presets: (ref) => (ref === id ? { [keyRef(place)]: '' } : undefined),
    removed: id,
  });
}

/** The presets that use a key: the current one by the key in use, which it records a moment later; one that names none yet uses that too. */
export function presetsUsing(
  place: string, id: string, state: Pick<PresetStore, 'presets' | 'current'>, refs: KeyStoreState['refs'],
): readonly SessionPreset[] {
  return state.presets.filter((preset) => (preset.id === state.current ? refs[place] : preset.values[keyRef(place)] ?? refs[place]) === id);
}
