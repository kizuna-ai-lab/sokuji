/**
 * Gemini Transcribe's reconnect: a connection that drops while live comes
 * back through the shared reconnector, on the same key and setup; which
 * closes reconnect and which end the leg; what the gap does to the open
 * segment, the audio and push-to-talk's presses; the give-ups; the network's return;
 * a stop during the attempts; a close heard right behind the setup's
 * answer. On `FakeSocket` and a virtual clock: no network, no fake timers.
 */
import { describe, it, expect } from 'vitest';
import { SAMPLE_RATE } from '../../lib/contract/adapter';
import { checkConformance } from '../../lib/contract/conformance';
import { flush } from '../../lib/contract/testing/drive';
import { FakeSocket } from '../../lib/contract/testing/fakeSocket';
import { FLAP_WINDOW_MS, MAX_RECONNECTS, RECONNECT_BUDGET_MS, type DropInfo } from '../../lib/session/reconnect';
import { BACKLOG_SAMPLES, dropAction } from './adapter';
import { AUTO_CTX, HANDOVER_TIMERS, liveTranscribe, SERVER, startTranscribe } from './testing';
import { ACTIVITY_END, ACTIVITY_START, audioFrame, setupFrame } from './wire';

const MANUAL = { ...AUTO_CTX, turns: 'manual' as const };
const KEY_REFUSED = 'API key not valid. Please pass a valid API key.';
const QUOTA = 'You exceeded your current quota, please check your plan and billing details.';
/** What an attempt whose socket dropped before the setup was answered says. */
const NEVER_ANSWERED = '[Gemini 1006] the connection closed before the setup was answered';
const dropOf = (closeCode: number, retryable = true): DropInfo => ({ cause: 'close', closeCode, retryable, managed: false });
const chunk = (fill: number, samples = 2_400) => new Int16Array(samples).fill(fill);

type Live = Pick<Awaited<ReturnType<typeof liveTranscribe>>, 'socket'>;

/** The newest socket, an attempt's, opens and answers the setup: the leg is live again. */
async function comeBack(h: Live): Promise<void> {
  h.socket().open();
  h.socket().receive(SERVER.setupComplete());
  await flush();
}

/** The newest socket, an attempt's, drops before it opens. */
async function failAttempt(h: Live): Promise<void> {
  h.socket().drop();
  await flush();
}

describe('dropAction: what an unasked close of the live connection means', () => {
  it('a refused key or a spent quota first, whatever the code; then the close by its code', () => {
    for (const code of [1000, 1008, 1011]) {
      expect(dropAction(code, KEY_REFUSED)).toBe('auth');
      expect(dropAction(code, QUOTA)).toBe('rate_limit');
    }
    expect(dropAction(1011, 'Resource exhausted.')).toBe('rate_limit');
    for (const code of [1000, 1001, 1005, 1006, 1011, 1012, 1013, 1014]) expect(dropAction(code, 'Internal error'), String(code)).toBe('reconnect');
    for (const code of [1003, 1007, 1008, 1009, 1010, 4000]) expect(dropAction(code, 'Policy violation.'), String(code)).toBe('end');
  });

  it('keeps 10 s of the gap\'s audio', () => {
    expect(BACKLOG_SAMPLES).toBe(240_000);
    expect(BACKLOG_SAMPLES).toBe(10 * SAMPLE_RATE);
  });
});

describe('the Gemini Transcribe adapter reconnects', () => {
  it('a 1011 after the setup reconnects on the same key and setup; the leg stays live, its refs counting on', async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.final('One.'));
    const first = h.socket();
    first.serverClose(1011, 'Internal error');
    await flush();
    // Break before make: the attempt dials as the start did.
    expect(h.sockets.all).toHaveLength(2);
    expect(h.socket().url).toBe(first.url);
    expect(h.of('reconnecting').map((e) => e.payload)).toEqual([{ attempt: 1, drop: dropOf(1011) }]);
    expect(h.of('failed')).toEqual([]);
    await comeBack(h);
    // Once each, from the reconnector.
    expect(h.of('reconnecting')).toHaveLength(1);
    expect(h.of('reconnected').map((e) => e.payload)).toEqual([{ attempts: 1, credentialsReissued: false, reissueMs: 0, budgetShared: false }]);
    expect(h.socket().sent).toEqual([setupFrame(h.config)]);
    expect(h.frames('session.closed')).toEqual([{ code: 1011, reason: 'Internal error' }]);
    expect(h.frames('session.reconnecting')).toEqual([{ cause: 'close', code: 1011 }]);
    expect(h.frames('session.reconnected')).toEqual([{ downMs: 0, attempts: 1 }]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    // Live on the new socket: audio goes up, its words come back as the next segment.
    const pcm = chunk(7);
    h.session.appendAudio(pcm);
    expect(h.socket().sent).toEqual([setupFrame(h.config), audioFrame(pcm)]);
    h.socket().receive(SERVER.interim('Two'));
    h.socket().receive(SERVER.final('Two.'));
    expect(h.of('segmentOpened').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(h.of('segmentClosed').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('a drop mid-segment closes that segment as it stands, its shown text, before reconnecting', async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.socket().receive(SERVER.interim('Hello there'));
    h.socket().serverClose(1011);
    await flush();
    const at = h.log.findIndex((e) => e.kind === 'reconnecting');
    expect(at).toBeGreaterThan(0);
    expect(h.log.slice(0, at).filter((e) => e.kind !== 'frame').map((e) => [e.kind, e.payload])).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Hello' }],
      ['segmentText', { ref: 0, text: 'Hello there' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    await comeBack(h);
    h.socket().receive(SERVER.final('Again.'));
    expect(h.of('segmentOpened').map((e) => e.payload.ref)).toEqual([0, 1]);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('the audio of the gap goes up on the new connection first, in order, ahead of new audio, with no frame per chunk', async () => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    const gap = [chunk(1), chunk(2), chunk(3)];
    for (const pcm of gap) h.session.appendAudio(pcm);
    // The attempt's socket is open, its setup not yet answered: still the gap.
    h.socket().open();
    const late = chunk(4);
    h.session.appendAudio(late);
    expect(h.socket().sent).toEqual([setupFrame(h.config)]);
    h.socket().receive(SERVER.setupComplete());
    await flush();
    const next = chunk(5);
    h.session.appendAudio(next);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ...[...gap, late, next].map(audioFrame)]);
    expect(h.sockets.all[0].sent).toEqual([setupFrame(h.config)]);
    expect(h.frameTypes('out')).toEqual(['session.opened']);
  });

  it('of 12 s said during the gap only the last 10 s go up, the oldest dropped', async () => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    // 120 chunks of 100 ms.
    const chunks = Array.from({ length: 120 }, (_, i) => chunk(i + 1));
    for (const pcm of chunks) h.session.appendAudio(pcm);
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ...chunks.slice(20).map(audioFrame)]);

    // Chunks that do not fall on the limit: the oldest is cut to it.
    const g = await liveTranscribe();
    g.socket().serverClose(1011);
    await flush();
    const big = Array.from({ length: 5 }, (_, i) => new Int16Array(50_000).map((_, j) => (i * 50_000 + j) % 30_000));
    for (const pcm of big) g.session.appendAudio(pcm);
    await comeBack(g);
    expect(g.socket().sent).toEqual([setupFrame(g.config), audioFrame(big[0].subarray(10_000)), ...big.slice(1).map(audioFrame)]);
  });

  it('a press held across the drop sends activityStart on the new socket ahead of the gap\'s audio; its release goes there', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    const before = chunk(1);
    h.session.appendAudio(before);
    const first = h.socket();
    expect(first.sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(before)]);
    first.serverClose(1011);
    await flush();
    const gap = chunk(2);
    h.session.appendAudio(gap);
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(gap)]);
    h.session.endTurn();
    expect(h.socket().sent.slice(-1)).toEqual([ACTIVITY_END]);
    expect(first.sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(before)]);
    expect(h.frameTypes('out')).toEqual(['session.opened', 'realtime_input.activity_start', 'realtime_input.activity_start', 'realtime_input.activity_end']);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it('a press made during the gap opens on the new connection, ahead of its audio', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.socket().serverClose(1011);
    await flush();
    h.session.beginTurn();
    const gap = chunk(3);
    h.session.appendAudio(gap);
    expect(h.frameTypes('out')).toEqual(['session.opened']);
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(gap)]);
    expect(h.frameTypes('out')).toEqual(['session.opened', 'realtime_input.activity_start']);
  });

  it("a press released during the gap: its tail goes up inside its own activity on the new socket", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.session.appendAudio(chunk(1));
    h.socket().serverClose(1011);
    await flush();
    const tail = chunk(2);
    h.session.appendAudio(tail);
    h.session.endTurn();
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(tail), ACTIVITY_END]);
    expect(h.frameTypes('out')).toEqual(['session.opened', 'realtime_input.activity_start', 'realtime_input.activity_start', 'realtime_input.activity_end']);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it('a press made and released in the gap goes up as one activity; a tap with no audio sends nothing', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.socket().serverClose(1011);
    await flush();
    h.session.beginTurn();
    h.session.endTurn();
    const words = chunk(3);
    h.session.beginTurn();
    h.session.appendAudio(words);
    h.session.endTurn();
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(words), ACTIVITY_END]);
  });

  it('two presses in one gap, the last still held, go up as two activities, the last left open', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.socket().serverClose(1011);
    await flush();
    const [a, b, c] = [chunk(1), chunk(2), chunk(3)];
    h.session.appendAudio(a);
    h.session.endTurn();
    h.session.beginTurn();
    h.session.appendAudio(b);
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(a), ACTIVITY_END, ACTIVITY_START, audioFrame(b)]);
    h.session.appendAudio(c);
    h.session.endTurn();
    expect(h.socket().sent.slice(-2)).toEqual([audioFrame(c), ACTIVITY_END]);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it("a press cancelled in the gap: nothing of it goes up, whether it began before the drop or in the gap", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.socket().serverClose(1011);
    await flush();
    h.session.appendAudio(chunk(1));
    h.session.cancelTurn();
    h.session.beginTurn();
    h.session.appendAudio(chunk(2));
    h.session.cancelTurn();
    const kept = chunk(3);
    h.session.beginTurn();
    h.session.appendAudio(kept);
    h.session.endTurn();
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, audioFrame(kept), ACTIVITY_END]);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it('a release or a cancel after the close but before it is heard is kept with its audio as the gap\'s', async () => {
    const released = await liveTranscribe({ context: MANUAL });
    released.session.beginTurn();
    // Closing: the socket is no longer open, its close not yet heard.
    released.socket().serverClose(1011);
    const tail = chunk(1);
    released.session.appendAudio(tail);
    released.session.endTurn();
    await flush();
    await comeBack(released);
    expect(released.socket().sent).toEqual([setupFrame(released.config), ACTIVITY_START, audioFrame(tail), ACTIVITY_END]);

    const cancelled = await liveTranscribe({ context: MANUAL });
    cancelled.session.beginTurn();
    cancelled.socket().serverClose(1011);
    cancelled.session.appendAudio(chunk(1));
    cancelled.session.cancelTurn();
    await flush();
    await comeBack(cancelled);
    expect(cancelled.socket().sent).toEqual([setupFrame(cancelled.config)]);
  });

  it('past 10 s only audio is cut, never a press\'s start or end; a press left with no audio goes', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.socket().serverClose(1011);
    await flush();
    h.session.beginTurn();
    h.session.appendAudio(chunk(1));
    h.session.endTurn();
    h.session.beginTurn();
    // 12 s held: the first press's audio and the first 2 s of this one are cut.
    const held = Array.from({ length: 120 }, (_, i) => chunk(i + 2));
    for (const pcm of held) h.session.appendAudio(pcm);
    h.session.endTurn();
    await comeBack(h);
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, ...held.slice(20).map(audioFrame), ACTIVITY_END]);
  });

  it.each([
    [1008, KEY_REFUSED, 'auth'],
    [1011, KEY_REFUSED, 'auth'],
    [1011, QUOTA, 'rate_limit'],
  ] as const)('a close %i "%s" after the setup fails the leg at once as %s, opening no second socket', async (code, reason, expected) => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.socket().serverClose(code, reason);
    await flush();
    expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Hello' }],
      ['segmentClosed', { ref: 0 }],
      ['failed', { code: expected, message: `[Gemini ${code}] ${reason}`, drop: dropOf(code, false) }],
    ]);
    expect(h.of('reconnecting')).toEqual([]);
    expect(h.sockets.all).toHaveLength(1);
    expect(h.timers()).toBe(0);
    h.clock.advance(RECONNECT_BUDGET_MS);
    await flush();
    expect(h.sockets.all).toHaveLength(1);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it.each([
    [KEY_REFUSED, 'auth'],
    [QUOTA, 'rate_limit'],
  ] as const)('an attempt whose setup is refused "%s" gives up at once as %s, in Google\'s words', async (reason, expected) => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    h.socket().open();
    h.socket().serverClose(1008, reason);
    await flush();
    expect(h.of('failed').map((e) => e.payload)).toEqual([{
      code: expected,
      message: `[Gemini 1008] ${reason}`,
      drop: dropOf(1011),
      giveUp: { attempts: 1, reason: 'refused', errorCode: expected },
    }]);
    expect(h.frames('session.reconnect_failed')).toEqual([]);
    expect(h.frames('session.connection_lost')).toEqual([{ attempts: 1 }]);
    expect(h.of('reconnected')).toEqual([]);
    expect(h.timers()).toBe(0);
    h.clock.advance(RECONNECT_BUDGET_MS);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it("an attempt whose setup is closed as a live connection's close would end the leg gives up at once as the connection lost; a transport close there is retried", async () => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    h.socket().open();
    h.socket().serverClose(1007, 'Request contains an invalid argument.');
    await flush();
    expect(h.of('failed').map((e) => e.payload)).toEqual([{
      code: 'connection_lost',
      message: '[Gemini 1007] Request contains an invalid argument.',
      drop: dropOf(1011),
      giveUp: { attempts: 1, reason: 'refused', errorCode: 'connection_lost' },
    }]);
    expect(h.timers()).toBe(0);
    h.clock.advance(RECONNECT_BUDGET_MS);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);

    const g = await liveTranscribe();
    g.socket().serverClose(1011);
    await flush();
    g.socket().open();
    g.socket().serverClose(1011, 'Internal error');
    await flush();
    expect(g.of('failed')).toEqual([]);
    expect(g.frames('session.reconnect_failed')).toEqual([{ attempt: 1, message: '[Gemini 1011] Internal error' }]);
    g.clock.advance(250);
    await flush();
    expect(g.sockets.all).toHaveLength(3);
  });

  it(`a failed attempt is followed by the next on the shared ladder, each on the same key; at ${RECONNECT_BUDGET_MS / 1000} s the leg fails in the last attempt's words`, async () => {
    const h = await liveTranscribe();
    const url = h.socket().url;
    h.socket().drop();
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    await failAttempt(h);
    expect(h.frames('session.reconnect_failed')).toEqual([{ attempt: 1, message: NEVER_ANSWERED }]);
    h.clock.advance(249);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    h.clock.advance(1);
    await flush();
    expect(h.sockets.all).toHaveLength(3);
    for (let i = 0; i < 200 && h.of('failed').length === 0; i++) {
      if (h.socket().readyState === FakeSocket.CONNECTING) await failAttempt(h);
      h.clock.advance(250);
      await flush();
    }
    expect(h.clock.now()).toBe(RECONNECT_BUDGET_MS);
    expect(h.of('failed').map((e) => e.payload)).toEqual([{
      code: 'connection_lost',
      message: NEVER_ANSWERED,
      drop: dropOf(1006),
      giveUp: { attempts: h.sockets.all.length - 1, reason: 'timeout', errorCode: 'network' },
    }]);
    expect(new Set(h.sockets.all.map((s) => s.url))).toEqual(new Set([url]));
    expect(h.of('reconnecting')).toHaveLength(h.sockets.all.length - 1);
    expect(h.of('reconnected')).toEqual([]);
    expect(h.timers()).toBe(0);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('the drop past the session\'s reconnects gives up at once as the connection lost, in plain words', async () => {
    expect(MAX_RECONNECTS).toBe(100);
    const h = await liveTranscribe();
    // Each drop past the flapping window of the reconnect before it: no flap.
    for (let i = 0; i < MAX_RECONNECTS; i++) {
      h.clock.advance(FLAP_WINDOW_MS + 1);
      h.socket().serverClose(1011);
      await flush();
      await comeBack(h);
    }
    expect(h.of('reconnected')).toHaveLength(MAX_RECONNECTS);
    const count = h.sockets.all.length;
    h.clock.advance(FLAP_WINDOW_MS + 1);
    h.socket().serverClose(1011);
    await flush();
    expect(h.sockets.all).toHaveLength(count);
    expect(h.of('failed').map((e) => e.payload)).toEqual([{
      code: 'connection_lost',
      message: 'The Gemini connection was lost and could not be restored.',
      drop: dropOf(1011),
      giveUp: { attempts: 0, reason: 'session_cap' },
    }]);
    expect(h.timers()).toBe(0);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('networkRestored during a backoff starts the next attempt at once; while live it does nothing', async () => {
    const h = await liveTranscribe();
    h.session.networkRestored!();
    expect(h.sockets.all).toHaveLength(1);
    h.socket().serverClose(1011);
    await flush();
    await failAttempt(h);
    // Waiting 250 ms for attempt 2: the network's return starts it now.
    expect(h.sockets.all).toHaveLength(2);
    const now = h.clock.now();
    h.session.networkRestored!();
    expect(h.sockets.all).toHaveLength(3);
    expect(h.clock.now()).toBe(now);
    await comeBack(h);
    expect(h.of('reconnected').map((e) => e.payload!.attempts)).toEqual([2]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });
});

describe('the Gemini Transcribe adapter reconnects: a stop during the attempts', () => {
  it.each([
    ['still connecting', false],
    ['open, its setup unanswered', true],
  ] as const)("closes an attempt's socket %s before stop() returns, leaves no timer and says nothing after", async (_state, opened) => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    const attempt = h.socket();
    if (opened) attempt.open();
    h.session.appendAudio(chunk(1));
    expect(h.timers()).toBeGreaterThan(0);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(attempt.closedByClient).not.toBeNull();
    expect(attempt.readyState).toBeGreaterThanOrEqual(FakeSocket.CLOSING);
    expect(h.timers()).toBe(0);
    await stopping;
    await flush();
    h.session.appendAudio(chunk(2));
    h.session.networkRestored!();
    h.clock.advance(60_000);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(attempt.sent).toEqual(opened ? [setupFrame(h.config)] : []);
    expect(h.log).toHaveLength(n);
  });

  it.each([0, 1, 2])("closes an attempt's socket whose setup was just answered, %i microtask(s) on, before stop() returns", async (ticks) => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    const attempt = h.socket();
    attempt.open();
    attempt.receive(SERVER.setupComplete());
    for (let i = 0; i < ticks; i++) await Promise.resolve();
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(attempt.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.timers()).toBe(0);
    await stopping;
    await flush();
    h.session.appendAudio(chunk(1));
    h.clock.advance(60_000);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(attempt.sent).toEqual([setupFrame(h.config)]);
    expect(h.log).toHaveLength(n);
  });

  it('during a backoff: no attempt follows, no timer is left, nothing is said', async () => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    await failAttempt(h);
    expect(h.timers()).toBeGreaterThan(0);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(h.timers()).toBe(0);
    await stopping;
    h.clock.advance(60_000);
    await flush();
    expect(h.sockets.all).toHaveLength(2);
    expect(h.log).toHaveLength(n);
  });
});

describe("the Gemini Transcribe adapter reconnects: a close right behind the setup's answer", () => {
  it('at the start: the start resolves, and the close is the drop of the connection in use', async () => {
    const h = startTranscribe();
    h.socket().open();
    h.socket().receive(SERVER.setupComplete());
    h.socket().serverClose(1011, 'Internal error');
    const session = await h.starting;
    await flush();
    expect(h.of('reconnecting').map((e) => e.payload)).toEqual([{ attempt: 1, drop: dropOf(1011) }]);
    expect(h.sockets.all).toHaveLength(2);
    await comeBack(h);
    expect(h.of('reconnected')).toHaveLength(1);
    const pcm = chunk(1);
    session.appendAudio(pcm);
    expect(h.socket().sent).toEqual([setupFrame(h.config), audioFrame(pcm)]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('at the start: one that refuses the key fails the leg as auth, opening no second socket', async () => {
    const h = startTranscribe();
    h.socket().open();
    h.socket().receive(SERVER.setupComplete());
    h.socket().serverClose(1008, KEY_REFUSED);
    const session = await h.starting;
    await flush();
    expect(h.of('failed').map((e) => e.payload)).toEqual([{ code: 'auth', message: `[Gemini 1008] ${KEY_REFUSED}`, drop: dropOf(1008, false) }]);
    expect(h.sockets.all).toHaveLength(1);
    expect(h.timers()).toBe(0);
    await session.stop();
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it("at an attempt: that attempt fails, and the same drop's next one comes back", async () => {
    const h = await liveTranscribe();
    h.socket().serverClose(1011);
    await flush();
    h.socket().open();
    h.socket().receive(SERVER.setupComplete());
    h.socket().serverClose(1011);
    await flush();
    expect(h.of('reconnected')).toEqual([]);
    expect(h.frames('session.reconnect_failed')).toEqual([{ attempt: 1, message: 'The new connection dropped as it opened.' }]);
    expect(h.sockets.all).toHaveLength(2);
    h.session.appendAudio(chunk(1));
    h.clock.advance(250);
    await flush();
    expect(h.sockets.all).toHaveLength(3);
    await comeBack(h);
    expect(h.of('reconnecting').map((e) => e.payload!.attempt)).toEqual([1, 2]);
    expect(h.of('reconnected').map((e) => e.payload)).toEqual([{ attempts: 2, credentialsReissued: false, reissueMs: 0, budgetShared: false }]);
    // The gap's audio went to the connection that came back, not the one that dropped as it opened.
    expect(h.sockets.all[1].sent).toEqual([setupFrame(h.config)]);
    expect(h.socket().sent).toEqual([setupFrame(h.config), audioFrame(chunk(1))]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });
});
