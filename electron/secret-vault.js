// electron/secret-vault.js
//
// The API keys the user saved, in `secrets.bin` under the app's data folder, encrypted by the system: the Keychain on
// macOS, DPAPI on Windows, the desktop's keyring on Linux (spec 2026-12-24 §3). The page owns what the text means
// (src/services/vault/desktopBackend.ts); here it is text that is never logged and never repeated in an error.
//
// A file that cannot be read (the keychain locked or refused, another system account's file) is never written over: a
// write is refused until the page asks to replace it, and then the file is kept aside as `secrets.unreadable.bin`. The
// page is told which of the two failed: the file, or the system's decryption. A write the system would not encrypt is
// told apart too: the system keeps its answer until the app starts again (Chromium asks the keychain once a run).
//
// The async safeStorage calls only: the sync ones are deprecated and leave in Electron 46.
'use strict';

const path = require('node:path');

const FILE = 'secrets.bin';
const ASIDE = 'secrets.unreadable';
const MAX_TEXT_LENGTH = 1024 * 1024;

const REFUSED = Object.freeze({ ok: false, error: 'This window may not read or store keys.' });
const NOT_STORED = Object.freeze({ ok: false, error: 'The keys could not be stored.' });
const NOT_ENCRYPTED = Object.freeze({ ...NOT_STORED, cause: 'system' });
const UNREADABLE = Object.freeze({ ok: false, error: 'The keys stored before could not be read, so they were not written over.' });

/** Registers `secrets-read` and `secrets-write`. Only the main page may ask (`isTrustedSender`). */
function setupSecretHandlers({ ipcMain, isTrustedSender, safeStorage, dir, platform = process.platform, fs = require('node:fs').promises }) {
  const file = path.join(dir, FILE);
  const temporary = `${file}.tmp`;

  /** Linux without a keyring encrypts with a password anyone knows: that protects nothing. */
  const protection = () => (platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text' ? 'none' : 'os');

  /** `before` runs once the new file is written, right before it takes the place of the old one. */
  const store = async (text, before = async () => {}) => {
    const bytes = await safeStorage.encryptStringAsync(text).catch((error) => {
      throw Object.assign(new Error('The system did not encrypt the keys.'), { bySystem: true, code: error && error.code });
    });
    try {
      // On disk before it takes the place of the old one: the plain copies are removed right after.
      await fs.writeFile(temporary, bytes, { mode: 0o600, flush: true });
      await before();
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  };

  /**
   * { state: 'empty' }, { state: 'ok', text, stale } or { state: 'unreadable', cause }: `file` when the file could not be
   * read, `system` when the system did not decrypt it (its keychain locked or refused, or bytes it cannot tell apart).
   */
  const load = async (finished = false) => {
    let bytes;
    try {
      bytes = await fs.readFile(file);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') return { state: 'unreadable', cause: 'file' };
      // Stopped between moving an old file aside and putting the new one in its place (`keepAside`): finished now.
      if (finished || !(await fs.rename(temporary, file).then(() => true, () => false))) return { state: 'empty' };
      return load(true);
    }
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(bytes);
      return { state: 'ok', text: result, stale: shouldReEncrypt === true };
    } catch {
      return { state: 'unreadable', cause: 'system' };
    }
  };

  /** A name nothing has: a file set aside before may be the only copy of its keys. */
  const freeAside = async () => {
    for (let n = 1; ; n++) {
      const name = path.join(dir, `${ASIDE}${n === 1 ? '' : `-${n}`}.bin`);
      if (await fs.access(name).then(() => false, () => true)) return name;
    }
  };

  /**
   * Keeps the file aside, in its place still: stopped here, the next launch finds it unreadable, not gone. Answers how
   * to undo that. One that may not even be copied is moved: stopped before the new file takes its place, the next read
   * puts the new one there (`load`), and this one stays aside.
   */
  const keepAside = async () => {
    const aside = await freeAside();
    try {
      await fs.copyFile(file, aside);
      return () => fs.rm(aside, { force: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return async () => {};
      await fs.rm(aside, { force: true }).catch(() => {});
      if (!error || (error.code !== 'EACCES' && error.code !== 'EPERM')) throw error;
      await fs.rename(file, aside);
      return () => fs.rename(aside, file);
    }
  };

  /** One read or write at a time, in the order asked. */
  let queue = Promise.resolve();
  const serially = (task) => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };

  ipcMain.handle('secrets-read', async (event) => {
    if (!isTrustedSender(event.sender)) return REFUSED;
    return serially(async () => {
      const { state, text, stale, cause } = await load();
      // The system changed its key: written again under the new one. A failure leaves the file, which still reads.
      if (stale) await store(text).catch(() => console.error('[Sokuji] [Vault] Could not encrypt the keys again.'));
      return { ok: true, state, ...(state === 'ok' ? { text } : {}), ...(cause ? { cause } : {}), protection: protection() };
    });
  });

  ipcMain.handle('secrets-write', async (event, payload) => {
    if (!isTrustedSender(event.sender)) return REFUSED;
    const text = payload && payload.text;
    if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) return NOT_STORED;
    const replace = payload.replaceUnreadable === true;
    return serially(async () => {
      try {
        if (!replace) {
          if ((await load()).state === 'unreadable') return UNREADABLE;
          await store(text);
          return { ok: true };
        }
        let undo = async () => {};
        try {
          await store(text, async () => { undo = await keepAside(); });
        } catch (error) {
          // Nothing took its place: it is there to be tried again.
          await undo().catch(() => {});
          throw error;
        }
        return { ok: true };
      } catch (error) {
        // The system's code at most: its message may hold anything.
        console.error('[Sokuji] [Vault] Could not store the keys:', (error && error.code) || (error && error.bySystem ? 'not encrypted' : 'unknown'));
        return error && error.bySystem ? NOT_ENCRYPTED : NOT_STORED;
      }
    });
  });
}

module.exports = { setupSecretHandlers, MAX_TEXT_LENGTH };
