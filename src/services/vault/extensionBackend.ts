import { parseKeyEntry, type KeyEntry, type VaultDocument } from '../../lib/keys/types';
import { describeCause, reportWarning } from '../../lib/diagnostics/report';
import type { VaultBackend, VaultRead } from './backend';

const ITEM = 'secrets.key.';
const MIGRATED = 'secrets.migrated';

type Items = Record<string, unknown>;
interface Area {
  get(keys: null | string, callback: (items: Items) => void): void;
  set(items: Items, callback: () => void): void;
  remove(keys: string[], callback: () => void): void;
  setAccessLevel?(level: { accessLevel: string }): Promise<void>;
}
interface Storage { sync: Area; local: Area; onChanged: { addListener(listener: (changes: Items, area: string) => void): void } }

const storage = () => (globalThis as unknown as { chrome: { storage: Storage } }).chrome.storage;

/** A storage call as a promise that rejects with what the browser reports. */
function ask<T>(start: (done: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    start((value) => {
      const { lastError } = (globalThis as unknown as { chrome: { runtime: { lastError?: { message?: string } } } }).chrome.runtime;
      if (lastError) reject(new Error(lastError.message ?? 'unknown error'));
      else resolve(value);
    });
  });
}

/** Web pages' scripts (content scripts) may read neither area; the extension's own pages still do. */
async function closeAreas(): Promise<void> {
  for (const area of [storage().local, storage().sync]) {
    try {
      await area.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
    } catch (error) {
      // The keys are stored either way: they were, before this.
      reportWarning('KeyVault', `Could not close the storage to web pages: ${describeCause(error)}`, { dedupeKey: 'vault:access' });
    }
  }
}

/**
 * The extension's vault: one item per key in the storage the browser syncs with the user's account (the owner,
 * 2026-12-24), so two computers that change different keys do not undo each other. What was migrated is this
 * computer's own.
 */
export function extensionBackend(): VaultBackend {
  let closed: Promise<void> | null = null;
  return {
    async read(): Promise<VaultRead> {
      try {
        const [synced, local] = await Promise.all([
          ask<Items>((done) => storage().sync.get(null, done)),
          ask<Items>((done) => storage().local.get(MIGRATED, done)),
        ]);
        // An item this version cannot read is passed over: it is neither shown nor written.
        const keys = Object.entries(synced).filter(([name]) => name.startsWith(ITEM)).map(([, raw]) => parseKeyEntry(raw)).filter((k): k is KeyEntry => k !== null);
        const document: VaultDocument = { version: 1, migrated: (local[MIGRATED] ?? {}) as Record<string, string>, keys };
        return { state: 'ok', document, protection: 'account' };
      } catch {
        return { state: 'unreadable' };
      }
    },
    async write(next, before) {
      closed ??= closeAreas();
      await closed;
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const changed = next.keys.filter((k) => !same(k, before.keys.find((old) => old.id === k.id)));
      const gone = before.keys.filter((k) => !next.keys.some((now) => now.id === k.id));
      if (changed.length) await ask<void>((done) => storage().sync.set(Object.fromEntries(changed.map((k) => [ITEM + k.id, k])), () => done()));
      if (!same(next.migrated, before.migrated)) await ask<void>((done) => storage().local.set({ [MIGRATED]: next.migrated }, () => done()));
      if (gone.length) await ask<void>((done) => storage().sync.remove(gone.map((k) => ITEM + k.id), () => done()));
    },
    onChange(listener) {
      storage().onChanged.addListener((changes, area) => {
        if (area === 'sync' && Object.keys(changes).some((name) => name.startsWith(ITEM))) listener();
      });
    },
    removesOld: false,
    migratedId: (place) => `migrated-${place}`,
  };
}
