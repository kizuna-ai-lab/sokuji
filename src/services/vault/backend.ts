/**
 * Where the key vault is kept (spec 2026-12-24 §3): a file the system encrypts on the desktop, the browser's storage in
 * the extension, and plain `localStorage` in a page that is neither (development).
 */
import type { VaultDocument } from '../../lib/keys/types';
import { isElectron, isExtension } from '../../utils/environment';
import { desktopBackend } from './desktopBackend';
import { extensionBackend } from './extensionBackend';
import { plainBackend } from './plainBackend';

/** What protects the vault: the system; nothing (a Linux without a keyring); the browser's storage, synced with the account; a development page's plain storage. */
export type VaultProtection = 'os' | 'none' | 'account' | 'plain';

/** An empty vault reads as ok. Unreadable: something is stored that could not be read, so it must not be written over. */
export type VaultRead =
  | { state: 'ok'; document: VaultDocument; protection: VaultProtection }
  /** `bySystem`: what encrypts it refused (a locked keychain). */
  | { state: 'unreadable'; bySystem?: true };

/** A write that what encrypts refused (a locked keychain): the system is asked again only when the app starts again. */
export class RefusedBySystem extends Error {}

export interface VaultBackend {
  read(): Promise<VaultRead>;
  /**
   * Stores `next`; `before` is the document the change was made from. Rejects when it was not stored. Over something
   * unreadable only when asked to (`replaceUnreadable`).
   */
  write(next: VaultDocument, before: VaultDocument, options?: { replaceUnreadable?: boolean }): Promise<void>;
  /** Hears every change made elsewhere. */
  onChange?(listener: () => void): void;
  /** The old plain values go as soon as they are migrated; otherwise they stay for this version (another computer may still read them). */
  readonly removesOld: boolean;
  /** The id of a migrated entry. */
  migratedId(place: string): string;
}

let current: VaultBackend | null = null;

function pick(): VaultBackend {
  const bridge = window.electron;
  if (isElectron() && typeof bridge?.invoke === 'function') return desktopBackend((channel, data) => bridge.invoke(channel, data));
  if (isExtension()) return extensionBackend();
  return plainBackend();
}

export function vaultBackend(): VaultBackend {
  current ??= pick();
  return current;
}

/** For tests: the backend to use, or null to pick it by the environment again. */
export function setVaultBackend(backend: VaultBackend | null): void {
  current = backend;
}
