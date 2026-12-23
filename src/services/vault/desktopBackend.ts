import { EMPTY_VAULT, parseVault } from '../../lib/keys/types';
import type { VaultBackend, VaultProtection, VaultRead } from './backend';

type Invoke = (channel: string, data?: unknown) => Promise<unknown>;

/** What the main process answers (`electron/secret-vault.js`). */
type ReadAnswer = { ok: true; state: 'empty' | 'ok' | 'unreadable'; text?: string; protection: VaultProtection } | { ok: false; error: string };
type WriteAnswer = { ok: true } | { ok: false; error: string };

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
        if (answer.state === 'unreadable') return { state: 'unreadable', bySystem: true };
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
      if (!answer?.ok) throw new Error(answer?.error ?? 'the desktop app did not answer');
      foreign = false;
    },
    removesOld: true,
    migratedId: () => crypto.randomUUID(),
  };
}
