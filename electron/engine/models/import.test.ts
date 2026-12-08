// @vitest-environment node
/**
 * Importing files the person downloaded themselves: they land in the hub cache as a download would leave them (blob
 * named by sha256, snapshot link, main ref), so the model reads "ready" and a later download finds the blob; and a
 * wrong, misnamed or damaged file never reaches the cache.
 */
import '../test/env';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshHfHome } from '../test/hfFixture';
import { cachedFilePath, repoDir, repoLockQueue, resolveRevision, withRepoLock, writeRef, writeSnapshotLink } from './hfCache';
import { importModel, knownFile, ImportError } from './import';
import { downloadSpecs } from './specs';
import { modelStatus } from './status';

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (x: string) => { const b = Buffer.from(x, 'utf8'); return Buffer.concat([u64(b.length), b]); };
/** A GGUF with a readable header and some body bytes. */
const gguf = (body = 2000) => Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(1), str('general.architecture'), u32(8), str('qwen2'), Buffer.alloc(body, 7)]);
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

let cleanup: () => void;
let work: string;
let sent: Array<Record<string, unknown>>;
const send = async (m: Record<string, unknown>) => { sent.push(m); };
const put = (name: string, content: Buffer): string => {
  const p = path.join(work, name);
  fs.writeFileSync(p, content);
  return p;
};

beforeEach(() => {
  cleanup = freshHfHome();
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'sokuji-import-'));
  sent = [];
});
afterEach(() => {
  cleanup();
  fs.rmSync(work, { recursive: true, force: true });
});

// A translation card: its file is not in the published catalog, so only its name and header are checked.
const CARD = 'qwen2.5-0.5b';
const [[REPO, FILE]] = downloadSpecs(CARD).files!;

describe('importModel', () => {
  it('puts the file in the cache as a download would, and the model reads ready', async () => {
    const content = gguf();
    const from = put(path.basename(FILE), content);
    expect(modelStatus(CARD)).toBe('absent');
    expect(await importModel(CARD, [from], send)).toBe('ready');
    expect(modelStatus(CARD)).toBe('ready');
    const blob = path.join(repoDir(REPO), 'blobs', sha256(content));
    expect(fs.readFileSync(blob).equals(content)).toBe(true);
    expect(fs.readFileSync(cachedFilePath(REPO, FILE)!).equals(content)).toBe(true);
    expect(fs.existsSync(`${blob}.incomplete`)).toBe(false);
    // The progress ends exactly at its total.
    const last = sent[sent.length - 1];
    expect(last).toMatchObject({ type: 'model_progress', model: CARD });
    expect(last.downloaded).toBe(last.total);
  });

  it('leaves the person\'s file where it was', async () => {
    const from = put(path.basename(FILE), gguf());
    await importModel(CARD, [from], send);
    expect(fs.existsSync(from)).toBe(true);
  });

  it('says which file is missing, and puts nothing in the cache', async () => {
    const other = put('something-else.gguf', gguf());
    await expect(importModel(CARD, [other], send)).rejects.toThrow(`missing: ${path.basename(FILE)}`);
    // Coded, so the interface can say it in its own language.
    await expect(importModel(CARD, [other], send)).rejects.toMatchObject({ code: 'import_missing', params: { names: path.basename(FILE) } });
    expect(modelStatus(CARD)).toBe('absent');
    expect(fs.existsSync(repoDir(REPO))).toBe(false);
  });

  it('refuses a file that is not a GGUF, or was cut short', async () => {
    const name = path.basename(FILE);
    await expect(importModel(CARD, [put(name, Buffer.from('<html>not a model</html>'))], send)).rejects.toMatchObject({ message: `${name} is not a GGUF file`, code: 'import_not_gguf', params: { name } });
    await expect(importModel(CARD, [put(name, gguf().subarray(0, 30))], send)).rejects.toBeInstanceOf(ImportError);
    expect(modelStatus(CARD)).toBe('absent');
  });

  it('refuses an empty file and a folder', async () => {
    const name = path.basename(FILE);
    await expect(importModel(CARD, [put(name, Buffer.alloc(0))], send)).rejects.toThrow('is not a readable file');
    const dir = path.join(work, 'dir', name);
    fs.mkdirSync(dir, { recursive: true });
    await expect(importModel(CARD, [dir], send)).rejects.toThrow('is not a readable file');
  });

  it('refuses a model that is not a single published file', async () => {
    await expect(importModel('acme/some-whole-repo', [put('x.gguf', gguf())], send)).rejects.toThrow('cannot be imported');
  });

  it('checks a file the published catalog lists against its hash, and refuses another file of that name', async () => {
    const [[repo, file]] = downloadSpecs('cohere-transcribe-03-2026').files!;
    expect(knownFile(repo, file)?.sha256).toMatch(/^[0-9a-f]{64}$/);
    await expect(importModel('cohere-transcribe-03-2026', [put(path.basename(file), gguf())], send)).rejects.toMatchObject({ code: 'import_mismatch', params: { name: path.basename(file) } });
    expect(fs.existsSync(repoDir(repo))).toBe(false);
  });

  it('stops when cancelled, leaving no half-written blob', async () => {
    const from = put(path.basename(FILE), gguf(3_000_000));
    const controller = new AbortController();
    controller.abort();
    expect(await importModel(CARD, [from], send, { signal: controller.signal })).toBe('cancelled');
    expect(modelStatus(CARD)).toBe('absent');
    // Nothing of it is left: no staging file, and the repo folder it made is gone again.
    expect(fs.existsSync(repoDir(REPO))).toBe(false);
  });

  it('is a no-op for bytes already in the cache: the blob is reused', async () => {
    const content = gguf();
    const from = put(path.basename(FILE), content);
    await importModel(CARD, [from], send);
    const blob = path.join(repoDir(REPO), 'blobs', sha256(content));
    const before = fs.statSync(blob).ino;
    await importModel(CARD, [from], send);
    expect(fs.statSync(blob).ino).toBe(before);
    expect(modelStatus(CARD)).toBe('ready');
  });

  // Review on #888: each file of a model got a commit of its own and `main` ended on the last, so the others no longer
  // resolved. A speech card with a preset is two files of one repo the published catalog does not list.
  const TTS = 'pocket-tts-en';
  const ttsFiles = () => downloadSpecs(TTS).files!;
  const putAll = () => ttsFiles().map(([, file]) => put(path.posix.basename(file), file.endsWith('.gguf') ? gguf() : Buffer.from(`preset ${file}`)));

  it('files every file of one import under one snapshot, so each of them resolves', async () => {
    expect(ttsFiles().length).toBeGreaterThan(1);
    expect(await importModel(TTS, putAll(), send)).toBe('ready');
    for (const [repo, file] of ttsFiles()) expect(cachedFilePath(repo, file)).not.toBeNull();
    expect(modelStatus(TTS)).toBe('ready');
  });

  it("adds to the snapshot the repo's main already names, so files already there keep resolving", async () => {
    const [[repo]] = ttsFiles();
    const commit = 'a'.repeat(40);
    const other = Buffer.from('another file of the repo');
    fs.mkdirSync(path.join(repoDir(repo), 'blobs'), { recursive: true });
    fs.writeFileSync(path.join(repoDir(repo), 'blobs', sha256(other)), other);
    writeSnapshotLink(repo, commit, 'other.bin', sha256(other));
    writeRef(repo, 'main', commit);
    expect(await importModel(TTS, putAll(), send)).toBe('ready');
    expect(resolveRevision(repo)).toBe(commit);
    expect(cachedFilePath(repo, 'other.bin')).not.toBeNull();
    for (const [r, file] of ttsFiles()) expect(cachedFilePath(r, file)).not.toBeNull();
  });

  // Review on #902: a pinned speech card's files were filed under `main`'s commit (or one made from their bytes), so the
  // status, which reads the pin, called a successful import absent. They go under the card's pinned commit.
  const PIN = '260c7cdefe0c7508190235869deae079782dd5e4';
  const putSpecs = (id: string) => downloadSpecs(id).files!.map(([, file]) => put(path.posix.basename(file), file.endsWith('.gguf') ? gguf() : Buffer.from(`asset ${file}`)));

  it('files a pinned speech card under its pinned commit, so it reads ready (kokoro-82m into an empty cache)', async () => {
    const files = downloadSpecs('kokoro-82m').files!;
    expect(files.every(([, , rev]) => rev === PIN)).toBe(true);
    expect(await importModel('kokoro-82m', putSpecs('kokoro-82m'), send)).toBe('ready');
    expect(modelStatus('kokoro-82m')).toBe('ready');
    for (const [repo, file] of files) expect(fs.existsSync(path.join(repoDir(repo), 'snapshots', PIN, ...file.split('/')))).toBe(true);
  });

  it("files a pinned card's companion under the pin too, even when main names another commit (MioTTS and its MioCodec)", async () => {
    const files = downloadSpecs('miotts-1.7b').files!;
    expect(files.length).toBe(2);
    const [[repo]] = files;
    const other = Buffer.from('an unpinned card, downloaded at main');
    fs.mkdirSync(path.join(repoDir(repo), 'blobs'), { recursive: true });
    fs.writeFileSync(path.join(repoDir(repo), 'blobs', sha256(other)), other);
    writeSnapshotLink(repo, 'd'.repeat(40), 'other.bin', sha256(other));
    writeRef(repo, 'main', 'd'.repeat(40));
    expect(await importModel('miotts-1.7b', putSpecs('miotts-1.7b'), send)).toBe('ready');
    for (const [r, file, rev] of files) expect(cachedFilePath(r, file, rev)).not.toBeNull();
    expect(modelStatus('miotts-1.7b')).toBe('ready');
    expect(cachedFilePath(repo, 'other.bin')).not.toBeNull();              // the other card's file still resolves
  });

  it('files a pinned ASR card under its pinned commit, even when main names another (oruk-fourier-2b)', async () => {
    const files = downloadSpecs('oruk-fourier-2b').files!;
    expect(files).toEqual([['oruk/oruk-fourier-2b', 'Fourier-2B-Q8_0.gguf', '78609f6900abefab0864699f9b8324f936ee6fac']]);
    const other = Buffer.from('another file at main');
    fs.mkdirSync(path.join(repoDir('oruk/oruk-fourier-2b'), 'blobs'), { recursive: true });
    fs.writeFileSync(path.join(repoDir('oruk/oruk-fourier-2b'), 'blobs', sha256(other)), other);
    writeSnapshotLink('oruk/oruk-fourier-2b', 'c'.repeat(40), 'other.bin', sha256(other));
    writeRef('oruk/oruk-fourier-2b', 'main', 'c'.repeat(40));
    expect(await importModel('oruk-fourier-2b', [put('Fourier-2B-Q8_0.gguf', gguf())], send)).toBe('ready');
    expect(fs.existsSync(path.join(repoDir('oruk/oruk-fourier-2b'), 'snapshots', '78609f6900abefab0864699f9b8324f936ee6fac', 'Fourier-2B-Q8_0.gguf'))).toBe(true);
    expect(modelStatus('oruk-fourier-2b')).toBe('ready');
  });

  it("an unpinned speech card's import still goes under the commit main names (m5-tts-voiceclone)", async () => {
    const files = downloadSpecs('m5-tts-voiceclone').files!;
    expect(files.every(([, , rev]) => rev === undefined)).toBe(true);
    const [[repo]] = files;
    const commit = 'e'.repeat(40);
    const other = Buffer.from('another file at main');
    fs.mkdirSync(path.join(repoDir(repo), 'blobs'), { recursive: true });
    fs.writeFileSync(path.join(repoDir(repo), 'blobs', sha256(other)), other);
    writeSnapshotLink(repo, commit, 'other.bin', sha256(other));
    writeRef(repo, 'main', commit);
    expect(await importModel('m5-tts-voiceclone', putSpecs('m5-tts-voiceclone'), send)).toBe('ready');
    expect(resolveRevision(repo)).toBe(commit);
    for (const [, file] of files) expect(fs.existsSync(path.join(repoDir(repo), 'snapshots', commit, ...file.split('/')))).toBe(true);
    expect(modelStatus('m5-tts-voiceclone')).toBe('ready');
  });

  // Review on #888: the file was hashed in one read and copied in another, so bytes changed in between reached the
  // cache under the name of the bytes checked. The cache must hold the very bytes that were hashed.
  it('caches the bytes it hashed, even if the file changes while it is imported', async () => {
    const content = gguf();
    const from = put(path.basename(FILE), content);
    const real = fs.createReadStream;
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((...args: Parameters<typeof fs.createReadStream>) => {
      const stream = real(...args);
      // Once a full read of the person's file ends, another program rewrites it.
      if (args[0] === from) stream.on('end', () => fs.writeFileSync(from, gguf(3000)));
      return stream;
    }) as typeof fs.createReadStream);
    try {
      expect(await importModel(CARD, [from], send)).toBe('ready');
    } finally {
      spy.mockRestore();
    }
    const cached = fs.readFileSync(cachedFilePath(REPO, FILE)!);
    expect(path.basename(fs.realpathSync(cachedFilePath(REPO, FILE)!))).toBe(sha256(cached));
    expect(cached.equals(content)).toBe(true);
  });

  // Review of the fixes above: every speech card shares one repo, so a failed import must take back only what it put
  // there — not the folder, which another card's download may be writing into at the same time.
  it("takes back only its own files when it fails, never another card's in the same repo", async () => {
    const [[repo, file]] = ttsFiles();
    const other = Buffer.from('another card, downloaded meanwhile');
    const otherBlob = path.join(repoDir(repo), 'blobs', sha256(other));
    // The import is stopped once its first file is in place; meanwhile another card's download lands in the same repo.
    const controller = new AbortController();
    const real = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      real(a, b);
      fs.writeFileSync(otherBlob, other);
      writeSnapshotLink(repo, 'b'.repeat(40), 'other.bin', sha256(other));
      writeRef(repo, 'main', 'b'.repeat(40));
      controller.abort();
    }) as typeof fs.renameSync);
    try {
      expect(await importModel(TTS, putAll(), send, { signal: controller.signal })).toBe('cancelled');
    } finally {
      spy.mockRestore();
    }
    expect(fs.existsSync(otherBlob)).toBe(true);
    expect(cachedFilePath(repo, 'other.bin')).not.toBeNull();
    expect(cachedFilePath(repo, file)).toBeNull();
    expect(fs.readdirSync(path.join(repoDir(repo), 'blobs'))).toEqual([sha256(other)]);
  });

  // Review of the fixes above: the cache answers through `main` alone, so files filed under one commit vanished when a
  // later download (or import) moved `main` to another. Moving it keeps what the old snapshot had.
  it('keeps imported files resolving when a later download moves main to another commit', async () => {
    expect(await importModel(TTS, putAll(), send)).toBe('ready');
    const [[repo]] = ttsFiles();
    const later = Buffer.from('a later download');
    fs.writeFileSync(path.join(repoDir(repo), 'blobs', sha256(later)), later);
    writeSnapshotLink(repo, 'c'.repeat(40), 'later.bin', sha256(later));
    writeRef(repo, 'main', 'c'.repeat(40));
    for (const [r, f] of ttsFiles()) expect(cachedFilePath(r, f)).not.toBeNull();
    expect(cachedFilePath(repo, 'later.bin')).not.toBeNull();
    expect(modelStatus(TTS)).toBe('ready');
    // Without filing old files under the new commit (review on #888): a download at that commit must still fetch its own
    // bytes for a file it lacks, which it decides by the pointer under that commit.
    for (const [, f] of ttsFiles()) expect(fs.existsSync(path.join(repoDir(repo), 'snapshots', 'c'.repeat(40), ...f.split('/')))).toBe(false);
  });

  // Review of the fixes above: a staging file an engine left when it stopped mid-import (several GB) was never removed.
  it("sweeps the staging files of an engine that is no longer running, and leaves a running one's", async () => {
    const blobs = path.join(repoDir(REPO), 'blobs');
    fs.mkdirSync(blobs, { recursive: true });
    const dead = path.join(blobs, 'import-99999999-abcdef.incomplete');
    const alive = path.join(blobs, `import-${process.pid}-123456.incomplete`);
    fs.writeFileSync(dead, 'left behind');
    fs.writeFileSync(alive, 'in flight');
    expect(await importModel(CARD, [put(path.basename(FILE), gguf())], send)).toBe('ready');
    expect(fs.existsSync(dead)).toBe(false);
    expect(fs.existsSync(alive)).toBe(true);
  });

  // Review on #888: a write may take only part of a chunk; the rest must follow, or the cache holds fewer bytes than
  // were hashed, under the full file's hash.
  it('writes every byte of each chunk, even when a write takes only part of it', async () => {
    const content = gguf(9_000_000);
    const from = put(path.basename(FILE), content);
    const open = fs.promises.open;
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation((async (...args: Parameters<typeof fs.promises.open>) => {
      const handle = await open(...args);
      const write = handle.write.bind(handle) as (b: Buffer, o: number, l: number) => Promise<{ bytesWritten: number }>;
      // At most 1 MB per write, as a disk may do.
      (handle as unknown as { write: unknown }).write = (b: Buffer, o = 0, l = b.length - o) => write(b, o, Math.min(l, 1 << 20));
      return handle;
    }) as typeof fs.promises.open);
    try {
      expect(await importModel(CARD, [from], send)).toBe('ready');
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(cachedFilePath(REPO, FILE)!).equals(content)).toBe(true);
  });

  it('fails, leaving nothing, when a write makes no progress', async () => {
    const from = put(path.basename(FILE), gguf());
    const open = fs.promises.open;
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation((async (...args: Parameters<typeof fs.promises.open>) => {
      const handle = await open(...args);
      (handle as unknown as { write: unknown }).write = async () => ({ bytesWritten: 0 });
      return handle;
    }) as typeof fs.promises.open);
    try {
      await expect(importModel(CARD, [from], send)).rejects.toThrow(/no progress|could not be written/);
    } finally {
      spy.mockRestore();
    }
    expect(fs.existsSync(repoDir(REPO))).toBe(false);
  });

  // Review on #888: two imports into one repo (the same bytes under two cards) could interleave: the second took the
  // blob the first had placed, the first then failed and took it back, and the second linked to nothing. Imports into a
  // repo now run one at a time.
  it('lets an import that fails take back its blob without leaving another import of the same bytes broken', async () => {
    const a = new AbortController();
    const real = fs.renameSync;
    let first = true;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((x: fs.PathLike, y: fs.PathLike) => {
      real(x, y);
      if (first) { first = false; a.abort(); }   // the first import stops once its first file is in place
    }) as typeof fs.renameSync);
    try {
      const [ra, rb] = await Promise.all([
        importModel(TTS, putAll(), send, { signal: a.signal }),
        importModel(TTS, putAll(), send),
      ]);
      expect(ra).toBe('cancelled');
      expect(rb).toBe('ready');
    } finally {
      spy.mockRestore();
    }
    for (const [r, f] of ttsFiles()) expect(fs.existsSync(cachedFilePath(r, f) ?? '/nonexistent')).toBe(true);
  });

  it('can be cancelled while it waits for another import into the same repo', async () => {
    let release!: () => void;
    const held = withRepoLock(REPO, () => new Promise<void>((resolve) => { release = resolve; }));
    try {
      const controller = new AbortController();
      const importing = importModel(CARD, [put(path.basename(FILE), gguf())], send, { signal: controller.signal });
      await vi.waitFor(() => expect(repoLockQueue(REPO)).toBe(2), { timeout: 5000 });   // queued behind the holder
      controller.abort();
      expect(await importing).toBe('cancelled');
      expect(repoLockQueue(REPO)).toBe(1);
    } finally {
      release();
      await held;
    }
  });

  // Review on #888: two model ids whose files are the same bytes share one blob. The first is cancelled once its blob
  // is in place; the second, run beside it, must end with its file resolving.
  it('keeps the shared blob of two models importing the same bytes when the first is cancelled', async () => {
    const [[repoDe, fileDe]] = downloadSpecs('pocket-tts-de').files!;
    const [[repoEs, fileEs]] = downloadSpecs('pocket-tts-es').files!;
    expect(repoDe).toBe(repoEs);
    const bytes = gguf();
    const de = put(path.posix.basename(fileDe), bytes);
    const es = put(path.posix.basename(fileEs), bytes);
    const a = new AbortController();
    const real = fs.renameSync;
    let first = true;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((x: fs.PathLike, y: fs.PathLike) => {
      real(x, y);
      if (first) { first = false; a.abort(); }   // the first import is cancelled once its blob is in place
    }) as typeof fs.renameSync);
    // Queued in a known order behind a holder: the German import first, the Spanish one behind it.
    let release!: () => void;
    const held = withRepoLock(repoDe, () => new Promise<void>((resolve) => { release = resolve; }));
    try {
      const first = importModel('pocket-tts-de', [de], send, { signal: a.signal });
      await vi.waitFor(() => expect(repoLockQueue(repoDe)).toBe(2), { timeout: 5000 });
      const second = importModel('pocket-tts-es', [es], send);
      await vi.waitFor(() => expect(repoLockQueue(repoDe)).toBe(3), { timeout: 5000 });
      release();
      expect(await first).toBe('cancelled');
      expect(await second).toBe('ready');
    } finally {
      release();
      await held;
      spy.mockRestore();
    }
    expect(fs.existsSync(cachedFilePath(repoEs, fileEs) ?? '/nonexistent')).toBe(true);
    expect(cachedFilePath(repoDe, fileDe)).toBeNull();
  });

  // Review on #888: the GGUF check ran on the person's file before the wait for the repo; replaced meanwhile, the bytes
  // copied were never checked (an uncatalogued file has no published hash to catch it).
  it('checks the bytes it copied are a GGUF, not only the file it looked at first', async () => {
    const from = put(path.basename(FILE), gguf());
    let release!: () => void;
    const held = withRepoLock(REPO, () => new Promise<void>((resolve) => { release = resolve; }));
    try {
      const importing = importModel(CARD, [from], send);
      await vi.waitFor(() => expect(repoLockQueue(REPO)).toBe(2), { timeout: 5000 });
      fs.writeFileSync(from, Buffer.alloc(4096, 1));   // replaced while the import waits
      release();
      await expect(importing).rejects.toMatchObject({ code: 'import_not_gguf' });
    } finally {
      release();
      await held;
    }
    expect(cachedFilePath(REPO, FILE)).toBeNull();
    expect(fs.existsSync(repoDir(REPO))).toBe(false);
  });

  // Review of the fix below: a check of the copied bytes that throws (a read error, not "not a GGUF") left the copy.
  it('removes its staging copy when checking the copied bytes fails', async () => {
    const from = put(path.basename(FILE), gguf());
    const open = fs.promises.open;
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation((async (...args: Parameters<typeof fs.promises.open>) => {
      if (String(args[0]).endsWith('.incomplete') && (args[1] === undefined || args[1] === 'r')) {
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      }
      return open(...args);
    }) as typeof fs.promises.open);
    try {
      await expect(importModel(CARD, [from], send)).rejects.toThrow(/EIO/);
    } finally {
      spy.mockRestore();
    }
    expect(fs.existsSync(repoDir(REPO))).toBe(false);
  });

  // Review on #888: when putting the blob in place failed, its staging copy stayed (named by this engine's pid, so
  // never swept while it runs).
  it('removes its staging copy when the blob cannot be put in place', async () => {
    const from = put(path.basename(FILE), gguf());
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((() => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); }) as typeof fs.renameSync);
    try {
      await expect(importModel(CARD, [from], send)).rejects.toThrow(/EXDEV/);
    } finally {
      spy.mockRestore();
    }
    expect(fs.existsSync(repoDir(REPO))).toBe(false);
  });
});

describe('knownFile — the bundled published catalog', () => {
  it("lists Cohere Transcribe 2's files, so an import of one is checked against its hash", () => {
    const nano = knownFile('handy-computer/cohere-transcribe-2.0-nano-gguf', 'cohere-transcribe-2.0-nano-Q4_K_M.gguf');
    expect(nano?.size).toBe(334_728_224);
    expect(nano?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(knownFile('handy-computer/cohere-transcribe-2.0-gguf', 'cohere-transcribe-2.0-Q4_K_M.gguf')?.size).toBe(1_404_711_296);
  });
});
