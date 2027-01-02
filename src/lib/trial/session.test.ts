import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { PlaybackSpeed } from '../audio/speed/setting';
import type { RoutingSettings } from '../audio/routes';
import { SAMPLE_RATE, type AdapterEvents, type AdapterSession, type StartRequest } from '../contract/adapter';
import { createVirtualClock, type Clock } from '../contract/clock';
import type { LegName } from '../conversation/types';
import { shapeWith, withWhole } from '../plan/testing';
import type { RunnerDeps } from '../session/ports';
import type { RunShape } from '../session/types';
import { fakeFrameSource } from '../contract/testing/fakeFrames';
import { FAKE_WHOLE, fakeProvider } from '../../providers/fake/provider';
import { FAKE_DEFAULTS } from '../../providers/fake/settings';
import { createFakeSource, type FakeSource } from '../../providers/fake/source';
import { synthPcm } from '../../providers/fake/synth';
import { createTrialSession, type TrialDeps } from './session';
import type { TryPlan } from './types';

const PLAN: TryPlan = {
  stages: { transcription: 'fake', translation: 'fake', speech: 'fake' },
  here: { transcription: false, translation: false, speech: false }, tunes: [], tunesRelease: false,
  streams: false, speaks: true, polish: false, turnMode: 'auto', settings: {},
};

/** A source that speaks with pauses, each chunk unlike the others: a tone that never pauses would be its own background. */
function talker(clock: Clock, chunkMs = 100): FakeSource {
  const source = createFakeSource(clock, { chunkMs, voiced: true });
  return Object.assign(Object.create(Object.getPrototypeOf(source), Object.getOwnPropertyDescriptors(source)) as FakeSource, {
    onPcm: (listener: (pcm: Int16Array) => void) => {
      let n = 0;
      return source.onPcm((pcm) => {
        n += 1;
        const chunk = n % 5 === 0 ? new Int16Array(pcm.length) : pcm.slice();
        chunk[0] = n;
        listener(chunk);
      });
    },
  });
}

interface Options {
  shape?: Partial<Omit<RunShape, 'plan' | 'accounts'>>;
  routing?: Partial<RoutingSettings>;
  speed?: PlaybackSpeed;
  voiced?: boolean;
  /** Holds a leg's start until the returned promise resolves. */
  starting?: (leg: LegName) => Promise<void>;
  openSource?: RunnerDeps['openSource'];
  /** Anything else the caller hands over. */
  extra?: Record<string, unknown>;
}

/** What one leg's session of one run was given. */
interface Started {
  leg: LegName;
  events: AdapterEvents;
  request: StartRequest<unknown, unknown>;
  chunks: { at: number; pcm: Int16Array }[];
  turns: { at: number; call: 'begin' | 'end' | 'cancel' }[];
  stopped: boolean;
}

function setup(o: Options = {}) {
  const virtual = createVirtualClock(1000);
  let skew = 0;
  const clock: Clock = { now: () => virtual.now() + skew, setTimeout: virtual.setTimeout };
  const starts: Started[] = [];
  const sources: { leg: LegName; source: FakeSource }[] = [];
  const config = { stamp: 'mic-1', turnMode: 'auto' as RunShape['turnMode'] };

  const start = async (request: StartRequest<unknown, unknown>, events: AdapterEvents): Promise<AdapterSession> => {
    const leg: LegName = request.context.direction.source === 'en' ? 'speaker' : 'participant';
    await o.starting?.(leg);
    const s: Started = { leg, events, request, chunks: [], turns: [], stopped: false };
    starts.push(s);
    const turn = (call: Started['turns'][number]['call']) => () => { s.turns.push({ at: clock.now(), call }); };
    return {
      info: { transport: 'fake' },
      // Takes the buffer away, as an adapter that hands it to a worker does.
      appendAudio: (pcm) => { s.chunks.push({ at: clock.now(), pcm: structuredClone(pcm, { transfer: [pcm.buffer as ArrayBuffer] }) }); },
      appendText: () => {},
      beginTurn: turn('begin'), endTurn: turn('end'), cancelTurn: turn('cancel'),
      stop: async () => { s.stopped = true; },
    };
  };
  const provider = withWhole(fakeProvider, FAKE_WHOLE, { start });
  const readShape = () => shapeWith(provider, {
    settings: FAKE_DEFAULTS,
    credentials: { apiKey: '' },
    pair: { source: 'en', target: 'ja' },
    legs: ['speaker'],
    turnMode: config.turnMode,
    textOnly: false,
    participantSpeech: true,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
    },
    auth: { signedIn: false, getToken: async () => null },
    ...o.shape,
  });
  const routing = (): RoutingSettings => ({
    meeting: true,
    faceToFace: false,
    speak: { other: true, me: false, them: true },
    passthrough: config.turnMode === 'push-to-translate' ? { on: true, ratio: 1, gate: 'idle' } : { on: true, ratio: 0.3 },
    sinks: { other: {}, me: {}, them: {} },
    ...o.routing,
  });
  let ids = 0;
  const describeRun = vi.fn<TrialDeps['describe']>((shape) => ({ ...PLAN, turnMode: shape.turnMode }));
  const trial = createTrialSession({
    clock,
    platform: 'electron',
    readShape,
    ensureReady: async () => ({ state: 'ready', models: [] }),
    persistIfUnchanged: () => {},
    openSource: o.openSource ?? (async (leg) => {
      const source = o.voiced === false ? createFakeSource(clock) : talker(clock);
      sources.push({ leg, source });
      return source;
    }),
    newSessionId: () => `run${++ids}`,
    timeoutMs: 1000,
    ...(o.speed ? { speed: { read: () => o.speed! } } : {}),
    routing: { get: routing, subscribe: () => () => {} },
    stamp: () => config.stamp,
    describe: describeRun,
    ...o.extra,
  } as TrialDeps);
  const state = () => trial.state.getState();
  /** Lets the run's promises settle; its own timers stay where they are. */
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
  return {
    trial, clock, virtual, starts, sources, config, describeRun, state, flush,
    advance: (ms: number) => virtual.advance(ms),
    /** Time passes with no timer running: a blocked main thread. */
    stall: (ms: number) => { skew += ms; },
    /** The last run's session of a leg. */
    leg: (name: LegName = 'speaker') => starts.filter((s) => s.leg === name).slice(-1)[0],
    /** Records `ms` of sound, then finishes the recording. */
    async record(ms: number, side: LegName = 'speaker') {
      await trial.record(side);
      virtual.advance(ms);
      trial.finishRecording();
    },
    /** Time enough for a try to end by itself, and for its run to close. */
    async rest(ms = 130_000) {
      virtual.advance(ms);
      await flush();
    },
  };
}

const join = (chunks: readonly { pcm: Int16Array }[]) => Int16Array.from(chunks.flatMap(({ pcm }) => [...pcm]));
const tone = (ms: number) => synthPcm(ms);

/** One finished row with its translation. */
function say(events: AdapterEvents, ref: number, source: string, translation: string) {
  const origin = `o${ref}`;
  events.segmentOpened({ ref, side: 'source', origin });
  events.segmentText({ ref, text: source });
  events.segmentClosed({ ref, origin });
  events.segmentOpened({ ref: ref + 1, side: 'translation', origin });
  events.segmentText({ ref: ref + 1, text: translation });
  events.segmentClosed({ ref: ref + 1, origin });
}

afterEach(() => { vi.restoreAllMocks(); });

describe('trial session — recording and replaying', () => {
  it('the first try records while it runs', async () => {
    const h = setup();
    await h.trial.record('speaker');
    expect(h.state()).toMatchObject({ phase: 'recording', recording: null, live: null });
    h.advance(1000);
    say(h.leg().events, 1, 'Hello', 'やあ');
    h.leg().events.audio({ ref: 2, pcm: tone(500) });
    h.advance(1500);
    expect(h.state().live).toMatchObject({ side: 'speaker', startedAt: 1100, trace: expect.arrayContaining([expect.objectContaining({ kind: 'segmentText' })]) });
    h.trial.finishRecording();
    expect(h.state()).toMatchObject({ phase: 'finishing', recording: { side: 'speaker', stamp: 'mic-1', turnMode: 'auto', presses: [] } });
    await h.rest();
    const { recording, tries, live, phase } = h.state();
    expect({ phase, live }).toEqual({ phase: 'idle', live: null });
    expect(tries).toHaveLength(1);
    expect(tries[0]).toMatchObject({ recordingId: recording!.id, side: 'speaker', startedAt: 1100, end: 'quiet', disturbed: null, plan: PLAN });
    expect(recording!.pcm).toEqual(join(h.leg().chunks.slice(0, 25)));
    // Sound is counted in the trace, never kept there.
    expect(tries[0].trace.slice(-1)[0]).toEqual({ at: 2000, leg: 'speaker', kind: 'audio', ref: 2, samples: 12_000, silent: false });
    expect(tries[0].heard).toEqual([{ leg: 'speaker', voice: 'speaker', ref: 2, index: 0, arrivedAt: 2000, startAt: expect.closeTo(2050), endAt: expect.closeTo(2550) }]);
    expect(tries[0].played).toEqual([{ feed: 'speaker', atMs: expect.closeTo(2050), pcm: tone(500) }]);
    expect(h.virtual.pending()).toBe(0);
  });

  it('says from its start whose sound a try is about, and whether it is run again', async () => {
    const h = setup();
    expect(h.trial.attempt()).toBeNull();
    await h.record(2500);
    expect(h.trial.attempt()).toEqual({ side: 'speaker', replay: false });
    await h.rest();
    const connecting: unknown[] = [];
    h.trial.state.subscribe((now) => { if (now.phase === 'connecting') connecting.push(h.trial.attempt()); });
    await h.trial.again();
    expect(connecting).toEqual([{ side: 'speaker', replay: true }]);
    h.trial.abandon();
  });

  it('again() replays the same samples', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    const first = h.leg().chunks;
    await h.trial.again();
    expect(h.state().phase).toBe('replaying');
    expect(h.sources).toHaveLength(1);
    await h.rest();
    const second = h.leg().chunks;
    expect(second).not.toBe(first);
    const length = h.state().recording!.pcm.length;
    expect(join(second).slice(0, length)).toEqual(join(first).slice(0, length));
    const { tries, recording } = h.state();
    expect(tries.map((t) => [t.recordingId, t.end])).toEqual([[recording!.id, 'quiet'], [recording!.id, 'quiet']]);
    expect(tries[0].id).not.toBe(tries[1].id);
    expect(tries[1].ranMs).toBe(tries[0].ranMs);
  });

  it('a replay sends as much at a time as the microphone did', async () => {
    const h = setup({ openSource: async () => talker(h.clock, 40) });
    await h.record(2400);
    await h.rest();
    await h.trial.again();
    h.advance(1000);
    expect(h.leg().chunks[0].pcm).toHaveLength(SAMPLE_RATE * 0.04);
    // Each try says it of its own run.
    expect([h.state().tries[0].chunkMs, h.state().live!.chunkMs]).toEqual([40, 40]);
    h.trial.abandon();
  });

  it.each([['a shorter first chunk', 20], ['chunks of one size', 40]])('held sound is the same in a replay with %s', async (_, firstMs) => {
    const h = setup({
      openSource: async () => {
        const source = talker(h.clock, 40);
        let n = 0;
        return Object.assign(source, { onPcm: ((listen) => (listener: (pcm: Int16Array) => void) => listen((pcm) => listener(n++ === 0 ? pcm.slice(0, (pcm.length * firstMs) / 40) : pcm)))(source.onPcm) });
      },
    });
    h.config.turnMode = 'push-to-talk';
    await h.trial.record('speaker');
    h.advance(50);
    h.trial.press();
    h.advance(2000);
    h.trial.release();
    h.advance(500);
    h.trial.finishRecording();
    const first = h.leg();
    await h.rest();
    await h.trial.again();
    await h.rest();
    expect(h.leg()).not.toBe(first);
    expect(join(h.leg().chunks)).toEqual(join(first.chunks));
  });

  it('a try says how long its own first chunk was, when the microphone’s first was shorter than the rest', async () => {
    const h = setup({
      openSource: async () => {
        const source = talker(h.clock, 40);
        let n = 0;
        return Object.assign(source, { onPcm: ((listen) => (listener: (pcm: Int16Array) => void) => listen((pcm) => listener(n++ === 0 ? pcm.slice(0, pcm.length / 2) : pcm)))(source.onPcm) });
      },
    });
    await h.record(2400);
    await h.rest();
    await h.trial.again();
    h.advance(1000);
    expect([h.state().tries[0].chunkMs, h.state().live!.chunkMs]).toEqual([20, 20]);
    h.trial.abandon();
  });

  it('recording starts only once the run is live', async () => {
    let connect!: () => void;
    const h = setup({
      shape: { legs: ['speaker', 'participant'] },
      starting: (leg) => (leg === 'participant' ? new Promise((resolve) => { connect = resolve; }) : Promise.resolve()),
    });
    const recording = h.trial.record('speaker');
    await h.flush();
    h.advance(3000);
    // The speaker's leg is connected, the other's is not.
    expect(h.starts.map((s) => s.leg)).toEqual(['speaker']);
    expect(h.state().phase).toBe('connecting');
    expect(h.leg().chunks).toEqual([]);
    connect();
    await recording;
    expect(h.state().phase).toBe('recording');
    h.advance(2000);
    h.trial.finishRecording();
    expect(h.state().recording!.pcm).toHaveLength(2 * SAMPLE_RATE);
    h.trial.abandon();
  });

  it('the run gets the shape of a session, without review and screen capture', async () => {
    const h = setup({ shape: { reviewSpeech: true, frames: fakeFrameSource() } });
    await h.trial.record('speaker');
    const [shape, side] = h.describeRun.mock.calls[0];
    expect(shape.reviewSpeech).toBe(false);
    expect('frames' in shape).toBe(false);
    expect(side).toBe('speaker');
    expect(h.leg().request.frames).toBeUndefined();
    h.trial.abandon();
  });

  it('a silent recording makes no try', async () => {
    const h = setup({ voiced: false });
    await h.record(3000);
    await h.flush();
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: 'nothing-heard' });
    expect(h.sources[0].source.stopped).toBe(true);
    expect(h.virtual.pending()).toBe(0);
  });

  it('a new recording replaces the last one only when something was said', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    const first = h.state().recording;
    await h.record(500);
    await h.flush();
    expect(h.state()).toMatchObject({ phase: 'idle', problem: 'too-short' });
    expect(h.state().recording).toBe(first);
    await h.record(2500);
    expect(h.state()).toMatchObject({ problem: null });
    expect(h.state().recording).not.toBe(first);
    h.trial.abandon();
  });

  it('a source that ends after 2 s keeps the recording, before 2 s does not', async () => {
    const h = setup();
    await h.trial.record('speaker');
    h.advance(1900);
    h.sources[0].source.end('unplugged');
    await h.flush();
    expect(h.state()).toMatchObject({ phase: 'idle', recording: null, tries: [], problem: null });
    expect(h.trial.runner.state.getState()).toMatchObject({ lastEnd: { reason: 'source-ended' } });

    await h.trial.record('speaker');
    h.advance(2100);
    h.sources[1].source.end('unplugged');
    await h.flush();
    expect(h.state().recording!.pcm).toHaveLength(2.1 * SAMPLE_RATE);
    expect(h.state().tries).toEqual([expect.objectContaining({ end: 'failed', notice: expect.objectContaining({ code: 'source_ended' }) })]);
    expect(h.virtual.pending()).toBe(0);
  });

  it('recordingSoFar() is the recording as it grows, then the finished one', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    expect(h.trial.recordingSoFar()).toBeNull();
    await h.trial.record('speaker');
    expect(h.trial.recordingSoFar()).toBeNull();
    h.advance(600);
    h.trial.press();
    h.advance(1000);
    const early = h.trial.recordingSoFar()!;
    expect(early).toMatchObject({ id: h.state().live!.recordingId, side: 'speaker', turnMode: 'push-to-talk', stamp: 'mic-1', presses: [{ downMs: 500, upMs: 1500 }] });
    expect(early.pcm).toHaveLength(1.6 * SAMPLE_RATE);
    const then = early.pcm.slice();
    // A look costs no copy.
    expect(h.trial.recordingSoFar()!.pcm.buffer).toBe(early.pcm.buffer);
    h.trial.release();
    h.advance(1400);
    h.trial.finishRecording();
    const { recording } = h.state();
    expect(recording).toMatchObject({ id: early.id });
    expect(recording!.presses).toEqual([{ downMs: 500, upMs: 1500 }]);
    expect(recording!.pcm.slice(0, then.length)).toEqual(then);
    expect(early.pcm).toEqual(then);
    expect(h.trial.recordingSoFar()).toBe(recording);
    await h.rest();
    expect(h.trial.recordingSoFar()).toBeNull();
    await h.trial.again();
    h.advance(100);
    expect(h.trial.recordingSoFar()).toBe(recording);
    h.trial.abandon();
    expect(h.trial.recordingSoFar()).toBeNull();
  });

  it('a recording stays as long as a kept try ran over it, and again() takes the last one', async () => {
    const h = setup({ shape: { legs: ['speaker', 'participant'] } });
    await h.record(2500);
    await h.rest();
    const mine = h.state().recording!;
    await h.record(3000, 'participant');
    const theirs = h.state().recording!;
    expect(h.state().recordings).toEqual([mine, theirs]);
    await h.rest();
    for (let i = 0; i < 8; i++) {
      await h.trial.again();
      await h.rest();
    }
    expect(h.state().tries.map((t) => [t.side, t.recordingId])).toEqual([['speaker', mine.id], ...Array.from({ length: 9 }, () => ['participant', theirs.id])]);
    expect(h.state().recordings).toEqual([mine, theirs]);
    await h.trial.again();
    await h.rest();
    expect(h.state().recordings).toEqual([theirs]);
    expect(h.state().recording).toBe(theirs);
  });

  it('a changed stamp refuses again()', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    h.config.stamp = 'mic-2';
    await h.trial.again();
    expect(h.state()).toMatchObject({ phase: 'idle', tries: [expect.anything()] });
    expect(h.starts).toHaveLength(1);
  });

  it('the other side: its source is recorded and the speaker’s is silent', async () => {
    const h = setup({ shape: { legs: ['speaker', 'participant'] } });
    await h.trial.record('participant');
    expect(h.sources.map((s) => s.leg)).toEqual(['participant']);
    h.advance(2500);
    h.leg('participant').events.audio({ ref: 1, pcm: tone(300) });
    h.trial.finishRecording();
    expect(h.leg('participant').chunks).toHaveLength(25);
    expect(h.leg('speaker').chunks).toEqual([]);
    h.advance(1000);
    // Only the tried side counts: this keeps nothing alive.
    h.leg('speaker').events.segmentOpened({ ref: 1, side: 'source' });
    await h.rest(10_000);
    expect(h.state().tries).toEqual([expect.objectContaining({
      side: 'participant', end: 'quiet',
      heard: [expect.objectContaining({ leg: 'participant', voice: 'participant', ref: 1 })],
      played: [expect.objectContaining({ feed: 'participant' })],
    })]);
  });

  it('a side the line-up does not run is not recorded', async () => {
    const h = setup();
    await h.trial.record('participant');
    expect(h.state().phase).toBe('idle');
    expect(h.starts).toEqual([]);
  });
});

describe('trial session — the end of a try', () => {
  it('ends 5 s after the last sound or text', async () => {
    const h = setup();
    await h.record(2500);
    const finishedAt = h.clock.now();
    h.advance(3000);
    say(h.leg().events, 1, 'Hello', 'やあ');
    h.leg().events.audio({ ref: 2, pcm: tone(2000) });
    // 50 ms of lead, 2 s of sound, then 5 s of quiet.
    h.advance(7049);
    expect(h.state().phase).toBe('finishing');
    expect(h.state().tries).toEqual([]);
    h.advance(2);
    expect(h.state().tries[0]).toMatchObject({ end: 'quiet', ranMs: expect.closeTo(finishedAt + 3000 + 7050 - 1100, 0) });
    await h.flush();
    expect(h.state().phase).toBe('idle');
    expect(h.virtual.pending()).toBe(0);
  });

  it('a growing translation or an open row keeps it alive', async () => {
    const h = setup({ extra: { describe: () => ({ ...PLAN, speaks: false }) } });
    await h.record(2500);
    const { events } = h.leg();
    events.segmentOpened({ ref: 1, side: 'translation' });
    h.advance(30_000);
    expect(h.state().phase).toBe('finishing');
    for (let i = 1; i <= 5; i++) {
      events.segmentText({ ref: 1, text: 'a'.repeat(i) });
      h.advance(4000);
    }
    events.segmentClosed({ ref: 1 });
    h.advance(4999);
    expect(h.state().tries).toEqual([]);
    h.advance(1);
    expect(h.state().tries).toEqual([expect.objectContaining({ end: 'quiet' })]);
  });

  it('silent samples do not keep it alive', async () => {
    const h = setup();
    await h.record(2500);
    for (let i = 0; i < 49; i++) {
      h.leg().events.audio({ pcm: new Int16Array(SAMPLE_RATE / 10).fill(20) });
      h.advance(100);
    }
    expect(h.state().tries).toEqual([]);
    h.advance(100);
    const [t] = h.state().tries;
    expect(t).toMatchObject({ end: 'quiet', heard: [], played: [] });
    expect(t.trace).toHaveLength(49);
    expect(t.trace[0]).toMatchObject({ kind: 'audio', silent: true });
  });

  it('waits 20 s for the voice of a finished translation', async () => {
    const h = setup();
    await h.record(2500);
    const { events } = h.leg();
    say(events, 1, 'Hello', 'やあ');
    say(events, 3, 'Bye', 'またね');
    events.audio({ ref: 2, pcm: tone(300) });
    h.advance(15_000);
    // The second sentence's voice was slow: from here on nothing is missing.
    events.audio({ ref: 4, pcm: tone(300) });
    h.advance(5349);
    expect(h.state().tries).toEqual([]);
    h.advance(2);
    expect(h.state().tries).toEqual([expect.objectContaining({ end: 'quiet', heard: [expect.objectContaining({ ref: 2 }), expect.objectContaining({ ref: 4 })] })]);
  });

  it.each<[string, number, (events: AdapterEvents) => void, boolean?]>([
    ['no voice came', 20_000, () => {}],
    ['only silence came for it', 20_000, (e) => e.audio({ ref: 2, pcm: new Int16Array(2400) })],
    ['a piece of it ended without sound', 5000, (e) => e.speechPiece!({ ref: 2, receivedAt: 1, freeAt: 1, completeAt: 1 })],
    ['the service names no row for its sound', 5000, (e) => e.audio({ pcm: tone(10).fill(8000) })],
    ['the line-up does not speak', 5000, () => {}, false],
  ])('a finished translation, and %s: ends %i ms after the last of it', async (_, wait, then, speaks = true) => {
    const h = setup({ extra: { describe: () => ({ ...PLAN, speaks }) } });
    await h.record(2500);
    say(h.leg().events, 1, 'Hello', 'やあ');
    then(h.leg().events);
    h.advance(wait - 1);
    expect(h.state().tries).toEqual([]);
    // Sound plays a moment longer than the text.
    h.advance(100);
    expect(h.state().tries).toEqual([expect.objectContaining({ end: 'quiet' })]);
  });

  it('an empty translation waits for no voice', async () => {
    const h = setup();
    await h.record(2500);
    say(h.leg().events, 1, 'Hm', '');
    h.advance(5000);
    expect(h.state().tries).toHaveLength(1);
  });

  it('ends at 120 s after the recording and says limit', async () => {
    const h = setup();
    await h.record(2500);
    h.leg().events.segmentOpened({ ref: 1, side: 'source' });
    h.advance(119_999);
    expect(h.state().tries).toEqual([]);
    h.advance(1);
    await h.flush();
    expect(h.state()).toMatchObject({ phase: 'idle', tries: [{ end: 'limit' }] });
    expect(h.virtual.pending()).toBe(0);
  });

  it('stop() keeps what arrived and says stopped', async () => {
    const h = setup();
    await h.trial.record('speaker');
    h.advance(3000);
    h.leg().events.audio({ ref: 1, pcm: tone(1000) });
    h.leg().events.audio({ ref: 1, pcm: tone(1000) });
    h.advance(550);
    const stopped = h.trial.stop();
    expect(h.state()).toMatchObject({ phase: 'finishing', live: null, tries: [{ end: 'stopped', ranMs: 3550 - 100 }] });
    // What the service says while the run closes is not the try's.
    h.leg().events.segmentOpened({ ref: 9, side: 'source' });
    await stopped;
    const [t] = h.state().tries;
    expect(h.state().phase).toBe('idle');
    expect(t.trace).toHaveLength(2);
    // Of the two clips the first was heard for half a second, the second not at all.
    expect(t.heard).toEqual([expect.objectContaining({ index: 0, endAt: 4550 })]);
    expect(t.played!.map((c) => c.pcm.length)).toEqual([SAMPLE_RATE / 2]);
    expect(h.state().recording!.pcm).toHaveLength(3.5 * SAMPLE_RATE);
    expect(h.sources[0].source.stopped).toBe(true);
    expect(h.virtual.pending()).toBe(0);
  });

  it('stop() while it connects makes no try', async () => {
    const h = setup({ starting: () => new Promise(() => {}) });
    void h.trial.record('speaker').catch(() => {});
    await h.flush();
    const stopped = h.trial.stop();
    await h.flush();
    h.advance(5000);
    await h.flush();
    h.advance(5000);
    await stopped;
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null });
    expect(h.sources[0].source.stopped).toBe(true);
  });

  it('a failed run keeps its trace and notice', async () => {
    const h = setup();
    await h.trial.record('speaker');
    h.advance(2500);
    say(h.leg().events, 1, 'Hello', 'やあ');
    h.leg().events.failed({ message: 'quota used up', code: 'quota' });
    expect(h.state().phase).toBe('finishing');
    await h.flush();
    const { phase, recording, tries } = h.state();
    expect(phase).toBe('idle');
    expect(h.state().failure).toBeUndefined();
    expect(tries).toEqual([expect.objectContaining({ end: 'failed', recordingId: recording!.id, notice: expect.objectContaining({ code: 'quota', message: 'quota used up' }) })]);
    expect(tries[0].trace.map((e) => e.kind)).toEqual(['segmentOpened', 'segmentText', 'segmentClosed', 'segmentOpened', 'segmentText', 'segmentClosed', 'failed']);
    expect(h.virtual.pending()).toBe(0);
  });

  it('a start that fails records nothing, and another can follow', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const h = setup({ starting: async () => { if (fail) throw new Error('refused'); } });
    await h.trial.record('speaker');
        // No try carries the failure, so the trial does, until it is cleared.
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null, failure: expect.objectContaining({ message: 'refused' }) });
    expect(h.trial.runner.state.getState()).toMatchObject({ lastEnd: { reason: 'start-failed' } });
    h.trial.clear();
    expect(h.state().failure).toBeUndefined();
    expect(h.virtual.pending()).toBe(0);
    fail = false;
    await h.trial.record('speaker');
    expect(h.state().phase).toBe('recording');
    h.trial.abandon();
  });

  it.each<[string, { legs: LegName[]; waits: LegName; answers: boolean; fail(h: ReturnType<typeof setup>): void; notice: Record<string, unknown> }]>([
    ["the tried side's adapter fails while the other connects", {
      legs: ['speaker', 'participant'], waits: 'participant', answers: true,
      fail: (h) => h.leg().events.failed({ message: 'quota used up', code: 'quota' }), notice: { code: 'quota', leg: 'speaker' },
    }],
    ["the tried side's source ends while the other connects", {
      legs: ['speaker', 'participant'], waits: 'participant', answers: true,
      fail: (h) => h.sources[0].source.end('unplugged'), notice: { code: 'source_ended', leg: 'speaker' },
    }],
    ['its source ends while its adapter connects', {
      legs: ['speaker'], waits: 'speaker', answers: true,
      fail: (h) => h.sources[0].source.end('unplugged'), notice: { code: 'source_ended', leg: 'speaker' },
    }],
    ['its source ends and its adapter never answers', {
      legs: ['speaker'], waits: 'speaker', answers: false,
      fail: (h) => h.sources[0].source.end('unplugged'), notice: { code: 'source_ended', leg: 'speaker' },
    }],
  ])('a run that ends by itself while it connects lets the next one start: %s', async (_, c) => {
    const answers: (() => void)[] = [];
    let waiting = true;
    const dispose = vi.fn();
    const h = setup({
      shape: { legs: c.legs },
      starting: (leg) => (waiting && leg === c.waits ? new Promise((resolve) => { answers.push(resolve); }) : Promise.resolve()),
      extra: { stretcher: () => ({ push: vi.fn(), flush: vi.fn(), reset: vi.fn(), dispose }) },
    });
    const recording = h.trial.record('speaker');
    await h.flush();
    c.fail(h);
    await h.flush();
    if (c.answers) answers[0]();
    for (let i = 0; i < 4; i++) await h.rest(5000);
    await recording;
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null, failure: expect.objectContaining(c.notice) });
    expect(h.trial.runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { notice: c.notice } });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(h.virtual.pending()).toBe(0);

    waiting = false;
    await h.trial.record('speaker');
    expect(h.state().phase).toBe('recording');
    h.advance(2500);
    await h.trial.stop();
    expect(h.state()).toMatchObject({ phase: 'idle', tries: [{ end: 'stopped' }] });
    expect(h.virtual.pending()).toBe(0);
  });

  it('a line-up that no longer runs the side once it is prepared makes no try', async () => {
    const shape: { legs: LegName[] } = { legs: ['speaker', 'participant'] };
    const h = setup({ shape, extra: { prepareShape: async () => { shape.legs = ['participant']; } } });
    await h.trial.record('speaker');
    await h.flush();
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null });
    expect(h.leg('participant').stopped).toBe(true);
    expect(h.virtual.pending()).toBe(0);
  });

  it('a reconnect marks the try disturbed', async () => {
    const h = setup();
    await h.record(2500);
    h.leg().events.reconnecting();
    // Down longer than the quiet: what was said may still come.
    h.advance(20_000);
    expect(h.state().phase).toBe('finishing');
    h.leg().events.reconnected();
    await h.rest(5000);
    expect(h.state().tries).toEqual([expect.objectContaining({ end: 'quiet', disturbed: 'reconnect' })]);
  });

  it('a replay that falls behind marks the try disturbed', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    await h.trial.again();
    h.advance(1000);
    h.stall(400);
    await h.rest();
    expect(h.state().tries.map((t) => t.disturbed)).toEqual([null, 'late']);
  });
});

describe('trial session — push modes', () => {
  /** Two holds, at 500-1700 ms and 2250-3050 ms of the recording. */
  async function recordHolds(h: ReturnType<typeof setup>) {
    await h.trial.record('speaker');
    h.advance(100 + 450);
    h.trial.press();
    h.advance(1200);
    h.trial.release();
    h.advance(600);
    h.trial.runner.press();
    h.advance(800);
    h.trial.runner.release();
    h.advance(500);
    h.trial.finishRecording();
  }

  it('presses are replayed at their times and only held sound reaches the adapter', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    await recordHolds(h);
    const first = h.leg();
    await h.rest();
    expect(h.state().recording!.presses).toEqual([{ downMs: 450, upMs: 1650 }, { downMs: 2250, upMs: 3050 }]);
    expect(first.chunks).toHaveLength(12 + 8);

    await h.trial.again();
    // The user's own key does nothing to a replay.
    h.trial.press();
    await h.rest();
    const second = h.leg();
    const [a, b] = h.state().tries;
    expect(second.turns.map((t) => [t.at - b.startedAt, t.call])).toEqual([[450, 'begin'], [1650, 'end'], [2250, 'begin'], [3050, 'end']]);
    expect(second.turns.map((t) => [t.at - b.startedAt, t.call])).toEqual(first.turns.map((t) => [t.at - a.startedAt, t.call]));
    expect(join(second.chunks)).toEqual(join(first.chunks));
  });

  it('a replay that falls behind still holds the same sound', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    await recordHolds(h);
    const first = h.leg();
    await h.rest();
    await h.trial.again();
    // The key's timer is the first to fire after the stall, before the chunks that are late.
    h.advance(420);
    h.stall(2000);
    await h.rest();
    expect(h.leg()).not.toBe(first);
    expect(join(h.leg().chunks)).toEqual(join(first.chunks));
  });

  it('a key still down when the recording ends is let go there', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    await h.trial.record('speaker');
    h.trial.press();
    h.advance(2500);
    h.trial.finishRecording();
    expect(h.leg().turns.map((t) => t.call)).toEqual(['begin', 'end']);
    expect(h.state().recording!.presses).toEqual([{ downMs: 0, upMs: 2400, toEnd: true }]);
    h.advance(1000);
    expect(h.leg().chunks).toHaveLength(25);
    h.trial.abandon();
  });

  it('a key held to the end of the recording holds its last chunk in a replay too', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    await h.trial.record('speaker');
    h.trial.press();
    h.advance(2500);
    h.trial.finishRecording();
    const first = h.leg();
    await h.rest();
    await h.trial.again();
    await h.rest();
    expect(h.leg()).not.toBe(first);
    expect(join(h.leg().chunks)).toEqual(join(first.chunks));
    expect(h.leg().turns.map((t) => t.call)).toEqual(['begin', 'end']);
  });

  it('a push mode refuses a recording without presses', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    h.config.turnMode = 'push-to-talk';
    await h.trial.again();
    expect(h.state().phase).toBe('idle');
    expect(h.starts).toHaveLength(1);
  });

  it('a push mode recording without a press made no try', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    await h.record(2500);
    await h.flush();
    expect(h.state()).toMatchObject({ phase: 'idle', recording: null, tries: [], problem: 'no-press' });
  });

  it('silence is said before a press that is missing', async () => {
    const h = setup({ voiced: false });
    h.config.turnMode = 'push-to-talk';
    await h.record(1000);
    await h.flush();
    expect(h.state()).toMatchObject({ phase: 'idle', problem: 'nothing-heard' });
  });

  it('automatic mode takes one with presses', async () => {
    const h = setup();
    h.config.turnMode = 'push-to-talk';
    await recordHolds(h);
    await h.rest();
    h.config.turnMode = 'auto';
    await h.trial.again();
    await h.rest();
    const { recording, tries } = h.state();
    expect(tries).toHaveLength(2);
    expect(h.leg().turns).toEqual([]);
    expect(join(h.leg().chunks).slice(0, recording!.pcm.length)).toEqual(recording!.pcm);
  });

  it('the other side runs by itself in a push mode', async () => {
    const h = setup({ shape: { legs: ['speaker', 'participant'] } });
    h.config.turnMode = 'push-to-talk';
    await h.record(2500, 'participant');
    await h.rest();
    await h.trial.again();
    await h.rest();
    expect(h.state().tries.map((t) => t.end)).toEqual(['quiet', 'quiet']);
  });

  it('push-to-translate lets the original voice be heard between the holds, as loud as a session would send it', async () => {
    for (const [ratio, peak] of [[1, 8000], [0.5, 4000], [0, null]] as const) {
      const h = setup({ routing: { passthrough: { on: true, ratio, gate: 'idle' } } });
      h.config.turnMode = 'push-to-translate';
      await recordHolds(h);
      await h.rest();
      const played = h.state().tries[0].played!;
      expect(played.every((c) => c.feed === 'passthrough')).toBe(true);
      if (peak === null) {
        expect(played).toEqual([]);
        continue;
      }
      expect(played.reduce((max, c) => c.pcm.reduce((m, s) => Math.max(m, s), max), 0)).toBe(peak);
      const { startedAt } = h.state().tries[0];
      // Nothing of a hold.
      for (const { atMs, pcm } of played) {
        const from = atMs - startedAt;
        const to = from + (pcm.length * 1000) / SAMPLE_RATE;
        expect(to <= 451 || (from >= 1650 && to <= 2251) || from >= 3050).toBe(true);
      }
    }
  });

  it('automatic mode leaves the original voice out', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    expect(h.state().tries[0].played).toEqual([]);
  });
});

describe('trial session — letting go', () => {
  it('abandon closes the source and the runner', async () => {
    const h = setup();
    await h.trial.record('speaker');
    h.advance(3000);
    h.leg().events.audio({ ref: 1, pcm: tone(1000) });
    h.trial.abandon();
    // At once, with nothing awaited.
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null });
    expect(h.trial.runner.state.getState().phase).toBe('idle');
    expect(h.sources[0].source.stopped).toBe(true);
    expect(h.leg().stopped).toBe(true);
    await h.flush();
    expect(h.virtual.pending()).toBe(0);
    await h.rest();
    expect(h.state().tries).toEqual([]);
  });

  it('abandon while it connects lets go of what opens later', async () => {
    let open!: (source: FakeSource) => void;
    const h = setup({ openSource: () => new Promise((resolve) => { open = resolve; }) });
    const recording = h.trial.record('speaker');
    await h.flush();
    h.trial.abandon();
    expect(h.state().phase).toBe('idle');
    const late = createFakeSource(h.clock);
    open(late);
    await recording;
    await h.flush();
    expect(late.stopped).toBe(true);
    expect(h.state().phase).toBe('idle');
    expect(h.virtual.pending()).toBe(0);
  });

  it('abandon after the recording keeps it and the earlier tries', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    const [first] = h.state().tries;
    await h.record(3000);
    const { recording } = h.state();
    h.trial.abandon();
    expect(h.state()).toMatchObject({ phase: 'idle', live: null });
    expect(h.state().recording).toBe(recording);
    expect(h.state().tries).toEqual([first]);
    await h.trial.again();
    expect(h.state().phase).toBe('replaying');
    h.trial.abandon();
  });

  it('calls that race leave one try, one run and no timer', async () => {
    const h = setup();
    const first = h.trial.record('speaker');
    await Promise.all([first, h.trial.record('speaker'), h.trial.again()]);
    expect(h.starts).toHaveLength(1);
    h.advance(3000);
    h.leg().events.failed({ message: 'gone' });
    const stops = [h.trial.stop(), h.trial.stop()];
    h.trial.finishRecording();
    h.trial.press();
    void h.trial.again();
    await Promise.all(stops);
    expect(h.state()).toMatchObject({ phase: 'idle', tries: [{ end: 'failed', notice: { message: 'gone' } }] });
    expect(h.virtual.pending()).toBe(0);

    // Dropped while it still closes: the try that ended stays, and the next one is its own.
    await h.trial.again();
    h.advance(2000);
    const stopped = h.trial.stop();
    h.trial.abandon();
    const next = h.trial.record('speaker');
    await Promise.all([stopped, next]);
    expect(h.state().phase).toBe('recording');
    expect(h.state().tries.map((t) => t.end)).toEqual(['failed', 'stopped']);
    h.trial.abandon();
    await h.flush();
    expect(h.virtual.pending()).toBe(0);
  });

  it('a try begun as the last one is kept is not stopped with it', async () => {
    const h = setup();
    await h.record(2500);
    let next: Promise<void> | null = null;
    h.trial.state.subscribe(({ tries }) => {
      if (tries.length === 0 || next) return;
      next = Promise.resolve();
      h.trial.abandon();
      next = h.trial.record('speaker');
    });
    await h.rest(6000);
    await next;
    expect(h.state()).toMatchObject({ phase: 'recording', tries: [{ end: 'quiet' }] });
    h.trial.abandon();
    await h.flush();
    expect(h.virtual.pending()).toBe(0);
  });

  it('stop() lets go of a failed start whose adapter never answers', async () => {
    const h = setup({ starting: () => new Promise(() => {}) });
    void h.trial.record('speaker');
    await h.flush();
    h.sources[0].source.end('unplugged');
    for (let i = 0; i < 4; i++) await h.rest(5000);
    expect(h.trial.runner.state.getState().phase).toBe('idle');
    await h.trial.stop();
    expect(h.state().phase).toBe('idle');
    expect(h.virtual.pending()).toBe(0);
  });

  it('a subscriber that throws does not keep the run open', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = setup();
    await h.trial.record('speaker');
    h.advance(3000);
    h.trial.state.subscribe(() => { throw new Error('a broken view'); });
    await h.trial.stop();
    expect(h.sources[0].source.stopped).toBe(true);
    expect(h.state()).toMatchObject({ phase: 'idle', tries: [{ end: 'stopped' }] });
  });

  it('clear() deletes the recording, every try and what runs', async () => {
    const h = setup();
    await h.record(2500);
    await h.rest();
    await h.trial.again();
    h.advance(1000);
    h.trial.clear();
    expect(h.state()).toEqual({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null });
    await h.flush();
    expect(h.virtual.pending()).toBe(0);
  });
});

describe('trial session — what is kept, and what never leaves', () => {
  it('the 11th try drops the first', async () => {
    const h = setup();
    await h.record(2000);
    await h.rest();
    for (let i = 0; i < 10; i++) {
      await h.trial.again();
      await h.rest();
    }
    const ids = h.state().tries.map((t) => t.id);
    expect(ids).toHaveLength(10);
    expect(ids).toEqual(Array.from({ length: 10 }, (_, i) => ids[0] + i));
    expect(h.starts).toHaveLength(11);
  });

  it('over 100 MB the oldest tries lose played, never the recording in use', async () => {
    const h = setup();
    await h.record(300_000);
    const long = new Int16Array(400 * SAMPLE_RATE).fill(1000);
    await h.rest();
    const { recording } = h.state();
    expect(recording!.pcm).toHaveLength(300 * SAMPLE_RATE);
    // Each holds 400 s of sound, 19.2 MB, beside the 14.4 MB of the recording.
    for (let i = 0; i < 5; i++) {
      await h.trial.again();
      h.leg().events.audio({ ref: 1, pcm: long });
      await h.rest(430_000);
    }
    const { tries } = h.state();
    expect(tries.map((t) => t.played && t.played.length)).toEqual([0, null, 1, 1, 1, 1]);
    expect(tries[1].heard).toHaveLength(1);
    expect(h.state().recording).toBe(recording);
  });

  it('no event reaches analytics or frames', async () => {
    const leaks = {
      analytics: { track: vi.fn() }, frames: { frame: vi.fn() }, audioTap: { pcm: vi.fn() },
      speechReview: { update: vi.fn(), clear: vi.fn() }, onRunEnded: vi.fn(),
    };
    // As an app that hands over all its ports would.
    const h = setup({ extra: leaks });
    await h.trial.record('speaker');
    h.leg().events.frame({ direction: 'in', type: 'tokens', payload: 'Hello' });
    h.advance(2500);
    say(h.leg().events, 1, 'Hello', 'やあ');
    h.leg().events.audio({ ref: 2, pcm: tone(300) });
    await h.trial.stop();
    const spies = [leaks.analytics.track, leaks.frames.frame, leaks.audioTap.pcm, leaks.speechReview.update, leaks.speechReview.clear, leaks.onRunEnded];
    expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([]);
    expect(h.state().tries[0].trace.some((e) => (e.kind as string) === 'frame')).toBe(false);
    // Nor is the sound kept a second time, in the runner's conversation.
    expect(h.trial.runner.conversation.snapshot()[0].segments.flatMap((s) => s.speech).every((s) => s.pcm.length === 0)).toBe(true);
  });

  it('a translation no route carries is traced but not heard', async () => {
    const h = setup({ routing: { speak: { other: false, me: false, them: false } } });
    await h.trial.record('speaker');
    h.advance(2500);
    h.leg().events.audio({ ref: 1, pcm: tone(300) });
    h.trial.finishRecording();
    await h.rest();
    expect(h.state().tries).toEqual([expect.objectContaining({ end: 'quiet', heard: [], played: [], trace: [expect.objectContaining({ kind: 'audio', silent: false })] })]);
  });

  it('a voice that is turned off while it speaks was heard up to there, and what was still to come not at all', async () => {
    const speak = { other: true, me: false, them: true };
    const routing = createStore<RoutingSettings>(() => ({ meeting: true, faceToFace: false, speak, passthrough: { on: false, ratio: 0 }, sinks: {} }) as unknown as RoutingSettings);
    const h = setup({ shape: { legs: ['participant'] }, extra: { routing: { get: routing.getState, subscribe: (f: () => void) => routing.subscribe(f) } } });
    await h.trial.record('participant');
    h.advance(2500);
    h.leg('participant').events.audio({ ref: 1, pcm: tone(1000) });
    h.leg('participant').events.audio({ ref: 2, pcm: tone(9000) });
    h.advance(400);
    expect(h.state().live!.heard).toHaveLength(2);
    const off = h.virtual.now();
    routing.setState({ speak: { ...speak, them: false } });
    h.advance(300);
    expect(h.state().live!.heard).toEqual([expect.objectContaining({ ref: 1, endAt: off })]);
    h.trial.finishRecording();
    // Nor is the rest of it waited for.
    h.advance(6000);
    await h.flush();
    const [t] = h.state().tries;
    expect(t).toMatchObject({ end: 'quiet', heard: [{ ref: 1, endAt: off }] });
    expect(t.ranMs).toBeLessThan(9000);
  });

  it('each try has its own stretch port, disposed when it ends', async () => {
    const ports = [0, 1].map(() => ({ push: vi.fn(), flush: vi.fn(), reset: vi.fn(), dispose: vi.fn() }));
    let made = 0;
    const h = setup({ extra: { stretcher: () => ports[made++] } });
    await h.record(2500);
    await h.rest();
    expect(made).toBe(1);
    expect(ports[0].dispose).toHaveBeenCalledTimes(1);
    await h.trial.again();
    h.trial.abandon();
    expect(ports[1].dispose).toHaveBeenCalledTimes(1);
  });
});
