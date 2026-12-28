/**
 * L1 — one per leg. Folds the adapter's event stream into immutable
 * segments: identity, time, the growth trace, audio attached by ref, notices.
 * Knows nothing about the other leg.
 */
import type { Heard, SegmentTiming, TextRange } from '../contract/adapter';
import type { Clock } from '../contract/clock';
import type { AdapterEvent } from '../contract/events';
import { CLIENT_DIAGNOSTICS } from '../diagnostics/clientDiagnostics';
import { describeCause } from '../diagnostics/describeCause';
import { redact } from '../diagnostics/redact';
import { countSkeleton, offsetAfterSkeleton } from '../segmentation/sealCursor';
import { baseLang } from '../segmentation/sentenceEnd';
import { fillIn, type Punctuator } from './fillIn';
import { reanchorRanges } from './reanchor';
import { EMPTY_PCM } from './types';
import type { Languages, Leg, LegName, Mark, Notice, NoticeInput, Segment, Speech } from './types';

/** Writes closer together than this collapse into one mark. It is the
 *  smallest pause a user can configure (`MIN_SEGMENT_PAUSE_MS`), so no cut
 *  a setting could ask for is lost to compaction. */
export const MARK_COMPACT_MS = 100;

/** A `degraded` notice repeating its code within this window is dropped, as the Logs panel throttles per key. */
export const DEGRADED_DEDUPE_MS = 5_000;

export interface ConversationDiagnostic {
  code: 'contract_violation' | 'range_out_of_text' | 'listener_threw';
  message: string;
}

export interface Retention {
  /** Off: pcm is dropped on arrival; the row keeps its range and loses replay. */
  keepPcm: boolean;
  /** Above this many bytes of pcm across the leg, the oldest pcm is dropped. */
  maxPcmBytes: number;
}

export const DEFAULT_RETENTION: Retention = { keepPcm: true, maxPcmBytes: 64 * 1024 * 1024 };

export interface ConversationOptions {
  leg: LegName;
  session: string;
  languages: Languages;
  clock: Clock;
  onDiagnostic?: (d: ConversationDiagnostic) => void;
  /** Punctuation fill-in for segments that close without a sentence end. */
  punctuate?: Punctuator;
  retention?: Retention;
}

export class Conversation {
  private segments: Segment[] = [];
  private notices: Notice[] = [];
  private readonly indexByRef = new Map<number, number>();
  /** Audio that arrived before its segment opened. */
  private readonly pending = new Map<number, Speech[]>();
  /** A segment whose text fill-in replaced: the adapter's own text, which a late `speechRanges` or `audio` range is measured against. Deleted when the adapter sends text again. */
  private readonly unfilled = new Map<number, string>();
  /** Per ref, the speech entries `clear()` dropped: an adapter counts `speechRanges` indices from its first `audio`, L1 (and the clip keys, `playback.clear()`) from the clear (choice 1). */
  private readonly clearedEntries = new Map<number, number>();
  private counter = 0;
  private noticeCounter = 0;
  private version = 0;
  private snapshotVersion = -1;
  private cached: Leg | null = null;
  private readonly listeners = new Set<() => void>();
  private depth = 0;
  private dirty = false;
  private pcmBytes = 0;
  private readonly inflight = new Set<Promise<void>>();
  private retention: Retention;
  private readonly lastDegradedAt = new Map<string, number>();
  /** Index of the oldest segment that may still hold pcm; `afterAudio` scans from here, not 0. */
  private trimCursor = 0;

  constructor(private readonly opts: ConversationOptions) { this.retention = opts.retention ?? DEFAULT_RETENTION; }

  apply(event: AdapterEvent): void {
    this.batch(() => this.dispatch(event));
  }

  /** The number a ref's adapter gives the speech entry L1 holds at `index`: it counts from its first `audio`, L1 from the last clear. */
  adapterIndex(ref: number, index: number): number {
    return index + (this.clearedEntries.get(ref) ?? 0);
  }

  /** Applies an audio event and returns its speech entry index (L1's clip identity). */
  applyAudio(event: Extract<AdapterEvent, { kind: 'audio' }>): number | undefined {
    return this.recordAudio(event, event.payload.pcm);
  }

  /**
   * Review before speaking: applies an audio event with its pcm withheld —
   * range and voice kept, clip identity intact — returning the entry's index
   * for `restoreSpeechPcm` once the speech is approved.
   */
  applyWithheld(event: Extract<AdapterEvent, { kind: 'audio' }>): number | undefined {
    return this.recordAudio(event, EMPTY_PCM);
  }

  private recordAudio(event: Extract<AdapterEvent, { kind: 'audio' }>, pcm: Int16Array): number | undefined {
    let index: number | undefined;
    this.batch(() => {
      const { ref, range, voice } = event.payload;
      index = this.audio(ref, range, pcm, voice);
    });
    return index;
  }

  /** Puts the pcm back on a speech entry `applyWithheld` recorded, once approved (review before speaking). */
  restoreSpeechPcm(ref: number, index: number, pcm: Int16Array): void {
    if (!this.retention.keepPcm || pcm.length === 0) return;
    this.batch(() => {
      const i = this.indexByRef.get(ref);
      const list = i === undefined ? this.pending.get(ref) : this.segments[i].speech;
      const entry = list?.[index];
      if (!list || !entry || entry.pcm.length > 0) return;
      const speech = list.map((s, k) => (k === index ? { ...s, pcm } : s));
      this.pcmBytes += pcm.byteLength;
      if (i === undefined) {
        this.pending.set(ref, speech);
        this.afterAudio();
        return;
      }
      const seg = this.segments[i];
      this.replace(i, { ...seg, speech });
      if (i < this.trimCursor) this.trimCursor = i;
      this.afterAudio();
    });
  }

  private dispatch(event: AdapterEvent): void {
    switch (event.kind) {
      case 'segmentOpened': return this.open(event.payload.ref, event.payload.side, event.payload.origin, event.payload.person);
      case 'segmentText': return this.text(event.payload.ref, event.payload.text, event.payload.timing, event.payload.language, event.payload.person, event.payload.heard, event.payload);
      case 'segmentClosed': return this.close(event.payload.ref, event.payload.origin);
      case 'audio': this.audio(event.payload.ref, event.payload.range, event.payload.pcm, event.payload.voice); return;
      case 'speechRanges': return this.ranges(event.payload.ref, event.payload.ranges);
      case 'failed': {
        const params = event.payload.params ?? event.payload.giveUp?.params;
        this.addNotice({ severity: 'error', message: event.payload.message, code: event.payload.code ?? 'leg_failed', ...(params ? { params } : {}) });
        this.finalizeAll();
        return;
      }
      case 'degraded': {
        const { code, message, params } = event.payload;
        if (!this.admitDegraded(code)) return;
        return this.addNotice({ severity: CLIENT_DIAGNOSTICS[code]?.severity ?? 'warning', message, code, ...(params ? { params } : {}) });
      }
      case 'closed': return this.finalizeAll();
      default: return;
    }
  }

  /** False when a degradation with this code was recorded within `DEGRADED_DEDUPE_MS`; otherwise notes it. */
  private admitDegraded(code: string): boolean {
    const now = this.opts.clock.now();
    const last = this.lastDegradedAt.get(code);
    if (last !== undefined && now - last < DEGRADED_DEDUPE_MS) return false;
    this.lastDegradedAt.set(code, now);
    return true;
  }

  /** Every open segment becomes final. Idempotent. */
  finalizeAll(): void {
    this.batch(() => {
      this.segments.forEach((seg, i) => { if (!seg.final) this.markFinal(i); });
      for (const list of this.pending.values()) for (const s of list) this.pcmBytes -= s.pcm.byteLength;
      this.pending.clear();
    });
  }

  /** Records a notice from outside the adapter's stream: the runner's (a source ended, a lease ended). */
  notice(input: NoticeInput): void {
    this.batch(() => this.addNotice(input));
  }

  /** A degradation from outside the adapter's stream (a source's): a warning unless said, throttled per code like `degraded`. */
  degraded(code: string, message: string, extra: { params?: Record<string, string | number>; severity?: 'warning' | 'info'; lifetime?: 'transient' } = {}): void {
    if (!this.admitDegraded(code)) return;
    this.batch(() => this.addNotice({ severity: extra.severity ?? 'warning', message, code, params: extra.params, lifetime: extra.lifetime }));
  }

  /**
   * Applies a retention policy now (`keepReplayAudio` takes effect
   * immediately): off drops every pcm held, ranges kept; a lower ceiling trims
   * the oldest.
   */
  setRetention(retention: Retention): void {
    this.batch(() => {
      this.retention = retention;
      if (retention.keepPcm) {
        this.afterAudio();
        return;
      }
      this.segments.forEach((seg, i) => {
        if (!seg.speech.some((s) => s.pcm.length > 0)) return;
        this.replace(i, { ...seg, speech: seg.speech.map((s) => (s.pcm.length > 0 ? { ...s, pcm: EMPTY_PCM } : s)) });
      });
      for (const [ref, list] of this.pending) this.pending.set(ref, list.map((s) => ({ ...s, pcm: EMPTY_PCM })));
      this.pcmBytes = 0;
    });
  }

  /** Drops every closed segment, every notice and all pcm; segments still open stay open with empty text. */
  clear(): void {
    this.batch(() => {
      // Every entry dropped here, closed segments' too: a closed segment's speech can keep arriving after a clear, into `pending`.
      const dropped = (ref: number, n: number) => { if (n > 0) this.clearedEntries.set(ref, (this.clearedEntries.get(ref) ?? 0) + n); };
      for (const seg of this.segments) dropped(seg.ref, seg.speech.length);
      for (const [ref, list] of this.pending) dropped(ref, list.length);
      const kept = this.segments.filter((s) => !s.final)
        .map(({ polishing: _polishing, polishedFrom: _polishedFrom, ...s }) => ({ ...s, text: '', marks: [], speech: [], timing: undefined, heard: undefined }));
      this.segments = kept;
      this.notices = [];
      this.indexByRef.clear();
      kept.forEach((s, i) => this.indexByRef.set(s.ref, i));
      this.pending.clear();
      this.unfilled.clear();
      this.pcmBytes = 0;
      this.trimCursor = 0;
      this.lastDegradedAt.clear();
      this.touch();
    });
  }

  snapshot(): Leg {
    if (this.cached && this.snapshotVersion === this.version) return this.cached;
    this.cached = {
      leg: this.opts.leg,
      session: this.opts.session,
      languages: this.opts.languages,
      segments: [...this.segments],
      notices: [...this.notices],
    };
    this.snapshotVersion = this.version;
    return this.cached;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Resolves once every punctuation fill-in started so far has landed. */
  async settled(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  // ---- events ----

  private open(ref: number, side: Segment['side'], origin?: string, person?: string): void {
    if (this.indexByRef.has(ref)) return this.violation(`ref ${ref} opened twice`);
    const n = ++this.counter;
    const speech = this.pending.get(ref) ?? [];
    this.pending.delete(ref);
    const seg: Segment = {
      id: `${this.opts.session}:${this.opts.leg}:${n}`,
      ref, side, text: '', final: false,
      openedAt: this.opts.clock.now(), marks: [], origin, person, speech,
    };
    this.indexByRef.set(ref, this.segments.length);
    this.segments.push(seg);
    if (speech.length > 0) this.afterAudio();
    this.touch();
  }

  private text(ref: number, text: string, timing?: SegmentTiming, language?: string, person?: string, heard?: Heard,
    polish: { polishing?: boolean; polishedFrom?: string } = {}): void {
    this.unfilled.delete(ref);
    const i = this.indexByRef.get(ref);
    if (i === undefined) return this.violation(`text for ref ${ref} before it opened`);
    const seg = this.segments[i];
    // Polishing is said of an open translation only: once final there is nothing left to polish.
    const polishing = polish.polishing === undefined ? seg.polishing : polish.polishing && !seg.final ? true : undefined;
    const polishedFrom = polish.polishedFrom ?? seg.polishedFrom;
    if (seg.text === text && sameTiming(seg.timing, timing ?? seg.timing) && (language ?? seg.language) === seg.language
      && (person ?? seg.person) === seg.person && sameHeard(seg.heard, heard ?? seg.heard)
      && polishing === seg.polishing && polishedFrom === seg.polishedFrom) return;
    // A timing-, language-, person- or heard-only snapshot is not growth: a mark there
    // would read as the end of a pause to L2's cut.
    const revision = seg.final;
    this.replaceText(i, text, { timing, language, person, heard, polishing, polishedFrom, mark: seg.text !== text });
    if (revision) this.clampRanges(i);
  }

  private close(ref: number, origin?: string): void {
    const i = this.indexByRef.get(ref);
    if (i === undefined) return this.violation(`close for ref ${ref} before it opened`);
    const seg = this.segments[i];
    this.replace(i, { ...seg, origin: origin ?? seg.origin });
    if (!seg.final) this.markFinal(i);
  }

  private audio(ref: number | undefined, range: TextRange | undefined, pcm: Int16Array, voice?: LegName): number | undefined {
    if (ref === undefined) return undefined;
    const i = this.indexByRef.get(ref);
    if (i === undefined) {
      const list = this.pending.get(ref) ?? [];
      list.push({ range, pcm: this.retain(pcm), ...(voice ? { voice } : {}) });
      this.pending.set(ref, list);
      this.afterAudio();
      return list.length - 1;
    }
    const seg = this.segments[i];
    let kept = range;
    // A range beyond the text that has arrived so far is kept as given —
    // the text may still be a snapshot (spec: LocalInference's audio can
    // arrive before its text). It is checked against the text at close and
    // on every later revision, in `clampRanges`.
    if (range && (range[0] < 0 || range[0] > range[1])) {
      this.opts.onDiagnostic?.({ code: 'range_out_of_text', message: `range [${range[0]}, ${range[1]}] is not a valid range` });
      kept = undefined;
    }
    // After fill-in the adapter still measures against the text it sent: re-anchored from that text onto the filled
    // one, as `ranges` does, through the one shared `measure` (Gemini/AST2 follow-up, choice 19).
    kept = this.measure(ref, seg, [kept])[0];
    this.replace(i, { ...seg, speech: [...seg.speech, { range: kept, pcm: this.retain(pcm), ...(voice ? { voice } : {}) }] });
    // A range on an already-closed segment is checked against its settled text right away, as `ranges` does — the same
    // check `clampRanges` repeats on every later revision.
    if (seg.final) this.clampRanges(i);
    // Local speech can still arrive after close, so a segment already
    // retired by the trim cursor (final and drained) is not done for good:
    // pull the cursor back to it so `afterAudio` re-examines it.
    if (i < this.trimCursor) this.trimCursor = i;
    this.afterAudio();
    return seg.speech.length;
  }

  /**
   * Measures ranges against a segment whose text a fill-in replaced: fits each one to the adapter's own
   * (pre-fill-in) text, drops and reports one that reaches past it, then re-anchors what is left onto the settled
   * text — the one rule `ranges()` and `audio()` both need (Gemini/AST2 follow-up, choice 19). With no fill-in in
   * flight `own` is `undefined` and every range comes back unchanged, through `reanchorRanges`' identical-text case.
   */
  private measure(ref: number, seg: Segment, ranges: ReadonlyArray<TextRange | undefined>): Array<TextRange | undefined> {
    const own = this.unfilled.get(ref);
    const fitted = ranges.map((range) => {
      if (!range || own === undefined || range[1] <= own.length) return range;
      this.opts.onDiagnostic?.({ code: 'range_out_of_text', message: `range [${range[0]}, ${range[1]}] outside ${seg.id}'s text of length ${own.length}` });
      return undefined;
    });
    return reanchorRanges(own ?? seg.text, seg.text, fitted);
  }

  /** Ranges an adapter sets on speech it already emitted: measured against the text it last sent, re-anchored onto the text as it stands (choice 1). */
  private ranges(ref: number, all: ReadonlyArray<{ index: number; range: TextRange }>): void {
    const i = this.indexByRef.get(ref);
    // Audio held in `pending` takes them — before its segment opened, or after a clear dropped its closed segment; it moves with its pcm at open.
    const held = i === undefined ? this.pending.get(ref) : undefined;
    if (i === undefined && !held) return; // a ref with neither a segment nor held audio
    const entries = i === undefined ? held! : this.segments[i].speech;
    const where = i === undefined ? `ref ${ref}'s held audio` : this.segments[i].id;
    // The adapter counts from its first audio; L1 from the last clear. An entry the clear dropped is gone with its audio, silently;
    // any other index L1 does not hold (negative, fractional, past the end) or an invalid range is the adapter's bug, and said.
    const offset = this.clearedEntries.get(ref) ?? 0;
    const hits = all.flatMap((g) => {
      if (Number.isInteger(g.index) && g.index >= 0 && g.index < offset) return [];
      const index = g.index - offset;
      const [start, end] = g.range;
      if (Number.isInteger(index) && index >= 0 && index < entries.length && start >= 0 && start <= end) return [{ index, range: g.range }];
      this.opts.onDiagnostic?.({ code: 'range_out_of_text', message: `speech entry ${g.index} of ${where} cannot take range [${start}, ${end}]` });
      return [];
    });
    if (hits.length === 0) return;
    // An entry named twice takes the last range, on both paths.
    if (i === undefined) {
      const list = [...held!];
      for (const h of hits) list[h.index] = { ...list[h.index], range: h.range };
      this.pending.set(ref, list);
      return;
    }
    const seg = this.segments[i];
    const anchored = this.measure(ref, seg, hits.map((h) => h.range));
    const speech = [...seg.speech];
    hits.forEach((h, k) => { speech[h.index] = { ...speech[h.index], range: anchored[k] }; });
    this.replace(i, { ...seg, speech });
    if (seg.final) this.clampRanges(i);
  }

  private addNotice(input: NoticeInput): void {
    // Every notice is shown, exported and auto-saved: worker and provider text
    // is redacted here, once, for every provider (roadmap 1e-2).
    this.notices.push({ id: `${this.opts.session}:${this.opts.leg}:n${++this.noticeCounter}`, at: this.opts.clock.now(), ...input, message: redact(input.message) });
    this.touch();
  }

  // ---- hooks ----

  /** Replaces a segment's text, re-anchoring its speech ranges and extending the growth trace. */
  private replaceText(i: number, text: string, o: {
    timing?: SegmentTiming; language?: string; person?: string; heard?: Heard; mark: boolean;
    /** Stated whole (from `text`): absent clears. Not stated: the segment's stay. */
    polishing?: true; polishedFrom?: string;
  }): void {
    const seg = this.segments[i];
    const ranges = reanchorRanges(seg.text, text, seg.speech.map((s) => s.range));
    const speech = seg.speech.map((s, k) => (ranges[k] === s.range ? s : { ...s, range: ranges[k] }));
    const grew = text.startsWith(seg.text);
    const remapped = grew
      ? seg.marks
      : seg.marks.map((m) => ({ at: m.at, len: Math.min(text.length, offsetAfterSkeleton(text, countSkeleton(seg.text.slice(0, m.len)))) }));
    const marks = o.mark ? pushMark(remapped, this.opts.clock.now(), text.length) : remapped;
    // A stated `heard` is about the new text; the one kept is re-anchored as the marks are when the text was rewritten.
    const heard = o.heard ?? (seg.heard && !grew ? reanchorHeard(seg.text, text, seg.heard) : seg.heard);
    const { polishing: _polishing, polishedFrom: _polishedFrom, ...rest } = seg;
    const polishing = 'polishing' in o ? o.polishing : seg.polishing;
    const polishedFrom = 'polishedFrom' in o ? o.polishedFrom : seg.polishedFrom;
    this.replace(i, {
      ...rest, text, timing: o.timing ?? seg.timing, language: o.language ?? seg.language, person: o.person ?? seg.person, marks, speech,
      ...(heard ? { heard } : {}),
      ...(polishing ? { polishing } : {}),
      ...(polishedFrom !== undefined ? { polishedFrom } : {}),
    });
  }

  /** Marks a segment final, checks its ranges against the now-settled text, and starts punctuation fill-in for it. */
  private markFinal(i: number): void {
    // A segment closed while polished (a stop, a failed leg) is no longer polishing: it keeps the text it has.
    const { polishing: _polishing, ...rest } = this.segments[i];
    const seg = { ...rest, final: true };
    this.replace(i, seg);
    this.clampRanges(i);
    const punctuate = this.opts.punctuate;
    if (!punctuate) return;
    const lang = this.fillInLanguage(seg);
    if (!lang) return;
    const before = seg.text;
    const job: Promise<void> = fillIn(lang, before, punctuate).then((filled) => {
      const j = this.indexByRef.get(seg.ref);
      if (j === undefined || filled === before || this.segments[j].text !== before) return;
      this.unfilled.set(seg.ref, before);
      this.replaceText(j, filled, { mark: false });
      this.clampRanges(j);
    });
    this.inflight.add(job);
    const done = () => { this.inflight.delete(job); };
    job.then(done, done);
  }

  /** Drops a kept range that no longer fits the text, leaving its pcm. Runs at close and on every later revision. */
  private clampRanges(i: number): void {
    const seg = this.segments[i];
    let changed = false;
    const speech = seg.speech.map((s) => {
      if (!s.range || s.range[1] <= seg.text.length) return s;
      this.opts.onDiagnostic?.({ code: 'range_out_of_text', message: `range [${s.range[0]}, ${s.range[1]}] outside ${seg.id}'s text of length ${seg.text.length}` });
      changed = true;
      return { ...s, range: undefined };
    });
    if (changed) this.replace(i, { ...seg, speech });
  }

  /** The detected language wins; otherwise the leg's configured one; `auto` means no fill-in. */
  private fillInLanguage(seg: Segment): string | null {
    const configured = seg.side === 'source' ? this.opts.languages.source : this.opts.languages.target;
    const lang = seg.language ?? configured;
    if (!lang || lang === 'auto') return null;
    return baseLang(lang);
  }

  /** Counts or drops arriving pcm per the retention policy. */
  private retain(pcm: Int16Array): Int16Array {
    if (!this.retention.keepPcm) return EMPTY_PCM;
    this.pcmBytes += pcm.byteLength;
    return pcm;
  }

  /**
   * Drops the oldest pcm until the leg is under its ceiling, scanning from
   * `trimCursor` — the oldest segment that may still hold pcm — not from
   * segment 0. A drained segment is only retired from `trimCursor` once it
   * is also `final`: an open one (LocalInference sends several clips to one
   * open translation segment before it closes) can regain pcm later, so a
   * local scan index walks past it for this call without retiring it.
   */
  private afterAudio(): void {
    const max = this.retention.maxPcmBytes;
    let i = this.trimCursor;
    while (i < this.segments.length && this.pcmBytes > max) {
      const seg = this.segments[i];
      const k = seg.speech.findIndex((s) => s.pcm.length > 0);
      if (k < 0) {
        if (seg.final && i === this.trimCursor) this.trimCursor++;
        i++;
        continue;
      }
      const speech = seg.speech.map((s, j) => (j === k ? { ...s, pcm: EMPTY_PCM } : s));
      this.pcmBytes -= seg.speech[k].pcm.byteLength;
      this.replace(i, { ...seg, speech });
      if (speech.some((s) => s.pcm.length > 0)) continue; // this segment may hold more pcm: stay on it
      if (seg.final && i === this.trimCursor) this.trimCursor++;
      i++;
    }
    // Still over: audio held for refs that have not opened yet, oldest first — its pcm dropped and its entries kept, as
    // a segment's are, so a later `speechRanges` still names them and the clip keys still line up (Doubao states its
    // ranges after its audio: Gemini/AST2 follow-up, choice 6).
    for (const [ref, list] of this.pending) {
      if (this.pcmBytes <= max) break;
      if (!list.some((s) => s.pcm.length > 0)) continue;
      for (const s of list) this.pcmBytes -= s.pcm.byteLength;
      this.pending.set(ref, list.map((s) => ({ ...s, pcm: EMPTY_PCM })));
    }
  }

  // ---- internals ----

  private replace(i: number, next: Segment): void {
    this.segments[i] = next;
    this.touch();
  }

  private touch(): void {
    this.version++;
    if (this.depth > 0) { this.dirty = true; return; }
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        // One subscriber's bug must not reach the adapter's event callback, or the next subscriber.
        this.opts.onDiagnostic?.({ code: 'listener_threw', message: `A conversation subscriber threw: ${describeCause(error)}` });
      }
    }
  }

  /** Runs `fn` and notifies subscribers once at the end, however many changes it made. */
  private batch(fn: () => void): void {
    this.depth++;
    try {
      fn();
    } finally {
      this.depth--;
      if (this.depth === 0 && this.dirty) {
        this.dirty = false;
        this.notify();
      }
    }
  }

  private violation(message: string): void {
    this.opts.onDiagnostic?.({ code: 'contract_violation', message });
  }
}

function pushMark(marks: readonly Mark[], at: number, len: number): Mark[] {
  const last = marks[marks.length - 1];
  if (last && at - last.at < MARK_COMPACT_MS) return [...marks.slice(0, -1), { at, len }];
  return [...marks, { at, len }];
}

function sameHeard(a?: Heard, b?: Heard): boolean {
  if (a === b) return true;
  if (!a || !b || a.stableLen !== b.stableLen || a.pieces.length !== b.pieces.length) return false;
  return a.pieces.every((p, k) => {
    const q = b.pieces[k];
    return p.at === q.at && p.len === q.len && p.startAt === q.startAt && p.endAt === q.endAt;
  });
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** The offset just after the `count`-th letter or digit of `text` (0 for 0; the text's length when it holds fewer). */
function endAfterCount(text: string, count: number): number {
  if (count <= 0) return 0;
  let seen = 0;
  let offset = 0;
  for (const ch of text) {
    offset += ch.length;
    if (LETTER_OR_DIGIT.test(ch) && ++seen === count) return offset;
  }
  return text.length;
}

/**
 * `heard` of `old` carried onto `text` by the count of letters and digits before each offset, as the marks are: an
 * end (a piece's end, `stableLen`) stays just after the same letter, a piece's start moves to the first letter or
 * digit at or after its place, so punctuation or a space added in front of a word is not counted into it.
 */
function reanchorHeard(old: string, text: string, heard: Heard): Heard {
  const end = (offset: number) => Math.min(text.length, endAfterCount(text, countSkeleton(old.slice(0, offset))));
  const start = (offset: number) => {
    const from = endAfterCount(text, countSkeleton(old.slice(0, offset)));
    const m = LETTER_OR_DIGIT.exec(text.slice(from));
    return m ? from + m.index : text.length;
  };
  const pieces = heard.pieces
    .map((p) => { const at = start(p.at); return { ...p, at, len: end(p.at + p.len) - at }; })
    .filter((p) => p.len > 0);
  return { pieces, stableLen: end(heard.stableLen) };
}

function sameTiming(a?: SegmentTiming, b?: SegmentTiming): boolean {
  return a === b || (!!a && !!b && a.startMs === b.startMs && a.endMs === b.endMs);
}
