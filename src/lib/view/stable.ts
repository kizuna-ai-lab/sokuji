import type { Row } from '../projection/types';

/**
 * How many characters of a row's trimmed text are settled (spec 2026-12-09 "The greyed tail"): `stableEnd` taken
 * after the lead trim karaoke also counts from. A row with no `stableEnd` is settled whole.
 */
export function settledChars(row: Pick<Row, 'start' | 'stableEnd'>, lead: number, length: number): number {
  return row.stableEnd === undefined ? length : Math.min(length, Math.max(0, row.stableEnd - row.start - lead));
}
