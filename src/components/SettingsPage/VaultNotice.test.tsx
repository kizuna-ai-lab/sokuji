import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { EMPTY_VAULT } from '../../lib/keys/types';
import { RefusedBySystem, setVaultBackend, type VaultProtection, type VaultRead } from '../../services/vault/backend';
import { memoryBackend } from '../../services/vault/memoryBackend';
import { changeVault, loadVault } from '../../stores/keyStore';
import { VaultNotice } from './VaultNotice';

let read: VaultRead;
const ok = (protection: VaultProtection): VaultRead => ({ state: 'ok', document: EMPTY_VAULT, protection });

const invoke = vi.fn(async (_channel: string) => undefined);
beforeEach(() => {
  setVaultBackend({ ...memoryBackend(), read: async () => read });
  invoke.mockClear();
  Object.assign(window, { electron: { invoke } });
});
afterEach(() => { cleanup(); Reflect.deleteProperty(window, 'electron'); });

describe('the notice about the saved keys', () => {
  it('says the keychain kept them from being read, and that a restart asks it again', async () => {
    read = { state: 'unreadable', bySystem: true };
    await loadVault();
    render(<VaultNotice />);
    expect(screen.getByRole('status')).toHaveTextContent("Your saved keys could not be read: the system's keychain is locked or refused. They are still there. The system is asked again when Sokuji restarts.");
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restart Sokuji' }));
    expect(invoke).toHaveBeenCalledWith('relaunch-app');
  });

  it('names no keychain when that is not what kept them from being read, and goes once Try again reads them', async () => {
    read = { state: 'unreadable' };
    await loadVault();
    render(<VaultNotice />);
    expect(screen.getByRole('status').querySelector('p')).toHaveTextContent(/^Your saved keys could not be read\. They are still there\.$/);
    read = ok('os');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('says the keychain kept a change from being stored, and that a restart asks it again', async () => {
    read = ok('os');
    setVaultBackend({ ...memoryBackend(), read: async () => read, write: async () => { throw new RefusedBySystem('refused'); } });
    await loadVault();
    expect(await changeVault((d) => d)).toBe(false);
    render(<VaultNotice />);
    expect(screen.getByRole('status')).toHaveTextContent("Your last change to the keys could not be saved: the system's keychain is locked or refused. If you close Sokuji now, it is lost. The system is asked again when Sokuji restarts.");
    expect(screen.getByRole('button', { name: 'Restart Sokuji' })).toBeInTheDocument();
  });

  it('says that a change was not stored, and goes once Try again stores it', async () => {
    read = ok('none');
    let refuse = true;
    setVaultBackend({ ...memoryBackend(), read: async () => read, write: async () => { if (refuse) throw new Error('denied'); } });
    await loadVault();
    expect(await changeVault((d) => d)).toBe(false);
    render(<VaultNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('Your last change to the keys could not be saved. If you close Sokuji now, it is lost.');
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('This computer has no keyring'));
  });

  it('says when nothing protects them', async () => {
    read = ok('none');
    await loadVault();
    render(<VaultNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('This computer has no keyring, so the keys saved here are not protected by the system.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['os', 'account', 'plain'] as const)('says nothing for %s', async (protection) => {
    read = ok(protection);
    await loadVault();
    const { container } = render(<VaultNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is in every catalog', () => {
    const root = 'src/locales';
    for (const lang of readdirSync(root).filter((f) => statSync(`${root}/${f}`).isDirectory())) {
      const c = JSON.parse(readFileSync(`${root}/${lang}/translation.json`, 'utf8'));
      const a = c.settingsPage.accounts;
      for (const text of [a.vaultUnreadable, a.vaultUnreadableOther, a.vaultUnsaved, a.vaultUnsavedRefused, a.vaultAskedAtRestart, a.vaultRestart, a.vaultRetry, a.vaultUnprotected, a.keyUnreadable, c.setup.credentials.ownKeyDescExtension]) {
        expect(text, lang).toEqual(expect.any(String));
      }
    }
  });
});
