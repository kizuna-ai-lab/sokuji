/**
 * Gemini Transcribe's handover before Gemini's 10-minute session cap, and on
 * a `goAway`: a spare connection opened alongside the one in use, the switch
 * at a gap between segments (forced at 9:45, or ahead of the server's time),
 * the old connection retired with its last words, and none of it a reconnect
 * the run hears of. On `FakeSocket` and a virtual clock: no network, no fake
 * timers.
 */
import { describe, it, expect } from 'vitest';
import { checkConformance } from '../../lib/contract/conformance';
import { flush } from '../../lib/contract/testing/drive';
import { FakeSocket } from '../../lib/contract/testing/fakeSocket';
import { FORCE_AT_MS, GO_AWAY_MARGIN_MS, HANDOVER_AT_MS, RETIRE_MS, SPARE_RETRY_MS, SPARE_SETUP_MS } from './adapter';
import { SETUP_TIMEOUT_MS } from './connection';
import { FINAL_STALL_MS } from './segments';
import { AUTO_CTX, HANDOVER_TIMERS, liveTranscribe, SERVER } from './testing';
import { ACTIVITY_END, ACTIVITY_START, AUDIO_STREAM_END, audioFrame, setupFrame } from './wire';

const MANUAL = { ...AUTO_CTX, turns: 'manual' as const };
const chunk = (fill: number, samples = 2_400) => new Int16Array(samples).fill(fill);
const last = <T>(xs: readonly T[]): T => xs[xs.length - 1];
const BEGIN = { phase: 'begin', cause: 'cap' };
const SWITCH = { phase: 'switch', cause: 'cap' };
const FORCED = { phase: 'switch', cause: 'cap', forced: true };
const RETIRED = { phase: 'retired', cause: 'cap' };
const RETRY = { phase: 'begin', cause: 'cap', retry: true };

type Live = Awaited<ReturnType<typeof liveTranscribe>>;

/** A socket opens and answers its setup. */
async function answer(socket: FakeSocket): Promise<void> {
  socket.open();
  socket.receive(SERVER.setupComplete());
  await flush();
}

/** The log's content as `[kind, payload]` pairs. */
const content = (h: Live) => h.content().map((e) => [e.kind, e.payload]);

/** The run hears nothing of a handover: segments only, no reconnect, notice, degradation or failure. */
function unannounced(h: Live): void {
  expect(h.content().filter((e) => !e.kind.startsWith('segment'))).toEqual([]);
}

/** Live, with a segment open on the first connection and a spare set up alongside at 9:00, waiting for it to close. */
async function waiting() {
  const h = await liveTranscribe();
  const old = h.socket();
  old.receive(SERVER.interim('Ask not'));
  h.clock.advance(HANDOVER_AT_MS);
  const spare = h.socket();
  await answer(spare);
  expect(h.frames('session.handover')).toEqual([BEGIN]);
  return { h, old, spare };
}

describe('the Gemini Transcribe handover: its times', () => {
  it('begins at 9:00, is forced at 9:45, retires within 5 s, forces 5 s before a goAway\'s time is up, and retries a failed spare 3 s on when 5 s are left for its setup', () => {
    expect(HANDOVER_AT_MS).toBe(540_000);
    expect(FORCE_AT_MS).toBe(585_000);
    expect(RETIRE_MS).toBe(5_000);
    expect(GO_AWAY_MARGIN_MS).toBe(5_000);
    expect(SPARE_RETRY_MS).toBe(3_000);
    expect(SPARE_SETUP_MS).toBe(5_000);
  });
});

describe('the Gemini Transcribe handover at the session cap', () => {
  it(`at 9:00 with nothing open a spare opens alongside; once set up it takes over at once: new audio goes to it, the old gets audioStreamEnd and, nothing more arriving, closes ${RETIRE_MS / 1000} s on`, async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    old.receive(SERVER.final('One.'));
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    h.clock.advance(HANDOVER_AT_MS - 1);
    expect(h.sockets.all).toHaveLength(1);
    h.clock.advance(1);
    expect(h.sockets.all).toHaveLength(2);
    const spare = h.socket();
    expect(spare.url).toBe(old.url);
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    // While the spare opens, the audio still goes to the connection in use.
    const before = chunk(1);
    h.session.appendAudio(before);
    await answer(spare);
    expect(spare.sent).toEqual([setupFrame(h.config)]);
    expect(old.sent).toEqual([setupFrame(h.config), audioFrame(before), AUDIO_STREAM_END]);
    // It waits for what it may still say about the audio it had.
    expect(old.closedByClient).toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    expect(h.frames('realtime_input.audio_stream_end')).toHaveLength(1);
    // No backlog at a handover: the spare's first audio is the first chunk after the switch.
    const after = chunk(2);
    h.session.appendAudio(after);
    expect(spare.sent).toEqual([setupFrame(h.config), audioFrame(after)]);
    expect(old.sent).toHaveLength(3);
    spare.receive(SERVER.interim('Two'));
    spare.receive(SERVER.final('Two.'));
    expect(h.of('segmentOpened').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(h.of('segmentClosed').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    h.clock.advance(RETIRE_MS - 1);
    expect(old.closedByClient).toBeNull();
    h.clock.advance(1);
    expect(old.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH, RETIRED]);
    expect(old.sent).toHaveLength(3);
    // The new connection keeps its own two.
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it("the new connection's own times count from its setup's answer, not from the switch", async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.clock.advance(HANDOVER_AT_MS);
    const second = h.socket();
    second.open();
    h.clock.advance(2_000);
    second.receive(SERVER.setupComplete());
    await flush();
    const answeredAt = h.clock.now();
    // The switch waits 3 s for the open segment's final.
    h.clock.advance(3_000);
    h.sockets.all[0].receive(SERVER.final('Hello.'));
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    h.clock.advance(answeredAt + HANDOVER_AT_MS - 1 - h.clock.now());
    expect(h.sockets.all).toHaveLength(2);
    h.clock.advance(1);
    expect(h.sockets.all).toHaveLength(3);
    const third = h.socket();
    await answer(third);
    expect(last(second.sent)).toBe(AUDIO_STREAM_END);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH, RETIRED, BEGIN, SWITCH]);
    unannounced(h);
  });

  it("at 9:00 mid-segment the switch waits for that segment's final, the audio going to the old connection meanwhile, then happens", async () => {
    const { h, old, spare } = await waiting();
    const meanwhile = chunk(1);
    h.session.appendAudio(meanwhile);
    expect(old.sent).toEqual([setupFrame(h.config), audioFrame(meanwhile)]);
    expect(spare.sent).toEqual([setupFrame(h.config)]);
    old.receive(SERVER.interim('Ask not what'));
    old.receive(SERVER.final('Ask not what your country can do.'));
    expect(old.sent).toEqual([setupFrame(h.config), audioFrame(meanwhile), AUDIO_STREAM_END]);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    const next = chunk(2);
    h.session.appendAudio(next);
    expect(spare.sent).toEqual([setupFrame(h.config), audioFrame(next)]);
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Ask not' }],
      ['segmentText', { ref: 0, text: 'Ask not what' }],
      ['segmentText', { ref: 0, text: 'Ask not what your country can do.' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    h.clock.advance(RETIRE_MS);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH, RETIRED]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
    unannounced(h);
  });

  it('a segment the stall timer closes lets the switch happen', async () => {
    const { h, old } = await waiting();
    old.receive(SERVER.activity('ACTIVITY_END'));
    h.clock.advance(FINAL_STALL_MS - 1);
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    h.clock.advance(1);
    expect(h.of('segmentClosed').map((e) => e.payload)).toEqual([{ ref: 0 }]);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    expect(last(old.sent)).toBe(AUDIO_STREAM_END);
    h.clock.advance(RETIRE_MS);
    expect(old.closedByClient).not.toBeNull();
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
  });

  it("with no final by 9:45 the switch is forced; the old connection's late interim and final still reach its own segment while the new one's first is open", async () => {
    const { h, old, spare } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS - 1);
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    h.clock.advance(1);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    expect(old.sent).toEqual([setupFrame(h.config), AUDIO_STREAM_END]);
    // Retiring: its segment is still open.
    expect(old.closedByClient).toBeNull();
    const pcm = chunk(1);
    h.session.appendAudio(pcm);
    expect(spare.sent).toEqual([setupFrame(h.config), audioFrame(pcm)]);
    expect(old.sent).toHaveLength(2);
    old.receive(SERVER.interim('Ask not what'));
    spare.receive(SERVER.interim('your country'));
    old.receive(SERVER.final('Ask not what.'));
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    spare.receive(SERVER.final('Your country can do.'));
    // Two open at once, refs 0 and 1, each closed by its own connection's final.
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Ask not' }],
      ['segmentText', { ref: 0, text: 'Ask not what' }],
      ['segmentOpened', { ref: 1, side: 'source' }],
      ['segmentText', { ref: 1, text: 'your country' }],
      ['segmentText', { ref: 0, text: 'Ask not what.' }],
      ['segmentClosed', { ref: 0 }],
      ['segmentText', { ref: 1, text: 'Your country can do.' }],
      ['segmentClosed', { ref: 1 }],
    ]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
    unannounced(h);
  });

  it(`a forced switch whose old segment gets no final closes it with its shown text after ${RETIRE_MS / 1000} s, and the old socket with it`, async () => {
    const { h, old } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    h.clock.advance(RETIRE_MS - 1);
    expect(old.closedByClient).toBeNull();
    expect(h.of('segmentClosed')).toEqual([]);
    h.clock.advance(1);
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Ask not' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it("the retiring socket closed by the server is no drop: its open segment closes as it stands", async () => {
    const { h, old } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    old.serverClose(1011, 'Deadline expired.');
    await flush();
    expect(h.of('segmentClosed').map((e) => e.payload)).toEqual([{ ref: 0 }]);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    expect(h.frames('session.closed')).toEqual([]);
    expect(h.sockets.all).toHaveLength(2);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
  });

  it("speech begun before the switch, its first interim not yet come: the old connection's late interim opens its own segment, and its final closes it and the old socket", async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    old.receive(SERVER.activity('ACTIVITY_START'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    old.receive(SERVER.interim('Ask'));
    old.receive(SERVER.final('Ask not.'));
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH, RETIRED]);
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Ask' }],
      ['segmentText', { ref: 0, text: 'Ask not.' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
  });
});

describe('the Gemini Transcribe handover: a final that leaves a stretch open', () => {
  /** The refs opened and not closed. */
  const openRefs = (h: Live) => {
    const closed = new Set(h.of('segmentClosed').map((e) => e.payload.ref));
    return h.of('segmentOpened').map((e) => e.payload.ref).filter((ref) => !closed.has(ref));
  };

  /** Two stretches shown on the first connection, then a spare set up alongside at 9:00, waiting for the segment to close. */
  async function twoStretches() {
    const h = await liveTranscribe();
    const old = h.socket();
    old.receive(SERVER.interim('We publish on Wednesday.'));
    old.receive(SERVER.activity('ACTIVITY_END'));
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('Agreed. I will update the notes'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    return { h, old, spare };
  }

  /** Forced at 9:45 with both stretches open; then the old connection's final for the first, which leaves the second open. */
  async function forcedThenFirstFinal(o: { secondEnded?: boolean } = {}) {
    const { h, old, spare } = await twoStretches();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    if (o.secondEnded) old.receive(SERVER.activity('ACTIVITY_END'));
    old.receive(SERVER.final('We publish on Wednesday.'));
    expect(content(h).slice(-4)).toEqual([
      ['segmentText', { ref: 0, text: 'We publish on Wednesday.' }],
      ['segmentClosed', { ref: 0 }],
      ['segmentOpened', { ref: 1, side: 'source' }],
      ['segmentText', { ref: 1, text: 'Agreed. I will update the notes' }],
    ]);
    // The stretch left open is the retiring connection's open segment: it still waits for it.
    expect(old.closedByClient).toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    expect(openRefs(h)).toEqual([1]);
    return { h, old, spare };
  }

  it("on a forced switch, the retiring connection waits for the stretch left open: its own final closes it, then the old socket", async () => {
    const { h, old } = await forcedThenFirstFinal();
    old.receive(SERVER.final('Agreed. I will update the notes in Japanese.'));
    expect(content(h).slice(-2)).toEqual([
      ['segmentText', { ref: 1, text: 'Agreed. I will update the notes in Japanese.' }],
      ['segmentClosed', { ref: 1 }],
    ]);
    expect(openRefs(h)).toEqual([]);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
  });

  it(`with no final for the stretch left open, it closes as it stands ${RETIRE_MS / 1000} s after the switch, and the old socket with it`, async () => {
    const { h, old } = await forcedThenFirstFinal();
    h.clock.advance(RETIRE_MS - 1);
    expect(openRefs(h)).toEqual([1]);
    expect(old.closedByClient).toBeNull();
    h.clock.advance(1);
    expect(content(h).slice(-1)).toEqual([['segmentClosed', { ref: 1 }]]);
    expect(openRefs(h)).toEqual([]);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
  });

  it('with its speech ended and no final, the stretch left open closes by its stall, earlier than that, and the old socket with it', async () => {
    const { h, old } = await forcedThenFirstFinal({ secondEnded: true });
    h.clock.advance(FINAL_STALL_MS - 1);
    expect(openRefs(h)).toEqual([1]);
    h.clock.advance(1);
    expect(content(h).slice(-1)).toEqual([['segmentClosed', { ref: 1 }]]);
    expect(openRefs(h)).toEqual([]);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
  });

  it('stop() while the retiring connection waits for the stretch left open closes every socket before it returns, leaves no timer, and says nothing more', async () => {
    const { h, old, spare } = await forcedThenFirstFinal({ secondEnded: true });
    expect(h.timers()).toBe(HANDOVER_TIMERS + 2);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(old.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(spare.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.timers()).toBe(0);
    await stopping;
    await flush();
    h.clock.advance(RETIRE_MS + FINAL_STALL_MS);
    expect(h.log).toHaveLength(n);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('a handover waiting for a gap does not switch at a close that leaves a stretch open; it switches when that stretch closes', async () => {
    const { h, old, spare } = await twoStretches();
    old.receive(SERVER.final('We publish on Wednesday.'));
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    const pcm = chunk(1);
    h.session.appendAudio(pcm);
    expect(last(old.sent)).toEqual(audioFrame(pcm));
    expect(spare.sent).toEqual([setupFrame(h.config)]);
    old.receive(SERVER.final('Agreed. I will update the notes in Japanese.'));
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    expect(last(old.sent)).toBe(AUDIO_STREAM_END);
    expect(h.of('segmentClosed').map((e) => e.payload)).toEqual([{ ref: 0 }, { ref: 1 }]);
    expect(openRefs(h)).toEqual([]);
    unannounced(h);
  });
});

describe('the Gemini Transcribe handover: push-to-talk', () => {
  it('a press held at 9:00 holds the switch back until its release', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('Yes'));
    old.receive(SERVER.final('Yes.'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    // Nothing open, but the press is held.
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    const held = chunk(1);
    h.session.appendAudio(held);
    h.session.endTurn();
    expect(old.sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(held), ACTIVITY_END, AUDIO_STREAM_END]);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    h.session.beginTurn();
    expect(spare.sent).toEqual([setupFrame(h.config), ACTIVITY_START]);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
    unannounced(h);
  });

  it("a switch at a release: the press's final, 400 ms later on the old connection, shows as its own closed segment, then the old socket closes", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    const words = chunk(1);
    h.session.appendAudio(words);
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    h.session.endTurn();
    expect(old.sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(words), ACTIVITY_END, AUDIO_STREAM_END]);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    expect(old.closedByClient).toBeNull();
    // The next press, on the new connection, shows before the old one's late final: its ref comes first.
    h.session.beginTurn();
    spare.receive(SERVER.activity('ACTIVITY_START'));
    spare.receive(SERVER.interim('Next'));
    h.clock.advance(400);
    old.receive(SERVER.final('Yes, please.'));
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH, RETIRED]);
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Next' }],
      ['segmentOpened', { ref: 1, side: 'source' }],
      ['segmentText', { ref: 1, text: 'Yes, please.' }],
      ['segmentClosed', { ref: 1 }],
    ]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it('a cancel at 9:00 takes its segment back and ends its activity on the old connection; only then does the switch follow', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('Hel'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    h.session.cancelTurn();
    expect(old.sent).toEqual([setupFrame(h.config), ACTIVITY_START, ACTIVITY_END, AUDIO_STREAM_END]);
    expect(spare.sent).toEqual([setupFrame(h.config)]);
    expect(h.frames('realtime_input.activity_end')).toEqual([{ cancelled: true }]);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    expect(last(h.of('segmentText')).payload).toEqual({ ref: 0, text: '', heard: { pieces: [], stableLen: 0 } });
    // The cancelled press's late final, on the old connection, is dropped there; the old one waits out its time.
    old.receive(SERVER.final('Hello'));
    expect(h.of('segmentText')).toHaveLength(2);
    h.clock.advance(RETIRE_MS);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH, RETIRED]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
    unannounced(h);
  });

  it('a release while the connection in use is closing, its close not yet heard, goes up on the ready spare with its tail', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    old.serverClose(1011);
    const tail = chunk(1);
    h.session.appendAudio(tail);
    h.session.endTurn();
    expect(spare.sent).toEqual([setupFrame(h.config)]);
    await flush();
    expect(spare.sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(tail), ACTIVITY_END]);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    unannounced(h);
  });

  it('a press held across a forced switch: activityEnd on the old connection, activityStart on the new, and the rest of the press there', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('A long'));
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    expect(old.sent).toEqual([setupFrame(h.config), ACTIVITY_START, ACTIVITY_END]);
    expect(spare.sent).toEqual([setupFrame(h.config), ACTIVITY_START]);
    const rest = chunk(1);
    h.session.appendAudio(rest);
    h.session.endTurn();
    expect(spare.sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(rest), ACTIVITY_END]);
    old.receive(SERVER.final('A long press,'));
    expect(old.closedByClient).not.toBeNull();
    spare.receive(SERVER.activity('ACTIVITY_START'));
    spare.receive(SERVER.final('held on.'));
    expect(h.of('segmentClosed').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(h.frameTypes('out')).toEqual([
      'session.opened',
      'realtime_input.activity_start',
      'realtime_input.activity_end',
      'realtime_input.activity_start',
      'realtime_input.activity_end',
    ]);
    unannounced(h);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });
});

describe('the Gemini Transcribe handover: a press cancelled after a forced switch', () => {
  it("takes its words back on the retiring connection as well, which then closes, with nothing of it left to come", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('Uh'));
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    h.session.cancelTurn();
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Uh' }],
      ['segmentText', { ref: 0, text: '', heard: { pieces: [], stableLen: 0 } }],
      ['segmentClosed', { ref: 0 }],
    ]);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    // The press's late final on the new connection is dropped there.
    spare.receive(SERVER.activity('ACTIVITY_START'));
    spare.receive(SERVER.final('um'));
    expect(h.of('segmentText')).toHaveLength(2);
    h.clock.advance(FINAL_STALL_MS);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it("leaves an earlier press's text on the retiring connection: that row closes as it stands, only the cancelled press's words gone", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('We publish on Wednesday.'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS - 1_000);
    h.session.endTurn();
    old.receive(SERVER.activity('ACTIVITY_END'));
    h.clock.advance(100);
    h.session.beginTurn();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('Uh'));
    h.clock.advance(900);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    h.session.cancelTurn();
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'We publish on Wednesday.' }],
      ['segmentText', { ref: 0, text: 'We publish on Wednesday. Uh' }],
      ['segmentText', { ref: 0, text: 'We publish on Wednesday.' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('segment.stalled')).toEqual([{ ref: 0 }]);
    unannounced(h);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it("with the press's START not yet come on the retiring connection, drops what follows that START there; the earlier row closes at retirement", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('A long'));
    h.session.endTurn();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS - 10);
    h.session.beginTurn();
    h.clock.advance(10);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    h.session.cancelTurn();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('Uh'));
    old.receive(SERVER.final('Uh.'));
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'A long' }],
    ]);
    h.clock.advance(RETIRE_MS);
    expect(old.closedByClient).not.toBeNull();
    expect(last(h.of('segmentClosed')).payload).toEqual({ ref: 0 });
    expect(h.of('segmentText')).toHaveLength(1);
    unannounced(h);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it("leaves alone a connection retired from before the press: a cancel takes back only what the press said", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    old.receive(SERVER.activity('ACTIVITY_START'));
    old.receive(SERVER.interim('A long'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    h.session.beginTurn();
    spare.receive(SERVER.activity('ACTIVITY_START'));
    spare.receive(SERVER.interim('Uh'));
    h.session.cancelTurn();
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'A long' }],
      ['segmentOpened', { ref: 1, side: 'source' }],
      ['segmentText', { ref: 1, text: 'Uh' }],
      ['segmentText', { ref: 1, text: '', heard: { pieces: [], stableLen: 0 } }],
      ['segmentClosed', { ref: 1 }],
    ]);
    old.receive(SERVER.final('A long talk.'));
    expect(last(h.of('segmentText')).payload).toEqual({ ref: 0, text: 'A long talk.' });
    expect(last(h.of('segmentClosed')).payload).toEqual({ ref: 0 });
    unannounced(h);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });
});

describe('the Gemini Transcribe handover on a goAway', () => {
  it(`a goAway "20s" begins at once and forces the switch ${GO_AWAY_MARGIN_MS / 1000} s before the time is up`, async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    h.clock.advance(60_000);
    old.receive(SERVER.interim('Hello'));
    old.receive(SERVER.goAway('20s'));
    expect(h.frames('server.go_away')).toEqual([{ timeLeft: '20s' }]);
    expect(h.frames('session.handover')).toEqual([{ phase: 'begin', cause: 'go_away' }]);
    expect(h.sockets.all).toHaveLength(2);
    await answer(h.socket());
    h.clock.advance(15_000 - 1);
    expect(h.frames('session.handover')).toEqual([{ phase: 'begin', cause: 'go_away' }]);
    h.clock.advance(1);
    expect(h.frames('session.handover')).toEqual([{ phase: 'begin', cause: 'go_away' }, { phase: 'switch', cause: 'go_away', forced: true }]);
    expect(last(old.sent)).toBe(AUDIO_STREAM_END);
    old.receive(SERVER.final('Hello.'));
    expect(last(h.frames('session.handover'))).toEqual({ phase: 'retired', cause: 'go_away' });
    // The old connection's cap went with it; the new one's 9:00 counts from its own answer, at 1:00.
    h.clock.advance(HANDOVER_AT_MS - h.clock.now());
    expect(h.sockets.all).toHaveLength(2);
    h.clock.advance(60_000);
    expect(h.sockets.all).toHaveLength(3);
    unannounced(h);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it.each(['soon', '3s'])('a goAway "%s" forces the switch as soon as the spare is ready, whatever is open', async (timeLeft) => {
    const h = await liveTranscribe();
    const old = h.socket();
    old.receive(SERVER.interim('Hello'));
    old.receive(SERVER.goAway(timeLeft));
    await answer(h.socket());
    expect(h.frames('session.handover')).toEqual([{ phase: 'begin', cause: 'go_away' }, { phase: 'switch', cause: 'go_away', forced: true }]);
    expect(last(old.sent)).toBe(AUDIO_STREAM_END);
    unannounced(h);
  });

  it('a goAway during the cap\'s handover brings its forced switch forward and keeps its cause', async () => {
    const { h, old } = await waiting();
    old.receive(SERVER.goAway('10s'));
    expect(h.sockets.all).toHaveLength(2);
    h.clock.advance(10_000 - GO_AWAY_MARGIN_MS);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    unannounced(h);
  });

  it("a goAway on the retiring connection is not the one in use's", async () => {
    const { h, old } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    old.receive(SERVER.goAway('0s'));
    expect(h.sockets.all).toHaveLength(2);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    expect(h.frames('session.handover_failed')).toEqual([]);
    unannounced(h);
  });

  it('a goAway on the spare before the switch makes it no use: it closes and is never taken up; the next handover opens another, the forced switch at 9:45 still standing', async () => {
    const { h, old, spare } = await waiting();
    spare.receive(SERVER.goAway('30s'));
    expect(spare.closedByClient).not.toBeNull();
    expect(h.frames('session.handover_failed')).toEqual([{ cause: 'cap', message: 'The spare connection was told to go away (30s left).' }]);
    // The gap comes, with nothing to switch to.
    old.receive(SERVER.final('Ask not.'));
    const pcm = chunk(1);
    h.session.appendAudio(pcm);
    expect(last(old.sent)).toEqual(audioFrame(pcm));
    expect(spare.sent).toEqual([setupFrame(h.config)]);
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    // The next chance, a goAway on the connection in use, opens another spare; its own deadline, past 9:45, moves nothing.
    old.receive(SERVER.interim('What you'));
    old.receive(SERVER.goAway('100s'));
    expect(h.sockets.all).toHaveLength(3);
    const next = h.socket();
    await answer(next);
    const AWAY = { phase: 'begin', cause: 'go_away' };
    expect(h.frames('session.handover')).toEqual([BEGIN, AWAY]);
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS - 1);
    expect(h.frames('session.handover')).toEqual([BEGIN, AWAY]);
    h.clock.advance(1);
    expect(h.frames('session.handover')).toEqual([BEGIN, AWAY, { phase: 'switch', cause: 'go_away', forced: true }]);
    const after = chunk(2);
    h.session.appendAudio(after);
    expect(next.sent).toEqual([setupFrame(h.config), audioFrame(after)]);
    unannounced(h);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('a goAway on the spare right behind its setup\'s answer, before it is placed, makes it no use all the same', async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    spare.open();
    spare.receive(SERVER.setupComplete());
    spare.receive(SERVER.goAway('30s'));
    await flush();
    expect(spare.closedByClient).not.toBeNull();
    expect(h.frames('session.handover_failed')).toEqual([{ cause: 'cap', message: 'The spare connection was told to go away (30s left).' }]);
    // Its retry opens and is never set up: nothing to switch to at 9:45.
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.sockets.all).toHaveLength(3);
    expect(h.frames('session.handover')).toEqual([BEGIN, RETRY]);
    unannounced(h);
  });
});

describe('the Gemini Transcribe handover: failures', () => {
  it('a spare that fails to set up, and its one retry too, leaves the connection in use running and frames session.handover_failed, nothing else; the cap\'s close then reconnects', async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    spare.open();
    spare.serverClose(1011, 'Internal error');
    await flush();
    expect(h.frames('session.handover_failed')).toEqual([{ cause: 'cap', message: '[Gemini 1011] Internal error' }]);
    expect(h.frames('session.handover')).toEqual([BEGIN]);
    const pcm = chunk(1);
    h.session.appendAudio(pcm);
    expect(old.sent).toEqual([setupFrame(h.config), audioFrame(pcm)]);
    old.receive(SERVER.final('Still here.'));
    expect(h.of('segmentClosed')).toHaveLength(1);
    // The retry, 3 s on, fails as well; no other follows.
    h.clock.advance(SPARE_RETRY_MS);
    expect(h.sockets.all).toHaveLength(3);
    expect(h.frames('session.handover')).toEqual([BEGIN, RETRY]);
    h.socket().open();
    h.socket().serverClose(1011, 'Internal error');
    await flush();
    expect(h.frames('session.handover_failed')).toEqual([{ cause: 'cap', message: '[Gemini 1011] Internal error' }, { cause: 'cap', message: '[Gemini 1011] Internal error' }]);
    // Nothing to force at 9:45.
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.sockets.all).toHaveLength(3);
    expect(h.frames('session.handover')).toEqual([BEGIN, RETRY]);
    expect(h.timers()).toBe(0);
    unannounced(h);
    old.serverClose(1011, 'Deadline expired.');
    await flush();
    expect(h.of('reconnecting')).toHaveLength(1);
    expect(h.sockets.all).toHaveLength(4);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('a failed spare\'s retry that sets up takes over at the next gap, unannounced', async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    old.receive(SERVER.interim('Ask not'));
    h.clock.advance(HANDOVER_AT_MS);
    h.socket().open();
    h.socket().serverClose(1011, 'Internal error');
    await flush();
    expect(h.frames('session.handover_failed')).toHaveLength(1);
    h.clock.advance(SPARE_RETRY_MS - 1);
    expect(h.sockets.all).toHaveLength(2);
    h.clock.advance(1);
    expect(h.sockets.all).toHaveLength(3);
    const retry = h.socket();
    expect(retry.url).toBe(old.url);
    await answer(retry);
    expect(h.frames('session.handover')).toEqual([BEGIN, RETRY]);
    old.receive(SERVER.final('Ask not what your country can do.'));
    expect(h.frames('session.handover')).toEqual([BEGIN, RETRY, SWITCH]);
    expect(last(old.sent)).toBe(AUDIO_STREAM_END);
    const pcm = chunk(1);
    h.session.appendAudio(pcm);
    expect(retry.sent).toEqual([setupFrame(h.config), audioFrame(pcm)]);
    h.clock.advance(RETIRE_MS);
    expect(old.closedByClient).not.toBeNull();
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it.each([
    ['with a retry and its setup still to fit before 9:45, is retried', 0, 3],
    ['later than that, is not retried', 1, 2],
  ] as const)('a spare set up and waiting that closes %s', async (_when, late, sockets) => {
    const { h, spare } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS - SPARE_RETRY_MS - SPARE_SETUP_MS + late);
    spare.serverClose(1011, 'Internal error');
    await flush();
    expect(h.frames('session.handover_failed')).toEqual([{ cause: 'cap', message: '[Gemini 1011] Internal error' }]);
    h.clock.advance(SPARE_RETRY_MS);
    expect(h.sockets.all).toHaveLength(sockets);
    expect(h.frames('session.handover')).toEqual(sockets === 3 ? [BEGIN, RETRY] : [BEGIN]);
    unannounced(h);
  });

  it('a stop while a retry waits leaves no timer and opens no socket', async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    h.clock.advance(HANDOVER_AT_MS);
    h.socket().open();
    h.socket().serverClose(1011, 'Internal error');
    await flush();
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(old.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.timers()).toBe(0);
    await stopping;
    h.clock.advance(SPARE_RETRY_MS + SETUP_TIMEOUT_MS);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(h.log).toHaveLength(n);
  });

  it('a spare that closes once set up is no drop: the handover fails and the connection in use goes on', async () => {
    const { h, old, spare } = await waiting();
    spare.serverClose(1011, 'Internal error');
    await flush();
    expect(h.frames('session.handover_failed')).toEqual([{ cause: 'cap', message: '[Gemini 1011] Internal error' }]);
    expect(h.frames('session.closed')).toEqual([]);
    old.receive(SERVER.final('Ask not.'));
    h.clock.advance(FORCE_AT_MS);
    // Its retry opened and was never set up.
    expect(h.sockets.all).toHaveLength(3);
    expect(h.frames('session.handover')).toEqual([BEGIN, RETRY]);
    expect(old.closedByClient).toBeNull();
    unannounced(h);
  });

  it('the connection in use dropping while the spare is ready: the spare takes over at once, its open segment closed as it stands, the audio going on there', async () => {
    const { h, old, spare } = await waiting();
    old.serverClose(1011, 'Deadline expired.');
    // Closing, its close not yet heard: kept for the next connection.
    const gap = chunk(1);
    h.session.appendAudio(gap);
    await flush();
    expect(h.of('reconnecting')).toEqual([]);
    expect(h.sockets.all).toHaveLength(2);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    expect(content(h)).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Ask not' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    const next = chunk(2);
    h.session.appendAudio(next);
    expect(spare.sent).toEqual([setupFrame(h.config), audioFrame(gap), audioFrame(next)]);
    spare.receive(SERVER.final('What you can do.'));
    expect(h.of('segmentOpened').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    unannounced(h);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('a press held when the connection in use drops onto a ready spare opens again there', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    const old = h.socket();
    h.session.beginTurn();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    await answer(spare);
    old.serverClose(1011);
    await flush();
    expect(spare.sent).toEqual([setupFrame(h.config), ACTIVITY_START]);
    unannounced(h);
  });

  it('the connection in use dropping while the spare is still opening closes the spare and reconnects', async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    h.clock.advance(HANDOVER_AT_MS);
    const spare = h.socket();
    spare.open();
    old.serverClose(1011);
    await flush();
    expect(spare.closedByClient).not.toBeNull();
    expect(h.of('reconnecting')).toHaveLength(1);
    expect(h.sockets.all).toHaveLength(3);
    expect(h.frames('session.handover_failed')).toEqual([]);
    await answer(h.socket());
    expect(h.of('reconnected')).toHaveLength(1);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    // The reconnected connection hands over at its own 9:00.
    h.clock.advance(HANDOVER_AT_MS);
    expect(h.sockets.all).toHaveLength(4);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('a refused key on the connection in use fails the leg even with a spare ready, closing it', async () => {
    const { h, spare } = await waiting();
    h.sockets.all[0].serverClose(1008, 'API key not valid. Please pass a valid API key.');
    await flush();
    expect(h.of('failed').map((e) => e.payload.code)).toEqual(['auth']);
    expect(spare.closedByClient).not.toBeNull();
    expect(h.timers()).toBe(0);
  });

  it('a close that would end the leg with no spare is taken over by a ready spare', async () => {
    const { h, spare } = await waiting();
    h.sockets.all[0].serverClose(1008, 'Policy violation.');
    await flush();
    expect(h.of('failed')).toEqual([]);
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED]);
    const pcm = chunk(1);
    h.session.appendAudio(pcm);
    expect(spare.sent).toEqual([setupFrame(h.config), audioFrame(pcm)]);
    unannounced(h);
  });

  it('the connection in use dropping while an old one retires: the old segment closes as it stands before the reconnect is said', async () => {
    const { h, old, spare } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    spare.serverClose(1011);
    await flush();
    expect(h.log.filter((e) => e.kind !== 'frame').map((e) => e.kind)).toEqual(['segmentOpened', 'segmentText', 'segmentClosed', 'reconnecting']);
    expect(old.closedByClient).not.toBeNull();
    expect(h.frames('session.handover')).toEqual([BEGIN, FORCED, RETIRED]);
    await answer(h.socket());
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });
});

describe('the Gemini Transcribe handover: a stop in the middle of it', () => {
  it('with a spare set up, waiting for a gap, stop() closes it and the one in use before it returns and leaves no timer', async () => {
    const { h, old, spare } = await waiting();
    expect(h.timers()).toBeGreaterThan(0);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(old.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(spare.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.timers()).toBe(0);
    await stopping;
    await flush();
    h.session.appendAudio(chunk(1));
    h.clock.advance(FORCE_AT_MS);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(old.sent).toEqual([setupFrame(h.config)]);
    expect(h.log).toHaveLength(n);
  });

  it('with a retiring socket waiting, nothing open on it, stop() closes it and the one in use before it returns and leaves no timer', async () => {
    const h = await liveTranscribe();
    const old = h.socket();
    h.clock.advance(HANDOVER_AT_MS);
    const current = h.socket();
    await answer(current);
    expect(h.frames('session.handover')).toEqual([BEGIN, SWITCH]);
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(old.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(current.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.timers()).toBe(0);
    await stopping;
    await flush();
    h.clock.advance(RETIRE_MS);
    expect(h.log).toHaveLength(n);
  });

  /** A forced switch with the old segment open (retiring), then a goAway on the new connection: a third socket opening. */
  async function threeSockets() {
    const { h, old, spare } = await waiting();
    h.clock.advance(FORCE_AT_MS - HANDOVER_AT_MS);
    spare.receive(SERVER.goAway('50s'));
    expect(h.sockets.all).toHaveLength(3);
    return { h, retiring: old, current: spare, next: h.socket() };
  }

  it.each([
    ['connecting', 0],
    ['open, its setup unanswered', 1],
    ['answered, not yet taken up', 2],
  ] as const)('with a spare %s and a retiring socket open, stop() closes all three before it returns and leaves no timer', async (_state, step) => {
    const { h, retiring, current, next } = await threeSockets();
    if (step >= 1) next.open();
    if (step >= 2) next.receive(SERVER.setupComplete());
    expect(h.timers()).toBeGreaterThan(0);
    const n = h.log.length;
    const stopping = h.session.stop();
    for (const socket of [retiring, current, next]) expect(socket.closedByClient).not.toBeNull();
    expect(h.timers()).toBe(0);
    await stopping;
    await flush();
    h.session.appendAudio(chunk(1));
    h.clock.advance(FORCE_AT_MS);
    await flush();
    expect(h.sockets.all).toHaveLength(3);
    expect(h.log).toHaveLength(n);
  });
});
