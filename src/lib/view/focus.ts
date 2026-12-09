/**
 * The Focus view's blocks: one per exchange, its source line and its translation line, drawn one big and one small
 * (spec 2026-12-09 "Focus View"). `displayItems` flattens exchanges into rows for the other views; this keeps each
 * exchange whole, so its two sides can be sized against each other.
 */
import type { Side } from '../contract/adapter';
import type { LegName, SegmentId } from '../conversation/types';
import { needsSpace } from '../projection/join';
import { sameRow } from '../projection/project';
import type { Entry, Row } from '../projection/types';
import { showsSide, type LegFilters, type NoticeEntry, type SideFilter } from './filter';
import type { FocusEmphasis } from './focusView';
import { entryPerson, people, type People } from './people';
import { settledChars } from './stable';

/** One side of an exchange, as one line of text. */
export interface FocusLine {
  side: Side;
  /** The side's rows joined: each segment's text trimmed, a space between segments only where the script wants one. */
  text: string;
  rows: readonly Row[];
  /** The first row's detected language, else the leg's (source or target). */
  language: string;
  /** Every row is final. */
  final: boolean;
  /** Settled characters of `text`, when an open source row states a stable end; absent, the line is settled whole. */
  stable?: number;
}

export interface FocusBlock {
  kind: 'exchange';
  /** The exchange's id. */
  key: string;
  leg: LegName;
  /** The person's display number (`people()`), on a labelled leg. */
  person?: number;
  /** The exchange's earliest `openedAt`. */
  t: number;
  /** What the leg's filter shows: decides which line is big (`bigSide`). */
  mode: SideFilter;
  /** The shown sides with text, source first. */
  lines: readonly FocusLine[];
}

export type FocusItem = FocusBlock | { kind: 'notice'; notice: NoticeEntry };

type Exchange = Extract<Entry, { kind: 'exchange' }>;

/** A side's rows grouped by segment, in order: rows of one segment tile its text. */
function runsOf(rows: readonly Row[]): Row[][] {
  const runs: Row[][] = [];
  for (const row of rows) {
    const run = runs[runs.length - 1];
    if (run && run[0].segmentId === row.segmentId) run.push(row);
    else runs.push([row]);
  }
  return runs;
}

/** A run's text as drawn, and how much whitespace its trim took off the front. */
function runText(run: readonly Row[]): { text: string; lead: number } {
  const whole = run.map((r) => r.text).join('');
  return { text: whole.trim(), lead: whole.length - whole.trimStart().length };
}

function joinRuns(runs: readonly Row[][]): string {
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
function stableOf(runs: readonly Row[][]): number | undefined {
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

function lineOf(entry: Exchange, side: Side): FocusLine | null {
  const rows = side === 'source' ? entry.source : entry.translation;
  const runs = runsOf(rows);
  const text = joinRuns(runs);
  if (text.length === 0) return null;
  const stable = side === 'source' ? stableOf(runs) : undefined;
  return {
    ...(stable !== undefined ? { stable } : {}),
    side,
    text,
    rows,
    language: rows[0]?.language || (side === 'translation' ? entry.languages.target : entry.languages.source),
    final: rows.every((r) => r.final),
  };
}

function sameLine(a: FocusLine, b: FocusLine): boolean {
  return a.side === b.side && a.text === b.text && a.language === b.language && a.final === b.final && a.stable === b.stable
    && a.rows.length === b.rows.length && a.rows.every((r, i) => sameRow(r, b.rows[i]));
}

function sameBlock(a: FocusBlock, b: FocusBlock): boolean {
  return a.key === b.key && a.leg === b.leg && a.person === b.person && a.t === b.t && a.mode === b.mode
    && a.lines.length === b.lines.length && a.lines.every((l, i) => sameLine(l, b.lines[i]));
}

/**
 * The blocks and notices a Focus surface draws, in order. A leg's filter decides which sides show; a block with no
 * text on its shown sides is left out. Notices pass through under every filter, as in the other views. `previous`,
 * the last call's output, keeps an unchanged block's object, so a memoized block does not re-render.
 */
export function focusItems(
  entries: readonly Entry[],
  filters: LegFilters,
  previous: readonly FocusItem[] = [],
  who: People = people(entries),
): FocusItem[] {
  const byKey = new Map<string, FocusItem>();
  for (const item of previous) byKey.set(item.kind === 'notice' ? `n:${item.notice.id}` : item.key, item);
  const out: FocusItem[] = [];
  for (const entry of entries) {
    if (entry.kind === 'notice') {
      const old = byKey.get(`n:${entry.id}`);
      out.push(old?.kind === 'notice' && old.notice === entry ? old : { kind: 'notice', notice: entry });
      continue;
    }
    const mode = filters[entry.leg];
    const lines = (['source', 'translation'] as const)
      .filter((side) => showsSide(mode, side))
      .map((side) => lineOf(entry, side))
      .filter((l): l is FocusLine => l !== null);
    if (lines.length === 0) continue;
    const person = who.numberOf(entry.leg, entryPerson(entry));
    const block: FocusBlock = {
      kind: 'exchange', key: entry.id, leg: entry.leg, t: entry.t, mode, lines, ...(person !== undefined ? { person } : {}),
    };
    const old = byKey.get(entry.id);
    out.push(old?.kind === 'exchange' && sameBlock(old, block) ? old : block);
  }
  return out;
}

/**
 * A side's mode in the Focus view of a run that only transcribed: there are no translations, so a side that shows
 * anything shows its original alone, drawn big. (Under "both" the translation would be the big side, and never come.)
 */
export function focusShownWhenTranscribing(mode: SideFilter, transcribesOnly: boolean): SideFilter {
  return transcribesOnly && mode !== 'none' ? 'source' : mode;
}

/** Which side is drawn big: the emphasised one when both show, else the one shown. */
export function bigSide(mode: SideFilter, emphasis: FocusEmphasis): Side {
  if (mode === 'source' || mode === 'translation') return mode;
  return emphasis;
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

/** A time as the conversation shows it: HH:MM, local. */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
