/**
 * The values a session preset holds, and the stored list of presets, as plain data: read from storage, compared,
 * diffed against what is in effect, and checked when read back. The preset store (`store.ts`) does the rest.
 */
import type { ISettingsService } from '../../services/interfaces/ISettingsService';
import { readStoredSettings } from '../../stores/providerStore';
import type { AnyProvider } from '../provider/types';
import type { PresetKey } from './keys';
import type { SessionPreset, StoredPresets } from './store';

/** A preset name may be no longer than this, once trimmed. */
const MAX_NAME_LENGTH = 40;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

/**
 * The value in effect of each key: a fixed key's stored value, or its fallback when nothing is stored; a provider
 * key's field as its provider reads it (its `migrate` included), each provider read once. A read that fails rejects:
 * a fallback standing in for a value storage could not read would be saved in a new preset, or taken by a switch for
 * the value in effect, which would then leave out a write it needs.
 */
export async function readValues(
  keys: readonly PresetKey[],
  service: Pick<ISettingsService, 'getSetting'>,
): Promise<Record<string, unknown>> {
  const providers = new Map<string, AnyProvider>();
  for (const { owner } of keys) if (owner) providers.set(owner.provider.id, owner.provider);
  const [fixed, settings] = await Promise.all([
    Promise.all(keys.map((k) => (k.owner ? undefined : service.getSetting<unknown>(k.key, k.fallback, { strict: true })))),
    Promise.all([...providers.values()].map((p) => readStoredSettings(p, { strict: true }))),
  ]);
  const byProvider = new Map([...providers.keys()].map((id, i) => [id, settings[i]]));
  const values: Record<string, unknown> = {};
  keys.forEach((k, i) => {
    if (!k.owner) {
      if (fixed[i] !== undefined) values[k.key] = fixed[i];
      return;
    }
    const read = byProvider.get(k.owner.provider.id)!;
    values[k.key] = has(read, k.owner.field) ? read[k.owner.field] : k.fallback;
  });
  return values;
}

/** Structural equality of two stored values: arrays in order, objects whatever the order of their keys. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => has(b, k) && sameValue(a[k], b[k]));
}

/**
 * What applying `values` writes: each preset key it holds whose value differs from the one in effect. A key it does
 * not hold (a setting added later) keeps its current value, or takes its fallback where it is `offWhenAbsent`; a key
 * that is no longer a preset key is not written.
 */
export function changedValues(
  values: Readonly<Record<string, unknown>>,
  inEffect: Readonly<Record<string, unknown>>,
  keys: readonly PresetKey[],
): Record<string, unknown> {
  const changed: Record<string, unknown> = {};
  for (const { key, fallback, offWhenAbsent } of keys) {
    const held = has(values, key);
    if (!held && !offWhenAbsent) continue;
    const value = held ? values[key] : fallback;
    if (!sameValue(value, inEffect[key])) changed[key] = value;
  }
  return changed;
}

function presetOf(raw: unknown): SessionPreset | null {
  if (!isRecord(raw)) return null;
  const { id, name, values } = raw;
  return typeof id === 'string' && typeof name === 'string' && isRecord(values) ? { id, name, values } : null;
}

/**
 * The stored list as this version wrote it; nothing stored reads as no presets. Anything else (another version, a
 * preset of another shape) is null: a list this version cannot read, which must never be written over. A `current`
 * that names none of the presets reads as none current.
 */
export function parseStoredPresets(raw: unknown): StoredPresets | null {
  if (raw === null || raw === undefined) return { version: 1, current: null, presets: [] };
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.presets)) return null;
  const presets: SessionPreset[] = [];
  for (const item of raw.presets) {
    const preset = presetOf(item);
    if (!preset) return null;
    presets.push(preset);
  }
  const current = typeof raw.current === 'string' && presets.some((p) => p.id === raw.current) ? raw.current : null;
  return { version: 1, current, presets };
}

/** The name as kept: trimmed; null when nothing is left or it is longer than 40 characters. */
export function cleanName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_NAME_LENGTH ? trimmed : null;
}
