/**
 * The keys stored as plain settings before there was a vault, moved into it (spec 2026-12-24 §6), per place: read,
 * stored in the vault, read back and compared, and only then named as the key in use and, on the desktop, removed from
 * the plain settings. Each step can run again, so a launch cut short is finished by the next; a step that fails leaves
 * the old values where they were, and this launch goes on with the key in memory.
 *
 * The extension's old values stay for one version: they sync, and the user's other computer may not have updated.
 */
import { describeCause, reportWarning } from '../diagnostics/report';
import type { AnyProvider } from '../provider/types';
import { ServiceFactory } from '../../services/ServiceFactory';
import { vaultBackend, type VaultBackend } from '../../services/vault/backend';
import { changeVault, entriesOf, entryOf, hasUnlanded, landVault, loadRef, loadVault, refVersion, retryVault, setRef, showRef, useKeyStore } from '../../stores/keyStore';
import { placeOf, sameValues, type KeyEntry } from './types';

const report = (what: string, error?: unknown) =>
  reportWarning('KeyMigration', error === undefined ? what : `${what}: ${describeCause(error)}`, { dedupeKey: `keys:${what}` });

/** Where `p`'s credentials were stored plainly: its place, then the older ones of the providers that share it. */
export function oldCredentialKeys(p: AnyProvider): string[] {
  return [placeOf(p), ...(p.credentials.storedAt?.fallbacks ?? [])].flatMap((place) => p.credentials.keys.map((k) => `settings.${place}.${k}`));
}

/** The plain values as they were read before the vault: the shared place's once stored, even cleared, else the first older one. */
async function readOld(p: AnyProvider): Promise<Record<string, string>> {
  const service = ServiceFactory.getSettingsService();
  // A string default would hand a number stored as one back as it is; none tells "never stored" apart.
  const read = async (place: string, k: string): Promise<string | undefined> => {
    const key = `settings.${place}.${k}`;
    if (await service.getSetting<unknown>(key, undefined, { strict: true }) === undefined) return undefined;
    // Read again as text: without a string default, one that looks like JSON (true, 1e5) comes back parsed.
    return String(await service.getSetting<unknown>(key, '', { strict: true }));
  };
  const values: Record<string, string> = {};
  for (const k of p.credentials.keys) {
    let value = await read(placeOf(p), k);
    if (value === undefined) for (const place of p.credentials.storedAt?.fallbacks ?? []) if ((value = await read(place, k))) break;
    if (value) values[k] = value;
  }
  return values;
}

async function hasOldValues(p: AnyProvider): Promise<boolean> {
  const service = ServiceFactory.getSettingsService();
  for (const key of oldCredentialKeys(p)) if (await service.getSetting<unknown>(key, undefined, { strict: true }) !== undefined) return true;
  return false;
}

async function readBound(p: AnyProvider): Promise<Record<string, unknown>> {
  const service = ServiceFactory.getSettingsService();
  const bound: Record<string, unknown> = {};
  for (const field of p.credentials.boundSettings ?? []) {
    const value = await service.getSetting<unknown>(`settings.${p.settings.key}.${field}`, undefined, { strict: true });
    if (value !== undefined) bound[field] = value;
  }
  return bound;
}

/** Removes `p`'s plain values. Never rejects; one that could not be removed is tried again at the next launch (the desktop). */
export async function removeOldValues(p: AnyProvider): Promise<boolean> {
  try {
    const result = await ServiceFactory.getSettingsService().removeSettings(oldCredentialKeys(p));
    if (result.success) return true;
    report('Could not remove the keys stored before', result.error);
  } catch (error) {
    report('Could not remove the keys stored before', error);
  }
  return false;
}

/** Answers false when the vault could not be read, so that nothing was tried. */
async function move(p: AnyProvider, backend: VaultBackend): Promise<boolean> {
  await loadVault();
  const { state, document } = useKeyStore.getState();
  const place = placeOf(p);
  // What cannot be read now may hold the key already.
  if (state !== 'ok') return false;
  if (!backend.removesOld && place in document.migrated) return true;
  const values = await readOld(p);
  if (Object.keys(values).length === 0) {
    // Cleared since, or empty: an older copy that is not in use goes too.
    if (backend.removesOld && await hasOldValues(p)) await removeOldValues(p);
    return true;
  }
  const bound = await readBound(p);
  await loadRef(place);
  // A key the user chose, entered or edited in this launch, before this move or while it ran, is newer: the old one is
  // moved all the same, but not put in use.
  const chosenByUser = () => refVersion(place) !== 0;

  const migratedId = backend.migratedId(place);
  // The same key, or the one another computer moved (and may have replaced since), is used as it is.
  const there = entriesOf(place).find((k) => sameValues(k.values, values)) ?? entriesOf(place).find((k) => k.id === migratedId);
  const entry: KeyEntry = there ?? { id: migratedId, place, values, with: bound };
  // Whether this change was stored: `changeVault` answers for what follows the other changes stored too, and one of those may fail.
  let landed = false;
  await changeVault((d) => ({
    ...d,
    migrated: { ...d.migrated, [place]: entry.id },
    keys: d.keys.some((k) => k.id === entry.id) ? d.keys : [...d.keys, entry],
  }), { safe: true, after: async () => { landed = true; return true; } });
  // Another key in use stays, except where the plain value is the newer one: an older version of the desktop app wrote it.
  const takes = backend.removesOld || entryOf(place) === null;
  const putsInUse = () => takes && !chosenByUser();
  if (!landed) {
    if (putsInUse()) showRef(place, entry.id);
    return true;
  }
  const back = await backend.read();
  const kept = back.state === 'ok' ? back.document.keys.find((k) => k.id === entry.id) : undefined;
  if (!kept || !sameValues(kept.values, entry.values)) {
    report('A key read back differently from the one stored; the old one stays');
    if (putsInUse()) showRef(place, entry.id);
    return true;
  }
  if (putsInUse() && !await setRef(place, entry.id)) return true;
  if (backend.removesOld) await removeOldValues(p);
  return true;
}

/** Per backend, the places moved or being moved in this launch. */
const moves = new WeakMap<VaultBackend, Map<string, Promise<void>>>();

/** The moves not finished: they read the vault first, and the system may be asking the user about its keychain. */
const underWay = new Set<Promise<void>>();

/** Whether what holds `p`'s load up may be a question of the system's that nobody has answered: nothing else waits for that. */
export function awaitsKeys(p: AnyProvider): boolean {
  const moving = moves.get(vaultBackend())?.get(placeOf(p));
  return moving !== undefined && underWay.has(moving);
}

/** Moves the keys of `p`'s place into the vault, once per launch. Never rejects. */
export function migratePlace(p: AnyProvider): Promise<void> {
  const backend = vaultBackend();
  let started = moves.get(backend);
  if (!started) moves.set(backend, (started = new Map()));
  const place = placeOf(p);
  let moving = started.get(place);
  if (!moving) {
    const places = started;
    moving = move(p, backend).then((tried) => {
      // Tried again once the vault can be read (`retryKeys`).
      if (!tried) places.delete(place);
    }, (error) => report('Could not move the keys stored before', error));
    started.set(place, moving);
    const now = moving;
    underWay.add(now);
    void now.then(() => underWay.delete(now));
  }
  return moving;
}

/** Every provider's, those nobody opens included. Never rejects. */
export async function migrateAll(providers: readonly AnyProvider[]): Promise<void> {
  await Promise.all(providers.filter((p) => p.credentials.keys.length > 0).map(migratePlace));
}

/**
 * Try again: stores the change that could not be stored, else reads again a vault that could not be read; then moves the
 * keys that waited for it. Never rejects.
 */
export async function retryKeys(providers: readonly AnyProvider[]): Promise<void> {
  if (useKeyStore.getState().unsaved) {
    // Stored, it is read again (`landVault`), the unreadable file replaced included. A step after it that fails (a
    // reference) keeps the change told as not stored and is tried again, but holds nothing up here.
    await landVault();
    if (hasUnlanded()) return;
    if (useKeyStore.getState().state !== 'ok') await retryVault();
  } else {
    await retryVault();
  }
  await migrateAll(providers);
}
