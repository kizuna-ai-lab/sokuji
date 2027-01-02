import { describe, it, expect, vi } from 'vitest';
import { AdapterStartError, type AdapterEvents, type AdapterSession, type StartRequest } from '../contract/adapter';
import type { Leg, LegName } from '../conversation/types';
import type { Punctuator } from '../conversation/fillIn';
import type { AnyProvider, Readiness } from '../provider/types';
import type { LeaseContext, RunNotice, SharedSettings } from '../run/types';
import type { ClipKey } from '../audio/clipKey';
import type { ClipEnd } from '../audio/clipQueue';
import type { ClipReport } from '../audio/speed/stage';
import { createVirtualClock } from '../contract/clock';
import { fakeFrameSource } from '../contract/testing/fakeFrames';
import { transcriptionProvider } from '../plan/read';
import { shapeWith, withWhole } from '../plan/testing';
import { unitsOf } from '../plan/wholeUnit';
import { buildFake, FAKE_WHOLE, fakeProvider, startFake } from '../../providers/fake/provider';
import { createFakeSource, type FakeSource } from '../../providers/fake/source';
import { FAKE_DEFAULTS, type FakeSettings } from '../../providers/fake/settings';
import { RUN_NOTICE_CODES } from './codes';
import { SourceOpenError, type OpenSource, type Source } from './source';
import { guardPorts, type FramePort, type PlaybackPort, type RunnerDeps, type SpeechReviewItem } from './ports';
import { createRunner } from './runner';
import { MAX_PENDING_REVIEW_BYTES } from './run';
import { buildSharedSettings } from './shared';
import type { RunEnd, RunShape } from './types';

// Who serves each stage: every event that names the run's provider carries it; here one provider serves all three.
const STAGES = { transcription: 'fake', translation: 'fake', speech: 'fake' };

// A bare spy: `describeCause`/`reportWarning` stay real (many assertions below
// read a message `describeCause` built), only `reportError` is observable —
// F6's "a start that fails is recorded with its cause" test needs to see it.
const reportErrorSpy = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/report')>();
  return { ...actual, reportError: reportErrorSpy };
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function manualSession(extra: Partial<AdapterSession> = {}): AdapterSession {
  return {
    info: { transport: 'manual' },
    appendAudio() {},
    appendText() {},
    beginTurn() {},
    endTurn() {},
    cancelTurn() {},
    stop: async () => {},
    ...extra,
  };
}

/** A provider whose start captures each leg's event sink, so a test emits exact audio/ranges and row attribution. */
function manualProvider(eventsByLeg: Partial<Record<LegName, AdapterEvents>>, extra: Partial<AdapterSession> = {}) {
  return withWhole(fakeProvider, FAKE_WHOLE, {
    start: async (request: StartRequest<unknown, unknown>, events: AdapterEvents) => {
      const leg: LegName = request.context.direction.source === 'ja' ? 'participant' : 'speaker';
      eventsByLeg[leg] = events;
      return manualSession(extra);
    },
  });
}

function emitExchange(events: AdapterEvents, ref: number, source: string, translation: string, origin: string): void {
  events.segmentOpened({ ref, side: 'source', origin });
  events.segmentText({ ref, text: source });
  events.segmentClosed({ ref, origin });
  events.segmentOpened({ ref: ref + 1, side: 'translation', origin });
  events.segmentText({ ref: ref + 1, text: translation });
  events.segmentClosed({ ref: ref + 1, origin });
}

/** The fake, but its sessions' `stop()` hangs until `finishStop()`: an ending that can outlive its bound. */
function hangingStop() {
  let finish: () => void = () => {};
  const provider = withWhole(fakeProvider, FAKE_WHOLE, {
    start: async (request: unknown, events: unknown) => {
      const session = await startFake(request as never, events as never);
      // Spreading a `FakeSession` instance would drop its prototype methods;
      // delegate explicitly, only `stop` hangs.
      return {
        info: session.info,
        appendAudio: (pcm: Int16Array) => session.appendAudio(pcm),
        appendText: (text: string) => session.appendText(text),
        beginTurn: () => session.beginTurn(),
        endTurn: () => session.endTurn(),
        cancelTurn: () => session.cancelTurn(),
        stop: () => new Promise<void>((resolve) => { finish = () => { void session.stop(); resolve(); }; }),
      };
    },
  });
  return { provider, finishStop: () => finish() };
}

interface Options {
  /** The shape's own fields, and the provider the run plans alone (absent: the fake). */
  shape?: Partial<Omit<RunShape, 'plan' | 'accounts'>> & { provider?: AnyProvider };
  settings?: Partial<FakeSettings>;
  openSource?: OpenSource;
  ready?: Readiness;
  ensureReady?: RunnerDeps['ensureReady'];
  onRunEnded?: (legs: readonly Leg[]) => void;
  punctuate?: Punctuator;
  punctuationReady?: () => boolean;
  playback?: Partial<PlaybackPort>;
  /** Runs alongside the normal tracking; throwing here exercises a throwing analytics port. */
  track?: (event: string, properties: unknown) => void;
  frames?: FramePort;
  speechReview?: RunnerDeps['speechReview'];
  timeoutMs?: number;
  closeTimeoutMs?: number;
  replayAudio?: { get(): boolean; subscribe(listener: () => void): () => void };
  participantSpeech?: { get(): boolean; subscribe(listener: () => void): () => void };
  prepareShape?: RunnerDeps['prepareShape'];
}

function setup(o: Options = {}) {
  const clock = createVirtualClock(0);
  const sources: FakeSource[] = [];
  // `Object.assign`, not a spread, so `playback`'s declared type stays the
  // plain mock shape below (with `.mockClear()` etc.) instead of widening to
  // a union with `Partial<PlaybackPort>`'s plain function types.
  const playback = { audio: vi.fn(), held: vi.fn(), clear: vi.fn(), live: vi.fn() };
  Object.assign(playback, o.playback);
  const tracked: Array<[string, unknown]> = [];
  // Every request the provider's `start` receives, in order: what each leg was handed.
  const startRequests: StartRequest<unknown, unknown>[] = [];
  const { provider: given, ...patch } = o.shape ?? {};
  const provider = (given ?? fakeProvider) as AnyProvider;
  const [whole] = unitsOf(provider);
  const shape: RunShape = shapeWith({
    ...provider,
    units: [{
      ...whole,
      start: (request: StartRequest<unknown, unknown>, events: AdapterEvents) => {
        startRequests.push(request);
        return whole.start!(request as never, events);
      },
    }],
  } as AnyProvider, {
    settings: { ...FAKE_DEFAULTS, ...o.settings },
    credentials: { apiKey: '' },
    pair: { source: 'en', target: 'ja' },
    legs: ['speaker'],
    turnMode: 'auto',
    textOnly: false,
    participantSpeech: false,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
    },
    auth: { signedIn: false, getToken: async () => null },
    ...patch,
  });
  let runs = 0;
  const persistIfUnchanged = vi.fn();
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: o.ensureReady ?? (async () => o.ready ?? { state: 'ready', models: [] }),
    persistIfUnchanged,
    openSource: o.openSource ?? (async () => {
      const source = createFakeSource(clock);
      sources.push(source);
      return source;
    }),
    playback,
    analytics: { track: (event, properties) => { o.track?.(event, properties); tracked.push([event, properties]); } },
    frames: o.frames,
    speechReview: o.speechReview,
    punctuate: o.punctuate,
    punctuationReady: o.punctuationReady,
    newSessionId: () => `run${++runs}`,
    onRunEnded: o.onRunEnded,
    timeoutMs: o.timeoutMs ?? 1000,
    closeTimeoutMs: o.closeTimeoutMs,
    replayAudio: o.replayAudio,
    participantSpeech: o.participantSpeech,
    ...(o.prepareShape ? { prepareShape: o.prepareShape } : {}),
  });
  const events = (name: string) => tracked.filter(([e]) => e === name).map(([, p]) => p);
  return { clock, runner, sources, playback, events, shape, persistIfUnchanged, startRequests };
}

describe('runner — starting', () => {
  it('publishes cancellable starting during prepareShape, awaits it before reading shape, and joins concurrent Start', async () => {
    let release!: () => void;
    const gate = { promise: new Promise<void>((resolve) => { release = resolve; }), resolve: () => release() };
    const prepareShape = vi.fn(() => gate.promise);
    const h = setup({ prepareShape });
    const first = h.runner.start();
    const second = h.runner.start();
    expect(second).toBe(first);
    expect(h.runner.state.getState().phase).toBe('starting');
    expect(h.runner.state.getState()).toMatchObject({ step: 'preparing' });
    expect(prepareShape).toHaveBeenCalledTimes(1);
    expect(h.startRequests).toEqual([]);
    gate.resolve();
    await first;
    expect(h.runner.state.getState().phase).toBe('running');
    expect(h.startRequests).toHaveLength(1);
    await h.runner.stop();
  });

  it('Stop while prepareShape runs cancels at once to idle and never starts, and a prepareShape failure still starts', async () => {
    let release!: () => void;
    const gate = { promise: new Promise<void>((resolve) => { release = resolve; }), resolve: () => release() };
    const h = setup({ prepareShape: () => gate.promise });
    const started = h.runner.start();
    await Promise.resolve();
    await h.runner.stop();
    expect(h.runner.state.getState().phase).toBe('idle');
    gate.resolve();
    await started;
    expect(h.runner.state.getState().phase).toBe('idle');
    expect(h.startRequests).toEqual([]);

    const ok = setup({ prepareShape: async () => { throw new Error('model list offline'); } });
    await ok.runner.start();
    expect(ok.runner.state.getState().phase).toBe('running');
    await ok.runner.stop();
  });

  it('Stop then Start before the cancelled prepareShape settles runs a fresh attempt and ignores the stale one', async () => {
    const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
    const g1 = deferred<void>();
    const g2 = deferred<void>();
    const prepareShape = vi.fn().mockImplementationOnce(() => g1.promise).mockImplementationOnce(() => g2.promise);
    const h = setup({ prepareShape });
    const first = h.runner.start();
    expect(h.runner.state.getState().phase).toBe('starting');
    await h.runner.stop();
    expect(h.runner.state.getState().phase).toBe('idle');

    const second = h.runner.start();
    expect(second).not.toBe(first);
    expect(prepareShape).toHaveBeenCalledTimes(2);
    expect(h.runner.state.getState().phase).toBe('starting');

    g1.resolve();
    await first;
    expect(h.runner.state.getState().phase).toBe('starting');
    expect(h.startRequests).toEqual([]);

    g2.resolve();
    await second;
    expect(h.runner.state.getState().phase).toBe('running');
    expect(h.startRequests).toHaveLength(1);
    await h.runner.stop();
  });

  it('Stop during prepareShape settles the original Start promise immediately even if prepareShape never settles', async () => {
    const seenSignals: AbortSignal[] = [];
    const prepareShape = vi.fn((_clock: unknown, signal: AbortSignal) => {
      seenSignals.push(signal);
      return new Promise<void>(() => {}); // never resolves and ignores signal internally
    });
    const h = setup({ prepareShape });
    const first = h.runner.start();
    expect(h.runner.state.getState().phase).toBe('starting');
    await h.runner.stop();
    // Resolves now without waiting for prepareShape and without a 15s model-list timeout.
    await first;
    expect(seenSignals[0]?.aborted).toBe(true);
    expect(h.runner.state.getState().phase).toBe('idle');
    expect(h.startRequests).toEqual([]);
  });

  it('abandon during prepareShape releases the handle and restores idle so a fresh Start works', async () => {
    const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
    const g1 = deferred<void>();
    const g2 = deferred<void>();
    const prepareShape = vi.fn().mockImplementationOnce(() => g1.promise).mockImplementationOnce(() => g2.promise);
    const h = setup({ prepareShape });
    const first = h.runner.start();
    h.runner.abandon();
    expect(h.runner.state.getState().phase).toBe('idle');
    const second = h.runner.start();
    g2.resolve();
    await second;
    expect(h.runner.state.getState().phase).toBe('running');
    g1.resolve();
    await first;
    expect(h.runner.state.getState().phase).toBe('running');
    await h.runner.stop();
  });

  it("checks the readiness of the plan's provider on the frozen shape, with the run's signal", async () => {
    const ensureReady = vi.fn<RunnerDeps['ensureReady']>(async () => ({ state: 'ready', models: [] }));
    const { runner, shape } = setup({ ensureReady });
    await runner.start();
    expect(ensureReady).toHaveBeenCalledTimes(1);
    const [provider, frozen, signal] = ensureReady.mock.calls[0];
    expect(provider).toBe(transcriptionProvider(shape.plan));
    expect(frozen).toBe(shape);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it('tells every builder whether some leg of the run speaks, fixed at start (shared.speaks: Soniox asks for agent text on it with its own setting, spec 2026-11-05 §4.3)', async () => {
    const cases = [
      // textOnly, participantSpeech, legs, expected
      [false, false, ['speaker'], true],
      [true, false, ['speaker'], false],
      [true, true, ['speaker', 'participant'], true],
      [true, false, ['speaker', 'participant'], false],
      [false, false, ['participant'], false],
    ] as const;
    for (const [textOnly, participantSpeech, legs, expected] of cases) {
      const seen: Array<boolean | undefined> = [];
      const provider = withWhole(fakeProvider, FAKE_WHOLE, { build: (c: never, s: never, shared: SharedSettings) => { seen.push(shared.speaks); return buildFake(c, s, shared); } });
      const { runner } = setup({ shape: { provider, textOnly, participantSpeech, legs: [...legs] } });
      await runner.start();
      expect(seen).toEqual(legs.map(() => expected));
      await runner.stop();
    }
  });

  it('starts every leg it was asked for, goes running, and folds the script into the conversation', async () => {
    const { runner, clock, events } = setup({ shape: { legs: ['speaker', 'participant'] } });
    await runner.start();
    expect(runner.state.getState()).toEqual({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live', participant: 'live' } });
    clock.advance(600);
    const legs = runner.conversation.snapshot();
    expect(legs.map((l) => l.leg)).toEqual(['speaker', 'participant']);
    expect(legs[0].segments[0]).toMatchObject({ side: 'source', text: 'Hello' });
    expect(legs[1].languages).toEqual({ source: 'ja', target: 'en' });
    expect(events('translation_session_start')).toEqual([expect.objectContaining({
      session_id: 'run1', provider: 'fake', stages: STAGES, source_language: 'en', target_language: 'ja',
      channels: ['speaker', 'participant'], transport: 'fake', platform: 'electron', translation_model: 'fake',
    })]);
    expect(events('session_control_clicked')).toEqual([{ action: 'start', method: 'button' }]);
  });

  it("every event that names the provider says who serves each stage: the line-up the run froze, the provider still the one that transcribes", async () => {
    const stages = { transcription: 'fake', translation: 'fake', speech: 'fake_voice' };
    const seen: Array<[string, Record<string, unknown>]> = [];
    const { runner, clock } = setup({ shape: { lineUp: stages }, track: (event, properties) => { seen.push([event, properties as Record<string, unknown>]); } });
    await runner.start();
    clock.advance(600);
    runner.sendText('hi');
    await runner.stop();
    const naming = seen.filter(([, properties]) => 'provider' in properties);
    expect(naming.map(([event]) => event)).toEqual(expect.arrayContaining(['translation_session_start', 'connection_status', 'text_input_sent', 'translation_session_end']));
    for (const [event, properties] of naming) expect([event, properties.provider, properties.stages]).toEqual([event, 'fake', stages]);
    // An event that names no provider is passed on as it is.
    for (const [event, properties] of seen.filter(([, p]) => !('provider' in p))) expect([event, 'stages' in properties]).toEqual([event, false]);
    expect(seen.some(([event]) => event === 'session_control_clicked')).toBe(true);
  });

  it('hands playback every piece of translated audio, attributed to its segment', async () => {
    const { runner, clock, playback } = setup();
    await runner.start();
    clock.advance(5000);
    // The first exchange's translation (ref 2) speaks in three chunks.
    expect(playback.audio.mock.calls.filter(([leg, ref]) => leg === 'speaker' && ref === 2)).toHaveLength(3);
  });

  it('refuses a start the build refuses, opening nothing', async () => {
    const { runner, sources, events } = setup({ settings: { buildRefused: true } });
    await runner.start();
    expect(runner.state.getState()).toEqual({
      phase: 'idle',
      lastEnd: { reason: 'refused', notice: { code: 'fake_build_refused', message: 'The fake refuses to build (fault knob).', params: { knob: 'buildRefused' }, leg: 'speaker' } },
    });
    expect(sources).toHaveLength(0);
    expect(events('translation_session_start')).toEqual([]);
    expect(events('error_occurred')).toEqual([]);
  });

  it('hands build the models its own readiness check found (F2)', async () => {
    const build = vi.fn(buildFake);
    const { runner } = setup({ shape: { provider: withWhole(fakeProvider, FAKE_WHOLE, { build }) }, ready: { state: 'ready', models: [{ id: 'm2' }, { id: 'm1' }] } });
    await runner.start();
    expect(build.mock.calls[0][2].models).toEqual([{ id: 'm2' }, { id: 'm1' }]);

    // Both legs build from the one answer.
    const both = vi.fn(buildFake);
    const two = setup({ shape: { provider: withWhole(fakeProvider, FAKE_WHOLE, { build: both }), legs: ['speaker', 'participant'] }, ready: { state: 'ready', models: [{ id: 'm2' }, { id: 'm1' }] } });
    await two.runner.start();
    expect(both).toHaveBeenCalledTimes(2);
    expect(both.mock.calls[0][2].models).toEqual([{ id: 'm2' }, { id: 'm1' }]);
    expect(both.mock.calls[1][2].models).toBe(both.mock.calls[0][2].models);
  });

  it("tells each leg's build whether it is the participant's, even when a same-language pair gives both legs one direction", async () => {
    const build = vi.fn(buildFake);
    const pair = { source: 'en', target: 'en' };
    // As appShape builds it: by direction, which en → en cannot tell apart.
    const byDirection = buildSharedSettings(pair, { sourceSeconds: 1, translationSeconds: 1 }, { mode: 'off', sentencesPerRow: 0 });
    // A source as its own target, as OpenAI Realtime, OpenAI Live, Gemini and Palabra offer.
    const languages = { ...fakeProvider.languages, targets: () => [{ value: 'en' }, { value: 'ja' }] };
    const { runner } = setup({ shape: { provider: withWhole(fakeProvider, FAKE_WHOLE, { build, languages }), legs: ['speaker', 'participant'], pair, shared: byDirection } });
    await runner.start();
    const answer = (n: number) => build.mock.calls[n][2].reversed(build.mock.calls[n][0].direction);
    expect(build.mock.calls.map((c, n) => [c[0].direction, answer(n)])).toEqual([[pair, false], [pair, true]]);
  });

  it('refuses the participant leg of an auto source before checking anything (D20)', async () => {
    const { runner } = setup({ shape: { legs: ['speaker', 'participant'], pair: { source: 'auto', target: 'en' } } });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'participant_unsupported' } } });
  });

  it('refuses a provider that is not ready, with its reason', async () => {
    const { runner } = setup({ ready: { state: 'not-ready', reason: 'model not downloaded' } });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({ lastEnd: { reason: 'refused', notice: { code: 'not_ready', message: 'model not downloaded' } } });
  });

  it("carries the provider's own readiness code and params into the refusal", async () => {
    const { runner } = setup({ ready: { state: 'not-ready', reason: 'Required models…', code: 'no_asr', params: { source: 'ja' } } });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({ lastEnd: { reason: 'refused', notice: { code: 'no_asr', message: 'Required models…', params: { source: 'ja' } } } });
  });

  it('refuses when the credentials the settings ask for are missing', async () => {
    const { runner } = setup({ settings: { requireKey: true } });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({ lastEnd: { reason: 'refused', notice: { code: 'credentials_missing' } } });
  });

  it("refuses a start whose credentials are missing, by the provider's own code", async () => {
    const provider = {
      ...fakeProvider,
      credentials: { keys: [], fields: () => [], read: () => ({ missing: 'Sign in first.', code: 'sign_in_required' }) },
    } as unknown as AnyProvider;
    const { runner, sources } = setup({ shape: { provider } });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({
      phase: 'idle',
      lastEnd: { reason: 'refused', notice: { code: 'sign_in_required', message: 'Sign in first.' } },
    });
    expect(sources).toHaveLength(0);
  });

  it('a missing key or sign-in names the provider it is about; another refusal names none', async () => {
    const missing = setup({ settings: { requireKey: true } });
    await missing.runner.start();
    expect(missing.runner.state.getState()).toMatchObject({ lastEnd: { notice: { code: 'credentials_missing', params: { provider: 'fake' } } } });
    const provider = {
      ...fakeProvider,
      credentials: { keys: [], fields: () => [], read: () => ({ missing: 'Sign in first.', code: 'sign_in_required', params: { who: 'you' } }) },
    } as unknown as AnyProvider;
    const signedOut = setup({ shape: { provider } });
    await signedOut.runner.start();
    expect(signedOut.runner.state.getState()).toMatchObject({ lastEnd: { notice: { code: 'sign_in_required', params: { who: 'you', provider: 'fake' } } } });
    const unready = setup({ ready: { state: 'not-ready', reason: 'model not downloaded' } });
    await unready.runner.start();
    expect(unready.runner.state.getState()).toMatchObject({ lastEnd: { notice: { code: 'not_ready' } } });
    expect(unready.runner.state.getState()).not.toHaveProperty('lastEnd.notice.params');
  });

  it("a lease the service refuses for the sign-in, at start or later, names the provider whose lease it is", async () => {
    const refused = {
      ...fakeProvider,
      session: { acquire: async () => { throw new AdapterStartError('The session service did not accept the sign-in (HTTP 401).', 'sign_in_required'); } },
    } as unknown as AnyProvider;
    const atStart = setup({ shape: { provider: refused } });
    await atStart.runner.start();
    expect(atStart.runner.state.getState()).toMatchObject({ lastEnd: { reason: 'start-failed', notice: { code: 'sign_in_required', params: { provider: 'fake' } } } });
    // A refusal of another kind is passed on as it is.
    const busy = {
      ...fakeProvider,
      session: { acquire: async () => { throw new AdapterStartError('Busy.', 'session_in_use'); } },
    } as unknown as AnyProvider;
    const other = setup({ shape: { provider: busy } });
    await other.runner.start();
    expect(other.runner.state.getState()).toMatchObject({ lastEnd: { notice: { code: 'session_in_use', message: 'Busy.' } } });
    expect(other.runner.state.getState()).not.toHaveProperty('lastEnd.notice.params');

    let end: ((notice: RunNotice) => void) | undefined;
    const ending = {
      ...fakeProvider,
      session: {
        acquire: async (_shape: RunShape, _s: unknown, ctx: { end(notice: RunNotice): void }) => {
          end = (notice) => ctx.end(notice);
          return { credentials: () => ({}), release: async () => {} };
        },
      },
    } as unknown as AnyProvider;
    const later = setup({ shape: { provider: ending } });
    await later.runner.start();
    end!({ code: 'sign_in_required', message: 'Sign in again.' });
    await later.runner.settled();
    expect(later.runner.state.getState()).toMatchObject({ lastEnd: { reason: 'lease-ended', notice: { code: 'sign_in_required', params: { provider: 'fake' } } } });
  });

  it("names the runner's own refusals in snake_case", async () => {
    const { runner } = setup({ ready: { state: 'not-ready', reason: 'model not downloaded' } });
    await runner.start();
    expect(RUN_NOTICE_CODES).toContain((runner.state.getState() as { lastEnd?: RunEnd }).lastEnd?.notice?.code);
  });

  it("hands every frame an adapter reports to the frames port, with its leg", async () => {
    const frames: Array<[string, unknown]> = [];
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<unknown, unknown>, events: AdapterEvents) {
        const session = await startFake(request as never, events);
        events.frame({ direction: 'in', type: 'fake.hello', payload: { n: 1 } });
        return session;
      },
    });
    const { runner } = setup({ shape: { provider }, frames: { frame: (leg, frame) => frames.push([leg, frame]) } });
    await runner.start();
    expect(frames).toEqual([['speaker', { direction: 'in', type: 'fake.hello', payload: { n: 1 } }]]);
  });

  it('keeps a throwing frames port away from the adapter', async () => {
    reportErrorSpy.mockClear();
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<unknown, unknown>, events: AdapterEvents) {
        const session = await startFake(request as never, events);
        events.frame({ direction: 'out', type: 'fake.one' });
        events.frame({ direction: 'out', type: 'fake.two' });
        return session;
      },
    });
    const { runner } = setup({ shape: { provider }, frames: { frame: () => { throw new Error('sink gone'); } } });
    await runner.start();
    expect(runner.state.getState().phase).toBe('running');
    // One report per failing streak, not one per frame.
    expect(reportErrorSpy.mock.calls.filter(([, message]) => String(message).includes('frames.frame'))).toHaveLength(1);
  });

  it("fails the start when one leg's source will not open, and closes the leg that did (D22)", async () => {
    const clock = createVirtualClock(0);
    const opened: FakeSource[] = [];
    const { runner, events } = setup({
      shape: { legs: ['speaker', 'participant'] },
      openSource: async (leg) => {
        if (leg === 'participant') throw new Error('permission denied');
        const source = createFakeSource(clock);
        opened.push(source);
        return source;
      },
    });
    await runner.start();
    await flush();
    expect(runner.state.getState()).toEqual({
      phase: 'idle',
      lastEnd: { reason: 'start-failed', notice: { code: 'start_failed', message: 'permission denied', leg: 'participant' } },
    });
    expect(opened).toHaveLength(1);
    expect(opened.every((s) => s.stopped)).toBe(true);
    expect(events('error_occurred')).toEqual([expect.objectContaining({ error_message: 'permission denied', provider: 'fake' })]);
  });

  it('fails the start when the adapter throws, and closes the source it opened', async () => {
    const { runner, sources } = setup({ settings: { startThrows: true } });
    await runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ lastEnd: { reason: 'start-failed', notice: { message: 'The fake failed to start (fault knob).', leg: 'speaker' } } });
    expect(sources).toHaveLength(1);
    expect(sources[0].stopped).toBe(true);
  });

  it("hands the adapter the runner's punctuator", async () => {
    const punctuate = vi.fn(async () => null);
    let seen: unknown;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, { start: async (request: { punctuate?: unknown }, events: unknown) => { seen = request.punctuate; return startFake(request as never, events as never); } });
    const { runner } = setup({ punctuate, shape: { provider } });
    await runner.start();
    expect(seen).toBe(punctuate);
  });

  it("fails a start with the adapter's own code when it gives one", async () => {
    const provider = withWhole(fakeProvider, FAKE_WHOLE, { start: async () => { throw new AdapterStartError('out of GPU memory', 'gpu_out_of_memory'); } });
    const { runner } = setup({ shape: { provider } });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'gpu_out_of_memory', message: 'out of GPU memory', leg: 'speaker' } } });
  });

  it("fails a start with a source's own open error in words (ruling 6: SourceOpenError)", async () => {
    const { runner } = setup({
      shape: { legs: ['speaker', 'participant'] },
      openSource: async (leg) => {
        if (leg === 'participant') throw new SourceOpenError('Screen Recording permission is denied.', 'loopback_denied');
        const source = createFakeSource(createVirtualClock(0));
        return source;
      },
    });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({
      phase: 'idle',
      lastEnd: { reason: 'start-failed', notice: { code: 'loopback_denied', message: 'Screen Recording permission is denied.', leg: 'participant' } },
    });
  });

  it('fails the start when a source ends while its leg is still opening (D22)', async () => {
    const { runner, clock, sources, events } = setup({ settings: { startDelayMs: 2000 } });
    const starting = runner.start();
    await flush();
    sources[0].end('unplugged');
    await starting;
    await flush();
    expect(runner.state.getState()).toMatchObject({
      phase: 'idle',
      lastEnd: { reason: 'source-ended', notice: { code: 'source_ended', leg: 'speaker' } },
    });
    expect(events('translation_session_start')).toEqual([]);
    expect(sources.every((s) => s.stopped)).toBe(true);
    clock.advance(10_000);
  });

  it('a startBoth provider whose participant source will not open fails the start naming the leg', async () => {
    const sourceClock = createVirtualClock(0);
    const startBoth = vi.fn();
    const provider = { ...fakeProvider, session: { startBoth } } as unknown as AnyProvider;
    const { runner } = setup({
      shape: { legs: ['speaker', 'participant'], provider },
      openSource: async (leg) => {
        if (leg === 'participant') throw new Error('permission denied');
        return createFakeSource(sourceClock);
      },
    });
    await runner.start();
    expect(runner.state.getState()).toEqual({
      phase: 'idle',
      lastEnd: { reason: 'start-failed', notice: { code: 'start_failed', message: 'permission denied', leg: 'participant' } },
    });
    expect(startBoth).not.toHaveBeenCalled();
  });

  it('shows a leg loading its models while it opens', async () => {
    let open!: () => void;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (request: unknown, events: AdapterEvents) => {
        events.loading({ stage: 'asr', done: 1, total: 3 });
        await new Promise<void>((resolve) => { open = resolve; });
        return startFake(request as never, events);
      },
    });
    const { runner } = setup({ shape: { provider } });
    const started = runner.start();
    await flush();
    expect(runner.state.getState()).toEqual({ phase: 'starting', participantSpeech: false, step: 'opening', loading: { leg: 'speaker', stage: 'asr', done: 1, total: 3 } });
    open();
    await started;
    expect(runner.state.getState().phase).toBe('running');
  });
});

describe('runner — screen context (spec 2026-10-22 §3.2, §3.6)', () => {
  it("hands the shape's frames to every leg's start request, the same source, and tracks screen_context_on with its kind", async () => {
    const frames = fakeFrameSource({ kind: 'window' });
    const { runner, events, startRequests } = setup({ shape: { legs: ['speaker', 'participant'], frames } });
    await runner.start();
    expect(startRequests.map((r) => r.frames)).toEqual([frames, frames]);
    expect(startRequests[0].frames).toBe(frames);
    expect(startRequests[1].frames).toBe(frames);
    expect(events('screen_context_on')).toEqual([{ session_id: 'run1', provider: 'fake', stages: STAGES, source_kind: 'window', platform: 'electron' }]);
  });

  it('a shape without frames starts requests with no frames key and tracks nothing', async () => {
    const { runner, events, startRequests } = setup({ shape: { legs: ['speaker', 'participant'] } });
    await runner.start();
    expect(startRequests).toHaveLength(2);
    expect('frames' in startRequests[0]).toBe(false);
    expect('frames' in startRequests[1]).toBe(false);
    expect(events('screen_context_on')).toEqual([]);
  });

  it('tracks screen_context_on only once the run is running: a refused start tracks nothing', async () => {
    const { runner, events } = setup({ shape: { frames: fakeFrameSource({ kind: 'tab' }) }, settings: { buildRefused: true } });
    await runner.start();
    expect(runner.state.getState().phase).toBe('idle');
    expect(events('screen_context_on')).toEqual([]);
  });

  it('a leg degraded with screen_context_lost tracks screen_context_lost instead of api_error: a closed window is no server error', async () => {
    let ev!: AdapterEvents;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<never, never>, events: AdapterEvents) { ev = events; return startFake(request, events); },
    });
    const { runner, events } = setup({ shape: { provider, frames: fakeFrameSource() } });
    await runner.start();
    ev.degraded({ code: 'screen_context_lost', message: 'gone' });
    expect(events('screen_context_lost')).toEqual([{ session_id: 'run1', provider: 'fake', stages: STAGES, channel: 'speaker' }]);
    expect(events('api_error')).toEqual([]);
  });

  it('another degradation tracks no screen_context_lost', async () => {
    let ev!: AdapterEvents;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<never, never>, events: AdapterEvents) { ev = events; return startFake(request, events); },
    });
    const { runner, events } = setup({ shape: { provider, frames: fakeFrameSource() } });
    await runner.start();
    ev.degraded({ code: 'tts_degraded', message: 'No TTS key was issued for this leg: it runs text-only.' });
    expect(events('api_error')).toHaveLength(1);
    expect(events('screen_context_lost')).toEqual([]);
  });
});

describe('runner — punctuation readiness (ruling 2)', () => {
  /** A provider whose `start` captures the request's punctuate and the events it can drive. */
  function capturingProvider() {
    let seenPunctuate: unknown;
    let captured: AdapterEvents | undefined;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (request: StartRequest<unknown, unknown> & { punctuate?: unknown }, events: AdapterEvents) => {
        seenPunctuate = request.punctuate;
        captured = events;
        return { appendAudio() {}, appendText() {}, beginTurn() {}, endTurn() {}, cancelTurn() {}, async stop() {}, info: {} };
      },
    });
    return { provider, seenPunctuate: () => seenPunctuate, events: () => captured! };
  }

  it('punctuationReady false: the adapter gets no punctuate, and a closed segment without a sentence end is not filled', async () => {
    const punctuate = vi.fn(async () => 'Hello world.');
    const { provider, seenPunctuate, events } = capturingProvider();
    const { runner } = setup({ punctuate, punctuationReady: () => false, shape: { provider } });
    await runner.start();
    expect(seenPunctuate()).toBeUndefined();
    events().segmentOpened({ ref: 1, side: 'source' });
    events().segmentText({ ref: 1, text: 'hello world' });
    events().segmentClosed({ ref: 1 });
    await flush();
    expect(runner.conversation.snapshot()[0].segments[0].text).toBe('hello world');
    expect(punctuate).not.toHaveBeenCalled();
  });

  it('punctuationReady true: the adapter gets the punctuator, and the fill-in happens', async () => {
    const punctuate = vi.fn(async () => 'Hello world.');
    const { provider, seenPunctuate, events } = capturingProvider();
    const { runner } = setup({ punctuate, punctuationReady: () => true, shape: { provider } });
    await runner.start();
    expect(seenPunctuate()).toBe(punctuate);
    events().segmentOpened({ ref: 1, side: 'source' });
    events().segmentText({ ref: 1, text: 'hello world' });
    events().segmentClosed({ ref: 1 });
    await flush();
    expect(runner.conversation.snapshot()[0].segments[0].text).toBe('Hello world.');
  });

  it('punctuationReady absent: the adapter gets the punctuator, and the fill-in happens (today)', async () => {
    const punctuate = vi.fn(async () => 'Hello world.');
    const { provider, seenPunctuate, events } = capturingProvider();
    const { runner } = setup({ punctuate, shape: { provider } });
    await runner.start();
    expect(seenPunctuate()).toBe(punctuate);
    events().segmentOpened({ ref: 1, side: 'source' });
    events().segmentText({ ref: 1, text: 'hello world' });
    events().segmentClosed({ ref: 1 });
    await flush();
    expect(runner.conversation.snapshot()[0].segments[0].text).toBe('Hello world.');
  });

  it('reads punctuationReady exactly once per run: a run keeps its punctuator even once the getter flips', async () => {
    let ready = true;
    const punctuationReady = vi.fn(() => ready);
    const punctuate = vi.fn(async () => 'Hello world.');
    const { provider, seenPunctuate, events } = capturingProvider();
    const { runner } = setup({ punctuate, punctuationReady, shape: { provider } });
    await runner.start();
    expect(punctuationReady).toHaveBeenCalledTimes(1);
    expect(seenPunctuate()).toBe(punctuate);
    ready = false;
    events().segmentOpened({ ref: 1, side: 'source' });
    events().segmentText({ ref: 1, text: 'hello world' });
    events().segmentClosed({ ref: 1 });
    await flush();
    expect(runner.conversation.snapshot()[0].segments[0].text).toBe('Hello world.');
    expect(punctuationReady).toHaveBeenCalledTimes(1);
  });

  it('a punctuationReady getter that throws is treated as false, reported once, and the start still goes on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const punctuate = vi.fn(async () => 'Hello world.');
    const punctuationReady = vi.fn(() => { throw new Error('model check failed'); });
    const { provider, seenPunctuate } = capturingProvider();
    const { runner } = setup({ punctuate, punctuationReady, shape: { provider } });
    await runner.start();
    expect(runner.state.getState().phase).toBe('running');
    expect(seenPunctuate()).toBeUndefined();
    expect(punctuationReady).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('The punctuationReady port threw');
    warn.mockRestore();
  });
});

describe("runner — the run's frozen Translation I hear", () => {
  it("starting, running and stopping carry the shape's participantSpeech", async () => {
    const { runner, clock } = setup({ shape: { participantSpeech: true }, settings: { startDelayMs: 2000 } });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'opening', participantSpeech: true });
    clock.advance(2000);
    await starting;
    expect(runner.state.getState()).toMatchObject({ phase: 'running', participantSpeech: true });
    const stopping = runner.stop();
    expect(runner.state.getState()).toMatchObject({ phase: 'stopping', participantSpeech: true });
    await stopping;
  });
});

describe("runner — the run's payer", () => {
  it("starting, running and stopping carry the payer chosen at Start", async () => {
    const { runner, clock } = setup({ shape: { payer: 'personal' }, settings: { startDelayMs: 2000 } });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', payer: 'personal' });
    clock.advance(2000);
    await starting;
    expect(runner.state.getState()).toMatchObject({ phase: 'running', payer: 'personal' });
    const stopping = runner.stop();
    expect(runner.state.getState()).toMatchObject({ phase: 'stopping', payer: 'personal' });
    await stopping;
  });

  it('a run with no payer (not a member) carries none', async () => {
    const { runner } = setup();
    await runner.start();
    expect(runner.state.getState()).not.toHaveProperty('payer');
  });
});

/** The fake, its sessions recording each `setSpeech` by leg: the participant runs the reversed pair, so its source is 'ja'. */
function speechSwitchRecorder() {
  const calls: Array<[string, boolean]> = [];
  const provider = withWhole(fakeProvider, FAKE_WHOLE, {
    start: async (request: StartRequest<unknown, unknown>, events: AdapterEvents) => {
      const session = await startFake(request as never, events);
      const leg = request.context.direction.source === 'ja' ? 'participant' : 'speaker';
      return {
        info: session.info,
        appendAudio: (pcm: Int16Array) => session.appendAudio(pcm),
        appendText: (text: string) => session.appendText(text),
        beginTurn: () => session.beginTurn(),
        endTurn: () => session.endTurn(),
        cancelTurn: () => session.cancelTurn(),
        setSpeech: (on: boolean) => { calls.push([leg, on]); },
        stop: () => session.stop(),
      };
    },
  });
  let on = true;
  const listeners = new Set<() => void>();
  const participantSpeech = { get: () => on, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; } };
  const flip = (next: boolean) => { on = next; listeners.forEach((l) => l()); };
  return { provider, calls, participantSpeech, flip };
}

describe('runner — Translation I hear switched during a run (#595)', () => {
  it("a run that speaks the other side's translation passes the switch to the participant's session, never the speaker's", async () => {
    const { provider, calls, participantSpeech, flip } = speechSwitchRecorder();
    const { runner } = setup({ participantSpeech, shape: { provider, legs: ['speaker', 'participant'], participantSpeech: true } });
    await runner.start();
    flip(false);
    flip(true);
    expect(calls).toEqual([['participant', false], ['participant', true]]);
  });

  it("a run that started without speaking the other side's translation never switches it", async () => {
    const { provider, calls, participantSpeech, flip } = speechSwitchRecorder();
    const { runner } = setup({ participantSpeech, shape: { provider, legs: ['participant'], participantSpeech: false } });
    await runner.start();
    flip(false);
    flip(true);
    expect(calls).toEqual([]);
  });

  it('switched off while the run starts: the participant session is switched off as it connects', async () => {
    const { provider, calls, participantSpeech, flip } = speechSwitchRecorder();
    const { runner, clock } = setup({ participantSpeech, shape: { provider, legs: ['participant'], participantSpeech: true }, settings: { startDelayMs: 2000 } });
    const starting = runner.start();
    await flush();
    flip(false);
    clock.advance(2000);
    await starting;
    expect(runner.state.getState().phase).toBe('running');
    expect(calls).toEqual([['participant', false]]);
  });

  it('a run that has ended is not switched', async () => {
    const { provider, calls, participantSpeech, flip } = speechSwitchRecorder();
    const { runner } = setup({ participantSpeech, shape: { provider, legs: ['participant'], participantSpeech: true } });
    await runner.start();
    await runner.stop();
    flip(false);
    expect(calls).toEqual([]);
  });
});

describe('runner — stopping', () => {
  it('a stop during a slow start cancels it: nothing stays open, nothing plays', async () => {
    const { runner, clock, sources, playback, events } = setup({ settings: { startDelayMs: 2000 } });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toEqual({ phase: 'starting', participantSpeech: false, step: 'opening' });
    await runner.stop();
    await starting;
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(sources.every((s) => s.stopped)).toBe(true);
    clock.advance(10_000);
    expect(playback.audio).not.toHaveBeenCalled();
    expect(events('session_control_clicked')).toEqual([{ action: 'start', method: 'button' }, { action: 'cancel', method: 'button' }]);
    expect(events('translation_session_start')).toEqual([]);
  });

  it('stop is idempotent: every call returns the same promise', async () => {
    const { runner, events } = setup();
    await runner.start();
    const a = runner.stop();
    const b = runner.stop('keyboard');
    expect(a).toBe(b);
    await a;
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(events('session_control_clicked')).toEqual([{ action: 'start', method: 'button' }, { action: 'stop', method: 'button' }]);
  });

  it('a start while stopping does nothing', async () => {
    const { runner, sources } = setup();
    await runner.start();
    const stopping = runner.stop();
    await runner.start();
    await stopping;
    expect(sources).toHaveLength(1);
  });

  it('finalizes open segments, reports the end, and hands the final legs to onRunEnded', async () => {
    const onRunEnded = vi.fn();
    const { runner, clock, events } = setup({ onRunEnded });
    await runner.start();
    clock.advance(600);
    await runner.stop();
    const legs = runner.conversation.snapshot();
    expect(legs[0].segments[0].final).toBe(true);
    expect(onRunEnded).toHaveBeenCalledWith(legs);
    expect(events('translation_session_end')).toEqual([{ session_id: 'run1', duration: 600, provider: 'fake', stages: STAGES, reconnect_count: 0, reconnect_down_ms: 0, reconnect_failed: false }]);
    expect(events('connection_status')).toEqual([
      { status: 'connected', provider: 'fake', stages: STAGES, channel: 'speaker' },
      { status: 'disconnected', provider: 'fake', stages: STAGES, duration_ms: 600, channel: 'speaker' },
    ]);
  });

  it('sends one playback_speed event per voice that played, before translation_session_end, as numbers, booleans and ids', async () => {
    let listener: ((r: ClipReport) => void) | undefined;
    const order: string[] = [];
    const { runner, events } = setup({
      playback: { onClipReport: (l: (r: ClipReport) => void) => { listener = l; return () => { listener = undefined; }; } },
      track: (event) => order.push(event),
    });
    await runner.start();
    listener!({ voice: 'speaker', key: 'speaker:2:0', arrivedAt: 0, inS: 2, trimmedS: 2, outS: 2, stretchedS: 0, rateMean: 1, rateMax: 1, engine: 1, backlogS: 0.5, endAt: 3000, entries: 0, exits: 0, starved: 0 });
    await runner.stop();
    const sent = events('playback_speed') as Array<Record<string, unknown>>;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ session_id: 'run1', provider: 'fake', stages: STAGES, channel: 'speaker', speed_setting: 1, server_paced: false, clips: 1, received_s: 2, rate_mean: 1, backlog_max_ms: 500 });
    const event = sent[0];
    const STRINGS = ['session_id', 'provider', 'channel'];
    const BOOLEANS = ['server_paced'];
    const ENUMS = ['speed_mode'];
    const OBJECTS = ['stages'];
    const NUMBERS = [
      'speed_setting', 'clips', 'received_s', 'played_s', 'trimmed_s', 'stretched_s', 'rate_mean', 'rate_max', 'hinted_refs',
      'stretch_entries', 'stretch_exits', 'starved_flushes', 'backlog_p50_ms', 'backlog_p95_ms', 'backlog_max_ms',
      'lag_refs', 'arrival_rate', 'arrival_rate_max_5s', 'stretch_fallbacks',
    ];
    const OPTIONAL_NUMBERS = ['engine_rate_mean', 'engine_rate_max', 'lag_p50_ms', 'lag_p95_ms', 'lag_max_ms'];
    for (const [key, value] of Object.entries(event)) {
      if (STRINGS.includes(key)) expect(typeof value, key).toBe('string');
      else if (BOOLEANS.includes(key)) expect(typeof value, key).toBe('boolean');
      else if (ENUMS.includes(key)) expect(['auto', 'fixed'], key).toContain(value);
      else if (OBJECTS.includes(key)) expect(value, key).toEqual(STAGES);
      else if (NUMBERS.includes(key) || OPTIONAL_NUMBERS.includes(key)) {
        expect(typeof value, key).toBe('number');
        expect(Number.isFinite(value), key).toBe(true);
      } else expect.fail(`unexpected property ${key}`);
    }
    for (const key of [...STRINGS, ...BOOLEANS, ...OBJECTS, ...NUMBERS]) expect(event, key).toHaveProperty(key);
    // The real guard's redaction leaves it as it is.
    const passed: unknown[] = [];
    guardPorts({ playback: { audio() {}, held() {}, clear() {}, live() {} }, analytics: { track: (_e: string, p: unknown) => passed.push(p) } } as unknown as RunnerDeps)
      .analytics.track('playback_speed', event as never);
    expect(passed).toEqual([event]);
    expect(order.indexOf('playback_speed')).toBeGreaterThan(-1);
    expect(order.indexOf('playback_speed')).toBeLessThan(order.indexOf('translation_session_end'));
  });

  it('sends none when nothing played, and logs the summary frame of a voice that did', async () => {
    const frames: Array<[string, { type: string }]> = [];
    const quiet = setup({ playback: { onClipReport: () => () => {} } });
    await quiet.runner.start();
    await quiet.runner.stop();
    expect(quiet.events('playback_speed')).toEqual([]);
    let listener: ((r: ClipReport) => void) | undefined;
    const { runner } = setup({
      playback: { onClipReport: (l: (r: ClipReport) => void) => { listener = l; return () => {}; } },
      frames: { frame: (leg, frame) => frames.push([leg, frame]) },
    });
    await runner.start();
    listener!({ voice: 'speaker', key: 'speaker:2:0', arrivedAt: 0, inS: 2, trimmedS: 2, outS: 2, stretchedS: 0, rateMean: 1, rateMax: 1, engine: 1, backlogS: 0, endAt: 3000, entries: 0, exits: 0, starved: 0 });
    await runner.stop();
    expect(frames.filter(([, f]) => f.type.startsWith('playback.speed')).map(([leg, f]) => [leg, f.type])).toEqual([['speaker', 'playback.speed'], ['speaker', 'playback.speed.summary']]);
  });

  it('reports connected and disconnected once per leg, each with its channel and the session length', async () => {
    const { runner, clock, events } = setup({ shape: { legs: ['speaker', 'participant'] } });
    await runner.start();
    clock.advance(4000);
    await runner.stop();
    const connectionEvents = events('connection_status');
    expect(connectionEvents).toHaveLength(4);
    expect(connectionEvents).toEqual(expect.arrayContaining([
      { status: 'connected', provider: 'fake', stages: STAGES, channel: 'speaker' },
      { status: 'connected', provider: 'fake', stages: STAGES, channel: 'participant' },
    ]));
    expect(connectionEvents.filter((e: any) => e.status === 'disconnected')).toEqual([
      { status: 'disconnected', provider: 'fake', stages: STAGES, channel: 'speaker', duration_ms: 4000 },
      { status: 'disconnected', provider: 'fake', stages: STAGES, channel: 'participant', duration_ms: 4000 },
    ]);
  });

  it('reports no session end and calls no onRunEnded after a refused start', async () => {
    const onRunEnded = vi.fn();
    const { runner, events } = setup({ onRunEnded, settings: { buildRefused: true } });
    await runner.start();
    expect(onRunEnded).not.toHaveBeenCalled();
    expect(events('translation_session_end')).toEqual([]);
  });

  it('a subscriber that stops the run while it is stopping gets the same promise, and the run ends once', async () => {
    const onRunEnded = vi.fn();
    const { runner, events } = setup({ onRunEnded });
    const inner: Promise<void>[] = [];
    runner.state.subscribe((s) => {
      if (s.phase === 'stopping' && inner.length === 0) inner.push(runner.stop());
    });
    await runner.start();
    const a = runner.stop();
    await a;
    expect(inner[0]).toBe(a);
    expect(onRunEnded).toHaveBeenCalledTimes(1);
    expect(events('translation_session_end')).toHaveLength(1);
  });

  it('a lease that ends the run from its abort listener does not end it twice', async () => {
    const provider = {
      ...fakeProvider,
      session: {
        acquire: async (_shape: RunShape, _s: unknown, ctx: { signal: AbortSignal; end(notice: RunNotice): void }) => {
          ctx.signal.addEventListener('abort', () => ctx.end({ code: 'lease_cut', message: 'lease cut' }));
          return { credentials: () => ({}), release: async () => {} };
        },
      },
    } as unknown as AnyProvider;
    const { runner, events } = setup({ shape: { provider } });
    await runner.start();
    await runner.stop();
    expect(events('translation_session_end')).toHaveLength(1);
    expect(runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'user' } });
  });

  it('stop clears playback before the legs finish closing', async () => {
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (request: any, events: any) => {
        const session = await startFake(request, events);
        // Spreading a `FakeSession` instance would drop its prototype
        // methods (only `info` is an own property); delegate explicitly so
        // every call still reaches the real session, only `stop` hangs.
        return {
          info: session.info,
          appendAudio: (pcm: Int16Array) => session.appendAudio(pcm),
          appendText: (text: string) => session.appendText(text),
          beginTurn: () => session.beginTurn(),
          endTurn: () => session.endTurn(),
          cancelTurn: () => session.cancelTurn(),
          stop: () => new Promise<void>(() => {}),
        };
      },
    });
    const { runner, clock, playback } = setup({ shape: { provider } });
    await runner.start();
    const stopping = runner.stop();
    await flush();
    expect(playback.clear).toHaveBeenCalled();
    expect(runner.state.getState().phase).toBe('stopping');
    clock.advance(1000);
    await stopping;
    expect(runner.state.getState().phase).toBe('idle');
  });

  it('a playback port that throws still returns the runner to idle, and it starts again', async () => {
    const { runner, clock, sources, playback } = setup({ playback: { clear: vi.fn(() => { throw new Error('playback clear failed'); }) } });
    await runner.start();
    await runner.stop();
    expect(runner.state.getState().phase).toBe('idle');
    // A throwing port must not skip `run.close()`: the first run's source
    // and adapter session must still be stopped, or the run keeps streaming
    // and playing behind the runner's back.
    expect(sources).toHaveLength(1);
    expect(sources.every((s) => s.stopped)).toBe(true);
    playback.audio.mockClear();
    clock.advance(20_000);
    expect(playback.audio).not.toHaveBeenCalled();
    await runner.start();
    expect(runner.state.getState().phase).toBe('running');
  });

  it('a subscriber that throws when the phase becomes idle still resolves stop()', async () => {
    const { runner } = setup();
    runner.state.subscribe((s) => {
      if (s.phase === 'idle') throw new Error('subscriber boom');
    });
    await runner.start();
    await runner.stop();
    expect(runner.state.getState().phase).toBe('idle');
  });

  it('a subscriber that throws when the phase becomes stopping cannot keep the run open', async () => {
    const { runner, clock, sources, playback } = setup();
    runner.state.subscribe((s) => {
      if (s.phase === 'stopping') throw new Error('subscriber boom');
    });
    await runner.start();
    await runner.stop();
    expect(runner.state.getState().phase).toBe('idle');
    expect(sources).toHaveLength(1);
    expect(sources.every((s) => s.stopped)).toBe(true);
    playback.audio.mockClear();
    clock.advance(20_000);
    expect(playback.audio).not.toHaveBeenCalled();
  });

  it('an onRunEnded that hangs does not keep the runner stopping', async () => {
    const { runner, clock } = setup({ onRunEnded: () => new Promise<void>(() => {}) });
    await runner.start();
    const stopping = runner.stop();
    await flush();
    clock.advance(1000);
    await stopping;
    expect(runner.state.getState().phase).toBe('idle');
  });

  it("waits for a leg still opening before it unwinds, so nothing is released after the run went idle", async () => {
    const order: string[] = [];
    let openParticipant!: () => void;
    const quietSource = (leg: string): Source => ({
      onPcm: () => () => {}, onEnded: () => () => {}, onDegraded: () => () => {},
      stop: async () => { order.push(`${leg} source stopped`); },
    });
    const openSource: OpenSource = async (leg) => {
      if (leg === 'participant') await new Promise<void>((resolve) => { openParticipant = resolve; });
      return quietSource(leg);
    };
    const provider = withWhole(fakeProvider, FAKE_WHOLE, { start: async () => { throw new Error('the speaker leg failed'); } });
    const { runner } = setup({ openSource, shape: { provider, legs: ['speaker', 'participant'] } });
    runner.state.subscribe((s) => { if (s.phase === 'idle') order.push('idle'); });
    const started = runner.start();
    await flush();
    openParticipant();
    await started;
    // The stack is LIFO (`stack.ts`): the speaker source is pushed first (its
    // open settles well before `flush()` returns), the participant source is
    // pushed last (its push waits on `openParticipant()`), so it unwinds
    // first. The property under test is that both precede 'idle', not which
    // of the two comes first.
    expect(order).toEqual(['participant source stopped', 'speaker source stopped', 'idle']);
  });

  it('goes idle when ending overruns closeTimeoutMs, and refuses a start while that unwind still runs', async () => {
    const { provider, finishStop } = hangingStop();
    const { runner, clock, sources, events } = setup({ shape: { provider }, closeTimeoutMs: 3000, timeoutMs: 10_000 });
    await runner.start();
    const stopped = runner.stop();
    await flush();
    clock.advance(3000);
    await stopped;
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(runner.lingers()).toBe(true);
    const opens = sources.length;
    void runner.start();
    await flush();
    expect(runner.state.getState()).toEqual({
      phase: 'idle',
      lastEnd: { reason: 'refused', notice: { code: 'still_stopping', message: 'The last session is still stopping.' } },
    });
    expect(sources.length).toBe(opens);
    // The click an ordinary refused start sends, and nothing more.
    expect(events('session_control_clicked')).toEqual([
      { action: 'start', method: 'button' }, { action: 'stop', method: 'button' }, { action: 'start', method: 'button' },
    ]);
    finishStop();
    await runner.settled();
    expect(runner.lingers()).toBe(false);
  });

  it("hands onRunEnded the overrun run's own legs once its unwind finishes, even after a start was tried meanwhile", async () => {
    const onRunEnded = vi.fn();
    const { provider, finishStop } = hangingStop();
    const { runner, clock, sources } = setup({ onRunEnded, shape: { provider }, closeTimeoutMs: 3000, timeoutMs: 10_000 });
    await runner.start();
    clock.advance(600);
    const stopped = runner.stop();
    await flush();
    clock.advance(3000);
    await stopped;
    void runner.start();
    await flush();
    clock.advance(3000);
    await flush();
    expect(sources).toHaveLength(1);
    expect(onRunEnded).not.toHaveBeenCalled();
    finishStop();
    await flush();
    expect(onRunEnded).toHaveBeenCalledTimes(1);
    // The run's own legs, never the runner's conversation set. A `clear()` of
    // the conversation during the linger empties these same legs (they are the
    // same `Conversation` objects): accepted, as the user asked for it.
    const legs = onRunEnded.mock.calls[0][0] as readonly Leg[];
    expect(legs.map((leg) => leg.session)).toEqual(['run1']);
    expect(legs[0].segments.length).toBeGreaterThan(0);
    // Once it has unwound, nothing lingers: the next start opens.
    await runner.start();
    expect(runner.state.getState().phase).toBe('running');
  });

  it('abandon reaches an ending that overran: its remaining releases fire now, and nothing is saved or reported', async () => {
    const onRunEnded = vi.fn();
    const { provider } = hangingStop();
    const { runner, clock, sources, events, playback } = setup({ onRunEnded, shape: { provider }, closeTimeoutMs: 3000, timeoutMs: 10_000 });
    await runner.start();
    const stopped = runner.stop();
    await flush();
    clock.advance(3000);
    await stopped;
    // The session's stop still hangs; the source's release is below it on the stack.
    expect(sources[0].stopped).toBe(false);
    playback.live.mockClear();
    playback.clear.mockClear();
    runner.abandon();
    expect(sources[0].stopped).toBe(true);
    expect(playback.live.mock.calls).toEqual([[false]]);
    expect(playback.clear).toHaveBeenCalledTimes(1);
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    for (let i = 0; i < 4; i++) {
      clock.advance(10_000);
      await flush();
    }
    expect(onRunEnded).not.toHaveBeenCalled();
    expect(events('translation_session_end')).toEqual([]);
    // Abandoned, it no longer lingers: the next start opens.
    await runner.start();
    expect(runner.state.getState().phase).toBe('running');
  });

  it('abandoning an ending still within its bound leaves nothing lingering once the bound passes', async () => {
    const { provider } = hangingStop();
    const { runner, clock } = setup({ shape: { provider }, closeTimeoutMs: 3000, timeoutMs: 10_000 });
    await runner.start();
    void runner.stop();
    await flush();
    runner.abandon();
    clock.advance(3000);
    await flush();
    void runner.start();
    await flush();
    expect(runner.state.getState().phase).toBe('running');
  });

  it('settled() waits for an ending, and for an unwind that outlived its bound; idle, it resolves at once', async () => {
    const order: string[] = [];
    const { provider, finishStop } = hangingStop();
    const { runner, clock } = setup({ onRunEnded: () => { order.push('saved'); }, shape: { provider }, closeTimeoutMs: 3000, timeoutMs: 10_000 });
    let idle = false;
    void runner.settled().then(() => { idle = true; });
    await flush();
    expect(idle).toBe(true);
    await runner.start();
    clock.advance(600);
    const stopped = runner.stop();
    void runner.settled().then(() => { order.push('settled'); });
    await flush();
    clock.advance(3000);
    await stopped;
    await flush();
    expect(order).toEqual([]);
    finishStop();
    await flush();
    expect(order).toEqual(['saved', 'settled']);
  });

  it('settled() after a stop within its bound resolves once the auto-save has run', async () => {
    const order: string[] = [];
    const { runner } = setup({ onRunEnded: async () => { await flush(); order.push('saved'); } });
    await runner.start();
    void runner.stop();
    await runner.settled();
    order.push('settled');
    expect(order).toEqual(['saved', 'settled']);
  });

  it('a stop during checking ends at once, without waiting for the check', async () => {
    const { runner } = setup({ ensureReady: () => new Promise(() => {}) });
    void runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'checking' });
    await runner.stop();
    expect(runner.state.getState().phase).toBe('idle');
  });

  it('a stop during a prepare that ignores its signal ends at once, without waiting for it', async () => {
    const provider = { ...fakeProvider, session: { prepare: () => new Promise(() => {}) } } as unknown as AnyProvider;
    const { runner, sources } = setup({ shape: { provider } });
    void runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'preparing' });
    let stopped = false;
    void runner.stop().then(() => { stopped = true; });
    await flush();
    expect(stopped).toBe(true);
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(sources).toHaveLength(0);
  });

  it('a check still pending when a stop came before it was even asked never rejects unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail: (error: unknown) => void = () => {};
      const { runner } = setup({ ensureReady: () => new Promise<Readiness>((_resolve, reject) => { fail = reject; }) });
      // Stops the run before `open()` asks for readiness: the signal is aborted when the check is asked.
      runner.state.subscribe((s) => { if (s.phase === 'starting') void runner.stop(); });
      await runner.start();
      fail(new Error('offline'));
      await flush();
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
      expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('runner — legs end together (D21)', () => {
  it('ends the session when one leg fails, closing every leg', async () => {
    const { runner, clock, sources, events } = setup({ shape: { legs: ['speaker', 'participant'] }, settings: { failAfterMs: 1000 } });
    await runner.start();
    clock.advance(1000);
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'leg-failed', notice: { code: 'leg_failed', message: 'fake failure' } } });
    expect(sources.every((s) => s.stopped)).toBe(true);
    expect(runner.conversation.snapshot()[0].notices).toEqual([expect.objectContaining({ severity: 'error', message: 'fake failure' })]);
    expect(events('api_error')).toHaveLength(1);
    expect(events('api_error')[0]).toMatchObject({ provider: 'fake', error_message: 'fake failure', error_type: 'server' });
  });

  it('ends the session when a source ends, and records why on its leg', async () => {
    const { runner, sources } = setup({ shape: { legs: ['speaker', 'participant'] } });
    await runner.start();
    sources[0].end('unplugged');
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'source-ended', notice: { code: 'source_ended', leg: 'speaker' } } });
    expect(runner.conversation.snapshot()[0].notices).toEqual([expect.objectContaining({ code: 'source_ended' })]);
    expect(sources[1].stopped).toBe(true);
  });

  it("records a degraded source on its leg with the source's code, throttled, and keeps running", async () => {
    const { runner, sources } = setup();
    await runner.start();
    sources[0].degrade('fell back to system audio', 'app_capture_lost_using_system_audio');
    sources[0].degrade('fell back again', 'app_capture_lost_using_system_audio');
    expect(runner.state.getState().phase).toBe('running');
    expect(runner.conversation.snapshot()[0].notices).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'app_capture_lost_using_system_audio', message: 'fell back to system audio' }),
    ]);
  });

  it("carries a source notice's params and level onto its leg", async () => {
    const { runner, sources } = setup();
    await runner.start();
    sources[0].degrade('Now using the microphone "USB Mic".', 'mic_now_using', { params: { device: 'USB Mic' }, severity: 'info' });
    expect(runner.state.getState().phase).toBe('running');
    expect(runner.conversation.snapshot()[0].notices).toEqual([
      expect.objectContaining({ severity: 'info', code: 'mic_now_using', params: { device: 'USB Mic' } }),
    ]);
  });

  it("carries a source notice's lifetime onto its leg", async () => {
    const { runner, sources } = setup();
    await runner.start();
    sources[0].degrade('Now using the microphone "USB Mic".', 'mic_now_using', { severity: 'info', lifetime: 'transient' });
    expect(runner.conversation.snapshot()[0].notices).toEqual([expect.objectContaining({ code: 'mic_now_using', lifetime: 'transient' })]);
  });
});

describe('runner — the Logs line each leg ends with (Stage 2 session end, ruling 2 (i))', () => {
  /** Every frame the frames port saw: its leg, its type and its payload. */
  function framesSeen() {
    const seen: Array<[string, string, unknown]> = [];
    const port: FramePort = { frame: (leg, f) => { seen.push([leg, f.type, f.payload]); } };
    return { seen, port, stopped: () => seen.filter(([, type]) => type === 'session.stopped') };
  }
  /** The fake, but each session frames a goodbye as it stops: what an adapter says of its own ending. */
  const sayingGoodbye = withWhole(fakeProvider, FAKE_WHOLE, {
    async start(request: StartRequest<unknown, unknown>, events: AdapterEvents) {
      const session = await startFake(request as never, events);
      // Spreading a `FakeSession` instance would drop its prototype methods; delegate explicitly.
      return {
        info: session.info,
        appendAudio: (pcm: Int16Array) => session.appendAudio(pcm),
        appendText: (text: string) => session.appendText(text),
        beginTurn: () => session.beginTurn(),
        endTurn: () => session.endTurn(),
        cancelTurn: () => session.cancelTurn(),
        stop: () => {
          events.frame({ direction: 'out', type: 'fake.goodbye' });
          return session.stop();
        },
      };
    },
  });

  it("a stop frames session.stopped once per leg, speaker first, after what each leg's adapter framed of its own ending: why, the leg's last state and the time since Start", async () => {
    const frames = framesSeen();
    const { runner, clock } = setup({ shape: { provider: sayingGoodbye, legs: ['speaker', 'participant'] }, frames: frames.port });
    await runner.start();
    clock.advance(4_000);
    await runner.stop();
    expect(frames.seen).toEqual([
      ['participant', 'fake.goodbye', undefined],
      ['speaker', 'fake.goodbye', undefined],
      ['speaker', 'session.stopped', { reason: 'user', state: 'live', elapsedMs: 4_000 }],
      ['participant', 'session.stopped', { reason: 'user', state: 'live', elapsedMs: 4_000 }],
    ]);
  });

  it('counts the time from Start, not from when the leg went live', async () => {
    const frames = framesSeen();
    const { runner, clock } = setup({ settings: { startDelayMs: 2_000 }, frames: frames.port });
    const starting = runner.start();
    await flush();
    clock.advance(2_000);
    await starting;
    expect(runner.state.getState()).toMatchObject({ phase: 'running', since: 2_000 });
    clock.advance(3_000);
    await runner.stop();
    expect(frames.stopped()).toEqual([['speaker', 'session.stopped', { reason: 'user', state: 'live', elapsedMs: 5_000 }]]);
  });

  it("a leg's failure is each leg's reason, with its notice's code and the leg that failed", async () => {
    const frames = framesSeen();
    const { runner, clock } = setup({ shape: { legs: ['speaker', 'participant'] }, settings: { failAfterMs: 1_000 }, frames: frames.port });
    await runner.start();
    clock.advance(1_000);
    await flush();
    expect(frames.stopped()).toEqual([
      ['speaker', 'session.stopped', { reason: 'leg-failed', code: 'leg_failed', leg: 'speaker', state: 'live', elapsedMs: 1_000 }],
      ['participant', 'session.stopped', { reason: 'leg-failed', code: 'leg_failed', leg: 'speaker', state: 'live', elapsedMs: 1_000 }],
    ]);
  });

  it('a start that fails, or a stop while its leg still opens, ends with the state the leg reached', async () => {
    const failed = framesSeen();
    const one = setup({ settings: { startThrows: true }, frames: failed.port });
    await one.runner.start();
    await flush();
    expect(failed.seen).toEqual([['speaker', 'session.stopped', { reason: 'start-failed', code: 'start_failed', leg: 'speaker', state: 'opening', elapsedMs: 0 }]]);

    const slow = framesSeen();
    const two = setup({ settings: { startDelayMs: 2_000 }, frames: slow.port });
    const starting = two.runner.start();
    await flush();
    two.clock.advance(500);
    await two.runner.stop();
    await starting;
    expect(slow.seen).toEqual([['speaker', 'session.stopped', { reason: 'user', state: 'opening', elapsedMs: 500 }]]);
  });

  it('a leg whose source will not open ends with no state: its adapter was never asked to start', async () => {
    const frames = framesSeen();
    const { runner } = setup({ openSource: async () => { throw new Error('permission denied'); }, frames: frames.port });
    await runner.start();
    expect(frames.seen).toEqual([['speaker', 'session.stopped', { reason: 'start-failed', code: 'start_failed', leg: 'speaker', state: null, elapsedMs: 0 }]]);
  });

  it('says nothing for a start refused before it opened anything, a stop while it checked, or a page going away', async () => {
    const refused = framesSeen();
    const one = setup({ settings: { buildRefused: true }, frames: refused.port });
    await one.runner.start();
    expect(refused.seen).toEqual([]);

    const checking = framesSeen();
    const two = setup({ ensureReady: () => new Promise(() => {}), frames: checking.port });
    void two.runner.start();
    await flush();
    await two.runner.stop();
    expect(checking.seen).toEqual([]);

    const gone = framesSeen();
    const three = setup({ frames: gone.port });
    await three.runner.start();
    three.runner.abandon();
    await flush();
    expect(gone.stopped()).toEqual([]);

    // Nor an ending that overran its bound and was then abandoned, once its release gives up.
    const overran = framesSeen();
    const { provider } = hangingStop();
    const four = setup({ shape: { provider }, frames: overran.port, closeTimeoutMs: 3_000, timeoutMs: 10_000 });
    await four.runner.start();
    const stopped = four.runner.stop();
    await flush();
    four.clock.advance(3_000);
    await stopped;
    four.runner.abandon();
    for (let i = 0; i < 4; i++) {
      four.clock.advance(10_000);
      await flush();
    }
    expect(overran.stopped()).toEqual([]);
  });

  it('an ending that overran its bound says its line once its unwind finishes, counting to the stop, not to then', async () => {
    const frames = framesSeen();
    const { provider, finishStop } = hangingStop();
    const { runner, clock } = setup({ shape: { provider }, frames: frames.port, closeTimeoutMs: 3_000, timeoutMs: 10_000 });
    await runner.start();
    clock.advance(600);
    const stopped = runner.stop();
    await flush();
    clock.advance(3_000);
    await stopped;
    expect(frames.stopped()).toEqual([]);
    finishStop();
    await flush();
    expect(frames.stopped()).toEqual([['speaker', 'session.stopped', { reason: 'user', state: 'live', elapsedMs: 600 }]]);
  });
});

describe('runner — capture carry-over', () => {
  it('hands the adapter a request of the context, config, credentials, clock, signal and punctuator alone — no track, even from a source that has one (Stage 2 Palabra, ruling 16)', async () => {
    const requests: Array<StartRequest<never, never>> = [];
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<never, never>, events: AdapterEvents) {
        requests.push(request);
        return startFake(request, events);
      },
    });
    const { runner } = setup({
      shape: { provider },
      // A capture that still carries its device track: nothing reads it.
      openSource: async () => Object.assign(createFakeSource(createVirtualClock(0)), { track: { kind: 'audio' } as MediaStreamTrack }),
    });
    await runner.start();
    expect(requests).toHaveLength(1);
    expect(Object.keys(requests[0]).sort()).toEqual(['clock', 'config', 'context', 'credentials', 'pacing', 'punctuate', 'signal']);
  });

  it('keeps capturing when the adapter throws on audio, and reports it once per failing streak', async () => {
    let appended = 0;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<never, never>, events: AdapterEvents) {
        const session = await startFake(request, events);
        // Spreading a `FakeSession` instance would drop its prototype
        // methods; delegate explicitly, only `appendAudio` throws.
        return {
          info: session.info,
          appendAudio: () => { appended += 1; throw new Error('socket closed'); },
          appendText: (text: string) => session.appendText(text),
          beginTurn: () => session.beginTurn(),
          endTurn: () => session.endTurn(),
          cancelTurn: () => session.cancelTurn(),
          stop: () => session.stop(),
        };
      },
    });
    const { runner, clock } = setup({ shape: { provider } });
    reportErrorSpy.mockClear();
    await runner.start();
    clock.advance(500);
    expect(appended).toBeGreaterThanOrEqual(4);
    expect(reportErrorSpy.mock.calls.filter(([, message]) => String(message).includes('socket closed'))).toHaveLength(1);
  });
});

describe('runner — the conversation', () => {
  it('outlives the run until the next start replaces it', async () => {
    const { runner, clock } = setup();
    await runner.start();
    clock.advance(5000);
    await runner.stop();
    expect(runner.conversation.snapshot()[0].segments.length).toBeGreaterThan(0);
    await runner.start();
    expect(runner.conversation.snapshot()[0].session).toBe('run2');
    expect(runner.conversation.snapshot()[0].segments).toEqual([]);
  });

  it('records the provider and the models its run described on the conversation, and when the run started', async () => {
    const { runner, clock } = setup();
    expect(runner.conversation.info).toBeNull();
    const startedAt = clock.now();
    await runner.start();
    // The fake describes every stage as 'fake' (`src/providers/fake/provider.ts`).
    expect(runner.conversation.info).toEqual({ provider: 'fake', stages: { transcription: 'fake', translation: 'fake', speech: 'fake' }, models: { asrModel: 'fake', translationModel: 'fake', ttsModel: 'fake' }, startedAt });
  });

  it('records on the conversation the line-up id that served each stage, as the shape froze it', async () => {
    const stages = { transcription: 'local_inference', translation: 'bing', speech: 'edge' };
    const { runner } = setup({ shape: { lineUp: stages } });
    await runner.start();
    expect(runner.conversation.info?.stages).toEqual(stages);
  });

  it('keeps no replay audio when keepReplayAudio is off', async () => {
    const { runner, clock } = setup({ shape: { keepReplayAudio: false } });
    await runner.start();
    clock.advance(5000);
    const speech = runner.conversation.snapshot()[0].segments.flatMap((s) => s.speech);
    expect(speech.length).toBeGreaterThan(0);
    expect(speech.every((s) => s.pcm.length === 0)).toBe(true);
  });

  it('applies keepReplayAudio during a run, and a new run takes its current value', async () => {
    let keep = true;
    const listeners = new Set<() => void>();
    const replayAudio = { get: () => keep, subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); } };
    const { runner, clock } = setup({ replayAudio, shape: { keepReplayAudio: false } });
    await runner.start();
    clock.advance(5000);
    const speech = () => runner.conversation.snapshot()[0].segments.flatMap((s) => s.speech);
    expect(speech().some((s) => s.pcm.length > 0)).toBe(true);
    keep = false;
    listeners.forEach((l) => l());
    expect(speech().every((s) => s.pcm.length === 0)).toBe(true);
  });

  it('discards events from a run that has ended', async () => {
    let late: ((e: { ref: number; side: 'source' }) => void) | undefined;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (_request: unknown, events: { segmentOpened(e: { ref: number; side: 'source' }): void }) => {
        late = (e) => events.segmentOpened(e);
        return { appendAudio() {}, appendText() {}, beginTurn() {}, endTurn() {}, cancelTurn() {}, async stop() {}, info: {} };
      },
    });
    const { runner } = setup({ shape: { provider } });
    await runner.start();
    await runner.stop();
    late!({ ref: 9, side: 'source' });
    expect(runner.conversation.snapshot()[0].segments).toEqual([]);
  });

  it('an event arriving while fill-in settles is discarded', async () => {
    let captured: AdapterEvents | undefined;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (_request: unknown, events: AdapterEvents) => {
        captured = events;
        events.segmentOpened({ ref: 1, side: 'source' });
        events.segmentText({ ref: 1, text: 'no terminal punctuation' });
        events.segmentClosed({ ref: 1 });
        return { appendAudio() {}, appendText() {}, beginTurn() {}, endTurn() {}, cancelTurn() {}, async stop() {}, info: {} };
      },
    });
    const { runner, clock } = setup({ shape: { provider }, punctuate: () => new Promise<string | null>(() => {}) });
    await runner.start();
    const stopping = runner.stop();
    await flush();
    captured!.segmentOpened({ ref: 7, side: 'source' });
    clock.advance(1000);
    await stopping;
    expect(runner.conversation.snapshot()[0].segments.some((s) => s.ref === 7)).toBe(false);
  });
});

describe('runner — guarded ports (F1)', () => {
  it('a playback port that throws on audio does not reach the adapter', async () => {
    const audio = vi.fn(() => { throw new Error('sink gone'); });
    const { runner, clock } = setup({ playback: { audio } });
    await runner.start();
    // The exchange's first translated audio lands at 1300 ms: its block starts
    // at 500, and the translation's audio 800 ms into the block.
    clock.advance(1500);
    expect(audio).toHaveBeenCalled();
    expect(runner.state.getState().phase).toBe('running');
    expect(runner.conversation.snapshot()[0].segments.map((s) => s.side)).toEqual(['source', 'translation']);
  });

  it('an analytics port that throws neither fails a start nor skips onRunEnded', async () => {
    const onRunEnded = vi.fn();
    const { runner } = setup({ onRunEnded, track: () => { throw new Error('posthog'); } });
    await runner.start();
    expect(runner.state.getState().phase).toBe('running');
    await runner.stop();
    expect(runner.state.getState().phase).toBe('idle');
    expect(onRunEnded).toHaveBeenCalledTimes(1);
  });

  it('reports a playback port that keeps throwing on audio once, not once per chunk', async () => {
    const audio = vi.fn(() => { throw new Error('sink gone'); });
    const { runner, clock } = setup({ playback: { audio } });
    reportErrorSpy.mockClear();
    await runner.start();
    clock.advance(10_000);
    expect(audio.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(reportErrorSpy.mock.calls.filter(([, message]) => String(message).includes('playback.audio'))).toHaveLength(1);
  });

  it('reports it again once it has recovered and fails anew', async () => {
    let calls = 0;
    const audio = vi.fn(() => {
      calls += 1;
      if (calls === 1 || calls === 3) throw new Error('sink gone');
      return [];
    });
    const { runner, clock } = setup({ playback: { audio } });
    reportErrorSpy.mockClear();
    await runner.start();
    clock.advance(10_000);
    expect(reportErrorSpy.mock.calls.filter(([, message]) => String(message).includes('playback.audio'))).toHaveLength(2);
  });
});

describe('runner — a refused start', () => {
  it('goes straight back to idle: no stopping phase, and playback is left alone', async () => {
    const { runner, playback } = setup({ settings: { buildRefused: true } });
    const phases: string[] = [];
    runner.state.subscribe((s) => { phases.push(s.phase); });
    await runner.start();
    expect(runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'refused' } });
    expect(phases).not.toContain('stopping');
    expect(playback.clear).not.toHaveBeenCalled();
  });
});

describe('runner — playback live signal (T8)', () => {
  it('tells playback when the run is live and when it ended, and clears the replay where the conversation is replaced', async () => {
    const { runner, playback } = setup();
    await runner.start();
    expect(playback.clear).toHaveBeenCalledTimes(1);
    expect(playback.live.mock.calls).toEqual([[true]]);
    await runner.stop();
    expect(playback.live.mock.calls).toEqual([[true], [false]]);
  });

  it('a refused start clears nothing: the replay of the kept conversation plays on', async () => {
    const { runner, playback } = setup({ ready: { state: 'not-ready', reason: 'no' } });
    await runner.start();
    expect(playback.clear).not.toHaveBeenCalled();
  });

  it('a subscriber that stops the run as it goes running leaves playback not live', async () => {
    const { runner, playback } = setup();
    runner.state.subscribe((s) => { if (s.phase === 'running') void runner.stop(); });
    await runner.start();
    await flush();
    expect(runner.state.getState().phase).toBe('idle');
    expect(playback.live.mock.calls[playback.live.mock.calls.length - 1]).toEqual([false]);
  });
});

describe('runner — subscriber isolation (F2)', () => {
  it('a subscriber that throws does not keep a later subscriber from hearing each phase', async () => {
    const { runner } = setup();
    runner.state.subscribe(() => { throw new Error('buggy surface'); });
    const seen: string[] = [];
    runner.state.subscribe((s) => { seen.push(s.phase); });
    await runner.start();
    await runner.stop();
    expect(runner.state.getState().phase).toBe('idle');
    // Distinct phases in order; 'starting' is announced once per step (only
    // 'checking' and 'opening' for the default fake, with no `prepare` hook).
    const distinct = seen.filter((phase, i) => phase !== seen[i - 1]);
    expect(distinct).toEqual(['starting', 'running', 'stopping', 'idle']);
  });
});

describe('runner — a leg still opening waits for the lease (F3)', () => {
  it('a leg still opening when Stop lands is closed before the lease is released, and before stop() resolves', async () => {
    const order: string[] = [];
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      session: {
        acquire: async () => ({ credentials: () => ({}), release: async () => { order.push('lease released'); } }),
      },
      // Ignores the signal: the delay is on the run's clock, unrelated to the abort.
      async start(request: StartRequest<never, never>, events: AdapterEvents) {
        await new Promise<void>((resolve) => { request.clock.setTimeout(resolve, 500); });
        const inner = await startFake({ ...request, signal: new AbortController().signal }, events);
        return {
          ...inner, info: inner.info, appendAudio: () => {}, appendText: () => {}, beginTurn: () => {}, endTurn: () => {}, cancelTurn: () => {},
          stop: async () => { order.push('leg closed'); },
        };
      },
    });
    const { runner, clock } = setup({ shape: { provider } });
    const starting = runner.start();
    await flush();
    const stopping = runner.stop();
    // Nothing left to release is clock-gated yet: let it run to completion
    // (real microtasks only). Before the fix, `close()` unwinds right away —
    // with only the lease and the source's own entries on the stack, since the
    // leg's own session hasn't been deferred yet — so the lease is *already*
    // released here, before the leg has even finished opening.
    await flush();
    clock.advance(500);
    await flush();
    await stopping;
    expect(order).toEqual(['leg closed', 'lease released']);
    await starting;
  });
});

describe('runner — cancel at each starting step (F5)', () => {
  it('a stop during checking (a slow readiness check) cancels the start', async () => {
    let land!: () => void;
    const gate = new Promise<void>((resolve) => { land = resolve; });
    const { runner, sources, events } = setup({ ensureReady: () => gate.then((): Readiness => ({ state: 'ready', models: [] })) });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'checking' });
    const stopping = runner.stop();
    land();
    await stopping;
    await starting;
    await flush();
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(sources).toHaveLength(0);
    expect(events('translation_session_start')).toEqual([]);
  });

  it('a stop during preparing (a slow prepare hook) cancels the start', async () => {
    let land!: () => void;
    const gate = new Promise<void>((resolve) => { land = resolve; });
    const provider = { ...fakeProvider, session: { prepare: () => gate.then(() => ({})) } } as unknown as AnyProvider;
    const { runner, sources, events } = setup({ shape: { provider } });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'preparing' });
    const stopping = runner.stop();
    land();
    await stopping;
    await starting;
    await flush();
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(sources).toHaveLength(0);
    expect(events('translation_session_start')).toEqual([]);
  });

  it('a stop during acquire (a slow lease) cancels the start, stops the source it opened, and still releases the lease', async () => {
    let land!: () => void;
    const gate = new Promise<void>((resolve) => { land = resolve; });
    let released = false;
    const provider = {
      ...fakeProvider,
      session: { acquire: () => gate.then(() => ({ credentials: () => ({}), release: async () => { released = true; } })) },
    } as unknown as AnyProvider;
    const { runner, sources, events } = setup({ shape: { provider } });
    const starting = runner.start();
    await flush();
    // The lease runs after `opening` began and the sources opened (Stage 2 Kizuna Soniox, ruling 9).
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'opening' });
    expect(sources).toHaveLength(1);
    const stopping = runner.stop();
    land();
    await stopping;
    await starting;
    await flush();
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(sources[0].stopped).toBe(true);
    expect(events('translation_session_start')).toEqual([]);
    expect(released).toBe(true);
  });

  it('a lease waiting for the previous session shows the waiting step, and opening again once it stops waiting', async () => {
    let land!: () => void;
    const gate = new Promise<void>((resolve) => { land = resolve; });
    let ctx!: LeaseContext;
    const provider = {
      ...fakeProvider,
      session: {
        acquire: (_shape: unknown, _settings: unknown, c: LeaseContext) => {
          ctx = c;
          return gate.then(() => ({ credentials: () => ({}), release: async () => {} }));
        },
      },
    } as unknown as AnyProvider;
    const { runner } = setup({ shape: { provider } });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'opening' });
    ctx.waiting?.(true);
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'waiting' });
    ctx.waiting?.(false);
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'opening' });
    land();
    await starting;
    expect(runner.state.getState()).toMatchObject({ phase: 'running' });
  });

  it("a stop while a lease run's source is opening mints no lease, and stops the source once it opens", async () => {
    let land!: () => void;
    const gate = new Promise<void>((resolve) => { land = resolve; });
    const acquire = vi.fn(async () => ({ credentials: () => ({}), release: async () => {} }));
    const provider = { ...fakeProvider, session: { acquire } } as unknown as AnyProvider;
    const opened: FakeSource[] = [];
    const { runner, events } = setup({
      shape: { provider },
      openSource: async () => {
        await gate;
        const source = createFakeSource(createVirtualClock(0));
        opened.push(source);
        return source;
      },
    });
    const starting = runner.start();
    await flush();
    expect(runner.state.getState()).toMatchObject({ phase: 'starting', step: 'opening' });
    const stopping = runner.stop();
    land();
    await stopping;
    await starting;
    await flush();
    expect(acquire).not.toHaveBeenCalled();
    expect(opened).toHaveLength(1);
    expect(opened[0].stopped).toBe(true);
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(events('translation_session_start')).toEqual([]);
  });

  // The 'opening' step is already covered by "a stop during a slow start
  // cancels it" above (runner — stopping); not duplicated here.

  it('a leg failing while the other leg is still opening ends the start and closes both (D22)', async () => {
    let failSpeaker!: () => void;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<never, never>, ev: AdapterEvents) {
        if (request.context.direction.source === 'en') {
          const inner = await startFake(request, ev);
          failSpeaker = () => ev.failed({ message: 'boom', code: 'network' });
          return inner;
        }
        return new Promise<never>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason));
        });
      },
    });
    const { runner, sources, events } = setup({ shape: { legs: ['speaker', 'participant'], provider } });
    const starting = runner.start();
    await flush();
    failSpeaker();
    await starting;
    await flush();
    expect(runner.state.getState()).toMatchObject({
      phase: 'idle',
      lastEnd: { reason: 'leg-failed', notice: { code: 'network', message: 'boom', leg: 'speaker' } },
    });
    expect(sources.every((s) => s.stopped)).toBe(true);
    expect(events('translation_session_start')).toEqual([]);
  });
});

describe('runner — small corrections (F6)', () => {
  it('captures the session duration when the stop lands, not after teardown finishes', async () => {
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (request: any, events: any) => {
        const session = await startFake(request, events);
        return {
          info: session.info,
          appendAudio: (pcm: Int16Array) => session.appendAudio(pcm),
          appendText: (text: string) => session.appendText(text),
          beginTurn: () => session.beginTurn(),
          endTurn: () => session.endTurn(),
          cancelTurn: () => session.cancelTurn(),
          // Hangs; the stack's own release timeout is what ends it, consuming clock time.
          stop: () => new Promise<void>(() => {}),
        };
      },
    });
    const { runner, clock, events } = setup({ shape: { provider } });
    await runner.start();
    clock.advance(600);
    const stopping = runner.stop();
    await flush();
    clock.advance(1000); // fires the stack's release timeout — teardown time that must not count
    await stopping;
    expect(events('translation_session_end')).toEqual([{ session_id: 'run1', duration: 600, provider: 'fake', stages: STAGES, reconnect_count: 0, reconnect_down_ms: 0, reconnect_failed: false }]);
  });

  it('redacts the adapter failure message before tracking api_error', async () => {
    let ev!: AdapterEvents;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      async start(request: StartRequest<never, never>, events: AdapterEvents) { ev = events; return startFake(request, events); },
    });
    const { runner, events: tracked } = setup({ shape: { provider } });
    await runner.start();
    ev.failed({ message: 'rejected: sk-1234567890abcdef', code: 'auth' });
    await flush();
    const apiError = tracked('api_error')[0] as { error_message: string };
    expect(apiError.error_message).not.toContain('sk-1234567890abcdef');
    expect(apiError.error_message).toContain('[REDACTED]');
  });

  it('records a start failure with its cause, next to error_occurred', async () => {
    reportErrorSpy.mockClear();
    const { runner } = setup({ settings: { startThrows: true } });
    await runner.start();
    await flush();
    expect(reportErrorSpy).toHaveBeenCalledWith(
      'SessionRunner',
      'The session did not start: The fake failed to start (fault knob).',
      expect.objectContaining({ cause: expect.any(Error) }),
    );
  });
});

describe('runner — abandon', () => {
  it('closes every leg and source synchronously, goes idle, and saves nothing', async () => {
    const onRunEnded = vi.fn();
    const stops: string[] = [];
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (request: unknown, events: unknown) => {
        const session = await startFake(request as never, events as never);
        return { ...session, stop: () => { stops.push('session'); return session.stop(); } };
      },
    });
    const { runner, sources } = setup({ onRunEnded, shape: { provider } });
    await runner.start();
    const stopSource = vi.spyOn(sources[0], 'stop');
    runner.abandon();
    expect(stops).toEqual(['session']);
    expect(stopSource).toHaveBeenCalledTimes(1);
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    await flush();
    expect(onRunEnded).not.toHaveBeenCalled();
  });

  it('does nothing when idle', () => {
    const { runner } = setup();
    runner.abandon();
    expect(runner.state.getState()).toEqual({ phase: 'idle' });
  });

  it('closes a push-to-translate hold, and drops the queued audio', async () => {
    const { runner, playback } = setup({ shape: { turnMode: 'push-to-translate' } });
    await runner.start();
    runner.press();
    expect(playback.held.mock.calls).toEqual([[true]]);
    playback.clear.mockClear();
    runner.abandon();
    expect(playback.held.mock.calls).toEqual([[true], [false]]);
    expect(playback.clear).toHaveBeenCalledTimes(1);
  });

  it('preempts a stop still closing: no end analytics, no auto-save, and the idle state stays its own', async () => {
    const onRunEnded = vi.fn();
    let finishStop!: () => void;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (request: unknown, events: unknown) => {
        const session = await startFake(request as never, events as never);
        return { ...session, stop: () => new Promise<void>((resolve) => { finishStop = resolve; }) };
      },
    });
    const { runner, events } = setup({ onRunEnded, shape: { provider } });
    await runner.start();
    const stopping = runner.stop();
    await flush();
    runner.abandon();
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    finishStop();
    await stopping;
    await flush();
    expect(onRunEnded).not.toHaveBeenCalled();
    expect(events('translation_session_end')).toEqual([]);
    expect(runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
  });
});

describe('runner — what an abandoned run still releases', () => {
  /** A source that stops when told to. */
  function slowSource(clock: ReturnType<typeof createVirtualClock>) {
    let stopped!: () => void;
    const source = createFakeSource(clock);
    source.stop = () => new Promise<void>((resolve) => { stopped = resolve; });
    return { source, stopped: () => stopped() };
  }

  it('is null without one, and lasts until the releases have finished', async () => {
    const { runner, sources } = setup();
    expect(runner.releasing()).toBeNull();
    await runner.start();
    let stopped!: () => void;
    sources[0].stop = () => new Promise<void>((resolve) => { stopped = resolve; });
    // Known already to who hears that the run is idle.
    const seen: boolean[] = [];
    runner.state.subscribe((now) => { if (now.phase === 'idle') seen.push(runner.releasing() !== null); });
    runner.abandon();
    expect(seen).toEqual([true]);
    const done = vi.fn();
    void runner.releasing()!.then(done);
    await flush();
    expect(done).not.toHaveBeenCalled();
    // An ending is another matter: none is in flight.
    expect(runner.lingers()).toBe(false);
    await runner.settled();
    stopped();
    await flush();
    expect(done).toHaveBeenCalledTimes(1);
    expect(runner.releasing()).toBeNull();
  });

  it('gives up on a release that never finishes after the bound of an ending', async () => {
    const { runner, sources, clock } = setup({ closeTimeoutMs: 3000 });
    await runner.start();
    sources[0].stop = () => new Promise<void>(() => {});
    runner.abandon();
    clock.advance(2999);
    await flush();
    expect(runner.releasing()).not.toBeNull();
    clock.advance(1);
    await flush();
    expect(runner.releasing()).toBeNull();
  });

  it('covers an ending past its bound', async () => {
    const { provider, finishStop } = hangingStop();
    const { runner, clock } = setup({ shape: { provider }, closeTimeoutMs: 3000, timeoutMs: 10_000 });
    await runner.start();
    void runner.stop();
    await flush();
    clock.advance(3000);
    await flush();
    expect(runner.lingers()).toBe(true);
    runner.abandon();
    expect(runner.lingers()).toBe(false);
    await flush();
    expect(runner.releasing()).not.toBeNull();
    finishStop();
    await flush();
    expect(runner.releasing()).toBeNull();
  });

  it('covers a source that opens only after the run was abandoned', async () => {
    let open!: () => void;
    let slow!: ReturnType<typeof slowSource>;
    const clock = createVirtualClock(0);
    const { runner, clock: own } = setup({ timeoutMs: 1000, openSource: () => new Promise((resolve) => { open = () => { slow = slowSource(clock); resolve(slow.source); }; }) });
    void runner.start();
    await flush();
    runner.abandon();
    await flush();
    // Longer than an opening may hold up a stop.
    own.advance(2000);
    await flush();
    expect(runner.releasing()).not.toBeNull();
    open();
    await flush();
    expect(runner.releasing()).not.toBeNull();
    slow.stopped();
    await flush();
    expect(runner.releasing()).toBeNull();
  });
});

describe('runner — review before speaking', () => {
  it('holds speaker speech until Send, drops a skipped sentence, and publishes what was heard and will be spoken', async () => {
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const clearReview = vi.fn();
    const speechReview = {
      update: (items: readonly SpeechReviewItem[]) => { updates.push(items); },
      clear: clearReview,
    };
    const { runner, clock, playback } = setup({ shape: { reviewSpeech: true }, speechReview });
    await runner.start();
    clock.advance(1300);
    const firstRef = 2;
    const secondRef = 4;
    expect(playback.audio).not.toHaveBeenCalled();
    expect(updates[updates.length - 1]).toEqual([{ leg: 'speaker', ref: firstRef, id: expect.any(String), source: 'Hello, how are you?', translation: 'こんにちは、お元気ですか？', ready: false }]);
    runner.approveSpeech('speaker', firstRef);
    expect(playback.audio).not.toHaveBeenCalled();

    // Once the translation closes, Send lets the held clips out, and later clips of the sentence play at once.
    clock.advance(1000);
    expect(updates[updates.length - 1]).toEqual([{ leg: 'speaker', ref: firstRef, id: expect.any(String), source: 'Hello, how are you?', translation: 'こんにちは、お元気ですか？', ready: true }]);
    runner.approveSpeech('speaker', firstRef);
    expect(playback.audio.mock.calls.every(([, ref]) => ref === firstRef)).toBe(true);
    clock.advance(10_000);
    expect(playback.audio.mock.calls.filter(([, ref]) => ref === firstRef)).toHaveLength(3);

    // The second sentence is held too; Skip drops it and publishes an empty list.
    expect(updates[updates.length - 1]).toEqual([{ leg: 'speaker', ref: secondRef, id: expect.any(String), source: 'I am fine. Thank you.', translation: '元気です。ありがとう。', ready: true }]);
    runner.skipSpeech('speaker', secondRef);
    expect(playback.audio.mock.calls.filter(([, ref]) => ref === secondRef)).toHaveLength(0);
    expect(updates[updates.length - 1]).toEqual([]);

    await runner.stop();
    expect(clearReview).toHaveBeenCalled();
  });

  it('does not hold speaker speech when review is off', async () => {
    const { runner, clock, playback } = setup();
    await runner.start();
    clock.advance(5000);
    expect(playback.audio.mock.calls.length).toBeGreaterThan(0);
  });

  it('gates by the effective voice and keeps the originating row leg', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const playbackAudio = vi.fn(() => ['them'] as const);
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg), legs: ['speaker', 'participant'], reviewSpeech: true },
      speechReview,
      playback: { audio: playbackAudio },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    const participant = eventsByLeg.participant!;
    emitExchange(participant, 10, 'こんにちは', 'Hello', 'p1');
    emitExchange(speaker, 20, '你好', 'Hello', 's1');

    // A speaker voice reading a participant row is outgoing speech: hold it and keep its row leg.
    participant.audio({ ref: 11, pcm: new Int16Array(240), voice: 'speaker' });
    expect(playback.audio).not.toHaveBeenCalled();
    expect(updates[updates.length - 1]).toEqual([{ leg: 'participant', ref: 11, id: expect.any(String), source: 'こんにちは', translation: 'Hello', ready: true }]);

    // A participant voice reading a speaker row is incoming speech: it must not wait for Send.
    speaker.audio({ ref: 21, pcm: new Int16Array(240), voice: 'participant' });
    expect(playback.audio.mock.calls[0].slice(0, 4)).toEqual(['speaker', 21, expect.any(Int16Array), 'participant']);

    runner.approveSpeech('participant', 11);
    expect(playback.audio.mock.calls[1].slice(0, 4)).toEqual(['participant', 11, expect.any(Int16Array), 'speaker']);
  });

  it('replays held speech ranges when Send releases them', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const agentText = vi.fn(() => true);
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg, { agentText }), reviewSpeech: true },
      speechReview,
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello there', 'r1');

    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    speaker.speechRanges({ ref: 2, ranges: [{ index: 0, range: [0, 11] }] });
    expect(playback.audio).not.toHaveBeenCalled();
    expect(agentText).not.toHaveBeenCalled();
    expect(updates[updates.length - 1]).toEqual([{ leg: 'speaker', ref: 2, id: expect.any(String), source: 'Hi', translation: 'Hello there', ready: true }]);

    runner.approveSpeech('speaker', 2);
    expect(playback.audio).toHaveBeenCalledTimes(1);
    expect(playback.audio.mock.calls[0].slice(0, 2)).toEqual(['speaker', 2]);
    expect(agentText).toHaveBeenCalledWith('Hello there', false);
  });

  it('keeps Skip decisions after a live Clear, so later clips of that sentence stay dropped', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = {
      update: (items: readonly SpeechReviewItem[]) => { updates.push(items); },
      clear: () => { updates.push([]); },
    };
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello', 'c1');
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1]).toHaveLength(1);

    runner.clear();
    expect(playback.clear).toHaveBeenCalled();
    expect(updates[updates.length - 1]).toEqual([]);
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(playback.audio).not.toHaveBeenCalled();
    expect(updates[updates.length - 1]).toEqual([]);
  });

  it('refreshes held review text when L1 punctuation fill-in lands', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    let resolveFill: (text: string) => void = () => {};
    const fill = new Promise<string | null>((resolve) => { resolveFill = resolve; });
    const punctuate = () => fill;
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
      punctuate,
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    speaker.segmentOpened({ ref: 1, side: 'source', origin: 'f1' });
    speaker.segmentText({ ref: 1, text: 'Hello there' });
    speaker.segmentClosed({ ref: 1, origin: 'f1' });
    speaker.segmentOpened({ ref: 2, side: 'translation', origin: 'f1' });
    speaker.segmentText({ ref: 2, text: 'こんにちは' });
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1][0].source).toBe('Hello there');

    resolveFill('Hello there.');
    await runner.conversation.get('speaker')!.settled();
    expect(updates[updates.length - 1][0].source).toBe('Hello there.');
  });

  it('requires a complete, nonempty translation before approving speech', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    speaker.segmentOpened({ ref: 1, side: 'source' });
    speaker.segmentText({ ref: 1, text: 'Hi' });
    speaker.segmentClosed({ ref: 1 });
    speaker.segmentOpened({ ref: 2, side: 'translation' });
    speaker.segmentText({ ref: 2, text: 'Hello' });
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1]).toEqual([{ leg: 'speaker', ref: 2, id: expect.any(String), source: 'Hi', translation: 'Hello', ready: false }]);
    runner.approveSpeech('speaker', 2);
    expect(playback.audio).not.toHaveBeenCalled();

    speaker.segmentClosed({ ref: 2 });
    expect(updates[updates.length - 1][0].ready).toBe(true);
    runner.approveSpeech('speaker', 2);
    expect(playback.audio).toHaveBeenCalledTimes(1);

    speaker.segmentOpened({ ref: 3, side: 'translation' });
    speaker.segmentText({ ref: 3, text: '   ' });
    speaker.segmentClosed({ ref: 3 });
    speaker.audio({ ref: 3, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1][0]).toMatchObject({ ref: 3, translation: '   ', ready: false });
    runner.approveSpeech('speaker', 3);
    expect(playback.audio).toHaveBeenCalledTimes(1);
  });

  it('keeps held and skipped audio out of replayable L1 speech', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    const speechOf = (ref: number) => runner.conversation.get('speaker')!.snapshot().segments.find((s) => s.ref === ref)!.speech;
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(speechOf(2)[0].pcm).toHaveLength(0);
    runner.approveSpeech('speaker', 2);
    expect(speechOf(2)[0].pcm).toHaveLength(240);

    speaker.audio({ ref: 4, pcm: new Int16Array(240) });
    runner.skipSpeech('speaker', 4);
    expect(speechOf(4)[0].pcm).toHaveLength(0);
  });

  it('marks closed translations skipped on Clear before their first clip arrives', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = {
      update: (items: readonly SpeechReviewItem[]) => { updates.push(items); },
      clear: () => { updates.push([]); },
    };
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello', 'c1');
    runner.clear();
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(playback.audio).not.toHaveBeenCalled();
    expect(updates[updates.length - 1]).toEqual([]);
  });

  it('matches source speech with bounded one-to-one inferred pairing', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner, clock } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    const translation = (ref: number, text: string) => {
      speaker.segmentOpened({ ref, side: 'translation' });
      speaker.segmentText({ ref, text });
      speaker.segmentClosed({ ref });
    };
    speaker.segmentOpened({ ref: 1, side: 'source' });
    speaker.segmentText({ ref: 1, text: 'First' });
    speaker.segmentClosed({ ref: 1 });
    translation(2, '一');
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1][0].source).toBe('First');

    translation(4, '二');
    speaker.audio({ ref: 4, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1].find((item) => item.ref === 4)?.source).toBe('');

    clock.advance(5000);
    translation(6, '三');
    speaker.audio({ ref: 6, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1].find((item) => item.ref === 6)?.source).toBe('');
  });

  it('replays buffered speech ranges after each held clip', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const texts: string[] = [];
    const agentText = vi.fn((text: string) => { texts.push(text); return true; });
    const speechReview = { update: vi.fn(), clear: vi.fn() };
    const { runner } = setup({
      shape: { provider: manualProvider(eventsByLeg, { agentText }), reviewSpeech: true },
      speechReview,
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', '0123456789', 'r1');
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    speaker.audio({ ref: 2, pcm: new Int16Array(240), range: [5, 10] });
    speaker.speechRanges({ ref: 2, ranges: [{ index: 0, range: [0, 5] }] });
    expect(texts).toEqual([]);

    runner.approveSpeech('speaker', 2);
    expect(texts).toEqual(['01234', '56789']);
  });

  it('re-reviews an approved sentence when its final text changes before a late clip', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    runner.approveSpeech('speaker', 2);
    expect(playback.audio).toHaveBeenCalledTimes(1);

    // Same content: a later clip of the approved sentence plays at once.
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(playback.audio).toHaveBeenCalledTimes(2);

    // Late final words change what was approved: the next clip waits for a fresh review.
    speaker.segmentText({ ref: 2, text: 'Hello, world' });
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(playback.audio).toHaveBeenCalledTimes(2);
    expect(updates[updates.length - 1]).toEqual([{ leg: 'speaker', ref: 2, id: expect.any(String), source: 'Hi', translation: 'Hello, world', ready: true }]);
    runner.approveSpeech('speaker', 2);
    expect(playback.audio).toHaveBeenCalledTimes(3);
  });

  it('passes each clip original L1 speech index when both voices read one row', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const texts: string[] = [];
    const agentText = vi.fn((text: string) => { texts.push(text); return true; });
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const playbackAudio = vi.fn((..._args: unknown[]) => ['them'] as const);
    const { runner } = setup({
      shape: { provider: manualProvider(eventsByLeg, { agentText }), legs: ['speaker', 'participant'], reviewSpeech: true },
      speechReview,
      playback: { audio: playbackAudio },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello there', 'r1');

    // Speaker clip 0 waits; participant clip 1 plays immediately with its original index.
    speaker.audio({ ref: 2, pcm: new Int16Array(240), range: [0, 5] });
    speaker.audio({ ref: 2, pcm: new Int16Array(240), range: [6, 11], voice: 'participant' });
    expect(playbackAudio).toHaveBeenCalledTimes(1);
    expect(playbackAudio.mock.calls[0].slice(0, 4)).toEqual(['speaker', 2, expect.any(Int16Array), 'participant']);
    expect(playbackAudio.mock.calls[0][5]).toBe(1);
    expect(texts).toEqual(['there']);
    expect(updates[updates.length - 1]).toHaveLength(1);

    // Send releases speaker clip 0 with its original index, not the participant's.
    runner.approveSpeech('speaker', 2);
    expect(playbackAudio).toHaveBeenCalledTimes(2);
    expect(playbackAudio.mock.calls[1].slice(0, 4)).toEqual(['speaker', 2, expect.any(Int16Array), undefined]);
    expect(playbackAudio.mock.calls[1][5]).toBe(0);
    expect(texts).toEqual(['there', 'Hello']);
  });

  it('expires whole waiting sentences past the pending audio bound as skipped with a notice', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const speechReview = { update: (items: readonly SpeechReviewItem[]) => { updates.push(items); }, clear: vi.fn() };
    const { runner, playback } = setup({
      shape: { provider: manualProvider(eventsByLeg), reviewSpeech: true },
      speechReview,
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    // Each clip is half the bound plus one sample: the second clip expires the oldest sentence.
    const half = new Int16Array(MAX_PENDING_REVIEW_BYTES / 4 + 1);
    speaker.audio({ ref: 2, pcm: half });
    speaker.audio({ ref: 4, pcm: half });
    expect(updates[updates.length - 1].map((item) => item.ref)).toEqual([4]);
    expect(playback.audio).not.toHaveBeenCalled();
    expect(runner.conversation.get('speaker')!.snapshot().notices).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'review_audio_expired' }),
    ]);

    // A later clip of the expired sentence stays skipped: it never reappears and never plays.
    speaker.audio({ ref: 2, pcm: new Int16Array(240) });
    expect(updates[updates.length - 1].map((item) => item.ref)).toEqual([4]);
    expect(playback.audio).not.toHaveBeenCalled();

    // The sentence still within the bound can be sent explicitly.
    runner.approveSpeech('speaker', 4);
    expect(playback.audio).toHaveBeenCalledTimes(1);
  });

  /** A run under review whose provider the test drives, one leg unless said. */
  async function reviewing(o: { legs?: LegName[]; review?: boolean; agentText?: (text: string) => boolean } = {}) {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    const updates: Array<readonly SpeechReviewItem[]> = [];
    const texts: string[] = [];
    const outcomes: Record<string, string> = {};
    const speechReview = {
      update: (items: readonly SpeechReviewItem[]) => { updates.push(items); },
      clear: () => { updates.push([]); },
      outcome: (id: string, outcome: string) => { outcomes[id.split(':').slice(1).join(':')] = outcome; },
    };
    let end: Parameters<NonNullable<PlaybackPort['onClipEnd']>>[0] | undefined;
    const agentText = o.agentText ?? ((text: string) => { if (text) texts.push(text); return true; });
    const { runner, playback, clock } = setup({
      shape: { provider: manualProvider(eventsByLeg, { agentText }), legs: o.legs ?? ['speaker'], reviewSpeech: o.review ?? true },
      speechReview,
      playback: {
        audio: vi.fn(() => ['them'] as const),
        onClipEnd: (l: NonNullable<typeof end>) => { end = l; return () => {}; },
      },
    });
    await runner.start();
    return {
      runner, playback, texts, clock, updates, outcomes,
      /** Playback is done with a clip. */
      ended: (key: ClipKey, how: ClipEnd = 'played') => end!('speaker', key, how),
      speaker: eventsByLeg.speaker!, participant: eventsByLeg.participant!,
      waiting: () => (updates[updates.length - 1] ?? []).map((item) => item.ref),
      /** The first sample of each clip played: what tells the test's clips apart. */
      played: () => playback.audio.mock.calls.map(([, , pcm]) => (pcm as Int16Array)[0]),
      codes: (leg: LegName = 'speaker') => runner.conversation.get(leg)!.snapshot().notices.map((n) => n.code),
    };
  }
  /** A clip loud enough to be speech, known by its sample value. */
  const clip = (mark: number) => new Int16Array(240).fill(mark);

  it.each([true, false])('sends filled-in text for a sentence that goes on speaking after a Clear (review %s)', async (review) => {
    // The participant voice is never held, so both cases play at once.
    const { runner, speaker, texts } = await reviewing({ review });
    speaker.segmentOpened({ ref: 1, side: 'translation' });
    speaker.segmentText({ ref: 1, text: 'Hello there' });
    speaker.audio({ ref: 1, pcm: clip(1000), voice: 'participant' });
    runner.clear();
    speaker.audio({ ref: 1, pcm: clip(2000), voice: 'participant' });
    // The adapter counts from its first clip: the one after the Clear is its second.
    speaker.speechRanges({ ref: 1, ranges: [{ index: 1, range: [6, 11] }] });
    expect(texts).toEqual(['there']);
  });

  it('keeps the adapter\'s clip number for a sentence held after a Clear of an earlier part', async () => {
    const { runner, speaker, texts } = await reviewing();
    // Played by the other voice before its row opened, so the Clear marks nothing skipped but drops one entry.
    speaker.audio({ ref: 2, pcm: clip(1000), voice: 'participant' });
    runner.clear();
    emitExchange(speaker, 1, 'Hi', 'Hello there', 'r1');
    speaker.audio({ ref: 2, pcm: clip(2000) });
    speaker.speechRanges({ ref: 2, ranges: [{ index: 1, range: [6, 11] }] });
    expect(texts).toEqual([]);
    runner.approveSpeech('speaker', 2);
    expect(texts).toEqual(['there']);
  });

  it('still sends the other side\'s filled-in text after a Clear marked its rows skipped', async () => {
    const { runner, participant, texts } = await reviewing({ legs: ['speaker', 'participant'] });
    emitExchange(participant, 1, 'こんにちは', 'Hello there', 'p1');
    runner.clear();
    participant.audio({ ref: 2, pcm: clip(1000) });
    participant.speechRanges({ ref: 2, ranges: [{ index: 0, range: [0, 5] }] });
    expect(texts).toEqual(['Hello']);
  });

  it('holds a clip no sentence owns for the next sentence, and plays it once both sides of it were sent', async () => {
    const { runner, speaker, waiting, played, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ pcm: clip(1500) });
    // It may be the next sentence's start: Send on this one does not let it out.
    runner.approveSpeech('speaker', 2);
    expect(played()).toEqual([1000]);
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 4, pcm: clip(2000) });
    expect(waiting()).toEqual([4]);
    runner.approveSpeech('speaker', 4);
    expect(played()).toEqual([1000, 1500, 2000]);
    expect(codes()).toEqual([]);
  });

  // Segment ids count per leg: `emitExchange`'s first translation is speaker:2, its second speaker:4.
  it('names the row of a waiting sentence, and says what became of each one', async () => {
    const { runner, speaker, clock, updates, outcomes, ended } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ ref: 4, pcm: clip(2000) });
    const rows = runner.conversation.get('speaker')!.snapshot().segments.filter((s) => s.side === 'translation').map((s) => s.id);
    expect(updates[updates.length - 1].map((item) => item.id)).toEqual(rows);
    expect(outcomes).toEqual({});
    runner.approveSpeech('speaker', 2);
    expect(outcomes).toEqual({ 'speaker:2': 'queued' });
    runner.skipSpeech('speaker', 4);
    expect(outcomes).toEqual({ 'speaker:2': 'queued', 'speaker:4': 'unsent' });
    ended('speaker:2:0');
    clock.advance(5000);
    expect(outcomes).toEqual({ 'speaker:2': 'played', 'speaker:4': 'unsent' });
  });

  it('never calls a sent sentence played when its end may have gone with the skipped one after it', async () => {
    const { runner, speaker, clock, outcomes, ended } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    ended('speaker:2:0');
    clock.advance(1000);
    speaker.audio({ pcm: clip(1500) });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    runner.skipSpeech('speaker', 4);
    clock.advance(5000);
    expect(outcomes).toEqual({ 'speaker:2': 'partial', 'speaker:4': 'unsent' });
  });

  it('never calls a sent sentence played when its end may be a clip sent with the next one that did not play', async () => {
    const { runner, speaker, clock, outcomes, ended } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    ended('speaker:2:0');
    speaker.audio({ pcm: clip(1500) });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    clock.advance(5000);
    expect(outcomes['speaker:2']).toBe('played');
    runner.approveSpeech('speaker', 4);
    await runner.stop();
    expect(outcomes).toEqual({ 'speaker:2': 'partial', 'speaker:4': 'unsent' });
  });

  it('counts a late end no sentence owns as the sent sentence\'s own', async () => {
    const { runner, speaker, clock, outcomes, ended } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    ended('speaker:2:0');
    speaker.audio({ pcm: clip(1500) });
    // Its first clip is long over, but the piece that waits may be its end.
    clock.advance(1999);
    expect(outcomes).toEqual({ 'speaker:2': 'queued' });
    clock.advance(1);
    expect(outcomes).toEqual({ 'speaker:2': 'queued' });
    ended('speaker:none:0');
    clock.advance(2000);
    expect(outcomes).toEqual({ 'speaker:2': 'played' });
  });

  it('never calls a sentence played when a piece that may be its own was dropped before Send', async () => {
    const { runner, speaker, clock, outcomes, ended } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.segmentOpened({ ref: 3, side: 'source', origin: 'r2' });
    speaker.segmentText({ ref: 3, text: 'Bye' });
    speaker.audio({ pcm: clip(1500) });
    clock.advance(60_000);
    runner.approveSpeech('speaker', 2);
    ended('speaker:2:0');
    clock.advance(5000);
    expect(outcomes).toEqual({ 'speaker:2': 'partial' });
  });

  it('marks a sentence skipped before its translation opened, once it opens', async () => {
    const { runner, speaker, outcomes } = await reviewing();
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.skipSpeech('speaker', 2);
    expect(outcomes).toEqual({});
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    expect(outcomes).toEqual({ 'speaker:2': 'unsent' });
  });

  it('numbers the clips without a ref, so each one\'s end finds its sentence', async () => {
    const { runner, playback, speaker, clock, outcomes, ended } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ pcm: clip(1000), tailOf: 2 });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ pcm: clip(2000), tailOf: 4 });
    runner.approveSpeech('speaker', 2);
    runner.approveSpeech('speaker', 4);
    expect(playback.audio.mock.calls.map((call) => (call as unknown[])[5])).toEqual([0, 1]);
    ended('speaker:none:1', 'dropped');
    ended('speaker:none:0');
    clock.advance(5000);
    expect(outcomes).toEqual({ 'speaker:2': 'played', 'speaker:4': 'unsent' });
  });

  it('marks a sentence cleared while still open unsent, once speech of it is dropped', async () => {
    const { runner, playback, speaker, outcomes } = await reviewing();
    speaker.segmentOpened({ ref: 2, side: 'translation' });
    speaker.segmentText({ ref: 2, text: 'Hello' });
    runner.clear();
    speaker.segmentText({ ref: 2, text: 'Hello, how are you' });
    expect(outcomes).toEqual({});
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.segmentClosed({ ref: 2 });
    const [row] = runner.conversation.get('speaker')!.snapshot().segments;
    expect(row).toMatchObject({ text: 'Hello, how are you' });
    expect(outcomes).toEqual({ [row.id.split(':').slice(1).join(':')]: 'unsent' });
    expect(playback.audio).not.toHaveBeenCalled();
  });

  it('settles every sentence when the run stops', async () => {
    const { runner, playback, speaker, outcomes, ended } = await reviewing();
    [['Hi', 'Hello'], ['Bye', 'Goodbye'], ['So', 'Well']].forEach(([source, translation], i) => {
      emitExchange(speaker, i * 2 + 1, source, translation, `r${i}`);
      speaker.audio({ ref: i * 2 + 2, pcm: clip(1000) });
    });
    runner.approveSpeech('speaker', 2);
    runner.approveSpeech('speaker', 4);
    playback.clear.mockImplementation(() => { ended('speaker:2:0', 'cut'); ended('speaker:4:0', 'dropped'); });
    await runner.stop();
    expect(outcomes).toEqual({ 'speaker:2': 'partial', 'speaker:4': 'unsent', 'speaker:6': 'unsent' });
  });

  it('puts a clip before the first sentence with that sentence', async () => {
    const { runner, speaker, played } = await reviewing();
    speaker.audio({ pcm: clip(500) });
    expect(played()).toEqual([]);
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    runner.approveSpeech('speaker', 2);
    expect(played()).toEqual([500]);
  });

  it('drops an unowned clip with a notice when the sentence before it was skipped, as it may be that one\'s end', async () => {
    const { runner, speaker, played, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ pcm: clip(1500) });
    runner.skipSpeech('speaker', 2);
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 4, pcm: clip(2000) });
    expect(codes()).toEqual([]);
    runner.approveSpeech('speaker', 4);
    expect(played()).toEqual([2000]);
    expect(codes()).toEqual(['review_audio_unmatched']);
  });

  it('drops an unowned clip with the sentence it waits with when that one is skipped', async () => {
    const { runner, speaker, played, waiting } = await reviewing();
    speaker.audio({ pcm: clip(500) });
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    runner.skipSpeech('speaker', 2);
    expect(waiting()).toEqual([]);
    expect(played()).toEqual([]);
  });

  it('ignores the silence a stream sends between sentences', async () => {
    const { speaker, waiting, played } = await reviewing();
    speaker.audio({ pcm: clip(5) });
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    expect(waiting()).toEqual([]);
    expect(played()).toEqual([]);
  });

  it('gives a late clip its adapter names the closed sentence of that sentence\'s decision', async () => {
    const { runner, speaker, played, waiting } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ pcm: clip(1100), tailOf: 2 });
    expect(waiting()).toEqual([2]);
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1200), tailOf: 2 });
    expect(played()).toEqual([1000, 1100, 1200]);

    speaker.audio({ ref: 4, pcm: clip(2000) });
    runner.skipSpeech('speaker', 4);
    speaker.audio({ pcm: clip(2100), tailOf: 4 });
    expect(played()).toEqual([1000, 1100, 1200]);
    expect(waiting()).toEqual([]);
  });

  it('counts unowned clips toward the pending audio bound, and says when it drops them', async () => {
    const { speaker, waiting, played, codes } = await reviewing();
    speaker.audio({ pcm: new Int16Array(MAX_PENDING_REVIEW_BYTES / 2 + 1).fill(1000) });
    expect(codes()).toEqual(['review_audio_expired']);
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    expect(waiting()).toEqual([]);
    expect(played()).toEqual([]);
  });

  it('plays the end of a sent sentence once no next translation has opened for a while', async () => {
    const { runner, speaker, clock, played, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1100) });
    clock.advance(1000);
    speaker.audio({ pcm: clip(1200) });
    clock.advance(999);
    expect(played()).toEqual([1000]);
    // Each clip waits its own time.
    clock.advance(1);
    expect(played()).toEqual([1000, 1100]);
    clock.advance(1000);
    expect(played()).toEqual([1000, 1100, 1200]);
    expect(waiting()).toEqual([]);
    expect(codes()).toEqual([]);
  });

  it('adds the end of a sentence still waiting to that sentence, for its Send', async () => {
    const { runner, speaker, clock, played, waiting } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ pcm: clip(1100) });
    clock.advance(2000);
    expect(played()).toEqual([]);
    expect(waiting()).toEqual([2]);
    runner.approveSpeech('speaker', 2);
    expect(played()).toEqual([1000, 1100]);
  });

  it('drops the end of a skipped sentence, and asks nothing again', async () => {
    const { runner, speaker, clock, played, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ pcm: clip(1100) });
    runner.skipSpeech('speaker', 2);
    clock.advance(20_000);
    expect(played()).toEqual([]);
    expect(waiting()).toEqual([]);
    expect(codes()).toEqual([]);
  });

  it('never plays an unowned clip on the last sentence\'s Send while something said since has no translation yet', async () => {
    const { runner, speaker, clock, played, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    speaker.segmentOpened({ ref: 3, side: 'source', origin: 'r2' });
    speaker.segmentText({ ref: 3, text: 'Bye' });
    speaker.audio({ pcm: clip(1500) });
    clock.advance(5000);
    expect(played()).toEqual([1000]);
    // Its translation comes late, and takes the clip.
    speaker.segmentOpened({ ref: 4, side: 'translation', origin: 'r2' });
    speaker.segmentText({ ref: 4, text: 'Goodbye' });
    speaker.segmentClosed({ ref: 4 });
    expect(waiting()).toEqual([4]);
    clock.advance(20_000);
    expect(played()).toEqual([1000]);
    runner.approveSpeech('speaker', 4);
    expect(played()).toEqual([1000, 1500]);
    expect(codes()).toEqual([]);
  });

  it('drops that clip with a notice when no translation ever comes', async () => {
    const { runner, speaker, clock, played, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    speaker.segmentOpened({ ref: 3, side: 'source', origin: 'r2' });
    speaker.segmentText({ ref: 3, text: 'Uh' });
    speaker.audio({ pcm: clip(1500) });
    clock.advance(9999);
    expect(codes()).toEqual([]);
    clock.advance(1);
    expect(codes()).toEqual(['review_audio_unmatched']);
    expect(played()).toEqual([1000]);
    expect(waiting()).toEqual([]);
    // Dropped for good: the next sentence does not take it.
    emitExchange(speaker, 5, 'Bye', 'Goodbye', 'r3');
    runner.approveSpeech('speaker', 6);
    expect(played()).toEqual([1000]);
  });

  it('counts a source heard before the last translation opened as said since, when it has none of its own', async () => {
    const { runner, speaker, clock, played } = await reviewing();
    speaker.segmentOpened({ ref: 1, side: 'source', origin: 'r1' });
    speaker.segmentText({ ref: 1, text: 'Hi' });
    speaker.segmentOpened({ ref: 2, side: 'source', origin: 'r2' });
    speaker.segmentText({ ref: 2, text: 'Bye' });
    speaker.segmentOpened({ ref: 3, side: 'translation', origin: 'r1' });
    speaker.segmentText({ ref: 3, text: 'Hello' });
    speaker.segmentClosed({ ref: 3 });
    runner.approveSpeech('speaker', 3);
    speaker.audio({ pcm: clip(1500) });
    clock.advance(5000);
    expect(played()).toEqual([]);
  });

  it('forgets unowned clips and their wait on a Clear and on a stop', async () => {
    const { runner, speaker, clock, played, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1100) });
    runner.clear();
    clock.advance(20_000);
    expect(played()).toEqual([]);
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    runner.approveSpeech('speaker', 4);
    speaker.audio({ pcm: clip(2100) });
    await runner.stop();
    clock.advance(20_000);
    expect(played()).toEqual([]);
    expect(waiting()).toEqual([]);
    expect(codes()).toEqual([]);
  });

  it('does not play a sent sentence\'s end after a Clear, not even with the next sentence', async () => {
    const { runner, speaker, played, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    runner.clear();
    speaker.audio({ pcm: clip(1100) });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 4, pcm: clip(2000) });
    runner.approveSpeech('speaker', 4);
    expect(played()).toEqual([1000, 2000]);
    expect(codes()).toEqual(['review_audio_unmatched']);
  });

  it('says so when skipping a sentence drops what may be the end of the sent one before it', async () => {
    const { runner, speaker, played, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1500) });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    runner.skipSpeech('speaker', 4);
    expect(played()).toEqual([1000]);
    expect(codes()).toEqual(['review_audio_unmatched']);
  });

  it('says nothing when both sentences around an unowned clip were skipped', async () => {
    const { runner, speaker, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.audio({ pcm: clip(1500) });
    runner.skipSpeech('speaker', 2);
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    runner.skipSpeech('speaker', 4);
    expect(codes()).toEqual([]);
  });

  it('says so when a full buffer drops what may be the end of a sent sentence', async () => {
    const { runner, speaker, played, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1500) });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    emitExchange(speaker, 5, 'So', 'Then', 'r3');
    speaker.audio({ ref: 6, pcm: new Int16Array(MAX_PENDING_REVIEW_BYTES / 2).fill(3000) });
    expect(waiting()).toEqual([6]);
    expect(played()).toEqual([]);
    expect(codes()).toEqual(['review_audio_expired']);
  });

  it('keeps speech that arrives while the run stops out of the replay, unless its sentence was sent', async () => {
    const eventsByLeg: Partial<Record<LegName, AdapterEvents>> = {};
    let late: () => void = () => {};
    const provider = manualProvider(eventsByLeg, { stop: async () => { late(); } });
    const { runner, playback } = setup({
      shape: { provider, reviewSpeech: true },
      speechReview: { update: vi.fn(), clear: vi.fn() },
      playback: { audio: vi.fn(() => ['them'] as const) },
    });
    await runner.start();
    const speaker = eventsByLeg.speaker!;
    emitExchange(speaker, 1, 'One', 'Sent', 'r1');
    emitExchange(speaker, 3, 'Two', 'Skipped', 'r2');
    emitExchange(speaker, 5, 'Three', 'Waiting', 'r3');
    runner.approveSpeech('speaker', 2);
    runner.skipSpeech('speaker', 4);
    speaker.audio({ ref: 6, pcm: clip(3000) });
    late = () => { for (const ref of [2, 4, 6]) speaker.audio({ ref, pcm: clip(ref) }); };
    await runner.stop();
    const heard = (ref: number) => runner.conversation.get('speaker')!.snapshot().segments.find((s) => s.ref === ref)!.speech.map((s) => s.pcm.length);
    expect(heard(2)).toEqual([240]);
    expect(heard(4)).toEqual([0]);
    expect(heard(6)).toEqual([0, 0]);
    expect(playback.audio).not.toHaveBeenCalled();
  });

  it('publishes the waiting list only when it changed', async () => {
    const { runner, speaker, updates } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    const before = updates.length;
    // More of the same sentence, another sentence's text, a clip with no sentence: the list is as it was.
    speaker.audio({ ref: 2, pcm: clip(1000) });
    speaker.segmentOpened({ ref: 3, side: 'source', origin: 'r2' });
    for (const text of ['B', 'By', 'Bye']) speaker.segmentText({ ref: 3, text });
    speaker.audio({ pcm: clip(1500) });
    expect(updates).toHaveLength(before);
    speaker.segmentText({ ref: 1, text: 'Hi!' });
    expect(updates).toHaveLength(before + 1);
    expect(updates[updates.length - 1][0].source).toBe('Hi!');
    runner.skipSpeech('speaker', 2);
    expect(updates[updates.length - 1]).toEqual([]);
  });

  it('does not play an unowned clip with the next sentence when the sent one before it changed since', async () => {
    const { runner, speaker, played, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1500) });
    speaker.segmentText({ ref: 2, text: 'Hello, world' });
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 4, pcm: clip(2000) });
    runner.approveSpeech('speaker', 4);
    expect(played()).toEqual([1000, 2000]);
    expect(codes()).toEqual(['review_audio_unmatched']);
  });

  it('does not play an unowned clip with the next sentence when L1 no longer has the sent one before it', async () => {
    const { runner, speaker, played, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    runner.approveSpeech('speaker', 2);
    speaker.audio({ pcm: clip(1500) });
    // L1 alone: the runner's Clear would also mark the sentence skipped.
    runner.conversation.get('speaker')!.clear();
    emitExchange(speaker, 3, 'Bye', 'Goodbye', 'r2');
    speaker.audio({ ref: 4, pcm: clip(2000) });
    runner.approveSpeech('speaker', 4);
    expect(played()).toEqual([1000, 2000]);
    expect(codes()).toEqual(['review_audio_unmatched']);
  });

  it('empties the waiting list when a clip no sentence owns pushes the last one out of a full buffer', async () => {
    const { speaker, waiting, codes } = await reviewing();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    speaker.audio({ ref: 2, pcm: clip(1000) });
    expect(waiting()).toEqual([2]);
    speaker.audio({ pcm: new Int16Array(MAX_PENDING_REVIEW_BYTES / 2).fill(1500) });
    expect(waiting()).toEqual([]);
    expect(codes()).toEqual(['review_audio_expired']);
  });

  it('forgets unowned clips on a Clear', async () => {
    const { runner, speaker, waiting } = await reviewing();
    speaker.audio({ pcm: clip(500) });
    runner.clear();
    emitExchange(speaker, 1, 'Hi', 'Hello', 'r1');
    expect(waiting()).toEqual([]);
  });
});

describe('runner — one clip per speech entry', () => {
  it("hands playback as many clips for each segment as L1 kept speech entries for it", async () => {
    const { runner, clock, playback } = setup();
    await runner.start();
    clock.advance(10_000);
    const clips = new Map<string, number>();
    for (const [leg, ref] of playback.audio.mock.calls) clips.set(`${leg}:${ref}`, (clips.get(`${leg}:${ref}`) ?? 0) + 1);
    const spoken = runner.conversation.snapshot()[0].segments.filter((s) => s.speech.length > 0);
    expect(spoken.length).toBeGreaterThan(0);
    for (const segment of spoken) expect(clips.get(`speaker:${segment.ref}`)).toBe(segment.speech.length);
    expect([...clips.keys()].sort()).toEqual(spoken.map((s) => `speaker:${s.ref}`).sort());
  });
});
