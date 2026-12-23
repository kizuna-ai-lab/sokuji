import { EMPTY_VAULT, type VaultDocument } from '../../lib/keys/types';
import type { VaultBackend } from './backend';

/** A vault in memory, for tests: `document` is what is stored. */
export function memoryBackend(document: VaultDocument = EMPTY_VAULT): VaultBackend & { document: VaultDocument } {
  const backend = {
    document,
    async read() { return { state: 'ok' as const, document: backend.document, protection: 'plain' as const }; },
    async write(next: VaultDocument) { backend.document = structuredClone(next); },
    removesOld: false,
    migratedId: () => crypto.randomUUID(),
  };
  return backend;
}
