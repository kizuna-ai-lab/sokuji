/**
 * One leg's speech (`LegSpeech`): chunks stream as `audio` with provisional
 * ranges at the leg's learned rate, a segment's end fills in their ranges
 * (`speechRanges`, ruling 2; an unclean end over the chunks that arrived), and
 * the old client's TTS failure episodes (ruling 3, choices 6 and 7). Driven
 * on `FakeSocket` and a virtual clock from the first run — no network, no
 * fake timers, no stubbed global.
 */
import { describe, it, expect, vi } from 'vitest';
import { LegSpeech, tileSpan, type LegSpeechOptions } from './speech';
import type { AdapterFrame } from '../../lib/contract/adapter';
import { createVirtualClock } from '../../lib/contract/clock';
import { recordEvents, type AdapterEvent } from '../../lib/contract/events';
import { fakeSockets } from '../../lib/contract/testing/fakeSocket';
import { flush } from '../../lib/contract/testing/drive';
import { b64, type Json } from './testing';

/** A LegSpeech whose socket is not opened yet: `opening` is its `open()`. */
function create(options: Partial<LegSpeechOptions> = {}) {
  const clock = createVirtualClock(0);
  const sockets = fakeSockets();
  const { events, log } = recordEvents();
  const speech = new LegSpeech({ leg: 'speaker', region: 'us', key: 'k', voice: 'Adrian', speed: 1, events, clock, openSocket: sockets.create, ...options });
  const opening = speech.open();
  const kinds = (k: AdapterEvent['kind']) => log.filter((e) => e.kind === k);
  const frames = (type: string): AdapterFrame[] => log.flatMap((e) => (e.kind === 'frame' && e.payload.type === type ? [e.payload] : []));
  const degraded = () => log.flatMap((e) => (e.kind === 'degraded' ? [e.payload.code] : []));
  const reasons = () => log.flatMap((e) => (e.kind === 'degraded' ? [e.payload.reason] : []));
  return { clock, sockets, events, log, speech, opening, kinds, frames, degraded, reasons };
}

async function setup(options: Partial<LegSpeechOptions> = {}) {
  const made = create(options);
  made.sockets.last().open();
  await made.opening;
  const tts = () => made.sockets.last();
  return { ...made, tts };
}

const terminated = (streamId: string) => JSON.stringify({ stream_id: streamId, terminated: true });
const payloadOf = (frame: AdapterFrame) => frame.payload as Json;

describe('tileSpan', () => {
  it("tiles a span by sample count, the last range ending at the span's end", () => {
    expect(tileSpan([0, 10], [100, 100], 'x'.repeat(10))).toEqual([[0, 5], [5, 10]]);
    expect(tileSpan([3, 9], [1, 2, 3], 'x'.repeat(9))).toEqual([[3, 4], [4, 6], [6, 9]]);
    expect(tileSpan([2, 7], [480], 'x'.repeat(7))).toEqual([[2, 7]]);
  });

  it('never ends a range inside a surrogate pair', () => {
    expect(tileSpan([0, 4], [1, 1], 'a😀b')).toEqual([[0, 3], [3, 4]]);
  });

  it('a chunk whose share rounds to nothing gets an empty range: harmless, pinned', () => {
    // Under half a code unit each: rounding gives some chunks [n, n]. The kit
    // rejects only start > end, and karaoke holds at the boundary.
    expect(tileSpan([0, 3], [1, 1, 1, 1, 1], 'abc')).toEqual([[0, 1], [1, 1], [1, 2], [2, 2], [2, 3]]);
  });
});

describe('LegSpeech', () => {
  it("a chunk read for another leg's row goes to that leg's events — ref, range and this leg as the voice — and ranges fill in there", async () => {
    const { speech, tts, kinds } = await setup();
    const home = recordEvents();
    speech.speak(7, 'Hola.', [0, 5], 'es', home.events);
    expect(tts().sentJson<Json>().some((m) => m.text === 'Hola.')).toBe(true);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    // Nothing of it on this leg's own log but the frames.
    expect(kinds('audio')).toHaveLength(0);
    const audio = home.log.filter((e) => e.kind === 'audio').map((e) => e.payload as { ref?: number; pcm: Int16Array; range?: unknown; voice?: string });
    expect(audio).toHaveLength(1);
    expect(audio[0]).toMatchObject({ ref: 7, voice: 'speaker' });
    expect(audio[0].pcm).toHaveLength(2400);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(kinds('speechRanges')).toHaveLength(0);
    const ranges = home.log.filter((e) => e.kind === 'speechRanges').map((e) => e.payload as { ref: number; ranges: unknown[] });
    expect(ranges).toHaveLength(1);
    expect(ranges[0].ref).toBe(7);
    // This leg's own chunk afterwards stays on its own log, unnamed.
    speech.speak(8, 'Adiós.', [0, 6], 'es');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', audio: b64(2400) }));
    const own = kinds('audio').map((e) => e.payload as { ref?: number; voice?: string });
    expect(own).toHaveLength(1);
    expect(own[0].ref).toBe(8);
    expect(own[0]).not.toHaveProperty('voice');
  });

  it("two voices sharing `counts` number one row's entries once, so each one's ranges name its own", async () => {
    const counts = new Map<number, number>();
    const mine = await setup({ counts });
    const theirs = await setup({ leg: 'participant', counts });
    // Ref 7 is my row: my voice reads its first run, theirs the second (a tail in their language).
    mine.speech.speak(7, 'Hello.', [0, 6], 'en');
    theirs.speech.speak(7, 'Hola.', [6, 11], 'es', mine.events);
    mine.tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    theirs.tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    mine.tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    theirs.tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    const ranges = mine.kinds('speechRanges').map((e) => (e.payload as unknown as { ranges: Array<{ index: number }> }).ranges.map((r) => r.index));
    expect(ranges).toEqual([[0], [1]]);
  });

  it("a chunk for another leg's row that waited for the socket goes to that leg's events when it opens", async () => {
    const made = create();
    const home = recordEvents();
    made.speech.speak(7, 'Hola.', [0, 5], 'es', home.events);
    made.sockets.last().open();
    await made.opening;
    const tts = made.sockets.last();
    expect(tts.sentJson<Json>().some((m) => m.text === 'Hola.')).toBe(true);
    tts.receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect(made.kinds('audio')).toHaveLength(0);
    const audio = home.log.filter((e) => e.kind === 'audio').map((e) => e.payload as { ref?: number; voice?: string });
    expect(audio).toEqual([expect.objectContaining({ ref: 7, voice: 'speaker' })]);
  });

  it('streams each chunk as audio on its ref as it arrives, with a provisional range from the prior', async () => {
    const { speech, tts, kinds, frames } = await setup();
    speech.speak(2, 'Hello. ', [0, 7], 'en');
    const sent = tts().sentJson<Json>();
    expect(sent[0]).toMatchObject({ stream_id: 'utt-1-1', language: 'en' });
    expect(sent).toContainEqual({ stream_id: 'utt-1-1', text: 'Hello. ', text_end: false });
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect(kinds('audio')).toHaveLength(1);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    const audio = kinds('audio').map((e) => e.payload as { ref?: number; pcm: Int16Array; range?: unknown });
    expect(audio).toHaveLength(2);
    for (const a of audio) {
      expect(a.ref).toBe(2);
      expect(a.pcm).toBeInstanceOf(Int16Array);
      expect(a.pcm.length).toBe(2400);
    }
    // 'Hello. ': 5 letters at the prior's 1 800 samples each, so each 2 400-sample chunk reaches 7 × 2 400 / 9 000 further.
    expect(audio.map((a) => a.range)).toEqual([[0, 2], [2, 4]]);
    expect(frames('tts.audio')).toHaveLength(2);
    expect(kinds('speechRanges')).toEqual([]);
  });

  it('fills in the chunks\' ranges when the segment ends cleanly, tiling its span by sample count', async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(2, 'Hello, world.', [0, 13], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(7200) }));
    expect(kinds('speechRanges')).toEqual([]);
    expect(kinds('audio').map((e) => (e.payload as { range?: unknown }).range)).toEqual([[0, 2], [2, 7]]);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([
      { ref: 2, ranges: [{ index: 0, range: [0, 3] }, { index: 1, range: [3, 13] }] },
    ]);
  });

  it("places the next segment's chunks with the rate its fill-ins measured", async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(2, 'Hello, world.', [0, 13], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(7200) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    speech.speak(2, ' Next one.', [13, 23], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', audio: b64(4830) }));
    expect((kinds('audio')[2].payload as { range?: unknown }).range).toEqual([13, 18]);
  });

  it('places a chunk in the span sent so far when the segment is fed more text after its audio began', async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(2, 'Hello, ', [0, 7], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    speech.speak(2, 'world.', [7, 13], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect(kinds('audio').map((e) => (e.payload as { range?: unknown }).range)).toEqual([[0, 2], [2, 3]]);
  });

  it("scales the prior by the leg's speaking speed", async () => {
    const { speech, tts, kinds } = await setup({ speed: 1.25 });
    speech.speak(2, 'Hello. ', [0, 7], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect((kinds('audio')[0].payload as { range?: unknown }).range).toEqual([0, 2]);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect((kinds('audio')[1].payload as { range?: unknown }).range).toEqual([2, 5]);
  });

  it("snaps a filled-in boundary past a surrogate pair in the text it was fed", async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(2, 'a😀', [0, 3], 'en');
    speech.speak(2, 'b', [3, 4], 'en');
    speech.endUtterance();
    // Equal chunks put the proportional boundary at 2, between the emoji's two halves.
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(1) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(1) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([
      { ref: 2, ranges: [{ index: 0, range: [0, 3] }, { index: 1, range: [3, 4] }] },
    ]);
  });

  it('keeps no text for a segment once its ranges are filled in or it is lost', async () => {
    // Memory, not behaviour: a session's translations must not pile up here.
    const { speech, tts } = await setup();
    const held = () => (speech as unknown as { texts: Map<number, unknown> }).texts.size;
    speech.speak(2, 'Hello.', [0, 6], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect(held()).toBe(1);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(held()).toBe(0);
    speech.speak(4, 'Lost.', [0, 5], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', error_code: 408, error_message: 'Request timeout' }));
    expect(held()).toBe(0);
  });

  it("counts a ref's entries across its segments", async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(2, 'One. ', [0, 5], 'en');
    speech.speak(2, 'Two.', [5, 9], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', terminated: true }));
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([
      { ref: 2, ranges: [{ index: 0, range: [0, 5] }] },
      { ref: 2, ranges: [{ index: 1, range: [5, 9] }] },
    ]);
  });

  it("interleaved refs count their own entries: a new ref starts at 0 while another goes on", async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(2, 'One. ', [0, 5], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    speech.speak(4, 'Uno.', [0, 4], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', terminated: true }));
    speech.speak(2, 'Two.', [5, 9], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-3', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-3', terminated: true }));
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([
      { ref: 2, ranges: [{ index: 0, range: [0, 5] }] },
      { ref: 4, ranges: [{ index: 0, range: [0, 4] }] },
      { ref: 2, ranges: [{ index: 1, range: [5, 9] }] },
    ]);
  });

  it("after a reconnect a ref's index goes on, and the new socket's utt-1-1 does not merge with the old one's", async () => {
    const { speech, tts, sockets, kinds } = await setup();
    speech.speak(2, 'One', [0, 3], 'en'); // no end: utt-1-1 stays live on the first socket
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    // The server closes; its close event has not arrived when the next text
    // needs the socket, so the first socket's utt-1-1 never reports an end.
    tts().serverClose();
    speech.speak(2, ' two', [3, 7], 'en');
    speech.endUtterance();
    expect(sockets.all).toHaveLength(2);
    sockets.last().open();
    await flush();
    sockets.last().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    sockets.last().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(kinds('audio')).toHaveLength(2);
    // The new socket's utt-1-1 starts its own provisional sweep at its own span.
    expect(kinds('audio').map((e) => (e.payload as { range?: unknown }).range)).toEqual([[0, 1], [3, 5]]);
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([
      { ref: 2, ranges: [{ index: 1, range: [3, 7] }] },
    ]);
  });

  it('a 408-killed segment is tiled over the chunks that arrived, says tts_segment_lost once per episode, and teaches the rate nothing', async () => {
    const { speech, tts, kinds, degraded } = await setup();
    const ranges = () => kinds('speechRanges').map((e) => e.payload);
    speech.speak(2, 'Hi.', [0, 3], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    expect((kinds('audio')[0].payload as { range?: unknown }).range).toEqual([0, 2]);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', error_code: 408, error_message: 'Request timeout' }));
    expect(degraded()).toEqual(['tts_segment_lost']);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(ranges()).toEqual([{ ref: 2, ranges: [{ index: 0, range: [0, 3] }] }]);
    // The next segment dies before any audio: the same episode, and nothing to tile.
    speech.speak(2, ' Yo.', [3, 7], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', error_code: 408, error_message: 'Request timeout' }));
    expect(degraded()).toEqual(['tts_segment_lost']);
    expect(ranges()).toHaveLength(1);
    // Audio flowed again, so the next kill is a new episode. Its chunk is placed by the prior: the kill taught nothing.
    speech.speak(2, ' Ok.', [7, 11], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-3', audio: b64(2400) }));
    expect((kinds('audio')[1].payload as { range?: unknown }).range).toEqual([7, 10]);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-3', error_code: 408, error_message: 'Request timeout' }));
    expect(degraded()).toEqual(['tts_segment_lost', 'tts_segment_lost']);
    expect(ranges()).toEqual([
      { ref: 2, ranges: [{ index: 0, range: [0, 3] }] },
      { ref: 2, ranges: [{ index: 1, range: [7, 11] }] },
    ]);
  });

  it('a failure of all speech says tts_stopped, even after a lost segment', async () => {
    const { speech, tts, degraded, reasons, frames } = await setup();
    speech.speak(2, 'Hi.', [0, 3], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', error_code: 408, error_message: 'Request timeout' }));
    expect(degraded()).toEqual(['tts_segment_lost']);
    speech.speak(4, 'Yo', [0, 2], 'en');
    tts().receive(JSON.stringify({ error_code: 400, error_message: 'Invalid voice' }));
    expect(degraded()).toEqual(['tts_segment_lost', 'tts_stopped']);
    expect(reasons()).toEqual(['tts_408', 'tts_400']);
    expect(frames('tts.degraded').map(payloadOf)).toEqual([
      { code: '408', message: 'Request timeout', scope: 'segment' },
      { code: '400', message: 'Invalid voice', scope: 'all' },
    ]);
    // The client's own verdict, as the old client logged it (`SonioxClient.ts:1472`): out, not in.
    expect(frames('tts.degraded').map((f) => f.direction)).toEqual(['out', 'out']);
    tts().receive(JSON.stringify({ error_code: 400, error_message: 'Invalid voice' }));
    expect(degraded()).toEqual(['tts_segment_lost', 'tts_stopped']);
    // A new live stream failing alike, with no audio between: the same episode.
    speech.speak(6, 'Hm', [0, 2], 'en');
    tts().receive(JSON.stringify({ error_code: 400, error_message: 'Invalid voice' }));
    expect(degraded()).toEqual(['tts_segment_lost', 'tts_stopped']);
  });

  it('an idle drop is silent, and the next text reconnects and flushes what waited, in order', async () => {
    const { speech, tts, sockets, kinds } = await setup();
    tts().drop();
    await flush();
    expect(kinds('degraded')).toEqual([]);
    speech.speak(4, 'Again.', [0, 6], 'en');
    expect(sockets.all).toHaveLength(2);
    speech.endUtterance();
    sockets.last().open();
    await flush();
    const sent = sockets.last().sentJson<Json>();
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({ stream_id: 'utt-1-1', language: 'en' });
    expect(sent[1]).toEqual({ stream_id: 'utt-1-1', text: 'Again.', text_end: false });
    expect(sent[2]).toEqual({ stream_id: 'utt-1-1', text: '', text_end: true });
    expect(kinds('degraded')).toEqual([]);
  });

  it('an utterance end that waited on the reconnect is sent after its text', async () => {
    const { speech, tts, sockets } = await setup();
    tts().drop();
    await flush();
    // No sentence end: only the waiting endUtterance() can end this segment.
    speech.speak(4, 'Again', [0, 5], 'en');
    speech.endUtterance();
    sockets.last().open();
    await flush();
    const sent = sockets.last().sentJson<Json>();
    expect(sent.slice(1)).toEqual([
      { stream_id: 'utt-1-1', text: 'Again', text_end: false },
      { stream_id: 'utt-1-1', text: '', text_end: true },
    ]);
  });

  it('a reconnect that fails says tts_stopped', async () => {
    const { speech, tts, sockets, degraded, reasons, frames } = await setup();
    tts().drop();
    await flush();
    speech.speak(4, 'Again.', [0, 6], 'en');
    sockets.last().drop();
    await flush();
    expect(degraded()).toEqual(['tts_stopped']);
    expect(reasons()).toEqual(['tts_connect_failed']);
    expect(frames('tts.degraded').map(payloadOf)).toEqual([expect.objectContaining({ code: 'connect_failed', scope: 'all' })]);
  });

  it("a key Soniox refuses at the handshake: the idle socket's 401 and close are silent, and the first translation says tts_stopped with Soniox's reason", async () => {
    // Measured 2026-10-14 against tts-rt, a bad key in the subprotocol: an idle
    // socket gets a connection-level 401 (stream_id "") ~1.5 s after open, then
    // a clean close; a socket that sends a stream config first gets the 401 on
    // that stream, then its terminated, and stays open.
    const { speech, sockets, degraded, log } = await setup();
    const idle = sockets.last();
    idle.receive(JSON.stringify({ stream_id: '', error_code: 401, error_type: 'unauthenticated', error_message: 'Invalid or expired temporary API key.' }));
    idle.serverClose(1000);
    await flush();
    expect(degraded()).toEqual([]);

    speech.speak(2, 'Hi.', [0, 3], 'en');
    expect(sockets.all).toHaveLength(2);
    const retry = sockets.last();
    expect(retry.protocols).toEqual(['soniox-api-key', 'k']);
    retry.open();
    await flush();
    expect(retry.sentJson<Json>()[0]).toMatchObject({ stream_id: 'utt-1-1' });
    retry.receive(JSON.stringify({ stream_id: 'utt-1-1', error_code: 401, error_type: 'unauthenticated', error_message: 'Invalid or expired temporary API key.' }));
    retry.receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(degraded()).toEqual(['tts_stopped']);
    expect(log.flatMap((e) => (e.kind === 'degraded' ? [e.payload.message] : []))).toEqual(['Soniox TTS 401: Invalid or expired temporary API key.']);
  });

  it('a TTS connect that fails at start is silent until the first translation, which retries it; a failed retry says tts_stopped once (choice 6)', async () => {
    const { speech, sockets, opening, log, degraded } = create();
    sockets.last().drop();
    await opening;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: 'frame', payload: { direction: 'in', type: 'tts.connect_failed' } });
    expect(typeof payloadOf(log[0].payload as AdapterFrame).message).toBe('string');

    speech.speak(2, 'Hi.', [0, 3], 'en');
    expect(sockets.all).toHaveLength(2);
    sockets.last().drop();
    await flush();
    expect(degraded()).toEqual(['tts_stopped']);

    speech.speak(4, 'Yo.', [0, 3], 'en');
    expect(sockets.all).toHaveLength(3);
    sockets.last().drop();
    await flush();
    expect(degraded()).toEqual(['tts_stopped']);

    speech.speak(6, 'Ok.', [0, 3], 'en');
    expect(sockets.all).toHaveLength(4);
    sockets.last().open();
    await flush();
    const sent = sockets.last().sentJson<Json>();
    expect(sent[0]).toMatchObject({ stream_id: 'utt-1-1', language: 'en' });
    // Only what waited on THIS retry: the failed retries' text is not spoken late.
    expect(sent.filter((m) => typeof m.text === 'string' && m.text !== '')).toEqual([{ stream_id: 'utt-1-1', text: 'Ok.', text_end: false }]);

    // The retry succeeded, so the episode is over: once that segment is done
    // an idle drop is silent, and a failed reconnect says tts_stopped again.
    sockets.last().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    sockets.last().drop();
    await flush();
    expect(degraded()).toEqual(['tts_stopped']);
    speech.speak(8, 'Again.', [0, 6], 'en');
    expect(sockets.all).toHaveLength(5);
    sockets.last().drop();
    await flush();
    expect(degraded()).toEqual(['tts_stopped', 'tts_stopped']);
  });

  it('text that arrives while the start\'s socket still opens waits for it: one socket, sent in order once it opens', async () => {
    const { speech, sockets, opening, frames } = create();
    speech.speak(2, 'Hi', [0, 2], 'en');
    speech.endUtterance();
    expect(sockets.all).toHaveLength(1);
    sockets.last().open();
    await opening;
    await flush();
    expect(sockets.all).toHaveLength(1);
    const sent = sockets.last().sentJson<Json>();
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({ stream_id: 'utt-1-1', language: 'en' });
    expect(sent.slice(1)).toEqual([
      { stream_id: 'utt-1-1', text: 'Hi', text_end: false },
      { stream_id: 'utt-1-1', text: '', text_end: true },
    ]);
    expect(frames('tts.connect_failed')).toEqual([]);
  });

  it('a start that fails with text waiting retries at once: that text is the first translation (choice 6)', async () => {
    const { speech, sockets, opening, frames, degraded } = create();
    speech.speak(2, 'Hi.', [0, 3], 'en');
    sockets.last().drop();
    await opening;
    expect(frames('tts.connect_failed')).toHaveLength(1);
    expect(degraded()).toEqual([]);
    expect(sockets.all).toHaveLength(2);
    sockets.last().open();
    await flush();
    expect(sockets.last().sentJson<Json>()[1]).toEqual({ stream_id: 'utt-1-1', text: 'Hi.', text_end: false });
    expect(degraded()).toEqual([]);
  });

  it('a start that fails with only an utterance end waiting opens nothing more: no text needs speaking', async () => {
    const { speech, sockets, opening, frames, degraded } = create();
    speech.endUtterance();
    sockets.last().drop();
    await opening;
    await flush();
    expect(frames('tts.connect_failed')).toHaveLength(1);
    expect(sockets.all).toHaveLength(1);
    expect(degraded()).toEqual([]);
  });

  it('an unreadable TTS frame goes to the Logs only, once per episode (choice 7)', async () => {
    const { speech, tts, kinds, frames } = await setup();
    tts().receive('{bad');
    tts().receive('{bad');
    const first = frames('tts.unreadable');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ direction: 'in', type: 'tts.unreadable' });
    expect(typeof payloadOf(first[0]).message).toBe('string');
    speech.speak(2, 'Hi.', [0, 3], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    tts().receive('{bad');
    expect(frames('tts.unreadable')).toHaveLength(2);
    expect(kinds('degraded')).toEqual([]);
  });

  it('a new socket starts a new unreadable episode', async () => {
    const { speech, tts, sockets, frames } = await setup();
    tts().receive('{bad');
    expect(frames('tts.unreadable')).toHaveLength(1);
    tts().drop();
    await flush();
    speech.speak(2, 'Hi.', [0, 3], 'en');
    sockets.last().open();
    await flush();
    // No audio between: the fresh socket's first bad frame is still logged.
    sockets.last().receive('{bad');
    expect(frames('tts.unreadable')).toHaveLength(2);
  });

  it("logs the utterance's text at its end, never the audio", async () => {
    const { speech, tts, frames } = await setup();
    speech.speak(2, 'Hi', [0, 2], 'en');
    speech.speak(2, ' there.', [2, 9], 'en');
    expect(frames('tts.speak')).toEqual([]);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    speech.endUtterance();
    expect(frames('tts.speak')).toEqual([{ direction: 'out', type: 'tts.speak', payload: { text: 'Hi there.' } }]);
    const audio = frames('tts.audio');
    expect(audio).toHaveLength(1);
    for (const frame of audio) expect(frame.payload).toEqual({ bytes: expect.any(Number) });
    expect(audio[0].payload).toEqual({ bytes: 4800 });
    // An end with nothing new spoken logs nothing more.
    speech.endUtterance();
    expect(frames('tts.speak')).toHaveLength(1);
  });

  it('close ends the stream still speaking with text_end, says so, and stops everything: nothing after it (Stage 2 session end, ruling 2 (ii))', async () => {
    const { speech, tts, sockets, log, clock } = await setup();
    speech.speak(2, 'and so', [0, 6], 'en');
    const socket = tts();
    const n = log.length;
    speech.close();
    expect(socket.sentJson<Json>().slice(-1)).toEqual([{ stream_id: 'utt-1-1', text: '', text_end: true }]);
    expect(log.slice(n)).toEqual([{ kind: 'frame', payload: { direction: 'out', type: 'tts.end', payload: { streamId: 'utt-1-1' } } }]);
    expect(socket.closedByClient).not.toBeNull();
    const ended = log.length;
    await flush();
    clock.advance(60_000);
    await flush();
    expect(log.length).toBe(ended);
    speech.speak(4, 'More.', [0, 5], 'en');
    speech.endUtterance();
    await flush();
    expect(log.length).toBe(ended);
    expect(sockets.all).toHaveLength(1);
  });

  it('close while its TTS socket is CLOSING (a server close in flight) sends no text_end and frames no tts.end (Stage 2 session end, choice 4)', async () => {
    const { speech, tts, frames } = await setup();
    speech.speak(2, 'and so', [0, 6], 'en');
    const socket = tts();
    const sentBefore = socket.sent.length;
    socket.serverClose(); // CLOSING until the queued microtask fires close
    speech.close();
    expect(socket.sent).toHaveLength(sentBefore);
    expect(frames('tts.end')).toEqual([]);
  });

  it('close with no stream speaking sends no text_end and says nothing', async () => {
    const { speech, tts, log } = await setup();
    speech.speak(2, 'Done.', [0, 5], 'en');
    speech.endUtterance();
    const socket = tts();
    const sent = socket.sent.length;
    const n = log.length;
    speech.close();
    expect(socket.sent).toHaveLength(sent);
    expect(log.length).toBe(n);
  });

  it('sends the leg\'s voice, speed and key, and a client reference only when there is one', async () => {
    const leased = await setup({ region: 'eu', voice: 'Maya', speed: 1.2, clientReferenceId: 'ref-1' });
    expect(leased.tts().url).toBe('wss://tts-rt.eu.soniox.com/tts-websocket');
    // The key rides in the handshake, never in a stream's config.
    expect(leased.tts().protocols).toEqual(['soniox-api-key', 'k']);
    leased.speech.speak(2, 'Hi.', [0, 3], 'en');
    expect(leased.tts().sentJson<Json>()[0]).toMatchObject({
      voice: 'Maya', speed: 1.2, model: 'tts-rt-v2', client_reference_id: 'ref-1', sample_rate: 24000,
    });
    expect(leased.tts().sentJson<Json>()[0]).not.toHaveProperty('api_key');
    const own = await setup();
    own.speech.speak(2, 'Hi.', [0, 3], 'en');
    const config = own.tts().sentJson<Json>()[0];
    expect(own.tts().protocols).toEqual(['soniox-api-key', 'k']);
    expect(config).toMatchObject({ voice: 'Adrian', model: 'tts-rt-v2' });
    expect(config).not.toHaveProperty('client_reference_id');
    // Speed 1 is the server's default: not sent.
    expect(config).not.toHaveProperty('speed');
  });

  it("close during the start's own connect closes that socket, and says nothing — not even tts.connect_failed", async () => {
    const { speech, sockets, opening, log, clock } = create();
    const starting = sockets.last();
    expect(starting.readyState).toBe(starting.CONNECTING);
    speech.close();
    expect(starting.closedByClient).not.toBeNull();
    await opening;
    await flush();
    clock.advance(60_000);
    await flush();
    expect(log).toEqual([]);
    expect(sockets.all).toHaveLength(1);
  });

  it('close while a reconnect is opening closes the new socket, and nothing follows', async () => {
    const { speech, tts, sockets, log, clock } = await setup();
    tts().drop();
    await flush();
    speech.speak(4, 'Again.', [0, 6], 'en');
    const reconnecting = sockets.last();
    expect(reconnecting.readyState).toBe(reconnecting.CONNECTING);
    const n = log.length;
    speech.close();
    expect(reconnecting.closedByClient).not.toBeNull();
    await flush();
    clock.advance(60_000);
    await flush();
    expect(log.length).toBe(n);
    expect(sockets.last()).toBe(reconnecting);
  });
});

describe('LegSpeech recycled after its leg reconnects (spec 2026-11-05 reconnect)', () => {
  const spoken = (s: ReturnType<typeof fakeSockets>['all'][number]) => s.sentJson<Json>().map((m) => m.text).filter((t) => !!t);

  it('recycle lets the socket go — half-open, it still reads as open — and the next text opens a fresh one and goes there; nothing is degraded', async () => {
    const { speech, tts, sockets, degraded, frames } = await setup();
    const dead = tts();
    speech.speak(1, 'Hello.', [0, 6], 'en');
    expect(dead.sentJson<Json>().some((m) => m.text === 'Hello.')).toBe(true);
    speech.recycle();
    expect(dead.closedByClient).not.toBeNull();
    expect(frames('tts.recycle')).toHaveLength(1);
    // Nothing opens until there is text to speak.
    expect(sockets.all).toHaveLength(1);
    speech.speak(2, 'Again.', [0, 6], 'en');
    expect(sockets.all).toHaveLength(2);
    sockets.last().open();
    await flush();
    const sent = sockets.last().sentJson<Json>();
    expect(sent[0]).toMatchObject({ stream_id: 'utt-1-1', language: 'en' });
    expect(sent[1]).toEqual({ stream_id: 'utt-1-1', text: 'Again.', text_end: false });
    // What went out on the dead socket is not sent again.
    expect(sent.some((m) => m.text === 'Hello.')).toBe(false);
    expect(degraded()).toEqual([]);
    expect(frames('tts.degraded')).toEqual([]);
  });

  it('the dead socket is heard no more: a late frame from it reaches nothing', async () => {
    const { speech, tts, kinds } = await setup();
    const dead = tts();
    speech.speak(1, 'Hello.', [0, 6], 'en');
    speech.recycle();
    dead.onmessage?.call(dead, new MessageEvent('message', { data: JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }) }));
    dead.onmessage?.call(dead, new MessageEvent('message', { data: JSON.stringify({ stream_id: 'utt-1-1', terminated: true }) }));
    expect(kinds('audio')).toEqual([]);
    expect(kinds('speechRanges')).toEqual([]);
  });

  it('recycle while a socket is opening closes it without a word, and the text that waited goes on a fresh one at once', async () => {
    const { speech, tts, sockets, degraded, frames } = await setup();
    tts().drop();
    await flush();
    speech.speak(4, 'Again.', [0, 6], 'en');
    const opening = sockets.last();
    expect(opening.readyState).toBe(opening.CONNECTING);
    speech.recycle();
    expect(opening.closedByClient).not.toBeNull();
    await flush();
    expect(sockets.all).toHaveLength(3);
    sockets.last().open();
    await flush();
    expect(sockets.last().sentJson<Json>()[1]).toEqual({ stream_id: 'utt-1-1', text: 'Again.', text_end: false });
    expect(degraded()).toEqual([]);
    expect(frames('tts.connect_failed')).toEqual([]);
  });

  it('recycle as a socket opens, before its open is read, lets it go too: what waited goes on a fresh one', async () => {
    const { speech, tts, sockets, degraded } = await setup();
    tts().drop();
    await flush();
    speech.speak(4, 'Again.', [0, 6], 'en');
    const opened = sockets.last();
    opened.open();
    speech.recycle();
    await flush();
    expect(opened.closedByClient).not.toBeNull();
    expect(spoken(opened)).toEqual([]);
    expect(sockets.all).toHaveLength(3);
    sockets.last().open();
    await flush();
    expect(spoken(sockets.last())).toEqual(['Again.']);
    expect(degraded()).toEqual([]);
  });

  it("recycle with no socket — the start's failed to open — does nothing", async () => {
    const { speech, sockets, opening, log } = create();
    sockets.last().drop();
    await opening;
    const n = log.length;
    speech.recycle();
    await flush();
    expect(sockets.all).toHaveLength(1);
    expect(log.length).toBe(n);
  });

  it('recycle after close does nothing', async () => {
    const { speech, sockets, log } = await setup();
    speech.close();
    const n = log.length;
    speech.recycle();
    speech.speak(1, 'Hello.', [0, 6], 'en');
    await flush();
    expect(sockets.all).toHaveLength(1);
    expect(log.length).toBe(n);
  });
});

describe('LegSpeech switched off and on mid-run (Translation I hear, #595)', () => {
  /** The text frames sent to synthesis, in order. */
  const texts = (sent: Json[]) => sent.filter((m) => typeof m.text === 'string' && m.text !== '').map((m) => m.text);

  it('off ends the live segment, and nothing it still says reaches the leg', async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(1, 'Hello', [0, 5], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    speech.setOn(false);
    expect(tts().sentJson<Json>()).toContainEqual({ stream_id: 'utt-1-1', text: '', text_end: true });
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(kinds('audio')).toHaveLength(1);
    expect((kinds('audio')[0].payload as { range?: unknown }).range).toEqual([0, 1]);
    // The dropped segment is closed out over the chunk that did play, so its row stops being lit.
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([{ ref: 1, ranges: [{ index: 0, range: [0, 5] }] }]);
  });

  it('off closes the dropped segment out over the text its chunks were placed in, past a surrogate pair', async () => {
    const { speech, tts, kinds } = await setup();
    speech.speak(1, 'a😀', [0, 3], 'en');
    speech.speak(1, 'b', [3, 4], 'en');
    // Equal chunks put the proportional boundary at 2, between the emoji's two halves.
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(1) }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(1) }));
    speech.setOn(false);
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(kinds('speechRanges').map((e) => e.payload)).toEqual([{ ref: 1, ranges: [{ index: 0, range: [0, 3] }, { index: 1, range: [3, 4] }] }]);
  });

  it('off sends no translation to synthesis, on the same socket', async () => {
    const { speech, tts, sockets } = await setup();
    speech.setOn(false);
    speech.speak(1, 'Hello. ', [0, 7], 'en');
    speech.endUtterance();
    expect(tts().sentJson<Json>()).toEqual([]);
    expect(sockets.all).toHaveLength(1);
  });

  it('off drops what waited on a reconnect: the new socket is sent nothing', async () => {
    const { speech, tts, sockets } = await setup();
    tts().drop();
    await flush();
    speech.speak(1, 'Again.', [0, 6], 'en');
    speech.setOn(false);
    sockets.last().open();
    await flush();
    expect(sockets.last().sentJson<Json>()).toEqual([]);
  });

  it('on resumes at the next sentence: the rest of the sentence being said is skipped', async () => {
    const { speech, tts } = await setup();
    speech.setOn(false);
    speech.speak(1, 'I went ', [0, 7], 'en');
    speech.setOn(true);
    speech.speak(1, 'home. ', [7, 13], 'en');
    speech.speak(1, 'Then ', [13, 18], 'en');
    expect(texts(tts().sentJson<Json>())).toEqual(['Then ']);
  });

  it('on between two sentences speaks the next chunk', async () => {
    const { speech, tts } = await setup();
    speech.setOn(false);
    speech.speak(1, 'Done. ', [0, 6], 'en');
    speech.setOn(true);
    speech.speak(1, 'Next ', [6, 11], 'en');
    expect(texts(tts().sentJson<Json>())).toEqual(['Next ']);
  });

  it('on speaks a new translation at once, whatever the last one left open', async () => {
    const { speech, tts } = await setup();
    speech.setOn(false);
    speech.speak(1, 'I went ', [0, 7], 'en');
    speech.setOn(true);
    speech.speak(2, 'Hello', [0, 5], 'en');
    expect(texts(tts().sentJson<Json>())).toEqual(['Hello']);
  });

  it('on after an utterance ended speaks the next chunk', async () => {
    const { speech, tts } = await setup();
    speech.setOn(false);
    speech.speak(1, 'I went ', [0, 7], 'en');
    speech.endUtterance();
    speech.setOn(true);
    speech.speak(1, 'later', [7, 12], 'en');
    expect(texts(tts().sentJson<Json>())).toEqual(['later']);
  });

  it('says each switch in the Logs', async () => {
    const { speech, frames } = await setup();
    speech.setOn(false);
    speech.setOn(false);
    speech.setOn(true);
    expect(frames('tts.speech').map((f) => [f.direction, payloadOf(f)])).toEqual([['out', { on: false }], ['out', { on: true }]]);
  });
});

describe("LegSpeech says when its connection first opens (a voice-only lease's start)", () => {
  it('once the socket opens, and never before', async () => {
    const opened = vi.fn();
    const { sockets, opening } = create({ opened });
    await flush();
    expect(opened).not.toHaveBeenCalled();
    sockets.last().open();
    await opening;
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('once in all: a reconnect after a drop, or a recycle, is the same voice on the same key', async () => {
    const opened = vi.fn();
    const { speech, sockets, tts } = await setup({ opened });
    tts().serverClose(1006);
    speech.speak(2, 'Hello.', [0, 6], 'en');
    await flush();
    sockets.last().open();
    await flush();
    expect(sockets.all).toHaveLength(2);
    speech.recycle();
    speech.speak(3, 'Again.', [0, 6], 'en');
    await flush();
    sockets.last().open();
    await flush();
    expect(sockets.all).toHaveLength(3);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("a start whose socket fails says nothing; the socket the first text opens is the first to open", async () => {
    const opened = vi.fn();
    const { speech, sockets, opening } = create({ opened });
    sockets.last().drop();
    await opening;
    expect(opened).not.toHaveBeenCalled();
    speech.speak(2, 'Hello.', [0, 6], 'en');
    await flush();
    sockets.last().open();
    await flush();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('a voice closed while its socket opens says nothing', async () => {
    const opened = vi.fn();
    const { speech, opening } = create({ opened });
    speech.close();
    await opening;
    await flush();
    expect(opened).not.toHaveBeenCalled();
  });
});

describe('LegSpeech — each stream opens at the speed pacing gives (auto speed, design §6.5)', () => {
  const opened = (tts: { sentJson<T>(): T[] }) => tts.sentJson<Json>().filter((m) => m.model);
  type Ask = Parameters<NonNullable<LegSpeechOptions['pacing']>['speedFor']>[0];

  it('without pacing every stream opens at the user’s speed', async () => {
    const { speech, tts } = await setup({ speed: 1.2 });
    speech.speak(1, 'One. ', [0, 5], 'en');
    expect(opened(tts())[0].speed).toBe(1.2);
  });

  it('asks pacing at each new stream for its ref, voice and the user’s speed within 0.7..1.3, and sends the answer', async () => {
    const asked: Ask[] = [];
    const answers = [1.3, 1];
    const { speech, tts } = await setup({ speed: 1.2, pacing: { speedFor: (o) => { asked.push(o); return answers.shift()!; } } });
    speech.speak(3, 'One. ', [0, 5], 'en');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    speech.speak(5, 'Two. ', [0, 5], 'en');
    expect(asked).toEqual([
      { voice: 'speaker', leg: 'speaker', ref: 3, speed: 1.2, min: 0.7, max: 1.3 },
      { voice: 'speaker', leg: 'speaker', ref: 5, speed: 1.2, min: 0.7, max: 1.3 },
    ]);
    const sent = opened(tts());
    expect(sent[0].speed).toBe(1.3);
    expect(sent[1]).not.toHaveProperty('speed');
  });

  it('a row read for another leg is asked on its home leg, the reading voice named as the voice', async () => {
    const asked: Ask[] = [];
    const { speech, tts } = await setup({ leg: 'participant', pacing: { speedFor: (o) => { asked.push(o); return o.speed; } } });
    speech.speak(7, 'Hola. ', [0, 6], 'es', recordEvents().events, 'speaker');
    tts().receive(terminated('utt-1-1'));
    speech.speak(8, 'Adiós. ', [0, 7], 'es');
    expect(asked.map((o) => [o.voice, o.leg, o.ref])).toEqual([['participant', 'speaker', 7], ['participant', 'participant', 8]]);
  });

  it('a recycled socket keeps asking: the next stream, on the fresh socket, opens at the new answer', async () => {
    let answer = 1.1;
    const { speech, sockets } = await setup({ speed: 1, pacing: { speedFor: () => answer } });
    speech.speak(1, 'Hello. ', [0, 7], 'en');
    speech.recycle();
    answer = 1.3;
    speech.speak(2, 'Again. ', [0, 7], 'en');
    sockets.last().open();
    await flush();
    expect(opened(sockets.last())[0].speed).toBe(1.3);
  });

  it('a pacing that throws, or answers a non-number, costs only the speed-up: the stream opens at the user’s speed, and the Logs say so once', async () => {
    let mode: 'throw' | 'nan' = 'throw';
    const { speech, tts, frames } = await setup({ speed: 1.2, pacing: { speedFor: () => { if (mode === 'throw') throw new Error('boom'); return Number.NaN; } } });
    speech.speak(1, 'One. ', [0, 5], 'en');
    tts().receive(terminated('utt-1-1'));
    mode = 'nan';
    speech.speak(2, 'Two. ', [0, 5], 'en');
    expect(opened(tts()).map((m) => m.speed)).toEqual([1.2, 1.2]);
    // Said once in the Logs, whatever the cause: the first.
    expect(frames('tts.pacing_failed').map((f) => payloadOf(f).message)).toEqual([expect.stringContaining('boom')]);
  });

  it('delivers tts_segment_lost for each distinct ref on consecutive 408s without intervening audio, keeping frame logging deduplicated', async () => {
    const { speech, tts, degraded, frames, log } = await setup();
    speech.speak(2, 'First.', [0, 6], 'en');
    speech.speak(4, 'Second.', [0, 7], 'en'); // different ref, next segment queued behind utt-1-1
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', error_code: 408, error_message: 'Request timeout' }));
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    // Stream flushes and starts utt-1-2 for ref 4, which is killed before producing any audio.
    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', error_code: 408, error_message: 'Request timeout' }));

    expect(degraded()).toEqual(['tts_segment_lost', 'tts_segment_lost']);
    const refs = log.flatMap((e) => (e.kind === 'degraded' ? [(e.payload as { ref?: number }).ref] : []));
    expect(refs).toEqual([2, 4]);
    expect(frames('tts.degraded')).toHaveLength(1); // episode-level wire log stays deduplicated
  });

  it('emits speechEnded for a row only after all of its segments have ended following endUtterance, never after close()', async () => {
    const { speech, tts, kinds } = await setup();
    const ended = () => kinds('speechEnded').map((e) => e.payload);
    speech.speak(2, 'First sentence.', [0, 15], 'en');
    speech.speak(2, ' Second sentence.', [15, 32], 'en');
    speech.endUtterance(2);

    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', terminated: true }));
    expect(ended()).toEqual([]); // segment 2 of ref 2 still open/queued

    tts().receive(JSON.stringify({ stream_id: 'utt-1-2', terminated: true }));
    expect(ended()).toEqual([{ ref: 2 }]); // emitted once, after all ref 2 segments

    speech.speak(6, 'Never spoken.', [0, 13], 'en');
    speech.close();
    expect(ended()).toEqual([{ ref: 2 }]); // intentional close emits no row-end events
  });

  it('tags a recoverable socket-drop tts_stopped with lostRefs of in-flight refs and reconnects on the next speak', async () => {
    const { speech, tts, sockets, log } = await setup();
    speech.speak(7, 'Active words.', [0, 12], 'en');
    tts().drop(); // unexpected socket close mid-utterance
    await flush();

    const stopped = log.filter((e) => e.kind === 'degraded').map((e) => e.payload as { code: string; lostRefs?: number[]; terminal?: boolean });
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ code: 'tts_stopped', lostRefs: [7] });
    expect(stopped[0].terminal).toBeUndefined(); // recoverable, never terminal

    speech.speak(9, 'Fresh words.', [0, 11], 'en');
    expect(sockets.all).toHaveLength(2); // next speak opened a fresh socket
  });
});

describe('LegSpeech round-4 row completion and home routing', () => {
  it('recycle emits speechEnded once per discarded ended row without any degraded event', async () => {
    const { speech, tts, kinds, degraded } = await setup();
    speech.speak(2, 'First row.', [0, 10], 'en');
    speech.endUtterance(2); // queued or active end marker on the live stream
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(1200) })); // some PCM arrives before recycle
    speech.recycle();

    expect(kinds('speechEnded').map((e) => e.payload)).toEqual([{ ref: 2 }]);
    expect(degraded()).toEqual([]); // deliberate recycle says nothing to the user
    speech.close();
  });

  it('routes speechEnded of a foreign row through its home events on immediate and stream-ended paths, keeping homes until then', async () => {
    const { speech, tts } = await setup();
    const home = recordEvents();
    speech.speak(7, 'Hola mundo.', [0, 10], 'es', home.events, 'speaker');
    tts().receive(JSON.stringify({ stream_id: 'utt-1-1', audio: b64(2400) }));
    speech.endUtterance(7);
    tts().receive(terminated('utt-1-1'));

    // Audio, ranges and speechEnded all reached the foreign home's events (none leaked as own-leg speechEnded without home).
    expect(home.log.filter((e) => e.kind === 'speechEnded').map((e) => e.payload)).toEqual([{ ref: 7 }]);

    // Immediate completion path when speech is switched off: still routed to home.
    const home2 = recordEvents();
    speech.speak(9, 'Otra.', [0, 5], 'es', home2.events, 'speaker');
    speech.setOn(false);
    speech.endUtterance(9);
    expect(home2.log.filter((e) => e.kind === 'speechEnded').map((e) => e.payload)).toEqual([{ ref: 9 }]);
    speech.close();
  });

  it('emits speechEnded on recycle for a pending end marker with no pending text when a connect is let go', async () => {
    const made = create(); // connect still pending (fake socket not opened)
    made.speech.endUtterance(4); // lands in LegSpeech.pending with no text op
    made.speech.recycle(); // lets go of the connect and drops that orphaned end marker
    await flush();
    expect(made.kinds('speechEnded').map((e) => e.payload)).toEqual([{ ref: 4 }]);
    expect(made.degraded()).toEqual([]); // silent recycle, no degradation reported
    made.speech.close();
  });

  it("a socket drop ends another leg's row once, on that leg, and never names it lost on this one", async () => {
    const { speech, tts, kinds, log } = await setup();
    const home = recordEvents();
    speech.speak(7, 'Hola', [0, 4], 'es', home.events, 'speaker');
    speech.endUtterance(7);
    tts().drop();
    await flush();
    expect(home.log.filter((e) => e.kind === 'speechEnded').map((e) => e.payload)).toEqual([{ ref: 7 }]);
    expect(kinds('speechEnded')).toEqual([]);
    const stopped = log.filter((e) => e.kind === 'degraded').map((e) => e.payload as { code: string; lostRefs?: number[] });
    expect(stopped).toMatchObject([{ code: 'tts_stopped', lostRefs: [] }]);
  });
});
