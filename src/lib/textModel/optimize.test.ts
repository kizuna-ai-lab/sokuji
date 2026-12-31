// src/lib/textModel/optimize.test.ts
import { realClock } from '../contract/clock';
import { describe, expect, it, vi } from 'vitest';

// The text models are offered on the desktop app.
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => 'electron' as const,
  isElectron: () => true,
}));

import { createVirtualClock } from '../contract/clock';
import type { LegName } from '../conversation/types';
import type { SessionWords } from '../run/types';
import { type ChatMessage, type TextModelAnswer, type TextModelTransport } from './client';
import {
  DEFAULT_OPTIMIZE_INSTRUCTION, OPTIMIZE_TIMEOUT_MS, SpeechOptimizer,
  optimizeMessages, optimizeSystemPrompt, polishedOf, type SpeechOptimizerDeps, type TextModelOptimizeTarget,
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
  /** One request a held transport has not answered: what was asked, its signal, and how to answer it. */
  interface HeldRequest {
    messages: ChatMessage[];
    signal: AbortSignal;
    answer(text: string): void;
  }

  /** A transport that answers only when the test says so, and ignores its signal (as a slow service may). */
  const heldTransport = () => {
    const requests: HeldRequest[] = [];
    const transport: TextModelTransport = (_url, init) => new Promise((resolve) => {
      const { messages } = JSON.parse(init.body!) as { messages: ChatMessage[] };
      requests.push({ messages, signal: init.signal, answer: (text) => resolve(okAnswer(text)) });
    });
    return { transport, requests };
  };

  /** One run's optimizer, English into Japanese unless `deps` says otherwise, with the run's clock and abort. */
  const optimizerOf = (transport: TextModelTransport, deps: Partial<SpeechOptimizerDeps> = {}) => {
    const clock = createVirtualClock(0);
    const run = new AbortController();
    const optimizer = new SpeechOptimizer({
      clock, signal: run.signal, direction: { source: 'en', target: 'ja' }, target: targetOf(transport), ...deps,
    });
    return { optimizer, clock, run };
  };

  /** A caller of `start`: what it is given, or told. */
  const waiter = () => ({ deliver: vi.fn<(spoken: string) => void>(), dropped: vi.fn<() => void>() });

  describe('delivering', () => {
    it("delivers the model's polished answer once, without the thinking it put before it", async () => {
      const transport = vi.fn<TextModelTransport>(async () => okAnswer('<think>Let me think about this translation.</think>\n  自然な訳文です。  '));
      const { optimizer, clock } = optimizerOf(transport, { direction: { source: 'ja', target: 'zh' } });
      const sentence = waiter();
      optimizer.start('speaker', 2, 'もとの訳。', sentence.deliver, sentence.dropped);
      expect(sentence.deliver).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 2)).toBe(false);

      await flush();
      expect(sentence.deliver).toHaveBeenCalledExactlyOnceWith('自然な訳文です。');
      expect(sentence.dropped).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 2)).toBe(true);
      expect(transport).toHaveBeenCalledTimes(1);
      const [url, init] = transport.mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      const body = JSON.parse(init.body!) as { model: string; messages: ChatMessage[] };
      expect(body.model).toBe('gpt-test');
      expect(body.messages[0].content).toContain('from Japanese into Chinese');
      // The deadline was put away with the answer.
      expect(clock.pending()).toBe(0);
    });

    it.each([
      ['an HTTP 500 error', async () => ({ status: 500, text: async () => JSON.stringify({ error: { message: 'server down' } }) })],
      ['an empty answer', async () => okAnswer('   \n  ')],
      ['an answer with only thinking', async () => okAnswer('<think>unfinished reasoning')],
      ['a refusal', async () => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { refusal: 'Cannot comply' } }] }) })],
      ['a network throw', async () => { throw new Error('offline'); }],
    ])('delivers the original translation on %s', async (_label, handler) => {
      const transport: TextModelTransport = () => (handler as () => Promise<TextModelAnswer>)();
      const { optimizer, clock } = optimizerOf(transport);
      const sentence = waiter();
      optimizer.start('speaker', 3, 'Raw original.', sentence.deliver, sentence.dropped);
      await flush();
      expect(sentence.deliver).toHaveBeenCalledExactlyOnceWith('Raw original.');
      expect(sentence.dropped).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 3)).toBe(true);
      expect(clock.pending()).toBe(0);
    });

    it('delivers the original translation at the 5 s deadline, even when the transport ignores its signal, and ignores a later answer', async () => {
      const { transport, requests } = heldTransport();
      const { optimizer, clock } = optimizerOf(transport);
      const sentence = waiter();
      optimizer.start('speaker', 1, 'Original text.', sentence.deliver, sentence.dropped);
      clock.advance(OPTIMIZE_TIMEOUT_MS - 1);
      await flush();
      expect(sentence.deliver).not.toHaveBeenCalled();
      expect(requests[0].signal.aborted).toBe(false);

      clock.advance(1);
      await flush();
      expect(sentence.deliver).toHaveBeenCalledExactlyOnceWith('Original text.');
      expect(sentence.dropped).not.toHaveBeenCalled();
      expect(requests[0].signal.aborted).toBe(true);
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(true);

      requests[0].answer('Polished, too late.');
      await flush();
      expect(sentence.deliver).toHaveBeenCalledTimes(1);
      expect(clock.pending()).toBe(0);
    });
  });

  describe('a newer text for the same sentence', () => {
    it('replaces the job still polishing: the old caller is told once that it was dropped, and never gets an answer', async () => {
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport);
      const first = waiter();
      const second = waiter();
      optimizer.start('speaker', 5, 'First text.', first.deliver, first.dropped);
      optimizer.start('speaker', 5, 'Second text.', second.deliver, second.dropped);
      expect(first.dropped).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(2);
      expect(requests[0].signal.aborted).toBe(true);
      expect(requests[1].messages[1].content).toBe('<translation>Second text.</translation>');

      // The old request answers late, then the current one.
      requests[0].answer('First, polished.');
      await flush();
      expect(first.deliver).not.toHaveBeenCalled();
      expect(second.deliver).not.toHaveBeenCalled();
      requests[1].answer('Second, polished.');
      await flush();
      expect(second.deliver).toHaveBeenCalledExactlyOnceWith('Second, polished.');
      expect(first.deliver).not.toHaveBeenCalled();
      expect(first.dropped).toHaveBeenCalledTimes(1);
      expect(second.dropped).not.toHaveBeenCalled();
    });

    it('keeps the deadline of the job it replaces', async () => {
      const { transport } = heldTransport();
      const { optimizer, clock } = optimizerOf(transport);
      const second = waiter();
      optimizer.start('speaker', 5, 'First text.', vi.fn());
      clock.advance(OPTIMIZE_TIMEOUT_MS - 1_000);
      optimizer.start('speaker', 5, 'Second text.', second.deliver, second.dropped);
      await flush();
      clock.advance(999);
      await flush();
      expect(second.deliver).not.toHaveBeenCalled();
      clock.advance(1);
      await flush();
      expect(second.deliver).toHaveBeenCalledExactlyOnceWith('Second text.');
    });

    it('asks again after the old job delivered, and does not tell the old caller it was dropped', async () => {
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport);
      const first = waiter();
      optimizer.start('speaker', 5, 'First text.', first.deliver, first.dropped);
      requests[0].answer('First, polished.');
      await flush();
      expect(first.deliver).toHaveBeenCalledExactlyOnceWith('First, polished.');

      const second = waiter();
      optimizer.start('speaker', 5, 'Second text.', second.deliver, second.dropped);
      expect(first.dropped).not.toHaveBeenCalled();
      expect(requests).toHaveLength(2);
      // What was delivered for the old text no longer speaks: the sentence has newer words.
      expect(optimizer.stillSpeaks('speaker', 5)).toBe(false);
      requests[1].answer('Second, polished.');
      await flush();
      expect(second.deliver).toHaveBeenCalledExactlyOnceWith('Second, polished.');
      expect(optimizer.stillSpeaks('speaker', 5)).toBe(true);
      expect(first.deliver).toHaveBeenCalledTimes(1);
    });
  });

  describe('the same text again while it is still polishing', () => {
    it('hands the coming answer to the new caller without asking the model a second time', async () => {
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport);
      const first = waiter();
      const again = waiter();
      optimizer.start('speaker', 8, 'Same text.', first.deliver, first.dropped);
      optimizer.start('speaker', 8, 'Same text.', again.deliver, again.dropped);
      expect(requests).toHaveLength(1);
      expect(requests[0].signal.aborted).toBe(false);

      requests[0].answer('Same, polished.');
      await flush();
      expect(again.deliver).toHaveBeenCalledExactlyOnceWith('Same, polished.');
      expect(first.deliver).not.toHaveBeenCalled();
      expect(first.dropped).not.toHaveBeenCalled();
      expect(again.dropped).not.toHaveBeenCalled();
    });

    it('tells only the new caller when that job is dropped later, and no one when the new caller gave no dropped', () => {
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport);
      const first = waiter();
      const again = waiter();
      optimizer.start('speaker', 8, 'Same text.', first.deliver, first.dropped);
      optimizer.start('speaker', 8, 'Same text.', again.deliver, again.dropped);
      optimizer.cancelAll();
      expect(again.dropped).toHaveBeenCalledTimes(1);
      expect(first.dropped).not.toHaveBeenCalled();

      const forgotten = waiter();
      optimizer.start('speaker', 9, 'Other text.', forgotten.deliver, forgotten.dropped);
      optimizer.start('speaker', 9, 'Other text.', vi.fn());
      optimizer.cancelAll();
      expect(forgotten.dropped).not.toHaveBeenCalled();
      expect(requests.map((r) => r.signal.aborted)).toEqual([true, true]);
    });
  });

  describe('cancelAll (Clear)', () => {
    it('drops every sentence still polishing once, aborts its request, and never delivers its late answer', async () => {
      const { transport, requests } = heldTransport();
      const { optimizer, clock } = optimizerOf(transport);
      const one = waiter();
      const two = waiter();
      optimizer.start('speaker', 1, 'One.', one.deliver, one.dropped);
      optimizer.start('participant', 2, 'Two.', two.deliver, two.dropped);
      optimizer.cancelAll();
      expect(one.dropped).toHaveBeenCalledTimes(1);
      expect(two.dropped).toHaveBeenCalledTimes(1);
      expect(requests.map((r) => r.signal.aborted)).toEqual([true, true]);
      expect(clock.pending()).toBe(0);

      for (const request of requests) request.answer('Too late.');
      clock.advance(OPTIMIZE_TIMEOUT_MS);
      await flush();
      optimizer.cancelAll();
      expect(one.deliver).not.toHaveBeenCalled();
      expect(two.deliver).not.toHaveBeenCalled();
      expect(one.dropped).toHaveBeenCalledTimes(1);
      expect(two.dropped).toHaveBeenCalledTimes(1);
    });

    it('forgets sentences already delivered, so none still speaks, and polishes the sentences that come after', async () => {
      const transport = vi.fn<TextModelTransport>(async () => okAnswer('Polished.'));
      const { optimizer } = optimizerOf(transport);
      const done = waiter();
      optimizer.start('speaker', 1, 'One.', done.deliver, done.dropped);
      await flush();
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(true);

      optimizer.cancelAll();
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(false);
      expect(done.dropped).not.toHaveBeenCalled();

      const next = waiter();
      optimizer.start('speaker', 2, 'Two.', next.deliver, next.dropped);
      await flush();
      expect(transport).toHaveBeenCalledTimes(2);
      expect(next.deliver).toHaveBeenCalledExactlyOnceWith('Polished.');
      expect(optimizer.stillSpeaks('speaker', 2)).toBe(true);
    });
    it('forgets every sentence before it tells any waiter, so none reads as still speaking while another is dropped', async () => {
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport);
      const seen: boolean[] = [];
      optimizer.start('speaker', 1, 'One.', () => {}, () => { seen.push(optimizer.stillSpeaks('speaker', 2)); });
      optimizer.start('speaker', 2, 'Two.', () => {});
      requests[1].answer('Polished two.');
      await flush();
      expect(optimizer.stillSpeaks('speaker', 2)).toBe(true);
      optimizer.cancelAll();
      expect(seen).toEqual([false]);
    });

    it('counts its Clears, so a caller can tell what was open across one', () => {
      const { optimizer } = optimizerOf(heldTransport().transport);
      expect(optimizer.clears).toBe(0);
      optimizer.cancelAll();
      optimizer.cancelAll();
      expect(optimizer.clears).toBe(2);
    });
  });

  describe('cancelLeg (a leg is cut)', () => {
    it("drops only that leg's sentences still polishing, and what it already delivered still speaks", async () => {
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport);
      const delivered = waiter();
      optimizer.start('speaker', 1, 'Done.', delivered.deliver, delivered.dropped);
      requests[0].answer('Done, polished.');
      await flush();
      const polishing = waiter();
      const otherLeg = waiter();
      optimizer.start('speaker', 2, 'Still polishing.', polishing.deliver, polishing.dropped);
      optimizer.start('participant', 2, 'On the other leg.', otherLeg.deliver, otherLeg.dropped);

      optimizer.cancelLeg('speaker');
      expect(polishing.dropped).toHaveBeenCalledTimes(1);
      expect(requests[1].signal.aborted).toBe(true);
      expect(delivered.dropped).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(true);
      expect(otherLeg.dropped).not.toHaveBeenCalled();
      expect(requests[2].signal.aborted).toBe(false);
      // Only a leg was cut: the run goes on.
      expect(optimizer.affects('speaker')).toBe(true);

      requests[1].answer('Too late.');
      requests[2].answer('Other leg, polished.');
      await flush();
      expect(polishing.deliver).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 2)).toBe(false);
      expect(otherLeg.deliver).toHaveBeenCalledExactlyOnceWith('Other leg, polished.');
      expect(delivered.deliver).toHaveBeenCalledTimes(1);
    });
  });

  describe('the run ending', () => {
    const endings: Array<[string, (optimizer: SpeechOptimizer, run: AbortController) => void]> = [
      ['close()', (optimizer) => optimizer.close()],
      ['the run signal aborting', (_optimizer, run) => run.abort(new Error('stop'))],
    ];

    it.each(endings)('on %s drops what is still polishing, no sentence speaks any more, and a later start is dropped unasked', async (_label, end) => {
      const { transport, requests } = heldTransport();
      const { optimizer, clock, run } = optimizerOf(transport);
      const delivered = waiter();
      optimizer.start('speaker', 1, 'Done.', delivered.deliver, delivered.dropped);
      requests[0].answer('Done, polished.');
      await flush();
      const polishing = waiter();
      optimizer.start('speaker', 2, 'Polishing.', polishing.deliver, polishing.dropped);

      end(optimizer, run);
      expect(polishing.dropped).toHaveBeenCalledTimes(1);
      expect(requests[1].signal.aborted).toBe(true);
      expect(delivered.dropped).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(false);
      expect(optimizer.affects('speaker')).toBe(false);

      const after = waiter();
      optimizer.start('speaker', 3, 'After the end.', after.deliver, after.dropped);
      expect(after.dropped).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(2);

      requests[1].answer('Too late.');
      clock.advance(OPTIMIZE_TIMEOUT_MS);
      await flush();
      // Ending again changes nothing.
      optimizer.close();
      run.abort(new Error('stop again'));
      expect(polishing.deliver).not.toHaveBeenCalled();
      expect(after.deliver).not.toHaveBeenCalled();
      expect(polishing.dropped).toHaveBeenCalledTimes(1);
      expect(after.dropped).toHaveBeenCalledTimes(1);
      expect(delivered.deliver).toHaveBeenCalledTimes(1);
      expect(optimizer.stillSpeaks('speaker', 3)).toBe(false);
      expect(clock.pending()).toBe(0);
    });

    it('asks nothing for a run whose signal was already aborted when the optimizer was made, and polishes no leg', async () => {
      const transport = vi.fn<TextModelTransport>(async () => okAnswer('Polished.'));
      const run = new AbortController();
      run.abort(new Error('stopped'));
      const { optimizer } = optimizerOf(transport, { signal: run.signal });
      expect(optimizer.affects('speaker')).toBe(false);
      const sentence = waiter();
      optimizer.start('speaker', 1, 'Text.', sentence.deliver, sentence.dropped);
      expect(sentence.dropped).toHaveBeenCalledTimes(1);
      await flush();
      expect(transport).not.toHaveBeenCalled();
      expect(sentence.deliver).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(false);
    });
  });

  describe('canSpeak', () => {
    it('when false at start, drops the sentence without asking the model', async () => {
      const transport = vi.fn<TextModelTransport>(async () => okAnswer('Polished.'));
      const { optimizer } = optimizerOf(transport, { canSpeak: (_leg, ref) => ref !== 2 });
      const unusable = waiter();
      optimizer.start('speaker', 2, 'Unusable.', unusable.deliver, unusable.dropped);
      expect(unusable.dropped).toHaveBeenCalledTimes(1);
      await flush();
      expect(transport).not.toHaveBeenCalled();
      expect(unusable.deliver).not.toHaveBeenCalled();
      expect(optimizer.stillSpeaks('speaker', 2)).toBe(false);

      const next = waiter();
      optimizer.start('speaker', 4, 'Next.', next.deliver, next.dropped);
      await flush();
      expect(transport).toHaveBeenCalledTimes(1);
      expect(next.deliver).toHaveBeenCalledExactlyOnceWith('Polished.');
    });

    it('when false by the time the answer arrives, drops the sentence instead of delivering it', async () => {
      let usable = true;
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport, { canSpeak: () => usable });
      const sentence = waiter();
      optimizer.start('speaker', 8, 'Original.', sentence.deliver, sentence.dropped);
      expect(requests).toHaveLength(1);
      usable = false;
      requests[0].answer('Should not be used.');
      await flush();
      expect(sentence.deliver).not.toHaveBeenCalled();
      expect(sentence.dropped).toHaveBeenCalledTimes(1);
      usable = true;
      expect(optimizer.stillSpeaks('speaker', 8)).toBe(false);
    });

    it('when false at the deadline, drops the sentence instead of delivering the original', async () => {
      let usable = true;
      const { transport } = heldTransport();
      const { optimizer, clock } = optimizerOf(transport, { canSpeak: () => usable });
      const sentence = waiter();
      optimizer.start('speaker', 8, 'Original.', sentence.deliver, sentence.dropped);
      usable = false;
      clock.advance(OPTIMIZE_TIMEOUT_MS);
      await flush();
      expect(sentence.deliver).not.toHaveBeenCalled();
      expect(sentence.dropped).toHaveBeenCalledTimes(1);
    });

    it('a delivered sentence does not speak while canSpeak is false', async () => {
      let usable = true;
      const { optimizer } = optimizerOf(async () => okAnswer('Polished.'), { canSpeak: () => usable });
      optimizer.start('speaker', 1, 'One.', vi.fn());
      await flush();
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(true);
      usable = false;
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(false);
      usable = true;
      expect(optimizer.stillSpeaks('speaker', 1)).toBe(true);
    });
  });

  describe('what is asked, and of which leg', () => {
    it('sends what was heard for the sentence along with its translation, and the translation alone when nothing was heard', () => {
      const { transport, requests } = heldTransport();
      const heard = vi.fn((leg: LegName, ref: number) => (ref === 2 ? `${leg} ${ref} の原文` : '   '));
      const { optimizer } = optimizerOf(transport, { direction: { source: 'ja', target: 'en' }, heard });
      optimizer.start('speaker', 2, 'The translation.', vi.fn());
      optimizer.start('speaker', 3, 'Another one.', vi.fn());
      expect(heard).toHaveBeenCalledWith('speaker', 2);
      expect(heard).toHaveBeenCalledWith('speaker', 3);
      expect(requests[0].messages[1]).toEqual({ role: 'user', content: '<heard>speaker 2 の原文</heard>\n<translation>The translation.</translation>' });
      expect(requests[1].messages[1]).toEqual({ role: 'user', content: '<translation>Another one.</translation>' });
    });

    it("sends the run's system prompt, with its words and custom instruction, in every request", () => {
      const words: SessionWords = { entries: [{ written: 'Sokuji' }], background: 'A product demo' };
      const direction = { source: 'en', target: 'ja' };
      const { transport, requests } = heldTransport();
      const { optimizer } = optimizerOf(transport, { direction, words, customPrompt: 'Keep it short.' });
      optimizer.start('speaker', 1, 'One.', vi.fn());
      optimizer.start('speaker', 2, 'Two.', vi.fn());
      const system = { role: 'system', content: optimizeSystemPrompt(direction, words, 'Keep it short.') };
      expect(requests.map((r) => r.messages[0])).toEqual([system, system]);
    });

    it('applies to the speaker leg only, and to no leg once closed', () => {
      const { optimizer } = optimizerOf(heldTransport().transport);
      expect(optimizer.affects('speaker')).toBe(true);
      expect(optimizer.affects('participant')).toBe(false);
      optimizer.close();
      expect(optimizer.affects('speaker')).toBe(false);
      expect(optimizer.affects('participant')).toBe(false);
    });
  });
});

describe('polishing by Kizuna AI', () => {
  it('gives it the sentence as data, the word list as a text model reads it, and takes its answer; a refusal keeps the translation', async () => {
    const asked: unknown[] = [];
    const answers = ['<translation>polished</translation>', ''];
    const optimizer = new SpeechOptimizer({
      clock: realClock, signal: new AbortController().signal, direction: { source: 'ja', target: 'zh' }, customPrompt: ' Be polite. ',
      target: { polish: async (r) => { asked.push(r); return answers.shift()!; } }, heard: () => ' heard ',
    });
    const say = (ref: number) => new Promise<string>((resolve) => { optimizer.start('speaker', ref, 'raw', resolve); });
    expect(await say(1)).toBe('polished');
    expect(await say(2)).toBe('raw');
    expect(asked[0]).toEqual({ source: 'ja', target: 'zh', instruction: 'Be polite.', background: '', terms: [], translations: [], heard: 'heard', text: 'raw' });
  });
});
