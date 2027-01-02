import type { AdapterEvent } from '../contract/events';
import type { Ref, TextRange } from '../contract/adapter';
import type { LegName } from '../conversation/types';
import type { RunStage } from '../lineup/types';
import type { LatencyGoverns, LatencySetting, RunNotice, TurnMode } from '../run/types';
import type { PlayedClip } from './silentGraph';

/**
 * One hold of the key, in ms from when the first chunk was sent (`Try.startedAt`), not from the first sample: that was
 * spoken a chunk earlier. `downMs` 0: it was down before.
 */
export interface Press {
  downMs: number;
  upMs: number;
  /** The recording ended while the key was down: all of its last chunk was held. */
  toEnd?: boolean;
}

/** What the user said once, kept in memory so that later tries can hear it again. */
export interface Recording {
  id: number;
  side: LegName;
  /** 24 kHz mono, as every source. */
  pcm: Int16Array;
  presses: readonly Press[];
  /** The turn mode it was recorded in. */
  turnMode: TurnMode;
  /** The settings that shaped its sound: another stamp asks for a new recording. */
  stamp: string;
}

/** An adapter event of a try, at the run clock's time. Sound is never kept in the trace, only how much came and whether it was silence. */
export type TraceEntry = { at: number; leg: LegName } & (
  | { kind: 'audio'; ref?: Ref; range?: TextRange; voice?: LegName; samples: number; silent: boolean }
  | Exclude<AdapterEvent, { kind: 'audio' | 'frame' }>);

/** When a clip of the translation was heard, run clock ms. */
export interface HeardClip {
  leg: LegName;
  voice: LegName;
  /** The row it belongs to; undefined: none. */
  ref: Ref | undefined;
  /** Its place among the row's `audio` events, 0 first. */
  index: number;
  arrivedAt: number;
  startAt: number;
  endAt: number;
}

/** What the run was: provider and unit per stage, streams, cutting settings, and each latency setting's value. */
export interface TryPlan {
  stages: Readonly<Record<RunStage, string>>;
  /** Which stages run on this computer: one unit may serve several there, and still say when each was done. */
  here: Readonly<Record<RunStage, boolean>>;
  /** What the settings in effect could change: a wait is called tunable only when its kind is here. */
  tunes: readonly LatencyGoverns[];
  /** Whether a setting that cuts also decides how soon the rest is cut once the key is let go (`LatencySetting.whileHeld`). */
  tunesRelease: boolean;
  streams: boolean;
  speaks: boolean;
  polish: boolean;
  turnMode: TurnMode;
  settings: Readonly<Record<string, string | number | boolean>>;
  /**
   * The settings as they were stored, in effect or not, by who owns them: each service that ran, turn detection where it
   * cuts, the shared ones, the languages. So two tries differ only where something was changed. No key is ever here.
   */
  stored?: Readonly<Record<string, Readonly<Record<string, string | number | boolean>>>>;
  /** What the latency settings in `stored` are called and counted in, in effect or not, by 'owner.key'. */
  described?: Readonly<Record<string, Pick<LatencySetting, 'labelKey' | 'values'>>>;
}

/** One run over a recording. Its times are run clock ms, but `ranMs`. */
export interface Try {
  id: number;
  recordingId: number;
  side: LegName;
  /** When the recording's first chunk was sent. Its first sample was spoken `chunkMs` earlier. */
  startedAt: number;
  /** How long it ran from there. */
  ranMs: number;
  /**
   * How long the first chunk this run sent was. `startedAt - chunkMs` is when the recording's first sample was spoken,
   * in a replay as if spoken then: the 0 of a timeline, and of places in the recording.
   */
  chunkMs: number;
  trace: readonly TraceEntry[];
  /** What the tried side's listener heard: never a clip of silence, nor one that no route carries. */
  heard: readonly HeardClip[];
  /** The sound of it; null once it was let go. Empty while the try still runs. */
  played: readonly PlayedClip[] | null;
  plan: TryPlan;
  /** While the try still runs: 'stopped', as it would be now. */
  end: 'quiet' | 'stopped' | 'limit' | 'failed';
  /** Why the run ended, for a failed try. */
  notice?: RunNotice;
  /** What makes its times doubtful: a replay that fell behind, or a connection that dropped. */
  disturbed: 'late' | 'reconnect' | null;
}

export interface TrialState {
  /** 'finishing': the recording is over and its translation still comes, or the run is closing. */
  phase: 'idle' | 'connecting' | 'recording' | 'replaying' | 'finishing';
  /** The last finished recording: what `again()` replays. */
  recording: Recording | null;
  /** What the kept tries ran over, and `recording`, oldest first: every try in `tries` finds its own here. */
  recordings: readonly Recording[];
  /** Oldest first. */
  tries: readonly Try[];
  /** The try that runs, once its recording started; after a failure the try as it ended, until the run has closed. */
  live: Try | null;
  /** Why a recording made no try: no sound in it, less than 2 s of it, or, with a key to hold, the key never held. */
  problem: 'nothing-heard' | 'too-short' | 'no-press' | null;
  /** Why the last run failed, when it made no try to say so. Gone with the next start, and with `clear()`. */
  failure?: RunNotice;
}
