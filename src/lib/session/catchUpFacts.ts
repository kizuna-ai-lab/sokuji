/**
 * What a run knows of each translated clip for catch-up (design §6.4): the per-sentence hint, decided at a ref's
 * first clip on its leg and kept for the ref's later clips, and the engine factor its speech was made at. One per
 * run. Everything is keyed by the row's own leg — the leg the translation belongs to — whichever voice reads it.
 */
import { HINT_MIN_REFS, HINT_MIN_SOURCE_S, HINT_SLACK, KAPPA_ALPHA, MAX_CATCH_UP } from '../audio/catchUp/constants';
import type { ClipFacts } from '../audio/catchUp/stage';
import { SAMPLE_RATE } from '../contract/adapter';
import type { Clock } from '../contract/clock';
import type { Conversation } from '../conversation/Conversation';
import type { LegName, Segment } from '../conversation/types';
import { estimateSpeechSeconds } from '../local-inference/native/speechTiming';

export interface CatchUpFactsOptions {
  conversation(leg: LegName): Conversation | undefined;
  /** The catch-up switch, read at each clip. */
  enabled(): boolean;
  /** A voice's queued seconds, what the stretch worker holds included. */
  backlogS(voice: LegName): number;
  clock: Pick<Clock, 'now'>;
  /** True when the voice's provider paces its own speech and the run started with the switch on (Task 12, branch A); absent: never. */
  serverPaced?(voice: LegName): boolean;
}

/** One ref of a leg, from its first clip. */
interface RefFacts {
  hint?: number;
  /** Its clips' seconds, each at engine speed 1: pcm seconds × the engine factor the clip carried. */
  spokenS: number;
}

/** One leg's rows. */
interface LegFacts {
  /** The leg's real speech over its estimate: an EMA over its finished refs, from 1. */
  kappa: number;
  /** The refs folded into `kappa`. */
  finished: number;
  /** The ref whose clips arrive now, every one of them seen: folded into `kappa` when the next ref's first clip arrives. */
  current?: number;
  refs: Map<number, RefFacts>;
}

export class CatchUpFacts {
  private readonly legs = new Map<LegName, LegFacts>();
  /** The engine factor a ref's speech is made at, by voice, leg and ref: absent, none (1). */
  private readonly engines = new Map<string, number>();

  constructor(private readonly o: CatchUpFactsOptions) {}

  /** Facts for one clip: at a ref's first clip on a leg, its hint (design §6.4), kept for the ref; `engine` as recorded for it. */
  facts(leg: LegName, ref: number | undefined, pcm: Int16Array, voice: LegName): ClipFacts {
    if (ref === undefined) return {};
    const row = this.leg(leg);
    let facts = row.refs.get(ref);
    if (!this.o.enabled() || this.o.serverPaced?.(voice) === true) {
      // Unmeasured: a ref that misses a clip is never folded into κ, and one first seen here gets no hint later.
      if (row.current === ref) row.current = undefined;
      else if (!facts) row.refs.set(ref, { spokenS: 0 });
      return {};
    }
    if (!facts) {
      // The lookup: once per ref, at its first clip.
      const segments = this.o.conversation(leg)?.snapshot().segments ?? [];
      this.fold(row, segments);
      facts = { spokenS: 0 };
      const hint = this.hint(row, segments, ref);
      if (hint !== undefined) facts.hint = hint;
      row.refs.set(ref, facts);
      row.current = ref;
    }
    const engine = this.engines.get(engineKey(voice, leg, ref));
    facts.spokenS += (pcm.length / SAMPLE_RATE) * (engine ?? 1);
    return {
      ...(facts.hint !== undefined ? { hint: facts.hint } : {}),
      ...(engine !== undefined ? { engine } : {}),
    };
  }

  /** The engine factor `voice` makes `leg`'s ref `ref` at: its later clips carry it, and κ measures them at speed 1 (design §6.5). */
  recordEngine(voice: LegName, leg: LegName, ref: number, factor: number): void {
    this.engines.set(engineKey(voice, leg, ref), factor);
  }

  /** The latest heard `endAt` of the source segment the ref translates; shared by the hint, the lag and the engine factor. */
  sourceEndAt(leg: LegName, ref: number): number | undefined {
    const segments = this.o.conversation(leg)?.snapshot().segments ?? [];
    return heardBounds(sourceOf(segments, translationOf(segments, ref)))?.endAt;
  }

  private leg(leg: LegName): LegFacts {
    let row = this.legs.get(leg);
    if (!row) {
      row = { kappa: 1, finished: 0, refs: new Map() };
      this.legs.set(leg, row);
    }
    return row;
  }

  /** The ref whose clips were arriving is finished: its speech over its text's estimate moves κ. */
  private fold(row: LegFacts, segments: readonly Segment[]): void {
    if (row.current === undefined) return;
    const spokenS = row.refs.get(row.current)?.spokenS ?? 0;
    const text = translationOf(segments, row.current)?.text ?? '';
    row.current = undefined;
    const estimate = estimateSpeechSeconds(text);
    if (!text.trim() || !(estimate > 0) || !(spokenS > 0)) return;
    row.kappa = (1 - KAPPA_ALPHA) * row.kappa + KAPPA_ALPHA * (spokenS / estimate);
    row.finished++;
  }

  /** `clamp(T̂ ÷ (HINT_SLACK · S), 1, MAX_CATCH_UP)`, T̂ the translation's estimate × κ, S its source's heard span; none before κ has `HINT_MIN_REFS` refs. */
  private hint(row: LegFacts, segments: readonly Segment[], ref: number): number | undefined {
    if (row.finished < HINT_MIN_REFS) return undefined;
    const translation = translationOf(segments, ref);
    if (!translation?.text.trim()) return undefined;
    const span = heardBounds(sourceOf(segments, translation));
    if (!span) return undefined;
    const sourceS = (span.endAt - span.startAt) / 1000;
    if (!(sourceS >= HINT_MIN_SOURCE_S)) return undefined;
    const speechS = estimateSpeechSeconds(translation.text) * row.kappa;
    return Math.min(MAX_CATCH_UP, Math.max(1, speechS / (HINT_SLACK * sourceS)));
  }
}

function engineKey(voice: LegName, leg: LegName, ref: number): string {
  return `${voice}:${leg}:${ref}`;
}

/** The translation segment `ref` names, latest first. */
function translationOf(segments: readonly Segment[], ref: number): Segment | undefined {
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (seg.ref === ref && seg.side === 'translation') return seg;
  }
  return undefined;
}

/** The source segment stating the translation's origin, latest first. */
function sourceOf(segments: readonly Segment[], translation: Segment | undefined): Segment | undefined {
  const origin = translation?.origin;
  if (origin === undefined) return undefined;
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (seg.side === 'source' && seg.origin === origin) return seg;
  }
  return undefined;
}

/** From the first heard start to the last heard end, on the run's clock; none without pieces. */
function heardBounds(source: Segment | undefined): { startAt: number; endAt: number } | undefined {
  const pieces = source?.heard?.pieces;
  if (!pieces || pieces.length === 0) return undefined;
  let startAt = Infinity;
  let endAt = -Infinity;
  for (const p of pieces) {
    startAt = Math.min(startAt, p.startAt);
    endAt = Math.max(endAt, p.endAt);
  }
  return { startAt, endAt };
}
