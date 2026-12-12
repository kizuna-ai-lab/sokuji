// @vitest-environment node
/**
 * The native ASR backends (ported from sidecar/tests/test_asr_backend.py) over a fake addon; the GGUF sits in a real
 * hub-cache layout under a temp HF_HOME. A real-model smoke runs with SOKUJI_RUN_NATIVE_ASR=1 and SOKUJI_NATIVE_DIR.
 */
import '../test/env';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendLoadError, makeBackend } from '../backends';
import { setStuckHandler } from '../deadline';
import { loadNative, setNativeForTests, useNative } from '../native';
import { makeFakeNative, type FakeAsrOptions, type FakeNative } from '../test/fakeNative';
import { cacheArtifact, cacheFile, freshHfHome } from '../test/hfFixture';
import { NativeAsrBackend, NativeAsrStreamBackend } from './backend';

const REF = 'handy-computer/SenseVoiceSmall-gguf/SenseVoiceSmall-Q8_0.gguf';
const VOXTRAL = 'handy-computer/Voxtral-Mini-4B-Realtime-2602-gguf/Voxtral-Mini-4B-Realtime-2602-Q4_K_M.gguf';

let cleanup: () => void;
let fake: FakeNative;
const asrOpts: FakeAsrOptions = {};
const useFake = (opts: FakeAsrOptions = {}) => {
  Object.assign(asrOpts, opts);
  fake = makeFakeNative({ devices: [{ kind: 'vulkan' }, { kind: 'cpu' }], asr: asrOpts });
  setNativeForTests(fake);
};
const model = () => fake.asrModels.at(-1)!;
/** A cache path with forward slashes: cachedFilePath joins with the platform's separator. */
const posix = (p: string) => p.replace(/\\/g, '/');
const batch = () => makeBackend('native_asr') as NativeAsrBackend;
const streamBackend = async () => {
  asrOpts.supportsStreaming = true;
  const b = makeBackend('native_asr_stream') as NativeAsrStreamBackend;
  await b.load(VOXTRAL, 'vulkan', 'q4_k_m');
  return b;
};

beforeEach(() => {
  cleanup = freshHfHome();
  for (const k of Object.keys(asrOpts)) delete (asrOpts as Record<string, unknown>)[k];
  cacheArtifact(REF);
  cacheArtifact(VOXTRAL);
  useFake();
});
afterEach(() => {
  setNativeForTests(null);
  cleanup();
});

describe('native_asr', () => {
  it('loads the pinned commit of a pinned card, not the one main names; an unpinned card resolves main', async () => {
    const ORUK = 'oruk/oruk-fourier-2b/Fourier-2B-Q8_0.gguf';
    cacheFile('oruk/oruk-fourier-2b', 'Fourier-2B-Q8_0.gguf', 5, { commit: 'd'.repeat(40), blobName: 'decoy' });       // main points here
    cacheFile('oruk/oruk-fourier-2b', 'Fourier-2B-Q8_0.gguf', 7, { commit: '78609f6900abefab0864699f9b8324f936ee6fac', blobName: 'pinned' });
    cacheFile('oruk/oruk-fourier-2b', 'other.bin', 1, { commit: 'd'.repeat(40) });                    // keep main on the decoy commit
    const b = batch();
    await b.load(ORUK, 'cpu', 'q8_0', { revision: '78609f6900abefab0864699f9b8324f936ee6fac' });
    expect(posix(model().path)).toMatch(/snapshots\/78609f6900abefab0864699f9b8324f936ee6fac\//);
    await b.load(ORUK, 'cpu', 'q8_0', { revision: '' });
    expect(posix(model().path)).toMatch(/snapshots\/d{40}\//);
    await b.load(ORUK, 'cpu', 'q8_0');
    expect(posix(model().path)).toMatch(/snapshots\/d{40}\//);
  });

  it('a pinned card whose commit is not cached fails to load, even when main has the file', async () => {
    cacheFile('oruk/oruk-fourier-2b', 'Fourier-2B-Q8_0.gguf', 5, { commit: 'd'.repeat(40) });
    await expect(batch().load('oruk/oruk-fourier-2b/Fourier-2B-Q8_0.gguf', 'cpu', 'q8_0', { revision: '78609f6900abefab0864699f9b8324f936ee6fac' })).rejects.toBeInstanceOf(BackendLoadError);
  });

  it('maps the plan device to the addon device', async () => {
    const b = batch();
    await b.load(REF, 'vulkan', 'q8_0');
    expect(b.isLoaded).toBe(true);
    expect(model().deviceIndex).toBe(0);
    await b.load(REF, 'cpu', 'q8_0');
    expect(model().deviceIndex).toBe(1);
    expect(fake.asrModels[0].unloaded).toBe(true);      // a reload frees the previous model
  });

  it('a device kind this process lacks is a BackendLoadError', async () => {
    await expect(batch().load(REF, 'metal', 'q8_0')).rejects.toBeInstanceOf(BackendLoadError);
  });

  it('passes the language and strips the text', async () => {
    const b = batch();
    await b.load(REF, 'cpu', 'q8_0');
    const r = await b.transcribe(new Float32Array(16000), 'zh');
    expect([r.text, r.language]).toEqual(['hello world', 'zh']);
    expect(model().runs[0].language).toBe('zh');
    await b.transcribe(new Float32Array(160), '');
    expect(model().runs[1].language).toBeNull();          // empty → autodetect
  });

  it('passes the signal to model.run', async () => {
    const b = batch();
    await b.load(REF, 'cpu', 'q8_0');
    const run = vi.spyOn(model(), 'run');
    const controller = new AbortController();
    await b.transcribe(new Float32Array(1600), 'en', { signal: controller.signal });
    await b.transcribe(new Float32Array(1600), 'en');
    expect(run.mock.calls.map((c) => (c as unknown[])[2])).toEqual([{ signal: controller.signal }, undefined]);
  });

  it('passes the transcript style to model.run, with the signal or alone', async () => {
    const b = batch();
    await b.load(REF, 'cpu', 'q8_0');
    const run = vi.spyOn(model(), 'run');
    const controller = new AbortController();
    await b.transcribe(new Float32Array(1600), 'en', { transcriptStyle: 'clean' });
    await b.transcribe(new Float32Array(1600), 'en', { signal: controller.signal, transcriptStyle: 'verbatim' });
    await b.transcribe(new Float32Array(1600), 'en', { transcriptStyle: undefined });
    expect(run.mock.calls.map((c) => (c as unknown[])[2])).toEqual([
      { transcriptStyle: 'clean' }, { signal: controller.signal, transcriptStyle: 'verbatim' }, undefined,
    ]);
    expect(model().runs.map((r) => r.transcriptStyle)).toEqual(['clean', 'verbatim', undefined]);
  });

  it('transcribing before a load is a BackendLoadError', async () => {
    await expect(batch().transcribe(new Float32Array(1600), 'en')).rejects.toBeInstanceOf(BackendLoadError);
  });

  it('empty audio short-circuits', async () => {
    const b = batch();
    await b.load(REF, 'cpu', 'q8_0');
    expect((await b.transcribe(new Float32Array(0), 'en')).text).toBe('');
    expect(model().runs).toEqual([]);
  });

  it('unload unloads the model', async () => {
    const b = batch();
    await b.load(REF, 'cpu', 'q8_0');
    const m = model();
    await b.unload();
    expect([b.isLoaded, m.unloaded]).toEqual([false, true]);
  });

  it('a bare repo id is not an artifact', async () => {
    await expect(batch().load('just-a-repo-id', 'cpu', 'q8_0')).rejects.toBeInstanceOf(BackendLoadError);
  });

  it('a GGUF missing from the cache is a BackendLoadError', async () => {
    await expect(batch().load('handy-computer/whisper-base-gguf/whisper-base-Q8_0.gguf', 'cpu', 'q8_0')).rejects.toThrow(/not in the model cache/);
  });

  it("a NativeError becomes a BackendLoadError keeping the library's words", async () => {
    useFake({ loadError: 'sk_asr_load: out of memory (status -6)' });
    const e = await batch().load(REF, 'vulkan', 'q8_0').catch((x) => x);
    expect(e).toBeInstanceOf(BackendLoadError);
    expect(e.reason).toContain('out of memory');            // the loader's OOM fallback keys on this
  });

  it('no addon is a BackendLoadError', async () => {
    setNativeForTests(null);
    await expect(batch().load(REF, 'cpu', 'q8_0')).rejects.toBeInstanceOf(BackendLoadError);
  });

  it("sends Cohere Transcribe 2 only a tag it lists: a regional code as its base, an unlisted one as autodetect", async () => {
    // transcribe.cpp 0.6.0 refuses a hint outside the model's list (TRANSCRIBE_ERR_UNSUPPORTED_LANGUAGE).
    useFake({ languages: ['en', 'de', 'fr', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'ar', 'vi', 'zh', 'ja', 'ko'] });
    const b = await streamBackend();
    await b.transcribe(new Float32Array(1600), 'zh_TW');
    expect(model().runs.at(-1)!.language).toBe('zh');
    await b.transcribe(new Float32Array(1600), 'pt-BR');
    expect(model().runs.at(-1)!.language).toBe('pt');
    await b.transcribe(new Float32Array(1600), 'ru');
    expect(model().runs.at(-1)!.language).toBeNull();
  });

  it("maps a language onto the model's tag set for batch runs too", async () => {
    useFake({ languages: ['en-US', 'zh-CN'] });
    const b = await streamBackend();
    await b.transcribe(new Float32Array(1600), 'zh');
    expect(model().runs.at(-1)!.language).toBe('zh-CN');
  });
});

describe('native_asr_stream', () => {
  it('is streaming and opens a stream', async () => {
    const b = await streamBackend();
    expect([b.STREAMING, b.isLoaded]).toEqual([true, true]);
    expect(b.openStream()).toBeTruthy();
    expect(new NativeAsrBackend().STREAMING).toBe(false);
  });

  it('passes the language when opening', async () => {
    const b = await streamBackend();
    b.openStream('ja');
    expect(model().streams.at(-1)!.language).toBe('ja');
    b.openStream('');
    expect(model().streams.at(-1)!.language).toBeNull();
    b.openStream();
    expect(model().streams.at(-1)!.language).toBeNull();
  });

  it('passes the transcript style when opening, and leaves it out when none is asked for', async () => {
    const b = await streamBackend();
    const open = vi.spyOn(model(), 'openStream');
    b.openStream('ja', { transcriptStyle: 'clean' });
    expect(model().streams.at(-1)!.transcriptStyle).toBe('clean');
    b.openStream('ja', {});
    b.openStream('ja');
    expect(open.mock.calls.map((c) => c.length)).toEqual([2, 1, 1]);
  });

  it("maps a language onto the model's tag set", async () => {
    useFake({ languages: ['en-US', 'zh-CN', 'ja-JP'] });             // nemotron's shape
    const b = await streamBackend();
    b.openStream('zh');
    expect(model().streams.at(-1)!.language).toBe('zh-CN');
    b.openStream('ko');
    expect(model().streams.at(-1)!.language).toBeNull();               // unknown → autodetect
    model().capabilities.languages = ['en', 'zh', 'ja'];               // whisper/voxtral's shape
    b.openStream('zh');
    expect(model().streams.at(-1)!.language).toBe('zh');
  });

  it('drain hands out committed deltas only', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    const raw = model().streams.at(-1)!;
    await st.feed(new Float32Array(1600));
    expect(st.drain()).toEqual([]);
    raw.committed = 'The tribal';
    await st.feed(new Float32Array(1600));                              // the view refreshes on feed
    expect(st.drain()).toEqual(['The tribal']);
    raw.committed = 'The tribal chief called';
    await st.feed(new Float32Array(1600));
    expect(st.drain()).toEqual([' chief called']);
    expect(st.drain()).toEqual([]);
  });

  it('end finalizes and returns the full text', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    const raw = model().streams.at(-1)!;
    raw.committed = 'hello world';
    expect(await st.end()).toBe('hello world FINAL');
    expect(raw.closed).toBe(true);
  });

  it('a finalize that never returns is cut at its deadline and reported as stuck', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    const raw = model().streams.at(-1)!;
    raw.finalize = () => new Promise<string>(() => {});
    const stuck: string[] = [];
    setStuckHandler((j) => stuck.push(j));
    vi.useFakeTimers();
    try {
      const ended = st.end().catch((e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await ended).toMatch(/asr_finalize did not finish within 30 s/);
      expect(stuck).toEqual(['asr_finalize']);
    } finally {
      vi.useRealTimers();
      setStuckHandler(() => {});
    }
  });

  it('reopens on the same model after an end', async () => {
    const b = await streamBackend();
    await b.openStream().end();
    expect(b.openStream()).toBeTruthy();
    expect(model().streams).toHaveLength(2);
  });

  it('abort closes without finalizing', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    st.abort();
    const raw = model().streams.at(-1)!;
    expect([raw.closed, raw.finalized]).toEqual([true, false]);
  });

  it('a model that cannot stream is refused', async () => {
    asrOpts.supportsStreaming = false;
    const b = makeBackend('native_asr_stream') as NativeAsrStreamBackend;
    await expect(b.load(VOXTRAL, 'cpu', 'q4_k_m')).rejects.toBeInstanceOf(BackendLoadError);
    expect(b.isLoaded).toBe(false);
  });

  it('a feed the library refuses aborts and closes the stream, freeing its slot', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    const raw = model().streams.at(-1)!;
    raw.feedError = 'sk_asr_stream_open: unsupported (status -1)';
    await st.feed(new Float32Array(1600));
    expect([st.aborted, raw.closed]).toEqual([true, true]);
    await st.feed(new Float32Array(1600));                              // a dead stream takes nothing more
    expect(model().log.filter((e) => (e as unknown[])[0] === 'feed')).toHaveLength(1);
  });

  it('opened() asks the stream for its text with no audio, once the open has been answered', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    const raw = model().streams.at(-1)!;
    await st.opened();
    expect(model().log).toEqual([['feed', 0]]);                         // a zero-length feed: nothing decoded
    expect([st.aborted, raw.closed]).toEqual([false, false]);
    raw.committed = 'hello';
    await st.feed(new Float32Array(1600));
    expect(st.drain()).toEqual(['hello']);                              // the stream goes on as if never asked
  });

  it('opened() rejects with a refused open (no session for a further stream) and aborts the stream', async () => {
    const b = await streamBackend();
    const st = b.openStream();
    const raw = model().streams.at(-1)!;
    raw.feedError = 'sk_asr_stream_open: session: out of memory (status -6)';
    await expect(st.opened()).rejects.toThrow(/out of memory/);
    expect([st.aborted, raw.closed]).toEqual([true, true]);
    expect(String(st.error)).toMatch(/out of memory/);
  });
});

describe.skipIf(!process.env.SOKUJI_RUN_NATIVE_ASR || !process.env.SOKUJI_NATIVE_DIR)('a real model', () => {
  it('SenseVoice transcribes the test clip', async () => {
    cleanup();
    cleanup = () => {};
    process.env.HF_HOME = process.env.SOKUJI_REAL_HF_HOME ?? `${process.env.HOME}/.cache/huggingface`;
    useNative(loadNative(process.env.SOKUJI_NATIVE_DIR!), process.env.SOKUJI_NATIVE_DIR!);
    const { snapshotPath } = await import('../models/hfCache');
    const fs = await import('node:fs');
    const dir = snapshotPath('csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17')!;
    const wav = fs.readFileSync(`${dir}/test_wavs/en.wav`);
    const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.byteLength - 44) / 2);
    const audio = Float32Array.from(pcm, (v) => v / 32768);
    const b = batch();
    await b.load(REF, 'cpu', 'q8_0');
    expect((await b.transcribe(audio, 'en')).text.toLowerCase()).toContain('tribal');
    await b.unload();
  });
});
