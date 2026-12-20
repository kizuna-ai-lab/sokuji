/**
 * Turns Gemini's interim and final transcriptions into source segments.
 *
 * Measured behaviour this absorbs: interims restart for each stretch of speech and repeat about a word of the
 * previous stretch; one final may cover several stretches; and a final sometimes never comes, in which case the
 * segment is closed after a stall and a late final's repeated prefix is cut.
 */
import type { AdapterEvents } from '../../lib/contract/adapter';
import type { Clock } from '../../lib/contract/clock';
import { appLanguageOf } from './languages';

/** How long after a stretch of speech ends the segment is closed when no final has come. */
export const FINAL_STALL_MS = 3_000;

export interface RefCounter { next: number }

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF]/u;
const SKIPPED = /[\s\p{P}\p{S}]/u;
const LEADING_SKIPPED = /^[\s\p{P}\p{S}]+/u;

function normalizeChar(ch: string): string {
  return SKIPPED.test(ch) ? '' : ch.toLowerCase();
}

function normalize(s: string): string {
  let out = '';
  for (const ch of s) out += normalizeChar(ch);
  return out;
}

export function joinText(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const chars = Array.from(a);
  const last = chars[chars.length - 1];
  const first = Array.from(b)[0];
  return CJK.test(last) || CJK.test(first) ? a + b : `${a} ${b}`;
}

/** Removes from the start of `next` the longest run that repeats the end of `shown`. */
export function dropOverlap(shown: string, next: string): string {
  if (/\s/.test(shown)) {
    const a = shown.split(/\s+/).filter(Boolean);
    const b = next.split(/\s+/).filter(Boolean);
    for (let n = Math.min(3, a.length, b.length); n >= 1; n--) {
      const tail = normalize(a.slice(-n).join(' '));
      if (tail && tail === normalize(b.slice(0, n).join(' '))) return b.slice(n).join(' ').replace(LEADING_SKIPPED, '');
    }
    return next;
  }
  const a = Array.from(normalize(shown));
  const nextNorm = Array.from(normalize(next));
  for (let k = Math.min(6, a.length, nextNorm.length); k >= 2; k--) {
    const tail = a.slice(-k).join('');
    if (tail === nextNorm.slice(0, k).join('')) return cutPrefix(next, tail) ?? next;
  }
  return next;
}

/** `text` without its leading `prefix` (compared without punctuation, spacing and case), or null when it does not start with it. */
function cutPrefix(text: string, prefix: string): string | null {
  const want = normalize(prefix);
  if (!want || !normalize(text).startsWith(want)) return null;
  let seen = 0;
  let at = 0;
  for (const ch of text) {
    at += ch.length;
    seen += normalizeChar(ch).length;
    if (seen >= want.length) break;
  }
  return text.slice(at).replace(LEADING_SKIPPED, '');
}

type Sink = Pick<AdapterEvents, 'segmentOpened' | 'segmentText' | 'segmentClosed'>;

export class TranscriptSegments {
  private readonly sink: Sink;
  private readonly refs: RefCounter;
  private readonly clock: Clock;
  private readonly detected: boolean;

  private ref: number | null = null;
  private committed = '';
  private shown = '';
  private sent = '';
  private boundary = false;
  private stalled = '';
  /** A press was taken back: what comes until its final, the next speech, or `FINAL_STALL_MS` without either, is that press's. */
  private dropping = false;
  private stopped = false;
  private cancelStall: (() => void) | null = null;
  private cancelDropping: (() => void) | null = null;

  constructor(o: { sink: Sink; refs: RefCounter; clock: Clock; detected: boolean }) {
    this.sink = o.sink;
    this.refs = o.refs;
    this.clock = o.clock;
    this.detected = o.detected;
  }

  get open(): boolean {
    return this.ref !== null;
  }

  interim(text: string): void {
    const t = text.trim();
    if (this.stopped || this.dropping || !t) return;
    this.clearStall();
    if (this.boundary) {
      this.committed = this.shown;
      this.boundary = false;
    }
    const shown = joinText(this.committed, dropOverlap(this.committed, t));
    this.shown = shown;
    this.ensureOpen();
    if (shown !== this.sent) {
      this.sent = shown;
      this.sink.segmentText({ ref: this.ref!, text: shown });
    }
  }

  final(text: string, languageCode?: string): void {
    if (this.stopped) return;
    const stalled = this.stalled;
    this.stalled = '';
    let t = text.trim();
    if (stalled && !this.dropping) {
      const cut = cutPrefix(t, stalled);
      // A late final for a stretch already closed: nothing of it is left, so the open segment (another stretch) stays as it is.
      if (cut === '') return;
      if (cut !== null) t = cut;
    }
    this.clearStall();
    if (this.dropping) {
      this.endDropping();
      this.resetText();
      return;
    }
    if (!t) {
      if (this.ref !== null) this.emitTakeBack();
      this.resetText();
      return;
    }
    this.ensureOpen();
    const language = this.detected ? appLanguageOf(languageCode) : null;
    this.sink.segmentText({ ref: this.ref!, text: t, ...(language ? { language } : {}) });
    this.closeSegment();
  }

  /**
   * The server heard speech begin. It ends a take-back's dropping: the server says it in order with its
   * transcriptions, so a cancelled press's late interims and final come before it.
   */
  activityStarted(): void {
    if (this.stopped) return;
    this.clearStall();
    this.endDropping();
  }

  activityEnded(): void {
    if (this.stopped) return;
    this.boundary = true;
    this.clearStall();
    this.cancelStall = this.clock.setTimeout(() => {
      this.cancelStall = null;
      if (this.ref === null) return;
      this.stalled = this.shown;
      this.closeSegment();
    }, FINAL_STALL_MS);
  }

  /** A cancelled press: its segment taken back, and what follows dropped until its final or the next speech, or for `FINAL_STALL_MS` when neither comes. */
  takeBack(): void {
    if (this.stopped) return;
    this.clearStall();
    if (this.ref !== null) this.emitTakeBack();
    this.resetText();
    this.endDropping();
    this.dropping = true;
    this.cancelDropping = this.clock.setTimeout(() => {
      this.cancelDropping = null;
      this.dropping = false;
    }, FINAL_STALL_MS);
  }

  abandon(): void {
    if (this.stopped) return;
    this.clearStall();
    if (this.ref !== null) this.closeSegment();
    this.resetText();
    this.endDropping();
  }

  stop(): void {
    this.stopped = true;
    this.clearStall();
    this.endDropping();
  }

  private ensureOpen(): void {
    if (this.ref !== null) return;
    this.ref = this.refs.next++;
    this.sink.segmentOpened({ ref: this.ref, side: 'source' });
  }

  private emitTakeBack(): void {
    this.sink.segmentText({ ref: this.ref!, text: '', heard: { pieces: [], stableLen: 0 } });
    this.closeSegment();
  }

  private closeSegment(): void {
    const ref = this.ref!;
    this.ref = null;
    this.resetText();
    this.sink.segmentClosed({ ref });
  }

  private resetText(): void {
    this.committed = '';
    this.shown = '';
    this.sent = '';
    this.boundary = false;
  }

  private clearStall(): void {
    this.cancelStall?.();
    this.cancelStall = null;
  }

  private endDropping(): void {
    this.dropping = false;
    this.cancelDropping?.();
    this.cancelDropping = null;
  }
}
