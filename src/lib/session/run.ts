/**
 * One run (spec: "A run"): the shape frozen at start, its resources on a
 * stack, its legs. Everything that opens here is pushed with its release the
 * moment it is acquired, so stop, failure and cancel unwind the same way. The
 * runner owns the phases and ends a run through `close()`.
 */
import type { AnalyticsEvents } from '../analytics';
import type { RunStage, StageIds } from '../lineup/types';
import type { AdapterEvents, AdapterSession, Punctuator, StartRequest } from '../contract/adapter';
import { AdapterStartError, LegStartError } from '../contract/adapter';
import { eventsFrom, type AdapterEvent } from '../contract/events';
import type { DropInfo, ReconnectedInfo } from '../contract/reconnect';
import { Conversation, DEFAULT_RETENTION, DEGRADED_DEDUPE_MS, type Retention } from '../conversation/Conversation';
import type { Leg, LegName, Segment } from '../conversation/types';
import { describeCause, reportError, reportWarning } from '../diagnostics/report';
import { redact } from '../diagnostics/redact';
import { buildPlan, describePlan, startComposite } from '../plan/composite';
import { startCompositeBoth } from '../plan/compositeBoth';
import { accountOf, capabilitiesOf, legTranslates, planForLeg, providersIn, transcriptionProvider, unitFor } from '../plan/read';
import type { PlanConfigs, PlannedUnit } from '../plan/types';
import { isMissing, readCredentials } from '../provider/credentials';
import type { AnyProvider } from '../provider/types';
import { SPEED_OFF, type PlaybackSpeed } from '../audio/speed/setting';
import type { Budget, ModelOption, PlanAccount, Prepared, Resources, RunNotice, SharedSettings } from '../run/types';
import { AgentTextFeed } from './agentText';
import { SpeedFacts, type PlaybackSpeedSummary } from './speedFacts';
import type { ClipFacts } from '../audio/speed/stage';
import { namingProvider, type RunNoticeCode } from './codes';
import type { ConversationInfo } from './conversationSet';
import type { AnalyticsPort, RunnerDeps, SpeechReviewItem } from './ports';
import { SpeechOutcomes } from './speechOutcomes';
import { SpeechOptimizer } from '../textModel/optimize';
import { createPairCache, DEFAULT_PAIRING } from '../projection/pair';
import { FLAP_WINDOW_MS } from './reconnect';
import { reconnectClient } from './reconnectEvents';
import { contextsFor, gate, type Refusal } from './shape';
import type { Source } from './source';
import { ResourceStack } from './stack';
import { Turn } from './turn';
import type { LegState, LoadingProgress, ReconnectProgress, RunEnd, RunShape } from './types';

const DEFAULT_TIMEOUT_MS = 5_000;
/** A stage's failure about its provider's account: the notice names the provider (`namingItsProvider`). */
const STAGE_ACCOUNT_CODES: ReadonlySet<string> = new Set(['auth', 'quota']);
const API_ERROR_TYPES = ['auth', 'rate_limit', 'network', 'server', 'client'] as const;
type ApiErrorType = AnalyticsEvents['api_error']['error_type'];
type ReconnectChannel = AnalyticsEvents['connection_dropped']['channel'];
type AudioPayload = Extract<AdapterEvent, { kind: 'audio' }>['payload'];
type SpeechRangesPayload = Extract<AdapterEvent, { kind: 'speechRanges' }>['payload'];
/** Where a clip's speech entry is: in L1, which numbers playback's clips too, and in its adapter's own numbering, which agent text uses. */
interface SpeechEntry { l1: number; adapter: number }
/**
 * A held clip. `after`: no sentence owns it, and it came once the translation `after` had closed, so it may be the end
 * of that sentence or the start of the one it waits with; null, no translation came before it. Absent: its sentence's own.
 */
interface HeldAudio { payload: AudioPayload; facts: ClipFacts | undefined; entry: SpeechEntry | undefined; after?: number | null }
interface PendingReview { leg: LegName; ref: number; clips: HeldAudio[]; bytes: number }
/** A leg's clips no sentence owns, all since its last translation (`after`); each with its arrival, on the run's clock. */
interface UnownedReview { after: number | null; clips: Array<HeldAudio & { at: number }>; bytes: number; cancel: (() => void) | null }
/** One leg's L1 read once for its waiting sentences. */
interface ReviewView {
  item(ref: number): SpeechReviewItem;
  /** Something was said after the source of the translation `ref`. */
  saidSince(ref: number): boolean;
}
/**
 * How long an unowned clip waits for a next translation before it counts as the end of the last one. Measured on
 * Gemini Live Translate (2026-12-22, three sessions): a translation's text comes 0.2-0.5 s before its speech, and
 * about every second while it speaks, so 2 s of speech with no new text is not a new sentence's.
 */
const REVIEW_TAIL_MS = 2_000;
/**
 * The same wait when something was said since the last sentence, whose translation may be late: the clip may be its
 * speech, so it never counts as the last one's end, and past this it is dropped. In the same sessions a translation
 * began up to 5.4 s after its source.
 */
const REVIEW_NEXT_MS = 10_000;
/** RMS below which a clip no sentence owns is a stream's silence, not speech: OpenAI Translate's measured noise floor (`QUIET_RMS`). */
const REVIEW_SILENCE_RMS = 0.002;
const isSilence = (pcm: Int16Array): boolean => {
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, pcm.length)) / 32768 < REVIEW_SILENCE_RMS;
};
const reviewKey = (leg: LegName, ref: number): string => `${leg}:${ref}`;
const sameReviewItem = (a: SpeechReviewItem, b: SpeechReviewItem): boolean =>
  a.leg === b.leg && a.ref === b.ref && a.id === b.id && a.source === b.source && a.translation === b.translation
  && a.originalTranslation === b.originalTranslation && a.ready === b.ready && a.optimizing === b.optimizing
  && a.optimized === b.optimized;
/** Pending review audio ceiling: L1's replay retention ceiling, so waiting clips cannot outgrow it. */
export const MAX_PENDING_REVIEW_BYTES = DEFAULT_RETENTION.maxPcmBytes;

/** A leg's drop while it reconnects (spec 2026-11-05 reconnect §4.3, §4.5). */
interface Drop {
  /** The first `reconnecting` of the drop, on the run's clock. */
  since: number;
  /** The attempt the adapter last reported; absent from one that reports none (Gemini, OpenAI). */
  attempt?: number;
  /** Set once the drop reached analytics (its first `reconnecting` carried a `drop`): what the events after it repeat. */
  sent?: { index: number; managed: boolean };
}

/** The `api_error` type a code names, else 'server' (the old default, `apiErrorProps.ts` on `main`). Qwen's passing request rate, `throttled`, is a rate limit. */
export function apiErrorType(code?: string): ApiErrorType {
  if (code === 'throttled') return 'rate_limit';
  return API_ERROR_TYPES.find((t) => t === code) ?? 'server';
}

/** The retention a `keepReplayAudio` value means. */
export function retentionFor(keep: boolean): Retention {
  return keep ? DEFAULT_RETENTION : { keepPcm: false, maxPcmBytes: 0 };
}

/**
 * A run's analytics: every event that names the run's provider also says who serves each stage (`stages`), and
 * `provider` stays the one that transcribes, but on a lease's end, which names the provider whose lease it was. An
 * event that names no provider passes as it is.
 */
export function stagedAnalytics(analytics: AnalyticsPort, stages: StageIds): RunAnalytics {
  return {
    track: ((event: keyof AnalyticsEvents, properties: object) => {
      const named = 'provider' in properties ? { ...properties, stages } : properties;
      (analytics as { track(event: string, properties: unknown): void }).track(event, named);
    }) as RunAnalytics['track'],
  };
}

/** An event's properties without `stages`, each member of a union apart. */
type WithoutStages<P> = P extends unknown ? Omit<P, 'stages'> : never;

/**
 * The legs of a mixed run whose side only transcribes while another leg translates; undefined when no leg, or every
 * leg, is such (the run's stages say it all then).
 */
export function transcribedOnlySidesOf(shape: Pick<RunShape, 'legs' | 'plan' | 'legPlans' | 'translateSides'>): LegName[] | undefined {
  const off = shape.legs.filter((leg) => !legTranslates(shape, leg));
  return off.length > 0 && off.length < shape.legs.length ? off : undefined;
}

/**
 * What a run asks `admit` (spec 2026-12-12 per-side Translate §7.2): each planned unit of a provider that admits,
 * with each leg that runs it, once, as before per-side plans. A side that only transcribes plans a transcription unit
 * of its own; it is one check with the other leg's transcription unit of the same provider, so a mixed local run
 * still adds up both legs' recognition memory.
 */
export function admitChecks(shape: Pick<RunShape, 'legs' | 'plan' | 'legPlans'>): Array<Partial<Record<LegName, PlannedUnit>>> {
  const checks: Array<Partial<Record<LegName, PlannedUnit>>> = [];
  const transcribes = (u: PlannedUnit) => u.stages.includes('transcription');
  for (const leg of shape.legs) {
    for (const planned of planForLeg(shape, leg).units) {
      if (!planned.provider.session?.admit) continue;
      const same = (u: PlannedUnit | undefined) => u === planned || (!!u && u.provider.id === planned.provider.id && transcribes(u) && transcribes(planned));
      const check = checks.find((c) => !c[leg] && Object.values(c).some(same));
      if (check) check[leg] = planned;
      else checks.push({ [leg]: planned });
    }
  }
  return checks;
}

/** A run's analytics as the run's code sends to it: `stages` is not the sender's to give, `stagedAnalytics` adds it. */
export interface RunAnalytics {
  track<E extends keyof AnalyticsEvents>(event: E, properties: WithoutStages<AnalyticsEvents[E]>): void;
}

/** The start was refused before anything opened. */
export class RefusedError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message);
  }
}

/** Opening one leg threw: its source, or its adapter (`stage`: a source's failure is the device's, spec 2026-10-13 §4). */
export class LegOpenError extends Error {
  constructor(readonly leg: LegName, readonly failure: unknown, readonly stage: 'source' | 'adapter') {
    super(describeCause(failure));
  }
}

/** What a run tells the runner. */
export interface RunHost {
  step(step: 'checking' | 'preparing' | 'opening' | 'waiting'): void;
  /** `reconnect`: the leg reconnects under an adapter that reports its attempts (the status line's). */
  legState(leg: LegName, state: LegState, reconnect?: ReconnectProgress): void;
  /** A leg is loading its models while it opens: the starting state shows it. */
  loading(leg: LegName, progress: Omit<LoadingProgress, 'leg'>): void;
  /** The run's legs exist: they become the conversation now, so text shows as it arrives. */
  conversations(legs: ReadonlyMap<LegName, Conversation>, info: ConversationInfo): void;
  /** A leg ended on its own, or a lease did: end the run. */
  end(result: RunEnd): void;
}

export class Run {
  readonly id: string;
  /** The run's identity where one provider id is asked for (analytics, the conversation, error reports): the transcription provider's. */
  readonly providerId: string;
  /** When the run was created — Start — on the run's clock: what each leg's `session.stopped` counts from. */
  readonly startedAt: number;
  readonly legStates = new Map<LegName, LegState>();
  /** When every leg went live; null until then. */
  liveSince: number | null = null;
  transport: string | undefined;
  models: { asrModel?: string; translationModel?: string; ttsModel?: string } = {};
  /** The lease's granted time, once acquired; the running state carries it (the countdown). */
  budget: Budget | null = null;
  /** When each leg's degradation code last reached analytics: L1's window, applied to `api_error` too (ruling 8). */
  private readonly degradedTrackedAt = new Map<string, number>();
  private readonly controller = new AbortController();
  private cancellationCause: RunEnd['reason'] | 'page-hidden' | undefined;
  private readonly host: RunHost;
  private readonly stack: ResourceStack;
  private readonly conversations = new Map<LegName, Conversation>();
  private readonly sessions = new Map<LegName, AdapterSession>();
  /** Ending: events still fold into L1, but decide nothing. */
  private ending = false;
  /** Ended: events are discarded. */
  private finished = false;
  private turn: Turn | null = null;
  private readonly appendFailing = new Set<LegName>();
  /** The promise of `open()`'s own body; `close()` waits for it (bounded) before it unwinds (F3). */
  private opening: Promise<void> | null = null;
  /** Every leg's open still in flight — a source, an adapter's start: `close()` waits for all of them, not just the first to fail. */
  private readonly legOpens: Promise<unknown>[] = [];
  /** The text of the speech this run queues on the user's outlets, to the session that hears the microphone (spec 2026-11-05 §4.1, §4.2). */
  private readonly agentTextFeed: AgentTextFeed;
  /** What playback is told of each clip for auto speed: its sentence's hint (design §6.4). */
  private readonly speedFacts: SpeedFacts;
  /** The last clip's speed report, or its facts, failed: a streak says so once. */
  private recordFailing = false;
  private factsFailing = false;
  /** The playback speed setting as the run read it at its start, for the whole run: a port that throws, or none, reads as `SPEED_OFF`. */
  private readonly speed: PlaybackSpeed;
  /** Whether the speaker's translated speech waits for Send or Skip (`reviewSpeech` needs a port to act on it). */
  private readonly reviewSpeech: boolean;
  /** Post-translation polish before speaker TTS, with review or without; present only with a configured text model. */
  private readonly speechOptimizer?: SpeechOptimizer;
  /** Held speaker clips by `leg:ref`, until Send or Skip. */
  private readonly reviewHeld = new Map<string, PendingReview>();
  /** Per leg: speaker clips no sentence owns, until the leg's next translation takes them (`takeUnowned`) or none came in time (`settleUnowned`). */
  private readonly reviewUnowned = new Map<LegName, UnownedReview>();
  /** Per leg: the translation that opened last. */
  private readonly reviewLatest = new Map<LegName, number>();
  /** Pcm bytes held in `reviewHeld`, `reviewDeferred` and `reviewUnowned`, bounded by `MAX_PENDING_REVIEW_BYTES`. */
  private reviewPendingBytes = 0;
  /** Speech ranges from the adapter while their clips wait; replayed once the clips are queued. */
  private readonly reviewRanges = new Map<string, SpeechRangesPayload[]>();
  /** What was sent, with the words it was sent on; a sentence is never both here and in `reviewSkipped` (`markSkipped`). */
  private readonly reviewApproved = new Map<string, Pick<SpeechReviewItem, 'source' | 'translation'>>();
  /** Sentences approved while polished and still without a single held clip: tracked so terminal TTS loss marks them unsent. */
  private readonly reviewEarlyApproved = new Map<string, { leg: LegName; ref: number }>();
  /** Approved optimized clips held back only for sentence order (an earlier non-skipped sentence not yet finished/sent). */
  private readonly reviewDeferred = new Map<string, PendingReview>();
  /** Optimized refs whose synthesis finished AND whose approved clips all dispatched to playback: no longer hold later refs. */
  private readonly reviewOrderReleased = new Set<string>();
  /** Approved optimized refs currently releasing clips whose synthesis has not finished yet: still hold later refs. */
  private readonly reviewStreaming = new Set<string>();
  /** Refs whose speech synthesis ended (all clips emitted, or lost/failed); never hold later rows for more clips. */
  private readonly synthesisDone = new Set<string>();
  /** Audio clips received per row ref (`reviewKey`), to spot synthesis that finished with zero audio. */
  private readonly synthesisClips = new Map<string, number>();
  /** Voice legs (`leg` of the emitting voice) whose TTS synthesis permanently stopped for the rest of the run. */
  private readonly terminalTtsVoices = new Set<LegName>();
  private readonly reviewSkipped = new Set<string>();
  /** What became of each decided sentence's speech, for its row. */
  private readonly reviewOutcomes: SpeechOutcomes;
  /** The next number for a reviewed clip without a ref. */
  private reviewUnnamed = 0;
  /** The list the port was last given: an L1 change that leaves it as it was publishes nothing. */
  private reviewPublished: readonly SpeechReviewItem[] = [];
  /** The conversation view's inferred pairing (one-to-one, bounded proximity), for a waiting sentence's source text. */
  private readonly reviewPairs = createPairCache();
  /** Each leg reconnecting, from its drop until it is live again, fails, or the run ends. */
  private readonly drops = new Map<LegName, Drop>();
  /** When each leg's connection last came back: a later drop's `since_last_reconnect_ms`. */
  private readonly reconnectedAt = new Map<LegName, number>();
  /** When each leg last came back under the shared reconnector, both legs of a shared connection each: whether its next reconnect is told again. */
  private readonly restoredAt = new Map<LegName, number>();
  /** The drops sent to analytics so far: the next one's `drop_index`. */
  private dropCount = 0;
  private readonly totals = { count: 0, downMs: 0, failed: false };
  /**
   * Both legs share one connection (`AdapterSession.info.shared`): each of its reconnect events arrives on both,
   * so the analytics, the totals and the network's return act on the speaker's alone, as channel `shared`.
   */
  private sharedConnection = false;

  /** Keeps `task` among the opens `close()` waits for. */
  private opened<T>(task: Promise<T>): Promise<T> {
    this.legOpens.push(task);
    return task;
  }

  /** The analytics of this run: its events name who serves each stage (`stagedAnalytics`). */
  readonly analytics: RunAnalytics;

  /** `host` is a factory because the runner's host closes over the run it serves. */
  constructor(private readonly deps: RunnerDeps, host: (run: Run) => RunHost, readonly shape: RunShape) {
    this.analytics = stagedAnalytics(deps.analytics, shape.lineUp);
    this.id = deps.newSessionId();
    this.providerId = transcriptionProvider(shape.plan).id;
    this.startedAt = deps.clock.now();
    this.host = host(this);
    this.stack = new ResourceStack(deps.clock, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, (f) =>
      reportWarning('SessionRunner', `Releasing ${f.name} failed: ${f.message}`, { dedupeKey: `release:${f.name}` }));
    // The mute port throwing must not escape an adapter's event: it reads as muted ("send nothing"), reported once.
    let muteFailed = false;
    const muted = (): boolean => {
      try {
        return deps.micMuted?.get() ?? false;
      } catch (error) {
        if (!muteFailed) {
          muteFailed = true;
          reportError('SessionRunner', `Reading the microphone mute for agent text failed: ${describeCause(error)}`, { cause: error, dedupeKey: 'agentTextPorts' });
        }
        return true;
      }
    };
    // Whether a socket takes agent text is the provider's, decided at Start (Soniox's own setting, `buildSoniox`): the run
    // sends whenever the gates below allow, and a socket that did not ask refuses silently (spec 2026-11-05 §4.3).
    this.agentTextFeed = new AgentTextFeed({
      legs: shape.legs,
      // The microphone reaches its socket: not while muted (capture delivers nothing), and then always in automatic
      // turns, in a manual mode only while the key is held (`send`).
      micOpen: () => !muted() && (shape.turnMode === 'auto' || this.turn?.isOpen === true),
      session: (leg) => this.sessions.get(leg),
      report: (error) => reportError('SessionRunner', `A session did not take agent text: ${describeCause(error)}`, { cause: error, dedupeKey: 'agentText' }),
    });
    // The speed setting, read once here and used for the whole run; absent, off. A port that throws reads as off, reported once.
    this.speed = (() => {
      try {
        return deps.speed?.read() ?? SPEED_OFF;
      } catch (error) {
        reportError('SessionRunner', `The speed port threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'port:speed' });
        return SPEED_OFF;
      }
    })();
    this.reviewSpeech = shape.reviewSpeech === true && deps.speechReview !== undefined;
    this.speechOptimizer = shape.optimizeSpeech === true && !shape.textOnly && shape.optimizeModel !== undefined
      ? new SpeechOptimizer({
          clock: deps.clock,
          signal: this.signal,
          direction: shape.pair,
          target: shape.optimizeModel,
          ...(shape.shared.words ? { words: shape.shared.words } : {}),
          ...(shape.optimizePrompt !== undefined ? { customPrompt: shape.optimizePrompt } : {}),
          heard: (leg, ref) => this.reviewView(leg).item(ref).source,
          voiceGone: (leg) => this.terminalTtsVoices.has(leg),
          canSpeak: (leg, ref) => !this.ending && !this.reviewSkipped.has(reviewKey(leg, ref)),
          onSpoken: (leg, ref, text) => this.agentTextFeed.spokenText(leg, ref, text),
          onChange: () => { if (!this.ending) this.publishReview(); },
        })
      : undefined;
    this.reviewOutcomes = new SpeechOutcomes(deps.clock, (id, outcome) => deps.speechReview?.outcome?.(id, outcome));
    // The speech unit's own ceiling for fixed speed, read once with the speed (the shape is frozen at start).
    const { speedLimit } = capabilitiesOf(shape, 'speech');
    this.speedFacts = new SpeedFacts({
      conversation: (leg) => this.conversations.get(leg),
      speed: () => this.speed,
      ...(speedLimit !== undefined ? { speedLimit } : {}),
      backlogS: (voice) => deps.playback.backlogS?.(voice) ?? 0,
      clock: deps.clock,
      frame: (leg, frame) => deps.frames?.frame(leg, frame),
    });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * Steps 1–8 of "A run". Throws a `RefusedError`, a `LegOpenError`, or the
   * abort; the caller ends the run. The promise is kept on `this.opening` so
   * `close()` can wait for it (F3) — `open()` itself stays sync so the field
   * is set before anything else can observe this run as started.
   */
  open(): Promise<void> {
    const opening = this.runOpen();
    this.opening = opening;
    return opening;
  }

  private async runOpen(): Promise<void> {
    const { shape, deps, host } = this;
    const { plan } = shape;
    // Every provider any running leg's own plan names (a mixed run runs a full plan and a transcriber-alone one).
    const providers: AnyProvider[] = [];
    for (const legPlan of [plan, ...shape.legs.map((leg) => planForLeg(shape, leg))]) {
      for (const p of providersIn(legPlan)) if (!providers.includes(p)) providers.push(p);
    }

    const refusal = gate(shape, deps.platform);
    if (refusal) throw new RefusedError(refusal);

    host.step('checking');
    // Each provider's credentials, read from its own account; a leased one's are replaced by its lease's below.
    const keys = new Map<string, (leg: LegName) => unknown>();
    for (const p of providers) {
      const account = accountOf(shape, p);
      const credentials = readCredentials(p, account.settings, account.credentials, shape.auth);
      if (isMissing(credentials)) {
        const code = credentials.code ?? ('credentials_missing' satisfies RunNoticeCode);
        // It names the provider whose key or sign-in is missing: in a plan of two, the notice opens that one's account row.
        const params = namingProvider(code, credentials.params, p.id);
        throw new RefusedError({ code, message: credentials.missing, ...(params ? { params } : {}) });
      }
      keys.set(p.id, () => credentials);
    }
    const keyFor = (p: AnyProvider, leg: LegName): unknown => keys.get(p.id)!(leg);
    const models = new Map<string, readonly ModelOption[]>();
    for (const p of providers) {
      const readiness = await this.untilAborted(deps.ensureReady(p, shape, this.signal));
      this.throwIfAborted();
      if (readiness.state !== 'ready') {
        throw new RefusedError(readiness.state === 'not-ready'
          // The provider's own code puts its reason into words; `not_ready` wraps an uncoded one.
          ? { code: readiness.code ?? ('not_ready' satisfies RunNoticeCode), message: readiness.reason, ...(readiness.params ? { params: readiness.params } : {}) }
          : { code: 'not_ready' satisfies RunNoticeCode, message: `readiness is ${readiness.state}` });
      }
      models.set(p.id, readiness.models);
    }
    // The run's own answer (F2): a model-choosing builder reads the list its settings component was shown.

    // Each provider's settings for this run: its account's, with what its `prepare` overrides.
    const accounts: Record<string, PlanAccount> = { ...shape.accounts };
    const notices: RunNotice[] = [];
    for (const p of providers) {
      if (!p.session?.prepare) continue;
      host.step('preparing');
      const settings = accountOf(shape, p).settings;
      // A `prepare` that ignores its signal no longer holds a stop. It holds
      // nothing to release, and `persist` applies only once it has returned.
      const prepared: Prepared<unknown> = await this.untilAborted(p.session.prepare(shape, settings, this.signal));
      this.throwIfAborted();
      if (prepared.override) accounts[p.id] = { ...accounts[p.id], settings: { ...(settings as object), ...prepared.override } };
      if (prepared.persist) deps.persistIfUnchanged(p, settings, prepared.persist);
      if (prepared.notice) notices.push(prepared.notice);
    }

    const contexts = contextsFor(shape);
    // Whether any leg speaks, told to every builder: Soniox asks for agent text on it when its own setting is on (spec 2026-11-05 §4.3).
    const speaks = shape.legs.some((leg) => contexts[leg]!.speech);
    // What a unit's builders are handed, less which leg each builds: the run answers that by leg, below.
    // Each unit reads its own provider's models; the rest is the same for every unit.
    // The line-up is the one frozen at start, handed over only when a line-up names the stages of this run
    // (`lineUpStored`: the stored one, or the one shown where this device runs before one is stored): a builder
    // never reads the line-up store. This device's local models are the live port, read when a unit builds.
    const { reversed: _byDirection, ...common } = shape.shared;
    const sharedOf = (unit: PlannedUnit): Omit<SharedSettings, 'reversed'> => ({
      ...common,
      speed: this.speed,
      models: models.get(unit.provider.id)!,
      speaks,
      ...(shape.legs.length === 2 ? { bothLegs: true } : {}),
      ...(shape.legs.length === 2 && !!shape.translateSides
        && (shape.translateSides.speaker !== false) !== (shape.translateSides.participant !== false) ? { sidesDiffer: true } : {}),
      ...(shape.lineUpStored ? { lineUp: shape.lineUp } : {}),
      ...(deps.localModels ? { localModels: deps.localModels } : {}),
      ...(deps.nativeModels ? { nativeModels: deps.nativeModels } : {}),
    });
    const configs: Partial<Record<LegName, PlanConfigs>> = {};
    for (const leg of shape.legs) {
      // Which leg this is, told outright: a same-language pair (en → en) gives both legs one direction, which no direction test can tell apart.
      const built = buildPlan(planForLeg(shape, leg), contexts[leg]!, { accounts }, (unit): SharedSettings => ({
        ...sharedOf(unit),
        ...(planForLeg(shape, leg).speechApart ? { speechApart: { legSpeaks: contexts[leg]!.speech } } : {}),
        reversed: () => leg === 'participant',
      }));
      if ('refused' in built) {
        throw new RefusedError({
          code: built.code ?? ('build_refused' satisfies RunNoticeCode),
          message: built.refused,
          ...(built.params ? { params: built.params } : {}),
          leg,
        });
      }
      configs[leg] = built;
    }
    // Each provider's cross-leg checks, over its own unit's configs: once per unit, over the legs that run it
    // (`admitChecks`). `admit` is handed what that unit's builders were (`sharedOf`), less which leg each built: this
    // device's local models among it, which the local provider budgets by.
    for (const check of admitChecks(shape)) {
      const legsOfCheck = Object.entries(check) as Array<[LegName, PlannedUnit]>;
      const first = legsOfCheck[0][1];
      const admitted = first.provider.session!.admit!(Object.fromEntries(legsOfCheck.map(([leg, planned]) => [leg, configs[leg]!.get(planned)])), sharedOf(first));
      if (admitted !== true && 'refused' in admitted) {
        throw new RefusedError({
          code: admitted.code ?? ('admit_refused' satisfies RunNoticeCode),
          message: admitted.refused,
          ...(admitted.params ? { params: admitted.params } : {}),
        });
      }
      // The third answer (#619): a leg it names runs that config instead; the legs stay as built.
      if (admitted !== true && 'configs' in admitted) {
        for (const [leg, planned] of legsOfCheck) {
          const adjusted = admitted.configs[leg];
          if (adjusted) configs[leg] = new Map(configs[leg]!).set(planned, adjusted);
        }
      }
    }
    // The first leg's models, as before per-side plans (my leg's recognition names the run's); a later leg adds only
    // what that one does not name, so a mixed run still names the translating leg's translation and speech models.
    const modelsOfRun: Record<string, unknown> = {};
    for (const leg of shape.legs) {
      for (const [key, value] of Object.entries(describePlan(planForLeg(shape, leg), configs[leg]!))) {
        if (!(key in modelsOfRun)) modelsOfRun[key] = value;
      }
    }
    this.models = modelsOfRun as typeof this.models;

    host.step('opening');
    // A voice's queue going idle ends its agent text segment. The runner calls `playback.clear()` before
    // `close()`, so a stop still closes an open segment while the sessions are open.
    const offVoiceIdle = deps.playback.onVoiceIdle?.((voice) => this.agentTextFeed.voiceIdle(voice));
    if (offVoiceIdle) this.stack.defer('agent text', offVoiceIdle);
    // Each clip playback enqueues is reported to the run's speed record (frames and the end-of-run summaries).
    const offClipReport = deps.playback.onClipReport?.((r) => {
      try {
        this.speedFacts.report(r);
        this.recordFailing = false;
      } catch (error) {
        // A hot path: the ok → failing transition is reported, not every clip of the streak.
        if (!this.recordFailing) {
          this.recordFailing = true;
          reportWarning('SessionRunner', `A speed report could not be recorded: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:record' });
        }
      }
    });
    if (offClipReport) this.stack.defer('speed reports', offClipReport);
    if (this.reviewSpeech) {
      const offClipEnd = deps.playback.onClipEnd?.((voice, key, how) => this.reviewOutcomes.ended(voice, key, how));
      if (offClipEnd) this.stack.defer('clip ends', offClipEnd);
    }
    // Stretching may be switched off after every clip has drained: no report follows, so playback says so itself.
    const offStretchOff = deps.playback.onStretchOff?.((voice) => {
      try {
        this.speedFacts.stretchOff(voice);
      } catch (error) {
        reportWarning('SessionRunner', `A speed stretch-off could not be recorded: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:record' });
      }
    });
    if (offStretchOff) this.stack.defer('speed stretch-off', offStretchOff);
    const punctuate = this.punctuatorForRun();
    for (const leg of shape.legs) {
      const conversation = new Conversation({
        leg,
        session: this.id,
        languages: contexts[leg]!.direction,
        clock: deps.clock,
        punctuate,
        retention: retentionFor(deps.replayAudio?.get() ?? shape.keepReplayAudio),
        onDiagnostic: (d) => reportWarning('SessionRunner', `${leg}: ${d.message}`, { dedupeKey: `conversation:${d.code}` }),
      });
      this.conversations.set(leg, conversation);
      // Punctuation fill-in changes L1 without another adapter event: keep the waiting review text in step.
      const offReviewText = conversation.subscribe(() => { if (this.reviewHeld.size > 0 || this.speechOptimizer) this.publishReview(); });
      this.stack.defer('review text watch', offReviewText);
    }
    for (const notice of notices) this.conversations.get(shape.legs[0])!.notice({ severity: 'warning', ...notice });

    // Both legs at once (D23) where the provider of the unit that transcribes starts both; otherwise the composite adapter per leg.
    // A plan of one unit hands its provider's `startBoth` the legs itself; a plan of several goes through the composite.
    const sole = plan.units.length === 1 ? plan.units[0] : undefined;
    // A mixed run (the sides differ in Translate) starts each leg on its own: never one shared/simultaneous start.
    const together = shape.legs.length === 2 && planForLeg(shape, 'speaker') === planForLeg(shape, 'participant')
      && !!unitFor(plan, 'transcription').provider.session?.startBoth;
    // Each lease's release slot, reserved beneath the sources it follows: the
    // stack unwinds last in first out, so the legs' sessions and then their
    // sources — the microphone, the system audio, the tab — close before the
    // lease's release goes out (spec: "released after they have closed"). A
    // lease never acquired releases nothing.
    const leases = providers.filter((p) => p.session?.acquire).map((provider) => {
      const slot: { provider: AnyProvider; lease?: Resources<unknown>; ran: boolean } = { provider, ran: false };
      this.stack.defer('lease', () => {
        slot.ran = true;
        return slot.lease?.release();
      });
      return slot;
    });
    // Every leg's source before a lease is minted (Stage 2 Kizuna Soniox,
    // ruling 9): a source that fails after `acquire` would leave a lease no
    // stream ever started, which the backend's sweeps never reach — the next
    // Start 409-locked until its initial expiry (75 s, 195 s with `par_stt`).
    // Opened first, it fails before any key is minted. `startBoth` takes
    // both sources at once, so it opens them first too.
    const sources = leases.length > 0 || together ? await this.openSources() : null;

    for (const slot of leases) {
      const p = slot.provider;
      // A notice of this lease about the sign-in names the provider whose lease it is.
      const named = <N extends RunNotice>(notice: N): N => {
        const params = namingProvider(notice.code, notice.params, p.id);
        return params === notice.params ? notice : { ...notice, params };
      };
      const resources = await p.session!.acquire!(shape, accountOf({ accounts }, p).settings, {
        signal: this.signal,
        cancellationCause: () => this.cancellationCause,
        clock: deps.clock,
        // `close()` sets `ending` before it aborts; an abort listener that
        // reacts by calling this must not re-end a run already ending.
        end: (ended, o) => {
          if (this.ending) return;
          const notice = named(ended);
          // One notice for the lease, on the first leg (Stage 2 Kizuna Soniox,
          // ruling 7): it covers every leg, and the same sentence twice in Both
          // says nothing more.
          this.conversations.get(shape.legs[0])?.notice({ severity: 'error', ...notice });
          // Ruling 8: a lease end is an error to analytics, as the old
          // client's budget exhaustion was (`ManagedSonioxSession.ts:166-173`),
          // unless the lease calls it the normal end of a segment — which the
          // old client deliberately never tracked (`:158-161`).
          // Filed under the provider whose lease ended: beside another provider's text, that is not the one that transcribes.
          if (!o?.expected) {
            this.analytics.track('api_error', {
              provider: p.id, error_message: redact(notice.message), error_code: notice.code,
              error_type: apiErrorType(notice.code), channel: shape.legs[0],
            });
          }
          host.end({ reason: 'lease-ended', notice });
        },
        // The lease's wire traffic (`session.*`), in the first leg's Logs — its
        // release's outcome too, while the run unwinds (choice 4).
        frame: (frame) => deps.frames?.frame(shape.legs[0], frame),
        // The lease runs inside `opening`, so that is the step it returns to.
        waiting: (on) => host.step(on ? 'waiting' : 'opening'),
      }).catch((error: unknown) => {
        // A start the service refused for the sign-in: the same refusal, naming the provider.
        if (!(error instanceof AdapterStartError)) throw error;
        const params = namingProvider(error.code, error.params, p.id);
        throw params === error.params ? error : new AdapterStartError(error.message, error.code, params, { cause: error.cause });
      });
      slot.lease = resources;
      // An `acquire` that outlived `close()`'s bounded wait finds its slot
      // already run: a `defer` on an unwound stack releases it at once.
      if (slot.ran) this.stack.defer('lease', () => resources.release());
      this.throwIfAborted();
      keys.set(p.id, (leg) => resources.credentials(leg));
      if (resources.budget) this.budget = resources.budget;
    }
    // The run's legs become the conversation once nothing before the adapters
    // can refuse the start: a refused lease leaves the last conversation on
    // screen (choice 3). A provider with neither a lease nor `startBoth` hands
    // them over before its legs open, as before.
    // A mixed run (one side only transcribes, spec 2026-12-12 per-side Translate §8) says which side.
    const sides = transcribedOnlySidesOf(shape);
    host.conversations(this.conversations, {
      provider: this.providerId, stages: shape.lineUp, models: this.models, startedAt: this.startedAt,
      ...(sides ? { transcribedOnlySides: sides } : {}),
    });

    // Every leg's credentials from every provider, read before any leg starts: a lease that cannot give one fails
    // the start, not a leg.
    const legKeys = new Map<LegName, ReadonlyMap<string, unknown>>();
    for (const leg of shape.legs) legKeys.set(leg, new Map(providers.map((p): [string, unknown] => [p.id, keyFor(p, leg)])));
    const request = <C, K>(leg: LegName, config: C, credentials: K): StartRequest<C, K> => ({
      context: contexts[leg]!,
      config,
      credentials,
      clock: deps.clock,
      signal: this.signal,
      punctuate,
      // The run's speed facts: a voice whose streams fix their speed asks them (design §6.5).
      pacing: this.speedFacts,
      // One source for both legs: in Both either side may refer to the screen (spec 2026-10-22 §3.1).
      ...(shape.frames ? { frames: shape.frames } : {}),
    });

    const planRequest = (leg: LegName) => ({
      ...request(leg, configs[leg]!, (unit: PlannedUnit) => legKeys.get(leg)!.get(unit.provider.id)),
      ...(this.speechOptimizer ? { speechOptimizer: this.speechOptimizer } : {}),
    });
    if (together) {
      const events = { speaker: this.eventsFor('speaker'), participant: this.eventsFor('participant') };
      let sessions: Record<LegName, AdapterSession>;
      try {
        if (sole) {
          const requests = Object.fromEntries(shape.legs.map((leg) => [leg, request(leg, configs[leg]!.get(sole), legKeys.get(leg)!.get(sole.provider.id))])) as Record<LegName, StartRequest<unknown, unknown>>;
          sessions = await sole.provider.session!.startBoth!(requests, events);
        } else {
          sessions = await startCompositeBoth(plan, { speaker: planRequest('speaker'), participant: planRequest('participant') }, events);
        }
      } catch (error) {
        // A provider that knows which leg failed says so; otherwise the start is the first leg's.
        if (error instanceof LegStartError) throw new LegOpenError(error.leg, error.cause, 'adapter');
        throw new LegOpenError(shape.legs[0], error, 'adapter');
      }
      this.sharedConnection = sessions.speaker.info.shared === true;
      for (const leg of shape.legs) this.stack.defer(`${leg} session`, () => sessions[leg].stop());
      this.throwIfAborted();
      shape.legs.forEach((leg, i) => this.connect(leg, sources![i], sessions[leg]));
    } else {
      await Promise.all(shape.legs.map((leg, i) => this.opened(this.openLeg(leg, planRequest(leg), sources?.[i]))));
    }
    this.throwIfAborted();
    // The network back (spec 2026-11-05 reconnect §4.2): a session waiting out a reconnect's backoff tries now. Undone as the run unwinds.
    const offOnline = deps.network?.onOnline(() => this.networkRestored());
    if (offOnline) this.stack.defer('network watch', offOnline);
    this.liveSince = deps.clock.now();
  }

  /** Ends the run: decide nothing more, close an open turn, abort, wait for a leg still opening, unwind, finalize the legs, say each leg stopped, wait (bounded) for fill-in. */
  async close(result: RunEnd): Promise<void> {
    const endedAt = this.deps.clock.now();
    this.ending = true;
    this.endSpeechReview();
    this.reconnectsCut(result, endedAt);
    if (this.turn?.close()) this.hold(false);
    this.cancellationCause ??= result.reason;
    this.controller.abort(new Error('the run ended'));
    // A `start()` / `startBoth` / `openSource` / `acquire` still in flight
    // finishes (and defers its release) before we unwind, so every resource
    // lands on the stack in the right order and is released in the right
    // order — including relative to `stop()` resolving (F3, D22).
    await this.awaitOpening();
    await this.stack.unwind();
    for (const conversation of this.conversations.values()) conversation.finalizeAll();
    this.frameSpeed();
    this.frameStopped(result, endedAt);
    // Fill-in lands through `Conversation`'s own jobs, not `onEvent`; nothing
    // legitimate depends on the run still accepting events past this point.
    this.finished = true;
    await this.settled();
  }

  /**
   * One Logs line per leg once the unwind is done — after whatever its
   * adapter framed of its own ending — as every old client's `disconnect()`
   * logged `session.closed` (Stage 2 session end, ruling 2 (i); choices 1,
   * 2). Only once the run reached its opening step — a refusal, or a stop
   * while it checked, opened no leg — and not after `abandon()`: the page is
   * going away. Why it stopped (the run's reason, and its notice's code and
   * leg), the leg's last state, and the time from Start to the stop; never
   * the notice's words, which may quote a provider.
   */
  private frameStopped(result: RunEnd, endedAt: number): void {
    if (this.finished || this.conversations.size === 0) return;
    const { reason, notice } = result;
    for (const leg of this.shape.legs) {
      this.deps.frames?.frame(leg, {
        direction: 'out',
        type: 'session.stopped',
        payload: {
          reason,
          ...(notice?.code ? { code: notice.code } : {}),
          ...(notice?.leg ? { leg: notice.leg } : {}),
          state: this.legStates.get(leg) ?? null,
          elapsedMs: endedAt - this.startedAt,
        },
      });
    }
  }

  /** `pagehide`: decide nothing more, close an open turn, abort, fire every release now, finalize the legs (spec: "Stopping, and closing the window"). */
  abandon(): void {
    this.ending = true;
    this.endSpeechReview();
    if (this.turn?.close()) this.hold(false);
    this.cancellationCause ??= 'page-hidden';
    this.controller.abort(new Error('the page went away'));
    this.stack.abandon();
    // As `close()` does: a page restored from the back/forward cache must
    // not show a segment still open.
    for (const conversation of this.conversations.values()) conversation.finalizeAll();
    this.finished = true;
  }

  /** A press (D14): opens a turn under manual turns once the run is live. */
  press(): void {
    const session = this.sessions.get('speaker');
    if (this.ending || this.liveSince === null || this.shape.turnMode === 'auto' || !session || this.turn?.isOpen) return;
    this.turn = new Turn(this.deps.clock.now());
    session.beginTurn();
    this.hold(true);
  }

  /** A release: the turn's voice decides between ending and cancelling it. */
  release(): void {
    const turn = this.turn;
    const session = this.sessions.get('speaker');
    if (!turn || !session) return;
    const outcome = turn.close();
    if (!outcome) return;
    this.hold(false);
    if (outcome === 'end') session.endTurn();
    else session.cancelTurn();
    this.analytics.track('push_to_talk_used', {
      session_id: this.id,
      hold_duration_ms: this.deps.clock.now() - turn.startedAt,
      mode: this.shape.turnMode === 'push-to-translate' ? 'push-to-translate' : 'push-to-talk',
    });
  }

  /**
   * The speaker's voice is fed into processing: once live and until ending —
   * push-to-translate sends the original voice out while the key is up — but
   * under push-to-talk only while a turn is held (`send`).
   */
  speakerAudioInUse(): boolean {
    if (this.ending || this.liveSince === null) return false;
    return this.shape.turnMode !== 'push-to-talk' || this.turn?.isOpen === true;
  }

  /** The reconnecting legs whose adapter reports attempts: what the running state carries to the status line. */
  reconnectProgress(): Partial<Record<LegName, ReconnectProgress>> {
    const progress: Partial<Record<LegName, ReconnectProgress>> = {};
    for (const [leg, drop] of this.drops) if (drop.attempt !== undefined) progress[leg] = { attempt: drop.attempt, since: drop.since };
    return progress;
  }

  /** The `playback_speed` events the run owes at its end: one per voice that played. Pure; the runner sends them. */
  speedSummaries(): PlaybackSpeedSummary[] {
    try {
      return this.speedFacts.summaries(this.speed);
    } catch (error) {
      reportWarning('SessionRunner', `The speed summaries could not be made: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:summaries' });
      return [];
    }
  }

  /** The ref still open and each voice's summary, into the session log, once the unwind is done. */
  private frameSpeed(): void {
    try {
      this.speedFacts.emitSummaryFrames();
    } catch (error) {
      reportWarning('SessionRunner', `The speed summary could not be logged: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:frames' });
    }
  }

  /** For `translation_session_end`: the reconnects that came back, the time down across them, and whether the run ended because one gave up. */
  reconnectTotals(): { count: number; downMs: number; failed: boolean } {
    return { ...this.totals };
  }

  /** Each leg's conversation as it stands, speaker first (the shape's order): what auto-save reads once this run has ended. */
  legs(): readonly Leg[] {
    return [...this.conversations.values()].map((conversation) => conversation.snapshot());
  }

  /** Translation I hear switched (#595): only a run started speaking the other side's translation follows it — one started without has no speech to switch on. */
  setParticipantSpeech(on: boolean): void {
    if (this.ending || !this.shape.participantSpeech) return;
    // Off drops the participant voice's queued speech (playback clears its queue). Its agent text segment ends
    // first, so a fill-in of the killed TTS segment never sends the dropped words, whichever lands first
    // (spec 2026-11-05 §4.2): playback's own idle then finds nothing open.
    if (!on) this.agentTextFeed.voiceIdle('participant');
    this.sessions.get('participant')?.setSpeech?.(on);
  }

  /** Folds one clip into L1, holds it for review when its effective voice is the speaker's, or queues it on the outlets. */
  private onAudio(leg: LegName, event: Extract<AdapterEvent, { kind: 'audio' }>): void {
    const conversation = this.conversations.get(leg);
    const { ref, pcm, voice, speed, tailOf } = event.payload;
    if (this.ending) {
      // Recorded for replay only. What was not sent stays out of the replay too.
      const owner = ref ?? tailOf;
      const unsent = this.reviewSpeech && (voice ?? leg) === 'speaker' && (owner === undefined || !this.isApproved(leg, owner));
      const l1Event = this.l1AudioEvent(leg, event);
      if (unsent) conversation?.applyWithheld(l1Event);
      else conversation?.apply(l1Event);
      return;
    }
    // Its speed facts come from its own row, on this leg, whichever voice reads it.
    const facts = this.clipFacts(leg, ref, pcm, voice ?? leg, speed);
    if (this.reviewSpeech && (voice ?? leg) === 'speaker') {
      this.reviewAudio(leg, event, facts);
      return;
    }
    this.play(leg, event.payload, facts, this.entryOf(leg, ref, conversation?.applyAudio(this.l1AudioEvent(leg, event))));
    if (this.reviewSpeech && ref !== undefined) this.replayRanges(leg, reviewKey(leg, ref));
  }

  /** Both numbers of a speech entry L1 just recorded. Read at once: a later Clear moves the two apart. */
  private entryOf(leg: LegName, ref: number | undefined, l1: number | undefined): SpeechEntry | undefined {
    if (ref === undefined || l1 === undefined) return undefined;
    return { l1, adapter: this.conversations.get(leg)?.adapterIndex(ref, l1) ?? l1 };
  }

  /** Queues a clip of the reviewed sentence `owner`, and keeps count of it for that sentence's row. */
  private playReviewed(leg: LegName, owner: number, payload: AudioPayload, facts: ClipFacts | undefined, entry: SpeechEntry | undefined, after?: number | null): void {
    // A clip without a ref has no L1 entry to number it: numbered here, so playback's word on it finds its sentence.
    const index = payload.ref === undefined ? this.reviewUnnamed++ : entry?.l1;
    const unnamed = payload.ref === undefined ? `${leg}:none:${index!}` as const : undefined;
    this.reviewOutcomes.queued(leg, owner, () => this.reviewView(leg).item(owner).id, unnamed, after);
    this.play(leg, payload, facts, entry, index);
  }

  /** Queues a clip. The outlets it plays on decide whether, and where, its text goes (spec 2026-11-05 §4.1). */
  private play(leg: LegName, payload: AudioPayload, facts: ClipFacts | undefined, entry: SpeechEntry | undefined, index = entry?.l1): void {
    const outlets = this.deps.playback.audio(leg, payload.ref, payload.pcm, payload.voice, facts, index);
    this.agentTextFeed.audio(leg, payload, outlets, entry?.adapter);
  }

  /** A clip in the speaker's voice under review: its sentence's decision, or a wait for one. */
  private reviewAudio(leg: LegName, event: Extract<AdapterEvent, { kind: 'audio' }>, facts: ClipFacts | undefined): void {
    const owner = event.payload.ref ?? event.payload.tailOf;
    if (owner === undefined) this.holdUnowned(leg, event.payload, facts);
    else this.reviewOwned(leg, owner, event, facts);
  }

  /** A clip of the sentence `owner`: it plays, is dropped, or waits, as that sentence was sent, skipped, or neither. */
  private reviewOwned(leg: LegName, owner: number, event: Extract<AdapterEvent, { kind: 'audio' }>, facts: ClipFacts | undefined): void {
    const conversation = this.conversations.get(leg);
    const l1Event = this.l1AudioEvent(leg, event);
    const { ref, pcm } = event.payload;
    const key = reviewKey(leg, owner);
    this.synthesisClips.set(key, (this.synthesisClips.get(key) ?? 0) + 1);
    if (this.reviewSkipped.has(key)) {
      // Keep its clip identity, without pcm: skipped audio is not replayable.
      conversation?.applyWithheld(l1Event);
      this.reviewOutcomes.dropped(leg, owner, this.reviewView(leg).item(owner).id);
      return;
    }
    if (this.isApproved(leg, owner)) {
      if (this.speechOptimizer && this.hasBlockingEarlier(leg, owner)) {
        // Approved out of order: hold until earlier non-skipped optimized sentences finished synthesis or resolved.
        const entry = this.entryOf(leg, ref, conversation?.applyWithheld(l1Event));
        const deferred = this.reviewDeferred.get(key) ?? { leg, ref: owner, clips: [], bytes: 0 };
        deferred.clips.push({ payload: event.payload, facts, entry });
        deferred.bytes += pcm.byteLength;
        this.reviewDeferred.set(key, deferred);
        this.reviewPendingBytes += pcm.byteLength;
        this.expireReviewAudio();
        this.publishReview();
        return;
      }
      this.reviewEarlyApproved.delete(key);
      if (this.speechOptimizer) {
        if (this.synthesisDone.has(key)) this.reviewOrderReleased.add(key);
        else this.reviewStreaming.add(key);
      }
      this.playReviewed(leg, owner, event.payload, facts, this.entryOf(leg, ref, conversation?.applyAudio(l1Event)));
      this.replayRanges(leg, key);
      this.flushOrderedReview(leg);
      return;
    }
    // Not decided yet, or its content changed after Send: the clip waits for a review.
    this.reviewApproved.delete(key);
    this.reviewEarlyApproved.delete(key);
    // A corrected row's earlier deferred clips move back with its new clips into one waiting entry (bytes stay counted once).
    const earlierDeferred = this.reviewDeferred.get(key);
    if (earlierDeferred) {
      this.reviewDeferred.delete(key);
      this.holdFor(leg, owner, earlierDeferred.clips, earlierDeferred.bytes);
    }
    const entry = this.entryOf(leg, ref, conversation?.applyWithheld(l1Event));
    this.holdFor(leg, owner, [{ payload: event.payload, facts, entry }], pcm.byteLength);
    this.reviewPendingBytes += pcm.byteLength;
    this.expireReviewAudio();
    this.publishReview();
  }

  /** The sentence was sent, and still reads as it did then: one L1 no longer has does not. */
  private isApproved(leg: LegName, ref: number, view?: ReviewView): boolean {
    const approved = this.reviewApproved.get(reviewKey(leg, ref));
    if (approved === undefined) return false;
    const current = (view ?? this.reviewView(leg)).item(ref);
    return current.source === approved.source && current.translation === approved.translation;
  }

  /** Skipped, by the user, a Clear or a full buffer: whatever was decided before, nothing more of it plays. */
  private markSkipped(key: string): void {
    this.reviewSkipped.add(key);
    this.reviewApproved.delete(key);
    this.reviewEarlyApproved.delete(key);
    this.reviewStreaming.delete(key);
    this.reviewRanges.delete(key);
  }

  /** Adds clips to a sentence's wait; the caller counts them in `reviewPendingBytes`. */
  private holdFor(leg: LegName, ref: number, clips: readonly HeldAudio[], bytes: number): void {
    const key = reviewKey(leg, ref);
    const pending = this.reviewHeld.get(key) ?? { leg, ref, clips: [], bytes: 0 };
    pending.clips.push(...clips);
    pending.bytes += bytes;
    this.reviewHeld.set(key, pending);
  }

  /**
   * A clip no sentence owns, and no adapter says whose end it is: the end of the last sentence, or the start of the
   * next, whose text is not here yet (Gemini Live Translate). It waits for the next sentence, so Send on the last one
   * never lets out words the user has not seen; when none comes, `settleUnowned` decides.
   */
  private holdUnowned(leg: LegName, payload: AudioPayload, facts: ClipFacts | undefined): void {
    if (isSilence(payload.pcm)) return;
    const after = this.reviewLatest.get(leg) ?? null;
    const unowned: UnownedReview = this.reviewUnowned.get(leg) ?? { after, clips: [], bytes: 0, cancel: null };
    unowned.clips.push({ payload, facts, entry: undefined, after, at: this.deps.clock.now() });
    unowned.bytes += payload.pcm.byteLength;
    this.reviewUnowned.set(leg, unowned);
    if (after !== null) this.reviewOutcomes.tail(leg, after, true);
    this.reviewPendingBytes += payload.pcm.byteLength;
    // Before the first translation there is no sentence to give it to: it waits for that one, however long.
    if (after !== null && !unowned.cancel) this.armUnowned(leg, unowned, REVIEW_TAIL_MS);
    this.expireReviewAudio();
  }

  private armUnowned(leg: LegName, unowned: UnownedReview, ms: number): void {
    unowned.cancel = this.deps.clock.setTimeout(() => {
      unowned.cancel = null;
      this.settleUnowned(leg, unowned);
    }, ms);
  }

  /**
   * No translation opened within the wait of the oldest clips. Nothing said since the last sentence: they are its end,
   * and take its decision. Something was: they may be that one's speech, unseen, so they wait longer and are dropped.
   */
  private settleUnowned(leg: LegName, unowned: UnownedReview): void {
    const { after, clips } = unowned;
    if (after === null) return;
    const now = this.deps.clock.now();
    const next = this.reviewView(leg).saidSince(after);
    const wait = next ? REVIEW_NEXT_MS : REVIEW_TAIL_MS;
    const waiting = clips.findIndex((clip) => now - clip.at < wait);
    const due = clips.splice(0, waiting === -1 ? clips.length : waiting);
    const bytes = due.reduce((n, clip) => n + clip.payload.pcm.byteLength, 0);
    unowned.bytes -= bytes;
    this.reviewPendingBytes -= bytes;
    if (clips.length > 0) this.armUnowned(leg, unowned, clips[0].at + wait - now);
    else this.reviewUnowned.delete(leg);
    if (due.length > 0 && next) {
      this.reviewOutcomes.lostPiece(leg, after);
      this.sayUnmatched(leg);
    } else {
      for (const { payload, facts } of due) this.reviewOwned(leg, after, { kind: 'audio', payload }, facts);
    }
    if (clips.length === 0) this.reviewOutcomes.tail(leg, after, false);
  }

  /** Forgets a leg's unowned clips and their wait; answers them, for whoever takes them. */
  private releaseUnowned(leg: LegName): UnownedReview | undefined {
    const unowned = this.reviewUnowned.get(leg);
    unowned?.cancel?.();
    this.reviewUnowned.delete(leg);
    if (unowned && unowned.after !== null) this.reviewOutcomes.tail(leg, unowned.after, false);
    return unowned;
  }

  /** A translation opened on `leg`: the clips waiting for one wait with it. */
  private takeUnowned(leg: LegName, ref: number): void {
    this.reviewLatest.set(leg, ref);
    const unowned = this.releaseUnowned(leg);
    if (!unowned) return;
    this.holdFor(leg, ref, unowned.clips, unowned.bytes);
    this.publishReview();
  }

  /** Tells the user that speech which may be a sentence they sent did not play. */
  private sayUnmatched(leg: LegName): void {
    this.conversations.get(leg)?.degraded(
      'review_audio_unmatched' satisfies RunNoticeCode,
      'Review before speaking did not play a short piece of speech, because it may belong to a sentence you did not send.',
    );
  }

  /** Replays buffered speech ranges after their clips were queued; retains them for later clips of the row. */
  private replayRanges(leg: LegName, key: string): void {
    const ranges = this.reviewRanges.get(key);
    if (!ranges) return;
    for (const payload of ranges) this.agentTextFeed.ranges(leg, payload);
  }

  /** A waiting sentence's clips are dropped: its row says so, and so does the row of a sent one whose end they may hold. */
  private dropHeld({ leg, ref, clips }: PendingReview): void {
    this.reviewOutcomes.dropped(leg, ref, this.reviewView(leg).item(ref).id);
    this.dropUnnamed(leg, clips);
  }

  private dropUnnamed(leg: LegName, clips: readonly HeldAudio[]): void {
    for (const { after } of clips) if (after != null) this.reviewOutcomes.lostPiece(leg, after);
  }

  /** Drops whole waiting sentences, oldest first, until pending audio fits; they stay skipped and are never sent. */
  private expireReviewAudio(): void {
    if (this.reviewPendingBytes <= MAX_PENDING_REVIEW_BYTES) return;
    const legs = new Set<LegName>();
    for (const [key, pending] of this.reviewHeld) {
      if (this.reviewPendingBytes <= MAX_PENDING_REVIEW_BYTES) break;
      this.reviewPendingBytes -= pending.bytes;
      this.markSkipped(key);
      this.reviewHeld.delete(key);
      this.dropHeld(pending);
      legs.add(pending.leg);
    }
    for (const [key, pending] of this.reviewDeferred) {
      if (this.reviewPendingBytes <= MAX_PENDING_REVIEW_BYTES) break;
      this.reviewPendingBytes -= pending.bytes;
      this.markSkipped(key);
      this.reviewDeferred.delete(key);
      this.dropHeld(pending);
      legs.add(pending.leg);
    }
    for (const [leg, unowned] of this.reviewUnowned) {
      if (this.reviewPendingBytes <= MAX_PENDING_REVIEW_BYTES) break;
      this.reviewPendingBytes -= unowned.bytes;
      this.dropUnnamed(leg, unowned.clips);
      this.releaseUnowned(leg);
      legs.add(leg);
    }
    for (const leg of legs) {
      this.conversations.get(leg)?.notice({
        severity: 'warning',
        code: 'review_audio_expired' satisfies RunNoticeCode,
        message: 'Review before speaking skipped waiting sentences because its audio buffer filled; skipped speech is not played.',
      });
    }
    for (const leg of legs) this.flushOrderedReview(leg);
    // Here, not left to the L1 watch: that one publishes only while a sentence still waits.
    this.publishReview();
  }

  /** Reads a leg's L1 once, for as many of its sentences as the caller asks about. */
  private reviewView(leg: LegName): ReviewView {
    const snapshot = this.conversations.get(leg)?.snapshot();
    const segments = snapshot?.segments ?? [];
    const translations = new Map<number, Segment>();
    const others = new Map<number, Segment>();
    const byOrigin = new Map<string, Segment>();
    const byId = new Map<string, Segment>();
    let lastSource: Segment | undefined;
    // The first of each, as L1 opened them.
    const first = <K>(map: Map<K, Segment>, key: K, segment: Segment) => { if (!map.has(key)) map.set(key, segment); };
    for (const segment of segments) {
      if (segment.side === 'translation') {
        first(translations, segment.ref, segment);
        continue;
      }
      first(others, segment.ref, segment);
      if (segment.origin !== undefined) first(byOrigin, segment.origin, segment);
      byId.set(segment.id, segment);
      lastSource = segment;
    }
    let pairs: ReturnType<typeof this.reviewPairs> | undefined;
    const sourceOf = (translation: Segment | undefined): Segment | undefined => {
      if (!translation || !snapshot) return undefined;
      if (translation.origin !== undefined) return byOrigin.get(translation.origin);
      // Once a view: the cache checks every segment to answer.
      pairs ??= this.reviewPairs(snapshot, DEFAULT_PAIRING);
      const paired = pairs.get(translation.id);
      return paired === undefined ? undefined : byId.get(paired);
    };
    return {
      item: (ref) => {
        const translation = translations.get(ref) ?? others.get(ref);
        const raw = translation?.text ?? '';
        const baseReady = translation?.side === 'translation' && translation.final && raw.trim().length > 0;
        const opt = this.speechOptimizer?.itemFor(leg, ref);
        const original = translation?.side === 'translation' ? raw : opt?.raw ?? raw;
        return {
          leg,
          ref,
          ...(translation?.side === 'translation' ? { id: translation.id } : {}),
          source: sourceOf(translation)?.text ?? '',
          translation: opt ? opt.text : raw,
          // Against the whole row, which may be longer than the part that was polished.
          ...(opt && !opt.pending && original !== opt.text ? { originalTranslation: original } : {}),
          ...(opt ? { optimized: true } : {}),
          ready: opt?.pending ? false : baseReady && (!opt || (opt.text.trim().length > 0 && (!this.terminalTtsVoices.has(leg) || this.reviewHeld.has(reviewKey(leg, ref)) || this.reviewDeferred.has(reviewKey(leg, ref))))),
          ...(opt?.pending ? { optimizing: true } : {}),
        };
      },
      saidSince: (ref) => {
        if (!lastSource) return false;
        const translation = translations.get(ref);
        const from = sourceOf(translation) ?? translation;
        return from === undefined || segments.indexOf(lastSource) > segments.indexOf(from);
      },
    };
  }

  /** Publishes the waiting speaker sentences, with the latest source and translation text from each row's L1, when that changed. */
  private publishReview(): void {
    const port = this.deps.speechReview;
    // Polished without review: nothing waits for the user, and nothing of review shows.
    if (!port || !this.reviewSpeech || (this.speechOptimizer && this.ending)) return;
    const views = new Map<LegName, ReviewView>();
    let refs: Array<{ leg: LegName; ref: number }> = [...this.reviewHeld.values()];
    if (this.speechOptimizer) {
      // A sentence being polished has no TTS clips yet; list it from its optimization too, oldest ref first per leg.
      const merged = new Map<string, { leg: LegName; ref: number }>();
      for (const { leg, ref } of refs) merged.set(reviewKey(leg, ref), { leg, ref });
      for (const { leg, ref } of this.speechOptimizer.reviewRefs()) {
        const key = reviewKey(leg, ref);
        const view = views.get(leg) ?? this.reviewView(leg);
        views.set(leg, view);
        if (this.reviewSkipped.has(key) || this.isApproved(leg, ref, view)) continue;
        if (this.terminalTtsVoices.has(leg) && !this.reviewHeld.has(key) && !this.reviewDeferred.has(key)) {
          // Synthesis on this voice is already permanently gone: mark unsent and abort, never offer a dead Send.
          this.retireReviewSpeech(leg, ref);
          continue;
        }
        merged.set(key, { leg, ref });
      }
      refs = [...merged.values()].sort((a, b) => (a.leg === b.leg ? a.ref - b.ref : 0));
    }
    const items = refs.map(({ leg, ref }) => {
      const view = views.get(leg) ?? this.reviewView(leg);
      views.set(leg, view);
      return view.item(ref);
    });
    const last = this.reviewPublished;
    if (items.length === last.length && items.every((item, i) => sameReviewItem(item, last[i]))) return;
    this.reviewPublished = items;
    port.update(items);
  }

  /** The user lets the waiting sentence's audio play; later clips of its row/ref play at once while its reviewed content is unchanged. */
  approveSpeech(leg: LegName, ref: number): void {
    if (this.ending) return;
    const view = this.reviewView(leg);
    const item = view.item(ref);
    if (!item.ready) return;
    const key = reviewKey(leg, ref);
    if (this.reviewSkipped.has(key)) return;
    const pending = this.reviewHeld.get(key);
    if (!pending && this.terminalTtsVoices.has(leg) && !this.reviewDeferred.has(key)) {
      this.retireReviewSpeech(leg, ref);
      this.publishReview();
      return;
    }
    this.reviewApproved.set(key, { source: item.source, translation: item.translation });
    if (!pending) {
      // Optimizer-only item ready before TTS delivered audio: Send still advances review and releases later clips.
      if (this.speechOptimizer) {
        if (this.synthesisDone.has(key)) {
          // Row's synthesis already finished (e.g. before a fresh approval following an edit): release its barrier now.
          this.reviewStreaming.delete(key);
          this.reviewOrderReleased.add(key);
        } else {
          this.reviewEarlyApproved.set(key, { leg, ref });
        }
        this.flushOrderedReview(leg);
      }
      this.publishReview();
      return;
    }
    this.reviewHeld.delete(key);
    // Merge clips already deferred for this ref so re-approving a corrected sentence never drops earlier PCM.
    const existingDeferred = this.reviewDeferred.get(key);
    const merged: PendingReview = existingDeferred
      ? { leg, ref, clips: [...existingDeferred.clips, ...pending.clips], bytes: existingDeferred.bytes + pending.bytes }
      : pending;
    if (existingDeferred) this.reviewDeferred.delete(key);
    // Bytes stay counted in reviewPendingBytes across a held<->deferred transfer; releaseReviewClips subtracts on release.
    if (this.speechOptimizer && this.hasBlockingEarlier(leg, ref)) {
      // Earlier sentence still synthesizing or undecided: keep these approved clips for in-order release.
      this.reviewDeferred.set(key, merged);
      this.publishReview();
      return;
    }
    this.releaseReviewClips(leg, ref, merged, item.id);
    this.flushOrderedReview(leg);
    this.publishReview();
  }

  /** Optimized speech offsets index the polished text, not L1's raw translation: never give them to L1's row or karaoke. */
  private l1AudioEvent(leg: LegName, event: Extract<AdapterEvent, { kind: 'audio' }>): Extract<AdapterEvent, { kind: 'audio' }> {
    const ref = event.payload.ref;
    if (ref === undefined || !this.speechOptimizer?.itemFor(leg, ref)) return event;
    const { range: _range, ...payload } = event.payload;
    return { ...event, payload };
  }

  /** True when an earlier non-skipped, non-released sentence could still be spoken on `leg` and must go first. */
  private hasBlockingEarlier(leg: LegName, ref: number): boolean {
    const optimizer = this.speechOptimizer;
    if (!optimizer) return false;
    const candidates = new Set<number>();
    const note = (l: LegName, r: number) => { if (l === leg && r < ref) candidates.add(r); };
    for (const p of this.reviewHeld.values()) note(p.leg, p.ref);
    for (const p of this.reviewDeferred.values()) note(p.leg, p.ref);
    for (const e of this.reviewEarlyApproved.values()) note(e.leg, e.ref);
    for (const r of optimizer.reviewRefs()) note(r.leg, r.ref);
    const view = this.reviewView(leg);
    for (const earlier of [...candidates].sort((a, b) => a - b)) {
      const otherKey = reviewKey(leg, earlier);
      if (this.reviewSkipped.has(otherKey) || this.reviewOrderReleased.has(otherKey)) continue;
      // Invalidated early approvals keep blocking until a fresh Send or Skip; streaming rows block until synthesis ends.
      if (this.reviewStreaming.has(otherKey)) return true;
      if (this.reviewHeld.has(otherKey) || this.reviewDeferred.has(otherKey) || this.reviewEarlyApproved.has(otherKey)) return true;
      const item = view.item(earlier);
      if (item.optimizing || item.ready) return true;
    }
    return false;
  }

  /** Queues an already-approved sentence's clips to playback and lets any now-unblocked later deferred refs follow. */
  private releaseReviewClips(leg: LegName, ref: number, pending: PendingReview, itemId: string | undefined): void {
    const view = this.reviewView(leg);
    const conversation = this.conversations.get(leg);
    const key = reviewKey(leg, ref);
    let unmatched = false;
    this.reviewPendingBytes = Math.max(0, this.reviewPendingBytes - pending.bytes);
    for (const { payload, facts, entry, after } of pending.clips) {
      // It may be the end of the sentence before, and that one was not sent: it cannot play, and the user is told.
      if (after != null && !this.isApproved(leg, after, view)) {
        unmatched = true;
        continue;
      }
      if (payload.ref !== undefined && entry !== undefined) conversation?.restoreSpeechPcm(payload.ref, entry.l1, payload.pcm);
      this.playReviewed(leg, ref, payload, facts, entry, after);
      // After each clip, so a later clip advancing `sentTo` cannot discard an earlier clip's fill-in.
      this.replayRanges(leg, key);
    }
    if (unmatched) {
      this.reviewOutcomes.dropped(leg, ref, itemId);
      this.sayUnmatched(leg);
    }
    this.reviewEarlyApproved.delete(key);
    if (this.speechOptimizer) {
      if (this.synthesisDone.has(key)) {
        this.reviewStreaming.delete(key);
        this.reviewOrderReleased.add(key);
      } else {
        this.reviewStreaming.add(key);
      }
    }
  }

  /** Releases approved optimized clips whose earlier blockers resolved or were skipped; keeps sentence order. */
  private flushOrderedReview(leg: LegName): void {
    if (!this.speechOptimizer || this.reviewDeferred.size === 0) return;
    const entries = [...this.reviewDeferred.values()].filter((p) => p.leg === leg).sort((a, b) => a.ref - b.ref);
    for (const pending of entries) {
      const key = reviewKey(leg, pending.ref);
      if (!this.reviewDeferred.has(key)) continue;
      if (this.reviewSkipped.has(key)) {
        this.reviewDeferred.delete(key);
        this.reviewPendingBytes -= pending.bytes;
        this.dropHeld(pending);
        continue;
      }
      if (this.hasBlockingEarlier(leg, pending.ref)) continue;
      this.reviewDeferred.delete(key);
      const item = this.reviewView(leg).item(pending.ref);
      if (!this.isApproved(leg, pending.ref)) {
        // Content changed after Send: back to waiting for a fresh decision rather than playing stale words.
        // Bytes stay counted in reviewPendingBytes (counted while deferred); merge into one held entry.
        const existing = this.reviewHeld.get(key);
        if (existing) {
          existing.clips.push(...pending.clips);
          existing.bytes += pending.bytes;
        } else this.holdFor(leg, pending.ref, pending.clips, pending.bytes);
        continue;
      }
      this.releaseReviewClips(leg, pending.ref, pending, item.id);
    }
  }

  /** Synthesis of an optimized row ended: release its held/deferred clips if approved, unblock later rows, or retire a row with zero audio. */
  private onReviewSynthesisEnded(leg: LegName, ref: number): void {
    if (!this.reviewSpeech) return;
    const key = reviewKey(leg, ref);
    this.synthesisDone.add(key);
    if (this.reviewSkipped.has(key)) return;
    if (!this.speechOptimizer) {
      // Ordinary review: row synthesis is over — a row approved before any clip arrived that ended with zero clips is unsent.
      if (this.reviewApproved.has(key) && !this.reviewHeld.has(key) && !this.reviewDeferred.has(key) && (this.synthesisClips.get(key) ?? 0) === 0) {
        this.retireReviewSpeech(leg, ref);
      }
      this.publishReview();
      return;
    }
    if (this.isApproved(leg, ref) && !this.hasBlockingEarlier(leg, ref)) {
      const deferred = this.reviewDeferred.get(key);
      const held = this.reviewHeld.get(key);
      if (deferred || held) {
        this.reviewDeferred.delete(key);
        this.reviewHeld.delete(key);
        const merged: PendingReview = {
          leg, ref,
          clips: [...(deferred?.clips ?? []), ...(held?.clips ?? [])],
          bytes: (deferred?.bytes ?? 0) + (held?.bytes ?? 0),
        };
        this.releaseReviewClips(leg, ref, merged, this.reviewView(leg).item(ref).id);
      } else {
        this.reviewStreaming.delete(key);
        this.reviewOrderReleased.add(key);
      }
    }
    // Synthesis produced no audio at all and none is retained: nothing can ever be sent for it, so never block the queue.
    const reviewedRow = this.reviewApproved.has(key) || this.reviewEarlyApproved.has(key) || this.speechOptimizer.itemFor(leg, ref) !== undefined;
    if (reviewedRow && (this.synthesisClips.get(key) ?? 0) === 0 && !this.reviewHeld.has(key) && !this.reviewDeferred.has(key)) {
      this.retireReviewSpeech(leg, ref);
    }
    this.flushOrderedReview(leg);
    this.publishReview();
  }

  /** Marks a sentence unsent when its synthesis was lost: never left offering Send, never holding dead audio. */
  private retireReviewSpeech(leg: LegName, ref: number): void {
    const key = reviewKey(leg, ref);
    if (this.reviewSkipped.has(key)) return;
    const pending = this.reviewHeld.get(key);
    const deferred = this.reviewDeferred.get(key);
    this.markSkipped(key);
    this.reviewHeld.delete(key);
    this.reviewDeferred.delete(key);
    if (pending) {
      this.reviewPendingBytes -= pending.bytes;
      this.dropHeld(pending);
    }
    if (deferred) {
      this.reviewPendingBytes -= deferred.bytes;
      this.dropHeld(deferred);
    }
    if (!pending && !deferred) this.reviewOutcomes.dropped(leg, ref, this.reviewView(leg).item(ref).id);
    this.speechOptimizer?.cancel(leg, ref);
  }

  /** The user drops the waiting sentence's audio; later clips of its row/ref are dropped too. */
  skipSpeech(leg: LegName, ref: number): void {
    if (this.ending) return;
    const key = reviewKey(leg, ref);
    const pending = this.reviewHeld.get(key);
    const deferred = this.reviewDeferred.get(key);
    this.markSkipped(key);
    // No clip of it yet: its row says it was not sent all the same.
    if (!pending && !deferred && this.speechOptimizer?.itemFor(leg, ref)) this.reviewOutcomes.dropped(leg, ref, this.reviewView(leg).item(ref).id);
    this.speechOptimizer?.cancel(leg, ref);
    this.reviewHeld.delete(key);
    this.reviewDeferred.delete(key);
    if (pending) {
      this.reviewPendingBytes -= pending.bytes;
      this.dropHeld(pending);
      // A clip here may be the end of the sentence before: unless that one was skipped too, the user is told.
      if (pending.clips.some(({ after }) => after != null && !this.reviewSkipped.has(reviewKey(leg, after)))) this.sayUnmatched(leg);
    }
    if (deferred) {
      this.reviewPendingBytes -= deferred.bytes;
      this.dropHeld(deferred);
    }
    this.flushOrderedReview(leg);
    this.publishReview();
  }

  /** Live Clear: drops waiting clips and remembers their rows as skipped, so later clips stay discarded. */
  clearWaitingReview(): void {
    for (const { leg, ref } of this.speechOptimizer?.reviewRefs() ?? []) this.markSkipped(reviewKey(leg, ref));
    this.speechOptimizer?.cancelAll();
    for (const key of this.reviewHeld.keys()) this.markSkipped(key);
    if (this.reviewSpeech || this.speechOptimizer) {
      // A translation already closed may not have a clip yet: mark its ref too, so a late clip cannot recreate the bar with no text.
      // Polished, with review or without: one still being translated is never polished once it closes.
      for (const [leg, conversation] of this.conversations) {
        for (const segment of conversation.snapshot().segments) {
          if (segment.side === 'translation') this.markSkipped(reviewKey(leg, segment.ref));
        }
      }
    }
    this.dropWaitingReview();
  }

  /** Teardown: drops everything waiting. What was sent stays known, for the clips that still arrive while the run stops (`onAudio`). */
  private endSpeechReview(): void {
    // A sentence none of whose speech has come, sent or not: nothing of it will play. Without review, rows keep no mark.
    if (this.reviewSpeech) for (const { leg, ref } of this.speechOptimizer?.reviewRefs() ?? []) {
      const key = reviewKey(leg, ref);
      if (this.reviewSkipped.has(key) || this.reviewHeld.has(key) || this.reviewDeferred.has(key)) continue;
      if (this.isApproved(leg, ref) && !this.reviewEarlyApproved.has(key)) continue;
      this.reviewOutcomes.dropped(leg, ref, this.reviewView(leg).item(ref).id);
    }
    this.speechOptimizer?.close();
    this.dropWaitingReview();
    this.reviewOutcomes.close();
    this.reviewRanges.clear();
  }

  /** Nothing that waits will play. What playback still has ends when it is cleared, and it says so (`onClipEnd`). */
  private dropWaitingReview(): void {
    this.reviewEarlyApproved.clear();
    this.reviewOrderReleased.clear();
    this.reviewStreaming.clear();
    this.synthesisDone.clear();
    for (const deferred of this.reviewDeferred.values()) this.dropHeld(deferred);
    this.reviewDeferred.clear();
    for (const pending of this.reviewHeld.values()) this.dropHeld(pending);
    this.reviewHeld.clear();
    for (const [leg, unowned] of [...this.reviewUnowned]) {
      this.dropUnnamed(leg, unowned.clips);
      this.releaseUnowned(leg);
    }
    this.reviewPendingBytes = 0;
    this.reviewPublished = [];
    this.deps.speechReview?.clear();
  }

  /** Typed text for the speaker leg, when the transcribing unit takes text. Blank once trimmed: nothing to send, for any provider. */
  sendText(text: string): void {
    const session = this.sessions.get('speaker');
    if (this.ending || this.liveSince === null || !capabilitiesOf(this.shape, 'transcription').textInput || !session || !text.trim()) return;
    session.appendText(text);
    this.analytics.track('text_input_sent', { session_id: this.id, provider: this.providerId, text_length: text.length });
  }

  /** A manual turn's key gates the original-voice route: push-to-translate closes it while held, push-to-talk opens it only while held (the routing's `gate`). */
  private hold(held: boolean): void {
    if (this.shape.turnMode !== 'auto') this.deps.playback.held(held);
  }

  /** The run's punctuator, decided once (`RunnerDeps.punctuationReady`). */
  private punctuatorForRun(): Punctuator | undefined {
    const { deps } = this;
    if (!deps.punctuate || !deps.punctuationReady) return deps.punctuate;
    try {
      return deps.punctuationReady() ? deps.punctuate : undefined;
    } catch (error) {
      reportWarning('SessionRunner', `The punctuationReady port threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'port:punctuationReady' });
      return undefined;
    }
  }

  /** Every leg's source, in parallel; one that fails names its leg (D22). */
  private openSources(): Promise<Source[]> {
    return Promise.all(this.shape.legs.map((leg) => this.opened((async () => {
      try {
        return await this.openSource(leg);
      } catch (error) {
        if (this.signal.aborted) throw error;
        throw new LegOpenError(leg, error, 'source');
      }
    })())));
  }

  private async openLeg(leg: LegName, request: StartRequest<PlanConfigs, (unit: PlannedUnit) => unknown>, opened?: Source): Promise<void> {
    let stage: LegOpenError['stage'] = 'source';
    try {
      const source = opened ?? await this.openSource(leg);
      stage = 'adapter';
      this.setLegState(leg, 'opening');
      const session = await startComposite(planForLeg(this.shape, leg), request, this.eventsFor(leg), leg);
      this.stack.defer(`${leg} session`, () => session.stop());
      this.throwIfAborted();
      this.connect(leg, source, session);
    } catch (error) {
      if (this.signal.aborted) throw error;
      throw new LegOpenError(leg, error, stage);
    }
  }

  private async openSource(leg: LegName): Promise<Source> {
    const source = await this.deps.openSource(leg, this.signal);
    this.stack.defer(`${leg} source`, () => source.stop());
    this.throwIfAborted();
    // Subscribed as soon as the source resolves (D22): a capture that ends or
    // degrades while its leg is still opening must still be heard, not lost
    // waiting for `connect()`. The conversations already exist — `openSource`
    // runs after `host.step('opening')`.
    const conversation = this.conversations.get(leg)!;
    this.stack.defer(`${leg} end watch`, source.onEnded((reason) =>
      this.legEnded(leg, 'source-ended', { code: 'source_ended' satisfies RunNoticeCode, message: `The ${leg} capture ended: ${reason}` })));
    this.stack.defer(`${leg} degradation watch`, source.onDegraded(({ code, message, params, severity, lifetime }) =>
      conversation.degraded(code, message, { params, severity, lifetime })));
    return source;
  }

  private connect(leg: LegName, source: Source, session: AdapterSession): void {
    this.sessions.set(leg, session);
    // Switched off while the run was starting.
    if (leg === 'participant' && this.shape.participantSpeech && this.deps.participantSpeech?.get() === false) session.setSpeech?.(false);
    if (leg === 'speaker' || this.transport === undefined) this.transport = session.info.transport;
    this.stack.defer(`${leg} capture`, source.onPcm((pcm) => this.send(leg, session, pcm)));
    // A leg that said `reconnecting` before its start settled (split Both: its
    // socket opened before the other leg's did) is not live yet: its own
    // `reconnected` says when it is.
    if (this.legStates.get(leg) !== 'reconnecting') this.setLegState(leg, 'live');
    this.analytics.track('connection_status', { status: 'connected', provider: this.providerId, channel: leg });
  }

  /** The participant leg and automatic turns stream everything; manual turns send only while the key is held. */
  private send(leg: LegName, session: AdapterSession, pcm: Int16Array): void {
    if (this.ending) return;
    if (leg === 'speaker' && this.shape.turnMode !== 'auto') {
      if (!this.turn?.isOpen) return;
      this.turn.add(pcm);
    }
    // What goes to recognition is what History records (spec §5.3): after the key's gate, before the adapter.
    this.deps.audioTap?.pcm(leg, pcm);
    // Per chunk: an adapter that throws is reported when it starts failing,
    // and the throw never reaches the source's delivery.
    try {
      session.appendAudio(pcm);
      this.appendFailing.delete(leg);
    } catch (error) {
      if (!this.appendFailing.has(leg)) {
        reportError('SessionRunner', `The ${leg} adapter did not take audio: ${describeCause(error)}`, { cause: error, dedupeKey: `append:${leg}` });
      }
      this.appendFailing.add(leg);
    }
  }

  /**
   * A leg whose reconnect was refused for the sign-in: the same event, its notice naming the provider that
   * transcribes (the leg's connection is that provider's). Any other event as it is.
   */
  private namingItsProvider(event: AdapterEvent): AdapterEvent {
    if (event.kind !== 'failed') return event;
    const { giveUp, runStage, code } = event.payload;
    // A stage another unit serves failed for its account (a text model's key refused, its credit spent): the notice
    // names that stage's provider, so that its action opens that provider's row in Accounts and keys.
    if (runStage !== undefined && code !== undefined && STAGE_ACCOUNT_CODES.has(code)) {
      return { ...event, payload: { ...event.payload, params: { ...event.payload.params, provider: this.providerOf(runStage) } } };
    }
    if (!giveUp) return event;
    const params = namingProvider(code, giveUp.params, this.providerId);
    return params === giveUp.params ? event : { ...event, payload: { ...event.payload, giveUp: { ...giveUp, params } } };
  }

  /**
   * The provider an adapter's error is filed under: the one whose unit serves the stage the event came from, when
   * the composite says which (a plan whose transcription and translation are separate units); otherwise the one
   * that transcribes, which the run is named by.
   */
  private providerOf(stage: RunStage | undefined): string {
    return stage === undefined ? this.providerId : unitFor(this.shape.plan, stage)?.provider.id ?? this.providerId;
  }

  /** A clip's speed facts. The speed-up may be lost, the speech may not: a failure plays the clip with none. */
  private clipFacts(leg: LegName, ref: number | undefined, pcm: Int16Array, voice: LegName, speed?: number): ClipFacts {
    try {
      const facts = this.speedFacts.facts(leg, ref, pcm, voice, speed);
      this.factsFailing = false;
      return facts;
    } catch (error) {
      // A hot path: the ok → failing transition is reported, not every clip of the streak.
      if (!this.factsFailing) {
        this.factsFailing = true;
        reportWarning('SessionRunner', `The speed facts of a clip could not be made; it plays without them: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:facts' });
      }
      // Fixed speed: the clip plays at its own speed, with no rate. Auto: without its engine factor the clip may already
      // be sped up by the provider: taking it at the cap adds no stretch on top of it, so the shared limit holds. Trimming still applies.
      return this.speed.mode === 'fixed' ? {} : { engine: this.speed.max };
    }
  }

  private eventsFor(leg: LegName): AdapterEvents {
    return eventsFrom((event) => this.onEvent(leg, event));
  }

  private onEvent(leg: LegName, heard: AdapterEvent): void {
    if (this.finished) return;
    if (heard.kind === 'frame') {
      this.deps.frames?.frame(leg, heard.payload);
      return;
    }
    const event = this.namingItsProvider(heard);
    if (event.kind === 'audio') {
      this.onAudio(leg, event);
      return;
    }
    // Polished `speechRanges` index the spoken text, not L1's raw translation text; keep them for playback/agent text only.
    if (event.kind !== 'speechRanges' || !this.speechOptimizer?.itemFor(leg, event.payload.ref)) {
      this.conversations.get(leg)?.apply(event);
    }
    if (this.ending) return;
    const { analytics } = this;
    const provider = this.providerId;
    switch (event.kind) {
      case 'loading':
        this.host.loading(leg, event.payload);
        return;
      case 'segmentText':
        this.agentTextFeed.rowText(leg, event.payload.ref, event.payload.text);
        return;
      case 'segmentOpened':
        if (this.reviewSpeech && event.payload.side === 'translation') {
          const { ref } = event.payload;
          this.reviewOutcomes.opened(leg, ref, () => this.reviewView(leg).item(ref).id);
          this.takeUnowned(leg, ref);
        }
        return;
      case 'speechEnded':
        this.onReviewSynthesisEnded(leg, event.payload.ref);
        return;
      case 'speechRanges': {
        const { ref } = event.payload;
        const key = reviewKey(leg, ref);
        // Kept for the clips still waiting; a skipped sentence has none.
        if (this.reviewSpeech && !this.reviewSkipped.has(key)) {
          this.reviewRanges.set(key, [...(this.reviewRanges.get(key) ?? []), event.payload]);
        }
        // Only queued clips take them, so a waiting or skipped clip's text never goes; the other voice's clips of the row do.
        this.agentTextFeed.ranges(leg, event.payload);
        return;
      }
      case 'reconnecting':
        this.agentTextFeed.reconnecting(leg);
        this.reconnecting(leg, event.payload);
        return;
      case 'reconnected':
        this.reconnected(leg, event.payload);
        return;
      case 'failed': {
        const { message, code } = event.payload;
        this.failedReconnect(leg, event.payload);
        analytics.track('api_error', { provider: this.providerOf(event.payload.runStage), error_message: redact(message), error_code: code, error_type: apiErrorType(code), channel: leg });
        // L1 already recorded the failure as an error notice on this leg.
        const params = event.payload.params ?? event.payload.giveUp?.params;
        this.host.end({ reason: 'leg-failed', notice: { code: code ?? ('leg_failed' satisfies RunNoticeCode), message, ...(params ? { params } : {}), leg } });
        return;
      }
      case 'degraded': {
        // Ruling 8: every adapter degradation but a lost screen reaches `api_error`, as the old
        // Soniox client's TTS failures did (`error_code: tts_<cause>`), counted
        // as the user is told: L1's window per leg and code
        // (`DEGRADED_DEDUPE_MS`). Soniox reports once per failure episode
        // already, so the window changes nothing there; LocalInference's
        // per-sentence and per-utterance failures would otherwise send one
        // event each. A source's degradation is not an adapter's: it tracks
        // nothing, as before.
        const { code, message, reason, terminal, lostRefs } = event.payload;
        if (terminal === true) {
          // Genuinely terminal voice loss only: later optimized results on this voice never offer a dead Send,
          // but already-synthesized clips (held or deferred) stay approvable and release in order.
          this.terminalTtsVoices.add(leg);
          // Review's alone: without it nothing waits, and new sentences on this voice are no longer polished (`voiceGone`).
          if (this.reviewSpeech) for (const entry of [...this.reviewEarlyApproved.values()]) {
            const key = reviewKey(entry.leg, entry.ref);
            if (entry.leg === leg && !this.reviewHeld.has(key) && !this.reviewDeferred.has(key)) this.retireReviewSpeech(entry.leg, entry.ref);
          }
          if (this.reviewSpeech) for (const r of this.speechOptimizer?.reviewRefs() ?? []) {
            const key = reviewKey(r.leg, r.ref);
            if (r.leg === leg && !this.reviewHeld.has(key) && !this.reviewDeferred.has(key)) this.retireReviewSpeech(r.leg, r.ref);
          }
          this.flushOrderedReview(leg);
          this.publishReview();
        } else if (code === 'tts_stopped') {
          // Recoverable drop (Soniox reconnects on its next speak): never mark the voice terminal.
          if (lostRefs !== undefined) {
            // Refs this drop actually discarded have finished synthesis on that socket: complete them normally,
            // which keeps and can release held/deferred PCM and retires only zero-audio reviewed rows.
            for (const ref of lostRefs) this.onReviewSynthesisEnded(leg, ref);
          } else if (event.payload.ref === undefined) {
            for (const entry of [...this.reviewEarlyApproved.values()]) {
              const key = reviewKey(entry.leg, entry.ref);
              if (entry.leg === leg && !this.reviewHeld.has(key) && !this.reviewDeferred.has(key)) this.retireReviewSpeech(entry.leg, entry.ref);
            }
            this.flushOrderedReview(leg);
            this.publishReview();
          }
          // Stream-specific failure on one ref (event.payload.ref, no lostRefs): the stream continues other rows and
          // row-level speechEnded settles zero-audio or retained rows, so no review item is retired here.
        }
        // `tts_segment_lost` (with or without ref) is ONE stretch/segment's loss, not the end of the row: later stretches
        // of the same row may still synthesize valid PCM, and row-level `speechEnded` retires it only if zero clips arrived.
        const key = `${leg}:${code}`;
        const now = this.deps.clock.now();
        const last = this.degradedTrackedAt.get(key);
        if (last !== undefined && now - last < DEGRADED_DEDUPE_MS) return;
        this.degradedTrackedAt.set(key, now);
        // A closed or hidden window is not the provider's error: its own
        // event only (spec 2026-10-22 §3.6), no title, no pixels.
        if (code === 'screen_context_lost') {
          analytics.track('screen_context_lost', { session_id: this.id, provider, channel: leg });
          return;
        }
        analytics.track('api_error', { provider: this.providerOf(event.payload.runStage), error_message: redact(message), error_code: reason ?? code, error_type: 'server', channel: leg });
        return;
      }
      case 'closed':
        this.legEnded(leg, 'leg-closed', { code: 'leg_closed' satisfies RunNoticeCode, message: `The ${leg} leg closed: ${event.payload.reason}` });
        return;
      default:
        return;
    }
  }

  /** A leg ended on its own: record why on the leg, and end the run. */
  private legEnded(leg: LegName, reason: RunEnd['reason'], notice: RunNotice): void {
    if (this.ending) return;
    this.conversations.get(leg)?.notice({ severity: 'error', ...notice });
    this.host.end({ reason, notice: { ...notice, leg } });
  }

  private setLegState(leg: LegName, state: LegState): void {
    this.legStates.set(leg, state);
    const drop = this.drops.get(leg);
    this.host.legState(leg, state, drop?.attempt !== undefined ? { attempt: drop.attempt, since: drop.since } : undefined);
  }

  /** The channel a reconnect event names: the leg, or `shared` for the one connection under both. */
  private channel(leg: LegName): ReconnectChannel {
    return this.sharedConnection ? 'shared' : leg;
  }

  /** Whether `leg`'s reconnect events count: a shared connection's arrive on both legs, and count once, from the speaker. */
  private counts(leg: LegName): boolean {
    return !this.sharedConnection || leg === 'speaker';
  }

  /**
   * What every reconnect event carries (spec 2026-11-05 reconnect §4.5), and the region the leg's session says it
   * dialled (`info.region`). None from a provider without regions, or for a drop before its leg's start settled.
   * `managed` is about the connection that dropped, which is the transcription's: whether it runs on a key of a
   * lease. A voice reports no drop of its own, so beside an own-key text side a hosted voice leaves it false; the
   * event's `stages` (`stagedAnalytics`) name the voice's provider.
   */
  private reconnectEvent(leg: LegName, managed: boolean) {
    const region = this.sessions.get(leg)?.info.region;
    return {
      session_id: this.id, provider: this.providerId, managed, channel: this.channel(leg), client: reconnectClient(this.deps.platform),
      ...(region !== undefined ? { region } : {}),
    };
  }

  /**
   * A drop's first `reconnecting` stamps when it came and tells analytics once (`connection_status` per leg,
   * as today; `connection_dropped` when the adapter said why); each attempt after it updates the attempt.
   */
  private reconnecting(leg: LegName, e: { attempt: number; drop?: DropInfo } | undefined): void {
    const known = this.drops.get(leg);
    if (known) {
      if (e) known.attempt = e.attempt;
      this.setLegState(leg, 'reconnecting');
      return;
    }
    const drop: Drop = { since: this.deps.clock.now(), ...(e ? { attempt: e.attempt } : {}) };
    this.drops.set(leg, drop);
    this.setLegState(leg, 'reconnecting');
    this.analytics.track('connection_status', { status: 'reconnecting', provider: this.providerId, channel: leg });
    if (e?.drop && this.counts(leg)) drop.sent = this.dropped(leg, e.drop, e.drop.retryable);
  }

  /** Sends `connection_dropped`, counting the drop among the run's: its index and kind, for the events after it. */
  private dropped(leg: LegName, drop: DropInfo, retryable: boolean): { index: number; managed: boolean } {
    const now = this.deps.clock.now();
    const index = ++this.dropCount;
    const last = this.reconnectedAt.get(leg);
    const network = this.deps.network;
    const online = network?.online();
    this.analytics.track('connection_dropped', {
      ...this.reconnectEvent(leg, drop.managed),
      cause: drop.cause,
      ...(drop.closeCode !== undefined ? { close_code: drop.closeCode } : {}),
      ...(drop.errorCode !== undefined ? { error_code: drop.errorCode } : {}),
      retryable,
      // A leg of `startBoth` may drop before every leg is live: nothing has elapsed yet.
      session_elapsed_ms: this.liveSince === null ? 0 : now - this.liveSince,
      drop_index: index,
      ...(last !== undefined ? { since_last_reconnect_ms: now - last } : {}),
      // A port that cannot tell says nothing of it; its type is sent as it answers, `unknown` too.
      ...(online !== undefined ? { online } : {}),
      ...(network ? { network: network.type() } : {}),
    });
    return { index, managed: drop.managed };
  }

  /**
   * The leg is live again; the totals count it. The notice and `connection_reconnected` only when the adapter
   * says how it came back (the shared reconnector's payload): Gemini and OpenAI keep their own reconnects as they are.
   */
  private reconnected(leg: LegName, info: ReconnectedInfo | undefined): void {
    const drop = this.drops.get(leg);
    this.drops.delete(leg);
    this.setLegState(leg, 'live');
    const now = this.deps.clock.now();
    if (info) {
      const last = this.restoredAt.get(leg);
      this.restoredAt.set(leg, now);
      // A flapping connection is told once (spec 2026-11-05 reconnect §4.2): a reconnect within the flap window of the one before adds no notice.
      if (last === undefined || now - last > FLAP_WINDOW_MS) {
        this.conversations.get(leg)?.notice({ severity: 'info', code: 'connection_restored' satisfies RunNoticeCode, message: 'Connection lost and restored' });
      }
    }
    if (!drop || !this.counts(leg)) return;
    const downMs = now - drop.since;
    this.totals.count += 1;
    this.totals.downMs += downMs;
    this.reconnectedAt.set(leg, now);
    if (!info || !drop.sent) return;
    const network = this.deps.network;
    this.analytics.track('connection_reconnected', {
      ...this.reconnectEvent(leg, drop.sent.managed),
      down_ms: downMs,
      attempts: info.attempts,
      credentials_reissued: info.credentialsReissued,
      reissue_ms: info.reissueMs,
      drop_index: drop.sent.index,
      budget_shared: info.budgetShared,
      ...(network ? { network: network.type() } : {}),
    });
  }

  /**
   * The leg failed, before `api_error`: its drop reaches analytics unless an open reconnect already sent it,
   * and a give-up as `connection_reconnect_failed`. A failure while it reconnected ends the run on a give-up —
   * the policy's verdict, or the failure itself from an adapter that reports none. A shared connection's
   * failure arrives on both legs in whichever order the adapter sends them: the first acts for the connection,
   * on the speaker's record (the one its drop was counted on), and the run ending ignores the second.
   */
  private failedReconnect(leg: LegName, e: Parameters<AdapterEvents['failed']>[0]): void {
    const key: LegName = this.sharedConnection ? 'speaker' : leg;
    const drop = this.drops.get(key);
    if (this.sharedConnection) this.drops.clear();
    else this.drops.delete(leg);
    // A give-up on a drop with no reconnect open (the session's reconnects used up) is a drop the policy took
    // up and refused: retryable. A drop that fails the leg outright was not worth retrying.
    const sent = drop?.sent ?? (e.drop ? this.dropped(key, e.drop, e.giveUp !== undefined && e.drop.retryable) : undefined);
    if (e.giveUp && sent) {
      this.analytics.track('connection_reconnect_failed', {
        ...this.reconnectEvent(key, sent.managed),
        // No reconnect was open: down no time.
        down_ms: drop ? this.deps.clock.now() - drop.since : 0,
        attempts: e.giveUp.attempts,
        reason: e.giveUp.reason,
        ...(e.giveUp.errorCode !== undefined ? { error_code: e.giveUp.errorCode } : {}),
        ...(e.giveUp.refusalCode !== undefined ? { refusal_code: e.giveUp.refusalCode } : {}),
        drop_index: sent.index,
      });
    }
    if (e.giveUp || drop) this.totals.failed = true;
  }

  /**
   * The run ends while a leg still reconnects: that reconnect ends with it, a lease end as `lease_ended`, any
   * other end as `stopped` (Review Focus 1, 5). No `failed` follows: the session's stop cancels its reconnector,
   * and an ending run decides nothing on events.
   */
  private reconnectsCut(result: RunEnd, endedAt: number): void {
    const reason = result.reason === 'lease-ended' ? 'lease_ended' : 'stopped';
    for (const [leg, drop] of this.drops) {
      if (!drop.sent || !this.counts(leg)) continue;
      this.analytics.track('connection_reconnect_failed', {
        ...this.reconnectEvent(leg, drop.sent.managed),
        down_ms: endedAt - drop.since,
        attempts: drop.attempt ?? 0,
        reason,
        drop_index: drop.sent.index,
      });
    }
    this.drops.clear();
  }

  /** The network is back: each connection hears it once; a session that throws neither reaches the port nor keeps the others from hearing it. */
  private networkRestored(): void {
    if (this.ending) return;
    for (const [leg, session] of this.sessions) {
      if (!this.counts(leg)) continue;
      try {
        session.networkRestored?.();
      } catch (error) {
        reportError('SessionRunner', `The ${leg} adapter did not take the network's return: ${describeCause(error)}`, { cause: error, dedupeKey: `networkRestored:${leg}` });
      }
    }
  }

  private async settled(): Promise<void> {
    const all = Promise.all([...this.conversations.values()].map((c) => c.settled()));
    await new Promise<void>((resolve) => {
      const cancel = this.deps.clock.setTimeout(resolve, this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      void all.then(() => { cancel(); resolve(); });
    });
  }

  private throwIfAborted(): void {
    if (this.signal.aborted) throw this.signal.reason ?? new Error('aborted');
  }

  /** `task`, or the abort, whichever comes first: a check that cannot be cancelled no longer holds a stop. */
  private untilAborted<T>(task: Promise<T>): Promise<T> {
    // On an abort the answer is dropped: observe it, so a late rejection is never unhandled.
    task.catch(() => {});
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(this.signal.reason ?? new Error('aborted'));
      if (this.signal.aborted) return onAbort();
      this.signal.addEventListener('abort', onAbort, { once: true });
      task.then(
        (value) => { this.signal.removeEventListener('abort', onAbort); resolve(value); },
        (error) => { this.signal.removeEventListener('abort', onAbort); reject(error); },
      );
    });
  }

  /**
   * Waits for `open()`'s own promise to settle, and then for every leg's
   * open still in flight, bounded by one timeout so a hung adapter that
   * ignores the signal cannot hold the stop forever: a leg still opening
   * when another failed is released before the run unwinds. What any of them
   * resolves or rejects to does not matter here — only that whatever it was
   * going to defer has had the chance to.
   */
  private awaitOpening(): Promise<void> {
    const opening = this.opening;
    if (!opening) return Promise.resolve();
    const all = opening.then(() => undefined, () => undefined).then(() => Promise.allSettled(this.legOpens));
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const cancel = this.deps.clock.setTimeout(finish, this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      void all.then(() => { cancel(); finish(); });
    });
  }
}
