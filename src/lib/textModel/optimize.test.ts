// src/lib/textModel/optimize.test.ts
import { describe, expect, it, vi } from 'vitest';

// The text models are offered on the desktop app.
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => 'electron' as const,
  isElectron: () => true,
}));

import { createVirtualClock } from '../contract/clock';
import type { SessionWords } from '../run/types';
import { type TextModelAnswer, type TextModelTransport } from './client';
import {
  DEFAULT_OPTIMIZE_INSTRUCTION, OPTIMIZE_TIMEOUT_MS, SpeechOptimizer,
  optimizeMessages, optimizeSystemPrompt, polishedOf, type TextModelOptimizeTarget,
} from './optimize';
import { optimizeBlockedBy, optimizesOn } from './optimizeScope';
import { optimizeTargetFromStore } from './optimizeTarget';
import { buildTextModelTranslation, TEXT_MODEL_DEFAULTS, type TextModelSettings } from './unit';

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

describe('optimizeTargetFromStore', () => {
  const auth = { signedIn: false, getToken: async () => null };
  const entry = (credentials: object, settings: object = {}) => ({ settings: { ...TEXT_MODEL_DEFAULTS, ...settings }, credentials, pair: { source: 'en', target: 'ja' } }) as never;
  const typed = (name: string) => ({ listed: '', typed: name });

  it("asks the chosen service with polishing's own model and reasoning, not the translation's", () => {
    const entries = {
      openai_text: entry({ apiKey: 'sk-live' }, { translationModel: typed('gpt-translate'), optimizeModel: typed('gpt-polish'), optimizeReasoning: { level: 'low', typed: '' } }),
      gemini_text: entry({ apiKey: 'gk' }, { optimizeModel: typed('gemini-polish') }),
    };
    expect(optimizeTargetFromStore(auth, entries, 'openai_text')).toMatchObject({ service: 'openai', providerId: 'openai_text', model: 'gpt-polish', apiKey: 'sk-live', reasoning: { exact: 'low' } });
    expect(optimizeTargetFromStore(auth, entries, 'gemini_text')).toMatchObject({ service: 'gemini', model: 'gemini-polish' });
  });

  it("with one service for both, changing the translation's model or reasoning leaves polishing's alone, and the other way round", () => {
    const level = (l: string) => ({ level: l, typed: '' });
    const before = { ...TEXT_MODEL_DEFAULTS, translationModel: typed('gpt-4.1'), translationReasoning: level('low'), optimizeModel: typed('gpt-4o'), optimizeReasoning: level('high') } as TextModelSettings;
    const context = { direction: { source: 'en', target: 'ja' } } as never;
    const translation = (s: TextModelSettings) => buildTextModelTranslation('openai', context, s, { models: [], words: { entries: [], background: '' } } as never);
    const polish = (s: TextModelSettings) => optimizeTargetFromStore(auth, { openai_text: entry({ apiKey: 'sk-live' }, s) }, 'openai_text');
    expect(translation(before)).toMatchObject({ model: 'gpt-4.1', reasoning: { exact: 'low' } });
    expect(polish(before)).toMatchObject({ model: 'gpt-4o', reasoning: { exact: 'high' } });

    const otherTranslation = { ...before, translationModel: typed('gpt-5'), translationReasoning: level('medium') } as TextModelSettings;
    expect(translation(otherTranslation)).toMatchObject({ model: 'gpt-5', reasoning: { exact: 'medium' } });
    expect(polish(otherTranslation)).toEqual(polish(before));

    const otherPolish = { ...before, optimizeModel: typed('gpt-5'), optimizeReasoning: level('medium') } as TextModelSettings;
    expect(polish(otherPolish)).toMatchObject({ model: 'gpt-5', reasoning: { exact: 'medium' } });
    expect(translation(otherPolish)).toEqual(translation(before));
  });

  it('is none, never another service, when the chosen one lacks a key, an address or a model', () => {
    const usable = { gemini_text: entry({ apiKey: 'gk' }, { optimizeModel: typed('gemini-polish') }) };
    const local = 'http://127.0.0.1:11434/v1';
    expect(optimizeTargetFromStore(auth, { ...usable, openai_text: entry({}, { optimizeModel: typed('gpt-polish') }) }, 'openai_text')).toBeNull();
    expect(optimizeTargetFromStore(auth, { ...usable, openai_compatible: entry({ baseUrl: '' }, { optimizeModel: typed('qwen') }) }, 'openai_compatible')).toBeNull();
    expect(optimizeTargetFromStore(auth, { ...usable, openai_compatible: entry({ baseUrl: local }, { translationModel: typed('qwen') }) }, 'openai_compatible')).toBeNull();
    expect(optimizeTargetFromStore(auth, usable, 'openai_text')).toBeNull();
    expect(optimizeTargetFromStore(auth, usable, '')).toBeNull();
    expect(optimizeTargetFromStore(auth, { openai_compatible: entry({ baseUrl: local }, { optimizeModel: typed('qwen') }) }, 'openai_compatible')).toMatchObject({ service: 'compatible', model: 'qwen', baseUrl: local });
  });
});

describe('optimizeBlockedBy', () => {
  const occupying = (...stages: string[]) => ({ occupies: (_s: unknown, want: ReadonlySet<string>) => (want.size === stages.length && stages.every((st) => want.has(st)) ? stages : null) });
  const unit = (id: string, units: object[] = []) => ({ provider: { id, units } });
  const plan = (translation: object | undefined, speech: object | undefined) => ({ byStage: { translation, speech } }) as never;
  it('blocks one unit for both and a text model that translates, and nothing else', () => {
    const one = unit('openai');
    expect(optimizeBlockedBy(plan(one, one))).toBe('one_service');
    for (const id of ['openai_text', 'gemini_text', 'openai_compatible']) expect(optimizeBlockedBy(plan(unit(id), unit('edge')))).toBe('text_model');
    for (const id of ['soniox', 'bing', 'local_native', 'local_inference']) expect(optimizeBlockedBy(plan(unit(id), unit('edge')))).toBeNull();
  });
  it('does not block one unit whose provider also has a text unit and a voice; such a run optimizes only once they are apart', () => {
    const local = unit('local_native', [occupying('transcription', 'translation'), occupying('speech')]);
    expect(optimizeBlockedBy(plan(local, local))).toBeNull();
    expect(optimizesOn(plan(local, local))).toBe(false);
    expect(optimizesOn(plan(local, unit('local_native')))).toBe(true);
    const noVoice = unit('openai', [occupying('transcription', 'translation')]);
    expect(optimizeBlockedBy(plan(noVoice, noVoice))).toBe('one_service');
  });
});

describe('SpeechOptimizer', () => {
  it('sends no request for a sentence skipped or cleared before its translation closed', async () => {
    const transport = vi.fn<TextModelTransport>(async () => okAnswer('Polished.'));
    const deliver = vi.fn();
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'ja', target: 'en' },
      target: targetOf(transport), onChange: vi.fn(), canSpeak: (_leg, ref) => ref !== 2,
    });
    optimizer.start('speaker', 2, 'Cleared.', deliver);
    await flush();
    expect(transport).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(optimizer.itemFor('speaker', 2)).toBeUndefined();
    optimizer.start('speaker', 4, 'Next.', deliver);
    await flush();
    expect(deliver).toHaveBeenCalledWith('Polished.');
  });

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
    });
    optimizer.start('speaker', 6, 'Text', deliver);
    runAbort.abort(new Error('stop'));
    await flush();
    expect(seenSignals[0].aborted).toBe(true);
    expect(deliver).not.toHaveBeenCalled();
    optimizer.start('speaker', 7, 'After close', deliver);
    expect(seenSignals).toHaveLength(1);

    // A job that finishes while canSpeak() says no (skipped meanwhile) is dropped, not spoken.
    let speakable = true;
    const quick = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(async () => okAnswer('Should not speak')), onChange: () => {}, canSpeak: () => speakable,
    });
    const noSpeak = vi.fn();
    quick.start('speaker', 8, 'Original', noSpeak);
    speakable = false;
    await flush();
    expect(noSpeak).not.toHaveBeenCalled();
    expect(quick.reviewRefs()).toEqual([]);
    quick.close();
  });

  it('tells the waiter of every sentence that will not deliver, once, and never the one that does', async () => {
    const hanging: TextModelTransport = (_url, init) => new Promise((resolve) => {
      init.signal.addEventListener('abort', () => resolve(okAnswer('too late')));
    });
    let speakable = true;
    const runAbort = new AbortController();
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: runAbort.signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(hanging), onChange: () => {}, canSpeak: () => speakable,
    });
    const deliver = vi.fn();
    const dropped = (name: string) => vi.fn().mockName(name);
    const cancel = dropped('cancel');
    optimizer.start('speaker', 1, 'One', deliver, cancel);
    optimizer.cancel('speaker', 1);
    const replaced = dropped('replaced');
    const latest = dropped('latest');
    optimizer.start('speaker', 2, 'Two', deliver, replaced);
    optimizer.start('speaker', 2, 'Two, corrected', deliver, latest);
    const cut = dropped('cut');
    optimizer.start('speaker', 3, 'Three', deliver, cut);
    optimizer.cancelLeg('speaker');
    const cleared = dropped('cleared');
    optimizer.start('speaker', 4, 'Four', deliver, cleared);
    optimizer.cancelAll();
    speakable = false;
    const unspeakable = dropped('unspeakable');
    optimizer.start('speaker', 5, 'Five', deliver, unspeakable);
    speakable = true;
    const closed = dropped('closed');
    optimizer.start('speaker', 6, 'Six', deliver, closed);
    runAbort.abort(new Error('stop'));
    const after = dropped('after close');
    optimizer.start('speaker', 7, 'Seven', deliver, after);
    await flush();
    for (const fn of [cancel, replaced, latest, cut, cleared, unspeakable, closed, after]) expect(fn, fn.getMockName()).toHaveBeenCalledTimes(1);
    expect(deliver).not.toHaveBeenCalled();

    // Delivered, or answered by the job already asking for the same text: no word of dropping.
    const quick = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: targetOf(async () => okAnswer('Polished')), onChange: () => {},
    });
    const first = vi.fn();
    const again = vi.fn();
    const said = vi.fn();
    quick.start('speaker', 8, 'Same', vi.fn(), first);
    quick.start('speaker', 8, 'Same', said, again);
    await flush();
    expect(said).toHaveBeenCalledWith('Polished');
    expect(first).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    quick.cancel('speaker', 8);
    expect(again).not.toHaveBeenCalled();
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
