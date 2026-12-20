/**
 * Gemini Transcribe's adapter on one connection: the conformance suite, the
 * setup and its refusals, the audio, the server's transcriptions to source
 * segments, manual turns, an unasked close that ends the leg (the ones that
 * reconnect in `adapter.reconnect.test.ts`) and stop. On `FakeSocket` and a
 * virtual clock: no network, no fake timers.
 */
import { describe, it, expect, vi } from 'vitest';
import { AdapterStartError } from '../../lib/contract/adapter';
import { checkConformance } from '../../lib/contract/conformance';
import { createVirtualClock } from '../../lib/contract/clock';
import { recordEvents } from '../../lib/contract/events';
import { flush, type ScenarioStep } from '../../lib/contract/testing/drive';
import { fakeSockets } from '../../lib/contract/testing/fakeSocket';
import { runScenario, scenarioNames, type AdapterHarness } from '../../lib/contract/testing/scenarios';
import { trackedClock } from '../../lib/contract/testing/trackedClock';
import { RefusingWebSocket } from '../gemini/testing';
import { createGeminiTranscribeAdapter, HANDOVER_AT_MS } from './adapter';
import type { GeminiTranscribeConfig } from './config';
import { FINAL_STALL_MS } from './segments';
import type { GeminiCredentials } from './settings';
import { AUTO_CTX, configFor, HANDOVER_TIMERS, KEY, liveTranscribe, SERVER, serverFrame, startTranscribe } from './testing';
import { ACTIVITY_END, ACTIVITY_START, audioFrame, liveUrl, setupFrame } from './wire';

const MANUAL = { ...AUTO_CTX, turns: 'manual' as const };
const DETECTED = { ...AUTO_CTX, direction: { source: 'auto', target: 'ja' } };
const TAKEN_BACK = { text: '', heard: { pieces: [], stableLen: 0 } };

/** The conformance harness: the server scripted over the newest `FakeSocket`. */
function harness(): AdapterHarness<GeminiTranscribeConfig, GeminiCredentials> {
  let sockets = fakeSockets();
  const last = () => sockets.last();
  const reply = (frame: () => ArrayBuffer): ScenarioStep => ({ run: () => last().receive(frame()) });
  return {
    adapter: createGeminiTranscribeAdapter({ openSocket: (url) => sockets.create(url) }),
    config: (context) => { sockets = fakeSockets(); return configFor(context); },
    credentials: KEY,
    opening: () => [{ run: () => last().open() }, reply(SERVER.setupComplete), { flush: true }],
    exchange: [reply(() => SERVER.interim('Hello')), reply(() => SERVER.final('Hello.'))],
    serverClose: [{ run: () => last().serverClose(1008, 'Policy violation.') }, { flush: true }],
    refuse: [{ run: () => last().open() }, { run: () => last().serverClose(1008, 'API key not valid. Please pass a valid API key.') }, { flush: true }],
    // A transport close: the attempt's socket is the newest once the drop is heard.
    reconnect: [
      { run: () => last().serverClose(1011) },
      { flush: true },
      { run: () => last().open() },
      reply(SERVER.setupComplete),
      { flush: true },
    ],
  };
}

describe('the Gemini Transcribe adapter: conformance', () => {
  const h = harness();

  it('runs every scenario but typed text', () => {
    expect(scenarioNames(h)).toEqual(['open-stop', 'speech-off', 'abort-while-opening', 'refused-while-opening', 'manual-end', 'manual-cancel', 'server-close', 'reconnect']);
  });

  it.each(scenarioNames(h))('%s', async (name) => {
    const report = await runScenario(h, name);
    expect(report.violations).toEqual([]);
    expect(report.problems).toEqual([]);
  });
});

describe('the Gemini Transcribe adapter: opening', () => {
  it("dials the Live endpoint with the key, reads binary frames as ArrayBuffers, and sends this leg's setup once the socket opens", () => {
    const h = startTranscribe();
    expect(h.socket().url).toBe(liveUrl(KEY.apiKey));
    expect(h.socket().binaryType).toBe('arraybuffer');
    h.socket().open();
    expect(h.socket().sent).toEqual([setupFrame(h.config)]);
  });

  it('resolves once the server answers the setup, over a websocket, framing what it asked for and emitting no content', async () => {
    const h = startTranscribe();
    let resolved = false;
    void h.starting.then(() => { resolved = true; });
    h.socket().open();
    await flush();
    expect(resolved).toBe(false);
    h.socket().receive(SERVER.setupComplete());
    const session = await h.starting;
    expect(session.info).toEqual({ transport: 'websocket' });
    expect(h.frames('session.opened')).toEqual([{ model: 'gemini-transcribe-live-1', manual: false, languages: ['en-US'], vocabulary: 0 }]);
    expect(h.frameTypes('in')).toEqual(['server.setup_complete']);
    expect(h.content()).toEqual([]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
  });

  it('frames manual turns, a detected language and the word count, never the words', async () => {
    const h = await liveTranscribe({ context: { ...DETECTED, turns: 'manual' }, config: { vocabulary: ['Sokuji', 'Kizuna'] } });
    expect(h.frames('session.opened')).toEqual([{ model: 'gemini-transcribe-live-1', manual: true, languages: [], vocabulary: 2 }]);
    expect(h.socket().sent[0]).toBe(setupFrame(h.config));
  });

  it('a close before the setup is answered rejects the start in words, emitting nothing and leaving no timer', async () => {
    const h = startTranscribe();
    h.socket().open();
    h.socket().serverClose(1008, 'API key not valid. Please pass a valid API key.');
    const error = await h.starting.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterStartError);
    expect(error).toMatchObject({ code: 'auth', message: '[Gemini 1008] API key not valid. Please pass a valid API key.' });
    expect(h.log).toEqual([]);
    expect(h.timers()).toBe(0);
  });

  it('an abort while opening rejects with its reason, closes the socket and emits nothing', async () => {
    const h = startTranscribe();
    h.socket().open();
    const reason = new Error('cancelled');
    h.controller.abort(reason);
    await expect(h.starting).rejects.toBe(reason);
    expect(h.socket().closedByClient).not.toBeNull();
    expect(h.log).toEqual([]);
    expect(h.timers()).toBe(0);
  });

  it("the start's signal aborted once the start resolved leaves the session running, its handover with it", async () => {
    const h = await liveTranscribe();
    h.controller.abort(new Error('cancelled'));
    await flush();
    expect(h.socket().closedByClient).toBeNull();
    const pcm = new Int16Array(4);
    h.session.appendAudio(pcm);
    expect(h.socket().sent.slice(1)).toEqual([audioFrame(pcm)]);
    h.socket().receive(SERVER.final('Still here.'));
    expect(h.of('segmentClosed')).toHaveLength(1);
    expect(h.of('failed')).toEqual([]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    // The spare opens on the session's own signal, not the start's, and the stop still reaches it as it opens.
    h.clock.advance(HANDOVER_AT_MS);
    expect(h.sockets.all).toHaveLength(2);
    const spare = h.socket();
    expect(spare.closedByClient).toBeNull();
    await h.session.stop();
    expect(spare.closedByClient).not.toBeNull();
    expect(h.timers()).toBe(0);
  });

  it('a start whose signal already aborted opens no socket', async () => {
    const sockets = fakeSockets();
    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    const starting = createGeminiTranscribeAdapter({ openSocket: sockets.create }).start(
      { context: AUTO_CTX, config: configFor(), credentials: KEY, clock: createVirtualClock(0), signal: controller.signal },
      recordEvents().events,
    );
    await expect(starting).rejects.toBe(reason);
    expect(sockets.all).toEqual([]);
  });

  it("through the app's own socket, a browser that will not open it rejects the start in fixed words, never its own, which quote the key", async () => {
    vi.stubGlobal('WebSocket', RefusingWebSocket);
    try {
      const { clock, timers } = trackedClock();
      const { events, log } = recordEvents();
      // No opener injected: the seam the app uses, reading the stubbed global.
      const error = await createGeminiTranscribeAdapter().start(
        { context: AUTO_CTX, config: configFor(), credentials: KEY, clock, signal: new AbortController().signal },
        events,
      ).then(() => null, (e: unknown) => e);
      expect(error).toMatchObject({ message: 'The browser would not open the socket (SyntaxError).' });
      for (const needle of [liveUrl(KEY.apiKey), KEY.apiKey, 'generativelanguage.googleapis.com']) expect(String(error)).not.toContain(needle);
      expect(log).toEqual([]);
      expect(timers()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the Gemini Transcribe adapter: one session', () => {
  it('sends audio as realtime input, with no frame per chunk', async () => {
    const h = await liveTranscribe();
    const pcm = new Int16Array([9, 1, 2, 3]).subarray(1);
    h.session.appendAudio(pcm);
    expect(h.socket().sent.slice(1)).toEqual([audioFrame(pcm)]);
    expect(h.frameTypes('out')).toEqual(['session.opened']);
  });

  it('interims grow one source segment and the final closes it; only the final is framed', async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.socket().receive(SERVER.interim('Hello there'));
    h.socket().receive(SERVER.final('Hello there.'));
    expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Hello' }],
      ['segmentText', { ref: 0, text: 'Hello there' }],
      ['segmentText', { ref: 0, text: 'Hello there.' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    expect(h.frames('server_content.input_transcription')).toEqual([{ text: 'Hello there.' }]);
    expect(h.frameTypes('in')).toEqual(['server.setup_complete', 'server_content.input_transcription']);
  });

  it("a detected source takes the final's language; a fixed one does not", async () => {
    const detected = await liveTranscribe({ context: DETECTED });
    detected.socket().receive(SERVER.final('Bonjour.', 'fr'));
    expect(detected.of('segmentText').map((e) => e.payload)).toEqual([{ ref: 0, text: 'Bonjour.', language: 'fr' }]);
    expect(detected.frames('server_content.input_transcription')).toEqual([{ text: 'Bonjour.', languageCode: 'fr' }]);

    const fixed = await liveTranscribe();
    fixed.socket().receive(SERVER.final('Bonjour.', 'fr'));
    expect(fixed.of('segmentText').map((e) => e.payload)).toEqual([{ ref: 0, text: 'Bonjour.' }]);
  });

  it("the server's voice activity is framed and marks the stretches: a final that never comes closes the segment as it stands", async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Ask what you can do.'));
    h.socket().receive(SERVER.activity('ACTIVITY_END'));
    expect(h.frames('server.voice_activity')).toEqual([{ type: 'ACTIVITY_START' }, { type: 'ACTIVITY_END' }]);
    h.clock.advance(FINAL_STALL_MS);
    expect(h.content().map((e) => e.kind)).toEqual(['segmentOpened', 'segmentText', 'segmentClosed']);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
  });

  it('says in the Logs when the stall closes a segment, when a late final is dropped or cut, and when a final leaves shown text standing; never per interim', async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Ask what you can do'));
    h.socket().receive(SERVER.activity('ACTIVITY_END'));
    h.clock.advance(FINAL_STALL_MS);
    expect(h.frames('segment.stalled')).toEqual([{ ref: 0 }]);
    h.socket().receive(SERVER.final('Ask not what you can do.'));
    expect(h.frames('segment.late_final')).toEqual([{ action: 'dropped' }]);
    // A final for only the first sentence the interims showed: the rest is kept, and a later final repeating it is cut.
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Good morning, everyone. Sure, the build is ready.'));
    h.socket().receive(SERVER.final('Good morning everyone.'));
    expect(h.frames('segment.final_partial')).toEqual([{ ref: 1, kept: 'tail' }]);
    h.socket().receive(SERVER.final('Sure, the build is ready. Then we ship.'));
    expect(h.frames('segment.late_final')).toEqual([{ action: 'dropped' }, { action: 'cut' }]);
    expect(h.of('segmentText').map((e) => e.payload)).toEqual([
      { ref: 0, text: 'Ask what you can do' },
      { ref: 1, text: 'Good morning, everyone. Sure, the build is ready.' },
      { ref: 1, text: 'Good morning everyone. Sure, the build is ready.' },
      { ref: 2, text: 'Then we ship.' },
    ]);
    expect(h.of('frame').filter((e) => e.payload.type.startsWith('segment.')).map((e) => e.payload.direction)).toEqual(['in', 'in', 'in', 'in']);
    expect(checkConformance(h.log, AUTO_CTX)).toEqual([]);
  });

  it('frames usage metadata', async () => {
    const h = await liveTranscribe();
    h.socket().receive(serverFrame({ usageMetadata: { totalTokenCount: 12 } }));
    expect(h.frames('server.usage_metadata')).toEqual([{ totalTokenCount: 12 }]);
    expect(h.content()).toEqual([]);
  });

  it('offers no typed text: appendText sends and emits nothing', async () => {
    const h = await liveTranscribe();
    const before = h.log.length;
    h.session.appendText('typed words');
    expect(h.socket().sent).toHaveLength(1);
    expect(h.log).toHaveLength(before);
    expect(h.session.setSpeech).toBeUndefined();
    expect(h.session.agentText).toBeUndefined();
  });
});

describe('the Gemini Transcribe adapter: manual turns', () => {
  it('a press sends activityStart and a release activityEnd, each framed; the final closes the press', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.session.beginTurn();
    h.session.appendAudio(new Int16Array(4));
    h.session.endTurn();
    h.session.endTurn();
    expect(h.socket().sent.slice(1)).toEqual([ACTIVITY_START, audioFrame(new Int16Array(4)), ACTIVITY_END]);
    expect(h.of('frame').filter((e) => e.payload.direction === 'out' && e.payload.type !== 'session.opened').map((e) => e.payload)).toEqual([
      { direction: 'out', type: 'realtime_input.activity_start' },
      { direction: 'out', type: 'realtime_input.activity_end' },
    ]);
    h.socket().receive(SERVER.final('Hello.'));
    expect(h.content().map((e) => e.kind)).toEqual(['segmentOpened', 'segmentText', 'segmentClosed']);
  });

  it("a cancel sends activityEnd, framed as cancelled, takes the press's segment back, and drops its late final even after a quick re-press", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    // The server says the press's speech began (about 40 ms on): its words follow.
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Hel'));
    h.session.cancelTurn();
    expect(h.socket().sent.slice(1)).toEqual([ACTIVITY_START, ACTIVITY_END]);
    expect(h.frames('realtime_input.activity_end')).toEqual([{ cancelled: true }]);
    expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Hel' }],
      ['segmentText', { ref: 0, ...TAKEN_BACK }],
      ['segmentClosed', { ref: 0 }],
    ]);
    const n = h.content().length;
    // The re-press: the cancelled press's final comes before the server says the new speech began.
    h.session.beginTurn();
    h.socket().receive(SERVER.final('Hello'));
    expect(h.content()).toHaveLength(n);
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Again'));
    expect(h.content().slice(n).map((e) => e.payload)).toEqual([{ ref: 1, side: 'source' }, { ref: 1, text: 'Again' }]);
  });

  describe("in the server's order: a press's final, then its end, then the next press's start", () => {
    /** Press 1 said "Hello" and was released; press 2 began and was released without voice before the server answered anything more. */
    async function cancelledBeforeAnything() {
      const h = await liveTranscribe({ context: MANUAL });
      const server = (...frames: ArrayBuffer[]) => { for (const frame of frames) h.socket().receive(frame); };
      h.session.beginTurn();
      server(SERVER.activity('ACTIVITY_START'), SERVER.interim('Hello'));
      h.session.endTurn();
      h.session.beginTurn();
      h.session.cancelTurn();
      return { ...h, server };
    }

    it("a press cancelled before the press before it has its final leaves that press's row: its final closes it, and nothing of the cancelled press shows", async () => {
      const h = await cancelledBeforeAnything();
      h.server(
        SERVER.final('Hello.'), SERVER.activity('ACTIVITY_END'),
        SERVER.activity('ACTIVITY_START'), SERVER.interim('uh'), SERVER.final('Uh.'), SERVER.activity('ACTIVITY_END'),
      );
      h.clock.advance(FINAL_STALL_MS);
      expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
        ['segmentOpened', { ref: 0, side: 'source' }],
        ['segmentText', { ref: 0, text: 'Hello' }],
        ['segmentText', { ref: 0, text: 'Hello.' }],
        ['segmentClosed', { ref: 0 }],
      ]);
      expect(h.socket().sent.slice(1)).toEqual([ACTIVITY_START, ACTIVITY_END, ACTIVITY_START, ACTIVITY_END]);
      expect(h.timers()).toBe(HANDOVER_TIMERS);
      expect(checkConformance(h.log, MANUAL)).toEqual([]);
    });

    it("the same with the first press's final never coming: its row closes by its stall as it stands, and the cancelled press's words are still dropped", async () => {
      const h = await cancelledBeforeAnything();
      h.server(SERVER.activity('ACTIVITY_END'), SERVER.activity('ACTIVITY_START'), SERVER.interim('uh'), SERVER.final('Uh.'), SERVER.activity('ACTIVITY_END'));
      expect(h.of('segmentClosed')).toEqual([]);
      h.clock.advance(FINAL_STALL_MS);
      expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
        ['segmentOpened', { ref: 0, side: 'source' }],
        ['segmentText', { ref: 0, text: 'Hello' }],
        ['segmentClosed', { ref: 0 }],
      ]);
      expect(h.frames('segment.stalled')).toEqual([{ ref: 0 }]);
      expect(h.timers()).toBe(HANDOVER_TIMERS);
      expect(checkConformance(h.log, MANUAL)).toEqual([]);
    });

    it("a press cancelled after its start and words, the first press's final missing: its words go, the first press's row closes at the cancel as it was, and the late final is dropped", async () => {
      const h = await liveTranscribe({ context: MANUAL });
      const server = (...frames: ArrayBuffer[]) => { for (const frame of frames) h.socket().receive(frame); };
      h.session.beginTurn();
      server(SERVER.activity('ACTIVITY_START'), SERVER.interim('Hello'));
      h.session.endTurn();
      // The first press's end, its final missing: that final will not come later.
      server(SERVER.activity('ACTIVITY_END'));
      h.session.beginTurn();
      server(SERVER.activity('ACTIVITY_START'), SERVER.interim('uh'));
      h.session.cancelTurn();
      expect(h.of('segmentClosed').map((e) => e.payload)).toEqual([{ ref: 0 }]);
      expect(h.frames('segment.stalled')).toEqual([{ ref: 0 }]);
      // The cancelled press's final, about 0.3 s on, before any stall.
      h.clock.advance(300);
      server(SERVER.final('Uh.'), SERVER.activity('ACTIVITY_END'));
      h.clock.advance(FINAL_STALL_MS);
      expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
        ['segmentOpened', { ref: 0, side: 'source' }],
        ['segmentText', { ref: 0, text: 'Hello' }],
        ['segmentText', { ref: 0, text: 'Hello uh' }],
        ['segmentText', { ref: 0, text: 'Hello' }],
        ['segmentClosed', { ref: 0 }],
      ]);
      expect(h.timers()).toBe(HANDOVER_TIMERS);
      expect(checkConformance(h.log, MANUAL)).toEqual([]);
    });

    it("a press whose start never came is forgotten at the next press: that press's start is its own, and a cancel takes its words back", async () => {
      const h = await liveTranscribe({ context: MANUAL });
      const server = (...frames: ArrayBuffer[]) => { for (const frame of frames) h.socket().receive(frame); };
      h.session.beginTurn();
      h.session.endTurn();
      h.session.beginTurn();
      server(SERVER.activity('ACTIVITY_START'), SERVER.interim('uh'));
      h.session.cancelTurn();
      server(SERVER.final('Uh.'), SERVER.activity('ACTIVITY_END'));
      expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
        ['segmentOpened', { ref: 0, side: 'source' }],
        ['segmentText', { ref: 0, text: 'uh' }],
        ['segmentText', { ref: 0, ...TAKEN_BACK }],
        ['segmentClosed', { ref: 0 }],
      ]);
      expect(checkConformance(h.log, MANUAL)).toEqual([]);
    });

    it('a single press cancelled after its start is taken back whole, its late final dropped', async () => {
      const h = await liveTranscribe({ context: MANUAL });
      h.session.beginTurn();
      h.socket().receive(SERVER.activity('ACTIVITY_START'));
      h.socket().receive(SERVER.interim('Hel'));
      h.session.cancelTurn();
      h.socket().receive(SERVER.final('Hello'));
      h.socket().receive(SERVER.activity('ACTIVITY_END'));
      expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
        ['segmentOpened', { ref: 0, side: 'source' }],
        ['segmentText', { ref: 0, text: 'Hel' }],
        ['segmentText', { ref: 0, ...TAKEN_BACK }],
        ['segmentClosed', { ref: 0 }],
      ]);
    });

    it("a cancelled press's final that comes seconds late is still dropped, and the Logs say so: it opens no row of its own", async () => {
      const h = await liveTranscribe({ context: MANUAL });
      h.session.beginTurn();
      h.socket().receive(SERVER.activity('ACTIVITY_START'));
      h.socket().receive(SERVER.interim('Hel'));
      h.session.cancelTurn();
      const n = h.content().length;
      h.clock.advance(FINAL_STALL_MS * 3);
      h.socket().receive(SERVER.interim('Hello'));
      h.socket().receive(SERVER.final('Hello.'));
      h.socket().receive(SERVER.activity('ACTIVITY_END'));
      expect(h.content()).toHaveLength(n);
      expect(h.frames('segment.cancelled_final')).toEqual([{}]);
      h.session.beginTurn();
      h.socket().receive(SERVER.activity('ACTIVITY_START'));
      h.socket().receive(SERVER.interim('Again'));
      expect(h.content().slice(n).map((e) => e.payload)).toEqual([{ ref: 1, side: 'source' }, { ref: 1, text: 'Again' }]);
      expect(checkConformance(h.log, MANUAL)).toEqual([]);
    });
  });

  it("a press cancelled without voice after the press before it closed leaves that press's row as its final left it, and its own late final is dropped", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Hello'));
    h.session.endTurn();
    // The server says a press's final just before its end.
    h.socket().receive(SERVER.final('Hello.'));
    h.socket().receive(SERVER.activity('ACTIVITY_END'));
    // A second press, released without voice.
    h.session.beginTurn();
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.session.cancelTurn();
    h.socket().receive(SERVER.final('Uh.'));
    h.socket().receive(SERVER.activity('ACTIVITY_END'));
    h.clock.advance(FINAL_STALL_MS);
    expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Hello' }],
      ['segmentText', { ref: 0, text: 'Hello.' }],
      ['segmentClosed', { ref: 0 }],
    ]);
    expect(h.socket().sent.slice(1)).toEqual([ACTIVITY_START, ACTIVITY_END, ACTIVITY_START, ACTIVITY_END]);
    expect(h.frames('realtime_input.activity_end')).toEqual([undefined, { cancelled: true }]);
    expect(h.timers()).toBe(HANDOVER_TIMERS);
    expect(checkConformance(h.log, MANUAL)).toEqual([]);
  });

  it("a re-press after a cancel whose final never comes shows at once, once the server hears its speech", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.session.cancelTurn();
    h.session.beginTurn();
    h.socket().receive(SERVER.activity('ACTIVITY_START'));
    h.socket().receive(SERVER.interim('Yes'));
    expect(h.content().map((e) => e.payload)).toEqual([{ ref: 0, side: 'source' }, { ref: 0, text: 'Yes' }]);
  });

  it("the key does not mark the stretches: a press alone leaves a pending stall as it is", async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.socket().receive(SERVER.interim('Ask what you can do.'));
    h.socket().receive(SERVER.activity('ACTIVITY_END'));
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    h.session.beginTurn();
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    h.session.endTurn();
    expect(h.timers()).toBe(HANDOVER_TIMERS + 1);
    h.clock.advance(FINAL_STALL_MS);
    expect(h.content().map((e) => e.kind)).toEqual(['segmentOpened', 'segmentText', 'segmentClosed']);
  });

  it('under automatic turns a press, a release and a cancel send and frame nothing', async () => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.session.beginTurn();
    h.session.endTurn();
    h.session.beginTurn();
    h.session.cancelTurn();
    expect(h.socket().sent).toHaveLength(1);
    expect(h.frameTypes('out')).toEqual(['session.opened']);
    expect(h.content().map((e) => e.kind)).toEqual(['segmentOpened', 'segmentText']);
  });
});

describe('the Gemini Transcribe adapter: an unasked close that ends the leg', () => {
  it.each([
    [1008, 'Policy violation.', 'connection_lost'],
    [1007, 'Request contains an invalid argument.', 'connection_lost'],
    [1008, '', 'connection_lost'],
    [1008, 'API key expired. Please renew the API key.', 'auth'],
    [1011, 'You exceeded your current quota.', 'rate_limit'],
  ] as const)('a close %i "%s" after the setup closes the open segment as it stands, then fails the leg as %s', async (code, reason, expected) => {
    const h = await liveTranscribe();
    h.socket().receive(SERVER.interim('Hello'));
    h.socket().serverClose(code, reason);
    await flush();
    expect(h.content().map((e) => [e.kind, e.payload])).toEqual([
      ['segmentOpened', { ref: 0, side: 'source' }],
      ['segmentText', { ref: 0, text: 'Hello' }],
      ['segmentClosed', { ref: 0 }],
      ['failed', { code: expected, message: `[Gemini ${code}] ${reason || 'the connection closed'}`, drop: { cause: 'close', closeCode: code, retryable: false, managed: false } }],
    ]);
    expect(h.frames('session.closed')).toEqual([{ code, reason }]);
    expect(h.sockets.all).toHaveLength(1);
    expect(h.of('reconnecting')).toEqual([]);
    const n = h.log.length;
    h.session.appendAudio(new Int16Array(4));
    h.clock.advance(FINAL_STALL_MS * 2);
    await h.session.stop();
    expect(h.log).toHaveLength(n);
    expect(h.timers()).toBe(0);
  });
});

describe('the Gemini Transcribe adapter: stop', () => {
  it('closes the socket before it returns, leaves no timer, says nothing after, and is idempotent', async () => {
    const h = await liveTranscribe({ context: MANUAL });
    h.session.beginTurn();
    h.socket().receive(SERVER.interim('Hello'));
    h.socket().receive(SERVER.activity('ACTIVITY_END'));
    h.session.cancelTurn();
    expect(h.timers()).toBeGreaterThan(0);
    const n = h.log.length;
    const stopping = h.session.stop();
    expect(h.socket().closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(h.timers()).toBe(0);
    await stopping;
    await h.session.stop();
    h.session.appendAudio(new Int16Array(4));
    h.session.beginTurn();
    h.clock.advance(FINAL_STALL_MS * 2);
    await flush();
    expect(h.socket().sent).toEqual([setupFrame(h.config), ACTIVITY_START, ACTIVITY_END]);
    expect(h.log).toHaveLength(n);
  });
});
