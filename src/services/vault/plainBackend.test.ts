import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_VAULT, type VaultDocument } from '../../lib/keys/types';
import { plainBackend, PLAIN_VAULT_KEY } from './plainBackend';

const doc: VaultDocument = { version: 1, migrated: { gemini: 'a' }, keys: [{ id: 'a', place: 'gemini', values: { apiKey: 'k' }, with: {} }] };

describe('plainBackend', () => {
  afterEach(() => localStorage.clear());

  it('reads nothing stored as an empty vault', async () => {
    expect(await plainBackend().read()).toEqual({ state: 'ok', document: EMPTY_VAULT, protection: 'plain' });
  });
  it('reads back what it wrote', async () => {
    await plainBackend().write(doc, EMPTY_VAULT);
    expect(await plainBackend().read()).toEqual({ state: 'ok', document: doc, protection: 'plain' });
  });
  it('reads as unreadable when the browser keeps the storage from the page', async () => {
    const denied = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(await plainBackend().read()).toEqual({ state: 'unreadable' });
    denied.mockRestore();
  });
  it('reads damaged text as unreadable, and does not write over it unless told to', async () => {
    localStorage.setItem(PLAIN_VAULT_KEY, '{oops');
    const b = plainBackend();
    expect(await b.read()).toEqual({ state: 'unreadable' });
    await expect(b.write(doc, EMPTY_VAULT)).rejects.toThrow();
    expect(localStorage.getItem(PLAIN_VAULT_KEY)).toBe('{oops');
    await b.write(doc, EMPTY_VAULT, { replaceUnreadable: true });
    expect(await b.read()).toMatchObject({ state: 'ok', document: doc });
  });
});
