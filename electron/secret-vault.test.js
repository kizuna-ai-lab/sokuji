// @vitest-environment node
// electron/secret-vault.test.js
//
// The user's API keys in `secrets.bin`, encrypted by the system: what the file holds, what an unreadable one does, and
// who may ask.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, promises as fsPromises, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { setupSecretHandlers, MAX_TEXT_LENGTH } = createRequire(import.meta.url)('./secret-vault.js');

const TEXT = '{"k":"sk-secret"}';
const page = {};
let dir;
let file;

/** The system's encryption, as far as the vault can tell: reversed bytes behind a mark. */
const systemStorage = (over = {}) => ({
  encryptStringAsync: vi.fn(async (text) => Buffer.concat([Buffer.from('enc:'), Buffer.from(text).reverse()])),
  decryptStringAsync: vi.fn(async (bytes) => {
    if (bytes.subarray(0, 4).toString() !== 'enc:') throw new Error('Error while decrypting the ciphertext');
    return { result: Buffer.from(bytes.subarray(4)).reverse().toString(), shouldReEncrypt: false };
  }),
  getSelectedStorageBackend: () => 'gnome_libsecret',
  ...over,
});

function setup({ safeStorage = systemStorage(), platform = 'linux', fs = fsPromises } = {}) {
  const handlers = new Map();
  setupSecretHandlers({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isTrustedSender: (s) => s === page, safeStorage, dir, platform, fs });
  const invoke = (name, payload, sender = page) => handlers.get(name)({ sender }, payload);
  return { read: (sender) => invoke('secrets-read', undefined, sender), write: (payload, sender) => invoke('secrets-write', payload, sender), safeStorage };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sokuji-vault-'));
  file = join(dir, 'secrets.bin');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the vault file', () => {
  it('reads empty when there is none', async () => {
    expect(await setup().read()).toEqual({ ok: true, state: 'empty', protection: 'os' });
  });

  it('comes back after a restart, with no plain text and for this account only', async () => {
    expect(await setup().write({ text: TEXT })).toEqual({ ok: true });
    expect(readFileSync(file).includes('sk-secret')).toBe(false);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await setup().read()).toEqual({ ok: true, state: 'ok', text: TEXT, protection: 'os' });
    expect(readdirSync(dir)).toEqual(['secrets.bin']);
  });

  it('lands writes in the order they were asked', async () => {
    const vault = setup();
    await Promise.all([vault.write({ text: 'one' }), vault.write({ text: 'two' }), vault.write({ text: 'three' })]);
    expect((await vault.read()).text).toBe('three');
  });

  it('keeps the old file when a write fails half way', async () => {
    await setup().write({ text: TEXT });
    const failing = setup({ fs: { ...fsPromises, rename: async () => { throw new Error('EPERM'); } } });
    expect(await failing.write({ text: 'new sk-other' })).toEqual({ ok: false, error: 'The keys could not be stored.' });
    expect((await setup().read()).text).toBe(TEXT);
    expect(readdirSync(dir)).toEqual(['secrets.bin']);
  });

  it('is written again when the system changed its key', async () => {
    await setup().write({ text: TEXT });
    const rotated = systemStorage();
    const decrypt = rotated.decryptStringAsync;
    rotated.decryptStringAsync = vi.fn(async (b) => ({ ...(await decrypt(b)), shouldReEncrypt: true }));
    const vault = setup({ safeStorage: rotated });
    expect((await vault.read()).text).toBe(TEXT);
    expect(rotated.encryptStringAsync).toHaveBeenCalledWith(TEXT);
    expect((await setup().read()).text).toBe(TEXT);
  });
});

describe('an unreadable file', () => {
  beforeEach(() => writeFileSync(file, 'other account'));

  it('says so and stays as it is, a plain write refused', async () => {
    const vault = setup();
    expect(await vault.read()).toEqual({ ok: true, state: 'unreadable', cause: 'system', protection: 'os' });
    expect((await vault.write({ text: TEXT })).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('other account');
  });

  it('is refused a plain write even when nothing read it before', async () => {
    expect((await setup().write({ text: TEXT })).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('other account');
  });

  it('is kept aside when the user enters a key anyway', async () => {
    const vault = setup();
    await vault.read();
    expect(await vault.write({ text: TEXT, replaceUnreadable: true })).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'secrets.unreadable.bin'), 'utf8')).toBe('other account');
    expect((await vault.read()).text).toBe(TEXT);
  });

  it('is kept aside beside one kept before', async () => {
    writeFileSync(file, 'first');
    await setup().write({ text: TEXT, replaceUnreadable: true });
    writeFileSync(file, 'second');
    expect(await setup().write({ text: TEXT, replaceUnreadable: true })).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'secrets.unreadable.bin'), 'utf8')).toBe('first');
    expect(readFileSync(join(dir, 'secrets.unreadable-2.bin'), 'utf8')).toBe('second');
  });

  it('is in its place at every moment until the new one is', async () => {
    const seen = [];
    const watched = Object.fromEntries(Object.entries(fsPromises).filter(([, fn]) => typeof fn === 'function').map(([name, fn]) => [name, async (...args) => {
      seen.push([name, existsSync(file)]);
      return fn(...args);
    }]));
    expect(await setup({ fs: watched }).write({ text: TEXT, replaceUnreadable: true })).toEqual({ ok: true });
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.filter(([, there]) => !there)).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(['secrets.bin', 'secrets.unreadable.bin']);
  });

  it('is kept aside once, not again for each try that fails at the last step', async () => {
    const fs = { ...fsPromises, rename: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
    expect((await setup({ fs }).write({ text: TEXT, replaceUnreadable: true })).ok).toBe(false);
    expect(readdirSync(dir)).toEqual(['secrets.bin']);
    expect(readFileSync(file, 'utf8')).toBe('other account');
  });

  it('is moved aside when it may not even be copied, and comes back when nothing took its place', async () => {
    const copyFile = async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); };
    let refuse = true;
    const rename = async (from, to) => {
      if (refuse && String(from).endsWith('.tmp')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return fsPromises.rename(from, to);
    };
    const vault = setup({ fs: { ...fsPromises, copyFile, rename } });
    expect((await vault.write({ text: TEXT, replaceUnreadable: true })).ok).toBe(false);
    expect(readdirSync(dir)).toEqual(['secrets.bin']);
    refuse = false;
    expect(await vault.write({ text: TEXT, replaceUnreadable: true })).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'secrets.unreadable.bin'), 'utf8')).toBe('other account');
  });

  it('is replaced at the next read when the app stopped right after moving it aside', async () => {
    const copyFile = async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); };
    let stopped = false;
    // The app stops after the old file was moved aside, before the new one takes its place.
    const rename = (from, to) => {
      if (!String(from).endsWith('.tmp')) return fsPromises.rename(from, to);
      stopped = true;
      return new Promise(() => {});
    };
    void setup({ fs: { ...fsPromises, copyFile, rename } }).write({ text: TEXT, replaceUnreadable: true });
    await vi.waitFor(() => expect(stopped).toBe(true));
    expect(existsSync(file)).toBe(false);

    // The next launch.
    expect(await setup().read()).toEqual({ ok: true, state: 'ok', text: TEXT, protection: 'os' });
    expect(readFileSync(join(dir, 'secrets.unreadable.bin'), 'utf8')).toBe('other account');
    expect(readdirSync(dir).sort()).toEqual(['secrets.bin', 'secrets.unreadable.bin']);
  });

  it('says that the file could not be read, apart from what the system would not decrypt', async () => {
    const readFile = async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); };
    expect(await setup({ fs: { ...fsPromises, readFile } }).read()).toEqual({ ok: true, state: 'unreadable', cause: 'file', protection: 'os' });
  });

  it('goes back to its place when what would replace it cannot be stored', async () => {
    const failing = systemStorage({ encryptStringAsync: async () => { throw new Error('denied'); } });
    expect((await setup({ safeStorage: failing }).write({ text: TEXT, replaceUnreadable: true })).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('other account');
  });

  it('reads again once the keychain is unlocked', async () => {
    rmSync(file);
    await setup().write({ text: TEXT });
    const locked = systemStorage();
    const decrypt = locked.decryptStringAsync;
    locked.decryptStringAsync = vi.fn(async () => { throw new Error('locked'); });
    const vault = setup({ safeStorage: locked });
    expect((await vault.read()).state).toBe('unreadable');
    locked.decryptStringAsync = decrypt;
    expect(await vault.read()).toMatchObject({ state: 'ok', text: TEXT });
    expect(await vault.write({ text: 'next' })).toEqual({ ok: true });
    expect(existsSync(join(dir, 'secrets.unreadable.bin'))).toBe(false);
  });
});

describe('what the page is told', () => {
  it('says when Linux has no keyring', async () => {
    const plain = systemStorage({ getSelectedStorageBackend: () => 'basic_text' });
    expect((await setup({ safeStorage: plain }).read()).protection).toBe('none');
    expect((await setup({ safeStorage: { ...plain, getSelectedStorageBackend: undefined }, platform: 'darwin' }).read()).protection).toBe('os');
  });

  it('refuses another window', async () => {
    const vault = setup();
    expect((await vault.read({})).ok).toBe(false);
    expect((await vault.write({ text: TEXT }, {})).ok).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('refuses what is not text, or too much of it', async () => {
    const vault = setup();
    for (const payload of [undefined, {}, { text: 5 }, { text: 'x'.repeat(MAX_TEXT_LENGTH + 1) }]) expect((await vault.write(payload)).ok).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('says when the system would not encrypt the keys, apart from a file that could not be written', async () => {
    const refused = systemStorage({ encryptStringAsync: async () => { throw new Error('User canceled'); } });
    expect(await setup({ safeStorage: refused }).write({ text: TEXT })).toEqual({ ok: false, error: 'The keys could not be stored.', cause: 'system' });
    expect(existsSync(file)).toBe(false);
    const full = { ...fsPromises, writeFile: async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); } };
    expect(await setup({ fs: full }).write({ text: TEXT })).toEqual({ ok: false, error: 'The keys could not be stored.' });
  });

  it('never repeats a key in an error', async () => {
    const failing = systemStorage({ encryptStringAsync: async (t) => { throw new Error(`cannot encrypt ${t}`); } });
    expect(JSON.stringify(await setup({ safeStorage: failing }).write({ text: TEXT }))).not.toContain('sk-secret');
  });
});
