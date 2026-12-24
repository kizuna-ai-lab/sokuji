import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyEntry, VaultDocument } from '../lib/keys/types';
import type { VaultBackend, VaultRead } from '../services/vault/backend';

const { stored, getSetting, setSetting } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    getSetting: vi.fn(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def)),
    setSetting: vi.fn(async (key: string, value: unknown) => { stored.set(key, value); return { success: true }; }),
  };
});
vi.mock('../services/ServiceFactory', () => ({ ServiceFactory: { getSettingsService: () => ({ getSetting, setSetting }) } }));

import useLogStore from './logStore';
import { RefusedBySystem, setVaultBackend } from '../services/vault/backend';
import { memoryBackend } from '../services/vault/memoryBackend';
import { changeVault, entryOf, landVault, loadRef, loadVault, noteKeyChange, refVersion, retryVault, setKeysLocked, setRef, showRefs, useKeyStore } from './keyStore';

const key = (id: string, apiKey = `value-${id}`, place = 'gemini'): KeyEntry => ({ id, place, values: { apiKey }, with: {} });
const doc = (...keys: KeyEntry[]): VaultDocument => ({ version: 1, migrated: {}, keys });
const add = (k: KeyEntry) => (d: VaultDocument) => ({ ...d, keys: [...d.keys, k] });

function use<T extends VaultBackend>(b: T): T { setVaultBackend(b); return b; }

beforeEach(() => {
  stored.clear();
  setSetting.mockClear();
  setKeysLocked(false);
});

describe('which key is in use', () => {
  it('is the only one there is when none was ever chosen, and that is stored', async () => {
    use(memoryBackend(doc(key('a'), key('o', 'x', 'openai'))));
    await loadVault();
    expect(await loadRef('gemini')).toBe('a');
    expect(entryOf('gemini')?.values.apiKey).toBe('value-a');
    expect(stored.get('settings.gemini.keyId')).toBe('a');
  });

  it('is left open with several and none chosen', async () => {
    use(memoryBackend(doc(key('a'), key('b'))));
    await loadVault();
    expect(await loadRef('gemini')).toBe('');
    expect(entryOf('gemini')).toBeNull();
    expect(stored.has('settings.gemini.keyId')).toBe(false);
  });

  it('is none, though another is there, when the one named is gone or none was chosen on purpose', async () => {
    for (const ref of ['gone', '']) {
      stored.set('settings.gemini.keyId', ref);
      use(memoryBackend(doc(key('a'))));
      await loadVault();
      expect(await loadRef('gemini')).toBe(ref);
      expect(entryOf('gemini')).toBeNull();
    }
  });

  it('is none, and nothing is stored, when the choice cannot be read', async () => {
    use(memoryBackend(doc(key('a'))));
    getSetting.mockRejectedValueOnce(new Error('context invalidated'));
    await loadVault();
    expect(await loadRef('gemini')).toBe('');
    expect(setSetting).not.toHaveBeenCalled();
  });

});

describe('the user\'s choice', () => {
  it('is what the user changes, not a key read, taken as the only one, or set by the app', async () => {
    use(memoryBackend(doc(key('a'), key('b'), key('o', 'x', 'openai'))));
    stored.set('settings.gemini.keyId', 'a');
    await loadVault();
    expect(await loadRef('gemini')).toBe('a');
    expect(await loadRef('openai')).toBe('o');
    await setRef('gemini', 'b');
    expect([refVersion('gemini'), refVersion('openai')]).toEqual([0, 0]);
    noteKeyChange('gemini');
    expect([refVersion('gemini'), refVersion('openai')]).toEqual([1, 0]);
    use(memoryBackend(doc()));
    expect(refVersion('gemini')).toBe(0);
  });

  it('is a preset switched to that names another key, not one that names the same', async () => {
    use(memoryBackend(doc(key('a'), key('b'))));
    stored.set('settings.gemini.keyId', 'a');
    await loadVault();
    await loadRef('gemini');
    showRefs({ gemini: 'a' });
    expect(refVersion('gemini')).toBe(0);
    showRefs({ gemini: 'b' });
    expect(refVersion('gemini')).toBe(1);
  });

  it('made while the one in use is read, stays', async () => {
    use(memoryBackend(doc(key('a'), key('b'))));
    stored.set('settings.gemini.keyId', 'a');
    await loadVault();
    let open!: () => void;
    getSetting.mockImplementationOnce(async (k: string, def: unknown) => {
      // What was stored when the read began: the choice made meanwhile is newer.
      const value = stored.has(k) ? stored.get(k) : def;
      await new Promise<void>((resolve) => { open = resolve; });
      return value;
    });
    const loading = loadRef('gemini');
    await vi.waitFor(() => expect(open).toBeDefined());
    noteKeyChange('gemini');
    await setRef('gemini', 'b');
    open();
    expect(await loading).toBe('b');
    expect(entryOf('gemini')?.id).toBe('b');
    expect(refVersion('gemini')).toBe(1);
  });

  it('made while another place takes its only key, is not taken over', async () => {
    let heard = () => {};
    let now = doc();
    use({ ...memoryBackend(), read: async () => ({ state: 'ok' as const, document: now, protection: 'account' as const }), onChange: (l: () => void) => { heard = l; } });
    await loadVault();
    await loadRef('gemini');
    await loadRef('openai');
    let open!: () => void;
    let held = false;
    setSetting.mockImplementationOnce(async (k: string, v: unknown) => {
      held = true;
      await new Promise<void>((resolve) => { open = resolve; });
      stored.set(k, v);
      return { success: true };
    });
    now = doc(key('a'), key('o', 'x', 'openai'));
    heard();
    await vi.waitFor(() => expect(held).toBe(true));
    await setRef('openai', '');
    open();
    await vi.waitFor(() => expect(entryOf('gemini')?.id).toBe('a'));
    await new Promise((r) => { setTimeout(r, 0); });
    expect(useKeyStore.getState().refs.openai).toBe('');
    expect(stored.get('settings.openai.keyId')).toBe('');
  });
});

describe('changes', () => {
  it('show at once and land in order', async () => {
    const b = use(memoryBackend(doc()));
    await loadVault();
    const first = changeVault(add(key('a')));
    const second = changeVault((d) => ({ ...d, keys: d.keys.map((k) => ({ ...k, values: { apiKey: 'later' } })) }));
    expect(useKeyStore.getState().document.keys[0].values.apiKey).toBe('later');
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(b.document).toEqual(doc(key('a', 'later')));
  });

  it('are made to what is stored now, not to what was read at launch', async () => {
    const b = use(memoryBackend(doc()));
    await loadVault();
    b.document = doc(key('other-window'));
    await changeVault(add(key('a')));
    expect(b.document.keys.map((k) => k.id)).toEqual(['other-window', 'a']);
    expect(useKeyStore.getState().document.keys).toHaveLength(2);
  });

  it('that did not land stay for this launch, are reported without the key, and land later', async () => {
    const b = use(memoryBackend(doc()));
    await loadVault();
    const write = b.write;
    useLogStore.getState().setEnabled(true);
    b.write = async () => { throw new Error('denied'); };
    expect(await changeVault(add(key('a', 'sk-secret')))).toBe(false);
    expect(useKeyStore.getState().document.keys).toHaveLength(1);
    expect(b.document.keys).toHaveLength(0);
    useLogStore.getState().flushPendingLogs();
    const logs = JSON.stringify(useLogStore.getState().allLogs);
    useLogStore.getState().setEnabled(false);
    expect(logs).toContain('denied');
    expect(logs).not.toContain('sk-secret');
    b.write = write;
    expect(await landVault()).toBe(true);
    expect(b.document.keys).toHaveLength(1);
  });
});

describe('a vault that cannot be read', () => {
  const locked = (after: VaultDocument) => {
    let read: VaultRead = { state: 'unreadable' };
    const b = memoryBackend(after);
    const writes: unknown[] = [];
    const backend: VaultBackend = {
      ...b,
      read: async () => read,
      write: async (next, before, options) => { writes.push({ next, before, options }); read = { state: 'ok', document: next, protection: 'os' }; },
    };
    return { backend, writes, unlock: () => { read = { state: 'ok', document: after, protection: 'os' }; }, lock: () => { read = { state: 'unreadable' }; } };
  };

  it('says so, and reads on a second try with the key chosen before', async () => {
    stored.set('settings.gemini.keyId', 'a');
    const v = locked(doc(key('a')));
    use(v.backend);
    await loadVault();
    await loadRef('gemini');
    expect(useKeyStore.getState().state).toBe('unreadable');
    expect(entryOf('gemini')).toBeNull();
    v.unlock();
    await retryVault();
    expect(useKeyStore.getState()).toMatchObject({ state: 'ok', protection: 'os' });
    expect(entryOf('gemini')?.id).toBe('a');
  });

  it('is replaced only when it was shown as unreadable', async () => {
    const v = locked(doc(key('a')));
    use(v.backend);
    await loadVault();
    await changeVault(add(key('b')));
    expect(v.writes).toEqual([{ next: doc(key('b')), before: doc(), options: { replaceUnreadable: true } }]);
    expect(useKeyStore.getState().state).toBe('ok');
    // The keychain locks in the middle of the day: the keys in it are not put aside for a change.
    v.lock();
    expect(await changeVault(add(key('c')))).toBe(false);
    expect(v.writes).toHaveLength(1);
  });
});

describe('what follows a stored change', () => {
  it('is told as not stored while it fails, and Try again does it', async () => {
    use(memoryBackend(doc()));
    await loadVault();
    let works = false;
    const after = vi.fn(async () => works);
    expect(await changeVault(add(key('a')), { after })).toBe(false);
    expect(useKeyStore.getState().unsaved).toBe(true);
    works = true;
    expect(await landVault()).toBe(true);
    expect(after).toHaveBeenCalledTimes(2);
    expect(useKeyStore.getState().unsaved).toBe(false);
  });

  it('of a safe change is not told when it fails', async () => {
    use(memoryBackend(doc()));
    await loadVault();
    expect(await changeVault(add(key('a')), { safe: true, after: async () => false })).toBe(false);
    expect(useKeyStore.getState().unsaved).toBe(false);
  });
});

describe('a refusal of the system', () => {
  it('to store a change is told until a change is stored, a read of no file keeping it', async () => {
    let refuse = true;
    const b = use({ ...memoryBackend(doc()), write: async (next: VaultDocument) => { if (refuse) throw new RefusedBySystem('refused'); b.document = next; } });
    await loadVault();
    expect(await changeVault(add(key('a')))).toBe(false);
    expect(useKeyStore.getState()).toMatchObject({ unsaved: true, refusedBySystem: true });
    await retryVault();
    expect(useKeyStore.getState().refusedBySystem).toBe(true);
    refuse = false;
    expect(await landVault()).toBe(true);
    expect(useKeyStore.getState()).toMatchObject({ unsaved: false, refusedBySystem: false });
  });

  it('is not told for a write that failed otherwise', async () => {
    use({ ...memoryBackend(doc()), write: async () => { throw new Error('no space'); } });
    await loadVault();
    expect(await changeVault(add(key('a')))).toBe(false);
    expect(useKeyStore.getState()).toMatchObject({ unsaved: true, refusedBySystem: false });
  });
});

describe('a key changed on another computer', () => {
  it('is shown once the session has ended, and taken when it is the only one', async () => {
    let heard = () => {};
    const b = use({ ...memoryBackend(doc()), onChange: (l: () => void) => { heard = l; } });
    let now = doc();
    b.read = async () => ({ state: 'ok', document: now, protection: 'account' });
    await loadVault();
    await loadRef('gemini');
    setKeysLocked(true);
    now = doc(key('a'));
    heard();
    await new Promise((r) => { setTimeout(r, 0); });
    expect(entryOf('gemini')).toBeNull();
    setKeysLocked(false);
    await vi.waitFor(() => expect(entryOf('gemini')?.id).toBe('a'));
  });

  it('leaves a choice made here as it is', async () => {
    let heard = () => {};
    let now = doc(key('a'), key('b'));
    use({ ...memoryBackend(), read: async () => ({ state: 'ok' as const, document: now, protection: 'account' as const }), onChange: (l: () => void) => { heard = l; } });
    await loadVault();
    await setRef('gemini', 'b');
    now = doc(key('a'));
    heard();
    await vi.waitFor(() => expect(useKeyStore.getState().document.keys).toHaveLength(1));
    expect(entryOf('gemini')).toBeNull();
    expect(stored.get('settings.gemini.keyId')).toBe('b');
  });
});
