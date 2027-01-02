/**
 * A try's trace as one timeline: what was said, where it was cut, and who had it until it was heard. Times are ms from
 * the recording's first sample as it was spoken (`msIn`). Nothing here knows a service by name, and nothing is drawn that the client cannot see:
 * what one service does unseen is one lane, and a cut it never placed is said to be about there.
 *
 * It is made again and again while a try runs: one pass over the trace, and no list searched from its start.
 */
import { SAMPLE_RATE, type Ref, type SpeechPiece, type TextRange } from '../contract/adapter';
import type { LatencyGoverns } from '../run/types';
import { sentenceEnds } from '../segmentation/sentenceEnd';
import { first, last, msIn, pairRows, readTrace, type Arrival, type Row, type Source, type Work } from './rows';
import { soundSpans, type Span } from './speech';
import type { Press, Recording, Try, TryPlan } from './types';

export type { Row };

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
  /** Nobody said where it was: the last sound that its words can hold. */
  about: boolean;
  /** `release`: the user let go here. */
  kind: 'service' | 'release';
  row: Ref;
  /** The original does not end a sentence, and the user went on within a second. */
  midSentence: boolean;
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
/** A threshold, not a fact about every service: a sound that is younger than this when the words come is taken not to be in them. */
const WRITTEN_MS = 300;
/** Also a threshold: a shorter pause is taken to lie inside what the user says, not at the end of a turn. */
const TURN_PAUSE_MS = 500;
/** Shorter than a word said alone, and this long before anything else. */
const KNOCK_MS = 200;
const KNOCK_ALONE_MS = 1000;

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

/** Without a short sound long before the rest, a key or a knock on the microphone: nobody began to speak there. `words`: where the first were said, and when the first were written; either can make it speech after all. */
function withoutKnock(spans: readonly Span[], { saidMs, writtenMs }: { saidMs: number | null; writtenMs: number | null }): readonly Span[] {
  let n = 0;
  while (n + 1 < spans.length && spans[n].endMs - spans[n].startMs < KNOCK_MS && spans[n + 1].startMs - spans[n].endMs >= KNOCK_ALONE_MS
    && (saidMs ?? Infinity) >= spans[n + 1].startMs - WRITTEN_MS
    && (writtenMs ?? Infinity) >= spans[n + 1].startMs + WRITTEN_MS) n++;
  return n === 0 ? spans : spans.slice(n);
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

/**
 * Where the last sound that words written by `writtenMs` can hold ended, as far as `byMs`; in one that goes on, where
 * they were written. `cutMs`: the cut before, which they come after.
 */
function lastSoundIn(speech: readonly Span[], writtenMs: number, byMs: number, cutMs: number): number | null {
  let n = startedBefore(speech, writtenMs - WRITTEN_MS);
  // Nothing else since the cut before: then it is that young sound after all.
  if (n === 0 || speech[n - 1].endMs <= cutMs) n = startedBefore(speech, writtenMs);
  if (n === 0) return null;
  const { endMs } = speech[n - 1];
  return Math.min(byMs, endMs - writtenMs < WORD_END_MS ? endMs : writtenMs);
}

/** Where the last sound since the cut before that was over when an answer began, and had a pause after it, ended: the turn it answers. */
function turnEndBefore(speech: readonly Span[], answerMs: number, cutMs: number): number | null {
  for (let i = startedBefore(speech, answerMs) - 1; i >= 0 && speech[i].endMs > cutMs; i--) {
    if (speech[i].endMs <= answerMs && (speech[i + 1]?.startMs ?? Infinity) - speech[i].endMs >= TURN_PAUSE_MS) return speech[i].endMs;
  }
  return null;
}

/** Where sound goes on after `ms`; `ms` itself inside one, but for the end of a word. */
function nextSoundAfter(speech: readonly Span[], ms: number): number | null {
  const n = startedBefore(speech, ms);
  if (n > 0 && speech[n - 1].endMs - ms >= WORD_END_MS) return ms;
  return speech[n]?.startMs ?? null;
}

// ---- Where each row was said, and the cuts ----

/**
 * The sound in a stretch that was heard as words, without the silence around it: a recogniser that knows only
 * its whole segment places the words from a little before the first sound to the pause that ended it, or to the first
 * instant of the next sentence. `words`: where each part of the text was placed.
 */
function soundIn(speech: readonly Span[], words: readonly Span[]): Span {
  const fromMs = Math.max(0, words[0].startMs);
  const toMs = Math.max(0, words[words.length - 1].endMs);
  const near = speech.slice(Math.max(0, startedBefore(speech, fromMs) - 1), startedBefore(speech, toMs));
  // Its last words were placed in the sound, and none in the pause before it: letters spread over a whole segment leave no such gap.
  const holdsWords = (s: Span) => {
    const at = words.findIndex((w) => w.endMs > s.startMs);
    return at > 0 && words[at].startMs - words[at - 1].endMs >= MIN_BLOCK_MS;
  };
  // A sound the stretch only touches, which goes on outside it, is its neighbour's.
  const own = near.filter((s) => s.endMs > fromMs && !(toMs - s.startMs < WORD_END_MS && s.endMs - toMs >= WORD_END_MS && !holdsWords(s)) && !(s.endMs - fromMs < WORD_END_MS && fromMs - s.startMs >= WORD_END_MS));
  if (own.length === 0) return { startMs: fromMs, endMs: toMs };
  const startMs = own[0].startMs - fromMs >= WORD_END_MS ? own[0].startMs : fromMs;
  const { endMs } = own[own.length - 1];
  return { startMs, endMs: toMs - endMs >= WORD_END_MS ? endMs : toMs };
}

/** Where the words of a source were heard, in the recording; null unless the last of them was placed. */
function placed(source: Source, t: Try, speech: readonly Span[]): { fromMs: number; toMs: number; whole: boolean } | null {
  const pieces = source.heard?.pieces ?? [];
  if (pieces.length === 0) return null;
  const end = pieces[pieces.length - 1];
  const msOf = msIn(t);
  const { startMs, endMs } = soundIn(speech, pieces.map((p) => ({ startMs: msOf(p.startAt), endMs: msOf(p.endAt) })));
  // A mark after the last word may come without a place.
  return { fromMs: startMs, toMs: endMs, whole: !/[\p{L}\p{N}]/u.test(source.text.slice(end.at + end.len)) };
}

function placeRows(rows: readonly Work[], speech: readonly Span[], t: Try): void {
  let cutMs = 0;
  for (const work of rows) {
    const { row, source, translations } = work;
    if (!source) continue;
    const exact = placed(source, t, speech);
    if (exact) row.spokenFromMs = exact.fromMs;
    if (source.closedMs === null) continue;
    if (exact?.whole) {
      row.spokenToMs = exact.toMs;
    } else {
      // No sound that began after its last words came is in it. A service may write the words down only after it began
      // to answer, and close the original with the end of the answer: what was said was over before the answer then.
      const answerMs = first(translations.flatMap((tr) => [tr.firstMs, tr.soundMs]));
      const wordsMs = source.lastMs !== null && (answerMs === null || source.firstMs! <= answerMs) ? source.lastMs : answerMs ?? source.closedMs;
      // Where words still came after the answer began, it answers a turn if one was over by then: its transcript is
      // late. Else the service translates while it listens, and the answer, inside the sentence, says nothing of its end.
      const turnMs = answerMs !== null && (source.lastMs ?? Infinity) > answerMs ? turnEndBefore(speech, answerMs, cutMs) : null;
      const byMs = answerMs !== null && (turnMs !== null || answerMs >= wordsMs) ? Math.min(source.closedMs, answerMs) : source.closedMs;
      // Words that were placed were said, whatever came early.
      const toMs = last([turnMs ?? lastSoundIn(speech, Math.min(wordsMs, byMs), byMs, cutMs), exact?.toMs ?? null]);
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
  /** After a pause inside its piece: it waited for no sentence but its own. */
  goesOn: boolean;
}

/** The clips as they were heard: those of one piece that follow each other are one sound, which waited as its first did. */
function soundsOf(t: Try, byRef: ReadonlyMap<Ref, Work>, pieces: readonly SpeechPiece[]): Sound[] {
  const msOf = msIn(t);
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
    const startMs = msOf(clip.startAt);
    const endMs = msOf(clip.endAt);
    const open = out[out.length - 1];
    const goesOn = ref !== undefined && before?.ref === ref && before.piece === piece;
    if (open && before && before.ref === ref && before.piece === piece && startMs - open.endMs < MIN_BLOCK_MS) open.endMs = Math.max(open.endMs, endMs);
    else out.push({ startMs, endMs, arrivedMs: msOf(clip.arrivedAt), goesOn, work: ref === undefined ? undefined : byRef.get(ref) });
    before = { ref, piece };
  }
  return out;
}

/** The user's own voice between the holds, as push-to-translate sent it. Gone once the try's sound was let go. */
function originalsOf(t: Try): Block[] {
  const msOf = msIn(t);
  const out: Block[] = [];
  for (const { feed, atMs, pcm } of t.played ?? []) {
    if (feed !== 'passthrough') continue;
    const fromMs = msOf(atMs);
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
  const { plan } = t;
  const msOf = msIn(t);
  const nowMs = msOf(t.startedAt + t.ranMs);
  const said = [{ startMs: 0, endMs: nowMs }];
  // A key that was down before the first chunk was sent held all of it.
  const holdIn = ({ downMs, upMs }: Press): Span => ({ startMs: downMs === 0 ? 0 : msOf(t.startedAt + downMs), endMs: msOf(t.startedAt + upMs) });
  const manual = t.side === 'speaker' && plan.turnMode !== 'auto';
  const held = manual ? sharedSpans(recording.presses.map(holdIn), said) : [];

  const reading = readTrace(t);
  const { rows, byRef } = pairRows(reading);
  const words = {
    saidMs: first(rows.map(({ source }) => (source?.heard?.pieces.length ? msOf(source.heard.pieces[0].startAt) : null))),
    writtenMs: first(rows.map(({ source }) => source?.firstMs ?? null)),
  };
  const speech = withoutKnock(sharedSpans(spansOf(recording.pcm), manual ? held : said), words);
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
    const found = cutsOf(rows, speech, held, nowMs - t.chunkMs);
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
    const cutWait = { part: 'cut-wait' as const, ...(released && !plan.tunesRelease ? {} : governs('cut')) };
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
      for (const { startMs, endMs } of tr.polished) wait('polish', startMs, endMs, facts, governs('polish'));
      if (tr.polishing !== null) wait('polish', tr.polishing, nowMs, facts, governs('polish'));
    }
    if (firstMs === null || doneMs === null) return;
    const silent = plan.speaks && row.heardFromMs === null && translations.every((tr) => tr.closed && tr.soundMs === null);
    if (!plan.speaks || silent) blocks.push({ lane: 'shown', fromMs: firstMs, toMs: Math.max(firstMs, doneMs), ...facts, tickMs: firstMs });
  }

  function pieceBlocks({ ref, range, ...at }: SpeechPiece): void {
    const work = byRef.get(ref);
    const facts: Facts = work ? { ...factsOf(work), ...(range ? { target: textIn(reading.translations.get(ref)?.text ?? '', range) } : {}) } : {};
    const [receivedMs, freeMs, completeMs] = [at.receivedAt, at.freeAt, at.completeAt].map(msOf);
    const soundMs = at.firstAudioAt === undefined ? null : msOf(at.firstAudioAt);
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

  let playedToMs = -Infinity;
  for (const { work, startMs, endMs, arrivedMs, goesOn } of sounds) {
    const facts = work ? factsOf(work) : {};
    // What is left until it is heard is silence of its own, which a voice may begin with.
    if (!goesOn) wait('queue', arrivedMs, Math.min(startMs, playedToMs), facts, { part: 'before-playing', ...governs('speed') });
    playedToMs = Math.max(playedToMs, endMs);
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
    lengthMs: drawn.reduce((ms, b) => Math.max(ms, b.toMs), Math.max(nowMs, (recording.pcm.length * 1000) / SAMPLE_RATE)),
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
