import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_VAULT, type KeyEntry, type VaultDocument } from '../../lib/keys/types';
import { SettingsService } from '../SettingsService';
import { extensionBackend } from './extensionBackend';

type Items = Record<string, unknown>;
type Changed = (changes: Items, area: string) => void;

const key = (id: string, apiKey = id): KeyEntry => ({ id, place: 'gemini', values: { apiKey }, with: {} });
const doc = (keys: KeyEntry[], migrated: Record<string, string> = {}): VaultDocument => ({ version: 1, migrated, keys });

/** Two storage areas over plain objects, with the calls they got. */
function fakeStorage({ levels = true } = {}) {
  const calls: string[] = [];
  const listeners: Changed[] = [];
  const runtime: { lastError?: { message: string } } = {};
  let failure: string | undefined;
  const area = (name: string) => {
    const items: Items = {};
    const done = (cb: (r?: unknown) => void, r?: unknown) => {
      runtime.lastError = failure === undefined ? undefined : { message: failure };
      cb(r);
      runtime.lastError = undefined;
    };
    return {
      items,
      get: vi.fn((keys: null | string | string[], cb: (r: Items) => void) => {
        const names = keys === null ? Object.keys(items) : [keys].flat();
        done(cb as never, Object.fromEntries(names.filter((k) => k in items).map((k) => [k, items[k]])));
      }),
      set: vi.fn((next: Items, cb: () => void) => { calls.push(`${name}.set`); if (failure === undefined) Object.assign(items, next); done(cb); }),
      remove: vi.fn((names: string[], cb: () => void) => { calls.push(`${name}.remove`); if (failure === undefined) for (const n of names) delete items[n]; done(cb); }),
      ...(levels ? { setAccessLevel: vi.fn(async (_l: unknown) => { calls.push(`${name}.level`); }) } : {}),
    };
  };
  const sync = area('sync');
  const local = area('local');
  (globalThis as Record<string, unknown>).chrome = { storage: { sync, local, onChanged: { addListener: (l: Changed) => listeners.push(l) } }, runtime };
  return { sync, local, calls, change: (changes: Items, name: string) => listeners.forEach((l) => l(changes, name)), fail: (m?: string) => { failure = m; } };
}

let store: ReturnType<typeof fakeStorage>;
beforeEach(() => { store = fakeStorage(); });
afterEach(() => { delete (globalThis as Record<string, unknown>).chrome; });

describe('extensionBackend', () => {
  it('keeps one synced item per key, and what was migrated on this computer', async () => {
    const document = doc([key('a'), key('b')], { gemini: 'a' });
    await extensionBackend().write(document, EMPTY_VAULT);
    expect(Object.keys(store.sync.items)).toEqual(['secrets.key.a', 'secrets.key.b']);
    expect(store.local.items).toEqual({ 'secrets.migrated': { gemini: 'a' } });
    expect(await extensionBackend().read()).toEqual({ state: 'ok', document, protection: 'account' });
  });

  it('writes and removes only what changed', async () => {
    const b = extensionBackend();
    const before = doc([key('a'), key('b'), key('c')]);
    await b.write(before, EMPTY_VAULT);
    store.sync.set.mockClear();
    store.local.set.mockClear();
    // Another computer's key, stored meanwhile.
    store.sync.items['secrets.key.d'] = key('d');
    await b.write(doc([key('a'), key('b', 'new')]), before);
    expect(store.sync.set.mock.calls.map(([items]) => Object.keys(items))).toEqual([['secrets.key.b']]);
    expect(store.sync.remove.mock.calls.map(([names]) => names)).toEqual([['secrets.key.c']]);
    expect(store.local.set).not.toHaveBeenCalled();
    expect(Object.keys(store.sync.items)).toEqual(['secrets.key.a', 'secrets.key.b', 'secrets.key.d']);
  });

  it('passes over a damaged item and leaves it stored', async () => {
    store.sync.items['secrets.key.x'] = { id: 'x' };
    store.sync.items['secrets.key.a'] = key('a');
    const b = extensionBackend();
    expect(await b.read()).toMatchObject({ state: 'ok', document: doc([key('a')]) });
    await b.write(doc([]), doc([key('a')]));
    expect(store.sync.items).toEqual({ 'secrets.key.x': { id: 'x' } });
  });

  it('reads as unreadable, and rejects a write, with the storage failing', async () => {
    store.fail('QUOTA_BYTES exceeded');
    expect(await extensionBackend().read()).toEqual({ state: 'unreadable' });
    await expect(extensionBackend().write(doc([key('a')]), EMPTY_VAULT)).rejects.toThrow('QUOTA_BYTES exceeded');
  });

  it('closes both areas to web pages before the first write', async () => {
    await extensionBackend().write(doc([key('a')]), EMPTY_VAULT);
    expect(store.calls).toEqual(['local.level', 'sync.level', 'sync.set']);
    expect(store.sync.setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
  });

  it('works where areas cannot be closed', async () => {
    store = fakeStorage({ levels: false });
    await extensionBackend().write(doc([key('a')]), EMPTY_VAULT);
    expect(Object.keys(store.sync.items)).toEqual(['secrets.key.a']);
  });

  it('hears another computer change a key, and nothing else', () => {
    const heard = vi.fn();
    extensionBackend().onChange!(heard);
    store.change({ 'settings.common.theme': {} }, 'sync');
    store.change({ 'secrets.key.a': {} }, 'local');
    expect(heard).not.toHaveBeenCalled();
    store.change({ 'secrets.key.a': {} }, 'sync');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('gives a migrated key the same id on every computer, and leaves the old values', () => {
    expect(extensionBackend().migratedId('gemini')).toBe('migrated-gemini');
    expect(extensionBackend().removesOld).toBe(false);
  });
});

describe('the key in use', () => {
  it('is a choice of this computer', async () => {
    await new SettingsService().setSetting('settings.openai_compatible.keyId', 'a');
    expect(store.local.items).toEqual({ 'settings.openai_compatible.keyId': 'a' });
    expect(store.sync.items).toEqual({});
  });
});

describe('removeSettings', () => {
  it('removes each key from the area it is kept in, and says when it could not', async () => {
    const service = new SettingsService();
    await service.setSettings({ 'settings.openai.apiKey': 'k', 'settings.openai.keyId': 'a', 'settings.common.theme': 'dark' });
    expect(await service.removeSettings(['settings.openai.apiKey', 'settings.openai.keyId'])).toMatchObject({ success: true });
    expect(store.sync.items).toEqual({ 'settings.common.theme': 'dark' });
    expect(store.local.items).toEqual({});
    store.fail('gone');
    expect(await service.removeSettings(['settings.common.theme'])).toMatchObject({ success: false, error: 'gone' });
  });
  it('removes from localStorage on the desktop', async () => {
    delete (globalThis as Record<string, unknown>).chrome;
    localStorage.setItem('settings.openai.apiKey', 'k');
    await new SettingsService().removeSettings(['settings.openai.apiKey', 'never.stored']);
    expect(localStorage.getItem('settings.openai.apiKey')).toBeNull();
  });
});
