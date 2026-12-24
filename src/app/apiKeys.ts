/**
 * What the user does to the saved keys (spec 2026-12-24 §4): add, choose, replace, remove. Each one changes the vault,
 * the key in use, the settings that go with it and the presets; every screen goes through here.
 *
 * What is shown and what a start uses change at once, together. What is stored follows in an order that can stop
 * anywhere: the vault first, and only then the names of keys with the settings that go with them, so a key that was not
 * stored is named nowhere that lasts. A change belongs to the preset it was made in, whichever is current by then.
 */
import { removeOldValues } from '../lib/keys/migrate';
import { keyRef, placeOf, sameValues, type KeyEntry, type VaultDocument } from '../lib/keys/types';
import { editPresetValues, flushRecording, usePresetStore, type PresetStore, type SessionPreset } from '../lib/presets/store';
import { sameValue } from '../lib/presets/values';
import type { AnyProvider } from '../lib/provider/types';
import { requestRegionChange } from '../lib/region/regionChange';
import { vaultBackend } from '../services/vault/backend';
import { changeVault, entriesOf, entryOf, followUp, hasUnlanded, noteKeyChange, setRef, showRef, useKeyStore, type KeyStoreState } from '../stores/keyStore';
import { useProviderStore } from '../stores/providerStore';
import { currentAuth } from './currentAuth';
import { currentRunPhase } from './runPhase';

/**
 * `locked`: a session runs, or a preset is being applied or was since the user began; nothing changed. `declined`: the user kept the Soniox region;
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

/** A key by its name, '' for none, and the settings that go with it. */
interface InUse { ref: string; bound: Values }

interface Step {
  /** The key's place in the vault afterwards; none when the vault stays as it is. */
  change?(document: VaultDocument): VaultDocument;
  /** The key in use afterwards, when that changes. */
  ref?: string;
  /** The settings in effect afterwards, where they go with the key in use. */
  bound?: Values;
  /** What a preset uses once the change is stored, given which key it names; nothing: as it is. Not asked of the preset the change was made in when `ref` is given: that one uses `ref`. */
  presets(ref: unknown): InUse | undefined;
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
const presetValues = (p: AnyProvider, { ref, bound }: InUse): Values => ({
  [keyRef(placeOf(p))]: ref,
  ...Object.fromEntries(Object.entries(bound).map(([field, value]) => [`settings.${p.settings.key}.${field}`, value])),
});

/** Whether the settings in effect are those that go with a saved key: a region can be changed on its own. */
export function fitsSettings(p: AnyProvider, entry: KeyEntry, settings: unknown): boolean {
  return sameValue(boundOf(p, entry.with), boundOf(p, (settings ?? p.settings.defaults) as Values));
}

/** By preset and place, the latest choice made there: an older one that is stored later is not that preset's any more. */
const newest = new Map<string, symbol>();

/** The input as it is saved: trimmed, without empty fields; null when nothing is left. */
function clean(p: AnyProvider, input: KeyInput): { values: Record<string, string>; bound: Record<string, unknown> } | null {
  const values = Object.fromEntries(p.credentials.keys.map((k) => [k, (input.values[k] ?? '').trim()]).filter(([, v]) => v !== ''));
  if (Object.keys(values).length === 0) return null;
  return { values, bound: boundOf(p, { ...inEffect(p), ...input.with }) };
}

async function take(p: AnyProvider, step: Step): Promise<KeyResult> {
  const place = placeOf(p);
  const refKey = keyRef(place);
  const { ref } = step;
  // The key in use so far: presets that name none yet used it, and keep it.
  const before = useKeyStore.getState().refs[place];
  // The preset the change is made in keeps it, whichever is current once it is stored.
  const madeIn = usePresetStore.getState().current;
  const choice = Symbol(place);
  const slot = `${madeIn ?? ''} ${place}`;

  const follow = async (): Promise<boolean> => {
    let here: InUse | undefined;
    let ok = await editPresetValues((values, presetId) => {
      const uses = ref !== undefined && presetId === madeIn
        ? (newest.get(slot) === choice ? { ref, bound: step.bound ?? {} } : undefined)
        : step.presets(values[refKey] ?? before);
      if (presetId === usePresetStore.getState().current) {
        // The current one records what changes in effect.
        here = uses;
        return { ...values };
      }
      const held = refKey in values || before === undefined ? values : { ...values, [refKey]: before };
      return { ...held, ...(uses && presetValues(p, uses)) };
    }) === 'done';
    // Not in the presets: nor is anything else, or a preset that names no key would take the new one. A later try does it all.
    if (!ok) return false;
    const { current } = usePresetStore.getState();
    const shown = useKeyStore.getState().refs[place];
    // Switched to since, or away and back: what it is to use is not what is in effect.
    if (here && !(current === madeIn && shown === ref)) {
      if (shown !== here.ref || !sameValue({ ...boundOf(p, inEffect(p)), ...here.bound }, boundOf(p, inEffect(p)))) {
        if (locked()) return false;
        const to = here;
        useProviderStore.getState().changeWithKey(p, to.bound, () => showRef(place, to.ref));
      }
      ok = await store(p, here.ref) && ok;
    } else if (ref !== undefined && shown === ref) ok = await store(p, ref) && ok;
    // Else another key was chosen since: that is newer.
    // The current preset records what was stored a moment later: done once it has.
    ok = await flushRecording() && ok;
    const backend = vaultBackend();
    // The desktop's plain copy would be moved over this change at the next launch. The extension's belongs to the key made from it.
    const { migrated } = useKeyStore.getState().document;
    if (backend.removesOld || (step.removed !== undefined && (step.removed === backend.migratedId(place) || step.removed === migrated[place]))) {
      ok = await removeOldValues(p) && ok;
    }
    return ok;
  };

  // A key that is only shown so far is stored before anything names it, or its plain copy goes.
  const change = step.change ?? (hasUnlanded() ? (d: VaultDocument) => d : undefined);
  let storing: Promise<boolean> | undefined;
  const apply = (): boolean => {
    if (locked() || usePresetStore.getState().current !== madeIn) return false;
    if (ref !== undefined) {
      newest.set(slot, choice);
      // Newer than the key a move in this launch would put in use, also when it is the same entry, edited.
      noteKeyChange(place);
    }
    useProviderStore.getState().changeWithKey(p, step.bound ?? {}, () => {
      const put = () => { storing = change && changeVault(change, { after: follow }); };
      const name = () => { if (ref !== undefined) showRef(place, ref); };
      // A new key is there before it is named, and one that goes is named no more before it does: never a moment without.
      if (ref && !find(place, ref)) { put(); name(); } else { name(); put(); }
    });
    storing ??= followUp(follow);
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

/** Stores the choice shown: the settings that go with the key, then its name. */
async function store(p: AnyProvider, ref: string): Promise<boolean> {
  const bound = await useProviderStore.getState().storeSettings(p, p.credentials.boundSettings ?? []);
  return bound && await setRef(placeOf(p), ref);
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
    presets: (ref) => (saved.length === 0 && !ref ? { ref: made.id, bound: key.bound } : undefined),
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
    presets: (ref) => (ref === id ? { ref: to, bound: key.bound } : undefined),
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
    presets: (ref) => (ref === id ? { ref: '', bound: {} } : undefined),
    removed: id,
  });
}

/** The presets that use a key: the current one by the key in use, which it records a moment later; one that names none yet uses that too. */
export function presetsUsing(
  place: string, id: string, state: Pick<PresetStore, 'presets' | 'current'>, refs: KeyStoreState['refs'],
): readonly SessionPreset[] {
  return state.presets.filter((preset) => (preset.id === state.current ? refs[place] : preset.values[keyRef(place)] ?? refs[place]) === id);
}
