/**
 * The TTS backend (port of tts_backend.NativeTtsBackend) over the addon's Tts: one class for every audio.cpp family.
 * What differs between families — streaming or offline, cloning or not, the sample rate — is read off the loaded
 * model's capabilities at load and kept per instance, so one `native_tts` name serves them all.
 *
 * - Load stages the GGUF (and a card's preset assets), from the plan's revision, for audio.cpp's loader (see
 *   staging.ts), gives pocket_tts its first preset as the default voice, and on a GPU runs one discarded warm-up synth
 *   so the first utterance does not pay the one-time pipeline compile, nor the reading of the weights, which some
 *   families leave to their first synth. A model that cannot speak before a voice is set warms up when it gets its first.
 * - qwen3_tts, omnivoice and index_tts2 have no usable default voice: synthesizing before a voice is set is refused
 *   here with a clear, family-named error rather than a native one.
 * - Every voice clip reaches the library at -20 dBFS RMS, its peak at most -1 dBFS (levelVoiceClip, dsp.ts).
 * - Every synth — one-shot or streaming, warm-up included — has its own AbortController joined to the caller's signal.
 *   cancel() aborts the newest; unload() aborts them all and waits for them (the library checks between chunks) before
 *   freeing the model, within one shared deadline.
 */
import fs from 'node:fs';
import { seams } from '../accel/seams';
import { BackendLoadError, registerBackend } from '../backends';
import { NEEDS_A_VOICE_FAMILIES, VOICE_REQUIRED_FAMILIES, splitArtifact } from '../catalog';
import { LOAD_MS, guarded, guardedProgress, ttsMs } from '../deadline';
import { cachedFilePath } from '../models/hfCache';
import { extraRepoPath } from '../models/specs';
import * as native from '../native';
import type { PlanConfig } from '../planner';
import { appliedSpeed, estimateSpeechSeconds } from '../../../src/lib/local-inference/native/speechTiming';
import { levelVoiceClip } from './dsp';
import { stageForNative } from './staging';

type Tts = Awaited<ReturnType<native.NativeModule['ttsLoad']>>;
export type TtsConfig = Partial<Pick<PlanConfig, 'ttsFamily' | 'ttsLanguage' | 'ttsExtraFiles' | 'ttsMode' | 'ttsRevision'>> & {
  /** The session's target language, known before the load: the GPU warm-up speaks it (m5 and zonos3 refuse none). */
  sessionLanguage?: string;
};
export type OnChunk = (pcm: Float32Array, sampleRate: number, channels: number) => void;

/** How long unload() waits, in total, for the synths it aborted (tests shrink it). */
export const ttsTimings = { unloadDeadlineMs: 10_000 };
const WARM_UP_TEXT = 'Warm-up.';
/** Families with no working bare synth whose first preset becomes the default voice at load. */
const DEFAULT_PRESET_FAMILIES = NEEDS_A_VOICE_FAMILIES;   // cannot speak bare: their first preset, when the card has one

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The most audio a streamed sentence may deliver: 4x its text's spoken length (the app's per-script estimate), or that
 * plus 30 s when that is more. A last-resort net for every family: a model that runs away never ends its audio
 * (Qwen3-TTS: 106-313 s for 17 characters), and while it delivers it is not stuck. Qwen3 is bounded below this by the
 * native max_tokens (about 2x its text; sk_tts_request.cpp), so its runaway ends as a normal short sentence.
 */
export function streamedAudioCapSeconds(text: string, speed = 1): number {
  const estimate = estimateSpeechSeconds(text, speed);
  return Math.max(4 * estimate, estimate + 30);
}

/**
 * A one-shot synth's deadline: the old total budget (ttsMs: 30 s + 0.5 s per character), widened for a card measured
 * slow at load so it can finish — 30 s plus three times its text's spoken length at the measured rtf — and never past
 * the load cap. Without this a card that loads offline on a CPU (task #213; dots.tts SOAR there took 69.9 s for a
 * 76-character sentence that the old budget gave 68 s) is reported stuck and the engine process killed. An unmeasured
 * card keeps the old budget.
 */
export function oneShotMs(text: string, rtf: number | null, speed = 1): number {
  const old = ttsMs(text.length);
  if (rtf === null || !(rtf > 0)) return old;
  return Math.min(LOAD_MS, Math.max(old, 30_000 + 3 * estimateSpeechSeconds(text, speed) * rtf * 1000));
}

async function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([p.then(() => {}, () => {}), new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
  clearTimeout(timer);
}

interface Call {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

export class NativeTtsBackend {
  static readonly NAME = 'native_tts';
  STREAMING = false;
  CLONES = false;
  sampleRate = 24000;
  private model: Tts | null = null;
  private language: string | null = null;
  private family: string | null = null;
  voiceSet = false;
  private readonly calls: Call[] = [];
  /** Bumped by unload(): a load still awaiting the library sees it was unloaded meanwhile. */
  private epoch = 0;

  /** Whether the loaded model cannot speak yet, for want of a voice. */
  private needsAVoice(): boolean {
    return this.family !== null && (VOICE_REQUIRED_FAMILIES.has(this.family) || NEEDS_A_VOICE_FAMILIES.has(this.family)) && !this.voiceSet;
  }

  private ensureVoiceReady(): void {
    // A family that needs a voice (pocket_tts) and got no preset at load (its de/es/it/pt cards ship none) is refused
    // here too, with the same message, rather than by the library.
    if (this.needsAVoice()) throw new BackendLoadError(`${this.family} requires a voice clip before synthesis`);
  }

  async load(modelRef: string, device: string, _computeType: string, config?: TtsConfig): Promise<void> {
    await this.unload();
    const epoch = this.epoch;
    try {
      const family = config?.ttsFamily || null;
      if (!family) throw new BackendLoadError(`native_tts needs config.ttsFamily, got ${JSON.stringify(config ?? null)}`);
      const [repo, fname] = splitArtifact(modelRef);
      if (!fname) throw new BackendLoadError(`native_tts needs an 'org/repo/dir/file.gguf' artifact, got '${modelRef}'`);
      // The rung's files come from its plan's revision, as its status reads them: a pinned card's own commit, never the
      // one `main` names now (another card of a shared repo moves it); an unpinned card's `main`, else the newest
      // snapshot holding it. A companion comes from the GGUF's snapshot where that has it, and is staged under the
      // GGUF's commit, so it stays beside it.
      const revision = config?.ttsRevision || 'main';
      const gguf = cachedFilePath(repo, fname, revision);
      if (gguf === null) throw new BackendLoadError(`${modelRef} is not in the model cache`);
      const snap = gguf.slice(0, gguf.length - fname.length - 1);   // snapshots/<commit>, the GGUF's path cut off
      const rev = snap.split(/[\\/]/).pop()!;
      const path = await stageForNative(repo, rev, fname, gguf);
      for (const [extraName] of config?.ttsExtraFiles ?? []) {
        const rel = extraRepoPath(fname, extraName);    // beside the GGUF, or a repo-root path ('/…', miotts's MioCodec)
        const beside = `${snap}/${rel}`;
        const source = fs.existsSync(beside) ? beside : cachedFilePath(repo, rel, revision);
        if (source === null) throw new BackendLoadError(`${repo}/${rel} is not in the model cache`);
        await stageForNative(repo, rev, rel, source);
      }
      const dev = native.deviceFor(device);
      const model = await guarded(native.module().ttsLoad(path, dev.index, { family, language: config?.ttsLanguage || null, mode: config?.ttsMode ?? 0 }), LOAD_MS, 'tts_load');
      if (epoch !== this.epoch) {                         // unloaded while the library was loading it
        await model.unload().catch(() => {});
        return;
      }
      this.model = model;
      const caps = model.capabilities;
      this.STREAMING = Boolean(caps.streaming);
      this.CLONES = Boolean(caps.clones);
      this.sampleRate = Math.trunc(caps.sampleRate);
      this.family = family;
      this.voiceSet = false;
      this.warmUpDue = false;
      if (config?.sessionLanguage) this.language = config.sessionLanguage;
      if (DEFAULT_PRESET_FAMILIES.has(family)) {
        const presets = await model.presets();
        if (presets.length > 0) await this.setBuiltinVoice(presets[0]);
        else seams.log('warn', `native_tts: family='${family}' has no preset to use as its default voice; a bare synth will fail until a voice is set`);
      }
      if (device !== 'cpu') {
        if (this.needsAVoice()) this.warmUpDue = true;     // when it gets one (voiceIsSet)
        else await this.warmUp();
      }
    } catch (e) {
      await this.unload();
      throw e instanceof BackendLoadError ? e : new BackendLoadError(message(e));
    }
  }

  /** A GPU load that could not warm up, for want of a voice. */
  private warmUpDue = false;
  /** True during the warm-up synth, which absorbs the first GPU pipeline compile and gets the load deadline. */
  private warming = false;
  /** The rtf measured at load (TtsEngine), for the one-shot deadline; null until then. */
  private rtf: number | null = null;

  setRtf(rtf: number | null): void {
    this.rtf = rtf;
  }

  private async warmUp(signal?: AbortSignal): Promise<void> {
    const t0 = performance.now();
    try {
      this.warming = true;
      await this.generate(WARM_UP_TEXT, 1.0, signal);
    } catch (e) {
      if (signal?.aborted) return;                                     // stopped, not failed
      seams.log('warn', `native_tts: warm-up synth failed for family='${this.family}', continuing without it: ${message(e)}`);
      return;
    } finally {
      this.warming = false;
    }
    seams.log('info', `native_tts: warm-up synth for family='${this.family}' took ${((performance.now() - t0) / 1000).toFixed(2)}s (hides the first-synth GPU pipeline compile)`);
  }

  /** Registers a synth: its controller follows `signal`; `finish` removes it. */
  private begin(signal?: AbortSignal): { controller: AbortController; finish: () => void } {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    let settle!: () => void;
    const call: Call = { controller, done: new Promise<void>((r) => { settle = r; }) };
    this.calls.push(call);
    return {
      controller,
      finish: () => {
        signal?.removeEventListener('abort', onAbort);
        const i = this.calls.indexOf(call);
        if (i !== -1) this.calls.splice(i, 1);
        settle();
      },
    };
  }

  /** One-shot synthesis: [samples (interleaved), the rate the synth actually returned, milliseconds, channels]. */
  async generate(text: string, speed = 1.0, signal?: AbortSignal): Promise<[Float32Array, number, number, number]> {
    const model = this.model;
    if (model === null) throw new BackendLoadError('native_tts not loaded');
    this.ensureVoiceReady();
    const { controller, finish } = this.begin(signal);
    const parts: Float32Array[] = [];
    let rate = this.sampleRate;
    let channels = 1;
    try {
      const t0 = performance.now();
      await guarded(model.synth(text, this.language, speed, {
        signal: controller.signal,
        onAudio: (pcm, sr, ch) => { parts.push(pcm); rate = sr; channels = ch; },
      }), this.warming ? LOAD_MS : oneShotMs(text, this.rtf, appliedSpeed(this.family ?? undefined, speed)), 'tts_synth');
      const samples = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        samples.set(p, at);
        at += p.length;
      }
      return [samples, Math.trunc(rate), Math.trunc(performance.now() - t0), channels];
    } finally {
      finish();
    }
  }

  /**
   * Streaming synthesis: `onChunk` gets each chunk with its own rate. An abort (the signal, cancel(), unload()) ends
   * it quietly before the next chunk; a real synthesis failure is thrown. The synth budget runs between chunks, not
   * over the whole synth: a slow card that keeps delivering audio is not stuck; one whose chunks stop is. The load
   * budget caps it overall. A synth whose audio would pass streamedAudioCapSeconds(text) has run away: it is cancelled
   * before that chunk and fails as one failed sentence, which the session survives (no host kill).
   */
  async generateStream(text: string, speed: number, signal: AbortSignal | undefined, onChunk: OnChunk): Promise<void> {
    const model = this.model;
    if (model === null) throw new BackendLoadError('native_tts not loaded');
    this.ensureVoiceReady();
    const { controller, finish } = this.begin(signal);
    let progress = () => {};      // the watchdog's touch once it exists; it starts its own idle clock, so earlier is moot
    const spoken = appliedSpeed(this.family ?? undefined, speed);
    const capS = streamedAudioCapSeconds(text, spoken);
    let deliveredS = 0;
    let ranAway = false;
    try {
      const watched = guardedProgress(model.synth(text, this.language, speed, {
        signal: controller.signal,
        onAudio: (pcm, sr, ch) => {
          progress();
          if (controller.signal.aborted) return;
          const seconds = sr > 0 ? pcm.length / Math.max(1, ch) / sr : 0;
          if (deliveredS + seconds > capS) {
            ranAway = true;
            controller.abort();
            return;
          }
          deliveredS += seconds;
          onChunk(pcm, Math.trunc(sr), ch);
        },
      }), ttsMs(text.length), LOAD_MS, 'tts_synth');
      progress = watched.touch;
      await watched.promise;
    } catch (e) {
      const cancelled = controller.signal.aborted;
      // A synth that failed (its deadline passed, say, while it still runs) is stopped, so no later chunk reaches
      // onChunk after the caller has its error.
      controller.abort();
      if (!cancelled) throw e;
    } finally {
      finish();
    }
    if (ranAway) {
      throw new Error(`tts_synth ran far past its text: cut at ${deliveredS.toFixed(1)} s of audio (its text reads in about `
        + `${estimateSpeechSeconds(text, spoken).toFixed(1)} s; cap ${capS.toFixed(1)} s)`);
    }
  }

  /** Aborts the newest synth, if any. */
  cancel(): void {
    this.calls.at(-1)?.controller.abort();
  }

  /**
   * The one door every voice clip takes to the library: leveled first (levelVoiceClip), its transcript as it is.
   * `signal` cancels the warm-up a first voice starts (voiceIsSet), as it does any synth: an offline one runs to its end.
   */
  async setVoice(audio: Float32Array, sampleRate: number, refText = '', signal?: AbortSignal): Promise<void> {
    if (this.model === null) throw new BackendLoadError('native_tts not loaded');
    await this.model.setVoice(levelVoiceClip(audio), Math.trunc(sampleRate), refText || null);
    await this.voiceIsSet(signal);
  }

  async setBuiltinVoice(name: string, signal?: AbortSignal): Promise<void> {
    if (this.model === null) throw new BackendLoadError('native_tts not loaded');
    await this.model.setPreset(name);
    await this.voiceIsSet(signal);
  }

  /** The model has a voice: the warm-up its load could not run runs now, once, before the first sentence. */
  private async voiceIsSet(signal?: AbortSignal): Promise<void> {
    this.voiceSet = true;
    if (!this.warmUpDue || signal?.aborted) return;
    this.warmUpDue = false;
    await this.warmUp(signal);
  }

  setLanguage(lang: string): void {
    this.language = lang || null;
  }

  async listBuiltinVoices(): Promise<string[]> {
    if (this.model === null) throw new BackendLoadError('native_tts not loaded');
    return [...(await this.model.presets())];
  }

  /** Aborts every synth, waits for them (one shared deadline), then frees the model. */
  async unload(): Promise<void> {
    this.epoch += 1;
    const model = this.model;
    this.model = null;
    const calls = this.calls.splice(0);
    for (const c of calls) c.controller.abort();
    const deadline = Date.now() + ttsTimings.unloadDeadlineMs;
    await within(Promise.all(calls.map((c) => c.done)), ttsTimings.unloadDeadlineMs);
    if (model !== null) await within(model.unload(), Math.max(0, deadline - Date.now()));
  }

  get isLoaded(): boolean {
    return this.model !== null;
  }

  /** The synths in flight (tests). */
  get inFlight(): number {
    return this.calls.length;
  }
}

registerBackend(NativeTtsBackend);
