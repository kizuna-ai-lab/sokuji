import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { SpeechEvents, SpeechStartRequest } from '../../lib/contract/speech';
import { checkSpeech, recordSpeech, type SpeechLog } from '../../lib/contract/speechConformance';
import { createVirtualClock, type VirtualClock } from '../../lib/contract/clock';
import type { Ref } from '../../lib/contract/adapter';
import { DEFAULT_VOICES, type MossCredentials } from './settings';
import { startMossSpeech, type MossSpeechConfig } from './speech';

/** One request MOSS got, answered by hand. */
interface Ask { body: Record<string, unknown>; signal: AbortSignal; answer(status: number, error?: object): void; begin(headers?: HeadersInit): void; audio(ms: number): void; end(): void; cut(): void; fail(): void }

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const FLASH = 'moss-tts-2.0-flash-preview' as const;

let clock: VirtualClock;
let asks: Ask[];
let log: SpeechLog;

function fakeFetch(_url: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const signal = init.signal!;
  return new Promise((resolve, reject) => {
    let out!: ReadableStreamDefaultController<Uint8Array>;
    const gone = () => new DOMException('aborted', 'AbortError');
    signal.addEventListener('abort', () => { reject(gone()); try { out?.error(gone()); } catch { /* it had ended */ } });
    asks.push({
      body: JSON.parse(String(init.body)), signal,
      answer: (status, error = {}) => resolve(new Response(JSON.stringify({ error }), { status })),
      begin: (headers = { 'x-sample-rate': '48000', 'x-channels': '2' }) => resolve(new Response(new ReadableStream<Uint8Array>({ start: (c) => { out = c; } }), { status: 200, headers })),
      audio: (ms) => out.enqueue(new Uint8Array(ms * 48 * 4).fill(1)),
      end: () => out.close(),
      cut: () => out.error(new TypeError('network error')),
      fail: () => reject(new TypeError('Failed to fetch')),
    });
  });
}

function start(config: MossSpeechConfig = { model: FLASH, voices: {} }) {
  const request: SpeechStartRequest<MossSpeechConfig, MossCredentials> = {
    leg: 'speaker', context: { direction: { source: 'ja', target: 'en' }, speech: true, turns: 'auto' }, config,
    credentials: { apiKey: 'moss-secret' }, clock, signal: new AbortController().signal, counts: new Map<Ref, number>(),
  };
  const recorded = recordSpeech((r: typeof request, e: SpeechEvents) => startMossSpeech(r, e, { fetch: fakeFetch as typeof fetch }), request);
  log = recorded.log;
  return recorded.session;
}
const of = <K extends SpeechLog[number]['kind']>(kind: K) => log.filter((e): e is Extract<SpeechLog[number], { kind: K }> => e.kind === kind);
const last = <T,>(all: readonly T[]): T => all[all.length - 1];
const told = () => of('degraded').map((e) => e.payload.code);
const inputs = () => asks.map((a) => a.body.input);

beforeEach(() => { clock = createVirtualClock(); asks = []; });
afterEach(() => {
  expect(checkSpeech(log)).toEqual([]);
  expect(JSON.stringify(log.map((e) => ({ ...e, counts: null })))).not.toContain('moss-secret');
  vi.restoreAllMocks();
});

describe("MOSS's voice", () => {
  it('asks for a sentence as soon as it is whole, with the voice of its language', async () => {
    const s = start({ model: FLASH, voices: { en: { id: 'my-voice', name: 'Mine' } } });
    await s.open();
    s.speak(1, 'Hello', [0, 5], 'en');
    expect(asks).toHaveLength(0);
    s.speak(1, ' there.', [5, 12], 'en');
    expect(asks[0].body).toEqual({ model: FLASH, input: 'Hello there.', voice_id: 'my-voice', language: 'English', stream: true, response_format: 'pcm' });
    s.speak(2, 'はい', [0, 2], 'ja');
    s.endUtterance(2);
    expect(asks[1].body).toMatchObject({ input: 'はい', voice_id: DEFAULT_VOICES.ja.id, language: 'Japanese' });
    s.close();
  });

  it('plays while it receives, and fills the ranges in at the end', async () => {
    const s = start();
    s.speak(1, 'Hello there.', [4, 16], 'en');
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    await flush();
    expect(of('audio')).toHaveLength(1);
    expect(of('audio')[0].payload.pcm.length).toBeGreaterThan(2300);
    expect(of('audio')[0].payload.range![0]).toBe(4);
    asks[0].audio(100);
    asks[0].end();
    await flush();
    const [filled] = of('speechRanges');
    expect(filled.payload.ranges[0].range[0]).toBe(4);
    expect(last(filled.payload.ranges).range[1]).toBe(16);
    expect(of('audio').reduce((n, e) => n + e.payload.pcm.length, 0)).toBe(4800);
    expect(told()).toEqual([]);
    expect(clock.pending()).toBe(0);
    s.close();
  });

  it('asks for the next sentence early but reads in order, two requests at a time', async () => {
    const s = start();
    s.speak(1, 'One. Two. Three.', [0, 16], 'en');
    expect(inputs()).toEqual(['One.', 'Two.']);
    asks[1].begin();
    await flush();
    asks[1].audio(200);
    asks[1].end();
    await flush();
    expect(of('audio')).toHaveLength(0);
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    await flush();
    expect(of('audio')).toHaveLength(1);
    asks[0].end();
    await flush();
    const starts = of('audio').map((e) => e.payload.range![0]);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(last(starts)).toBeGreaterThanOrEqual(4);
    expect(inputs()).toEqual(['One.', 'Two.', 'Three.']);
    s.close();
  });

  it("names the leg whose row it reads", async () => {
    const s = start();
    s.speak(1, 'Hi.', [0, 3], 'en', 'participant');
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    asks[0].end();
    await flush();
    expect(of('audio')[0].payload.home).toBe('participant');
    expect(of('speechRanges')[0].payload.home).toBe('participant');
    s.close();
  });

  it('sends nothing for a sentence without words, or in a language MOSS does not read', () => {
    const s = start();
    s.speak(1, '…', [0, 1], 'en');
    s.endUtterance(1);
    s.speak(2, 'שלום.', [0, 5], 'he');
    expect(asks).toHaveLength(0);
    expect(of('frame').map((e) => e.payload.type)).toContain('tts.language_unsupported');
    s.close();
  });

  it('is silent for a leg that does not speak', () => {
    const s = start({ off: true });
    s.speak(1, 'Hi.', [0, 3], 'en');
    expect(asks).toHaveLength(0);
    s.close();
  });
});

describe('stopping it', () => {
  it('lets every request go at once on close, and says nothing after', async () => {
    const s = start();
    s.speak(1, 'One. Two.', [0, 9], 'en');
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    await flush();
    s.close();
    expect(asks.map((a) => a.signal.aborted)).toEqual([true, true]);
    await flush();
    s.speak(2, 'More.', [0, 5], 'en');
    expect(asks).toHaveLength(2);
    expect(clock.pending()).toBe(0);
  });

  it('lets a waiting retry go too', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].answer(429, { code: 'rate_limit_exceeded' });
    await flush();
    expect(clock.pending()).toBe(1);
    s.close();
    await flush();
    expect(clock.pending()).toBe(0);
    clock.advance(5000);
    expect(asks).toHaveLength(1);
  });

  it('stops reading when speech is switched off, closing the row it was in, and starts at the next sentence', async () => {
    const s = start();
    s.speak(1, 'One two three. Fo', [0, 17], 'en');
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    await flush();
    s.setOn(false);
    expect(asks[0].signal.aborted).toBe(true);
    expect(last(of('speechRanges')[0].payload.ranges).range[1]).toBe(14);
    s.speak(1, 'ur', [17, 19], 'en');
    s.setOn(true);
    s.speak(1, ' five. Six.', [19, 30], 'en');
    expect(inputs()).toEqual(['One two three.', 'Six.']);
    s.close();
  });

  it('reads a new row from its start when speech came back between sentences', () => {
    const s = start();
    s.setOn(false);
    s.speak(1, 'One. ', [0, 5], 'en');
    s.setOn(true);
    s.speak(1, 'Two.', [5, 9], 'en');
    expect(inputs()).toEqual(['Two.']);
    s.close();
  });
});

describe('when MOSS does not read', () => {
  it('tries a passing refusal once more, unseen when that works', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].answer(503);
    await flush();
    clock.advance(800);
    await flush();
    expect(inputs()).toEqual(['One.', 'One.']);
    asks[1].begin();
    await flush();
    asks[1].audio(100);
    asks[1].end();
    await flush();
    expect(of('audio').length).toBeGreaterThan(0);
    expect(told()).toEqual([]);
    s.close();
  });

  it.each([
    [429, 'tts_rate_limited'],
    [500, 'tts_unreachable'],
  ])('says HTTP %i after the second try, and goes on with the next sentence', async (status, code) => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].answer(status);
    await flush();
    clock.advance(800);
    await flush();
    asks[1].answer(status);
    await flush();
    expect(told()).toEqual([code]);
    expect(of('degraded')[0].payload.params).toEqual({ provider: 'MOSS' });
    s.speak(1, 'Two.', [4, 8], 'en');
    expect(last(inputs())).toBe('Two.');
    s.close();
  });

  it('says a reason once until audio flows again', async () => {
    const s = start();
    const lose = async (ref: number) => {
      s.speak(ref, 'One.', [0, 4], 'en');
      last(asks).answer(402, { code: 'insufficient_credits' });
      await flush();
    };
    await lose(1);
    await lose(2);
    expect(told()).toEqual(['tts_no_credit']);
    s.speak(3, 'Hi.', [0, 3], 'en');
    last(asks).begin();
    await flush();
    last(asks).audio(100);
    last(asks).end();
    await flush();
    await lose(4);
    expect(told()).toEqual(['tts_no_credit', 'tts_no_credit']);
    s.close();
  });

  it('gives up for the session when the key is refused', async () => {
    const s = start();
    s.speak(1, 'One. Two.', [0, 9], 'en');
    asks[0].answer(403, { code: '102111001', message: 'iam api key auth failed' });
    await flush();
    expect(told()).toEqual(['tts_key_refused']);
    expect(asks[1].signal.aborted).toBe(true);
    s.speak(2, 'Three.', [0, 6], 'en');
    expect(asks).toHaveLength(2);
    s.close();
  });

  it('says why a voice cannot be used', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].answer(400, { code: 'invalid_field_value', message: 'voice_id is invalid: x' });
    await flush();
    expect(of('degraded')[0].payload).toMatchObject({ code: 'tts_degraded', params: { reason: expect.stringContaining('voice_id is invalid') } });
    s.close();
  });

  it('leaves no answer coming in that it cannot play', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].begin({ 'x-sample-rate': '44100' });
    await flush();
    expect(told()).toEqual(['tts_segment_lost']);
    expect(asks[0].signal.aborted).toBe(true);
    s.close();
  });

  it('waits no longer than 15 s for audio, nor 10 s for more of it', async () => {
    const s = start();
    s.speak(1, 'One. Two.', [0, 9], 'en');
    asks[1].begin();
    await flush();
    asks[1].audio(100);
    await flush();
    clock.advance(10_000);
    await flush();
    expect(asks[1].signal.aborted).toBe(true);
    expect(told()).toEqual([]);
    clock.advance(5_000);
    await flush();
    expect(asks[0].signal.aborted).toBe(true);
    // The first never came; what did come of the second is read, its row closed.
    expect(of('audio')).toHaveLength(1);
    expect(last(of('speechRanges')[0].payload.ranges).range[1]).toBe(9);
    expect(told()[0]).toBe('tts_unreachable');
    expect(asks).toHaveLength(2);
    s.close();
  });

  it('closes the row of a sentence that broke off, does not ask again for it, and reads the next', async () => {
    const s = start();
    s.speak(1, 'One two. Three.', [0, 15], 'en');
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    await flush();
    asks[0].cut();
    await flush();
    expect(told()).toEqual(['tts_unreachable']);
    expect(last(of('speechRanges')[0].payload.ranges).range[1]).toBe(8);
    expect(inputs()).toEqual(['One two.', 'Three.']);
    asks[1].begin();
    await flush();
    asks[1].audio(100);
    asks[1].end();
    await flush();
    expect(of('audio').length).toBeGreaterThan(1);
    s.close();
  });

  it('treats an answer with no audio, or audio it cannot play, as a lost sentence', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].begin({ 'x-sample-rate': '44100', 'x-channels': '2' });
    await flush();
    expect(told()).toEqual(['tts_segment_lost']);
    s.close();
  });

  it('is unreachable when offline', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en');
    asks[0].fail();
    await flush();
    clock.advance(800);
    await flush();
    asks[1].fail();
    await flush();
    expect(told()).toEqual(['tts_unreachable']);
    s.close();
  });
});

describe('the pieces it reports', () => {
  const pieces = () => of('speechPiece').map((e) => e.payload);
  /** MOSS answers a request with this much audio and is done. */
  const answer = async (ask: Ask, ms = 100) => {
    ask.begin();
    await flush();
    ask.audio(ms);
    ask.end();
    await flush();
  };

  it('reports one piece with its times', async () => {
    const s = start();
    clock.advance(1000);
    s.speak(1, 'Hello', [0, 5], 'en');
    clock.advance(200);
    s.speak(1, ' there.', [5, 12], 'en');
    asks[0].begin();
    await flush();
    clock.advance(300);
    asks[0].audio(100);
    await flush();
    expect(pieces()).toEqual([]);
    clock.advance(100);
    asks[0].end();
    await flush();
    expect(pieces()).toEqual([{ ref: 1, range: [0, 12], receivedAt: 1000, freeAt: 1200, completeAt: 1200, firstAudioAt: 1500 }]);
    s.close();
  });

  it('a piece queued behind another is free only when the other ended', async () => {
    const s = start();
    // Two requests are open at once: the third sentence is the one that waits.
    s.speak(1, 'One. Two. Three.', [0, 16], 'en');
    clock.advance(500);
    await answer(asks[0]);
    await answer(asks[1]);
    clock.advance(100);
    await answer(asks[2]);
    expect(pieces()[2]).toEqual({ ref: 1, range: [9, 16], receivedAt: 0, freeAt: 500, completeAt: 0, firstAudioAt: 600 });
    s.close();
  });

  it('a sentence whose audio came early is first heard when the one before it has been read', async () => {
    const s = start();
    s.speak(1, 'One. Two.', [0, 9], 'en');
    clock.advance(100);
    await answer(asks[1]);
    clock.advance(400);
    await answer(asks[0]);
    expect(pieces().map((p) => p.firstAudioAt)).toEqual([500, 500]);
    s.close();
  });

  it('a piece with no sound has no firstAudioAt', async () => {
    const s = start();
    s.speak(1, 'One.', [0, 4], 'en', 'participant');
    asks[0].answer(503);
    await flush();
    clock.advance(800);
    await flush();
    asks[1].answer(503);
    await flush();
    // Tried twice, reported once, from the first request.
    expect(pieces()).toEqual([{ ref: 1, range: [0, 4], receivedAt: 0, freeAt: 0, completeAt: 0, home: 'participant' }]);
    s.close();
  });

  it('a dropped piece is not reported', async () => {
    const s = start();
    s.speak(1, 'One. Two.', [0, 9], 'en');
    asks[0].begin();
    await flush();
    asks[0].audio(100);
    await flush();
    s.setOn(false);
    await flush();
    expect(of('audio')).toHaveLength(1);
    expect(pieces()).toEqual([]);
    s.close();
  });
});
