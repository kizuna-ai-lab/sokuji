/**
 * The speaker-label model as the engine holds it: where it runs, one load shared by every connection that labels its
 * speakers, and a stream of its own for each.
 */
import { BackendLoadError, registerBackend } from '../backends';
import { loadMeasured } from '../accel/loader';
import type { Machine } from '../accel/machine';
import { probe } from '../accel/probe';
import { seams } from '../accel/seams';
import { SPEAKER_MODEL_ID, speakerModel, splitArtifact } from '../catalog';
import { FEED_MS, LOAD_MS, guarded, withDeadline } from '../deadline';
import { cachedFilePath } from '../models/hfCache';
import * as native from '../native';
import { TIER_DEVICE, planConfig, tierAvailable, type Plan } from '../planner';
import { ModelPool, requestKey } from '../pool';
import { exclusive, type EngineState } from '../server';
import type { SpeakerStream } from './speakers';

type DiarModel = Awaited<ReturnType<native.NativeModule['diarLoad']>>;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A GPU compiles a pipeline the first time a step needs it, and a step's input grows with the audio until the model's
 * speaker cache is full, 21 s in: new sizes need new pipelines (NVIDIA's Vulkan driver takes 4-5 s on one, enough to
 * turn the labels off as too slow). This much quiet tone at load gets past all of them before any session.
 */
const WARM_UP_S = 30;
/** Fed in pieces this long, so a slow compile has a call's whole deadline. */
const WARM_UP_PIECE_S = 3;

/**
 * The model's calls once it is loaded have deadlines of their own: a missed one ends the labels, not the engine, which
 * goes on recognising and translating. (If the GPU itself hangs, the recognizer's next call says so.) Its load keeps the
 * engine's: a load that hangs holds the thread every other load waits for, and only a new process frees that.
 */
export class NativeDiarBackend {
  static readonly NAME = 'native_diar';
  private model: DiarModel | null = null;
  /** A call never came back: the model's worker is lost with it, and so is anything queued behind. */
  private hung = false;

  async load(modelRef: string, device: string, _computeType: string, config?: unknown): Promise<void> {
    await this.unload();
    this.hung = false;
    try {
      const [repo, fname] = splitArtifact(modelRef);
      const path = fname ? cachedFilePath(repo, fname, (config as { revision?: string } | undefined)?.revision || 'main') : null;
      if (path === null) throw new BackendLoadError(`${modelRef} is not in the model cache`);
      this.model = await guarded(native.module().diarLoad(path, native.deviceFor(device).index), LOAD_MS, 'diar_load');
      if (device !== 'cpu') await this.warmUp();
    } catch (e) {
      await this.unload();
      throw e instanceof BackendLoadError ? e : new BackendLoadError(message(e));
    }
  }

  private async warmUp(): Promise<void> {
    const tone = new Float32Array(WARM_UP_PIECE_S * 16000);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.05 * Math.sin((2 * Math.PI * 220 * i) / 16000);
    const stream = await this.openStream();
    try {
      for (let s = 0; s < WARM_UP_S; s += WARM_UP_PIECE_S) await stream.feed(tone);
    } finally {
      stream.close();
    }
  }

  private limited<T>(call: Promise<T>, job: string): Promise<T> {
    return withDeadline(call, FEED_MS, job, () => { this.hung = true; });
  }

  async openStream(): Promise<SpeakerStream> {
    if (this.model === null) throw new BackendLoadError('native_diar not loaded');
    const raw = await this.limited(this.model.openStream(), 'diar_open');
    return {
      feed: (pcm, sinceMs) => this.limited(raw.feed(pcm, sinceMs), 'diar_feed'),
      close: () => raw.close(),
    };
  }

  /** Waits for calls still running, but not for one that hangs: other models' loads queue behind this. */
  async unload(): Promise<void> {
    const model = this.model;
    this.model = null;
    if (model === null) return;
    const gone = model.unload();
    if (this.hung) void gone.catch(() => {});
    else await this.limited(gone, 'diar_unload').catch(() => {});
  }
}
registerBackend(NativeDiarBackend);

/**
 * Where the speaker model runs beside a recognizer on `asrDevice`: on the graphics card when it has memory of its own,
 * on Apple's GPU, and on the CPU when an integrated GPU has the recognizer (that GPU has no room for both). With the
 * recognizer on the CPU too there is nowhere left: null.
 */
export function placeSpeakers(m: Machine, asrDevice: string): 'metal' | 'vulkan' | 'cpu' | null {
  if (tierAvailable('gpu-metal', m)) return 'metal';
  if (tierAvailable('gpu-vulkan', m)) {
    const gpu = m.devices.find((d) => d.kind === 'vulkan');
    if (gpu?.known && !gpu.features.has('uma')) return 'vulkan';
  }
  return asrDevice === 'cpu' ? null : 'cpu';
}

/** The device it runs on beside a recognizer on this machine's best device; null when it cannot run here. */
export function speakerDevice(m: Machine): 'metal' | 'vulkan' | 'cpu' | null {
  return placeSpeakers(m, tierAvailable('gpu-vulkan', m) ? 'vulkan' : 'cpu');
}

/** Why a session has no labels: this machine cannot run them, the model is not downloaded, or it did not load. */
export type SpeakersOff = { reason: 'unavailable' | 'missing' | 'failed'; message: string };

export interface OpenedSpeakers { stream: SpeakerStream; device: string; release(): Promise<void> }

const poolOf = (state: EngineState): ModelPool<NativeDiarBackend> => {
  state.diar_pool ??= new ModelPool<NativeDiarBackend>('diar', (fn) => exclusive(state, 'load', fn));
  return state.diar_pool as ModelPool<NativeDiarBackend>;
};

/** What opening reads and loads with, patched by tests. */
const DEFAULTS = { probe, loadMeasured, cached: (repo: string, file: string, revision: string) => cachedFilePath(repo, file, revision) !== null };
export const speakerSeams = { ...DEFAULTS };
export function restoreSpeakerSeams(): void {
  Object.assign(speakerSeams, DEFAULTS);
}

/**
 * A speaker stream for one connection, loading the model when no other connection has it. Inside the caller's `load`
 * chain, after its recognizer loaded. Never throws: a session goes on without labels.
 */
export async function openSpeakers(state: EngineState, asrDevice: string): Promise<OpenedSpeakers | SpeakersOff> {
  const device = placeSpeakers(speakerSeams.probe(), asrDevice);
  if (device === null) return { reason: 'unavailable', message: 'speaker labels need a GPU' };
  const card = speakerModel()!;
  const rung = card.deployments.find((d) => TIER_DEVICE[d.tier] === device)!;
  const [repo, file] = splitArtifact(rung.artifact);
  if (!speakerSeams.cached(repo, file ?? '', rung.revision ?? 'main')) return { reason: 'missing', message: `${card.name} is not downloaded` };
  const plan: Plan = {
    backend: rung.backend, tier: rung.tier, device, computeType: rung.computeType, artifact: rung.artifact, rank: rung.rank,
    config: planConfig(card, rung),
  };
  const pool = poolOf(state);
  try {
    const rk = requestKey(SPEAKER_MODEL_ID, device, null);
    await pool.dropIdle(plan);
    const entry = pool.reuse(rk) ?? await pool.acquire(rk, [plan], async (key) => {
      const [backend, , , memory] = await speakerSeams.loadMeasured([plan], key);
      seams.log('info', `[engine] speaker labels ready: device=${device}`);
      return { backend: backend as NativeDiarBackend, resolved: { device, ...(memory !== null ? { memoryBytes: memory } : {}) } };
    });
    const release = () => pool.release(entry).catch((e: unknown) => seams.log('warn', `[engine] speaker model unload failed: ${message(e)}`));
    try {
      return { stream: await entry.backend.openStream(), device, release };
    } catch (e) {
      void release();
      throw e;
    }
  } catch (e) {
    return { reason: 'failed', message: message(e) };
  }
}
