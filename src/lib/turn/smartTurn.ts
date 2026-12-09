export const SMART_TURN_MODEL_ID = 'smart-turn-v3.2';

export type VadEndOfTurn = 'normal' | 'smart';

/**
 * Turn Check After, in seconds. Down to 0.03 s (one 32 ms VAD frame): with sentences only ~0.2 s apart, a check after
 * 0.1 s comes once speech has resumed and the sentence end is missed. Steps of 0.01 s keep the 0.3 s default on it.
 */
export const SMART_TURN_CHECK_AFTER_RANGE = { min: 0.03, max: 0.5, step: 0.01 } as const;
export const SMART_TURN_THRESHOLD_RANGE = { min: 0.3, max: 0.9, step: 0.05 } as const;

/** The room under Max Wait (less 0.2 s) that Smart needs to run at all: Max Wait of 0.3 s or more. */
const SMART_TURN_MIN_ROOM = 0.1;

/** The lowest Max Wait that still leaves Smart its room (see `effectiveCheckAfter`). */
export const SMART_TURN_MAX_WAIT_MIN = 0.3;

/** At most 0.2 s under Max Wait; null when that leaves under 0.10 s. */
export function effectiveCheckAfter(checkAfter: number, maxWait: number): number | null {
  const cap = Math.round((maxWait - 0.2) * 100) / 100;
  return cap < SMART_TURN_MIN_ROOM ? null : Math.min(checkAfter, cap);
}
