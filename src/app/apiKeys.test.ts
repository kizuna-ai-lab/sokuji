import { beforeEach, describe, expect, it, vi } from 'vitest';

const { stored, setSetting, removeSettings, occupant } = vi.hoisted(() => ({
  stored: new Map<string, unknown>(), setSetting: vi.fn(), removeSettings: vi.fn(), occupant: { now: null as 'session' | 'trial' | null },
}));
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (k: string, def: unknown) => (stored.has(k) ? stored.get(k) : def),
      setSetting,
      setSettings: async (all: Record<string, unknown>) => { for (const [k, v] of Object.entries(all)) stored.set(k, v); return { success: true }; },
      removeSettings,
    }),
  },
}));
vi.mock('./occupied', async (importOriginal) => ({ ...(await importOriginal<typeof import('./occupied')>()), occupied: { get: () => occupant.now, subscribe: () => () => {} } }));

import type { KeyEntry } from '../lib/keys/types';
import { flushRecording, PRESETS_KEY, usePresetStore, type StoredPresets } from '../lib/presets/store';
import { PROVIDERS } from '../providers/registry';
import { setVaultBackend, type VaultBackend } from '../services/vault/backend';
import { memoryBackend } from '../services/vault/memoryBackend';
import { landVault, useKeyStore } from '../stores/keyStore';
import { useProviderStore } from '../stores/providerStore';
import { useRegionChangeStore } from '../stores/regionChangeStore';
import { addKey, chooseKey, presetsUsing, removeKey, replaceKey, saveKey } from './apiKeys';

const byId = (id: string) => PROVIDERS.find((p) => p.id === id)!;
const GEMINI = byId('gemini');
const SONIOX = byId('soniox');
const VOLC = byId('volcengine_ast2');
const REF = 'settings.gemini.keyId';
const key = (id: string, apiKey: string): KeyEntry => ({ id, place: 'gemini', values: { apiKey }, with: {} });
const entry = (id = 'gemini') => useProviderStore.getState().entries[id];
const values = (id: string) => (stored.get(PRESETS_KEY) as StoredPresets).presets.find((p) => p.id === id)!.values;

let vault: ReturnType<typeof memoryBackend>;
let refuse = false;
async function launch(keys: KeyEntry[], presets: Record<string, Record<string, unknown>> = {}, current: string | null = null, over: Partial<VaultBackend> = {}) {
  vault = memoryBackend({ version: 1, migrated: {}, keys });
  setVaultBackend({
    read: () => vault.read(), removesOld: true, migratedId: () => 'moved',
    write: async (next, before) => { if (refuse) throw new Error('denied'); await vault.write(next, before); }, ...over,
  });
  stored.set(PRESETS_KEY, { version: 1, current, presets: Object.entries(presets).map(([id, v]) => ({ id, name: id, values: v })) });
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
  usePresetStore.setState({ loaded: false, current: null, presets: [], busy: false });
  await usePresetStore.getState().load();
  for (const p of [GEMINI, byId('gemini_text'), SONIOX, VOLC]) await useProviderStore.getState().load(p);
}

beforeEach(() => {
  stored.clear();
  occupant.now = null;
  refuse = false;
  setSetting.mockReset().mockImplementation(async (k: string, v: unknown) => { stored.set(k, v); return { success: true }; });
  removeSettings.mockReset().mockImplementation(async (keys: string[]) => { for (const k of keys) stored.delete(k); return { success: true }; });
  useRegionChangeStore.setState({ ask: async () => true } as never);
});

describe('addKey', () => {
  it('gives the first key to every preset with none, and not to one that names a removed key', async () => {
    await launch([], { a: {}, b: { [REF]: '' }, c: { [REF]: 'gone' } }, 'a');
    expect(await addKey(GEMINI, { values: { apiKey: ' k1\n' } })).toBe('done');
    const [made] = vault.document.keys;
    expect(made).toEqual({ id: expect.any(String), place: 'gemini', values: { apiKey: 'k1' }, with: {} });
    expect(stored.get(REF)).toBe(made.id);
    expect(entry().credentials.apiKey).toBe('k1');
    expect(entry('gemini_text').credentials.apiKey).toBe('k1');
    await vi.waitFor(() => expect(values('a')[REF]).toBe(made.id));
    expect(values('b')[REF]).toBe(made.id);
    expect(values('c')[REF]).toBe('gone');
  });

  it('gives a second key to the current preset only; one that holds none yet keeps the key it used', async () => {
    await launch([key('one', 'k1')], { a: {}, b: { [REF]: 'one' }, c: {}, d: { [REF]: '' } }, 'a');
    await addKey(GEMINI, { values: { apiKey: 'k2' } });
    const id = vault.document.keys[1].id;
    await vi.waitFor(() => expect(values('a')[REF]).toBe(id));
    expect([values('b')[REF], values('c')[REF], values('d')[REF]]).toEqual(['one', 'one', '']);
  });

  it('uses the saved key when the same is pasted with spaces around it', async () => {
    await launch([key('one', 'k1'), key('two', 'k2')]);
    await chooseKey(GEMINI, 'one');
    expect(await addKey(GEMINI, { values: { apiKey: '  k2 \n' } })).toBe('done');
    expect(vault.document.keys).toHaveLength(2);
    expect(stored.get(REF)).toBe('two');
  });

  it('stores what goes with the key, and shows both in one step', async () => {
    await launch([{ id: 'one', place: 'volcengineAST2', values: { apiKey: 'k1' }, with: { authMode: 'apiKey' } }]);
    await chooseKey(VOLC, 'one');
    const seen = new Set<string>();
    const stop = useProviderStore.subscribe((s) => { const e = s.entries.volcengine_ast2; seen.add(`${(e.settings as { authMode: string }).authMode}:${e.credentials.apiKey}${e.credentials.accessToken}`); });
    await addKey(VOLC, { values: { appId: 'app', accessToken: 'tok' }, with: { authMode: 'app' } });
    stop();
    expect([...seen]).toEqual(['app:tok']);
    expect(stored.get('settings.volcengineAST2.authMode')).toBe('app');
    expect(vault.document.keys[1].with).toEqual({ authMode: 'app' });
  });

  it('stores nothing for no key', async () => {
    await launch([]);
    expect(await addKey(GEMINI, { values: { apiKey: ' ' } })).toBe('failed');
    expect(vault.document.keys).toEqual([]);
  });

  it('that cannot be stored is in use for now; the stored choice and the presets stay, and follow once it is', async () => {
    await launch([key('one', 'k1')], { a: { [REF]: 'one' }, b: {} }, 'a');
    stored.set('settings.gemini.apiKey', 'old');
    refuse = true;
    expect(await addKey(GEMINI, { values: { apiKey: 'k2' } })).toBe('failed');
    expect(entry().credentials.apiKey).toBe('k2');
    expect(useKeyStore.getState().unsaved).toBe(true);
    expect([stored.get(REF), values('a')[REF], stored.get('settings.gemini.apiKey')]).toEqual(['one', 'one', 'old']);
    refuse = false;
    expect(await landVault()).toBe(true);
    const id = vault.document.keys[1].id;
    expect(stored.get(REF)).toBe(id);
    expect(values('b')[REF]).toBe('one');
    expect(stored.has('settings.gemini.apiKey')).toBe(false);
  });
});

describe('chooseKey', () => {
  it('brings the settings that go with the key', async () => {
    const soniox = (id: string, field: string, region: string): KeyEntry => ({ id, place: 'soniox', values: { [field]: id }, with: { region } });
    await launch([soniox('us', 'apiKey', 'us'), soniox('eu', 'apiKeyEu', 'eu')]);
    await chooseKey(SONIOX, 'us');
    expect(await chooseKey(SONIOX, 'eu')).toBe('done');
    expect(entry('soniox')).toMatchObject({ settings: { region: 'eu' }, credentials: { apiKey: '', apiKeyEu: 'eu' } });
    expect(stored.get('settings.soniox.region')).toBe('eu');
  });

  it('changes nothing when the region question is declined, or a session starts meanwhile', async () => {
    stored.set('settings.soniox.voice', 'custom-voice-uuid');
    await launch([{ id: 'us', place: 'soniox', values: { apiKey: 'u' }, with: { region: 'us' } }, { id: 'eu', place: 'soniox', values: { apiKeyEu: 'e' }, with: { region: 'eu' } }]);
    await chooseKey(SONIOX, 'us');
    useRegionChangeStore.setState({ ask: async () => false } as never);
    expect(await chooseKey(SONIOX, 'eu')).toBe('declined');
    useRegionChangeStore.setState({ ask: async () => { occupant.now = 'session'; return true; } } as never);
    expect(await chooseKey(SONIOX, 'eu')).toBe('locked');
    occupant.now = null;
    useRegionChangeStore.setState({ ask: async () => { usePresetStore.setState({ busy: true }); return true; } } as never);
    expect(await chooseKey(SONIOX, 'eu')).toBe('locked');
    expect(stored.get('settings.soniox.keyId')).toBe('us');
    expect((entry('soniox').settings as { region: string }).region).toBe('us');
  });

  it('knows no key that was removed meanwhile', async () => {
    await launch([key('one', 'k1')]);
    expect(await chooseKey(GEMINI, 'gone')).toBe('failed');
    expect(entry().credentials.apiKey).toBe('k1');
  });
});

describe('replaceKey', () => {
  it('changes it in place for every preset that names it, with what goes with it', async () => {
    const MODE = 'settings.volcengineAST2.authMode';
    const VREF = 'settings.volcengineAST2.keyId';
    await launch([{ id: 'one', place: 'volcengineAST2', values: { apiKey: 'k1' }, with: { authMode: 'apiKey' } }],
      { a: { [VREF]: 'one', [MODE]: 'apiKey' }, b: { [VREF]: 'one', [MODE]: 'apiKey' }, c: { [VREF]: '', [MODE]: 'apiKey' } }, 'a');
    await replaceKey(VOLC, 'one', { values: { appId: 'app', accessToken: 'tok' }, with: { authMode: 'app' } });
    expect(vault.document.keys).toEqual([{ id: 'one', place: 'volcengineAST2', values: { appId: 'app', accessToken: 'tok' }, with: { authMode: 'app' } }]);
    expect(entry('volcengine_ast2')).toMatchObject({ settings: { authMode: 'app' }, credentials: { apiKey: '', accessToken: 'tok' } });
    expect([values('b')[MODE], values('c')[MODE]]).toEqual(['app', 'apiKey']);
    await vi.waitFor(() => expect(values('a')[MODE]).toBe('app'));
  });

  it('leaves the key in use alone when another is replaced', async () => {
    await launch([key('one', 'k1'), key('two', 'k2')]);
    await chooseKey(GEMINI, 'one');
    await replaceKey(GEMINI, 'two', { values: { apiKey: 'k3' } });
    expect(entry().credentials.apiKey).toBe('k1');
    expect(stored.get(REF)).toBe('one');
    expect(vault.document.keys[1].values).toEqual({ apiKey: 'k3' });
  });

  it('with another saved key joins the two', async () => {
    await launch([key('one', 'k1'), key('two', 'k2')], { a: { [REF]: 'one' }, b: { [REF]: 'one' }, c: { [REF]: 'two' } }, 'a');
    await chooseKey(GEMINI, 'one');
    const seen = new Set<string>();
    const stop = useProviderStore.subscribe((x) => { seen.add(x.entries.gemini.credentials.apiKey); });
    expect(await replaceKey(GEMINI, 'one', { values: { apiKey: 'k2' } })).toBe('done');
    stop();
    expect(seen).not.toContain('');
    expect(vault.document.keys).toEqual([key('two', 'k2')]);
    expect(stored.get(REF)).toBe('two');
    expect([values('b')[REF], values('c')[REF]]).toEqual(['two', 'two']);
    await vi.waitFor(() => expect(values('a')[REF]).toBe('two'));
  });
});

describe('saveKey, for the one field', () => {
  it('changes the only key while there is no preset, and leaves the fields not given', async () => {
    await launch([{ id: 'one', place: 'volcengineAST2', values: { apiKey: 'k1', appId: 'app' }, with: { authMode: 'apiKey' } }]);
    await chooseKey(VOLC, 'one');
    await saveKey(VOLC, { values: { apiKey: 'k2' } });
    expect(vault.document.keys).toEqual([{ id: 'one', place: 'volcengineAST2', values: { apiKey: 'k2', appId: 'app' }, with: { authMode: 'apiKey' } }]);
  });

  it('adds a key once there is a preset, and the first one', async () => {
    await launch([]);
    await saveKey(GEMINI, { values: { apiKey: 'k1' } });
    expect(vault.document.keys).toHaveLength(1);
    await launch([key('one', 'k1')], { a: { [REF]: 'one' } }, 'a');
    await saveKey(GEMINI, { values: { apiKey: 'k2' } });
    expect(vault.document.keys).toEqual([key('one', 'k1'), expect.objectContaining({ values: { apiKey: 'k2' } })]);
  });
});

it('saveKey, with the key in use unchanged, adds none: what the form does not show counts as unchanged', async () => {
  await launch([{ id: 'one', place: 'volcengineAST2', values: { apiKey: 'k1', appId: 'app' }, with: { authMode: 'apiKey' } }], { a: {} }, 'a');
  expect(await saveKey(VOLC, { values: { apiKey: 'k1' }, with: { authMode: 'apiKey' } })).toBe('done');
  expect(vault.document.keys).toHaveLength(1);
});

describe('removeKey', () => {
  it('leaves none where it was named, and the other keys and presets as they are', async () => {
    await launch([key('one', 'k1'), key('two', 'k2')], { a: { [REF]: 'one' }, b: { [REF]: 'one' }, c: { [REF]: 'two' } }, 'a');
    await chooseKey(GEMINI, 'one');
    expect(await removeKey(GEMINI, 'one')).toBe('done');
    expect(vault.document.keys).toEqual([key('two', 'k2')]);
    expect(entry().credentials.apiKey).toBe('');
    expect(stored.get(REF)).toBe('');
    expect([values('b')[REF], values('c')[REF]]).toEqual(['', 'two']);
    await vi.waitFor(() => expect(values('a')[REF]).toBe(''));
  });

  it('that cannot be stored leaves the stored choice and the presets', async () => {
    await launch([key('one', 'k1')], { a: {}, b: { [REF]: 'one' } }, 'a');
    await chooseKey(GEMINI, 'one');
    refuse = true;
    expect(await removeKey(GEMINI, 'one')).toBe('failed');
    expect([stored.get(REF), values('b')[REF]]).toEqual(['one', 'one']);
  });

  it('takes the plain copy an older version of the extension reads with the key made from it, and only then', async () => {
    await launch([key('moved', 'k1'), key('two', 'k2')], {}, null, { removesOld: false });
    stored.set('settings.gemini.apiKey', 'k1');
    await removeKey(GEMINI, 'two');
    expect(stored.has('settings.gemini.apiKey')).toBe(true);
    await removeKey(GEMINI, 'moved');
    expect(stored.has('settings.gemini.apiKey')).toBe(false);
  });
});

it('does nothing during a session or while a preset is applied', async () => {
  await launch([key('one', 'k1'), key('two', 'k2')]);
  await chooseKey(GEMINI, 'one');
  const all = () => Promise.all([addKey(GEMINI, { values: { apiKey: 'x' } }), chooseKey(GEMINI, 'two'), replaceKey(GEMINI, 'one', { values: { apiKey: 'x' } }), removeKey(GEMINI, 'one')]);
  occupant.now = 'session';
  expect(await all()).toEqual(['locked', 'locked', 'locked', 'locked']);
  occupant.now = null;
  usePresetStore.setState({ busy: true });
  expect(await all()).toEqual(['locked', 'locked', 'locked', 'locked']);
  expect(vault.document.keys).toEqual([key('one', 'k1'), key('two', 'k2')]);
  expect(stored.get(REF)).toBe('one');
});

it('presetsUsing takes the current preset by the key in use, the others by the one they name', () => {
  const presets = [{ id: 'a', name: 'a', values: { [REF]: 'one' } }, { id: 'b', name: 'b', values: { [REF]: 'one' } }, { id: 'c', name: 'c', values: {} }, { id: 'd', name: 'd', values: { [REF]: '' } }];
  const names = (id: string) => presetsUsing('gemini', id, { presets, current: 'a' }, { gemini: 'two' }).map((p) => p.id);
  expect(names('one')).toEqual(['b']);
  expect(names('two')).toEqual(['a', 'c']);
});

describe('a preset list that cannot be written', () => {
  it('leaves the key in use stored as it was, says the change is not stored, and a try does it all', async () => {
    stored.set(REF, 'one');
    await launch([key('one', 'k1'), key('two', 'k2')], { a: { [REF]: 'one' }, c: {} }, 'a');
    const write = setSetting.getMockImplementation()!;
    setSetting.mockImplementation(async (k: string, v: unknown) => (k === PRESETS_KEY ? { success: false, error: 'full' } : write(k, v)));
    expect(await chooseKey(GEMINI, 'two')).toBe('failed');
    // C names no key: it used key one, and would take two from the reference.
    expect([stored.get(REF), values('c')]).toEqual(['one', {}]);
    expect(useKeyStore.getState().unsaved).toBe(true);
    setSetting.mockImplementation(write);
    expect(await landVault()).toBe(true);
    expect([stored.get(REF), values('c')[REF], useKeyStore.getState().unsaved]).toEqual(['two', 'one', false]);
  });

  it('says the change is not stored when only the current preset could not record it, and a try records it', async () => {
    stored.set(REF, 'one');
    // Every other preset names its key: only the current one's recording writes the list.
    await launch([key('one', 'k1'), key('two', 'k2')], { a: { [REF]: 'one' } }, 'a');
    // Nothing else waits to be recorded.
    expect(await flushRecording()).toBe(true);
    const write = setSetting.getMockImplementation()!;
    setSetting.mockImplementation(async (k: string, v: unknown) => (k === PRESETS_KEY ? { success: false, error: 'full' } : write(k, v)));
    expect(await chooseKey(GEMINI, 'two')).toBe('failed');
    expect([values('a')[REF], useKeyStore.getState().unsaved]).toEqual(['one', true]);
    setSetting.mockImplementation(write);
    expect(await landVault()).toBe(true);
    expect([values('a')[REF], useKeyStore.getState().unsaved]).toEqual(['two', false]);
  });
});

describe('a change belongs to the preset it was made in', () => {
  const soniox = (id: string, field: string, region: string): KeyEntry => ({ id, place: 'soniox', values: { [field]: id }, with: { region } });
  const S_REF = 'settings.soniox.keyId';
  const S_REGION = 'settings.soniox.region';
  const us = { [S_REF]: 'us', [S_REGION]: 'us' };
  /** Writes of the vault wait until `open`. */
  function held() {
    let open = () => {};
    const gate = new Promise<void>((done) => { open = done; });
    return { open, over: { write: async (next: never, before: never) => { await gate; await vault.write(next, before); } } as Partial<VaultBackend> };
  }
  const switchTo = (id: string) => usePresetStore.getState().switchTo(id, 'settings');
  const two = () => launch([key('one', 'k1'), key('two', 'k2')], { a: { [REF]: 'one' }, b: { [REF]: 'two' } }, 'a');

  it('gets the key when another was switched to before it was stored', async () => {
    const { open, over } = held();
    stored.set(REF, 'one');
    await launch([key('one', 'k1'), key('two', 'k2')], { a: { [REF]: 'one' }, b: { [REF]: 'two' } }, 'a', over);
    const adding = addKey(GEMINI, { values: { apiKey: 'k3' } });
    await switchTo('b');
    expect(usePresetStore.getState().current).toBe('b');
    open();
    expect(await adding).toBe('done');
    const id = vault.document.keys[2].id;
    expect(values('a')[REF]).toBe(id);
    expect([values('b')[REF], stored.get(REF), entry().credentials.apiKey]).toEqual(['two', 'two', 'k2']);
  });

  it('uses the key again once a later try stores it, after switching away and back', async () => {
    stored.set(REF, 'one');
    await two();
    refuse = true;
    expect(await addKey(GEMINI, { values: { apiKey: 'k3' } })).toBe('failed');
    await switchTo('b');
    await switchTo('a');
    refuse = false;
    expect(await landVault()).toBe(true);
    const id = vault.document.keys[2].id;
    expect([stored.get(REF), entry().credentials.apiKey]).toEqual([id, 'k3']);
    await vi.waitFor(() => expect(values('a')[REF]).toBe(id));
    expect(values('b')[REF]).toBe('two');
  });

  it('keeps the newest choice made in it, whichever is stored last', async () => {
    stored.set(REF, 'one');
    await two();
    refuse = true;
    await addKey(GEMINI, { values: { apiKey: 'k3' } });
    await chooseKey(GEMINI, 'one');
    await switchTo('b');
    refuse = false;
    expect(await landVault()).toBe(true);
    expect([values('a')[REF], values('b')[REF], entry().credentials.apiKey]).toEqual(['one', 'two', 'k2']);
  });

  it('changes nothing when another preset is current once the region question is answered', async () => {
    stored.set('settings.soniox.voice', 'custom-voice-uuid');
    stored.set(S_REF, 'us');
    await launch([soniox('us', 'apiKey', 'us')], { a: us, b: us }, 'a');
    useRegionChangeStore.setState({ ask: async () => { await switchTo('b'); return true; } } as never);
    expect(await addKey(SONIOX, { values: { apiKeyEu: 'e' }, with: { region: 'eu' } })).not.toBe('done');
    expect(vault.document.keys).toHaveLength(1);
    expect(entry('soniox')).toMatchObject({ settings: { region: 'us' }, credentials: { apiKey: 'us' } });
  });

  it('a key replaced for the preset switched to meanwhile brings its region there too', async () => {
    const { open, over } = held();
    stored.set(S_REF, 'us');
    await launch([soniox('us', 'apiKey', 'us')], { a: us, b: us }, 'a', over);
    const replacing = replaceKey(SONIOX, 'us', { values: { apiKeyEu: 'e' }, with: { region: 'eu' } });
    await switchTo('b');
    open();
    expect(await replacing).toBe('done');
    expect(entry('soniox')).toMatchObject({ settings: { region: 'eu' }, credentials: { apiKeyEu: 'e' } });
    await vi.waitFor(() => expect([values('a')[S_REGION], values('b')[S_REGION]]).toEqual(['eu', 'eu']));
  });

  it('a region is stored with its key, not before', async () => {
    stored.set(S_REF, 'us');
    await launch([soniox('us', 'apiKey', 'us')], { a: us, b: {} }, 'a');
    refuse = true;
    expect(await addKey(SONIOX, { values: { apiKeyEu: 'e' }, with: { region: 'eu' } })).toBe('failed');
    expect(entry('soniox')).toMatchObject({ settings: { region: 'eu' }, credentials: { apiKeyEu: 'e' } });
    await new Promise((done) => setTimeout(done, 350));
    expect([stored.get(S_REGION) ?? 'us', values('a')[S_REGION]]).toEqual(['us', 'us']);
    refuse = false;
    expect(await landVault()).toBe(true);
    expect(stored.get(S_REGION)).toBe('eu');
    await vi.waitFor(() => expect(values('a')[S_REGION]).toBe('eu'));
  });
});

describe('the same key again, not stored yet', () => {
  it('is stored before it is named', async () => {
    stored.set(REF, 'one');
    await launch([key('one', 'k1')], { a: { [REF]: 'one' } }, 'a');
    refuse = true;
    expect(await addKey(GEMINI, { values: { apiKey: 'k2' } })).toBe('failed');
    expect(await addKey(GEMINI, { values: { apiKey: 'k2' } })).toBe('failed');
    expect(stored.get(REF)).toBe('one');
    refuse = false;
    expect(await addKey(GEMINI, { values: { apiKey: 'k2' } })).toBe('done');
    expect(vault.document.keys.map((k) => k.values.apiKey)).toEqual(['k1', 'k2']);
    expect(stored.get(REF)).toBe(vault.document.keys[1].id);
  });

  it('keeps its plain copy after a move that failed', async () => {
    stored.set('settings.gemini.apiKey', 'k1');
    refuse = true;
    await launch([]);
    expect(entry().credentials.apiKey).toBe('k1');
    expect(await addKey(GEMINI, { values: { apiKey: 'k1' } })).toBe('failed');
    expect(stored.get('settings.gemini.apiKey')).toBe('k1');
    expect(useKeyStore.getState().unsaved).toBe(true);
    refuse = false;
    expect(await landVault()).toBe(true);
    expect(vault.document.keys.map((k) => k.values.apiKey)).toEqual(['k1']);
    expect(stored.has('settings.gemini.apiKey')).toBe(false);
  });
});
