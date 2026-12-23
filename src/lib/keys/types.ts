/**
 * The API keys a user saved (spec 2026-12-24 §3): one entry per key, each at a place, which is what the providers that
 * share a key have in common. A setting per place (`keyRef`) names the entry in use.
 */
import type { AnyProvider } from '../provider/types';

export interface KeyEntry {
  /** Random; never made from the key. */
  id: string;
  /** Where the key belongs: 'gemini' for every Gemini service, 'openai' for every OpenAI one. */
  place: string;
  /** By credential field, as `credentials.keys` names them. */
  values: Record<string, string>;
  /** The settings that only work with this key (`credentials.boundSettings`), as they were when it was saved. */
  with: Record<string, unknown>;
}

export interface VaultDocument {
  version: 1;
  /** By place, the entry the migration of the plain settings made; absent when there was nothing to move. */
  migrated: Record<string, string>;
  keys: KeyEntry[];
}

export const EMPTY_VAULT: VaultDocument = { version: 1, migrated: {}, keys: [] };

export function placeOf(p: Pick<AnyProvider, 'settings' | 'credentials'>): string {
  return p.credentials.storedAt?.key ?? p.settings.key;
}

/** The setting that names a place's entry in use: its id, '' for none. */
export function keyRef(place: string): string {
  return `settings.${place}.keyId`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTexts = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every((x) => typeof x === 'string');

export function parseKeyEntry(raw: unknown): KeyEntry | null {
  if (!isRecord(raw)) return null;
  const { id, place, values, with: bound } = raw;
  return typeof id === 'string' && id !== '' && typeof place === 'string' && isTexts(values) && isRecord(bound)
    ? { id, place, values, with: bound } : null;
}

/** The document as this version writes it; null for another version or a damaged one, which must never be written over. */
export function parseVault(raw: unknown): VaultDocument | null {
  if (!isRecord(raw) || raw.version !== 1 || !isTexts(raw.migrated) || !Array.isArray(raw.keys)) return null;
  const keys: KeyEntry[] = [];
  for (const item of raw.keys) {
    const key = parseKeyEntry(item);
    if (!key) return null;
    keys.push(key);
  }
  return { version: 1, migrated: raw.migrated, keys };
}

/** Whether two entries hold the same key: each field by its trimmed text, one that is absent as empty. */
export function sameValues(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => (a[k] ?? '').trim() === (b[k] ?? '').trim());
}
