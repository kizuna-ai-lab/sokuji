// @vitest-environment node
/**
 * The TTS backend (ported from sidecar/tests/test_tts_backend.py) over the fake addon, its files in a real hub-cache
 * layout under a temp HF_HOME: loading and staging, capabilities, one-shot and streaming synthesis, voices, the
 * voice-required families, the pocket_tts default preset, the GPU warm-up, and cancellation / unload.
 */
import '../test/env';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOAD_MS, setStuckHandler, ttsMs } from '../deadline';
import { restoreSeams, seams } from '../accel/seams';
import { BackendLoadError, makeBackend } from '../backends';
import { VOICE_REQUIRED_FAMILIES, splitArtifact, ttsModel } from '../catalog';
import { setNativeForTests } from '../native';
import { modelStatus } from '../models/status';
import { planConfig } from '../planner';
import { makeFakeNative, type FakeNative, type FakeTts, type FakeTtsOptions } from '../test/fakeNative';
import { cacheFile, freshHfHome } from '../test/hfFixture';
import { estimateSpeechSeconds } from '../../../src/lib/local-inference/native/speechTiming';
import { NativeTtsBackend, oneShotMs, streamedAudioCapSeconds, ttsTimings, type TtsConfig } from './backend';
import { restoreStagingSeams, stagingSeams } from './staging';

const REPO = 'acme/pocket-tts-en-gguf';
const REF = `${REPO}/pocket_tts-en/model.gguf`;
const ones = (n: number, v = 1) => new Array(n).fill(v);

let cleanup: () => void;
let fake: FakeNative;
let logs: string[];
let source: string;
const opts: FakeTtsOptions = {};
const useFake = (o: FakeTtsOptions = {}) => {
  for (const k of Object.keys(opts)) delete (opts as Record<string, unknown>)[k];
  Object.assign(opts, o);
  fake = makeFakeNative({ devices: [{ kind: 'vulkan' }, { kind: 'cpu' }, { kind: 'metal' }], tts: opts });
  setNativeForTests(fake);
};
const cfg = (ttsFamily: string, extra: Partial<TtsConfig> = {}): TtsConfig => ({ ttsFamily, ttsLanguage: '', ttsExtraFiles: [], ...extra });
const backend = () => makeBackend('native_tts') as NativeTtsBackend;
const loaded = async (family: string, device = 'cpu', o?: FakeTtsOptions, extra?: Partial<TtsConfig>) => {
  if (o) useFake(o);
  const b = backend();
  await b.load(REF, device, 'q8_0', cfg(family, extra));
  return { b, model: fake.ttsModels.at(-1)! };
};
const synths = (m: FakeTts) => m.log.filter((e) => (e as unknown[])[0] === 'synth');

beforeEach(() => {
  cleanup = freshHfHome();
  source = cacheFile(REPO, 'pocket_tts-en/model.gguf', 15).link;
  cacheFile('acme/flat-repo', 'model.gguf', 15);
  logs = [];
  seams.log = (_level, m) => { logs.push(m); };
  useFake();
});
afterEach(() => {
  ttsTimings.unloadDeadlineMs = 10_000;
  restoreSeams();
  restoreStagingSeams();
  setNativeForTests(null);
  cleanup();
});

describe('loading', () => {
  it('the registry has native_tts, with the class defaults', () => {
    const b = backend();
    expect([NativeTtsBackend.NAME, b.STREAMING, b.CLONES, b.sampleRate, b.isLoaded]).toEqual(['native_tts', false, false, 24000, false]);
  });

  it('stages the GGUF from the cached snapshot before loading it', async () => {
    const { b, model } = await loaded('pocket_tts');
    expect(model.path).not.toBe(source);
    expect(model.path.endsWith(path.join('pocket_tts-en', 'model.gguf'))).toBe(true);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(source).ino);
    expect(b.isLoaded).toBe(true);
  });

  it('a GGUF at the repo root stages too', async () => {
    const b = backend();
    await b.load('acme/flat-repo/model.gguf', 'cpu', 'q8_0', cfg('moss_tts_nano'));
    expect(fake.ttsModels[0].path.endsWith(`${path.sep}model.gguf`)).toBe(true);
    expect(fs.existsSync(fake.ttsModels[0].path)).toBe(true);
  });

  it('passes the family, the explicit device and the language', async () => {
    const { model } = await loaded('pocket_tts', 'vulkan', undefined, { ttsLanguage: 'english' });
    expect([model.loadOptions, model.deviceIndex]).toEqual([{ family: 'pocket_tts', language: 'english', mode: 0 }, 0]);
  });

  it("passes the plan's speech mode: 1 for a card switched off streaming, 0 when absent (task #199)", async () => {
    expect((await loaded('qwen3_tts', 'cpu', undefined, { ttsMode: 1 })).model.loadOptions).toMatchObject({ mode: 1 });
    expect((await loaded('qwen3_tts', 'cpu')).model.loadOptions).toMatchObject({ mode: 0 });
  });

  it('a CPU plan passes the explicit CPU device, never none', async () => {
    expect((await loaded('pocket_tts', 'cpu')).model.deviceIndex).toBe(1);
  });

  it('needs a family, an org/repo/dir/file artifact, a known device, and the file cached', async () => {
    await expect(backend().load(REF, 'cpu', 'q8_0', cfg(''))).rejects.toBeInstanceOf(BackendLoadError);
    await expect(backend().load(REF, 'cpu', 'q8_0')).rejects.toBeInstanceOf(BackendLoadError);
    await expect(backend().load('acme/bare-repo', 'cpu', 'q8_0', cfg('moss_tts_nano'))).rejects.toBeInstanceOf(BackendLoadError);
    const b = backend();
    await expect(b.load(REF, 'nope', 'q8_0', cfg('pocket_tts'))).rejects.toBeInstanceOf(BackendLoadError);
    expect(b.isLoaded).toBe(false);
    await expect(backend().load('acme/missing/dir/model.gguf', 'cpu', 'q8_0', cfg('moss_tts_nano'))).rejects.toThrow(/not in the model cache/);
  });

  it('a library load failure is a BackendLoadError with its words', async () => {
    useFake({ loadError: 'sk_tts_load: unknown family' });
    await expect(backend().load(REF, 'cpu', 'q8_0', cfg('bogus_family'))).rejects.toThrow(/unknown family/);
  });

  it('the capabilities become the instance\'s own', async () => {
    const { b } = await loaded('supertonic', 'cpu', { caps: { streaming: true, clones: true, sampleRate: 44100 } });
    expect([b.STREAMING, b.CLONES, b.sampleRate]).toEqual([true, true, 44100]);
    const b2 = backend();
    expect([b2.STREAMING, b2.CLONES, b2.sampleRate]).toEqual([false, false, 24000]);
  });

  it('a reload unloads the previous model first', async () => {
    const { b, model: first } = await loaded('moss_tts_nano');
    await b.load(REF, 'cpu', 'q8_0', cfg('moss_tts_nano'));
    expect(first.unloaded).toBe(true);
    expect(fake.ttsModels.at(-1)).not.toBe(first);
  });

  it("stages a card's preset assets beside the GGUF", async () => {
    const extra = cacheFile(REPO, 'pocket_tts-en/embeddings/alba.safetensors', 5).link;
    const { model } = await loaded('pocket_tts', 'cpu', undefined, { ttsLanguage: 'english', ttsExtraFiles: [['embeddings/alba.safetensors', 999]] });
    const staged = path.join(path.dirname(model.path), 'embeddings', 'alba.safetensors');
    expect(fs.statSync(staged).ino).toBe(fs.statSync(extra).ino);
  });

  it('stages a companion named from the repo root at its repo path (MioCodec for MioTTS)', async () => {
    const codec = cacheFile(REPO, 'MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf', 7).link;
    const { model } = await loaded('miotts', 'cpu', undefined, { ttsExtraFiles: [['/MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf', 7]] });
    const staged = path.join(path.dirname(path.dirname(model.path)), 'MioCodec-25Hz-44.1kHz-v2-GGUF', 'miocodec-25hz-44khz-v2-q8_0.gguf');
    expect(fs.statSync(staged).ino).toBe(fs.statSync(codec).ino);
  });

  it('stages once across repeated loads, and again after the staging tree was wiped', async () => {
    const first = (await loaded('pocket_tts')).model.path;
    const firstIno = fs.statSync(first).ino;
    const second = (await loaded('pocket_tts')).model.path;
    expect([second, fs.statSync(second).ino]).toEqual([first, firstIno]);
    fs.rmSync(first);
    const third = (await loaded('pocket_tts')).model.path;
    expect([third, fs.existsSync(third)]).toEqual([first, true]);
  });

  it('copies when a hard link is impossible', async () => {
    stagingSeams.link = async () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); };
    const { b, model } = await loaded('pocket_tts');
    expect(b.isLoaded).toBe(true);
    expect(fs.readFileSync(model.path).length).toBe(15);
  });
});

// Review on #902: a pinned card was downloaded at its commit but loaded from whatever `main` named, so two cards of one
// repo at different commits broke each other's load while both read "ready". Each rung loads from its plan's revision.
describe('a rung loads from its own revision', () => {
  const SHARED = 'audio-cpp/audio.cpp-gguf';
  const PIN = '260c7cdefe0c7508190235869deae079782dd5e4';
  const NEWER = 'f'.repeat(40);
  const OLDER = 'a'.repeat(40);
  /** A card's first rung and the config its plan carries (the planner's own planConfig). */
  const rung = (id: string) => {
    const card = ttsModel(id)!;
    const d = card.deployments[0];
    return { d, file: splitArtifact(d.artifact)[1]!, config: planConfig(card, d) };
  };
  const loadRung = async (r: ReturnType<typeof rung>) => {
    await backend().load(r.d.artifact, 'cpu', r.d.computeType, r.config);
    return fake.ttsModels.at(-1)!;
  };
  const stagedUnder = (p: string, commit: string) => p.split(path.sep).some((seg) => seg === `${SHARED.replace('/', '--')}__${commit}`);

  it('a pinned card loads from its pinned snapshot after another card moved main on (Kokoro at its pin, M5 at a newer main)', async () => {
    const kokoro = rung('kokoro-82m');
    const m5 = rung('m5-tts-voiceclone');
    expect([kokoro.d.revision, m5.d.revision]).toEqual([PIN, null]);
    const link = cacheFile(SHARED, kokoro.file, 3, { commit: PIN }).link;
    cacheFile(SHARED, m5.file, 3, { commit: NEWER });                 // main → NEWER, whose snapshot has no Kokoro
    expect(modelStatus('kokoro-82m')).toBe('ready');                  // its status reads the pin: it must load from there
    const model = await loadRung(kokoro);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(link).ino);
    expect(stagedUnder(model.path, PIN)).toBe(true);
  });

  it("a pinned card's companion comes from the pinned snapshot too, staged beside it (MioTTS and its MioCodec)", async () => {
    const mio = rung('miotts-1.7b');
    const codecFile = 'MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf';
    expect(mio.d.revision).toBe(PIN);
    const gguf = cacheFile(SHARED, mio.file, 3, { commit: PIN }).link;
    const codec = cacheFile(SHARED, codecFile, 4, { commit: PIN }).link;
    cacheFile(SHARED, rung('m5-tts-voiceclone').file, 3, { commit: NEWER });
    const model = await loadRung(mio);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(gguf).ino);
    const staged = path.join(path.dirname(path.dirname(model.path)), ...codecFile.split('/'));
    expect(fs.statSync(staged).ino).toBe(fs.statSync(codec).ino);
    expect(stagedUnder(staged, PIN)).toBe(true);
  });

  it('a pinned rung never loads another commit\'s bytes: cached only at another commit, it is not in the cache', async () => {
    const kokoro = rung('kokoro-82m');
    cacheFile(SHARED, kokoro.file, 3, { commit: OLDER });              // an unpinned download from before the pin
    expect(modelStatus('kokoro-82m')).toBe('absent');
    await expect(loadRung(kokoro)).rejects.toThrow(/not in the model cache/);
  });

  it("an unpinned card still loads after a pinned card's download pointed main at the pin (M5 at main, then Kokoro)", async () => {
    const m5 = rung('m5-tts-voiceclone');
    const link = cacheFile(SHARED, m5.file, 3, { commit: OLDER }).link;
    cacheFile(SHARED, rung('kokoro-82m').file, 3, { commit: PIN });    // main → PIN, as the pinned download leaves it
    expect(modelStatus('m5-tts-voiceclone')).toBe('ready');
    const model = await loadRung(m5);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(link).ino);
    expect(stagedUnder(model.path, OLDER)).toBe(true);
  });

  it("an unpinned card resolves main's snapshot first, as before", async () => {
    const m5 = rung('m5-tts-voiceclone');
    cacheFile(SHARED, m5.file, 3, { commit: OLDER, blobName: 'older-m5' });
    const link = cacheFile(SHARED, m5.file, 5, { commit: NEWER, blobName: 'newer-m5' }).link;   // main → NEWER
    const model = await loadRung(m5);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(link).ino);
    expect(stagedUnder(model.path, NEWER)).toBe(true);
  });

  // Batch 3's rung shapes: files in a subfolder of the repo, pinned.
  it("a pinned GGUF in a subfolder loads from its pin, its config.json staged beside it (sanoTTS heart-nano: gguf/heart-nano-f32.gguf + gguf/config.json)", async () => {
    const sano = rung('sanotts-heart-nano');
    const SANO = 'ampixa/sanoTTS';
    expect([sano.d.revision, sano.file, sano.config.ttsExtraFiles]).toEqual([expect.stringMatching(/^[0-9a-f]{40}$/), 'gguf/heart-nano-f32.gguf', [['config.json', 489]]]);
    const pin = sano.d.revision!;
    const gguf = cacheFile(SANO, 'gguf/heart-nano-f32.gguf', 3, { commit: pin }).link;
    const cfgFile = cacheFile(SANO, 'gguf/config.json', 4, { commit: pin }).link;
    // main → NEWER, whose snapshot holds the same files as other bytes: only the pin picks the right ones
    cacheFile(SANO, 'gguf/heart-nano-f32.gguf', 3, { commit: NEWER, blobName: 'newer-gguf' });
    cacheFile(SANO, 'gguf/config.json', 4, { commit: NEWER, blobName: 'newer-config' });
    expect(modelStatus('sanotts-heart-nano')).toBe('ready');
    const model = await loadRung(sano);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(gguf).ino);
    expect(fs.statSync(path.join(path.dirname(model.path), 'config.json')).ino).toBe(fs.statSync(cfgFile).ino);
    expect(model.path.split(path.sep).some((seg) => seg === `${SANO.replace('/', '--')}__${pin}`)).toBe(true);
  });

  it("a pinned rung's extra file in another subfolder loads from the pin (Pocket TTS Small: embeddings/alba.safetensors beside the GGUF's folder)", async () => {
    const small = rung('pocket-tts-small-18m');
    expect([small.d.revision, small.config.ttsExtraFiles]).toEqual([PIN, [['embeddings/alba.safetensors', 4163992]]]);
    const gguf = cacheFile(SHARED, small.file, 3, { commit: PIN }).link;
    const alba = cacheFile(SHARED, `${small.file.slice(0, small.file.lastIndexOf('/'))}/embeddings/alba.safetensors`, 4, { commit: PIN }).link;
    // main → NEWER, whose snapshot holds the same files as other bytes: only the pin picks the right ones
    cacheFile(SHARED, small.file, 3, { commit: NEWER, blobName: 'newer-small-gguf' });
    cacheFile(SHARED, `${small.file.slice(0, small.file.lastIndexOf('/'))}/embeddings/alba.safetensors`, 4, { commit: NEWER, blobName: 'newer-alba' });
    expect(modelStatus('pocket-tts-small-18m')).toBe('ready');
    const model = await loadRung(small);
    expect(fs.statSync(model.path).ino).toBe(fs.statSync(gguf).ino);
    expect(fs.statSync(path.join(path.dirname(model.path), 'embeddings', 'alba.safetensors')).ino).toBe(fs.statSync(alba).ino);
    expect(stagedUnder(model.path, PIN)).toBe(true);
  });
});

describe('synthesis', () => {
  it('one-shot: every chunk joined, the rate, the time; speed and language reach the synth', async () => {
    const { b, model } = await loaded('moss_tts_nano', 'cpu', { chunks: [{ pcm: ones(50) }, { pcm: ones(50) }] });
    b.setLanguage('ja');
    const [samples, rate, ms, channels] = await b.generate('hello', 1.5);
    expect([samples.length, rate, ms >= 0, channels]).toEqual([100, 24000, true, 1]);
    expect(synths(model).at(-1)).toEqual(['synth', 'hello', 'ja', 1.5]);
  });

  it('one-shot keeps the rate the synth actually returned, and its channels', async () => {
    const { b } = await loaded('moss_tts_nano', 'cpu', { chunks: [{ pcm: ones(10), rate: 16000, channels: 2 }] });
    const [samples, rate, , channels] = await b.generate('hello');
    expect([samples.length, rate, channels]).toEqual([10, 16000, 2]);
  });

  it('streaming: every chunk, each with its own rate and channels', async () => {
    const { b } = await loaded('omnivoice', 'cpu', { caps: { streaming: true }, chunks: [{ pcm: ones(10) }, { pcm: ones(10), rate: 16000 }, { pcm: ones(10), channels: 2 }] });
    await b.setVoice(new Float32Array(10), 24000, 'hi');
    const got: unknown[] = [];
    await b.generateStream('hello', 1, undefined, (pcm, sr, ch) => got.push([pcm.length, sr, ch]));
    expect(got).toEqual([[10, 24000, 1], [10, 16000, 1], [10, 24000, 2]]);
    expect(b.inFlight).toBe(0);
  });

  it('a real streaming failure is thrown after the chunks before it', async () => {
    const { b } = await loaded('omnivoice', 'cpu', { caps: { streaming: true }, chunks: [{ pcm: ones(10) }, { pcm: ones(10) }], failAfterFirst: 'decoder blew up' });
    await b.setVoice(new Float32Array(10), 24000, 'hi');
    let n = 0;
    await expect(b.generateStream('hello', 1, undefined, () => { n++; })).rejects.toThrow(/decoder blew up/);
    expect(n).toBe(1);
  });

  it('a streamed sentence the library says produced no audio fails as that sentence; the next one is served (native 1.5.1)', async () => {
    const { b } = await loaded('omnivoice', 'cpu', { caps: { streaming: true }, synthError: 'sk_tts_synth: no audio produced' });
    await b.setVoice(new Float32Array(10), 24000, 'hi');
    let n = 0;
    await expect(b.generateStream('hello', 1, undefined, () => { n++; })).rejects.toThrow('sk_tts_synth: no audio produced');
    expect([n, b.inFlight, b.isLoaded]).toEqual([0, 0, true]);
    delete opts.synthError;
    await b.generateStream('hello', 1, undefined, () => { n++; });
    expect(n).toBe(1);
  });

  it('a voice clip: its length, rate and reference text; an empty text is none', async () => {
    const { b, model } = await loaded('qwen3_tts');
    await b.setVoice(new Float32Array(2400), 24000, 'hello there');
    expect(model.voice).toEqual([2400, 24000, 'hello there']);
    await b.setVoice(new Float32Array(2400), 24000);
    expect(model.voice).toEqual([2400, 24000, null]);
  });

  it('a built-in voice is a preset; the presets are the voices', async () => {
    const { b, model } = await loaded('supertonic');
    await b.setBuiltinVoice('Robert');
    expect(model.preset).toBe('Robert');
    expect(await b.listBuiltinVoices()).toEqual(['Alba', 'Bella']);
  });

  it('every call is a BackendLoadError before a load', async () => {
    const b = backend();
    await expect(b.generate('hi')).rejects.toBeInstanceOf(BackendLoadError);
    await expect(b.generateStream('hi', 1, undefined, () => {})).rejects.toBeInstanceOf(BackendLoadError);
    await expect(b.setVoice(new Float32Array(10), 24000)).rejects.toBeInstanceOf(BackendLoadError);
    await expect(b.setBuiltinVoice('x')).rejects.toBeInstanceOf(BackendLoadError);
    await expect(b.listBuiltinVoices()).rejects.toBeInstanceOf(BackendLoadError);
  });

  it('the fake refuses everything once unloaded, as the addon does', async () => {
    const { b, model } = await loaded('moss_tts_nano');
    await b.unload();
    expect(model.unloaded).toBe(true);
    expect(b.isLoaded).toBe(false);
    expect(() => model.synth('hi', null, 1, { onAudio: () => {} })).toThrow(/unloaded/);
    await expect(model.setVoice(new Float32Array(1), 24000, null)).rejects.toThrow(/unloaded/);
    await expect(model.setPreset('x')).rejects.toThrow(/unloaded/);
    await expect(model.presets()).rejects.toThrow(/unloaded/);
  });
});

// Task #215: Qwen3-TTS cloning from a quiet clip (-62 dBFS) wrote silence instead of its end token and then babbled (24 %
// of sentences; 1.2 % with the clip at -20 dBFS). Every clip reaches the library at -20 dBFS RMS, its peak at most -1 dBFS.
describe('the reference clip reaches the library at a speaking level', () => {
  const dbfs = (v: number) => 20 * Math.log10(v);
  const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  /** A sine whose RMS is `rmsDb` dBFS. */
  const sine = (n: number, rmsDb: number, hz = 220) =>
    Float32Array.from({ length: n }, (_, i) => Math.SQRT2 * 10 ** (rmsDb / 20) * Math.sin((2 * Math.PI * hz * i) / 24000));
  const TRANSCRIPT = '滑雪路线通常比徒步路线更陡峭。';

  it('a quiet clip (-62 dBFS) arrives at -20 dBFS RMS, its transcript and the caller\'s array as they were', async () => {
    const { b, model } = await loaded('qwen3_tts');
    const clip = sine(24000, -62);
    const before = Float32Array.from(clip);
    expect(dbfs(rms(clip))).toBeCloseTo(-62, 3);
    await b.setVoice(clip, 24000, TRANSCRIPT);
    expect(Math.abs(dbfs(rms(model.voicePcm!)) - -20)).toBeLessThanOrEqual(0.1);
    expect(model.voice).toEqual([24000, 24000, TRANSCRIPT]);
    expect(clip).toEqual(before);
  });

  it('a loud clip arrives at -20 dBFS RMS too', async () => {
    const { b, model } = await loaded('qwen3_tts');
    await b.setVoice(sine(24000, -4), 24000, TRANSCRIPT);
    expect(Math.abs(dbfs(rms(model.voicePcm!)) - -20)).toBeLessThanOrEqual(0.1);
    expect(dbfs(peak(model.voicePcm!))).toBeLessThan(-1);
  });

  it('a clip with a 0 dBFS peak that -20 dBFS RMS would push past -1 dBFS arrives with its peak at -1 dBFS', async () => {
    const { b, model } = await loaded('qwen3_tts');
    const clip = sine(24000, -30);                       // crest far above 19 dB once the clicks are in
    for (const at of [3000, 9000, 15000]) { clip[at] = 1; clip[at + 1] = -1; }
    expect(dbfs(peak(clip))).toBe(0);
    await b.setVoice(clip, 24000, TRANSCRIPT);
    expect(Math.abs(dbfs(peak(model.voicePcm!)) - -1)).toBeLessThanOrEqual(0.1);
    expect(dbfs(rms(model.voicePcm!))).toBeLessThan(-20);
    expect(model.voice![2]).toBe(TRANSCRIPT);
  });

  it('a silent clip, or one with a non-finite sample, arrives unchanged', async () => {
    const { b, model } = await loaded('qwen3_tts');
    await b.setVoice(new Float32Array(2400), 24000, TRANSCRIPT);
    expect([...model.voicePcm!]).toEqual(new Array(2400).fill(0));
    expect(model.voice).toEqual([2400, 24000, TRANSCRIPT]);
    const broken = sine(2400, -62);
    broken[100] = Number.NaN;
    await b.setVoice(broken, 24000, TRANSCRIPT);
    expect(model.voicePcm!.slice(0, 100)).toEqual(broken.slice(0, 100));
    expect(Number.isNaN(model.voicePcm![100])).toBe(true);
    const infinite = sine(2400, -62);
    infinite[5] = Number.POSITIVE_INFINITY;
    await b.setVoice(infinite, 24000, TRANSCRIPT);
    expect(model.voicePcm).toEqual(infinite);
  });

  it.each(['qwen3_tts', 'omnivoice', 'index_tts2', 'moss_tts_nano', 'cosyvoice3', 'pocket_tts'])('every family that clones gets it: %s', async (family) => {
    const { b, model } = await loaded(family);
    await b.setVoice(sine(24000, -62), 24000, TRANSCRIPT);
    expect(Math.abs(dbfs(rms(model.voicePcm!)) - -20)).toBeLessThanOrEqual(0.1);
  });
});

describe('the voice-required families', () => {
  it.each([...VOICE_REQUIRED_FAMILIES].sort())('%s refuses a bare synth before the library, and synthesizes once a voice is set', async (family) => {
    const { b, model } = await loaded(family, 'cpu', { caps: { streaming: true } });
    await expect(b.generate('hello')).rejects.toThrow(new RegExp(family));
    await expect(b.generateStream('hello', 1, undefined, () => {})).rejects.toThrow(new RegExp(family));
    expect([synths(model), b.inFlight]).toEqual([[], 0]);
    await b.setVoice(new Float32Array(2400), 24000, 'hello there');
    expect((await b.generate('hello'))[0]).toBeInstanceOf(Float32Array);
    let n = 0;
    await b.generateStream('hello', 1, undefined, () => { n++; });
    expect(n).toBe(1);
  });

  it.each(['voxcpm1', 'voxcpm2', 'irodori_tts', 'moss_tts_nano'])('%s synthesizes with no voice set', async (family) => {
    expect(VOICE_REQUIRED_FAMILIES.has(family)).toBe(false);
    const { b } = await loaded(family);
    expect((await b.generate('hello'))[0]).toBeInstanceOf(Float32Array);
  });
});

describe('default voices and the warm-up', () => {
  const pocket: FakeTtsOptions = { needsVoice: true, presets: ['alba'] };

  it('pocket_tts on CPU takes its first preset as the default voice, with no warm-up', async () => {
    const { b, model } = await loaded('pocket_tts', 'cpu', pocket);
    expect([model.preset, b.voiceSet, synths(model)]).toEqual(['alba', true, []]);
    expect((await b.generate('hello'))[0]).toBeInstanceOf(Float32Array);
  });

  it('a pocket_tts card with no preset (de/es/it/pt) refuses a bare synth before the library, and does not warm up', async () => {
    const { b, model } = await loaded('pocket_tts', 'vulkan', { needsVoice: true, presets: [] });
    expect(synths(model)).toEqual([]);                                     // no warm-up: it cannot speak yet
    await expect(b.generate('hallo')).rejects.toThrow(/pocket_tts/);
    expect(synths(model)).toEqual([]);
    await b.setVoice(new Float32Array(2400), 24000, 'hallo');
    expect((await b.generate('hallo'))[0]).toBeInstanceOf(Float32Array);
  });

  it('pocket_tts on a GPU takes the preset, then warms up for real', async () => {
    const { b, model } = await loaded('pocket_tts', 'vulkan', pocket);
    expect([model.preset, b.voiceSet, b.inFlight]).toEqual(['alba', true, 0]);
    expect(synths(model)).toEqual([['synth', 'Warm-up.', null, 1]]);
    expect(logs.some((l) => l.includes("warm-up synth for family='pocket_tts'"))).toBe(true);
    expect(logs.some((l) => l.includes('warm-up synth failed'))).toBe(false);
  });

  it('the warm-up speaks the session language: families that refuse an empty one (m5 built-in voice, zonos3) warm up too', async () => {
    const { model } = await loaded('m5_tts_customvoice', 'vulkan', undefined, { sessionLanguage: 'ja' });
    expect(synths(model)).toEqual([['synth', 'Warm-up.', 'ja', 1]]);
  });

  it('a GPU load warms up once and discards it, Metal too; CPU does not', async () => {
    expect(synths((await loaded('moss_tts_nano', 'vulkan')).model)).toEqual([['synth', 'Warm-up.', null, 1]]);
    expect(logs.some((l) => l.toLowerCase().includes('warm-up') && l.includes('moss_tts_nano'))).toBe(true);
    expect(synths((await loaded('moss_tts_nano', 'metal')).model)).toEqual([['synth', 'Warm-up.', null, 1]]);
    expect(synths((await loaded('moss_tts_nano', 'cpu')).model)).toEqual([]);
  });

  it('the warm-up synth is not cut at the ordinary synth deadline: the first GPU compile can take minutes', async () => {
    useFake({ gateBefore: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const stuck: string[] = [];
    setStuckHandler((j) => stuck.push(j));
    try {
      const b = backend();
      const loading = b.load(REF, 'vulkan', 'q8_0', cfg('moss_tts_nano'));
      // Wait, on the real clock, until the warm-up synth is really waiting; the fake clock starts only then.
      const entered = () => fake.ttsModels.at(-1)?.log.some((e) => (e as unknown[])[0] === 'synth') === true;
      const until = performance.now() + 20_000;
      while (!entered() && performance.now() < until) await new Promise((r) => setImmediate(r));
      expect(entered()).toBe(true);
      await vi.advanceTimersByTimeAsync(120_000);                // far past the 34 s a short text gets
      expect(stuck).toEqual([]);
      fake.ttsModels.at(-1)!.release();
      await loading;
      expect(stuck).toEqual([]);
    } finally {
      vi.useRealTimers();
      setStuckHandler(() => {});
    }
  });

  it('supertonic gets no default preset, and on a GPU warms up bare', async () => {
    const gpu = await loaded('supertonic', 'vulkan');
    expect([gpu.model.preset, gpu.b.voiceSet, synths(gpu.model)]).toEqual([null, false, [['synth', 'Warm-up.', null, 1]]]);
    const cpu = await loaded('supertonic', 'cpu');
    expect([cpu.model.preset, cpu.b.voiceSet, synths(cpu.model)]).toEqual([null, false, []]);
  });

  it.each(['qwen3_tts', 'omnivoice'])('%s on a GPU skips the warm-up (it cannot synthesize bare)', async (family) => {
    const { b, model } = await loaded(family, 'vulkan');
    expect([b.isLoaded, synths(model), b.voiceSet]).toEqual([true, [], false]);
  });

  // Its first synth also reads the weights (longcat_audiodit2 on an M4: 32 s, then 5 s), which the first sentence of a
  // session paid, past its deadline when it was short.
  it.each(['qwen3_tts', 'longcat_audiodit2'])('%s on a GPU warms up once its first voice is set, and only then', async (family) => {
    const { b, model } = await loaded(family, 'metal', undefined, { sessionLanguage: 'zh' });
    expect(synths(model)).toEqual([]);
    await b.setVoice(new Float32Array(2400), 24000, 'hello');
    expect(synths(model)).toEqual([['synth', 'Warm-up.', 'zh', 1]]);
    await b.setVoice(new Float32Array(4800), 24000, 'another');
    expect(synths(model)).toHaveLength(1);
  });

  it('a family that needs a voice warms up after a built-in one too, and after a clip where its card has no preset', async () => {
    const named = await loaded('qwen3_tts', 'vulkan');
    await named.b.setBuiltinVoice('Alba');
    expect(synths(named.model)).toHaveLength(1);
    const bare = await loaded('pocket_tts', 'vulkan', { needsVoice: true, presets: [] });
    await bare.b.setVoice(new Float32Array(2400), 24000, 'hallo');
    expect(synths(bare.model)).toHaveLength(1);
  });

  it('setting a voice does not warm up a model that did at load, nor one on the CPU', async () => {
    const warm = await loaded('moss_tts_nano', 'vulkan');
    await warm.b.setVoice(new Float32Array(2400), 24000);
    expect(synths(warm.model)).toHaveLength(1);
    const cpu = await loaded('qwen3_tts', 'cpu');
    await cpu.b.setVoice(new Float32Array(2400), 24000, 'hello');
    expect(synths(cpu.model)).toEqual([]);
  });

  it('a failed warm-up after the voice leaves the voice set, and says so', async () => {
    const { b } = await loaded('qwen3_tts', 'vulkan', { synthError: 'gpu pipeline compile wedged' });
    await b.setVoice(new Float32Array(2400), 24000, 'hello');
    expect([b.isLoaded, b.voiceSet, b.inFlight]).toEqual([true, true, 0]);
    expect(logs.some((l) => l.includes('warm-up synth failed') && l.includes('gpu pipeline compile wedged'))).toBe(true);
  });

  it('the warm-up after a voice follows the caller\'s signal: not started once aborted, and no failure to log', async () => {
    const { b, model } = await loaded('qwen3_tts', 'vulkan');
    await b.setVoice(new Float32Array(2400), 24000, 'hello', AbortSignal.abort());
    expect([synths(model), b.voiceSet, b.inFlight]).toEqual([[], true, 0]);
    const running = await loaded('qwen3_tts', 'vulkan', {});
    const stop = new AbortController();
    const generate = vi.spyOn(running.b, 'generate').mockImplementation((_t, _s, signal) => new Promise((_r, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('sk_tts_synth: cancelled (status -5)')));
    }));
    const set = running.b.setBuiltinVoice('Alba', stop.signal);
    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    stop.abort();
    await set;
    expect(logs.some((l) => l.includes('warm-up synth failed'))).toBe(false);
  });

  it('a failed warm-up does not fail the load, and says so', async () => {
    const { b } = await loaded('moss_tts_nano', 'vulkan', { synthError: 'gpu pipeline compile wedged' });
    expect([b.isLoaded, b.inFlight]).toEqual([true, 0]);
    expect(logs.some((l) => l.toLowerCase().includes('warm-up') && l.includes('gpu pipeline compile wedged'))).toBe(true);
  });
});

describe('the synth deadline', () => {
  // 'hello' (5 characters) gets ttsMs(5) = 32.5 s.
  const many = (n: number) => Array.from({ length: n }, () => ({ pcm: ones(10) }));
  let stuck: string[];
  const streamingWithVoice = async (o: FakeTtsOptions) => {
    const r = await loaded('omnivoice', 'cpu', { caps: { streaming: true }, ...o });
    await r.b.setVoice(new Float32Array(10), 24000, 'hi');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    return r;
  };
  beforeEach(() => { stuck = []; setStuckHandler((j) => stuck.push(j)); });
  afterEach(() => { vi.useRealTimers(); setStuckHandler(() => {}); });

  it('a streaming synth that keeps delivering for longer than its budget is not stuck', async () => {
    const { b } = await streamingWithVoice({ chunks: many(20), chunkEveryMs: 5000 });    // a chunk every 5 s for 100 s
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; });
    await vi.advanceTimersByTimeAsync(100_000);
    await run;
    expect([n, stuck, b.inFlight]).toEqual([20, [], 0]);
  });

  it('a streaming synth whose chunks stop is stuck once its budget passes with no new chunk', async () => {
    const { b } = await streamingWithVoice({ chunks: many(20), chunkEveryMs: 5000, stallAfter: 3 });
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; }).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(15_000 + ttsMs(5) - 1);                            // the third chunk at 15 s, then silence
    expect([n, stuck]).toEqual([3, []]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toBe('tts_synth delivered nothing for 32.5 s');
    expect(stuck).toEqual(['tts_synth']);
  });

  it('a streaming synth that falls silent after its last chunk, never ending, is stuck once its budget passes', async () => {
    const { b } = await streamingWithVoice({ chunks: many(3), chunkEveryMs: 5000, stallAfter: 3 });
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; }).then(() => 'ended', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(15_000 + ttsMs(5) - 1);                            // the last chunk at 15 s, then silence
    expect([n, stuck]).toEqual([3, []]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toBe('tts_synth delivered nothing for 32.5 s');
    expect(stuck).toEqual(['tts_synth']);
  });

  it('a streaming synth its deadline stops is cancelled: no chunk reaches the caller after the failure', async () => {
    const { b, model } = await streamingWithVoice({ chunks: many(200), chunkEveryMs: 5000 });   // 1000 s of chunks
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; }).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect(await run).toBe('tts_synth did not finish within 600 s');
    const atFailure = n;
    await vi.advanceTimersByTimeAsync(50_000);                                           // ten more chunks' time
    expect([n, model.signals[0]?.aborted, b.inFlight]).toEqual([atFailure, true, 0]);
  });

  it('a streaming synth that never ends is stopped at the load cap, even while it delivers', async () => {
    const { b } = await streamingWithVoice({ chunks: many(200), chunkEveryMs: 5000 });   // 1000 s of chunks
    const run = b.generateStream('hello', 1, undefined, () => {}).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(LOAD_MS - 1);
    expect(stuck).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toBe('tts_synth did not finish within 600 s');
    expect(stuck).toEqual(['tts_synth']);
  });

  it('a one-shot synth on a card measured slow gets the time its speed needs (task #213: CPU cards load offline)', async () => {
    // dots.tts SOAR on an i7-14700F took 69.9 s offline for this sentence; ttsMs(76) allows 68 s.
    const text = 'The Schengen zone, however, works somewhat like one country in this respect.';
    const { b } = await streamingWithVoice({ chunks: many(1), chunkEveryMs: 69_900 });
    b.setRtf(10);
    const run = b.generate(text).then(() => 'ended', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(69_900);
    expect([await run, stuck]).toEqual(['ended', []]);
    expect(oneShotMs(text, 10)).toBeGreaterThan(69_900);
  });

  it('the one-shot budget: the old total deadline for a fast or unmeasured card, never more than the load cap', () => {
    expect(oneShotMs('hello', null)).toBe(ttsMs(5));
    expect(oneShotMs('hello', 0.1)).toBe(ttsMs(5));
    expect(oneShotMs('a'.repeat(5000), 50)).toBe(LOAD_MS);
  });

  it('a one-shot synth keeps its total deadline, chunks or not', async () => {
    const { b } = await streamingWithVoice({ chunks: many(20), chunkEveryMs: 5000 });
    const run = b.generate('hello').catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(ttsMs(5));
    expect(await run).toBe('tts_synth did not finish within 32.5 s');
    expect(stuck).toEqual(['tts_synth']);
  });
});

describe('a streamed sentence that runs far past its text', () => {
  // 'hello' reads in about 5/13 = 0.38 s, so its cap is 30.38 s; each chunk here is 0.5 s at 24 kHz.
  const half = { pcm: new Float32Array(12000) };
  const halves = (n: number) => Array.from({ length: n }, () => half);
  let stuck: string[];
  const withVoice = async (o: FakeTtsOptions) => {
    const r = await loaded('omnivoice', 'cpu', { caps: { streaming: true }, ...o });
    await r.b.setVoice(new Float32Array(10), 24000, 'hi');
    return r;
  };
  beforeEach(() => { stuck = []; setStuckHandler((j) => stuck.push(j)); });
  afterEach(() => { setStuckHandler(() => {}); });

  it("its cap is 4x its text's spoken length, or that plus 30 s when that is more", () => {
    expect(streamedAudioCapSeconds('hello')).toBeCloseTo(5 / 13 + 30, 9);
    const runaway = '我进入大群中住着大量社交猫的生活。';                     // 16 ideographs + 。: 4.92 s → 34.92 s
    expect(streamedAudioCapSeconds(runaway)).toBeCloseTo(16 / 3.3 + 1 / 13 + 30, 9);
    const long = 'a'.repeat(520);                                           // 40 s → 160 s
    expect(streamedAudioCapSeconds(long)).toBeCloseTo(160, 9);
    for (const t of ['hello', runaway, long, 'こんにちは、元気ですか。', '안녕하세요']) {
      const est = estimateSpeechSeconds(t);
      expect(streamedAudioCapSeconds(t)).toBe(Math.max(4 * est, est + 30));
    }
  });

  it('is always above the native Qwen3 bound, so a runaway ends there as a normal sentence, not here as a failure', () => {
    // Mirrors qwen3_max_tokens (native/src/sk_tts_request.cpp): 5 s + 0.6 s per ideograph / kana / hangul / digit (ASCII
    // and full-width) + 0.15 s per other code point, in 12.5 frames a second, at most 2048 frames. Seconds of audio. The
    // ranges are cjk_like's and its digits' there.
    const cjk = new RegExp('[\\u1100-\\u11FF\\u2E80-\\u2FDF\\u3005-\\u3007\\u3021-\\u3029\\u3038-\\u303B\\u3041-\\u30FF'
      + '\\u3130-\\u318F\\u31F0-\\u31FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uA960-\\uA97F\\uAC00-\\uD7FF\\uF900-\\uFAFF'
      + '\\uFF66-\\uFF9F\\uFFA0-\\uFFDC\\u{1B000}-\\u{1B16F}\\u{20000}-\\u{3134F}]', 'u');
    const nativeBoundSeconds = (text: string) => {
      let hundredths = 500;
      for (const ch of text) hundredths += cjk.test(ch) || /[0-9\uFF10-\uFF19]/u.test(ch) ? 60 : 15;
      return Math.min(Math.ceil(hundredths / 8), 2048) / 12.5;
    };
    // The mirror gives the native helper's own answers: the frame counts native/tests/test_tts_request.cpp
    // (qwen3_bound) pins for qwen3_max_tokens, an ideograph outside the BMP included.
    const nativeFrames: Array<[string, number]> = [
      ['我进入大群中住着大量社交猫的生活。', 185], ['', 63], ['Hi.', 69], ['こんにちは', 100], ['カタカナ', 93],
      ['안녕하세요', 100], ['\u{20000}', 70], ['a'.repeat(1058), 2047], ['a'.repeat(1059), 2048],
      ['0123456789', 138], ['０１２３４５６７８９', 138], ['/', 65], [':', 65], ['／', 65], ['：', 65],
      ['Call 1-800-555-0199 or 1-888-555-0123 before 12/31/2025', 335],
    ];
    for (const [t, frames] of nativeFrames) expect(nativeBoundSeconds(t), t.slice(0, 20)).toBeCloseTo(frames / 12.5, 9);
    const samples = [
      '我进入大群中住着大量社交猫的生活。',                                                           // the 17-char runaway
      'The committee met on Tuesday morning to review the proposal for the new railway line, which would connect the north.'.slice(0, 100),
      '今日は天気がいいので、友達と一緒に公園へ散歩に行って、Tokyoの桜を見ながらお弁当を食べました。',
      'hello', '', '안녕하세요', 'a'.repeat(1500),
      '\u{20BB7}野家で\u{29E3D}を食べた。\u{20000}\u{20001}\u{20002}',                                // ideographs outside the BMP
      'Call 1-800-555-0199 or 1-888-555-0123 before 12/31/2025', '０１２３４５６７８９', '2025年12月31日',    // digits
      // Two phone sentences (110 characters): the native bound allows 48.5 s, above a cap that counted digits as letters.
      'Call 1-800-555-0199 or 1-888-555-0123 before 12/31/2025. Fax 1-800-555-0100 or 1-888-555-0177 by 01/15/2026.',
      '0'.repeat(60),
    ];
    for (const t of samples) {
      expect(streamedAudioCapSeconds(t), t).toBeGreaterThan(nativeBoundSeconds(t));
    }
    expect(nativeBoundSeconds(samples[0]!)).toBeCloseTo(14.8, 9);
    expect(samples[1]!.length).toBe(100);
  });

  it('a synth that never stops is cancelled at its cap and fails; the next request is served', async () => {
    const { b, model } = await withVoice({ chunks: halves(400) });           // 200 s of audio for 'hello'
    let n = 0;
    const first = await b.generateStream('hello', 1, undefined, () => { n++; }).then(() => 'ended', (e: Error) => e.message);
    expect(n).toBe(60);                                                      // 30.0 s: the 61st chunk would pass 30.38 s
    expect(first).toBe('tts_synth ran far past its text: cut at 30.0 s of audio (its text reads in about 0.4 s; cap 30.4 s)');
    expect([model.signals[0]?.aborted, b.inFlight, stuck]).toEqual([true, 0, []]);

    opts.chunks = halves(3);
    let m = 0;
    await b.generateStream('hello', 1, undefined, () => { m++; });
    expect([m, model.signals[1]?.aborted, b.inFlight, b.isLoaded]).toEqual([3, false, 0, true]);
  });

  it('a sentence that ends within its cap is whole', async () => {
    const { b } = await withVoice({ chunks: halves(60) });                   // 30.0 s for a 30.38 s cap
    let n = 0;
    await b.generateStream('hello', 1, undefined, () => { n++; });
    expect([n, stuck]).toEqual([60, []]);
  });

  it('the count is per sentence and in seconds of audio, at any rate and channel count', async () => {
    const stereo48k = { pcm: new Float32Array(48000), rate: 48000, channels: 2 };   // 0.5 s each
    const { b } = await withVoice({ chunks: Array.from({ length: 400 }, () => stereo48k) });
    for (let i = 0; i < 2; i++) {
      let n = 0;
      const r = await b.generateStream('hello', 1, undefined, () => { n++; }).then(() => 'ended', (e: Error) => e.message);
      expect([n, r.startsWith('tts_synth ran far past its text: cut at 30.0 s')]).toEqual([60, true]);
    }
  });
});

describe('cancellation and unload', () => {
  const streaming = (o: FakeTtsOptions) => ({ caps: { streaming: true }, chunks: [{ pcm: ones(10) }, { pcm: ones(10) }, { pcm: ones(10) }], ...o });
  const withVoice = async (o: FakeTtsOptions) => {
    const r = await loaded('omnivoice', 'cpu', streaming(o));
    await r.b.setVoice(new Float32Array(10), 24000, 'hi');
    return r;
  };

  it('cancel() stops a stream before its next chunk', async () => {
    const { b, model } = await withVoice({ gateAfterFirst: true });
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; if (n === 1) b.cancel(); });
    await model.started;
    model.release();
    await run;                                                          // quietly: a cancel is not a failure
    expect(n).toBe(1);
  });

  it('a cancel before the first chunk leaves none', async () => {
    const { b, model } = await withVoice({ gateBefore: true });
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; });
    await model.started;
    b.cancel();
    model.release();
    await run;
    expect(n).toBe(0);
  });

  it("the caller's signal stops its stream", async () => {
    const { b, model } = await withVoice({ gateAfterFirst: true });
    const controller = new AbortController();
    let n = 0;
    const run = b.generateStream('hello', 1, controller.signal, () => { n++; });
    await model.started;
    controller.abort();
    model.release();
    await run;
    expect([n, model.signals[0]?.aborted]).toEqual([1, true]);
  });

  it('cancel with nothing running is a no-op; finished calls leave nothing behind', async () => {
    const { b } = await loaded('moss_tts_nano');
    b.cancel();
    await b.generate('hello');
    expect(b.inFlight).toBe(0);
  });

  it('a one-shot synth can be cancelled too', async () => {
    const { b, model } = await loaded('moss_tts_nano', 'cpu', { gateBefore: true });
    const run = b.generate('hello');
    await model.started;
    b.cancel();
    model.release();
    await expect(run).rejects.toThrow(/cancelled/);
    expect(b.inFlight).toBe(0);
  });

  it('unload during a stream waits for it before freeing the model', async () => {
    const { b, model } = await withVoice({ gateAfterFirst: true });
    let n = 0;
    const run = b.generateStream('hello', 1, undefined, () => { n++; });
    await model.started;
    let done = false;
    const unload = b.unload().then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 50));
    expect(done).toBe(false);
    expect(model.log.some((e) => String((e as unknown[])[0]).startsWith('unload'))).toBe(false);
    model.release();
    await unload;
    await run;
    expect([n, model.log.at(-1), b.isLoaded]).toEqual([1, ['unload'], false]);
  });

  it('unload waits for every synth, a superseded one included', async () => {
    const { b, model } = await withVoice({ gateAfterFirst: true });
    const first = b.generateStream('first', 1, undefined, () => {});
    await model.started;
    b.cancel();
    const second = b.generateStream('second', 1, undefined, () => {});
    await new Promise((r) => setImmediate(r));
    expect(model.active).toBe(2);
    const unload = b.unload();
    await new Promise((r) => setTimeout(r, 50));
    expect(model.log.some((e) => String((e as unknown[])[0]).startsWith('unload'))).toBe(false);
    model.release();
    await unload;
    await Promise.all([first, second]);
    expect([model.active, model.maxActive >= 2, model.log.at(-1)]).toEqual([0, true, ['unload']]);
  });

  it('unload during a one-shot synth waits for it', async () => {
    const { b, model } = await loaded('moss_tts_nano', 'cpu', { gateBefore: true });
    const run = b.generate('hello').catch((e) => e);
    await model.started;
    const unload = b.unload();
    await new Promise((r) => setTimeout(r, 50));
    expect(model.log.some((e) => String((e as unknown[])[0]).startsWith('unload'))).toBe(false);
    model.release();
    await unload;
    expect(await run).toBeInstanceOf(Error);                            // aborted by the unload
    expect([model.log.at(-1), b.isLoaded]).toEqual([['unload'], false]);
  });

  it('unload waits out its deadline when a synth never ends, and lets go of the model', async () => {
    ttsTimings.unloadDeadlineMs = 300;
    const { b, model } = await loaded('moss_tts_nano', 'cpu', { wedged: true });
    void b.generate('hello').catch(() => {});
    await model.started;
    const t0 = Date.now();
    await b.unload();
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(3000);
    expect(b.isLoaded).toBe(false);
  });

  it('an unload racing a load waits for its warm-up before freeing the model', async () => {
    useFake({ gateBefore: true });
    const b = backend();
    const load = b.load(REF, 'vulkan', 'q8_0', cfg('moss_tts_nano'));
    await new Promise<void>((r) => { const t = setInterval(() => { if (fake.ttsModels.length > 0) { clearInterval(t); r(); } }, 5); });
    const model = fake.ttsModels[0];
    await model.started;                                                // inside the warm-up
    const unload = b.unload();
    await new Promise((r) => setTimeout(r, 50));
    expect(model.log.some((e) => String((e as unknown[])[0]).startsWith('unload'))).toBe(false);
    model.release();
    await unload;
    await load;
    expect([model.log.at(-1), b.isLoaded]).toEqual([['unload'], false]);
  });
});

describe('speech length estimates follow the applied speed', () => {
  const HELLO = 5 / 13;      // 'hello' at 1x, in seconds
  it('the cap and the deadline divide by the speed, a bad speed counting as 1', () => {
    expect(streamedAudioCapSeconds('hello', 0.5)).toBeCloseTo(2 * HELLO + 30, 9);
    expect(streamedAudioCapSeconds('hello', 0)).toBeCloseTo(HELLO + 30, 9);
    const text = 'a'.repeat(130);                                    // 10 s at 1x
    expect(oneShotMs(text, 5, 0.5)).toBeCloseTo(30_000 + 3 * 20 * 5 * 1000, 6);
    expect(oneShotMs(text, 5, NaN)).toBeCloseTo(30_000 + 3 * 10 * 5 * 1000, 6);
    expect(oneShotMs(text, 5)).toBeCloseTo(30_000 + 3 * 10 * 5 * 1000, 6);
  });

  describe('through the loaded card', () => {
    const half = { pcm: new Float32Array(12000) };                    // 0.5 s at 24 kHz
    const halves = (n: number) => Array.from({ length: n }, () => half);
    let stuck: string[];
    beforeEach(() => { stuck = []; setStuckHandler((j) => stuck.push(j)); });
    afterEach(() => { vi.useRealTimers(); setStuckHandler(() => {}); });
    const ready = async (family: string, o: FakeTtsOptions) => {
      const r = await loaded(family, 'cpu', { caps: { streaming: true }, ...o });
      await r.b.setVoice(new Float32Array(10), 24000, 'hi');
      return r;
    };

    it('the streamed cap grows at 0.5 for Supertonic and does not for Qwen3-TTS', async () => {
      // 'hello' at 1x caps at 30.38 s (60 half-second chunks); at 0.5 it reads 0.77 s and caps at 30.77 s (61 chunks).
      const counts: Record<string, number> = {};
      for (const family of ['supertonic', 'qwen3_tts']) {
        const { b } = await ready(family, { chunks: halves(100) });
        let n = 0;
        await b.generateStream('hello', 0.5, undefined, () => { n++; }).catch(() => {});
        counts[family] = n;
      }
      expect(counts).toEqual({ supertonic: 61, qwen3_tts: 60 });
    });

    it('the one-shot deadline grows at 0.5 for Supertonic and does not for Qwen3-TTS', async () => {
      // 76 characters at rtf 10: 1x allows about 205 s, 0.5 about 381 s; the one chunk lands at 300 s.
      const text = 'The Schengen zone, however, works somewhat like one country in this respect.';
      const outcomes: Record<string, string> = {};
      for (const family of ['supertonic', 'qwen3_tts']) {
        const { b } = await ready(family, { chunks: [{ pcm: ones(10) }], chunkEveryMs: 300_000 });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        b.setRtf(10);
        const run = b.generate(text, 0.5).then(() => 'ended', (e: Error) => e.message);
        await vi.advanceTimersByTimeAsync(300_000);
        outcomes[family] = await run;
        vi.useRealTimers();
      }
      expect(outcomes.supertonic).toBe('ended');
      expect(outcomes.qwen3_tts).toMatch(/^tts_synth did not finish within/);
    });
  });
});

