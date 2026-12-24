import { EMPTY_VAULT, parseVault } from '../../lib/keys/types';
import { RefusedBySystem, type VaultBackend, type VaultProtection, type VaultRead } from './backend';

type Invoke = (channel: string, data?: unknown) => Promise<unknown>;

/** What the main process answers (`electron/secret-vault.js`). `cause`, with `unreadable`: the file, or the system's decryption. */
type ReadAnswer =
  | { ok: true; state: 'empty' | 'ok' | 'unreadable'; text?: string; cause?: 'file' | 'system'; protection: VaultProtection }
  | { ok: false; error: string };
/** `cause: 'system'`: the system would not encrypt the keys. */
type WriteAnswer = { ok: true } | { ok: false; error: string; cause?: 'system' };

/** The desktop's vault: a file the system encrypts, read and written by the main process. */
export function desktopBackend(invoke: Invoke): VaultBackend {
  /** What was read is of another version or damaged: the main process sees only text, so it cannot refuse the write itself. */
  let foreign = false;
  return {
    async read(): Promise<VaultRead> {
      foreign = false;
      try {
        const answer = (await invoke('secrets-read')) as ReadAnswer | undefined;
        if (!answer?.ok) return { state: 'unreadable' };
        // The keychain is named only when the system would not decrypt the file: one that could not be read is no question of its.
        if (answer.state === 'unreadable') return answer.cause === 'system' ? { state: 'unreadable', bySystem: true } : { state: 'unreadable' };
        if (answer.state === 'empty') return { state: 'ok', document: EMPTY_VAULT, protection: answer.protection };
        foreign = true;
        const document = parseVault(JSON.parse(answer.text ?? ''));
        if (!document) return { state: 'unreadable' };
        foreign = false;
        return { state: 'ok', document, protection: answer.protection };
      } catch {
        return { state: 'unreadable' };
      }
    },
    async write(next, _before, options) {
      const replaceUnreadable = options?.replaceUnreadable === true;
      if (foreign && !replaceUnreadable) throw new Error('the stored keys are of another version or damaged');
      const answer = (await invoke('secrets-write', { text: JSON.stringify(next), replaceUnreadable })) as WriteAnswer | undefined;
      if (!answer?.ok) {
        const message = answer?.error ?? 'the desktop app did not answer';
        throw answer?.cause === 'system' ? new RefusedBySystem(message) : new Error(message);
      }
      foreign = false;
    },
    removesOld: true,
    migratedId: () => crypto.randomUUID(),
  };
}
