/**
 * The session runner (spec: "The runner"): a plain module outside React.
 * Every surface calls the same methods; the UI reads only `state`.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { AdapterStartError } from '../contract/adapter';
import { describeCause, reportError, reportWarning } from '../diagnostics/report';
import { redact } from '../diagnostics/redact';
import type { LegName } from '../conversation/types';
import type { RunNoticeCode } from './codes';
import { ConversationSet, type ConversationInfo } from './conversationSet';
import { guardPorts, type ControlMethod, type RunnerDeps } from './ports';
import { apiErrorType, LegOpenError, RefusedError, retentionFor, Run, transcribedOnlySidesOf, type RunHost } from './run';
import type { LegState, RunEnd, RunShape, RunState } from './types';
import type { Payer } from '../run/types';

/** The payer a run was started with, for the state the panel reads while it runs; nothing for a run with none (not a member). */
const payerOf = (shape: { payer?: Payer }): { payer?: Payer } => (shape.payer ? { payer: shape.payer } : {});

const DEFAULT_TIMEOUT_MS = 5_000;
export const DEFAULT_CLOSE_TIMEOUT_MS = 15_000;

export interface Runner {
  readonly state: StoreApi<RunState>;
  /** The legs of the last run, until the next start replaces them. */
  readonly conversation: ConversationSet;
  start(method?: ControlMethod): Promise<void>;
  /** Idempotent: every call while a run ends returns the same promise. Resolves by the overall bound (`closeTimeoutMs`); `settled()` waits for what outlives it. */
  stop(method?: ControlMethod): Promise<void>;
  /** Resolves once no ending is in flight and none still unwinds past its bound (what an Electron close awaits); at once when there is neither. */
  settled(): Promise<void>;
  /** The state says idle, but an ending that outlived its bound still holds its sources and its lease. */
  lingers(): boolean;
  /** `pagehide`: closes every leg and source synchronously — the run's, or those of an ending still unwinding past its bound; no auto-save, no end analytics. Idle with neither: does nothing. */
  abandon(): void;
  /**
   * What abandoned runs still release, until it has finished or its bound (`closeTimeoutMs`) has passed; null when there
   * is nothing. `abandon()` starts every release but waits for none, and neither `settled()` nor a start waits for them:
   * whoever abandons a run on a page that lives on asks here whether its sources and its lease are free.
   */
  releasing(): Promise<void> | null;
  press(): void;
  release(): void;
  /** Whether the speaker's voice is fed into processing now — what the mic strip shows: while running, except under push-to-talk only while a turn is held. False when idle, starting or stopping. */
  speakerAudioInUse(): boolean;
  sendText(text: string): void;
  /** Lets a held speaker sentence play (review before speaking). */
  approveSpeech(leg: LegName, ref: number): void;
  /** Drops a held speaker sentence, and any later audio of it (review before speaking). */
  skipSpeech(leg: LegName, ref: number): void;
  /** Empties the conversation, and the queued audio with it. */
  clear(): void;
}

/** The start event's `transcribed_only_sides`: the sides of a mixed run that only transcribed (spec 2026-12-12 §8). */
function transcribedOnlyProperty(shape: Pick<RunShape, 'legs' | 'plan' | 'legPlans' | 'translateSides'>): { transcribed_only_sides?: LegName[] } {
  const sides = transcribedOnlySidesOf(shape);
  return sides ? { transcribed_only_sides: sides } : {};
}

export function createRunner(rawDeps: RunnerDeps): Runner {
  // Every port a `Run` (and this runner) touches is guarded once, here: a
  // throwing port is reported and never reaches the run or an adapter (F1).
  const deps: RunnerDeps = { ...rawDeps, ...guardPorts(rawDeps) };
  const rawState = createStore<RunState>(() => ({ phase: 'idle' }));
  // zustand's own `listeners.forEach` stops at the first listener that
  // throws, hiding every phase from every subscriber registered after it
  // (F2). Wrapping `subscribe` — not `setState` — means every listener,
  // including React's own via `useStore`, is isolated from the others.
  const state: StoreApi<RunState> = {
    setState: rawState.setState,
    getState: rawState.getState,
    getInitialState: rawState.getInitialState,
    subscribe: (listener) => rawState.subscribe((next, prev) => {
      try {
        listener(next, prev);
      } catch (error) {
        reportError('SessionRunner', `A session-state subscriber threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'subscriber' });
      }
    }),
  };
  const conversation = new ConversationSet();
  // `keepReplayAudio` takes effect at once: the kept conversation and a live run alike. The runner lives as long as the page.
  deps.replayAudio?.subscribe(() => {
    const retention = retentionFor(deps.replayAudio!.get());
    for (const leg of ['speaker', 'participant'] as const) conversation.get(leg)?.setRetention(retention);
  });
  let current: Run | null = null;
  // Translation I hear takes effect at once on a run that speaks it (#595); the runner lives as long as the page.
  deps.participantSpeech?.subscribe(() => current?.setParticipantSpeech(deps.participantSpeech!.get()));
  let ending: Promise<void> | null = null;
  // A run `abandon()` has already forced idle: an `end()` for it already in
  // flight (a stop, a leg's end, a failed start) must not run its
  // analytics/`onRunEnded` branch, nor overwrite the idle state `abandon()`
  // set — `current` may already be a newer run by the time it finishes.
  const abandoned = new WeakSet<Run>();
  /**
   * An ending that outlived its bound, still unwinding and still this
   * runner's: `abandon()` reaches it, and a start is refused until it has
   * finished, so two runs never hold the microphone at once.
   */
  let lingering: { run: Run; done: Promise<void> } | null = null;
  /** The bounded releases of each abandoned run, until they are over. */
  const leaving = new Set<Promise<void>>();
  /** Keeps `released` among them. */
  const leave = (released: Promise<void>) => {
    const over = new Promise<void>((resolve) => {
      const cancel = deps.clock.setTimeout(() => {
        reportWarning('SessionRunner', 'Releasing an abandoned session is taking long; nothing waits for it any more', { dedupeKey: 'abandon:timeout' });
        resolve();
      }, deps.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS);
      void released.then(() => { cancel(); resolve(); });
    }).then(() => { leaving.delete(over); });
    leaving.add(over);
  };
  /** Guards an async shape preparation: a second Start joins it, and Stop or abandon while it runs cancels that start and releases the handle. */
  let starting: Promise<void> | null = null;
  let startEpoch = 0;
  /** Non-null controller while a start is awaiting `prepareShape` (before any `Run` exists); Stop/abandon aborts it. */
  let prepareController: AbortController | null = null;

  const set = (next: RunState) => { state.setState(next, true); };
  const legs = (run: Run) => Object.fromEntries(run.legStates) as Partial<Record<LegName, LegState>>;
  /** The running state's `reconnect`: there only while some leg reports its attempts (the status line's). */
  const reconnect = (run: Run) => {
    const progress = run.reconnectProgress();
    return Object.keys(progress).length > 0 ? { reconnect: progress } : {};
  };

  /** Races `task` against `timeoutMs`; a timeout is reported and treated as done, so a hung `onRunEnded` cannot strand the runner. */
  const bounded = (task: Promise<void>): Promise<void> => new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const cancel = deps.clock.setTimeout(() => {
      reportWarning('SessionRunner', 'Saving after the session timed out', { dedupeKey: 'onRunEnded:timeout' });
      finish();
    }, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    task.then(
      () => { cancel(); finish(); },
      (error) => {
        cancel();
        reportError('SessionRunner', `After the session ended: ${describeCause(error)}`, { cause: error });
        finish();
      },
    );
  });

  /** The one way a run ends — stop, a leg ending, a failed start — once per run. */
  const end = (run: Run, result: RunEnd): Promise<void> => {
    if (run !== current) return Promise.resolve();
    if (ending) return ending;
    const liveSince = run.liveSince;
    // Claim the run before any side effect: `set` notifies subscribers and
    // `run.close()` runs abort listeners synchronously, and either may call
    // `stop()` — or a lease's `end` — again while this is still in flight.
    let finished!: () => void;
    const done = new Promise<void>((resolve) => { finished = resolve; });
    ending = done;
    void (async () => {
      // Never rejects: its own `try`/`catch` absorbs everything, so the race
      // below always sees it settle rather than hang on an unhandled throw.
      const work = (async () => {
        try {
          // A refused start opened nothing and played nothing: straight back to
          // idle, leaving a replay of the kept conversation playing.
          const refused = result.reason === 'refused';
          if (!refused) set({ phase: 'stopping', participantSpeech: run.shape.participantSpeech, ...payerOf(run.shape) });
          // Captured before `run.close()`, so teardown time (a hung release,
          // the bounded wait for fill-in) is never counted as session duration.
          const endedAt = deps.clock.now();
          // Stop speaking now; the port is guarded, so a throw here cannot keep the run open.
          if (!refused) deps.playback.clear();
          deps.speechReview?.clear();
          deps.playback.live(false);
          await run.close(result);
          if (liveSince !== null && !abandoned.has(run)) {
            const duration = endedAt - liveSince;
            const provider = run.providerId;
            // One per leg, as `connected` was.
            run.shape.legs.forEach((leg) => run.analytics.track('connection_status', { status: 'disconnected', provider, duration_ms: duration, channel: leg }));
            // Read once the run has closed: a reconnect its end cut short is in.
            const totals = run.reconnectTotals();
            // One per voice that played, before the session's own end: the app's decorator reads the end last.
            for (const { voice, ...summary } of run.speedSummaries()) {
              run.analytics.track('playback_speed', { session_id: run.id, provider, channel: voice, ...summary });
            }
            run.analytics.track('translation_session_end', {
              session_id: run.id, duration, provider,
              reconnect_count: totals.count, reconnect_down_ms: totals.downMs, reconnect_failed: totals.failed,
            });
            // The run's own legs, never the runner's conversation set: an
            // ending that outlived its bound must save what it ran.
            if (deps.onRunEnded) await bounded(Promise.resolve(deps.onRunEnded(run.legs())));
          }
        } catch (error) {
          reportError('SessionRunner', `Ending the session failed: ${describeCause(error)}`, { cause: error });
        }
      })();
      try {
        // Bounds the whole ending — every release, the fill-in wait,
        // `onRunEnded` — at once, so a stop cannot take their sum.
        const overran = await new Promise<boolean>((resolve) => {
          const cancel = deps.clock.setTimeout(() => resolve(true), deps.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS);
          void work.then(() => { cancel(); resolve(false); });
        });
        // An abandoned run is no longer this runner's: it never lingers.
        if (overran && !abandoned.has(run)) {
          reportWarning('SessionRunner', 'Stopping the session is taking long; it goes on in the background', { dedupeKey: 'close:timeout' });
          // Cleared when it finishes — unless `abandon()` already let it go.
          const linger: { run: Run; done: Promise<void> } = { run, done: work.then(() => { if (lingering === linger) lingering = null; }) };
          lingering = linger;
        }
      } finally {
        // Already forced idle by `abandon()`; `current` may already be a
        // newer run by now, so this stale closure must not touch it.
        if (!abandoned.has(run)) {
          current = null;
          ending = null;
          // `set` now absorbs a subscriber's throw; `finished()` still runs
          // last so `done` always resolves.
          set({ phase: 'idle', lastEnd: result });
        }
        finished();
      }
    })();
    return done;
  };

  const hostFor = (run: Run): RunHost => ({
    step: (step) => {
      if (run === current && state.getState().phase === 'starting') set({ phase: 'starting', participantSpeech: run.shape.participantSpeech, ...payerOf(run.shape), step });
    },
    legState: () => {
      const now = state.getState();
      if (run !== current || now.phase !== 'running') return;
      // Rebuilt, not spread: a leg back live drops its attempt.
      const { reconnect: _was, ...rest } = now;
      set({ ...rest, legs: legs(run), ...reconnect(run) });
    },
    loading: (leg, progress) => {
      const now = state.getState();
      if (run === current && now.phase === 'starting') set({ ...now, loading: { leg, ...progress } });
    },
    // The replay of the last conversation stops where that conversation goes:
    // refs restart per run, so its clip keys would alias the new run's segments.
    conversations: (map, info: ConversationInfo) => { deps.playback.clear(); conversation.replace(map, info); },
    end: (result) => { void end(run, result); },
  });

  const startInner = async (method: ControlMethod): Promise<void> => {
    if (state.getState().phase !== 'idle') return;
    deps.analytics.track('session_control_clicked', { action: 'start', method });
    if (lingering) {
      // The last run is still unwinding past its bound: never open a second one over it.
      set({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'still_stopping' satisfies RunNoticeCode, message: 'The last session is still stopping.' } } });
      return;
    }
    const epoch = startEpoch;
    const prepareShape = deps.prepareShape;
    if (prepareShape) {
      const controller = new AbortController();
      prepareController = controller;
      // Publish cancellable `starting` at once so the footer offers Stop/Cancel during preparation, and the
      // settings lock holds from Start (never idle until `readShape`).
      set({ phase: 'starting', participantSpeech: deps.participantSpeech?.get() ?? false, step: 'preparing' });
      try {
        // Settle the Start promise as soon as preparation finishes OR is aborted on Stop — never held by a slow list.
        await new Promise<void>((resolve) => {
          const finish = () => { controller.signal.removeEventListener('abort', finish); resolve(); };
          controller.signal.addEventListener('abort', finish, { once: true });
          prepareShape(deps.clock, controller.signal).then(finish, (error) => {
            if (!controller.signal.aborted) reportWarning('SessionRunner', `Preparing session settings before start failed: ${describeCause(error)}`, { cause: error, dedupeKey: 'prepareShape' });
            finish();
          });
        });
      } finally {
        if (prepareController === controller) prepareController = null;
      }
      if (epoch !== startEpoch || state.getState().phase !== 'starting') return;
    } else if (state.getState().phase !== 'idle') return;
    const shape = deps.readShape();
    if (!shape) {
      // A line-up that cannot run says why itself; otherwise nothing is chosen, or it has not loaded.
      const notice = deps.planRefusal?.() ?? { code: 'no_provider' satisfies RunNoticeCode, message: 'No provider is chosen, or it has not loaded.' };
      set({ phase: 'idle', lastEnd: { reason: 'refused', notice } });
      return;
    }
    const run = new Run(deps, hostFor, shape);
    current = run;
    set({ phase: 'starting', participantSpeech: shape.participantSpeech, ...payerOf(shape), step: 'checking' });
    try {
      await run.open();
    } catch (error) {
      if (run !== current || run.signal.aborted) return; // a stop or a leg's end is already ending it
      if (error instanceof RefusedError) {
        await end(run, { reason: 'refused', notice: error.refusal });
        return;
      }
      const leg = error instanceof LegOpenError ? error.leg : undefined;
      const failure = error instanceof LegOpenError ? error.failure : error;
      const adapterError = failure instanceof AdapterStartError ? failure : undefined;
      const message = describeCause(error);
      reportError('SessionRunner', `The session did not start: ${message}`, { cause: error });
      run.analytics.track('error_occurred', {
        error_type: 'session_start', error_message: message, component: 'session-runner',
        severity: 'high', provider: run.providerId, recoverable: true,
      });
      // A start that fails reaches `api_error` too, as the old `onConnectFailed`
      // tracked every connect failure (`participantTelemetry.ts:104-123` on
      // `main`, through `buildApiErrorProps`): its words, redacted, the leg that
      // failed (the first when none is named), and its code when it has one —
      // the lease's 401/402/403/409/502/503/timeout codes among them. A refusal
      // before anything opened (`RefusedError`) is not a failure: nothing. A
      // source that would not open is the device's failure, not the server's
      // (spec 2026-10-13 §4).
      const code = adapterError?.code;
      run.analytics.track('api_error', {
        provider: run.providerId,
        error_message: redact(message),
        ...(code ? { error_code: code } : {}),
        error_type: error instanceof LegOpenError && error.stage === 'source' ? 'device' : apiErrorType(code),
        channel: leg ?? shape.legs[0],
      });
      await end(run, {
        reason: 'start-failed',
        notice: {
          code: adapterError?.code ?? ('start_failed' satisfies RunNoticeCode),
          message,
          ...(adapterError?.params ? { params: adapterError.params } : {}),
          ...(leg ? { leg } : {}),
        },
      });
      return;
    }
    if (run !== current || run.signal.aborted) return;
    // Before the state says running: a subscriber that stops the run at once
    // must leave playback not live, not live again after its stop.
    deps.playback.live(true);
    set({ phase: 'running', participantSpeech: run.shape.participantSpeech, ...payerOf(run.shape), since: run.liveSince!, legs: legs(run), ...(run.budget ? { budget: run.budget } : {}), ...reconnect(run) });
    run.analytics.track('translation_session_start', {
      session_id: run.id,
      provider: run.providerId,
      source_language: shape.pair.source,
      target_language: shape.pair.target,
      asr_model: run.models.asrModel,
      translation_model: run.models.translationModel,
      tts_model: run.models.ttsModel,
      transport: run.transport,
      platform: deps.platform,
      channels: [...shape.legs],
      ...transcribedOnlyProperty(shape),
    });
    // Once per run, at the step to running, as the session's own start (spec 2026-10-22 §3.6): the kind, never the title.
    if (shape.frames) {
      run.analytics.track('screen_context_on', { session_id: run.id, provider: run.providerId, source_kind: shape.frames.kind, platform: deps.platform });
    }
  };

  const start = (method: ControlMethod = 'button'): Promise<void> => {
    if (starting) return starting;
    const promise = startInner(method).finally(() => { if (starting === promise) starting = null; });
    // A synchronous subscriber may have stopped or refused the start already inside `startInner`.
    if (state.getState().phase !== 'idle') starting = promise;
    return promise;
  };

  const stop = (method: ControlMethod = 'button'): Promise<void> => {
    startEpoch += 1;
    starting = null;
    const wasPreparing = prepareController !== null;
    prepareController?.abort();
    prepareController = null;
    if (wasPreparing && !current) {
      deps.analytics.track('session_control_clicked', { action: 'cancel', method });
      set({ phase: 'idle', lastEnd: { reason: 'user' } });
    }
    const run = current;
    if (!run) return Promise.resolve();
    if (!ending) {
      const action = state.getState().phase === 'starting' ? 'cancel' : 'stop';
      deps.analytics.track('session_control_clicked', { action, method });
    }
    return end(run, { reason: 'user' });
  };

  return {
    state,
    conversation,
    start,
    stop,
    settled: async () => {
      // An ending in flight may overrun into a lingering one: wait until neither is left.
      for (let wait = ending ?? lingering?.done; wait; wait = ending ?? lingering?.done) await wait;
    },
    lingers: () => lingering !== null,
    abandon: () => {
      startEpoch += 1;
      starting = null;
      const wasPreparing = prepareController !== null;
      prepareController?.abort();
      prepareController = null;
      // The current run, or an ending still unwinding past its bound — never
      // both, since a start is refused while one lingers.
      const run = current ?? lingering?.run;
      if (!run) {
        if (wasPreparing && state.getState().phase === 'starting') set({ phase: 'idle' });
        return;
      }
      const wasCurrent = run === current;
      abandoned.add(run);
      current = null;
      ending = null;
      lingering = null;
      // Before the run lets go of playback, as in `end()`: it hears how each clip ended.
      deps.playback.clear();
      // Before the state says idle: who hears that reads `releasing()`.
      leave(run.abandon());
      deps.speechReview?.clear();
      deps.playback.live(false);
      // A lingering run already shows idle, with its own end: that stays as it is.
      if (wasCurrent) set({ phase: 'idle', lastEnd: { reason: 'user' } });
    },
    releasing: () => (leaving.size > 0 ? Promise.all(leaving).then(() => undefined) : null),
    press: () => current?.press(),
    release: () => current?.release(),
    // The phase too: `end()` says stopping before the run itself starts ending.
    speakerAudioInUse: () => state.getState().phase === 'running' && (current?.speakerAudioInUse() ?? false),
    sendText: (text) => current?.sendText(text),
    approveSpeech: (leg, ref) => current?.approveSpeech(leg, ref),
    skipSpeech: (leg, ref) => current?.skipSpeech(leg, ref),
    clear: () => {
      current?.clearWaitingReview();
      conversation.clear();
      deps.playback.clear();
    },
  };
}
