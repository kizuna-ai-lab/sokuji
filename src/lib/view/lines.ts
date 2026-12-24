/**
 * Several segments' rows drawn as one line of text: the Focus view's lines, and the conversation list's line where an
 * exchange's segments follow one another (one source, its translations sentence by sentence). Each segment's text is
 * trimmed; a space goes between segments only where the script wants one (`needsSpace`).
 */
import type { SegmentId } from '../conversation/types';
import { needsSpace } from '../projection/join';
import type { Row } from '../projection/types';
import { settledChars } from './stable';

/** Rows grouped by segment, in order: rows of one segment tile its text. */
export function runsOf(rows: readonly Row[]): Row[][] {
  const runs: Row[][] = [];
  for (const row of rows) {
    const run = runs[runs.length - 1];
    if (run && run[0].segmentId === row.segmentId) run.push(row);
    else runs.push([row]);
  }
  return runs;
}

/** A run's text as drawn, and how much whitespace its trim took off the front. */
export function runText(run: readonly Row[]): { text: string; lead: number } {
  const whole = run.map((r) => r.text).join('');
  return { text: whole.trim(), lead: whole.length - whole.trimStart().length };
}

/** The runs' text as one line. */
export function joinRuns(runs: readonly Row[][]): string {
  let out = '';
  for (const run of runs) {
    const { text } = runText(run);
    if (text.length === 0) continue;
    if (needsSpace(out, text)) out += ' ';
    out += text;
  }
  return out;
}

/**
 * Where in the joined text the line stops being settled, as the conversation view counts it. An open segment gives
 * every row a stableEnd clamped to the row, so the stable point is in the first row of a run whose stableEnd falls
 * short of its end; a run whose rows are all settled whole greys nothing. The last run that greys something wins.
 */
export function stableOf(runs: readonly Row[][]): number | undefined {
  let out = '';
  let stable: number | undefined;
  for (const run of runs) {
    const { text, lead } = runText(run);
    if (text.length === 0) continue;
    if (needsSpace(out, text)) out += ' ';
    const row = run.find((r) => r.stableEnd !== undefined && r.stableEnd < r.end);
    if (row) stable = out.length + settledChars({ start: run[0].start, stableEnd: row.stableEnd }, lead, text.length);
    out += text;
  }
  return stable;
}

/**
 * How many characters of a line's text are spoken (karaoke), counted in the text as drawn. The karaoke state holds
 * only the segments playing now, and a line's segments play in order: every segment before the last one lit counts
 * as spoken whole.
 */
export function playedChars(rows: readonly Row[], lit: ReadonlyMap<SegmentId, number>): number {
  const runs = runsOf(rows);
  let last = -1;
  runs.forEach((run, i) => { if (lit.has(run[0].segmentId)) last = i; });
  if (last < 0) return 0;
  // The runs before it, joined as the line's text joins them.
  const out = joinRuns(runs.slice(0, last));
  const run = runs[last];
  const { text, lead } = runText(run);
  const upTo = lit.get(run[0].segmentId) ?? 0;
  const played = Math.min(text.length, Math.max(0, upTo - run[0].start - lead));
  if (played === 0) return out.length;
  return out.length + (needsSpace(out, text) ? 1 : 0) + played;
}

/** The segments a line's rows belong to, in order, each once. */
export function segmentsOf(rows: readonly Row[]): SegmentId[] {
  return runsOf(rows).map((run) => run[0].segmentId);
}
