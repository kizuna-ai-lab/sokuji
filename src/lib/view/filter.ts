/**
 * Filtering is L3's (spec: "L2 — the projection"): one function, called by
 * each bubble surface with its own settings. The cut and the grouping are
 * computed once, upstream; what differs per surface is which rows it shows.
 */
import type { Side } from '../contract/adapter';
import type { Languages, LegName } from '../conversation/types';
import { sameRow } from '../projection/project';
import type { Entry, Row } from '../projection/types';
import { joinRuns, runsOf, stableOf } from './lines';
import { entryPerson, people, type People } from './people';

/** Which sides of a leg a surface shows: the same union as the stored display modes. */
export type SideFilter = 'both' | 'source' | 'translation' | 'none';
export type LegFilters = Readonly<Record<LegName, SideFilter>>;
export type NoticeEntry = Extract<Entry, { kind: 'notice' }>;

/** One line a bubble surface draws, in order. */
export type DisplayItem =
  | {
      kind: 'row';
      row: Row;
      leg: LegName;
      languages: Languages;
      /** The group's time: its earliest `openedAt`. */
      t: number;
      /** A header opens here: the leg, or a labelled leg's person, changed since the last row drawn. */
      header: boolean;
      /** The last row drawn of its segment: where that segment's replay button goes. */
      endsSegment: boolean;
      /** The person's display number (`people()`), on a labelled leg. */
      person?: number;
      /**
       * The rows drawn as this one line, when there are several (`lineRows`): `row` is then their joined text, keyed
       * by the first. Absent when the line is one row, `row` itself.
       */
      rows?: readonly Row[];
    }
  | { kind: 'notice'; notice: NoticeEntry };

type RowItem = Extract<DisplayItem, { kind: 'row' }>;

/** The rows a drawn line shows: several when an exchange's segments are joined, else its one row. */
export function lineRows(item: RowItem): readonly Row[] {
  return item.rows ?? [item.row];
}

/**
 * What a leg shows of a conversation whose run only transcribed (owner, 2026-12-08): a leg set to show
 * only translations would be blank, so it shows the original instead. Which run that was is the run's own
 * fact (`transcribedOnly`), not the Translate switch now. The stored mode is not
 * changed; every other mode is shown as set.
 */
export function shownWhenTranscribing(mode: SideFilter, transcribesOnly: boolean): SideFilter {
  return transcribesOnly && mode === 'translation' ? 'source' : mode;
}

/**
 * How long the surfaces show a transient notice (`Notice.lifetime`), from the
 * moment it was recorded. One number for every transient notice: #481 asks
 * that a notice's lifetime follow its kind, not its call site. The microphone's
 * device notices are the first; jiangzhuo chose eight seconds (2026-10-05).
 */
export const TRANSIENT_NOTICE_MS = 8000;

/** The entries a surface shows at `now`: every entry but a transient notice whose time is up. The same array when none is. */
export function visibleEntries(entries: readonly Entry[], now: number): readonly Entry[] {
  const expired = (e: Entry) => e.kind === 'notice' && e.lifetime === 'transient' && now >= e.at + TRANSIENT_NOTICE_MS;
  return entries.some(expired) ? entries.filter((e) => !expired(e)) : entries;
}

/** When the next transient notice still shown at `now` hides, or null when none is. */
export function nextNoticeExpiry(entries: readonly Entry[], now: number): number | null {
  let next: number | null = null;
  for (const e of entries) {
    if (e.kind !== 'notice' || e.lifetime !== 'transient') continue;
    const hidesAt = e.at + TRANSIENT_NOTICE_MS;
    if (hidesAt > now && (next === null || hidesAt < next)) next = hidesAt;
  }
  return next;
}

export function showsSide(filter: SideFilter, side: Side): boolean {
  return filter === 'both' || filter === side;
}

/**
 * The lines a bubble surface draws. Within an exchange the source rows come
 * first. A header opens where the leg or a labelled leg's person changes from the last row drawn; a
 * notice is drawn under every filter and neither opens nor breaks a header
 * group — today's panel on each count (spec: "UI rules deferred to the UI
 * work"). `previous`, the last call's output, keeps an unchanged line's
 * object, so a memoized row does not re-render (plan 1e-3b-1 ruling 14).
 */
export function displayItems(
  entries: readonly Entry[],
  filters: LegFilters,
  previous: readonly DisplayItem[] = [],
  who: People = people(entries),
): DisplayItem[] {
  const byKey = new Map<string, DisplayItem>();
  for (const item of previous) {
    byKey.set(item.kind === 'notice' ? `n:${item.notice.id}` : item.row.key, item);
  }
  const out: DisplayItem[] = [];
  let lastLeg: LegName | null = null;
  let lastPerson: number | undefined;
  for (const entry of entries) {
    if (entry.kind === 'notice') {
      const old = byKey.get(`n:${entry.id}`);
      out.push(old?.kind === 'notice' && old.notice === entry ? old : { kind: 'notice', notice: entry });
      continue;
    }
    const filter = filters[entry.leg];
    const lines = [
      ...(showsSide(filter, 'source') ? linesOf(entry.source, entry.languages.source) : []),
      ...(showsSide(filter, 'translation') ? linesOf(entry.translation, entry.languages.target) : []),
    ];
    const person = who.numberOf(entry.leg, entryPerson(entry));
    lines.forEach((line, i) => {
      const { row } = line;
      const header = lastLeg !== entry.leg || lastPerson !== person;
      const endsSegment = lines[i + 1]?.rows[0].segmentId !== line.rows[line.rows.length - 1].segmentId;
      const old = byKey.get(row.key);
      const rows = line.rows.length > 1 ? line.rows : undefined;
      out.push(
        old?.kind === 'row' && sameRow(old.row, row) && sameRows(old.rows, rows) && old.header === header && old.endsSegment === endsSegment
          && old.t === entry.t && old.leg === entry.leg && old.person === person
          && old.languages.source === entry.languages.source && old.languages.target === entry.languages.target
          ? old
          : { kind: 'row', row, leg: entry.leg, languages: entry.languages, t: entry.t, header, endsSegment, person, ...(rows ? { rows } : {}) },
      );
      lastLeg = entry.leg;
      lastPerson = person;
    });
  }
  return out;
}

interface Line { row: Row; rows: readonly Row[] }

/**
 * One side of an exchange as the lines it is drawn in (owner, 2026-12-24: a source's translations, sentence by
 * sentence, read as one paragraph, not one line each). Segments that follow one another join into one line while
 * each is drawn whole — a segment the cut split keeps its rows, and nothing joins across it — and while they share a
 * language and a person: a translation in another language is read into the other ear, so it keeps a line of its own.
 * `language` is the side's language, which a row with none detected is in.
 */
function linesOf(rows: readonly Row[], language: string): Line[] {
  const lines: Line[] = [];
  let run: Row[] = [];
  const close = () => {
    if (run.length > 0) lines.push(lineOf(run));
    run = [];
  };
  for (const segmentRows of runsOf(rows)) {
    if (segmentRows.length > 1) {
      close();
      for (const row of segmentRows) lines.push({ row, rows: [row] });
      continue;
    }
    const row = segmentRows[0];
    const last = run[run.length - 1];
    if (last && ((last.language || language) !== (row.language || language) || last.person !== row.person)) close();
    run.push(row);
  }
  close();
  return lines;
}

/** Whole segments as one line: their text joined, keyed by the first; open while any of them is. */
function lineOf(rows: readonly Row[]): Line {
  const first = rows[0];
  if (rows.length === 1) return { row: first, rows };
  const runs = rows.map((row) => [row]);
  const text = joinRuns(runs);
  const stableEnd = stableOf(runs);
  return {
    rows,
    row: {
      key: first.key,
      segmentId: first.segmentId,
      side: first.side,
      start: 0,
      end: text.length,
      text,
      final: rows.every((r) => r.final),
      ...(stableEnd !== undefined ? { stableEnd } : {}),
      ...(first.language !== undefined ? { language: first.language } : {}),
      ...(first.person !== undefined ? { person: first.person } : {}),
    },
  };
}

function sameRows(a: readonly Row[] | undefined, b: readonly Row[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((row, i) => sameRow(row, b[i]));
}
