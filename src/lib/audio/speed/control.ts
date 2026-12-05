import {
  ENGINE_GAIN_PER_S,
  ENGINE_TARGET_LAG_S,
  ENTER_MIN_AHEAD_S,
  GAIN_PER_S,
  DEFAULT_MAX_SPEED,
  RATE_SLEW_PER_S,
  TARGET_BACKLOG_S,
} from './constants';

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** c(B) = clamp(1 + GAIN_PER_S·(B − TARGET_BACKLOG_S), 1, DEFAULT_MAX_SPEED). */
export function autoFactor(backlogS: number): number {
  return clamp(1 + GAIN_PER_S * (backlogS - TARGET_BACKLOG_S), 1, DEFAULT_MAX_SPEED);
}

/** A block's target: clamp(max(c(B), hint ÷ engine), 1, DEFAULT_MAX_SPEED ÷ engine); NaN or missing inputs count as none. */
export function blockTarget(o: { backlogS: number; hint?: number; engine?: number }): number {
  const engine = o.engine === undefined || Number.isNaN(o.engine) || o.engine < 1 ? 1 : o.engine;
  const hint = o.hint === undefined || Number.isNaN(o.hint) ? 0 : o.hint;
  // The upper bound wins, so engine × target never passes the cap even for an engine factor above it.
  return Math.min(DEFAULT_MAX_SPEED / engine, Math.max(1, autoFactor(o.backlogS), hint / engine));
}

/** `applied` moved toward `target` by at most RATE_SLEW_PER_S × `seconds` of output. */
export function slew(applied: number, target: number, seconds: number): number {
  const reach = RATE_SLEW_PER_S * Math.max(0, seconds);
  const diff = target - applied;
  return Math.abs(diff) <= reach ? target : applied + Math.sign(diff) * reach;
}

/** Enter the stretcher? target > 1 and (aheadS ≥ ENTER_MIN_AHEAD_S or clipS ≥ ENTER_MIN_AHEAD_S). */
export function mayEnter(o: { target: number; aheadS: number; clipS: number }): boolean {
  return o.target > 1 && (o.aheadS >= ENTER_MIN_AHEAD_S || o.clipS >= ENTER_MIN_AHEAD_S);
}

/** e = clamp(1 + ENGINE_GAIN_PER_S·(lagS − ENGINE_TARGET_LAG_S), 1, DEFAULT_MAX_SPEED). */
export function engineFactor(lagS: number): number {
  return clamp(1 + ENGINE_GAIN_PER_S * (lagS - ENGINE_TARGET_LAG_S), 1, DEFAULT_MAX_SPEED);
}

/** The stream speed clamp(userSpeed × e, min, max) and the factor it applies beyond the user's speed. */
export function engineSpeed(o: { userSpeed: number; lagS: number; min: number; max: number }): { speed: number; applied: number } {
  const speed = clamp(o.userSpeed * engineFactor(o.lagS), o.min, o.max);
  return { speed, applied: speed / o.userSpeed };
}
