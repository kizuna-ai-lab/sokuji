// src/lib/lineup/translateSides.ts
//
// Each side's Translate setting (spec 2026-12-12 per-side Translate §4). The line-up stores one setting per side
// (`translateBySide`); v0.56.0's `transcriptionOnly` keeps its meaning for an older app: true = both sides off, false
// = not both off. Reading is downgrade-safe both ways:
//   - `transcriptionOnly: true` means both sides off, whatever `translateBySide` says (the older app turned it off);
//   - `transcriptionOnly: false` with `translateBySide` saying both off means both on (the older app turned it back on);
//   - absent `transcriptionOnly` and no `translateBySide`: both on, as before this change.
import type { LegName } from '../conversation/types';
import type { LineUp } from './types';

/** Both sides of a Both session: the legs. */
export type SideName = LegName;
export type SideTranslates = Readonly<Record<SideName, boolean>>;

const BOTH_ON: SideTranslates = { speaker: true, participant: true };
const BOTH_OFF: SideTranslates = { speaker: false, participant: false };

/** Which sides translate, normalized across the v0.56.0 flag and the per-side field. */
export function translateSidesOf(lineUp: Pick<LineUp, 'transcriptionOnly' | 'translateBySide'> | null): SideTranslates {
  if (!lineUp) return BOTH_ON;
  if (lineUp.transcriptionOnly === true) return BOTH_OFF;
  const sides = lineUp.translateBySide;
  if (!sides) return BOTH_ON;
  if (lineUp.transcriptionOnly === false && !sides.speaker && !sides.participant) return BOTH_ON;
  return { speaker: sides.speaker === true, participant: sides.participant === true };
}

/**
 * The line-up with these per-side settings: `transcriptionOnly` stays an older app's view of it (true only when both
 * sides are off); when both sides agree only the v0.56.0 flag is written, so its shape is unchanged.
 */
export function withTranslateSides<T extends Pick<LineUp, 'transcriptionOnly' | 'translateBySide'>>(lineUp: T, sides: SideTranslates): T {
  const { translateBySide: _drop, ...rest } = lineUp;
  if (sides.speaker && sides.participant) return { ...rest, transcriptionOnly: false } as T;
  if (!sides.speaker && !sides.participant) return { ...rest, transcriptionOnly: true } as T;
  return { ...rest, transcriptionOnly: false, translateBySide: { speaker: sides.speaker, participant: sides.participant } } as T;
}

/** The line-up as a composer validity check reads it: Translate on for both sides (spec §4, `choose`). */
export function bothTranslate<T extends Pick<LineUp, 'transcriptionOnly' | 'translateBySide'>>(lineUp: T): T {
  return withTranslateSides(lineUp, BOTH_ON);
}

/**
 * What the sides a mode runs do with Translate (spec 2026-12-12 per-side Translate §5); a side the mode does not run
 * counts for nothing. `transcriptionOnly`: no running side translates, so the session only transcribes (owner,
 * 2026-12-08). `servesOnly`: in Both, the one side translation and speech serve while the other only transcribes;
 * null when both translate, or neither does.
 */
export function runningTranslate(mode: 'speaker' | 'participant' | 'both', sides: SideTranslates): { transcriptionOnly: boolean; servesOnly: SideName | null } {
  const mine = mode !== 'participant' && sides.speaker;
  const theirs = mode !== 'speaker' && sides.participant;
  return { transcriptionOnly: !mine && !theirs, servesOnly: mode === 'both' && mine !== theirs ? (mine ? 'speaker' : 'participant') : null };
}
