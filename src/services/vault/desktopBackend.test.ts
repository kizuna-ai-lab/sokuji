import { describe, expect, it, vi } from 'vitest';
import { EMPTY_VAULT, type VaultDocument } from '../../lib/keys/types';
import { RefusedBySystem } from './backend';
import { desktopBackend } from './desktopBackend';

const doc: VaultDocument = { version: 1, migrated: {}, keys: [{ id: 'a', place: 'gemini', values: { apiKey: 'k' }, with: {} }] };
const over = (answer: unknown) => { const invoke = vi.fn(async (_c: string, _d?: unknown) => answer); return { invoke, b: desktopBackend(invoke) }; };

describe('desktopBackend', () => {
  it('reads what the main process holds', async () => {
    expect(await over({ ok: true, state: 'empty', protection: 'none' }).b.read()).toEqual({ state: 'ok', document: EMPTY_VAULT, protection: 'none' });
    expect(await over({ ok: true, state: 'ok', text: JSON.stringify(doc), protection: 'os' }).b.read()).toEqual({ state: 'ok', document: doc, protection: 'os' });
  });
  it('reads as unreadable what it cannot use', async () => {
    // Only a file the system would not decrypt is the keychain's matter.
    expect(await over({ ok: true, state: 'unreadable', cause: 'system', protection: 'os' }).b.read()).toEqual({ state: 'unreadable', bySystem: true });
    for (const answer of [{ ok: false, error: 'x' }, undefined,
      { ok: true, state: 'unreadable', cause: 'file', protection: 'os' }, { ok: true, state: 'unreadable', protection: 'os' },
      { ok: true, state: 'ok', text: '{', protection: 'os' }, { ok: true, state: 'ok', text: '{"version":2}', protection: 'os' }]) {
      expect(await over(answer).b.read()).toEqual({ state: 'unreadable' });
    }
    expect(await desktopBackend(async () => { throw new Error('gone'); }).read()).toEqual({ state: 'unreadable' });
  });
  it('writes the whole document, and rejects when it was not stored', async () => {
    const { invoke, b } = over({ ok: true });
    await b.write(doc, EMPTY_VAULT, { replaceUnreadable: true });
    expect(invoke).toHaveBeenCalledWith('secrets-write', { text: JSON.stringify(doc), replaceUnreadable: true });
    await expect(over({ ok: false, error: 'refused' }).b.write(doc, EMPTY_VAULT)).rejects.toThrow('refused');
    await expect(over(undefined).b.write(doc, EMPTY_VAULT)).rejects.toThrow();
  });
  it('tells a write the system would not encrypt', async () => {
    await expect(over({ ok: false, error: 'refused', cause: 'system' }).b.write(doc, EMPTY_VAULT)).rejects.toBeInstanceOf(RefusedBySystem);
    await expect(over({ ok: false, error: 'refused' }).b.write(doc, EMPTY_VAULT)).rejects.not.toBeInstanceOf(RefusedBySystem);
  });
  it('never writes over a document of another version unless told to', async () => {
    const invoke = vi.fn(async (c: string, _d?: unknown) => (c === 'secrets-read' ? { ok: true, state: 'ok', text: '{"version":2}', protection: 'os' } : { ok: true }));
    const b = desktopBackend(invoke);
    await b.read();
    await expect(b.write(doc, EMPTY_VAULT)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalledWith('secrets-write', expect.anything());
  });
  it('drops the old plain values', () => expect(desktopBackend(async () => undefined).removesOld).toBe(true));
});
