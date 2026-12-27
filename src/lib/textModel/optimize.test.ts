// src/lib/textModel/optimize.test.ts
import { describe, expect, it, vi } from 'vitest';
import { createVirtualClock } from '../contract/clock';
import type { SessionWords } from '../run/types';
import { type TextModelAnswer, type TextModelTransport } from './client';
import {
  DEFAULT_OPTIMIZE_INSTRUCTION, OPTIMIZE_TIMEOUT_MS, SpeechOptimizer,
  optimizeMessages, optimizeSystemPrompt, polishedOf, type TextModelOptimizeTarget,
} from './optimize';
import { resolveOptimizeTarget } from './optimizeTarget';
import { TEXT_MODEL_DEFAULTS } from './unit';

const chatBody = (content: string) => JSON.stringify({ choices: [{ message: { content } }] });
const okAnswer = (text: string) => ({ status: 200, text: async () => chatBody(text) });

const targetOf = (transport: TextModelTransport): TextModelOptimizeTarget => ({
  service: 'openai',
  model: 'gpt-test',
  apiKey: 'sk-test',
  reasoning: 'lowest',
  maxTokens: 2048,
  transport,
});

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('optimizeSystemPrompt', () => {
  it('states direction, naturalness and obvious-error fixes, meaning preservation and text-only output', () => {
    const system = optimizeSystemPrompt({ source: 'ja', target: 'en' });
    expect(system).toContain('from Japanese into English');
    expect(system).toContain(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(DEFAULT_OPTIMIZE_INSTRUCTION).toMatch(/natural, fluent and idiomatic/);
    expect(DEFAULT_OPTIMIZE_INSTRUCTION).toMatch(/obvious misheard or mistranslated words and proper names/);
    expect(DEFAULT_OPTIMIZE_INSTRUCTION).toMatch(/Never change the speaker's meaning or stance, and never add or remove facts/);
    expect(DEFAULT_OPTIMIZE_INSTRUCTION).toMatch(/optimized target-language text only: no quotes, no notes, no explanations/);
    expect(system).toContain('Answer with its optimized form in English and nothing else');
  });

  it('uses a custom instruction instead of the default, and still adds background and fixed terms', () => {
    const words: SessionWords = {
      entries: [{ written: 'Sokuji' }, { written: 'Kizuna', translation: 'Kizuna AI' }],
      background: 'A technical product review',
    };
    const custom = 'Keep sentences short and conversational.';
    const system = optimizeSystemPrompt({ source: 'zh_CN', target: 'ja' }, words, custom);
    expect(system).toContain(custom);
    expect(system).not.toContain(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(system).toContain('About this conversation: A technical product review');
    expect(system).toContain('Keep these names and terms as written: Sokuji.');
    expect(system).toContain('Translate these as given: Kizuna → Kizuna AI.');
  });

  it('includes the session words with the default instruction too, and blank custom falls back to default', () => {
    const words: SessionWords = { entries: [{ written: 'Sokuji' }], background: '' };
    expect(optimizeSystemPrompt({ source: 'en', target: 'ja' }, words, '   ')).toContain('Keep these names and terms as written: Sokuji.');
    expect(optimizeSystemPrompt({ source: 'en', target: 'ja' }, words, '   ')).toContain(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('puts what was heard before the translation, as reference only, and leaves it out when unknown', () => {
    expect(optimizeMessages('sys', 'body', ' heard ')).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: '<heard>heard</heard>\n<translation>body</translation>' },
    ]);
    expect(optimizeMessages('sys', 'body', '  ')).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: '<translation>body</translation>' }]);
    const system = optimizeSystemPrompt({ source: 'ja', target: 'en' }, undefined, 'My own words.');
    expect(system).toContain('what was heard in Japanese');
    expect(system).toContain('reference only');
  });

  it('drops tags a model repeats around its answer', () => {
    expect(polishedOf('<think>x</think>\n<translation>Hello.</translation>')).toBe('Hello.');
    expect(polishedOf('Hello <b>there</b>.')).toBe('Hello <b>there</b>.');
    expect(polishedOf('<translation></translation>')).toBe('');
  });
});

describe('resolveOptimizeTarget', () => {
  const settings = (over = {}) => ({ ...TEXT_MODEL_DEFAULTS, ...over });

  it('resolves a chosen model, key and reasoning, and returns null when key or model is missing', () => {
    const openai = resolveOptimizeTarget([{
      service: 'openai',
      settings: settings({ translationModel: { listed: 'gpt-4.1-mini', typed: '' } }),
      credentials: { apiKey: 'sk-live' },
      modelIds: [],
    }]);
    expect(openai).toMatchObject({ service: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-live' });

    expect(resolveOptimizeTarget([{
      service: 'openai', settings: settings({ translationModel: { listed: 'gpt-4.1-mini', typed: '' } }),
      credentials: {}, modelIds: [],
    }])).toBeNull();
    expect(resolveOptimizeTarget([{
      service: 'compatible', settings: settings(), credentials: { baseUrl: 'http://127.0.0.1:11434/v1' }, modelIds: [],
    }])).toBeNull();
    expect(resolveOptimizeTarget([{
      service: 'compatible', settings: settings({ translationModel: { listed: '', typed: 'local-qwen' } }),
      credentials: { baseUrl: 'http://127.0.0.1:11434/v1' }, modelIds: [],
    }])).toMatchObject({ service: 'compatible', model: 'local-qwen', baseUrl: 'http://127.0.0.1:11434/v1' });
  });
});

describe('SpeechOptimizer', () => {
  it('applies only to the speaker leg and resolves a polished, think-stripped answer once', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const transport: TextModelTransport = async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body!) as Record<string, unknown> });
      return okAnswer('<think>Let me think about this translation.</think>\n  自然な訳文です。  ');
    };
    const clock = createVirtualClock(0);
    const controller = new AbortController();
    const changes = vi.fn();
    const deliver = vi.fn();
    const optimizer = new SpeechOptimizer({
      clock, signal: controller.signal, direction: { source: 'ja', target: 'zh' },
      target: targetOf(transport), onChange: changes, heard: (leg, ref) => `${leg} ${ref} の原文`,
    });
    expect(optimizer.affects('speaker')).toBe(true);
    expect(optimizer.affects('participant')).toBe(false);

    optimizer.start('speaker', 2, 'もとの訳。', deliver);
    expect(optimizer.itemFor('speaker', 2)).toEqual({ text: 'もとの訳。', raw: 'もとの訳。', pending: true });
    expect(deliver).not.toHaveBeenCalled();

    await flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('自然な訳文です。');
    expect(optimizer.itemFor('speaker', 2)).toEqual({ text: '自然な訳文です。', raw: 'もとの訳。', pending: false });
    expect(requests).toHaveLength(1);
    expect(requests[0].body.model).toBe('gpt-test');
    const messages = requests[0].body.messages as Array<{ role: string; content: string }>;
    expect(messages[0].content).toContain('from Japanese into Chinese');
    expect(messages[1]).toEqual({ role: 'user', content: '<heard>speaker 2 の原文</heard>\n<translation>もとの訳。</translation>' });
    optimizer.close();
  });

  it('falls back to the original at the 5 s deadline even when a transport ignores its signal', async () => {
    let seenSignal: AbortSignal | undefined;
    const transport: TextModelTransport = (_url, init) => {
      seenSignal = init.signal;
      return new Promise(() => {}); // never answers, ignores abort
    };
    const clock = createVirtualClock(0);
    const deliver = vi.fn();
    const optimizer = new SpeechOptimizer({
      clock, signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(transport), onChange: () => {},
    });
    optimizer.start('speaker', 1, 'Original text.', deliver);
    clock.advance(OPTIMIZE_TIMEOUT_MS - 1);
    await flush();
    expect(deliver).not.toHaveBeenCalled();
    clock.advance(1);
    await flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('Original text.');
    expect(seenSignal?.aborted).toBe(true);
    expect(optimizer.itemFor('speaker', 1)).toEqual({ text: 'Original text.', raw: 'Original text.', pending: false });
  });

  it.each([
    ['an HTTP 500 error', async () => ({ status: 500, text: async () => JSON.stringify({ error: { message: 'server down' } }) })],
    ['an empty answer', async () => okAnswer('   \n  ')],
    ['an answer with only thinking', async () => okAnswer('<think>unfinished reasoning')],
    ['a refusal', async () => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { refusal: 'Cannot comply' } }] }) })],
    ['a network throw', async () => { throw new Error('offline'); }],
  ])('falls back to the original on %s and becomes not-pending', async (_label, handler) => {
    const transport: TextModelTransport = () => (handler as () => Promise<TextModelAnswer>)();
    const deliver = vi.fn();
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(transport), onChange: () => {},
    });
    optimizer.start('speaker', 3, 'Raw original.', deliver);
    await flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('Raw original.');
    expect(optimizer.itemFor('speaker', 3)?.pending).toBe(false);
  });

  it('cancel (Skip) aborts the request, drops the item and never delivers a late answer', async () => {
    let resolveLater: (() => void) | undefined;
    let seenSignal: AbortSignal | undefined;
    const transport: TextModelTransport = (_url, init) => new Promise((resolve) => {
      seenSignal = init.signal;
      resolveLater = () => resolve(okAnswer('Late polished'));
    });
    const deliver = vi.fn();
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(transport), onChange: () => {},
    });
    optimizer.start('speaker', 4, 'Raw 4', deliver);
    optimizer.cancel('speaker', 4);
    expect(seenSignal?.aborted).toBe(true);
    expect(optimizer.itemFor('speaker', 4)).toBeUndefined();
    expect(optimizer.reviewRefs()).toEqual([]);
    resolveLater!();
    await flush();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('a newer text on the same ref supersedes an in-flight request and discards the stale answer', async () => {
    const resolvers: Array<() => void> = [];
    const signals: AbortSignal[] = [];
    const transport: TextModelTransport = (_url, init) => new Promise((resolve) => {
      signals.push(init.signal);
      resolvers.push(() => resolve(okAnswer(`polished ${resolvers.length}`)));
    });
    const delivered: string[] = [];
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(transport), onChange: () => {},
    });
    optimizer.start('speaker', 5, 'First text', (s) => delivered.push(s));
    optimizer.start('speaker', 5, 'Second text', (s) => delivered.push(s));
    expect(signals[0].aborted).toBe(true);
    // Answer the stale first request late, then the current one.
    resolvers[0]();
    await flush();
    expect(delivered).toEqual([]);
    resolvers[1]();
    await flush();
    expect(delivered).toHaveLength(1);
    expect(optimizer.itemFor('speaker', 5)?.raw).toBe('Second text');
  });

  it('close() and run abort cancel in-flight jobs and block future starts; canSpeak=false drops without speaking', async () => {
    const seenSignals: AbortSignal[] = [];
    const transport: TextModelTransport = (_url, init) => new Promise((resolve) => {
      seenSignals.push(init.signal);
      init.signal.addEventListener('abort', () => resolve(okAnswer('too late')));
    });
    const deliver = vi.fn();
    const runAbort = new AbortController();
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: runAbort.signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(transport), onChange: () => {},
      canSpeak: () => false,
    });
    optimizer.start('speaker', 6, 'Text', deliver);
    runAbort.abort(new Error('stop'));
    await flush();
    expect(seenSignals[0].aborted).toBe(true);
    expect(deliver).not.toHaveBeenCalled();
    optimizer.start('speaker', 7, 'After close', deliver);
    expect(seenSignals).toHaveLength(1);

    // A job that finishes while canSpeak() says no (skipped meanwhile) is dropped, not spoken.
    const quick = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(async () => okAnswer('Should not speak')), onChange: () => {}, canSpeak: () => false,
    });
    const noSpeak = vi.fn();
    quick.start('speaker', 8, 'Original', noSpeak);
    await flush();
    expect(noSpeak).not.toHaveBeenCalled();
    expect(quick.reviewRefs()).toEqual([]);
    quick.close();
  });

  it('sends nothing to the model for a voice that is gone: dropped by its listener, or kept as translated', async () => {
    const transport = vi.fn(async () => okAnswer('Polished'));
    const make = (onChange: (o: SpeechOptimizer) => void) => {
      const optimizer: SpeechOptimizer = new SpeechOptimizer({
        clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
        target: targetOf(transport), voiceGone: (leg) => leg === 'speaker', onChange: () => onChange(optimizer),
      });
      return optimizer;
    };
    const dropped = vi.fn();
    const retiring = make((o) => { if (o.itemFor('speaker', 2)) o.cancel('speaker', 2); });
    retiring.start('speaker', 2, 'Original', dropped);
    const kept = vi.fn();
    const keeping = make(() => {});
    keeping.start('speaker', 3, 'Original', kept);
    await flush();

    expect(transport).not.toHaveBeenCalled();
    expect(dropped).not.toHaveBeenCalled();
    expect(retiring.reviewRefs()).toEqual([]);
    expect(kept).toHaveBeenCalledExactlyOnceWith('Original');
    expect(keeping.itemFor('speaker', 3)).toEqual({ text: 'Original', raw: 'Original', pending: false });
    retiring.close();
    keeping.close();
  });
});
