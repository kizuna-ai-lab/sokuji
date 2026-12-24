import { beforeEach, describe, expect, it, vi } from 'vitest';

const { stored, getSetting, setSetting, removeSettings } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return { stored, getSetting: vi.fn(), setSetting: vi.fn(), removeSettings: vi.fn() };
});
vi.mock('../../services/ServiceFactory', () => ({ ServiceFactory: { getSettingsService: () => ({ getSetting, setSetting, removeSettings }) } }));

import { setVaultBackend, type VaultBackend } from '../../services/vault/backend';
import { memoryBackend } from '../../services/vault/memoryBackend';
import { changeVault, landVault, useKeyStore } from '../../stores/keyStore';
import { useProviderStore } from '../../stores/providerStore';
import useLogStore from '../../stores/logStore';
import { PROVIDERS } from '../../providers/registry';
import { migrateAll, retryKeys } from './migrate';
import type { KeyEntry, VaultDocument } from './types';

const byId = (id: string) => PROVIDERS.find((p) => p.id === id)!;
const entry = (id: string) => useProviderStore.getState().entries[id];
const key = (id: string, apiKey: string, place = 'openai'): KeyEntry => ({ id, place, values: { apiKey }, with: {} });

/** What each store holds outlives a launch; what the app has in memory does not. */
let vault: ReturnType<typeof memoryBackend>;
function launch(over: Partial<VaultBackend> = {}, desktop = true): void {
  setVaultBackend({
    read: () => vault.read(), write: (next, before) => vault.write(next, before), removesOld: desktop,
    migratedId: (place) => (desktop ? crypto.randomUUID() : `migrated-${place}`), ...over,
  });
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
}
const load = async (id: string) => { await useProviderStore.getState().load(byId(id)); return entry(id).credentials; };

beforeEach(() => {
  stored.clear();
  vault = memoryBackend();
  getSetting.mockReset().mockImplementation(async (k: string, def: unknown) => (stored.has(k) ? stored.get(k) : def));
  setSetting.mockReset().mockImplementation(async (k: string, v: unknown) => { stored.set(k, v); return { success: true }; });
  removeSettings.mockReset().mockImplementation(async (keys: string[]) => { for (const k of keys) stored.delete(k); return { success: true }; });
  launch();
});

describe('a key stored plainly before', () => {
  it('moves into the vault and is in use, its plain copies gone', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    stored.set('settings.openaiLive.apiKey', 'sk-older');
    expect(await load('openai')).toEqual({ apiKey: 'sk-old' });
    expect(vault.document.keys).toEqual([{ id: expect.any(String), place: 'openai', values: { apiKey: 'sk-old' }, with: {} }]);
    expect(vault.document.migrated).toEqual({ openai: vault.document.keys[0].id });
    expect(stored.get('settings.openai.keyId')).toBe(vault.document.keys[0].id);
    expect([...stored.values()]).not.toContain('sk-old');
    expect([...stored.values()]).not.toContain('sk-older');
    launch();
    expect(await load('openai_live')).toEqual({ apiKey: 'sk-old' });
    expect(vault.document.keys).toHaveLength(1);
  });

  const fails = { read: 'getSetting', write: 'vault', readBack: 'read back', reference: 'setSetting', removal: 'removeSettings' };
  it.each(Object.keys(fails) as (keyof typeof fails)[])('works on, and the next launch finishes with one entry, when it stops at the %s', async (step) => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let reads = 0;
    launch({
      ...(step === 'write' ? { write: async () => { throw new Error('denied'); } } : {}),
      // Read at launch, before the write, and back after it.
      ...(step === 'readBack' ? { read: async () => (++reads === 3 ? { state: 'unreadable' as const } : vault.read()) } : {}),
    });
    if (step === 'read') getSetting.mockImplementation(async (k: string, def: unknown) => {
      if (k === 'settings.openai.apiKey') throw new Error('denied');
      return stored.has(k) ? stored.get(k) : def;
    });
    if (step === 'reference') setSetting.mockImplementation(async () => ({ success: false, error: 'denied' }));
    if (step === 'removal') removeSettings.mockImplementation(async () => ({ success: false, error: 'denied' }));
    const now = await load('openai');
    // A key that cannot be read is not there for anyone; every other stop leaves it in use.
    if (step !== 'read') expect(now).toEqual({ apiKey: 'sk-old' });
    expect(stored.get('settings.openai.apiKey')).toBe('sk-old');

    getSetting.mockReset().mockImplementation(async (k: string, def: unknown) => (stored.has(k) ? stored.get(k) : def));
    setSetting.mockReset().mockImplementation(async (k: string, v: unknown) => { stored.set(k, v); return { success: true }; });
    removeSettings.mockReset().mockImplementation(async (keys: string[]) => { for (const k of keys) stored.delete(k); return { success: true }; });
    launch();
    expect(await load('openai')).toEqual({ apiKey: 'sk-old' });
    expect(vault.document.keys).toHaveLength(1);
    expect(stored.get('settings.openai.keyId')).toBe(vault.document.keys[0].id);
    expect(stored.has('settings.openai.apiKey')).toBe(false);
  });

  it.each(['write', 'removal'] as const)('never comes back over the key that replaced it, after the %s failed', async (step) => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let refuse = true;
    launch(step === 'write' ? { write: async (next, before) => { if (refuse) throw new Error('denied'); await vault.write(next, before); } } : {});
    if (step === 'removal') removeSettings.mockImplementationOnce(async () => ({ success: false, error: 'denied' }));
    await load('openai');
    refuse = false;
    useProviderStore.getState().setCredential(byId('openai'), 'apiKey', 'sk-new');
    expect(await useProviderStore.getState().flush()).toBe(true);
    expect([...stored.values()]).not.toContain('sk-old');
    launch();
    expect(await load('openai')).toEqual({ apiKey: 'sk-new' });
    expect(vault.document.keys).toHaveLength(1);
  });

  it('never comes back when the replacement lands only on a later try', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let refuse = true;
    launch({ write: async (next, before) => { if (refuse) throw new Error('denied'); await vault.write(next, before); } });
    await load('openai');
    expect(useKeyStore.getState().unsaved).toBe(false); // the old copy is still there: nothing is lost
    useProviderStore.getState().setCredential(byId('openai'), 'apiKey', 'sk-new');
    await vi.waitFor(() => expect(useKeyStore.getState().unsaved).toBe(true));
    refuse = false;
    expect(await landVault()).toBe(true);
    expect(useKeyStore.getState().unsaved).toBe(false);
    launch();
    expect(await load('openai')).toEqual({ apiKey: 'sk-new' });
    expect(vault.document.keys).toHaveLength(1);
  });

  it('kept under an older name goes too when the shared one was cleared', async () => {
    stored.set('settings.openai.apiKey', '');
    stored.set('settings.openaiLive.apiKey', 'sk-older');
    expect(await load('openai')).toEqual({ apiKey: '' });
    expect(vault.document.keys).toEqual([]);
    expect(stored.has('settings.openaiLive.apiKey')).toBe(false);
  });

  it('is never named in a report', async () => {
    useLogStore.getState().setEnabled(true);
    stored.set('settings.openai.apiKey', 'sk-old');
    launch({ write: async () => { throw new Error('denied'); } });
    await load('openai');
    useLogStore.getState().flushPendingLogs();
    const logs = JSON.stringify(useLogStore.getState().allLogs);
    useLogStore.getState().setEnabled(false);
    expect(logs).toContain('denied');
    expect(logs).not.toContain('sk-old');
  });

  it('stays the text it was', async () => {
    // As storage without a string default hands them back.
    stored.set('settings.openai.apiKey', 123456);
    stored.set('settings.gemini.apiKey', true);
    expect(await load('openai')).toEqual({ apiKey: '123456' });
    expect(await load('gemini')).toEqual({ apiKey: 'true' });
  });

  it('is taken from an older place only while the shared one was never stored', async () => {
    stored.set('settings.openaiLive.apiKey', 'sk-live');
    expect(await load('openai')).toEqual({ apiKey: 'sk-live' });
    launch();
    vault = memoryBackend();
    stored.clear();
    stored.set('settings.openai.apiKey', '');
    stored.set('settings.openaiLive.apiKey', 'sk-live');
    expect(await load('openai')).toEqual({ apiKey: '' });
  });

  it('keeps what only works with it: every region\'s Soniox key, and the region', async () => {
    stored.set('settings.soniox.apiKey', 'us');
    stored.set('settings.soniox.apiKeyEu', 'eu');
    stored.set('settings.soniox.region', 'eu');
    expect(await load('soniox')).toMatchObject({ apiKey: 'us', apiKeyEu: 'eu' });
    expect(vault.document.keys).toEqual([expect.objectContaining({ values: { apiKey: 'us', apiKeyEu: 'eu' }, with: { region: 'eu' } })]);
  });

  it('leaves out a setting never stored', async () => {
    stored.set('settings.soniox.apiKey', 'us');
    await load('soniox');
    expect(vault.document.keys[0].with).toEqual({});
  });

  it('entered in an older version of the desktop app, becomes the one in use', async () => {
    vault = memoryBackend({ version: 1, migrated: { openai: 'a' }, keys: [key('a', 'sk-first')] });
    stored.set('settings.openai.keyId', 'a');
    stored.set('settings.openai.apiKey', 'sk-second');
    expect(await load('openai')).toEqual({ apiKey: 'sk-second' });
    expect(vault.document.keys).toHaveLength(2);
    expect(stored.has('settings.openai.apiKey')).toBe(false);
  });
});

describe('nothing to move', () => {
  it('writes nothing', async () => {
    const write = vi.fn();
    launch({ write });
    await migrateAll(PROVIDERS);
    expect(write).not.toHaveBeenCalled();
    expect(setSetting).not.toHaveBeenCalled();
    expect(removeSettings).not.toHaveBeenCalled();
  });

  it('moves nothing while the vault cannot be read', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    const write = vi.fn();
    launch({ read: async () => ({ state: 'unreadable' }), write });
    await load('openai');
    expect(write).not.toHaveBeenCalled();
    expect(stored.get('settings.openai.apiKey')).toBe('sk-old');
    expect(useKeyStore.getState().state).toBe('unreadable');
  });

  it('moves once Try again reads the vault, in the same launch', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let locked = true;
    launch({ read: async () => (locked ? { state: 'unreadable' } : vault.read()) });
    await load('openai');
    await retryKeys(PROVIDERS);
    expect(entry('openai').credentials).toEqual({ apiKey: '' });
    locked = false;
    await retryKeys(PROVIDERS);
    expect(entry('openai').credentials).toEqual({ apiKey: 'sk-old' });
    expect(vault.document.keys).toHaveLength(1);
    expect([...stored.values()]).not.toContain('sk-old');
  });

  it('moves them too when Try again stores a change over a vault that could not be read', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let locked = true;
    let refuse = true;
    launch({
      read: async () => (locked ? { state: 'unreadable' } : vault.read()),
      // The unreadable file replaced: what is read next is the new one.
      write: async (next, before) => { if (refuse) throw new Error('denied'); await vault.write(next, before); locked = false; },
    });
    await load('openai');
    expect(await changeVault((d) => ({ ...d, keys: [...d.keys, key('g', 'gm', 'gemini')] }))).toBe(false);
    expect(useKeyStore.getState()).toMatchObject({ state: 'unreadable', unsaved: true });
    refuse = false;
    await retryKeys(PROVIDERS);
    expect(useKeyStore.getState()).toMatchObject({ state: 'ok', unsaved: false });
    expect(entry('openai').credentials).toEqual({ apiKey: 'sk-old' });
    expect([...stored.values()]).not.toContain('sk-old');
  });

  it('leaves in use the key the user entered while Try again was moving the old one', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let locked = true;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let held = false;
    launch({
      read: async () => (locked ? { state: 'unreadable' } : vault.read()),
      write: async (next, before) => { if (!held) { held = true; await gate; } await vault.write(next, before); },
    });
    await load('openai');
    locked = false;
    const retry = retryKeys(PROVIDERS);
    await vi.waitFor(() => expect(held).toBe(true));
    useProviderStore.getState().setCredential(byId('openai'), 'apiKey', 'sk-new');
    open();
    await retry;
    await useProviderStore.getState().flush();
    expect(entry('openai').credentials).toEqual({ apiKey: 'sk-new' });
    // The old one is stored all the same, and its plain copy gone.
    expect(vault.document.keys.map((k) => k.values.apiKey).sort()).toEqual(['sk-new', 'sk-old']);
    expect([...stored.values()]).not.toContain('sk-old');
  });

  it('leaves in use the key in use that the user edits while Try again moves an old one', async () => {
    vault = memoryBackend({ version: 1, migrated: {}, keys: [key('x', 'sk-in-use')] });
    stored.set('settings.openai.keyId', 'x');
    stored.set('settings.openai.apiKey', 'sk-old');
    let locked = true;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let held = false;
    launch({
      read: async () => (locked ? { state: 'unreadable' } : vault.read()),
      write: async (next, before) => { if (!held) { held = true; await gate; } await vault.write(next, before); },
    });
    await load('openai');
    locked = false;
    const retry = retryKeys(PROVIDERS);
    await vi.waitFor(() => expect(held).toBe(true));
    useProviderStore.getState().setCredential(byId('openai'), 'apiKey', 'sk-edited');
    open();
    await retry;
    await useProviderStore.getState().flush();
    expect(entry('openai').credentials).toEqual({ apiKey: 'sk-edited' });
    expect(useKeyStore.getState().refs.openai).toBe('x');
  });

  it('leaves in use the key the user enters while Try again reads the old one', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let locked = true;
    launch({ read: async () => (locked ? { state: 'unreadable' } : vault.read()) });
    await load('openai');
    locked = false;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let held = false;
    getSetting.mockImplementation(async (k: string, def: unknown) => {
      const value = stored.has(k) ? stored.get(k) : def;
      // Read as text, the second time.
      if (k === 'settings.openai.apiKey' && def === '' && !held) { held = true; await gate; }
      return value;
    });
    const retry = retryKeys(PROVIDERS);
    await vi.waitFor(() => expect(held).toBe(true));
    useProviderStore.getState().setCredential(byId('openai'), 'apiKey', 'sk-new');
    expect(await useProviderStore.getState().flush()).toBe(true);
    open();
    await retry;
    expect(entry('openai').credentials).toEqual({ apiKey: 'sk-new' });
    const inUse = vault.document.keys.find((k) => k.values.apiKey === 'sk-new')!.id;
    expect(useKeyStore.getState().refs.openai).toBe(inUse);
    expect(stored.get('settings.openai.keyId')).toBe(inUse);
    // The old one is stored all the same.
    expect(vault.document.keys.map((k) => k.values.apiKey).sort()).toEqual(['sk-new', 'sk-old']);
    expect([...stored.values()]).not.toContain('sk-old');
  });

  it('moves them when Try again stored the change but a step after it failed', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    let locked = true;
    let refuse = true;
    launch({
      read: async () => (locked ? { state: 'unreadable' } : vault.read()),
      write: async (next, before) => { if (refuse) throw new Error('denied'); await vault.write(next, before); locked = false; },
    });
    await load('openai');
    let afterOk = false;
    expect(await changeVault((d) => ({ ...d, keys: [...d.keys, key('g', 'gm', 'gemini')] }), { after: async () => afterOk })).toBe(false);
    refuse = false;
    await retryKeys(PROVIDERS);
    // The other change's step is still to be done, and said so.
    expect(useKeyStore.getState()).toMatchObject({ state: 'ok', unsaved: true });
    expect(entry('openai').credentials).toEqual({ apiKey: 'sk-old' });
    // The step that failed was another change's: this one is named and its plain copy gone all the same.
    expect(stored.get('settings.openai.keyId')).toBe(vault.document.migrated.openai);
    expect([...stored.values()]).not.toContain('sk-old');
    afterOk = true;
  });
});

describe('every service at launch', () => {
  it('moves the keys of services nobody opens', async () => {
    stored.set('settings.gemini.apiKey', 'gm');
    stored.set('settings.palabraai.clientId', 'id');
    stored.set('settings.palabraai.clientSecret', 'secret');
    stored.set('settings.palabraai.authMode', 'app');
    await migrateAll(PROVIDERS);
    const doc: VaultDocument = vault.document;
    expect(doc.keys.map((k) => k.place).sort()).toEqual(['gemini', 'palabraai']);
    expect(doc.keys.find((k) => k.place === 'palabraai')).toMatchObject({ values: { clientId: 'id', clientSecret: 'secret' }, with: { authMode: 'app' } });
    expect([...stored.values()]).not.toContain('secret');
  });
});

describe('in the extension', () => {
  it('keeps the plain copies for a computer that has not updated, and is done once', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    launch({}, false);
    expect(await load('openai')).toEqual({ apiKey: 'sk-old' });
    expect(vault.document.keys[0].id).toBe('migrated-openai');
    expect(stored.get('settings.openai.apiKey')).toBe('sk-old');
    // The other computer, not updated, stores another one: this one keeps its own.
    stored.set('settings.openai.apiKey', 'sk-theirs');
    launch({}, false);
    expect(await load('openai')).toEqual({ apiKey: 'sk-old' });
    expect(vault.document.keys).toHaveLength(1);
  });

  it('never undoes a key replaced on another computer', async () => {
    vault = memoryBackend({ version: 1, migrated: {}, keys: [key('migrated-openai', 'sk-new')] });
    stored.set('settings.openai.apiKey', 'sk-old');
    launch({}, false);
    expect(await load('openai')).toEqual({ apiKey: 'sk-new' });
    expect(vault.document.keys).toEqual([key('migrated-openai', 'sk-new')]);
  });

  it('leaves the key in use when an older copy turns up later', async () => {
    vault = memoryBackend({ version: 1, migrated: {}, keys: [key('a', 'sk-mine')] });
    stored.set('settings.openai.keyId', 'a');
    stored.set('settings.openai.apiKey', 'sk-old');
    launch({}, false);
    expect(await load('openai')).toEqual({ apiKey: 'sk-mine' });
  });

  it('a key removed is gone from the plain copies too', async () => {
    stored.set('settings.openai.apiKey', 'sk-old');
    stored.set('settings.openaiLive.apiKey', 'sk-older');
    launch({}, false);
    await load('openai');
    useProviderStore.getState().setCredential(byId('openai'), 'apiKey', '');
    expect(await useProviderStore.getState().flush()).toBe(true);
    expect(vault.document.keys).toEqual([]);
    expect([...stored.keys()].filter((k) => k.endsWith('apiKey'))).toEqual([]);
    launch({}, false);
    expect(await load('openai')).toEqual({ apiKey: '' });
  });
});
