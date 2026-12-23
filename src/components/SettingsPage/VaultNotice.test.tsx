import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { EMPTY_VAULT } from '../../lib/keys/types';
import { setVaultBackend, type VaultProtection, type VaultRead } from '../../services/vault/backend';
import { memoryBackend } from '../../services/vault/memoryBackend';
import { changeVault, loadVault } from '../../stores/keyStore';
import { VaultNotice } from './VaultNotice';

let read: VaultRead;
const ok = (protection: VaultProtection): VaultRead => ({ state: 'ok', document: EMPTY_VAULT, protection });

beforeEach(() => { setVaultBackend({ ...memoryBackend(), read: async () => read }); });
afterEach(() => cleanup());

describe('the notice about the saved keys', () => {
  it('says they could not be read, and goes once Try again reads them', async () => {
    read = { state: 'unreadable', bySystem: true };
    await loadVault();
    render(<VaultNotice />);
    expect(screen.getByRole('status')).toHaveTextContent("Your saved keys could not be read: the system's keychain is locked or refused. They are still there.");
    read = ok('os');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('names no keychain when that is not what kept them from being read', async () => {
    read = { state: 'unreadable' };
    await loadVault();
    render(<VaultNotice />);
    expect(screen.getByRole('status').querySelector('p')).toHaveTextContent(/^Your saved keys could not be read\. They are still there\.$/);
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
      for (const text of [c.settingsPage.accounts.vaultUnreadable, c.settingsPage.accounts.vaultUnreadableOther, c.settingsPage.accounts.vaultUnsaved, c.settingsPage.accounts.vaultRetry, c.settingsPage.accounts.vaultUnprotected, c.setup.credentials.ownKeyDescExtension]) {
        expect(text, lang).toEqual(expect.any(String));
      }
    }
  });
});
