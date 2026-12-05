/** The playback speed setting: auto (the app paces playback up to `max`) or fixed (every clip at `fixed`). */
export type SpeedMode = 'auto' | 'fixed';

export interface PlaybackSpeed {
  mode: SpeedMode;
  /** Auto: highest total speed, ratio. */
  max: number;
  /** Fixed: the speed of every clip, ratio. */
  fixed: number;
}

export const MAX_SPEED_RANGE = { min: 1.1, max: 2.0, step: 0.1 } as const;
export const FIXED_SPEED_RANGE = { min: 0.5, max: 2.0, step: 0.1 } as const;

/** What the store starts with. */
export const SPEED_DEFAULTS: PlaybackSpeed = { mode: 'auto', max: 1.5, fixed: 1 };
/** No pacing, no change of speed: for a caller that wires no setting. */
export const SPEED_OFF: PlaybackSpeed = { mode: 'fixed', max: 1.5, fixed: 1 };

/** Two rates this close count as equal, ratio. */
export const RATE_EPSILON = 0.001;

const clamp = (value: number, range: { min: number; max: number }): number => Math.min(range.max, Math.max(range.min, value));

function numberOr(raw: unknown, fallback: number, range: { min: number; max: number }): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, range) : fallback;
}

/** A stored or hand-edited setting made valid: out-of-range values clamp, anything else reads as the default. */
export function normalizeSpeed(raw: { mode?: unknown; max?: unknown; fixed?: unknown }): PlaybackSpeed {
  return {
    mode: raw.mode === 'auto' || raw.mode === 'fixed' ? raw.mode : SPEED_DEFAULTS.mode,
    max: numberOr(raw.max, SPEED_DEFAULTS.max, MAX_SPEED_RANGE),
    fixed: numberOr(raw.fixed, SPEED_DEFAULTS.fixed, FIXED_SPEED_RANGE),
  };
}

/** The speed to ask an engine for, within the range it accepts: the fixed speed, or 1 in auto. */
export function engineSpeedFor(speed: PlaybackSpeed, range: { min: number; max: number }): number {
  return clamp(speed.mode === 'fixed' ? speed.fixed : 1, range);
}

/**
 * The client's rate for a clip in fixed mode: `min(u, limit) / s`, where `s` is the speed the engine
 * already applied (absent, not finite or ≤ 0 counts as 1) and `limit` the unit's own ceiling (absent: none).
 * A rate within `RATE_EPSILON` of 1 is 1.
 */
export function fixedClientRate(u: number, stated: number | undefined, limit: number | undefined): number {
  const s = stated !== undefined && Number.isFinite(stated) && stated > 0 ? stated : 1;
  const capped = limit !== undefined && Number.isFinite(limit) ? Math.min(u, limit) : u;
  const r = capped / s;
  return Math.abs(r - 1) < RATE_EPSILON ? 1 : r;
}
