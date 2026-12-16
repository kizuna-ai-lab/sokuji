import { describe, it, expect, afterEach, vi } from 'vitest';
import { SettingsService } from './SettingsService';

/**
 * `setSetting` is typed `Promise<SettingsOperationResult>` — a result, not a
 * rejection. It did not honour that in the extension build: the Chrome branch
 * `return new Promise(...)`s from inside the `try` WITHOUT awaiting, so a
 * synchronous throw inside the executor (a `chrome.storage` binding that has
 * gone away after "Extension context invalidated") rejected straight past the
 * catch. Only the localStorage branch was fully converted.
 *
 * That mattered because it made the contract ambiguous: 31 call sites wrapped
 * the call in `.catch(...)` for a rejection that the Electron build could never
 * produce, while none of them read `result.success` — so the failure the service
 * actually reports was dropped everywhere, and the one it was guarded against
 * only existed on one platform.
 */
const withChromeStorage = (set: (key: unknown, cb: () => void) => void) => {
  (globalThis as Record<string, unknown>).chrome = {
    storage: { sync: { set, get: (_k: unknown, cb: (r: unknown) => void) => cb({}) } },
    runtime: { lastError: undefined },
  };
};

describe('SettingsService.getSetting', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  // The same un-awaited-promise shape as setSetting had. A getter that takes a
  // default must not be able to reject: every caller treats it as total.
  it('falls back to the default when chrome.storage throws synchronously', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (globalThis as Record<string, unknown>).chrome = {
      storage: { sync: { get: () => { throw new Error('Extension context invalidated.'); }, set: (_k: unknown, cb: () => void) => cb() } },
      runtime: { lastError: undefined },
    };

    await expect(new SettingsService().getSetting('settings.common.textOnly', true))
      .resolves.toBe(true);
  });

  it('falls back to the default when the chrome.storage binding is gone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (globalThis as Record<string, unknown>).chrome = {
      storage: { sync: { get: undefined, set: (_k: unknown, cb: () => void) => cb() } },
      runtime: { lastError: undefined },
    };

    await expect(new SettingsService().getSetting('settings.common.textOnly', 'fallback'))
      .resolves.toBe('fallback');
  });
});

// A caller that must tell "nothing stored" from "could not read" (the feature prompts, which fail closed) asks strictly.
describe('SettingsService.getSetting, strict', () => {
  afterEach(() => {
    localStorage.clear();
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  it('rejects when localStorage cannot be read (Electron path), where a plain read falls back to the default', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError: storage is disabled');
    });
    const service = new SettingsService();

    await expect(service.getSetting('prompts.historyVisited', false, { strict: true })).rejects.toThrow('storage is disabled');
    expect(warn).not.toHaveBeenCalled();
    await expect(service.getSetting('prompts.historyVisited', false)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rejects when chrome.storage throws or reports an error', async () => {
    (globalThis as Record<string, unknown>).chrome = {
      storage: { sync: { get: () => { throw new Error('Extension context invalidated.'); }, set: (_k: unknown, cb: () => void) => cb() } },
      runtime: { lastError: undefined },
    };
    await expect(new SettingsService().getSetting('prompts.historyVisited', false, { strict: true })).rejects.toThrow('Extension context invalidated');

    (globalThis as Record<string, unknown>).chrome = {
      storage: { sync: { get: (_k: unknown, cb: (r: unknown) => void) => {
        (globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } }).chrome.runtime.lastError = { message: 'read quota exceeded' };
        cb({});
      }, set: (_k: unknown, cb: () => void) => cb() } },
      runtime: { lastError: undefined },
    };
    await expect(new SettingsService().getSetting('prompts.historyVisited', false, { strict: true })).rejects.toThrow('read quota exceeded');
  });

  it('answers the default for a key never stored, and the stored value otherwise', async () => {
    const service = new SettingsService();
    await expect(service.getSetting('prompts.batchSeen', '', { strict: true })).resolves.toBe('');
    await service.setSetting('prompts.batchSeen', 'try-features-1');
    await expect(service.getSetting('prompts.batchSeen', '', { strict: true })).resolves.toBe('try-features-1');
  });
});

describe('SettingsService localStorage round trips', () => {
  afterEach(() => {
    localStorage.clear();
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  it.each([
    '123456',
    'true',
    'false',
    'null',
    '[]',
    '{}',
    '"quoted"',
  ])('preserves the JSON-looking string %j exactly', async (value) => {
    const service = new SettingsService();
    const key = 'settings.test.opaqueString';

    await expect(service.setSetting(key, value)).resolves.toMatchObject({ success: true });
    expect(localStorage.getItem(key)).toBe(value);

    const restored = await service.getSetting(key, '');
    expect(restored).toBe(value);
    expect(typeof restored).toBe('string');
  });

  it.each([
    ['boolean', true],
    ['number', 123456],
    ['array', ['one', 'two']],
    ['object', { enabled: true }],
  ])('keeps parsing a stored %s value', async (_label, value) => {
    const service = new SettingsService();
    const key = 'settings.test.structuredValue';

    await expect(service.setSetting(key, value)).resolves.toMatchObject({ success: true });
    await expect(service.getSetting(key, null)).resolves.toEqual(value);
  });
});

describe('SettingsService.setSetting', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  it('resolves { success: false } when chrome.storage throws synchronously', async () => {
    withChromeStorage(() => {
      throw new Error('Extension context invalidated.');
    });

    const result = await new SettingsService().setSetting('settings.common.textOnly', true);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Extension context invalidated');
  });

  it('resolves { success: false } when the chrome.storage binding is gone', async () => {
    (globalThis as Record<string, unknown>).chrome = {
      storage: { sync: { set: undefined, get: (_k: unknown, cb: (r: unknown) => void) => cb({}) } },
      runtime: { lastError: undefined },
    };

    const result = await new SettingsService().setSetting('settings.common.textOnly', true);

    expect(result.success).toBe(false);
  });

  it('reports chrome.runtime.lastError as a failed result', async () => {
    withChromeStorage((_key, cb) => {
      const g = globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } };
      g.chrome.runtime.lastError = { message: 'QUOTA_BYTES_PER_ITEM quota exceeded' };
      cb();
    });

    const result = await new SettingsService().setSetting('settings.common.textOnly', true);

    expect(result.success).toBe(false);
    expect(result.error).toContain('quota exceeded');
  });

  it('resolves { success: true } on a normal write', async () => {
    withChromeStorage((_key, cb) => cb());

    const result = await new SettingsService().setSetting('settings.common.textOnly', true);

    expect(result.success).toBe(true);
  });

  it('resolves { success: false } when localStorage throws (Electron path)', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const result = await new SettingsService().setSetting('settings.common.textOnly', true);

    expect(result.success).toBe(false);
    expect(result.error).toContain('QuotaExceededError');
  });
});

// Review: chrome.storage.sync takes 8 KB an item and 120 writes a minute; the word list and the session background
// outgrow that, so the extension keeps them in chrome.storage.local.
describe('SettingsService in the extension, for the word list', () => {
  afterEach(() => { delete (globalThis as Record<string, unknown>).chrome; });

  it('writes and reads the word list and the session background in local storage, the rest in sync', async () => {
    const areas: Record<'sync' | 'local', Record<string, unknown>> = { sync: {}, local: {} };
    const area = (name: 'sync' | 'local') => ({
      set: (items: Record<string, unknown>, cb: () => void) => { Object.assign(areas[name], items); cb(); },
      get: (key: string, cb: (r: Record<string, unknown>) => void) => cb(key in areas[name] ? { [key]: areas[name][key] } : {}),
    });
    (globalThis as Record<string, unknown>).chrome = { storage: { sync: area('sync'), local: area('local') }, runtime: { lastError: undefined } };
    const service = new SettingsService();
    await service.setSetting('settings.words', { version: 1, entries: [{ written: 'Sokuji' }] });
    await service.setSetting('settings.sessionBackground', 'x'.repeat(20_000));
    await service.setSetting('settings.common.textOnly', true);
    expect(Object.keys(areas.local).sort()).toEqual(['settings.sessionBackground', 'settings.words']);
    expect(Object.keys(areas.sync)).toEqual(['settings.common.textOnly']);
    expect(await service.getSetting('settings.words', null)).toEqual({ version: 1, entries: [{ written: 'Sokuji' }] });
    expect(await service.getSetting('settings.sessionBackground', '')).toHaveLength(20_000);
  });

  it('keeps the voice-only lease this device holds in local storage: it must not follow the account to another device', async () => {
    const areas: Record<'sync' | 'local', Record<string, unknown>> = { sync: {}, local: {} };
    const area = (name: 'sync' | 'local') => ({
      set: (items: Record<string, unknown>, cb: () => void) => { Object.assign(areas[name], items); cb(); },
      get: (key: string, cb: (r: Record<string, unknown>) => void) => cb(key in areas[name] ? { [key]: areas[name][key] } : {}),
    });
    (globalThis as Record<string, unknown>).chrome = { storage: { sync: area('sync'), local: area('local') }, runtime: { lastError: undefined } };
    const service = new SettingsService();
    const { VOICE_LEASE_KEY } = await import('../providers/soniox/voiceLeaseMemory');
    await service.setSetting(VOICE_LEASE_KEY, { leaseId: 'lease-1', apiUrl: 'https://api.test' });
    expect(Object.keys(areas.local)).toEqual([VOICE_LEASE_KEY]);
    expect(areas.sync).toEqual({});
    expect(await service.getSetting(VOICE_LEASE_KEY, null)).toEqual({ leaseId: 'lease-1', apiUrl: 'https://api.test' });
    await service.setSetting(VOICE_LEASE_KEY, null);
    expect(await service.getSetting(VOICE_LEASE_KEY, null)).toBeNull();
  });
});


describe('SettingsService.setSettings', () => {
  afterEach(() => {
    localStorage.clear();
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  const extension = (syncError?: string) => {
    const syncSet = vi.fn((_items: Record<string, unknown>, cb: () => void) => {
      const g = globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } };
      g.chrome.runtime.lastError = syncError ? { message: syncError } : undefined;
      cb();
    });
    const localSet = vi.fn((_items: Record<string, unknown>, cb: () => void) => cb());
    (globalThis as Record<string, unknown>).chrome = {
      storage: { sync: { set: syncSet, get: vi.fn() }, local: { set: localSet, get: vi.fn() } },
      runtime: { lastError: undefined },
    };
    return { syncSet, localSet };
  };

  it('writes a batch with one set per storage area in the extension', async () => {
    const { syncSet, localSet } = extension();
    const service = new SettingsService();
    await expect(service.setSettings({
      'audio.mode': 'both',
      'settings.words': { version: 1, entries: [] },
      'settings.sessionPresets': { version: 1, current: null, presets: [] },
    })).resolves.toMatchObject({ success: true });
    expect(syncSet).toHaveBeenCalledTimes(1);
    expect(syncSet).toHaveBeenCalledWith({ 'audio.mode': 'both' }, expect.any(Function));
    expect(localSet).toHaveBeenCalledTimes(1);
    expect(Object.keys(localSet.mock.calls[0][0]).sort()).toEqual(['settings.sessionPresets', 'settings.words']);
  });

  it('answers the first lastError of a batch as the failure', async () => {
    extension('QUOTA_BYTES quota exceeded');
    const service = new SettingsService();
    await expect(service.setSettings({ 'audio.mode': 'both' })).resolves.toEqual({
      success: false,
      error: 'QUOTA_BYTES quota exceeded',
    });
  });

  it('writes a batch in Electron as setSetting writes each value', async () => {
    const service = new SettingsService();
    await expect(service.setSettings({ 'audio.mode': 'both', 'audio.isMicMuted': true })).resolves.toMatchObject({ success: true });
    expect(localStorage.getItem('audio.mode')).toBe('both');
    expect(localStorage.getItem('audio.isMicMuted')).toBe('true');
  });

  it('an empty batch writes nothing and succeeds', async () => {
    const { syncSet, localSet } = extension();
    const service = new SettingsService();
    await expect(service.setSettings({})).resolves.toMatchObject({ success: true });
    expect(syncSet).not.toHaveBeenCalled();
    expect(localSet).not.toHaveBeenCalled();
  });

  it('keeps the session presets in local storage', async () => {
    const { syncSet, localSet } = extension();
    const service = new SettingsService();
    await service.setSetting('settings.sessionPresets', { version: 1, current: null, presets: [] });
    expect(syncSet).not.toHaveBeenCalled();
    expect(localSet).toHaveBeenCalledTimes(1);
  });
});
