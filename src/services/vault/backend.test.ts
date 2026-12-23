import { afterEach, describe, expect, it, vi } from 'vitest';
import { setVaultBackend, vaultBackend } from './backend';

describe('vaultBackend', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).chrome;
    delete (window as { electron?: unknown }).electron;
    delete (window as { require?: unknown }).require;
  });
  it('is the system\'s in the desktop app, the browser\'s in the extension, and plain elsewhere', async () => {
    setVaultBackend(null);
    expect(await vaultBackend().read()).toMatchObject({ protection: 'plain' });

    setVaultBackend(null);
    (globalThis as Record<string, unknown>).chrome = { runtime: { id: 'x' }, storage: { sync: {}, local: {}, onChanged: { addListener() {} } } };
    expect(vaultBackend().migratedId('gemini')).toBe('migrated-gemini');
    delete (globalThis as Record<string, unknown>).chrome;

    setVaultBackend(null);
    (window as { require?: unknown }).require = () => {};
    (window as { electron?: unknown }).electron = { invoke: vi.fn(async () => ({ ok: true, state: 'empty', protection: 'os' })) };
    expect(await vaultBackend().read()).toMatchObject({ protection: 'os' });
  });
});
