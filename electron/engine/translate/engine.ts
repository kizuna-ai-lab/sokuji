/**
 * One connection's translation session (port of translate_engine.TranslateEngine): it holds its own languages and a
 * reference on a model in the stage's pool, so connections that resolve to the same model share one load. Calls on a
 * shared model run one at a time in the entry's lane.
 */
import { measureTps } from '../accel/bench';
import { loadMeasured } from '../accel/loader';
import { probe } from '../accel/probe';
import { resolveTranslate } from '../accel/resolve';
import { seams } from '../accel/seams';
import { ModelPool, requestKey, type PoolEntry } from '../pool';
import type { Plan } from '../planner';
import './backend';
import type { TranslateOptions } from './backend';
import { pyStrip } from './strategies';

export interface TranslateBackendLike {
  translate(text: string, systemPrompt: string, src: string, tgt: string, opts?: TranslateOptions): Promise<[string, number]>;
  cancel?(): void;
  unload?(): Promise<void> | void;
}

/** What init reads, patched by tests (Python's monkeypatching of accel). */
const DEFAULTS = {
  resolveTranslate: (modelId: string, override: string, reservedBytes: number, pin: string | null): Promise<Plan[]> => resolveTranslate(modelId, override, null, reservedBytes, pin),
  loadMeasured: (plans: readonly Plan[], ledgerKey: string) => loadMeasured(plans, ledgerKey) as Promise<[unknown, Plan, string | null, number | null]>,
  measureTps: (backend: unknown, plan: Plan, modelId: string) => measureTps(backend, plan, modelId, probe()),
  now: (): number => performance.now(),
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string): void => seams.log(level, message),
};
export const engineSeams = { ...DEFAULTS };
export function restoreEngineSeams(): void {
  Object.assign(engineSeams, DEFAULTS);
}

export class TranslateEngine {
  src = '';
  tgt = '';
  resolved: Record<string, unknown> | null = null;
  private entry: PoolEntry<TranslateBackendLike> | null = null;

  constructor(private readonly pool: ModelPool<TranslateBackendLike> = new ModelPool<TranslateBackendLike>('translate')) {}

  get backend(): TranslateBackendLike | null {
    return this.entry?.backend ?? null;
  }

  /** Milliseconds this init spent: near 0 when it took a model another connection (or an earlier init) already loaded. */
  async init(modelId: string | null = null, sourceLang = '', targetLang = '', device = 'auto', reservedBytes = 0, pin: string | null = null): Promise<number> {
    const t0 = engineSeams.now();
    // Let go of the prior model without waiting for its unload: on a pool whose unloads queue behind the caller's
    // own chain, waiting here would never finish. Taking the same model again below revives it instead; a different one
    // unloads it first.
    await this.close({ waitUnload: false });
    this.src = sourceLang;
    this.tgt = targetLang;
    const id = modelId || 'qwen2.5-0.5b';
    const dev = device || 'auto';
    const rk = requestKey(id, dev, pin);
    let entry = this.pool.reuse(rk);
    let loaded = false;
    if (!entry) {
      let plans = await engineSeams.resolveTranslate(id, dev, reservedBytes, pin);
      // A model no session holds any more (this connection's previous one, its unload queued behind this init) goes
      // before a different one loads, and the plan is made again: it read free memory with that model still in it.
      const unloadFailed = (e: unknown) => engineSeams.log('warn', `[engine] translation unload failed: ${e instanceof Error ? e.message : String(e)}`);
      while (await this.pool.dropIdle(plans[0], unloadFailed)) plans = await engineSeams.resolveTranslate(id, dev, reservedBytes, pin);
      entry = await this.pool.acquire(rk, plans, async (key) => {
        loaded = true;
        const [backend, plan, notice, mem] = await engineSeams.loadMeasured(plans, key);
        const b = backend as TranslateBackendLike;
        const tps = await engineSeams.measureTps(b, plan, id);
        const resolved: Record<string, unknown> = { backend: plan.backend, device: plan.device, computeType: plan.computeType };
        if (tps !== null) resolved.tokensPerSec = Math.round(tps * 10) / 10;
        if (mem !== null) resolved.memoryBytes = mem;
        if (notice) resolved.fallbackReason = notice;
        return { backend: b, resolved };
      });
    }
    // The model another session (or an earlier init) loaded, taken again: one line for support.
    if (!loaded) engineSeams.log('info', `[engine] translation reuses a loaded model: model=${id} device=${String(entry.resolved.device)} [requested device=${dev}]`);
    this.entry = entry;
    this.resolved = entry.resolved;
    return Math.trunc(engineSeams.now() - t0);
  }

  /**
   * [translation, milliseconds]; blank text is answered at once. The call waits its turn in the model's lane, and the
   * time reported starts when its turn does, so it is the call's own run time, not its wait behind another leg's.
   */
  async translate(text: string, systemPrompt = '', wrapTranscript = false, opts: Omit<TranslateOptions, 'wrap'> = {}): Promise<[string, number]> {
    if (!pyStrip(text)) return ['', 0];
    const entry = this.entry;
    if (entry === null) throw new Error('the translation model is not loaded (translate_init first)');
    const { src, tgt } = this;
    return entry.lane(async () => {
      // Cancelled, or its session closed or re-inited, while queued: never reaches the backend (which may be unloaded).
      if (opts.signal?.aborted || this.entry !== entry) return ['', 0];
      const t0 = engineSeams.now();
      const [out] = await entry.backend.translate(text, systemPrompt, src, tgt, { wrap: wrapTranscript, ...opts });
      return [out, Math.trunc(engineSeams.now() - t0)] as [string, number];
    });
  }

  /** Drops this session's reference; the pool unloads the model when it was the last one. */
  async close(opts: { waitUnload?: boolean } = {}): Promise<void> {
    const entry = this.entry;
    this.entry = null;
    if (entry === null) return;
    const unloaded = this.pool.release(entry).catch((e: unknown) => {
      engineSeams.log('warn', `[engine] translation unload failed: ${e instanceof Error ? e.message : String(e)}`);
    });
    if (opts.waitUnload !== false) await unloaded;
  }
}
