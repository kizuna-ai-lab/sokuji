/**
 * The trial session: a recording, the tries over it, and the runner that runs
 * them. The runner is the app's own over trial ports: a source of its own, a
 * playback nobody hears, and the trace port. So a try measures what a session
 * does, and nothing of it reaches a device, a session's analytics or the Logs.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { silentSource } from '../audio/capture/silent';
import { parseClipKey, type ClipKey } from '../audio/clipKey';
import type { ClipEnd } from '../audio/clipQueue';
import { clipKey, createPlayback, type Playback, type RoutingSource } from '../audio/playback';
import { routesFor, type Feed } from '../audio/routes';
import { isSilentPcm } from '../audio/silentPcm';
import { SPEED_OFF } from '../audio/speed/setting';
import type { ClipReport, StretchPort } from '../audio/speed/stage';
import { SAMPLE_RATE } from '../contract/adapter';
import type { AdapterEvent } from '../contract/events';
import type { LegName } from '../conversation/types';
import { describeCause, reportError } from '../diagnostics/report';
import type { PlaybackPort, RunnerDeps } from '../session/ports';
import { retentionFor } from '../session/run';
import { createRunner, type Runner } from '../session/runner';
import type { Source } from '../session/source';
import type { RunEnd, RunShape, RunState } from '../session/types';
import { keepWithin } from './keep';
import { replayPresses, type PressReplay } from './pressReplay';
import { createQuietWatch, type QuietWatch } from './quiet';
import { liveSource, replaySource, type LiveSource, type TrialSource } from './recording';
import { createSilentGraph, type SilentGraph } from './silentGraph';
import { soundSpans } from './speech';
import type { HeardClip, Press, Recording, TraceEntry, TrialState, Try, TryPlan } from './types';

/** A try is over once its recording is, and nothing was written or heard for this long. */
const QUIET_MS = 5_000;
/** The same while a finished translation has not been spoken: a slow voice is what a trial must show, not cut off. */
const SLOW_VOICE_MS = 20_000;
/** How long after its recording a try may go on. */
const MAX_AFTER_MS = 120_000;
/** A shorter recording is not kept. */
const MIN_RECORDING_MS = 2_000;
/** A replay that fell behind by more is disturbed. */
const MAX_LATE_MS = 250;
/** How often `live` follows the events of a running try. */
const LIVE_EVERY_MS = 100;

export interface TrialDeps extends Omit<RunnerDeps, 'playback' | 'analytics' | 'frames' | 'trace' | 'audioTap' | 'speechReview' | 'replayAudio' | 'micMuted' | 'onRunEnded'> {
  /** The user's routing: what nobody would hear in a session is not part of a try. */
  routing: RoutingSource;
  /** Makes the stretch port of one try, which disposes it. Absent: no stretching. */
  stretcher?: () => StretchPort;
  /** What the recording depends on: source language, device, noise and echo settings. A different stamp asks for a new one. */
  stamp(side: LegName): string;
  describe(shape: RunShape, side: LegName): TryPlan;
}

export interface TrialSession {
  readonly state: StoreApi<TrialState>;
  /** The trial's own runner: its state says why a start failed. Its `press` and `release` are the session's. */
  readonly runner: Runner;
  /** Runs the line-up while `side` is recorded. Resolves once it runs, or did not start. Does nothing while a try runs, or for a side the line-up does not run. */
  record(side: LegName): Promise<void>;
  finishRecording(): void;
  /** Whose sound the running try is about, and whether it runs a recording again; once it is over, the last one's. Null before the first. */
  attempt(): { side: LegName; replay: boolean } | null;
  /** The recording of the live try: while it records, what there is so far, without a copy of the sound; then the finished one. Null without a live try. */
  recordingSoFar(): Recording | null;
  /** Runs the line-up on the recording. Does nothing while a try runs, or when the recording no longer fits the settings. */
  again(): Promise<void>;
  press(): void;
  release(): void;
  /** Ends the try, which is kept. Resolves once the run has closed. */
  stop(): Promise<void>;
  /** Drops the running try and lets go of everything at once. A finished recording and the earlier tries stay. */
  abandon(): void;
  /** Deletes the recording and every try, the running one too. */
  clear(): void;
}

/** One run, from its start until the runner is idle again. */
interface Attempt {
  readonly id: number;
  readonly recordingId: number;
  readonly side: LegName;
  readonly stamp: string;
  /** The recording it replays; null: it makes one. */
  readonly replays: Recording | null;
  /** What it replays, or the one it made once that is finished. */
  recording: Recording | null;
  /** Why what it recorded is no recording, once that is known. */
  problem: TrialState['problem'];
  readonly silent: SilentGraph;
  readonly playback: Playback;
  /** Known from the moment the runner reads it. */
  shape: RunShape | null;
  plan: TryPlan | null;
  source: TrialSource | null;
  /** The same source while it makes a recording; null for a replay. */
  mic: LiveSource | null;
  /** The run's listener for the tried side's sound. */
  send: ((pcm: Int16Array) => void) | null;
  /** The run went live. */
  live: boolean;
  /** Nothing more is taken from the run. */
  over: boolean;
  finishedAt: number | null;
  /** The source's largest chunk, samples: what a replay sends at a time. */
  chunk: number;
  /** The first chunk this run sent, samples: `startedAt` is when its last sample came. */
  firstChunk: number | null;
  readonly presses: Press[];
  /** When the key that is down went down, in ms of the recording. */
  downMs: number | null;
  /** The run holds a turn open, which the routes read. */
  held: boolean;
  pressReplay: PressReplay | null;
  readonly trace: TraceEntry[];
  readonly heard: HeardClip[];
  readonly quiet: QuietWatch;
  reconnected: boolean;
  /** Clips given to the playback so far, by row. */
  readonly counts: Map<string, number>;
  readonly silentClips: Set<ClipKey>;
  readonly timers: Record<'quiet' | 'limit' | 'publish', (() => void) | null>;
  /** The try of a run that ended by itself, until the runner says why. */
  ended: Try | null;
  /** Settled or dropped: whoever started it need not wait for a start that never returns. */
  done(): void;
}

export function createTrialSession(deps: TrialDeps): TrialSession {
  const { routing, stretcher, stamp, describe, ...ports } = deps;
  const { clock } = deps;
  const state = createStore<TrialState>(() => ({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null }));
  let current: Attempt | null = null;
  let lastId = 0;
  let attempt: ReturnType<TrialSession['attempt']> = null;
  /** A recording's chunk, and its first one, which may be shorter, samples: a replay sends what the microphone sent at a time. */
  const chunks = new WeakMap<Recording, { size: number; first: number }>();

  /** A subscriber that throws must not stop what follows: letting go of the run among it. */
  const set = (next: Partial<TrialState>) => {
    try {
      state.setState(next);
    } catch (error) {
      reportError('TrialSession', `A trial-state subscriber threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'trial:subscriber' });
    }
  };

  const stopTimers = (a: Attempt) => {
    for (const name of ['quiet', 'limit', 'publish'] as const) {
      a.timers[name]?.();
      a.timers[name] = null;
    }
    a.pressReplay?.stop();
  };

  const manual = (shape: RunShape | null, side: LegName) => side === 'speaker' && shape !== null && shape.turnMode !== 'auto';

  // ---- What a try holds ----

  const snapshot = (a: Attempt, played: Try['played'], end: Try['end']): Try | null => {
    const startedAt = a.source?.startedAt() ?? null;
    if (startedAt === null || !a.plan) return null;
    const now = clock.now();
    return {
      id: a.id,
      recordingId: a.recordingId,
      side: a.side,
      startedAt,
      ranMs: now - startedAt,
      chunkMs: ((a.firstChunk ?? a.chunk) * 1000) / SAMPLE_RATE,
      trace: [...a.trace],
      // A clip still to begin when the try ends was not heard, and one that plays was heard up to there.
      heard: a.over ? a.heard.filter((c) => c.startAt < now).map((c) => (c.endAt > now ? { ...c, endAt: now } : c)) : [...a.heard],
      played,
      plan: a.plan,
      end,
      disturbed: a.reconnected ? 'reconnect' : a.source!.lateMs() > MAX_LATE_MS ? 'late' : null,
    };
  };

  /** The sound the tried side's listener heard so far, each piece holding no more than itself. */
  const playedOf = (a: Attempt): Try['played'] => a.silent.played()
    .filter((c) => (c.feed === a.side || c.feed === 'passthrough') && !isSilentPcm(c.pcm))
    .map((c) => (c.pcm.byteLength < c.pcm.buffer.byteLength ? { ...c, pcm: c.pcm.slice() } : c));

  /** The recording that `pcm`, the sound so far, makes now: a key still down is held up to here. */
  const recordingOf = (a: Attempt, shape: RunShape, pcm: Int16Array): Recording => {
    const lengthMs = (pcm.length * 1000) / SAMPLE_RATE;
    const startedAt = a.source?.startedAt() ?? null;
    const held = a.downMs === null || startedAt === null ? a.presses : [...a.presses, { downMs: a.downMs, upMs: clock.now() - startedAt, toEnd: true }];
    const presses = held.map((p) => ({ ...p, upMs: Math.min(p.upMs, lengthMs) })).filter((p) => p.upMs > p.downMs);
    return { id: a.recordingId, side: a.side, pcm, presses, turnMode: shape.turnMode, stamp: a.stamp };
  };

  /** Makes the recording from what was recorded, or says why there is none. Once: it reads through all of the sound. */
  const finishRecordingOf = (a: Attempt) => {
    if (!a.mic || !a.shape || a.recording || a.problem) return;
    const recording = recordingOf(a, a.shape, a.mic.take());
    if (soundSpans(recording.pcm).length === 0) a.problem = 'nothing-heard';
    else if (recording.pcm.length < (MIN_RECORDING_MS * SAMPLE_RATE) / 1000) a.problem = 'too-short';
    // With a key to hold, what was said without it reached nobody.
    else if (manual(a.shape, a.side) && recording.presses.length === 0) a.problem = 'no-press';
    else {
      chunks.set(recording, { size: a.chunk, first: a.firstChunk ?? a.chunk });
      a.recording = recording;
    }
  };

  const publish = (a: Attempt) => {
    a.timers.publish ??= clock.setTimeout(() => {
      a.timers.publish = null;
      set({ live: snapshot(a, [], 'stopped') });
    }, LIVE_EVERY_MS);
  };

  // ---- Ending ----

  /** Takes nothing more from the run, and answers the try as it stands. */
  const freeze = (a: Attempt): Try | null => {
    a.over = true;
    stopTimers(a);
    if (a.live) finishRecordingOf(a);
    const result = a.recording && snapshot(a, playedOf(a), 'stopped');
    a.silent.clear();
    return result;
  };

  /** The attempt's recording as the one in use, and what is kept beside it, with `result` as the latest try. */
  const keeping = (a: Attempt, result?: Try): Pick<TrialState, 'recording' | 'recordings' | 'tries'> => {
    const { tries, recordings } = state.getState();
    const { recording } = a;
    return {
      recording,
      ...keepWithin(result ? [...tries, result] : tries, recording && !recordings.includes(recording) ? [...recordings, recording] : recordings, recording),
    };
  };

  /** The runner is idle: the attempt is done with. */
  const settle = (a: Attempt, lastEnd?: RunEnd) => {
    if (current !== a) return;
    current = null;
    a.over = true;
    stopTimers(a);
    void a.playback.dispose();
    a.done();
    const { ended } = a;
    const byUser = lastEnd?.reason === 'user';
    set({
      phase: 'idle',
      live: null,
      // With a try, the try says it.
      failure: !ended && !byUser ? lastEnd?.notice : undefined,
      ...(ended ? keeping(a, { ...ended, end: byUser ? 'stopped' : 'failed', ...(!byUser && lastEnd?.notice ? { notice: lastEnd.notice } : {}) }) : {}),
    });
  };

  const settleIfIdle = (a: Attempt) => {
    const now = runner.state.getState();
    if (now.phase === 'idle') settle(a, now.lastEnd);
  };

  /** The trial ends the run: its try is kept at once, without waiting for the run to close. */
  const conclude = async (a: Attempt, end: Try['end']): Promise<void> => {
    if (!a.over) {
      const result = freeze(a);
      set({
        phase: 'finishing',
        live: null,
        ...(result ? keeping(a, { ...result, end }) : { problem: a.problem }),
      });
    }
    // A subscriber may have abandoned the trial, and even begun the next try.
    if (current !== a) return;
    await runner.stop();
    // The runner may have been idle already, with no change of its state to settle on.
    settleIfIdle(a);
  };

  /** (Re)sets the time the try ends by itself, from what is known now. */
  const armQuiet = (a: Attempt) => {
    a.timers.quiet?.();
    a.timers.quiet = null;
    const since = a.quiet.since();
    if (a.over || a.finishedAt === null || since === null) return;
    const due = Math.max(a.finishedAt, since) + (a.plan?.speaks && a.quiet.voiceDue() ? SLOW_VOICE_MS : QUIET_MS);
    a.timers.quiet = clock.setTimeout(() => { void conclude(a, 'quiet'); }, Math.max(0, due - clock.now()));
  };

  // ---- The recording ----

  const recordingOver = (a: Attempt) => {
    if (a.over) return;
    a.pressReplay?.finish();
    if (!a.replays) {
      // A key still down would hold the silence that follows.
      letGo(true);
      finishRecordingOf(a);
      if (!a.recording) {
        void conclude(a, 'stopped');
        return;
      }
    }
    a.finishedAt = clock.now();
    a.timers.limit = clock.setTimeout(() => { void conclude(a, 'limit'); }, MAX_AFTER_MS);
    armQuiet(a);
    set({ phase: 'finishing', ...keeping(a) });
  };

  const gainOf = (a: Attempt, feed: Feed) => routesFor(routing.get(), a.held).find((edge) => edge.from === feed)?.gain ?? 0;

  /** Push-to-translate sends the original voice out between the holds, so the listener hears it there. */
  const passthrough = (a: Attempt, pcm: Int16Array) => {
    if (a.finishedAt !== null || a.side !== 'speaker' || a.shape?.turnMode !== 'push-to-translate') return;
    const gain = gainOf(a, 'passthrough');
    if (gain > 0) a.playback.passthrough(gain === 1 ? pcm : pcm.map((sample) => Math.round(sample * gain)));
  };

  /** The run is live on every leg: the recording, or its replay, begins. */
  const goLive = (a: Attempt) => {
    const { source } = a;
    // The line-up changed while it was prepared, and runs the tried side no more: there is nothing to record.
    if (!source) {
      void conclude(a, 'stopped');
      return;
    }
    a.live = true;
    // What was said is on the trace; the run's own copy of the sound would only be a second one.
    for (const leg of a.shape!.legs) runner.conversation.get(leg)?.setRetention(retentionFor(false));
    set({ phase: a.replays ? 'replaying' : 'recording' });
    if (current !== a || a.over) return;
    source.onFinished(() => recordingOver(a));
    if (a.replays && manual(a.shape, a.side)) {
      a.pressReplay = replayPresses(a.replays.presses, clock, (a.chunk * 1000) / SAMPLE_RATE, (down) => (down ? inner.press() : inner.release()));
    }
    source.onPcm((pcm) => {
      if (a.over) return;
      a.firstChunk ??= pcm.length;
      if (!a.replays) a.chunk = Math.max(a.chunk, pcm.length);
      a.pressReplay?.beforeChunk();
      // Before the run: an adapter may transfer the chunk's buffer to a worker.
      passthrough(a, pcm);
      a.send?.(pcm);
      if (!a.over && !state.getState().live) set({ live: snapshot(a, [], 'stopped') });
    });
  };

  /**
   * The source as the run gets it. The run listens as soon as the tried leg is connected; the sound begins only once
   * every leg is, so a try of two legs loses nothing to the slower one.
   */
  const gated = (a: Attempt, source: TrialSource): Source => ({
    onPcm: (listener) => {
      a.send = listener;
      return () => { if (a.send === listener) a.send = null; };
    },
    onEnded: source.onEnded,
    onDegraded: source.onDegraded,
    stop: () => source.stop(),
  });

  // ---- The runner's ports ----

  const traced = (leg: LegName, event: Exclude<AdapterEvent, { kind: 'frame' }>, at: number): TraceEntry => {
    if (event.kind !== 'audio') return { at, leg, ...event };
    const { ref, range, voice, pcm } = event.payload;
    return {
      at, leg, kind: 'audio', samples: pcm.length, silent: isSilentPcm(pcm),
      ...(ref !== undefined ? { ref } : {}), ...(range ? { range } : {}), ...(voice ? { voice } : {}),
    };
  };

  const onEvent = (leg: LegName, event: AdapterEvent, at: number) => {
    const a = current;
    if (!a || a.over || event.kind === 'frame') return;
    const entry = traced(leg, event, at);
    a.trace.push(entry);
    if (entry.kind === 'reconnecting') a.reconnected = true;
    if (leg === a.side) {
      a.quiet.event(entry);
      armQuiet(a);
    }
    publish(a);
  };

  const heardChanged = (a: Attempt) => {
    a.quiet.heardUntil(Math.max(0, ...a.heard.map((c) => c.endAt)));
    armQuiet(a);
    publish(a);
  };

  const onClip = (a: Attempt, r: ClipReport) => {
    if (a.over || r.voice !== a.side || r.outS === 0 || a.silentClips.has(r.key)) return;
    a.heard.push({ ...parseClipKey(r.key), voice: r.voice, arrivedAt: r.arrivedAt, startAt: r.endAt - r.outS * 1000, endAt: r.endAt });
    heardChanged(a);
  };

  /** What stopped before its end, as when the user turns the other side's voice off, was heard up to here or not at all. */
  const onClipEnd = (a: Attempt, key: ClipKey, how: ClipEnd) => {
    if (a.over || how === 'played') return;
    const at = a.heard.findIndex((c) => clipKey(c.leg, c.ref, c.index) === key);
    if (at < 0) return;
    const now = clock.now();
    const clip = a.heard[at];
    a.heard.splice(at, 1, ...(how === 'cut' && clip.startAt < now ? [{ ...clip, endAt: Math.min(clip.endAt, now) }] : []));
    heardChanged(a);
  };

  const playback: PlaybackPort = {
    audio(leg, ref, pcm, voice = leg, facts, index) {
      const a = current;
      if (!a || a.over) return [];
      // Numbered as the playback would, so that a clip's report can be told from a silent one's.
      const row = `${leg}:${ref ?? 'none'}`;
      const n = index ?? a.counts.get(row) ?? 0;
      a.counts.set(row, Math.max(a.counts.get(row) ?? 0, n + 1));
      // The silent graph keeps whatever it is given: what no route carries nobody hears.
      if (gainOf(a, voice) === 0) return [];
      if (isSilentPcm(pcm)) a.silentClips.add(clipKey(leg, ref, n));
      return a.playback.audio(leg, ref, pcm, voice, facts, n);
    },
    held(held) {
      if (!current) return;
      current.held = held;
      current.playback.held(held);
    },
    clear: () => current?.playback.clear(),
    live: (on) => current?.playback.live(on),
    onVoiceIdle: (listener) => current?.playback.onVoiceIdle(listener) ?? (() => {}),
    onClipReport: (listener) => current?.playback.onClipReport(listener) ?? (() => {}),
    onClipEnd: (listener) => current?.playback.onClipEnd(listener) ?? (() => {}),
    onStretchOff: (listener) => current?.playback.onStretchOff?.(listener) ?? (() => {}),
    backlogS: (voice) => current?.playback.backlogS(voice) ?? 0,
  };

  const inner = createRunner({
    ...ports,
    readShape: () => {
      const read = deps.readShape();
      if (!read) return null;
      // Nobody is there to press Send, and the screen is not captured for a try.
      const { frames: _frames, ...rest } = read;
      const shape: RunShape = { ...rest, reviewSpeech: false };
      if (current) {
        current.shape = shape;
        current.plan = describe(shape, current.side);
      }
      return shape;
    },
    openSource: async (leg, signal) => {
      const a = current;
      if (!a || leg !== a.side) return silentSource();
      if (a.replays) a.source = replaySource(a.replays.pcm, clock, { chunkMs: (a.chunk * 1000) / SAMPLE_RATE, first: chunks.get(a.replays)?.first });
      else a.source = a.mic = liveSource(await deps.openSource(leg, signal), clock);
      return gated(a, a.source);
    },
    playback,
    trace: { event: onEvent },
    // A try is no session. The ports below are said outright, should the caller hand over more than the type asks for.
    analytics: { track: () => {} },
    frames: undefined,
    audioTap: undefined,
    speechReview: undefined,
    replayAudio: undefined,
    micMuted: undefined,
    onRunEnded: undefined,
  });

  const press = () => {
    const a = current;
    if (!a || a.over || a.replays || !a.live || a.finishedAt !== null || a.downMs !== null || !manual(a.shape, a.side)) return;
    const startedAt = a.source?.startedAt() ?? null;
    a.downMs = startedAt === null ? 0 : clock.now() - startedAt;
    inner.press();
  };

  /** `toEnd`: it is the end of the recording that lets the key go. */
  function letGo(toEnd: boolean) {
    const a = current;
    if (!a || a.over || a.downMs === null) return;
    const startedAt = a.source?.startedAt() ?? null;
    a.presses.push({ downMs: a.downMs, upMs: startedAt === null ? 0 : clock.now() - startedAt, ...(toEnd ? { toEnd } : {}) });
    a.downMs = null;
    inner.release();
  }

  const release = () => letGo(false);

  const runner: Runner = { ...inner, press, release };

  inner.state.subscribe((now: RunState) => {
    const a = current;
    if (!a) return;
    if (now.phase === 'running' && !a.live && !a.over) goLive(a);
    // The run ended by itself: what came until now is the try, and why is known once the runner is idle.
    else if (now.phase === 'stopping' && a.live && !a.over) {
      a.ended = freeze(a);
      set({ phase: 'finishing', live: a.ended });
    } else if (now.phase === 'idle') {
      if (a.live || a.over) {
        settle(a, now.lastEnd);
        return;
      }
      // It never went live, and its start may still wait for an adapter that does not answer. The runner would hand
      // that start to the next one: only a stop makes it let go.
      a.over = true;
      void inner.stop().then(() => settleIfIdle(a));
    }
  });

  // ---- Starting ----

  const begin = async (side: LegName, replays: Recording | null): Promise<void> => {
    const silent = createSilentGraph(clock);
    const a: Attempt = {
      id: ++lastId,
      recordingId: replays?.id ?? lastId,
      side,
      stamp: replays?.stamp ?? stamp(side),
      replays,
      recording: replays,
      problem: null,
      silent,
      playback: createPlayback(silent.graph, routing, clock, { speed: () => deps.speed?.read() ?? SPEED_OFF, ...(stretcher ? { stretcher: stretcher() } : {}) }),
      shape: null, plan: null, source: null, mic: null, send: null,
      live: false, over: false, finishedAt: null,
      chunk: (replays && chunks.get(replays)?.size) ?? 0, firstChunk: null,
      presses: [], downMs: null, held: false, pressReplay: null,
      trace: [], heard: [], quiet: createQuietWatch(), reconnected: false,
      counts: new Map(), silentClips: new Set(),
      timers: { quiet: null, limit: null, publish: null },
      ended: null,
      done: () => {},
    };
    const done = new Promise<void>((resolve) => { a.done = resolve; });
    a.playback.onClipReport((r) => onClip(a, r));
    a.playback.onClipEnd((_, key, how) => onClipEnd(a, key, how));
    current = a;
    attempt = { side, replay: replays !== null };
    set({ phase: 'connecting', live: null, problem: null, failure: undefined });
    if (current !== a || a.over) return;
    try {
      await Promise.race([inner.start(), done]);
    } finally {
      if (!a.live) settleIfIdle(a);
    }
  };

  const record = async (side: LegName): Promise<void> => {
    if (current) return;
    const shape = deps.readShape();
    // Without a shape the runner refuses the start, and says why.
    if (shape && !shape.legs.includes(side)) return;
    await begin(side, null);
  };

  const again = async (): Promise<void> => {
    const { recording } = state.getState();
    if (current || !recording) return;
    const shape = deps.readShape();
    if (shape && !shape.legs.includes(recording.side)) return;
    if (manual(shape, recording.side) && recording.presses.length === 0) return;
    if (stamp(recording.side) !== recording.stamp) return;
    await begin(recording.side, recording);
  };

  const abandon = () => {
    const a = current;
    current = null;
    if (a) {
      a.over = true;
      stopTimers(a);
    }
    // Without a try too: a run may still be closing past its bound.
    inner.abandon();
    if (!a) return;
    void a.playback.dispose();
    a.done();
    set({ phase: 'idle', live: null });
  };

  return {
    state,
    runner,
    record,
    finishRecording: () => {
      const a = current;
      if (a && a.live && !a.over && !a.replays) a.source?.finish();
    },
    attempt: () => attempt,
    recordingSoFar: () => {
      const a = current;
      if (!a?.shape || !state.getState().live) return null;
      return a.recording ?? (a.mic && recordingOf(a, a.shape, a.mic.peek()));
    },
    again,
    press,
    release,
    stop: () => (current ? conclude(current, 'stopped') : Promise.resolve()),
    abandon,
    clear: () => {
      abandon();
      inner.clear();
      set({ recording: null, recordings: [], tries: [], problem: null, failure: undefined });
    },
  };
}
