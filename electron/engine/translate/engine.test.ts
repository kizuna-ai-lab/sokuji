// @vitest-environment node
/** The translation engine (ported from sidecar/tests/test_translate_engine.py): init through the resolver and the pool, delegation, the lane. */
import '../test/env';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelPool } from '../pool';
import type { Plan } from '../planner';
import { TranslateEngine, engineSeams, restoreEngineSeams, type TranslateBackendLike } from './engine';
import { TRANSLATE_MODELS } from '../catalog';
import { cachedFilePath } from '../models/hfCache';
import { supportsLanguage } from '../../../src/lib/local-inference/native/nativeCatalog';
import { buildDefaultLocalPrompt } from '../../../src/lib/local-inference/prompts';

const plan = (backend: string, device: string, computeType: string, artifact = 'x') => ({ backend, tier: device, device, computeType, artifact, rank: 1 } as unknown as Plan);

class RecordingBackend implements TranslateBackendLike {
  calls: unknown[][] = [];
  unloads = 0;
  cancels = 0;
  answer: [string, number] = ['hola->hi', 5];
  async translate(...args: unknown[]) {
    this.calls.push(args);
    const opts = args[4] as { onPartial?: (t: string) => void } | undefined;
    opts?.onPartial?.('Bon');
    opts?.onPartial?.('Bonjour.');
    return this.answer;
  }
  cancel() { this.cancels++; }
  async unload() { this.unloads++; }
}

const stub = (backends: RecordingBackend[], p = plan('native_translate', 'vulkan', 'q8_0'), notice: string | null = null, mem: number | null = null) => {
  engineSeams.resolveTranslate = async () => [p];
  engineSeams.loadMeasured = async () => [backends.shift()!, p, notice, mem];
  engineSeams.measureTps = async () => null;
};

afterEach(() => restoreEngineSeams());

describe('init', () => {
  it('loads through the resolver, records the plan, and translates with the languages', async () => {
    const b = new RecordingBackend();
    stub([b]);
    const eng = new TranslateEngine();
    await eng.init('qwen2.5-0.5b', 'ja', 'en', 'vulkan');
    expect(eng.resolved).toEqual({ backend: 'native_translate', device: 'vulkan', computeType: 'q8_0' });
    expect(eng.backend).toBe(b);
    const [out, ms] = await eng.translate('hola', '', true);
    expect(b.calls[0].slice(0, 4)).toEqual(['hola', '', 'ja', 'en']);
    expect((b.calls[0][4] as { wrap: boolean }).wrap).toBe(true);
    expect([out, ms >= 0]).toEqual(['hola->hi', true]);
  });

  it('frees the prior backend when it moves to another model', async () => {
    const [first, second] = [new RecordingBackend(), new RecordingBackend()];
    const backends = [first, second];
    engineSeams.resolveTranslate = async (id) => [plan('native_translate', 'cpu', 'float32', id)];
    engineSeams.loadMeasured = async (plans) => [backends.shift()!, plans[0], null, null];
    engineSeams.measureTps = async () => null;
    const eng = new TranslateEngine();
    await eng.init('qwen2.5-0.5b', 'ja', 'en');
    await eng.init('qwen3-0.6b', 'ja', 'en');
    expect([first.unloads, eng.backend === second]).toEqual([1, true]);
  });

  it('two engines on one pool share one load and keep their own languages', async () => {
    const b = new RecordingBackend();
    let loads = 0;
    stub([b]);
    const load = engineSeams.loadMeasured;
    engineSeams.loadMeasured = async (...a) => { loads++; return load(...a); };
    const pool = new ModelPool<TranslateBackendLike>('translate');
    const [one, two] = [new TranslateEngine(pool), new TranslateEngine(pool)];
    await one.init('qwen2.5-0.5b', 'ja', 'en');
    await two.init('qwen2.5-0.5b', 'en', 'ja');
    await one.translate('a');
    await two.translate('b');
    expect([loads, b.calls.map((c) => c.slice(2, 4))]).toEqual([1, [['ja', 'en'], ['en', 'ja']]]);
    await one.close();
    expect(b.unloads).toBe(0);
    await two.close();
    expect(b.unloads).toBe(1);
  });

  it('a session that takes a model another one loaded says so in the log, once per taking', async () => {
    stub([new RecordingBackend()], plan('native_translate', 'vulkan', 'q8_0'));
    engineSeams.resolveTranslate = async () => [plan('native_translate', 'vulkan', 'q8_0')];
    const logs: string[] = [];
    engineSeams.log = (level, message) => { logs.push(`${level} ${message}`); };
    const pool = new ModelPool<TranslateBackendLike>('translate');
    const [one, two, three] = [new TranslateEngine(pool), new TranslateEngine(pool), new TranslateEngine(pool)];
    await one.init('qwen2.5-0.5b', 'ja', 'en');
    expect(logs.filter((l) => l.includes('reuses'))).toEqual([]);
    await two.init('qwen2.5-0.5b', 'en', 'ja');                    // the same request
    await three.init('qwen2.5-0.5b', 'en', 'ja', 'vulkan');        // another request, resolving to the same load
    expect(logs.filter((l) => l.includes('reuses'))).toEqual([
      'info [engine] translation reuses a loaded model: model=qwen2.5-0.5b device=vulkan [requested device=auto]',
      'info [engine] translation reuses a loaded model: model=qwen2.5-0.5b device=vulkan [requested device=vulkan]',
    ]);
  });

  it("a failed unload of the session's model is logged, not dropped", async () => {
    const b = new RecordingBackend();
    b.unload = async () => { throw new Error('device lost'); };
    stub([b]);
    const logs: string[] = [];
    engineSeams.log = (level, message) => { logs.push(`${level} ${message}`); };
    const eng = new TranslateEngine();
    await eng.init('qwen2.5-0.5b', 'ja', 'en');
    await eng.close();
    expect(logs).toContain('warn [engine] translation unload failed: device lost');
  });

  it('keeps the measured memory, the fallback reason and the tokens/s', async () => {
    stub([new RecordingBackend()], plan('native_translate', 'cpu', 'float32'), 'vulkan skipped (needs ~6.1 GiB, 2.1 GiB free); using CPU', 4_200_000_000);
    engineSeams.measureTps = async () => 41.27;
    const eng = new TranslateEngine();
    await eng.init('qwen3.5-2b', 'ja', 'en');
    expect(eng.resolved!.memoryBytes).toBe(4_200_000_000);
    expect(String(eng.resolved!.fallbackReason)).toContain('using CPU');
    expect(eng.resolved!.tokensPerSec).toBe(41.3);
  });
});

describe('translate', () => {
  const loaded = async (b: RecordingBackend, src = 'ja', tgt = 'en') => {
    stub([b]);
    const eng = new TranslateEngine();
    await eng.init('qwen2.5-0.5b', src, tgt);
    return eng;
  };

  it('delegates to the backend with the session languages', async () => {
    const b = new RecordingBackend();
    b.answer = ['translated', 5];
    const eng = await loaded(b, 'Japanese', 'English');
    const [out] = await eng.translate('hello', '', true);
    expect(b.calls[0].slice(0, 4)).toEqual(['hello', '', 'Japanese', 'English']);
    expect(out).toBe('translated');
  });

  it('passes onPartial through, every piece in order', async () => {
    const eng = await loaded(new RecordingBackend());
    const seen: string[] = [];
    await eng.translate('hello', '', false, { onPartial: (t) => seen.push(t) });
    expect(seen).toEqual(['Bon', 'Bonjour.']);
  });

  it('blank text is answered without the backend', async () => {
    const b = new RecordingBackend();
    const eng = await loaded(b);
    expect(await eng.translate('  \n')).toEqual(['', 0]);
    expect(b.calls).toEqual([]);
  });

  it('without init there is no model to translate with', async () => {
    await expect(new TranslateEngine().translate('hello')).rejects.toThrow('not loaded');
  });

  /** `b`'s first call holds the model until the returned function is called. */
  const holdFirst = (b: RecordingBackend) => {
    let finish!: () => void;
    const held = new Promise<void>((r) => { finish = r; });
    const real = b.translate.bind(b);
    let n = 0;
    b.translate = async (...args: Parameters<RecordingBackend['translate']>) => {
      if (n++ === 0) { await held; return ['first', 0] as [string, number]; }
      return real(...args);
    };
    return () => finish();
  };

  it('a call whose signal is aborted when its turn comes never reaches the backend', async () => {
    const b = new RecordingBackend();
    const eng = await loaded(b);
    const ac = new AbortController();
    ac.abort();
    expect(await eng.translate('hello', '', false, { signal: ac.signal })).toEqual(['', 0]);
    expect(b.calls).toEqual([]);
  });

  it('a call aborted while it waits in the lane never reaches the backend', async () => {
    const b = new RecordingBackend();
    const eng = await loaded(b);
    const release = holdFirst(b);
    const first = eng.translate('one');
    const ac = new AbortController();
    const second = eng.translate('two', '', false, { signal: ac.signal });   // live when it joins the lane
    await Promise.resolve();
    ac.abort();
    release();
    expect(await first).toEqual(['first', expect.any(Number)]);
    expect(await second).toEqual(['', 0]);
    expect(b.calls).toEqual([]);                                      // the held first call is not recorded
  });

  it("a call still waiting in the lane when its session closes never reaches the backend", async () => {
    const b = new RecordingBackend();
    const eng = await loaded(b);
    const release = holdFirst(b);
    const first = eng.translate('one');
    await new Promise((r) => setTimeout(r, 0));                       // the first call is running on the model
    const second = eng.translate('two');                              // no signal
    const closed = eng.close();
    release();
    await closed;
    expect(await first).toEqual(['first', expect.any(Number)]);
    expect(await second).toEqual(['', 0]);
    expect(b.calls).toEqual([]);
  });

  it("a call's inferenceTimeMs excludes its wait on the lane", async () => {
    let clock = 0;
    const b = new RecordingBackend();
    let finishFirst!: () => void;
    const held = new Promise<void>((r) => { finishFirst = r; });
    let n = 0;
    b.translate = async () => {
      if (n++ === 0) { await held; return ['one', 0]; }
      clock += 7;                                          // the second call's own run
      return ['two', 0];
    };
    const eng = await loaded(b);
    engineSeams.now = () => clock;
    const a = eng.translate('a');
    const second = eng.translate('b');                     // queued behind a
    await new Promise((r) => setTimeout(r, 0));            // a has started
    clock += 300;                                          // a runs 300 ms while the second waits
    finishFirst();
    expect([(await a)[1], (await second)[1]]).toEqual([300, 7]);
  });
});

// Opt-in: every card whose default GGUF is in the HF cache, on the app's default path (the default prompt, the
// transcript wrapped). Run it after any llama.cpp bump: a chat-template change shows up here, not in the unit tests.
const SAMPLES: Record<'en' | 'ja', readonly string[]> = {
  en: ['Good morning, everyone.', 'The meeting starts at three o\'clock.', 'Could you send me the report by Friday?'],
  ja: ['おはようございます。', '会議は三時に始まります。', '金曜日までに報告書を送ってもらえますか？'],
};
const inTargetScript = (out: string, tgt: 'en' | 'ja'): boolean => {
  if (tgt === 'ja') return /[\u3040-\u30ff\u4e00-\u9fff]/u.test(out);
  const letters = out.match(/\p{L}/gu) ?? [];
  return letters.length > 0 && (out.match(/[A-Za-z]/g) ?? []).length / letters.length >= 0.8;
};

describe.skipIf(!process.env.SOKUJI_RUN_TRANSLATE_MODEL || !process.env.SOKUJI_NATIVE_DIR)('a real model', () => {
  it.for(TRANSLATE_MODELS.map((m) => m.id))('%s translates en↔ja on the default path', { timeout: 600_000 }, async (modelId, ctx) => {
    process.env.HF_HOME = process.env.SOKUJI_REAL_HF_HOME ?? `${process.env.HOME}/.cache/huggingface`;
    const card = TRANSLATE_MODELS.find((m) => m.id === modelId)!;
    const best = card.deployments.reduce((a, d) => (d.rank > a.rank ? d : a));
    const [owner, name, ...file] = best.artifact.split('/');
    if (!cachedFilePath(`${owner}/${name}`, file.join('/'))) ctx.skip();
    const { loadNative, useNative } = await import('../native');
    useNative(loadNative(process.env.SOKUJI_NATIVE_DIR!), process.env.SOKUJI_NATIVE_DIR!);
    for (const [src, tgt] of [['en', 'ja'], ['ja', 'en']] as const) {
      if (!supportsLanguage(card, src) || !supportsLanguage(card, tgt)) continue;
      const eng = new TranslateEngine();
      await eng.init(modelId, src, tgt);
      for (const text of SAMPLES[src]) {
        const [out] = await eng.translate(text, buildDefaultLocalPrompt(src, tgt), true);
        const where = `${modelId} ${src}→${tgt} ${JSON.stringify(text)} → ${JSON.stringify(out)}`;
        expect(out.trim().length, where).toBeGreaterThan(0);
        expect(out.trim(), where).not.toContain('\n');
        expect(out, where).not.toMatch(/<\/?transcript>|<think>/);
        expect(inTargetScript(out, tgt), where).toBe(true);
      }
      await eng.close();
    }
  });
});
