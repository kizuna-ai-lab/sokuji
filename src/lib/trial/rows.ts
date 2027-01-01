/** A try's trace read into rows: each original with its translations, and when each part of them came. */
import type { Heard, Ref, SpeechPiece } from '../contract/adapter';
import type { Span } from './speech';
import type { Try } from './types';

/**
 * Run clock times in ms of the timeline. Its 0 is when the recording's first sample was spoken, so that a place in the
 * recording is the same number: the first chunk was sent, at `startedAt`, once all of it had been said.
 */
export function msIn({ startedAt, chunkMs }: Pick<Try, 'startedAt' | 'chunkMs'>): (at: number) => number {
  return (at) => at - startedAt + chunkMs;
}

/** A source segment and its translations; or a translation nothing was paired with. */
export interface Row {
  /** The source segment's, else the translation's. */
  ref: Ref;
  source: string;
  target: string;
  /** When its first segment opened. */
  openedMs: number;
  /** Null: not known, or not yet. */
  spokenFromMs: number | null;
  spokenToMs: number | null;
  /** Where its original was is estimated. */
  about: boolean;
  /** With the translation as text only: when it was shown. */
  heardFromMs: number | null;
  heardToMs: number | null;
}

export interface Source {
  ref: Ref;
  origin?: string;
  text: string;
  heard?: Heard;
  openedMs: number;
  closedMs: number | null;
  /** When its first words came, and when it last changed. */
  firstMs: number | null;
  lastMs: number | null;
}

export interface Translation {
  ref: Ref;
  origin?: string;
  text: string;
  openedMs: number;
  stableLen: number;
  closed: boolean;
  /** When its first words came, and when it last changed, polish apart. */
  firstMs: number | null;
  lastMs: number | null;
  polishing: number | null;
  polished: Span[];
  /** When its first sound came. */
  soundMs: number | null;
}

export interface Arrival { side: 'source' | 'translation'; ref: Ref; atMs: number; text: string }

interface Reading {
  sources: Map<Ref, Source>;
  translations: Map<Ref, Translation>;
  /** Segments of both sides in the order they opened. */
  order: Ref[];
  pieces: SpeechPiece[];
  arrivals: Arrival[];
  voiceFailed: boolean;
}

/** What `text` has that `before` had not. */
function added(before: string, text: string): string {
  if (text.startsWith(before)) return text.slice(before.length);
  let i = 0;
  while (i < before.length && before[i] === text[i]) i++;
  return text.slice(i);
}

export function readTrace(t: Try): Reading {
  const msOf = msIn(t);
  const out: Reading = { sources: new Map(), translations: new Map(), order: [], pieces: [], arrivals: [], voiceFailed: false };
  const sounds = new Map<Ref, number>();
  const endPolish = (tr: Translation, atMs: number) => {
    if (tr.polishing !== null) tr.polished.push({ startMs: tr.polishing, endMs: atMs });
    tr.polishing = null;
  };
  for (const e of t.trace) {
    if (e.leg !== t.side) continue;
    const atMs = msOf(e.at);
    switch (e.kind) {
      case 'segmentOpened': {
        const { ref, side, origin } = e.payload;
        out.order.push(ref);
        if (side === 'source') out.sources.set(ref, { ref, origin, text: '', openedMs: atMs, closedMs: null, firstMs: null, lastMs: null });
        else out.translations.set(ref, { ref, origin, text: '', openedMs: atMs, stableLen: 0, closed: false, firstMs: null, lastMs: null, polishing: null, polished: [], soundMs: null });
        break;
      }
      case 'segmentText': {
        const { ref, text, heard, stableLen = 0, polishing, polishedFrom } = e.payload;
        const source = out.sources.get(ref);
        const tr = out.translations.get(ref);
        const row = source ?? tr;
        if (!row) break;
        const words = polishedFrom === undefined ? added(row.text, text) : '';
        if (words) out.arrivals.push({ side: source ? 'source' : 'translation', ref, atMs, text: words });
        if (source && heard) source.heard = heard;
        if (source && text.trim() && text !== source.text) { source.firstMs ??= atMs; source.lastMs = atMs; }
        if (tr) {
          // A translation is complete when its last words came and will stay: a local session closes it only once it was spoken.
          if (polishedFrom === undefined && (text !== tr.text || stableLen > tr.stableLen)) tr.lastMs = atMs;
          tr.stableLen = Math.max(tr.stableLen, stableLen);
          if (text.trim()) tr.firstMs ??= atMs;
          if (polishing === true) tr.polishing ??= atMs;
          else if (polishing === false) endPolish(tr, atMs);
        }
        row.text = text;
        break;
      }
      case 'segmentClosed': {
        const { ref, origin } = e.payload;
        const source = out.sources.get(ref);
        const tr = out.translations.get(ref);
        // Some say which original a translation is of only now.
        if (source) { source.closedMs ??= atMs; source.origin ??= origin; }
        if (tr) { tr.closed = true; tr.origin ??= origin; endPolish(tr, atMs); }
        break;
      }
      case 'audio':
        // It may come before its segment opens.
        if (!e.silent && e.ref !== undefined && !sounds.has(e.ref)) sounds.set(e.ref, atMs);
        break;
      case 'speechPiece':
        out.pieces.push(e.payload);
        if (e.payload.firstAudioAt === undefined) out.voiceFailed = true;
        break;
      case 'degraded':
        if (e.payload.runStage === 'speech' || e.payload.code === 'tts_degraded') out.voiceFailed = true;
        break;
      default:
    }
  }
  for (const [ref, atMs] of sounds) {
    const tr = out.translations.get(ref);
    if (tr) tr.soundMs = atMs;
  }
  return out;
}

/** A row while it is worked out. */
export interface Work {
  row: Row;
  source: Source | null;
  translations: Translation[];
  /** When the cut that ended it was first known: its close or, where the cut is estimated, what came of it before. */
  cutKnownMs: number | null;
}

export const first = (times: (number | null)[]): number | null => times.reduce((a, b) => (a === null ? b : b === null ? a : Math.min(a, b)), null);
export const last = (times: (number | null)[]): number | null => times.reduce((a, b) => (a === null ? b : b === null ? a : Math.max(a, b)), null);

/** The rows in the order their first segment opened, and the row of each segment. */
export function pairRows({ sources, translations, order }: Reading): { rows: Work[]; byRef: Map<Ref, Work> } {
  const works = new Map<Ref, Work>();
  const byRef = new Map<Ref, Work>();
  const byOrigin = new Map<string, Work>();
  const nameless: Work[] = [];
  const make = ({ ref, openedMs }: Source | Translation, source: Source | null): Work => {
    const work: Work = {
      row: { ref, source: source?.text ?? '', target: '', openedMs, spokenFromMs: null, spokenToMs: null, about: false, heardFromMs: null, heardToMs: null },
      source, translations: [], cutKnownMs: source?.closedMs ?? null,
    };
    works.set(ref, work);
    byRef.set(ref, work);
    return work;
  };
  for (const source of sources.values()) {
    // Taken back: what a cancelled press had shown.
    if (source.heard && source.text === '') continue;
    const work = make(source, source);
    if (source.origin === undefined) nameless.push(work);
    else if (!byOrigin.has(source.origin)) byOrigin.set(source.origin, work);
  }
  let next = 0;
  for (const tr of translations.values()) {
    const work = (tr.origin === undefined ? nameless[next++] : byOrigin.get(tr.origin)) ?? make(tr, null);
    work.translations.push(tr);
    byRef.set(tr.ref, work);
  }
  const rows = order.flatMap((ref) => works.get(ref) ?? []).filter(({ row, source, translations: trs }) =>
    // A segment that closed without a word, or has none yet, is no row by itself. An open source is: its words come.
    row.source.trim() !== '' || (source !== null && source.closedMs === null) || trs.some((tr) => tr.text.trim() !== '' || tr.soundMs !== null));
  for (const { row, translations: trs } of rows) row.target = trs.map((tr) => tr.text).join(' ').trim();
  return { rows, byRef };
}
