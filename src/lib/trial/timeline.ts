/**
 * A try's trace as one timeline: what was said, where it was cut, and who had it until it was heard. Times are ms from
 * the recording's first sample. Nothing here knows a service by name, and nothing is drawn that the client cannot see:
 * what one service does unseen is one lane, and a cut it never placed is said to be about there.
 *
 * It is made again and again while a try runs: one pass over the trace, and no list searched from its start.
 */
import { SAMPLE_RATE, type Heard, type Ref, type SpeechPiece, type TextRange } from '../contract/adapter';
import type { LatencyGoverns } from '../run/types';
import { sentenceEnds } from '../segmentation/sentenceEnd';
import { soundSpans, type Span } from './speech';
import type { Recording, Try, TryPlan } from './types';

export type LaneId = 'speech' | 'understand' | 'recognise' | 'translate' | 'service' | 'polish' | 'queue' | 'wait' | 'voice' | 'heard' | 'shown' | 'source-text' | 'target-text';

export interface Block {
  lane: LaneId;
  fromMs: number;
  toMs: number;
  /** Its row (`Row.ref`); absent for sound that belongs to none. */
  row?: Ref;
  source?: string;
  target?: string;
  /** `cut-wait`: until the service decided the sentence was over. `before-voice`, `before-playing`: the two queues. */
  part?: 'cut-wait' | 'before-voice' | 'before-playing';
  /** The kind of setting that changes it, when the try's line-up had one. */
  governs?: LatencyGoverns;
  /** When the first words of its translation came; for text that arrives, the arrival. */
  tickMs?: number;
  /** In the heard lane: the user's own voice, which push-to-translate sends between the holds. Not translated sound. */
  original?: true;
}

export interface Cut {
  atMs: number;
  /** Nobody said where it was: the last sound before it was known. */
  about: boolean;
  /** `release`: the user let go here. */
  kind: 'service' | 'release';
  row: Ref;
  /** The original does not end a sentence, and the user went on within a second. */
  midSentence: boolean;
}

/** A source segment and its translations; or a translation nothing was paired with. */
export interface Row {
  /** The source segment's, else the translation's. */
  ref: Ref;
  source: string;
  target: string;
  /** Null: not known, or not yet. */
  spokenFromMs: number | null;
  spokenToMs: number | null;
  /** Where its original was is estimated. */
  about: boolean;
  /** With the translation as text only: when it was shown. */
  heardFromMs: number | null;
  heardToMs: number | null;
}

export interface Timeline {
  /** `stream`: the service never cuts. */
  kind: 'cut' | 'stream';
  /** Top to bottom. */
  lanes: readonly LaneId[];
  blocks: readonly Block[];
  cuts: readonly Cut[];
  /** When the key was held; empty in a try that ran by itself. */
  held: readonly Span[];
  /** Where sound of the user's reached the service so far: with a key, what was said while it was held. */
  speech: readonly Span[];
  lengthMs: number;
  rows: readonly Row[];
}

/** A shorter wait is not drawn, and sounds or arrivals closer than this are one. */
const MIN_BLOCK_MS = 100;
/** Speech this soon after a cut inside a sentence goes on with it. */
const GOES_ON_MS = 1000;
/** Words are not placed to the frame: less than this left of the sound a cut falls in is the end of its last word. */
const WORD_END_MS = 200;

// ---- Sound ----

const known = new WeakMap<ArrayBufferLike, { length: number; spans: readonly Span[] }>();

/** `soundSpans`, kept while the samples are the same: a recording under way is a new view of one buffer on each call. */
function spansOf(pcm: Int16Array): readonly Span[] {
  const hit = known.get(pcm.buffer);
  if (hit?.length === pcm.length) return hit.spans;
  const spans = soundSpans(pcm);
  known.set(pcm.buffer, { length: pcm.length, spans });
  return spans;
}

/** What two ascending lists of spans share. */
export function sharedSpans(a: readonly Span[], b: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const startMs = Math.max(a[i].startMs, b[j].startMs);
    const endMs = Math.min(a[i].endMs, b[j].endMs);
    if (endMs > startMs) out.push({ startMs, endMs });
    if (a[i].endMs < b[j].endMs) i++;
    else j++;
  }
  return out;
}

/** How many of the ascending `spans` start before `ms`. */
function startedBefore(spans: readonly Span[], ms: number): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].startMs < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Where the last sound before `ms` ended; `ms` itself inside one. */
function lastSoundBefore(speech: readonly Span[], ms: number): number | null {
  const n = startedBefore(speech, ms);
  return n === 0 ? null : Math.min(speech[n - 1].endMs, ms);
}

/** Where sound goes on after `ms`; `ms` itself inside one, but for the end of a word. */
function nextSoundAfter(speech: readonly Span[], ms: number): number | null {
  const n = startedBefore(speech, ms);
  if (n > 0 && speech[n - 1].endMs - ms >= WORD_END_MS) return ms;
  return speech[n]?.startMs ?? null;
}

// ---- The trace, by row ----

interface Source {
  ref: Ref;
  origin?: string;
  text: string;
  heard?: Heard;
  openedMs: number;
  closedMs: number | null;
}

interface Translation {
  ref: Ref;
  origin?: string;
  text: string;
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

interface Arrival { side: 'source' | 'translation'; ref: Ref; atMs: number; text: string }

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

function read(t: Try): Reading {
  const out: Reading = { sources: new Map(), translations: new Map(), order: [], pieces: [], arrivals: [], voiceFailed: false };
  const sounds = new Map<Ref, number>();
  const endPolish = (tr: Translation, atMs: number) => {
    if (tr.polishing !== null) tr.polished.push({ startMs: tr.polishing, endMs: atMs });
    tr.polishing = null;
  };
  for (const e of t.trace) {
    if (e.leg !== t.side) continue;
    const atMs = e.at - t.startedAt;
    switch (e.kind) {
      case 'segmentOpened': {
        const { ref, side, origin } = e.payload;
        out.order.push(ref);
        if (side === 'source') out.sources.set(ref, { ref, origin, text: '', openedMs: atMs, closedMs: null });
        else out.translations.set(ref, { ref, origin, text: '', stableLen: 0, closed: false, firstMs: null, lastMs: null, polishing: null, polished: [], soundMs: null });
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
interface Work {
  row: Row;
  source: Source | null;
  translations: Translation[];
  /** When the cut that ended it was first known: its close or, where the cut is estimated, what came of it before. */
  cutKnownMs: number | null;
}

const first = (times: (number | null)[]): number | null => times.reduce((a, b) => (a === null ? b : b === null ? a : Math.min(a, b)), null);
const last = (times: (number | null)[]): number | null => times.reduce((a, b) => (a === null ? b : b === null ? a : Math.max(a, b)), null);

/** The rows in the order their first segment opened, and the row of each segment. */
function pair({ sources, translations, order }: Reading): { rows: Work[]; byRef: Map<Ref, Work> } {
  const works = new Map<Ref, Work>();
  const byRef = new Map<Ref, Work>();
  const byOrigin = new Map<string, Work>();
  const nameless: Work[] = [];
  const make = (ref: Ref, source: Source | null): Work => {
    const work: Work = {
      row: { ref, source: source?.text ?? '', target: '', spokenFromMs: null, spokenToMs: null, about: false, heardFromMs: null, heardToMs: null },
      source, translations: [], cutKnownMs: source?.closedMs ?? null,
    };
    works.set(ref, work);
    byRef.set(ref, work);
    return work;
  };
  for (const source of sources.values()) {
    // Taken back: what a cancelled press had shown.
    if (source.heard && source.text === '') continue;
    const work = make(source.ref, source);
    if (source.origin === undefined) nameless.push(work);
    else if (!byOrigin.has(source.origin)) byOrigin.set(source.origin, work);
  }
  let next = 0;
  for (const tr of translations.values()) {
    const work = (tr.origin === undefined ? nameless[next++] : byOrigin.get(tr.origin)) ?? make(tr.ref, null);
    work.translations.push(tr);
    byRef.set(tr.ref, work);
  }
  const rows = order.flatMap((ref) => works.get(ref) ?? []).filter(({ row, source, translations: trs }) =>
    // A segment that closed without a word, or has none yet, is no row by itself. An open source is: its words come.
    row.source.trim() !== '' || (source !== null && source.closedMs === null) || trs.some((tr) => tr.text.trim() !== '' || tr.soundMs !== null));
  for (const { row, translations: trs } of rows) row.target = trs.map((tr) => tr.text).join(' ').trim();
  return { rows, byRef };
}

// ---- Where each row was said, and the cuts ----

/** Where the words of a source were heard, in the recording; null unless the last of them was placed. */
function placed(source: Source, t: Try): { fromMs: number; toMs: number; whole: boolean } | null {
  const pieces = source.heard?.pieces ?? [];
  if (pieces.length === 0) return null;
  const end = pieces[pieces.length - 1];
  const position = (at: number) => Math.max(0, at - t.startedAt + t.chunkMs);
  // A mark after the last word may come without a place.
  return { fromMs: position(pieces[0].startAt), toMs: position(end.endAt), whole: !/[\p{L}\p{N}]/u.test(source.text.slice(end.at + end.len)) };
}

function placeRows(rows: readonly Work[], speech: readonly Span[], t: Try): void {
  let cutMs = 0;
  for (const work of rows) {
    const { row, source, translations } = work;
    if (!source) continue;
    const exact = placed(source, t);
    if (exact) row.spokenFromMs = exact.fromMs;
    if (source.closedMs === null) continue;
    if (exact?.whole) {
      row.spokenToMs = exact.toMs;
    } else {
      // A service that answers a turn may close the original with the end of the answer: whatever it made of the words came after them.
      const byMs = first([source.closedMs, ...translations.flatMap((tr) => [tr.firstMs, tr.soundMs])])!;
      // Words that were placed were said, whatever came early.
      const toMs = last([lastSoundBefore(speech, byMs), exact?.toMs ?? null]);
      // No sound since the cut before: nothing tells which words these are.
      if (toMs === null || toMs <= cutMs) continue;
      work.cutKnownMs = byMs;
      row.about = true;
      row.spokenToMs = toMs;
      if (!exact) {
        const fromMs = nextSoundAfter(speech, cutMs);
        row.spokenFromMs = fromMs !== null && fromMs < toMs ? fromMs : null;
      }
    }
    cutMs = Math.max(cutMs, row.spokenToMs);
  }
}

/** The hold a row was said in: the last that began before its end or, while that is unknown, before its first sound. */
function holdOf({ row }: Work, held: readonly Span[], speech: readonly Span[], cutMs: number): number {
  if (row.spokenToMs !== null) return startedBefore(held, row.spokenToMs) - 1;
  const fromMs = row.spokenFromMs ?? nextSoundAfter(speech, cutMs);
  return fromMs === null ? -1 : startedBefore(held, fromMs + 1) - 1;
}

/** The cuts in order, and the rows that end because the user let go. */
function cutsOf(rows: readonly Work[], speech: readonly Span[], held: readonly Span[], releasedBy: number): { cuts: Cut[]; released: Set<Work> } {
  const released = new Set<Work>();
  const cuts: Cut[] = [];
  const cut = ({ row }: Work, atMs: number, kind: Cut['kind'], about: boolean) => {
    const text = row.source.trim();
    const ends = sentenceEnds(text);
    const next = nextSoundAfter(speech, atMs);
    cuts.push({ atMs, about, kind, row: row.ref, midSentence: text !== '' && ends[ends.length - 1] !== text.length && next !== null && next - atMs < GOES_ON_MS });
  };
  const lastIn = new Map<number, Work>();
  let cutMs = 0;
  for (const work of rows) {
    if (!work.source) continue;
    // One that closed without a place is not a hold's; one that is open may yet be.
    if (held.length > 0 && (work.row.spokenToMs !== null || work.source.closedMs === null)) {
      const hold = holdOf(work, held, speech, cutMs);
      if (hold >= 0) lastIn.set(hold, work);
    }
    cutMs = Math.max(cutMs, work.row.spokenToMs ?? 0);
  }
  for (const [hold, work] of lastIn) {
    const { endMs } = held[hold];
    if (endMs > releasedBy) continue;
    cut(work, endMs, 'release', false);
    if (work.source!.closedMs === null || work.source!.closedMs >= endMs) released.add(work);
  }
  for (const work of rows) {
    if (work.row.spokenToMs !== null && !released.has(work)) cut(work, work.row.spokenToMs, 'service', work.row.about);
  }
  return { cuts: cuts.sort((a, b) => a.atMs - b.atMs), released };
}

// ---- Sound that was heard ----

interface Sound extends Span {
  work?: Work;
  /** When the first of it came. */
  arrivedMs: number;
}

/** The clips as they were heard: those of one piece that follow each other are one sound, which waited as its first did. */
function soundsOf(t: Try, byRef: ReadonlyMap<Ref, Work>, pieces: readonly SpeechPiece[]): Sound[] {
  const starts = new Map<Ref, number[]>();
  for (const { ref, firstAudioAt } of pieces) {
    if (firstAudioAt === undefined) continue;
    const list = starts.get(ref);
    if (list) list.push(firstAudioAt);
    else starts.set(ref, [firstAudioAt]);
  }
  /** Per row, how many of its pieces have begun to sound: clips and pieces of one row both come in order. */
  const begun = new Map<Ref, number>();
  const out: Sound[] = [];
  let before: { ref: Ref | undefined; piece: number } | null = null;
  for (const clip of [...t.heard].sort((a, b) => a.startAt - b.startAt)) {
    const ref = clip.leg === t.side ? clip.ref : undefined;
    let piece = ref === undefined ? 0 : begun.get(ref) ?? 0;
    const own = ref === undefined ? [] : starts.get(ref) ?? [];
    while (piece < own.length && own[piece] <= clip.arrivedAt) piece++;
    if (ref !== undefined) begun.set(ref, piece);
    const startMs = clip.startAt - t.startedAt;
    const endMs = clip.endAt - t.startedAt;
    const open = out[out.length - 1];
    if (open && before && before.ref === ref && before.piece === piece && startMs - open.endMs < MIN_BLOCK_MS) open.endMs = Math.max(open.endMs, endMs);
    else out.push({ startMs, endMs, arrivedMs: clip.arrivedAt - t.startedAt, work: ref === undefined ? undefined : byRef.get(ref) });
    before = { ref, piece };
  }
  return out;
}

/** The user's own voice between the holds, as push-to-translate sent it. Gone once the try's sound was let go. */
function originalsOf(t: Try): Block[] {
  const out: Block[] = [];
  for (const { feed, atMs, pcm } of t.played ?? []) {
    if (feed !== 'passthrough') continue;
    const fromMs = atMs - t.startedAt;
    const toMs = fromMs + (pcm.length * 1000) / SAMPLE_RATE;
    const open = out[out.length - 1];
    if (open && fromMs - open.toMs < MIN_BLOCK_MS) open.toMs = Math.max(open.toMs, toMs);
    else out.push({ lane: 'heard', fromMs, toMs, original: true });
  }
  return out;
}

// ---- Lanes ----

function lanesOf({ stages, here, speaks, streams, polish }: TryPlan, o: { waited: boolean; shown: boolean }): LaneId[] {
  if (streams) return speaks ? ['speech', 'source-text', 'target-text', 'heard'] : ['speech', 'source-text', 'shown'];
  const apart = stages.transcription !== stages.translation || (here.transcription && here.translation);
  const service = !apart && speaks && stages.speech === stages.translation;
  const lanes: LaneId[] = ['speech', ...(service ? ['service'] as const : apart ? ['recognise', 'translate'] as const : ['understand'] as const)];
  if (polish) lanes.push('polish');
  if (!speaks) return [...lanes, 'shown'];
  if (!service) lanes.push(...(o.waited ? ['wait'] as const : []), 'voice');
  lanes.push('queue');
  // The voice failed: what was written and never heard is seen there.
  if (o.shown) lanes.push('shown');
  return [...lanes, 'heard'];
}

type Facts = Pick<Block, 'row' | 'source' | 'target'>;
const factsOf = ({ row }: Work): Facts => ({ row: row.ref, source: row.source, target: row.target });

export function buildTimeline(t: Try, recording: Recording): Timeline {
  const { plan, ranMs } = t;
  const said = [{ startMs: 0, endMs: ranMs }];
  const manual = t.side === 'speaker' && plan.turnMode !== 'auto';
  const held = manual ? sharedSpans(recording.presses.map((p) => ({ startMs: p.downMs, endMs: p.upMs })), said) : [];
  const speech = sharedSpans(spansOf(recording.pcm), manual ? held : said);

  const reading = read(t);
  const { rows, byRef } = pair(reading);
  const blocks: Block[] = [];
  const governs = (kind: LatencyGoverns): Pick<Block, 'governs'> => (plan.tunes.includes(kind) ? { governs: kind } : {});
  const wait = (lane: LaneId, fromMs: number, toMs: number, facts: Facts, more: Omit<Block, 'lane' | 'fromMs' | 'toMs'> = {}) => {
    if (toMs - fromMs >= MIN_BLOCK_MS) blocks.push({ lane, fromMs, toMs, ...facts, ...more });
  };

  const sounds = plan.speaks ? soundsOf(t, byRef, reading.pieces) : [];
  for (const { work, startMs, endMs } of sounds) {
    if (!work) continue;
    work.row.heardFromMs = first([work.row.heardFromMs, startMs]);
    work.row.heardToMs = last([work.row.heardToMs, endMs]);
  }
  if (!plan.speaks) {
    for (const { row, translations } of rows) {
      row.heardFromMs = first(translations.map((tr) => tr.firstMs));
      row.heardToMs = row.heardFromMs === null ? null : last(translations.map((tr) => tr.lastMs));
    }
  }

  let cuts: Cut[] = [];
  if (plan.streams) {
    blocks.push(...arrivalBlocks(reading.arrivals, byRef, plan.speaks));
  } else {
    placeRows(rows, speech, t);
    // A key that is still down is held up to now in the recording so far, which may be a chunk ahead of the try.
    const found = cutsOf(rows, speech, held, ranMs - t.chunkMs);
    cuts = found.cuts;
    for (const work of rows) textBlocks(work, found.released.has(work));
    for (const piece of reading.pieces) pieceBlocks(piece);
  }

  function textBlocks(work: Work, released: boolean): void {
    const { row, source, translations } = work;
    const facts = factsOf(work);
    const closedMs = source?.closedMs ?? null;
    const spokenMs = row.spokenToMs;
    const firstMs = first(translations.map((tr) => tr.firstMs));
    const doneMs = last(translations.map((tr) => tr.lastMs));
    const cutWait = { part: 'cut-wait' as const, ...(released ? {} : governs('cut')) };
    if (spokenMs !== null && closedMs !== null) {
      wait('recognise', spokenMs, closedMs, facts, cutWait);
      for (const [lane, endMs] of [['understand', doneMs], ['service', first(translations.map((tr) => tr.soundMs))]] as const) {
        // Until its work is seen to be done, only the wait for the cut is known.
        const toMs = endMs ?? closedMs;
        if (toMs - spokenMs < MIN_BLOCK_MS) continue;
        let midMs = Math.min(toMs, Math.max(spokenMs, work.cutKnownMs ?? closedMs));
        if (midMs - spokenMs < MIN_BLOCK_MS) midMs = spokenMs;
        else if (toMs - midMs < MIN_BLOCK_MS) midMs = toMs;
        const tick = (fromMs: number, untilMs: number): Pick<Block, 'tickMs'> =>
          (lane === 'service' && firstMs !== null && fromMs <= firstMs && (firstMs < untilMs || (firstMs === untilMs && untilMs === toMs)) ? { tickMs: firstMs } : {});
        wait(lane, spokenMs, midMs, facts, { ...cutWait, ...tick(spokenMs, midMs) });
        wait(lane, midMs, toMs, facts, { ...governs('translate'), ...tick(midMs, toMs) });
      }
    }
    if (closedMs !== null && doneMs !== null) wait('translate', closedMs, doneMs, facts, governs('translate'));
    for (const tr of translations) {
      for (const { startMs, endMs } of tr.polished) wait('polish', startMs, endMs, facts);
      if (tr.polishing !== null) wait('polish', tr.polishing, ranMs, facts);
    }
    if (firstMs === null || doneMs === null) return;
    const silent = plan.speaks && row.heardFromMs === null && translations.every((tr) => tr.closed && tr.soundMs === null);
    if (!plan.speaks || silent) blocks.push({ lane: 'shown', fromMs: firstMs, toMs: Math.max(firstMs, doneMs), ...facts, tickMs: firstMs });
  }

  function pieceBlocks({ ref, range, ...at }: SpeechPiece): void {
    const work = byRef.get(ref);
    const facts: Facts = work ? { ...factsOf(work), ...(range ? { target: textIn(reading.translations.get(ref)?.text ?? '', range) } : {}) } : {};
    const [receivedMs, freeMs, completeMs] = [at.receivedAt, at.freeAt, at.completeAt].map((ms) => ms - t.startedAt);
    const soundMs = at.firstAudioAt === undefined ? null : at.firstAudioAt - t.startedAt;
    let askedMs = freeMs;
    if (completeMs < freeMs) {
      // It gathers the sentence first, then waits for the engine.
      wait('wait', receivedMs, completeMs, facts, governs('wait'));
      wait('queue', completeMs, freeMs, facts, { part: 'before-voice' });
    } else {
      askedMs = Math.min(completeMs, soundMs ?? completeMs);
      wait('queue', receivedMs, freeMs, facts, { part: 'before-voice' });
      wait('wait', freeMs, askedMs, facts, governs('wait'));
    }
    if (soundMs !== null) wait('voice', askedMs, soundMs, facts);
  }

  for (const { work, startMs, endMs, arrivedMs } of sounds) {
    const facts = work ? factsOf(work) : {};
    wait('queue', arrivedMs, startMs, facts, { part: 'before-playing', ...governs('speed') });
    blocks.push({ lane: 'heard', fromMs: startMs, toMs: endMs, ...facts });
  }
  if (plan.speaks) blocks.push(...originalsOf(t));

  const lanes = lanesOf(plan, { waited: blocks.some((b) => b.lane === 'wait'), shown: reading.voiceFailed });
  const drawn = blocks.filter((b) => lanes.includes(b.lane)).sort((a, b) => a.fromMs - b.fromMs);
  return {
    kind: plan.streams ? 'stream' : 'cut',
    lanes,
    blocks: drawn,
    cuts,
    held,
    speech,
    lengthMs: drawn.reduce((ms, b) => Math.max(ms, b.toMs), Math.max(ranMs, (recording.pcm.length * 1000) / SAMPLE_RATE)),
    rows: rows.map(({ row }) => row),
  };
}

const textIn = (text: string, [from, to]: TextRange): string => text.slice(from, to).trim();

/** What a service that never cuts wrote, as it came: each a tick with its words, those that came together one. */
function arrivalBlocks(arrivals: readonly Arrival[], byRef: ReadonlyMap<Ref, Work>, speaks: boolean): Block[] {
  const out: Block[] = [];
  const open: Partial<Record<Arrival['side'], { block: Block; ref: Ref }>> = {};
  for (const { side, ref, atMs, text } of arrivals) {
    const key = side === 'source' ? 'source' : 'target';
    const now = open[side];
    if (now?.ref === ref && atMs - now.block.fromMs < MIN_BLOCK_MS) {
      now.block[key] += text;
      continue;
    }
    const row = byRef.get(ref)?.row.ref;
    const block: Block = {
      lane: side === 'source' ? 'source-text' : speaks ? 'target-text' : 'shown',
      fromMs: atMs, toMs: atMs, tickMs: atMs, [key]: text, ...(row === undefined ? {} : { row }),
    };
    open[side] = { block, ref };
    out.push(block);
  }
  return out;
}
