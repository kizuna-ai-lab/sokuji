/** Target queued speech per voice, seconds. */
export const TARGET_BACKLOG_S = 2;
/** Highest total auto speed of every path (client stretch, hint, engine factor, server tempo), ratio. */
export const DEFAULT_MAX_SPEED = 1.5;
/** Auto-speed factor gained per second of backlog above the target, ratio per second. */
export const GAIN_PER_S = 0.5;
/** Largest change of the applied rate per second of output audio, ratio per second. */
export const RATE_SLEW_PER_S = 0.03;
/** Length of one stretcher output block, milliseconds. */
export const BLOCK_MS = 10;
/** Backlog a voice must have ahead of playback before the stretcher is entered, seconds. */
export const ENTER_MIN_AHEAD_S = 0.5;
/** Queued audio kept in reserve so the stretcher never starves playback, seconds. */
export const STARVE_MARGIN_S = 0.3;
/**
 * The same reserve for a fixed-speed stream, seconds. Enough for a flush to come back from the worker while the queue
 * can still continue at its tail (STARVED_S, plus a round trip and a late timer), and below the queue's LEAD_S: a stream
 * that arrives about as fast as it plays starts its first clip one lead ahead and keeps about that much queued.
 */
export const FIXED_STARVE_MARGIN_S = 0.04;
/** The most input the stretcher gathers before its output starts (its pre-roll), over the fixed speeds 0.5–2.0×: 90 ms at 0.5×, 180 ms at 2.0×, seconds. */
export const STRETCH_PRE_ROLL_S = 0.18;
/** Time a stretch request may take before it counts as a failure, milliseconds. */
export const STRETCH_TIMEOUT_MS = 1000;
/** Consecutive stretch failures after which stretching is switched off, count. */
export const STRETCH_FAILURES_OFF = 3;
/** Tolerance on a speed hint relative to the applied rate, ratio. */
export const HINT_SLACK = 1.2;
/** Shortest source duration a hint is derived from, seconds. */
export const HINT_MIN_SOURCE_S = 1.0;
/** Fewest reference clips needed before a hint is trusted, count. */
export const HINT_MIN_REFS = 3;
/** Smoothing weight of each new observation in the hint estimate, 0 to 1. */
export const KAPPA_ALPHA = 0.3;
/** Lag at which a provider speed factor is asked for, seconds. */
export const ENGINE_TARGET_LAG_S = 3;
/** Provider speed factor gained per second of lag above the target, ratio per second. */
export const ENGINE_GAIN_PER_S = 0.1;
/** Length of one silence-detection frame, milliseconds. */
export const FRAME_MS = 10;
/** RMS below which a frame is silent, fraction of full scale (-40 dBFS). */
export const SILENCE_RMS = 0.01;
/** Most silence kept at the start of an idle clip or at the end of a clip, milliseconds. */
export const EDGE_KEEP_MS = 150;
/** Most silence kept in one pause, wherever it falls in the stream, milliseconds. */
export const PAUSE_KEEP_MS = 350;
/** Length of the crossfade that joins a cut, milliseconds. */
export const FADE_MS = 5;
/** How long a fixed stream holding input waits for the next clip when its voice's queue is at or below FIXED_STARVE_MARGIN_S, before it is flushed, milliseconds. */
export const FIXED_ENTRY_WAIT_MS = 200;
