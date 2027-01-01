import type { AnalyticsEvents } from '../analytics';
import type { ClipKey } from '../audio/clipKey';
import type { ClipEnd } from '../audio/clipQueue';
import type { PlaybackSpeed } from '../audio/speed/setting';
import type { ClipFacts, ClipReport } from '../audio/speed/stage';
import type { OutletName } from '../audio/outlets';
import type { AdapterFrame } from '../contract/adapter';
import type { Clock } from '../contract/clock';
import type { AdapterEvent } from '../contract/events';
import type { Punctuator } from '../conversation/fillIn';
import type { Leg, LegName, SegmentId } from '../conversation/types';
import { describeCause, reportError } from '../diagnostics/report';
import { redact } from '../diagnostics/redact';
import type { LocalModels } from '../local-inference/selection/types';
import type { NativeModels } from '../local-inference/native/nativeModels';
import type { AnyProvider, Platform, Readiness } from '../provider/types';
import type { NetworkType } from './reconnectEvents';
import type { OpenSource } from './source';
import type { SpeechOutcome } from './speechOutcomes';
import type { RunShape } from './types';
import type { RunNotice } from '../run/types';

/** Where a run's audio goes; plan 1c-2's `Playback` (src/lib/audio/playback.ts) implements it. */
export interface PlaybackPort {
  /**
   * One piece of a leg's translated audio: one clip, which is one speech entry
   * of the segment `ref` names (absent: it names none). `voice`: the leg whose
   * voice read it and whose outlet plays it, when not `leg`'s own. Returns
   * the user's outlets (me, them, other) this clip plays on now; empty when
   * it plays only into the meeting or was dropped. `facts`: what the run
   * knows of the clip for auto speed (its hint, its engine factor).
   * `index`: the clip's speech entry index in L1, preserving holes left by
   * withheld or skipped clips.
   */
  audio(leg: LegName, ref: number | undefined, pcm: Int16Array, voice?: LegName, facts?: ClipFacts, index?: number): readonly OutletName[];
  /** Push-to-translate only: the original-voice route is closed while the key is held. */
  held(held: boolean): void;
  /** The run ended or the conversation was cleared: stop, and drop what is queued. */
  clear(): void;
  /** A run went live (every leg up), or ended: the original voice reaches its route only while live, and playback may rest once not. */
  live(on: boolean): void;
  /**
   * A voice's queue holds nothing any more: its last clip played out, or a
   * clear dropped what was queued (a stop, Clear, Translation I hear switched
   * off, a rebuilt context). Returns the unsubscribe. Absent: never heard.
   */
  onVoiceIdle?(listener: (voice: LegName) => void): () => void;
  /** One report per clip of a voice, as it is enqueued (auto speed). Returns the unsubscribe. Absent: never heard. */
  onClipReport?(listener: (r: ClipReport) => void): () => void;
  /** Once per clip of a voice given to `audio`, when nothing more of it will play, and how it ended. Returns the unsubscribe. Absent: never heard. */
  onClipEnd?(listener: (voice: LegName, key: ClipKey, how: ClipEnd) => void): () => void;
  /** Called once if stretching is switched off for the page, with the voice of the failing call. Returns the unsubscribe. Absent: never heard. */
  onStretchOff?(listener: (voice: LegName) => void): () => void;
  /** A voice's queued seconds plus what the stretch worker will still return (auto speed's lag). Absent: unknown. */
  backlogS?(voice: LegName): number;
}

/** One speaker sentence waiting for review: what was heard and what will be spoken. */
export interface SpeechReviewItem {
  /** The leg whose row holds the text and the ref; shared voices may read it on the other row. */
  leg: LegName;
  /** The translation segment ref on `leg`; its audio waits under this ref. */
  ref: number;
  /** The translation's segment, whose row offers Send and Skip. Absent: L1 has no such translation (yet). */
  id?: SegmentId;
  source: string;
  translation: string;
  /** The translation is complete (closed) and nonempty: Send may approve it. */
  ready: boolean;
}

/** Where a run publishes held outgoing speech for review, and when it clears. */
export interface SpeechReviewPort {
  /** What waits, oldest first. */
  update(items: readonly SpeechReviewItem[]): void;
  /** What became of a sentence's speech, each time that changes. It outlives `clear` and the run, as the row does. Absent: not told. */
  outcome?(id: SegmentId, outcome: SpeechOutcome): void;
  clear(): void;
}

/** The session events the runner owns (spec: "Analytics"). */
export interface AnalyticsPort {
  track<E extends keyof AnalyticsEvents>(event: E, properties: AnalyticsEvents[E]): void;
}

// `AdapterFrame` lives once, in `contract/adapter.ts` — `AdapterEvents.frame`
// and this port share it. Re-exported so a caller can still import it here.
export type { AdapterFrame } from '../contract/adapter';

/** Where a run's frames go: the app's log store (plan 1e). */
export interface FramePort {
  frame(leg: LegName, frame: AdapterFrame): void;
}

/** Where every adapter event of a run is told as it reaches the run, before the run acts on it. */
export interface TracePort {
  /** `at`: the run clock's time. */
  event(leg: LegName, event: AdapterEvent, at: number): void;
}

export type ControlMethod = AnalyticsEvents['session_control_clicked']['method'];

/** Every string value — and every string in an array value — through `redact`: an event never carries a secret, whoever built it. */
function redactValues<T extends object>(properties: T): T {
  return Object.fromEntries(Object.entries(properties).map(([key, value]) => [
    key,
    typeof value === 'string' ? redact(value)
      : Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? redact(item) : item))
        : value,
  ])) as T;
}

/** The network as a reconnect sees it: absent a signal, `online` is undefined and `type` is 'unknown'. */
export interface NetworkPort {
  /** Whether the device reports being online now; undefined when it cannot tell. */
  online(): boolean | undefined;
  type(): NetworkType;
  /** Calls `fn` each time the network comes back; returns the unsubscribe. */
  onOnline(fn: () => void): () => void;
}

export interface RunnerDeps {
  clock: Clock;
  platform: Platform;
  /** Loads optimizer provider entries and model lists before `readShape` freezes a run; timers run on `clock`, and Stop/abandon aborts `signal`. Never rejects. */
  prepareShape?(clock: Clock, signal: AbortSignal): Promise<void>;
  /** Everything a run freezes; null when no provider is chosen or it has not loaded. */
  readShape(): RunShape | null;
  /** Why `readShape` has none, when the line-up is why: the composer's refusal, as a notice. Absent or null: no provider is chosen, or it has not loaded. */
  planRefusal?(): RunNotice | null;
  /** Readiness of one provider of the run's plan, on the run's own shape (its settings and credentials there, the pair), through the shared cache; honours `signal`. */
  ensureReady(provider: AnyProvider, shape: RunShape, signal: AbortSignal): Promise<Readiness>;
  /** Writes a `prepare` patch field by field, only where the stored value still equals the run's snapshot. */
  persistIfUnchanged(p: AnyProvider, snapshot: unknown, patch: Readonly<Record<string, unknown>>): void;
  openSource: OpenSource;
  playback: PlaybackPort;
  analytics: AnalyticsPort;
  /** What a reconnect reads of the network; absent, it waits out its backoff and reports type 'unknown'. */
  network?: NetworkPort;
  /** The Logs panel's feed; absent, frames are dropped. */
  frames?: FramePort;
  punctuate?: Punctuator;
  /**
   * Whether a punctuation model can run for this run (the display is by
   * sentences, the pack is on disk, the device can hold it). Read once when a
   * run starts; false — or a getter that throws — and this run gets no
   * punctuator at all: an always-null one would look like a model still
   * loading, and LocalInference would cut unpunctuated speech by length
   * instead of by pause. Absent: `punctuate` alone decides.
   */
  punctuationReady?(): boolean;
  /**
   * This device's local models, handed to every builder (`SharedSettings.localModels`) and every `admit`. Absent:
   * none is handed, and no local unit can build.
   */
  localModels?: LocalModels;
  /** This device's native facts, handed to every builder (`SharedSettings.nativeModels`) and every `admit`. */
  nativeModels?: NativeModels;
  newSessionId(): string;
  /** After a run that went live has ended and its legs are final — that run's own legs: where auto-save plugs in. */
  onRunEnded?(legs: readonly Leg[]): Promise<void> | void;
  /** Bounds each release and the wait for punctuation fill-in; default 5000. */
  timeoutMs?: number;
  /** Bounds a whole ending — every release, the fill-in wait, `onRunEnded` — at once; default 15000. What outlives it unwinds in the background, still the runner's: a start is refused until it finishes. */
  closeTimeoutMs?: number;
  /** `keepReplayAudio`, live (spec: "What may change during a run"); absent, the shape's value holds for the run. */
  replayAudio?: { get(): boolean; subscribe(listener: () => void): () => void };
  /** Translation I hear, live (#595): a run started speaking the other side's translation switches its participant session with it; absent, the shape's value holds. */
  participantSpeech?: { get(): boolean; subscribe(listener: () => void): () => void };
  /** The microphone's mute, live (spec 2026-11-05 §4.2: agent text only while the microphone's audio reaches its socket): read at each chunk. Absent: never muted. */
  micMuted?: { get(): boolean };
  /** The playback speed setting: read once, at the run's start. Absent: `SPEED_OFF`. */
  speed?: { read(): PlaybackSpeed };
  /** Each leg's audio where it goes to the adapter, after the push-to-talk gate (History's recording). Absent: nothing taps it. */
  audioTap?: { pcm(leg: LegName, pcm: Int16Array): void };
  /** Review of the speaker's translated speech before playback (`reviewSpeech`). Absent: no review is offered. */
  speechReview?: SpeechReviewPort;
  /** Every adapter event with its time, until the run has finished. Absent: nothing is traced. */
  trace?: TracePort;
}

/**
 * The caller's ports, each method guarded: a port that throws is reported
 * once per method (a dedupe key) and never reaches the run or an adapter.
 */
export function guardPorts(deps: RunnerDeps): Pick<RunnerDeps, 'playback' | 'analytics' | 'frames' | 'network' | 'audioTap' | 'speechReview' | 'trace'> {
  const report = (name: string, error: unknown) =>
    reportError('SessionRunner', `The ${name} port threw: ${describeCause(error)}`, { cause: error, dedupeKey: `port:${name}` });
  const guard = <A extends unknown[]>(name: string, fn: (...args: A) => void) => (...args: A): void => {
    try {
      fn(...args);
    } catch (error) {
      report(name, error);
    }
  };
  const { playback, analytics, frames, network, audioTap, speechReview, trace } = deps;
  // Audio arrives per chunk: report when the port starts failing, not on every
  // chunk after, so a dead sink costs one console line per failing streak.
  let audioFailing = false;
  let backlogFailing = false;
  let framesFailing = false;
  let tapFailing = false;
  let traceFailing = false;
  return {
    // Per event: reported when it starts failing, as the tap is.
    ...(trace ? {
      trace: {
        event: (leg: LegName, event: AdapterEvent, at: number): void => {
          try {
            trace.event(leg, event, at);
            traceFailing = false;
          } catch (error) {
            if (!traceFailing) report('trace.event', error);
            traceFailing = true;
          }
        },
      },
    } : {}),
    // Per chunk too: a tap that throws is reported when it starts failing, and never stops the audio going out.
    ...(audioTap ? {
      audioTap: {
        pcm: (leg: LegName, pcm: Int16Array): void => {
          try {
            audioTap.pcm(leg, pcm);
            tapFailing = false;
          } catch (error) {
            if (!tapFailing) report('audioTap.pcm', error);
            tapFailing = true;
          }
        },
      },
    } : {}),
    playback: {
      audio: (leg: LegName, ref: number | undefined, pcm: Int16Array, voice?: LegName, facts?: ClipFacts, index?: number): readonly OutletName[] => {
        try {
          const outlets = (index === undefined ? playback.audio(leg, ref, pcm, voice, facts) : playback.audio(leg, ref, pcm, voice, facts, index)) ?? [];
          audioFailing = false;
          return outlets;
        } catch (error) {
          if (!audioFailing) report('playback.audio', error);
          audioFailing = true;
          return [];
        }
      },
      held: guard('playback.held', (held: boolean) => playback.held(held)),
      clear: guard('playback.clear', () => playback.clear()),
      live: guard('playback.live', (on: boolean) => playback.live(on)),
      ...(playback.onVoiceIdle ? {
        onVoiceIdle: (listener: (voice: LegName) => void): (() => void) => {
          try {
            return playback.onVoiceIdle!(listener);
          } catch (error) {
            report('playback.onVoiceIdle', error);
            return () => {};
          }
        },
      } : {}),
      ...(playback.onClipReport ? {
        onClipReport: (listener: (r: ClipReport) => void): (() => void) => {
          try {
            return playback.onClipReport!(listener);
          } catch (error) {
            report('playback.onClipReport', error);
            return () => {};
          }
        },
      } : {}),
      ...(playback.onClipEnd ? {
        onClipEnd: (listener: (voice: LegName, key: ClipKey, how: ClipEnd) => void): (() => void) => {
          try {
            return playback.onClipEnd!(listener);
          } catch (error) {
            report('playback.onClipEnd', error);
            return () => {};
          }
        },
      } : {}),
      ...(playback.onStretchOff ? {
        onStretchOff: (listener: (voice: LegName) => void): (() => void) => {
          try {
            return playback.onStretchOff!(listener);
          } catch (error) {
            report('playback.onStretchOff', error);
            return () => {};
          }
        },
      } : {}),
      // Asked as streams open: reported when it starts failing, not on every call after.
      ...(playback.backlogS ? {
        backlogS: (voice: LegName): number => {
          try {
            const s = playback.backlogS!(voice);
            backlogFailing = false;
            return s;
          } catch (error) {
            if (!backlogFailing) report('playback.backlogS', error);
            backlogFailing = true;
            return 0;
          }
        },
      } : {}),
    },
    ...(speechReview ? {
      speechReview: {
        update: guard('speechReview.update', (items: readonly SpeechReviewItem[]) => speechReview.update(items)),
        clear: guard('speechReview.clear', () => speechReview.clear()),
        outcome: guard('speechReview.outcome', (id: SegmentId, outcome: SpeechOutcome) => speechReview.outcome?.(id, outcome)),
      },
    } : {}),
    analytics: { track: guard('analytics.track', (event, properties) => analytics.track(event, redactValues(properties))) as AnalyticsPort['track'] },
    ...(network ? {
      network: {
        online: (): boolean | undefined => {
          try {
            return network.online();
          } catch (error) {
            report('network.online', error);
            return undefined;
          }
        },
        type: (): NetworkType => {
          try {
            return network.type();
          } catch (error) {
            report('network.type', error);
            return 'unknown';
          }
        },
        onOnline: (fn: () => void): (() => void) => {
          try {
            return network.onOnline(fn);
          } catch (error) {
            report('network.onOnline', error);
            return () => {};
          }
        },
      },
    } : {}),
    // Frames arrive per message: report when the port starts failing, not on
    // every frame after, so a dead sink costs one console line per failing streak.
    ...(frames ? {
      frames: {
        frame: (leg: LegName, frame: AdapterFrame) => {
          try {
            frames.frame(leg, frame);
            framesFailing = false;
          } catch (error) {
            if (!framesFailing) report('frames.frame', error);
            framesFailing = true;
          }
        },
      },
    } : {}),
  };
}
