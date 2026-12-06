/**
 * What a run knows of each translated clip for auto speed (design §6.4): the per-sentence hint, decided at a ref's
 * first clip on its leg and kept for the ref's later clips, and the engine factor its speech was made at. One per
 * run. Everything is keyed by the row's own leg — the leg the translation belongs to — whichever voice reads it.
 */
import { engineSpeed } from '../audio/speed/control';
import { fixedClientRate, type PlaybackSpeed } from '../audio/speed/setting';
import { HINT_MIN_REFS, HINT_MIN_SOURCE_S, HINT_SLACK, KAPPA_ALPHA } from '../audio/speed/constants';
import type { ClipFacts } from '../audio/speed/stage';
import type { AnalyticsEvents } from '../analytics';
import type { ClipReport } from '../audio/speed/stage';
import { SAMPLE_RATE, type AdapterFrame, type EnginePacing } from '../contract/adapter';
import type { Clock } from '../contract/clock';
import type { Conversation } from '../conversation/Conversation';
import type { LegName, Segment } from '../conversation/types';
import { describeCause, reportWarning } from '../diagnostics/report';
import { estimateSpeechSeconds } from '../local-inference/native/speechTiming';

export interface SpeedFactsOptions {
  conversation(leg: LegName): Conversation | undefined;
  /** The playback speed setting, read at each clip: auto (cap = its `max`) or fixed. */
  speed(): PlaybackSpeed;
  /** The speech unit's `speedLimit`: the fastest fixed speed it keeps up with. Absent: none. */
  speedLimit?: number;
  /** A voice's queued seconds, what the stretch worker holds included. */
  backlogS(voice: LegName): number;
  clock: Pick<Clock, 'now'>;
  /** True when the voice's provider paces its own speech and the run started with the switch on (Task 12, branch A); absent: never. */
  serverPaced?(voice: LegName): boolean;
  /** The session log, on `leg`'s row. Absent: nothing is framed. */
  frame?(leg: LegName, frame: AdapterFrame): void;
}

/** One voice's `playback_speed` event, without the run's identity (`session_id`, `provider`, `stages`) and with `voice` for `channel`. */
export type PlaybackSpeedSummary = { voice: LegName } & Omit<AnalyticsEvents['playback_speed'], 'session_id' | 'provider' | 'stages' | 'channel'>;

/** One ref as one voice played it, from its clips' reports. */
interface RefReport {
  leg: LegName;
  ref: number;
  clips: number;
  inS: number; trimmedS: number; outS: number;
  /** Σ rateMean × the clip's trimmed seconds. */
  rateWeighted: number; rateMax: number;
  /** The backlog when its first clip arrived. */
  backlogS: number;
  /** The last clip's scheduled end, run clock ms. */
  endAt: number;
  engine?: number;
  /** The largest engine factor × client rate over its clips that carried an engine factor (≤ the run's maximum); absent when none did. */
  capMax?: number;
}

/** One voice's reports. */
interface VoiceReport {
  clips: number;
  inS: number; trimmedS: number; outS: number; stretchedS: number;
  /** Σ rateMean × trimmed seconds, and the same for the engine factor; Σ trimmed seconds. */
  rateWeighted: number; engineWeighted: number; weightS: number;
  rateMax: number; engineMax: number; carriedEngine: boolean;
  hintedRefs: number; fallbacks: number;
  entries: number; exits: number; starved: number;
  /** Each clip's backlog (ms) and arrival (run ms, received s), in order. */
  backlogMs: number[];
  arrivals: Array<{ at: number; inS: number }>;
  /** Lag (ms) of each finished ref whose source has heard pieces. */
  lagMs: number[];
  /** The ref whose clips are arriving: finished when a later ref's report arrives, or at the run's end. */
  open?: RefReport;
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

export class SpeedFacts implements EnginePacing {
  private readonly legs = new Map<LegName, LegFacts>();
  /** The engine factor a ref's speech is made at, by voice, leg and ref: absent, none (1). */
  private readonly engines = new Map<string, number>();
  private readonly voices = new Map<LegName, VoiceReport>();
  /** The page's stretch turned off and the log was told. */
  private unavailable = false;
  /** The run's end was framed. */
  private emitted = false;

  constructor(private readonly o: SpeedFactsOptions) {}

  /**
   * Facts for one clip. Fixed speed: its client `rate`, for every clip, from the `speed` its engine spoke it at and the
   * unit's limit. Auto speed: at a ref's first clip on a leg, its hint (design §6.4), kept for the ref; `engine` as recorded for it.
   */
  facts(leg: LegName, ref: number | undefined, pcm: Int16Array, voice: LegName, speed?: number): ClipFacts {
    const setting = this.o.speed();
    if (setting.mode === 'fixed') return { rate: fixedClientRate(setting.fixed, speed, this.o.speedLimit) };
    if (ref === undefined) return {};
    const row = this.leg(leg);
    let facts = row.refs.get(ref);
    if (this.o.serverPaced?.(voice) === true) {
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

  /**
   * The speed a Soniox stream opens at (design §6.5): the user's speed × the engine factor for the ref's lag, within
   * [min, max]. Lag is where `voice`'s queued audio ends (now, when empty) over where the ref's source ended, the source
   * read on its home `leg`, the backlog on the reading `voice`. Off, or no heard source: `speed`, nothing recorded.
   * The factor recorded for the ref's clips is `stream speed ÷ the user's speed clamped into [min, max]`, so a user
   * speed the provider's range already moved (today's behaviour, not auto speed) never counts toward the shared cap;
   * the engine factor is computed from that clamped speed too, so it is ≤ the run's maximum.
   */
  speedFor(o: { voice: LegName; leg: LegName; ref: number; speed: number; min: number; max: number }): number {
    // Each stream says its own factor: one that falls back to the user's speed leaves none from an earlier stream of the ref.
    this.engines.delete(engineKey(o.voice, o.leg, o.ref));
    try {
      return this.engineSpeedFor(o);
    } catch (error) {
      // The speed-up is lost, not the speech: the stream opens at the user's speed.
      reportWarning('SpeedFacts', `The engine factor could not be set; the stream opens at the user's speed: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:speedFor' });
      return o.speed;
    }
  }

  private engineSpeedFor(o: { voice: LegName; leg: LegName; ref: number; speed: number; min: number; max: number }): number {
    if (this.o.speed().mode !== 'auto' || this.o.serverPaced?.(o.voice) === true) return o.speed;
    const endAt = this.sourceEndAt(o.leg, o.ref);
    if (endAt === undefined) return o.speed;
    const lagS = (this.o.clock.now() + this.o.backlogS(o.voice) * 1000 - endAt) / 1000;
    const base = Math.min(o.max, Math.max(o.min, o.speed));
    const { speed, applied } = engineSpeed({ userSpeed: base, lagS, min: o.min, max: o.max, cap: this.o.speed().max });
    if (!Number.isFinite(speed) || !Number.isFinite(applied)) return o.speed;
    this.recordEngine(o.voice, o.leg, o.ref, applied);
    return speed;
  }

  /** The latest heard `endAt` of the source segment the ref translates; shared by the hint, the lag and the engine factor. */
  sourceEndAt(leg: LegName, ref: number): number | undefined {
    const segments = this.o.conversation(leg)?.snapshot().segments ?? [];
    return heardBounds(sourceOf(segments, translationOf(segments, ref)))?.endAt;
  }

  /** Stretching was switched off: the run's one `unavailable` frame, whichever of this and a clip report saying so comes first. */
  stretchOff(voice: LegName): void {
    if (this.unavailable) return;
    this.unavailable = true;
    this.o.frame?.(voice, { direction: 'in', type: 'playback.speed.unavailable', payload: { voice } });
  }

  /**
   * One clip as playback enqueued it (the stage's report). Grouped by voice, then by the row (leg and ref) its key names;
   * a ref is finished, and framed, when a later ref's report arrives on its voice, or at the run's end (`emitSummaryFrames`).
   * A clip naming no ref counts toward the voice only.
   */
  report(r: ClipReport): void {
    const v = this.voice(r.voice);
    const { leg, ref } = parseKey(r.key);
    if (r.stretchOff) this.stretchOff(r.voice);
    if (ref !== undefined && (v.open?.leg !== leg || v.open.ref !== ref)) {
      this.finish(r.voice, v);
      v.open = { leg, ref, clips: 0, inS: 0, trimmedS: 0, outS: 0, rateWeighted: 0, rateMax: 0, backlogS: r.backlogS, endAt: r.endAt };
      const hint = this.legs.get(leg)?.refs.get(ref)?.hint;
      if (hint !== undefined) v.hintedRefs++;
      if (this.engines.has(engineKey(r.voice, leg, ref))) v.carriedEngine = true;
    }
    if (ref !== undefined && v.open) {
      const o = v.open;
      o.clips++; o.inS += r.inS; o.trimmedS += r.trimmedS; o.outS += r.outS;
      o.rateWeighted += r.rateMean * r.trimmedS; o.rateMax = Math.max(o.rateMax, r.rateMax); o.endAt = r.endAt;
      const engine = this.engines.get(engineKey(r.voice, leg, ref));
      if (engine !== undefined) o.engine = engine;
      if (r.engine > 1) o.capMax = Math.max(o.capMax ?? 0, r.engine * r.rateMax);
    }
    v.clips++;
    v.inS += r.inS; v.trimmedS += r.trimmedS; v.outS += r.outS; v.stretchedS += r.stretchedS;
    v.rateWeighted += r.rateMean * r.trimmedS; v.engineWeighted += r.engine * r.trimmedS; v.weightS += r.trimmedS;
    v.rateMax = Math.max(v.rateMax, r.rateMax); v.engineMax = Math.max(v.engineMax, r.engine);
    if (r.fallback) v.fallbacks++;
    v.entries += r.entries; v.exits += r.exits; v.starved += r.starved;
    v.backlogMs.push(r.backlogS * 1000);
    v.arrivals.push({ at: r.arrivedAt, inS: r.inS });
  }

  /** One summary per voice that played, in voice order. Pure: asks for no frame, finishes no ref. */
  summaries(speed: PlaybackSpeed): PlaybackSpeedSummary[] {
    const out: PlaybackSpeedSummary[] = [];
    for (const voice of VOICE_ORDER) {
      const v = this.voices.get(voice);
      if (!v || v.clips === 0) continue;
      const lags = [...v.lagMs];
      const open = v.open && this.lagOf(v.open);
      if (open !== undefined) lags.push(open);
      const sortedBacklog = [...v.backlogMs].sort((a, b) => a - b);
      const sortedLag = lags.sort((a, b) => a - b);
      const rate = (x: number, fallback = 1) => (v.weightS > 0 ? x / v.weightS : fallback);
      out.push({
        voice,
        speed_mode: speed.mode, speed_setting: speed.mode === 'auto' ? speed.max : speed.fixed,
        server_paced: this.o.serverPaced?.(voice) === true, clips: v.clips,
        received_s: s2(v.inS), played_s: s2(v.outS), trimmed_s: s2(v.inS - v.trimmedS), stretched_s: s2(v.stretchedS),
        rate_mean: s2(rate(v.rateWeighted)), rate_max: s2(v.rateMax),
        ...(v.carriedEngine ? { engine_rate_mean: s2(rate(v.engineWeighted)), engine_rate_max: s2(v.engineMax) } : {}),
        hinted_refs: v.hintedRefs,
        stretch_entries: v.entries, stretch_exits: v.exits, starved_flushes: v.starved,
        backlog_p50_ms: Math.round(rank(sortedBacklog, 0.5)), backlog_p95_ms: Math.round(rank(sortedBacklog, 0.95)), backlog_max_ms: Math.round(sortedBacklog[sortedBacklog.length - 1]),
        ...(sortedLag.length > 0 ? {
          lag_p50_ms: Math.round(rank(sortedLag, 0.5)), lag_p95_ms: Math.round(rank(sortedLag, 0.95)), lag_max_ms: Math.round(sortedLag[sortedLag.length - 1]),
        } : {}),
        lag_refs: sortedLag.length,
        ...arrival(v.arrivals, v.inS),
        stretch_fallbacks: v.fallbacks,
      });
    }
    return out;
  }

  /** The run's end: the ref still open is framed, then each voice's summary, once. */
  emitSummaryFrames(): void {
    if (this.emitted) return;
    this.emitted = true;
    for (const [voice, v] of this.voices) this.finish(voice, v);
    for (const summary of this.summaries(this.o.speed())) {
      this.o.frame?.(summary.voice, { direction: 'in', type: 'playback.speed.summary', payload: summary });
    }
  }

  private voice(voice: LegName): VoiceReport {
    let v = this.voices.get(voice);
    if (!v) {
      v = {
        clips: 0, inS: 0, trimmedS: 0, outS: 0, stretchedS: 0, rateWeighted: 0, engineWeighted: 0, weightS: 0,
        rateMax: 0, engineMax: 1, carriedEngine: false, hintedRefs: 0, fallbacks: 0, entries: 0, exits: 0, starved: 0,
        backlogMs: [], arrivals: [], lagMs: [],
      };
      this.voices.set(voice, v);
    }
    return v;
  }

  /** The ref's lag in ms: its last clip's scheduled end over where its source's heard speech ended; none without heard pieces. */
  private lagOf(r: RefReport): number | undefined {
    const sourceEnd = this.sourceEndAt(r.leg, r.ref);
    return sourceEnd === undefined ? undefined : r.endAt - sourceEnd;
  }

  /** The voice's open ref is finished: its lag looked up once, its frame sent. */
  private finish(voice: LegName, v: VoiceReport): void {
    const r = v.open;
    if (!r) return;
    v.open = undefined;
    const lag = this.lagOf(r);
    if (lag !== undefined) v.lagMs.push(lag);
    const hint = this.legs.get(r.leg)?.refs.get(r.ref)?.hint;
    this.o.frame?.(r.leg, {
      direction: 'in', type: 'playback.speed',
      payload: {
        voice, ref: r.ref, clips: r.clips, in_s: s2(r.inS), out_s: s2(r.outS), trimmed_s: s2(r.inS - r.trimmedS),
        rate_mean: s2(r.trimmedS > 0 ? r.rateWeighted / r.trimmedS : 1), rate_max: s2(r.rateMax),
        ...(r.engine !== undefined ? { engine: s2(r.engine) } : {}),
        ...(r.capMax !== undefined ? { cap_max: s4(r.capMax) } : {}),
        backlog_s: s2(r.backlogS),
        ...(hint !== undefined ? { hint: s2(hint) } : {}),
        ...(lag !== undefined ? { lag_s: s2(lag / 1000) } : {}),
      },
    });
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

  /** `clamp(T̂ ÷ (HINT_SLACK · S), 1, cap)`, T̂ the translation's estimate × κ, S its source's heard span; none before κ has `HINT_MIN_REFS` refs. */
  private hint(row: LegFacts, segments: readonly Segment[], ref: number): number | undefined {
    if (row.finished < HINT_MIN_REFS) return undefined;
    const translation = translationOf(segments, ref);
    if (!translation?.text.trim()) return undefined;
    const span = heardBounds(sourceOf(segments, translation));
    if (!span) return undefined;
    const sourceS = (span.endAt - span.startAt) / 1000;
    if (!(sourceS >= HINT_MIN_SOURCE_S)) return undefined;
    const speechS = estimateSpeechSeconds(translation.text) * row.kappa;
    return Math.min(this.o.speed().max, Math.max(1, speechS / (HINT_SLACK * sourceS)));
  }
}

const VOICE_ORDER: readonly LegName[] = ['speaker', 'participant'];

/** Rounded to 0.01. */
function s2(x: number): number {
  return Math.round(x * 100) / 100;
}

function s4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}

/** The value at nearest rank `p` of an ascending, non-empty series. */
function rank(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

/** A report's leg and ref, from its `leg:ref:index` key. */
function parseKey(key: string): { leg: LegName; ref: number | undefined } {
  const [leg, ref] = key.split(':');
  return { leg: leg as LegName, ref: ref === 'none' ? undefined : Number(ref) };
}

/** Received seconds per second of arrival span, and the most any 5 s window ending at an arrival held, per second. */
function arrival(arrivals: ReadonlyArray<{ at: number; inS: number }>, totalS: number): { arrival_rate: number; arrival_rate_max_5s: number } {
  const WINDOW_MS = 5000;
  const spanMs = arrivals.length > 1 ? arrivals[arrivals.length - 1].at - arrivals[0].at : 0;
  let max = 0;
  let sum = 0;
  let from = 0;
  for (let i = 0; i < arrivals.length; i++) {
    sum += arrivals[i].inS;
    while (arrivals[from].at <= arrivals[i].at - WINDOW_MS) sum -= arrivals[from++].inS;
    max = Math.max(max, sum / (WINDOW_MS / 1000));
  }
  return { arrival_rate: spanMs > 0 ? s2(totalS / (spanMs / 1000)) : 0, arrival_rate_max_5s: s2(max) };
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
