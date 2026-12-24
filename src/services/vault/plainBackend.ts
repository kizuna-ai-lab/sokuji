import { EMPTY_VAULT, parseVault } from '../../lib/keys/types';
import type { VaultBackend, VaultRead } from './backend';

export const PLAIN_VAULT_KEY = 'sokuji.secretVault';

/** The vault of a page that is neither the desktop app nor the extension: one plain `localStorage` value. */
export function plainBackend(): VaultBackend {
  const read = async (): Promise<VaultRead> => {
    try {
      const raw = localStorage.getItem(PLAIN_VAULT_KEY);
      if (raw === null) return { state: 'ok', document: EMPTY_VAULT, protection: 'plain' };
      const document = parseVault(JSON.parse(raw));
      if (document) return { state: 'ok', document, protection: 'plain' };
    } catch {
      // Damaged, or kept from the page: unreadable, as another version is.
    }
    return { state: 'unreadable' };
  };
  return {
    read,
    async write(next, _before, options) {
      if (!options?.replaceUnreadable && (await read()).state === 'unreadable') throw new Error('the stored keys could not be read');
      localStorage.setItem(PLAIN_VAULT_KEY, JSON.stringify(next));
    },
    removesOld: false,
    migratedId: () => crypto.randomUUID(),
  };
}
