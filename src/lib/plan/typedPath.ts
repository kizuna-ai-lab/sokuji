// src/lib/plan/typedPath.ts
//
// The speaker leg's own way for typed text, where the leg's units cannot take text (spec §4.3): the typed text is a
// source row of the leg, marked typed; a translation unit of the path's own, opened on the first typed text,
// translates it into translation rows of the leg; a voice of its own, when it has one, reads them. Its rows take
// negative refs, so they never meet a unit's. What fails on it is `degraded`, never `failed`: the leg goes on, and
// the next typed text tries again; it names the provider of the typed unit that said it (`provider`), which is none
// of the plan's stage units. `withRoute` gives a leg the path its route asks for.
import type { AdapterEvents, AdapterSession, Ref } from '../contract/adapter';
import type { SpeechEvents, SpeechSession } from '../contract/speech';
import type { SourceSnapshot, TranslationEvents, TranslationSession } from '../contract/translation';
import type { LegName } from '../conversation/types';
import { describeCause } from '../diagnostics/describeCause';
import { quietly } from './quietly';
import { createSpeechFeed, type SpeechFeed } from './speechFeed';
import type { TypedRoute } from './typed';
import type { PlannedUnit, PlanRequest } from './types';

export interface TypedPathParts {
  leg: LegName;
  request: PlanRequest;
  /** Where its rows go: the leg's events. A `CompositeLeg`'s `textEvents` when the leg's own voice reads them (case 3). */
  sink: AdapterEvents;
  /** Absent: rows only (Translate off). */
  translation?: PlannedUnit;
  /** A voice of its own (case 5); absent: the sink's voice reads, or nobody. Opened only when `request.context.speech`. */
  speech?: PlannedUnit;
}

/**
 * One translation session of the path, from its start until it stops or fails. `open`: its `open()` resolved, and
 * sources go to it as they come; until then they wait, in order. `refs`: the path's ref for each of its translations
 * still open, by the session's own ref; `origins`: the origin of each, by the path's ref.
 */
interface Translator {
  session: TranslationSession | null;
  open: boolean;
  waiting: SourceSnapshot[];
  readonly refs: Map<Ref, Ref>;
  readonly origins: Map<Ref, string>;
}

/** A call a unit may throw from or reject, as a promise: a throw before its first await rejects it. */
const call = async (run: () => Promise<void> | void): Promise<void> => run();

/** What the origin of a leg's typed text begins with: its n-th is `typed-<n>`. */
export const TYPED_ORIGIN = 'typed-';

/**
 * The row of a leg's `n`-th typed text, under `ref`: a source marked typed, its text as typed, closed at once.
 * Returns its origin, which its translations name.
 */
export function typedRow(sink: AdapterEvents, ref: Ref, n: number, text: string): string {
  const origin = `${TYPED_ORIGIN}${n}`;
  sink.segmentOpened({ ref, side: 'source', origin, typed: true });
  sink.segmentText({ ref, text });
  sink.segmentClosed({ ref, origin });
  return origin;
}

export class TypedPath {
  /** The path's one counter of rows, its sources' and its translations': -1, -2, … */
  private nextRef = -1;
  /** Typed texts so far: the n-th is the source of origin `typed-<n>`. */
  private typedCount = 0;
  /** The translation typed text goes to: none before the first typed text, and none after one fails until the next. */
  private translator: Translator | null = null;
  private voice: SpeechSession | null = null;
  /** `none`: no voice yet, or the last one was lost; the next typed text starts one. `closed`: the path stopped. */
  private voiceState: 'none' | 'live' | 'closed' = 'none';
  /** The voices started so far: the last is the current one, and what an earlier one says or how it ends is not heard. */
  private voices = 0;
  /** The speech switch, applied to a voice when it opens. */
  private speechOn = true;
  /** What the voice of its own is asked to read; null without one. */
  private readonly feed: SpeechFeed | null;
  private stopped = false;

  constructor(private readonly parts: TypedPathParts) {
    const target = () => parts.request.context.direction.target;
    // A voice of its own reads only into the leg's target, as a leg on its own does.
    this.feed = parts.speech ? createSpeechFeed({
      speak: (ref, text, span, language) => { if (language === target() && this.voiceState === 'live') this.voice!.speak(ref, text, span, language); },
      end: (ref) => { if (this.voiceState === 'live') this.voice!.endUtterance(ref); },
    }, target) : null;
  }

  /**
   * A typed text: its row at once, then, with a translation, the text closed to the translation (opened on the first).
   * Blank text is nothing: no row, no translation, no voice.
   */
  append(text: string): void {
    if (this.stopped || text.trim() === '') return;
    const { sink, translation } = this.parts;
    const origin = typedRow(sink, this.nextRef--, ++this.typedCount, text);
    if (!translation) return;
    this.openVoice();
    const source = text.trim();
    this.hand({ origin, text: source, stableLen: source.length, closed: true });
  }

  /** The speech switch: the voice's, now if it is open, else when it opens. */
  setSpeech(on: boolean): void {
    this.speechOn = on;
    if (this.voiceState === 'live') this.voice!.setOn(on);
  }

  /**
   * Stops the path with its leg: its translation and its voice, both asked before the first await. Nothing reaches the
   * leg after it. Never rejects: what its units say of their stop is nobody's to hear, and the path never fails the leg.
   */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.feed?.reset();
    const session = this.translator?.session;
    this.translator = null;
    const voice = this.voiceState === 'live' ? this.voice : null;
    this.voice = null;
    this.voiceState = 'closed';
    await Promise.allSettled([call(() => session?.stop()), call(() => voice?.close())]);
  }

  /** A source to the translation: started if there is none, handed now if it is open, else waiting in order. */
  private hand(source: SourceSnapshot): void {
    const translator = this.translator ?? this.startTranslation();
    if (!translator) return;
    if (translator.open) this.give(translator, source);
    else translator.waiting.push(source);
  }

  /** Starts a translation of the path's own, and opens it without waiting. Null when it cannot start (said `degraded`). */
  private startTranslation(): Translator | null {
    const { leg, request } = this.parts;
    const unit = this.parts.translation!;
    const translator: Translator = { session: null, open: false, waiting: [], refs: new Map(), origins: new Map() };
    this.translator = translator;
    let session: TranslationSession;
    try {
      session = unit.unit.startTranslation!({
        leg,
        context: { ...request.context, speech: false },
        config: request.config.get(unit),
        credentials: request.credentials(unit),
        clock: request.clock,
        signal: request.signal,
      }, this.translationEvents(translator));
    } catch (error) {
      this.lose(translator, describeCause(error), error);
      return null;
    }
    translator.session = session;
    // It said `failed` while it started.
    if (this.translator !== translator) {
      quietly(() => session.stop());
      return null;
    }
    call(() => session.open()).then(() => {
      if (this.translator !== translator) return;
      translator.open = true;
      const { waiting } = translator;
      translator.waiting = [];
      for (const source of waiting) if (this.translator === translator) this.give(translator, source);
    }, (error: unknown) => this.lose(translator, describeCause(error), error));
    return translator;
  }

  /** A source to an open translation; one that throws is a translation lost. */
  private give(translator: Translator, source: SourceSnapshot): void {
    try {
      translator.session!.source(source);
    } catch (error) {
      this.lose(translator, describeCause(error), error);
    }
  }

  /**
   * The translation can translate no more (it said `failed`, or could not start or open): it is stopped, unheard;
   * the rows it left open are closed as they stand, and what waited for it is dropped; the leg is told, `degraded`.
   * The next typed text starts another. Nothing is said once the path has stopped, nor of an end the run's
   * cancelling caused.
   */
  private lose(translator: Translator, message: string, cause?: unknown): void {
    if (this.stopped || this.translator !== translator) return;
    this.translator = null;
    const { session } = translator;
    if (session) quietly(() => session.stop());
    for (const ref of [...translator.refs.keys()]) this.closeTranslation(translator, ref);
    if (this.parts.request.signal.aborted) return;
    this.parts.sink.degraded({ code: 'typed_text_failed', message, ...(cause === undefined ? {} : { cause }), runStage: 'translation', provider: this.parts.translation!.provider.id });
  }

  /** A translation's close, by the session's ref: to the leg, then to the voice's feed. */
  private closeTranslation(translator: Translator, ref: Ref): void {
    const mine = translator.refs.get(ref);
    if (mine === undefined) return;
    translator.refs.delete(ref);
    const origin = translator.origins.get(mine);
    translator.origins.delete(mine);
    const e = { ref: mine, ...(origin === undefined ? {} : { origin }) };
    this.parts.sink.segmentClosed(e);
    this.feed?.closed(e);
  }

  /**
   * What the translation emits through: its segments become the leg's translation rows, under the path's refs, and
   * the row goes to the leg before the voice's feed, so a voice that answers at once speaks of a row the leg has.
   * Only the path's current translation is heard, and nothing once the path has stopped.
   */
  private translationEvents(translator: Translator): TranslationEvents {
    const { sink } = this.parts;
    const live = () => !this.stopped && this.translator === translator;
    return {
      translationOpened: ({ ref, origin }) => {
        if (!live()) return;
        const mine = this.nextRef--;
        translator.refs.set(ref, mine);
        translator.origins.set(mine, origin);
        const e = { ref: mine, side: 'translation' as const, origin };
        sink.segmentOpened(e);
        this.feed?.opened(e);
      },
      // Text and a close are of a translation that is open: what a session says of a ref it never opened, or has
      // closed, is nobody's row.
      translationText: ({ ref, text, stableLen, language }) => {
        const mine = translator.refs.get(ref);
        if (!live() || mine === undefined) return;
        const e = { ref: mine, text, stableLen, ...(language === undefined ? {} : { language }) };
        sink.segmentText(e);
        this.feed?.text(e);
      },
      translationClosed: ({ ref }) => { if (live()) this.closeTranslation(translator, ref); },
      failed: ({ message, cause }) => this.lose(translator, message, cause),
      degraded: (e) => { if (live()) sink.degraded({ ...e, runStage: 'translation', provider: this.parts.translation!.provider.id }); },
      loading: (e) => { if (live()) sink.loading({ ...e, runStage: 'translation' }); },
      frame: (e) => { if (live()) sink.frame({ ...e, runStage: 'translation' }); },
    };
  }

  /**
   * Starts the voice of its own when the leg speaks and none is open, and opens it without waiting: text that comes
   * first waits in the voice. One whose start throws, or whose open rejects (which the contract rules out: a guard),
   * is lost, said once; its typed text is still translated, and the next typed text starts another.
   */
  private openVoice(): void {
    const { leg, request, speech } = this.parts;
    if (!speech || !request.context.speech || this.voiceState !== 'none') return;
    const id = ++this.voices;
    try {
      const voice = speech.unit.startSpeech!({
        leg,
        context: request.context,
        config: request.config.get(speech),
        credentials: request.credentials(speech),
        clock: request.clock,
        signal: request.signal,
        counts: new Map(),
        ...(request.pacing ? { pacing: request.pacing } : {}),
      }, this.voiceEvents(id));
      this.voice = voice;
      this.voiceState = 'live';
      if (!this.speechOn) voice.setOn(false);
      // An open never rejects by the contract; one that does is speech lost, as a start that throws.
      voice.open().catch((error: unknown) => this.voiceLost(id, 'open', error));
    } catch (error) {
      this.voiceLost(id, 'start', error);
    }
  }

  /**
   * The voice `id` is lost: closed, unheard, and said once; the path's translations go on as text (spec §7.5) until
   * the next typed text starts another. Nothing is said of an earlier voice, after the stop, or of an end the run's
   * cancelling caused.
   */
  private voiceLost(id: number, step: 'start' | 'open', error: unknown): void {
    if (this.voiceState === 'closed' || id !== this.voices) return;
    const voice = this.voice;
    this.voice = null;
    this.voiceState = 'none';
    if (voice) quietly(() => voice.close());
    if (this.parts.request.signal.aborted) return;
    this.parts.sink.degraded({ code: 'tts_degraded', message: `Typed text's speech could not ${step}: ${describeCause(error)}`, cause: error, runStage: 'speech', provider: this.parts.speech!.provider.id });
  }

  /** What the voice `id` emits through, while it is the open one: its audio is the leg's, and what it says of itself names the speech stage. */
  private voiceEvents(id: number): SpeechEvents {
    const { sink } = this.parts;
    const live = () => this.voiceState === 'live' && id === this.voices;
    return {
      audio: ({ pcm, ref, range, speed }) => {
        if (live()) sink.audio({ pcm, ref, ...(range ? { range } : {}), ...(speed !== undefined ? { speed } : {}) });
      },
      speechRanges: ({ ref, ranges }) => { if (live()) sink.speechRanges({ ref, ranges }); },
      // Passed on, and the voice is kept, as `CompositeLeg` keeps its own: the contract has no "gone" signal (a voice
      // that says `degraded` goes on), and a voice that fails one utterance at a time (Edge) would churn if restarted.
      degraded: (e) => { if (live()) sink.degraded({ ...e, runStage: 'speech', provider: this.parts.speech!.provider.id }); },
      frame: (e) => { if (live()) sink.frame({ ...e, runStage: 'speech' }); },
    };
  }
}

/**
 * `session` with typed text going to `path`: `appendText` → `path.append`, `setSpeech` → both, `stop` → session then
 * path, both before the first await, and the session's own outcome. Every other member is the session's.
 */
export function withTyped(session: AdapterSession, path: TypedPath): AdapterSession {
  return {
    info: session.info,
    appendAudio: (pcm) => session.appendAudio(pcm),
    appendText: (text) => path.append(text),
    beginTurn: () => session.beginTurn(),
    endTurn: () => session.endTurn(),
    cancelTurn: () => session.cancelTurn(),
    setSpeech: (on) => {
      session.setSpeech?.(on);
      path.setSpeech(on);
    },
    ...(session.networkRestored ? { networkRestored: () => session.networkRestored!() } : {}),
    ...(session.agentText ? { agentText: (said: string, endOfSegment: boolean) => session.agentText!(said, endOfSegment) } : {}),
    stop: async () => {
      const [own] = await Promise.allSettled([call(() => session.stop()), path.stop()]);
      if (own.status === 'rejected') throw own.reason;
    },
  };
}

/**
 * A leg as a typed path is made for it. `voiced`: the events whose voice reads the leg's translations (a
 * `CompositeLeg`'s `textEvents`), where the leg has a voice that can be asked to read; absent, it has none.
 * `onEnded`: takes a stop the leg runs when it ends by itself (`failed`, `closed`), before that event passes on, and
 * at once when it has already ended: the leg's typed path stops then, so nothing typed follows the ending.
 */
export interface TypedLeg {
  leg: LegName;
  request: PlanRequest;
  sink: AdapterEvents;
  voiced?: AdapterEvents;
  onEnded(stop: () => void): void;
}

/**
 * `session` with typed text going where `route` says (spec §4.3), over one typed path made for the leg now.
 * `unit`, no route, and `translation` leave the session as it is, its typed text the unit's: a leg of separate
 * stages takes `translation` itself, by its own translation, and no other leg has a translation unit to hand it to.
 * `source`: a row only. `own`: the typed translation, read by the typed voice where the route names one, or by the
 * leg's own voice (`'leg'`) through `voiced`; a leg with no voice to ask shows it unread. The path stops when the leg
 * ends by itself, as when it is stopped.
 */
export function withRoute(session: AdapterSession, route: TypedRoute | null, leg: TypedLeg): AdapterSession {
  const path = pathFor(route, leg);
  if (!path) return session;
  leg.onEnded(() => { void path.stop(); });
  return withTyped(session, path);
}

/**
 * A leg's events that hear its own ending: `events` as they are, but `failed` and `closed` first run every stop
 * handed to `onEnded` (once, on the first of them), then pass on. For a leg whose unit emits straight to the leg's
 * events (a plan of one unit), so that its typed path stops before the ending is said.
 */
export function hearingTheEnd(events: AdapterEvents): { events: AdapterEvents; onEnded(stop: () => void): void } {
  let ended = false;
  const stops: Array<() => void> = [];
  const end = () => {
    if (ended) return;
    ended = true;
    for (const stop of stops.splice(0)) stop();
  };
  // Each member called on `events`, not taken from it: a receiver's members may live on its prototype.
  return {
    events: {
      segmentOpened: (e) => events.segmentOpened(e),
      segmentText: (e) => events.segmentText(e),
      segmentClosed: (e) => events.segmentClosed(e),
      ...(events.lateSpeech ? { lateSpeech: (e: Parameters<NonNullable<AdapterEvents['lateSpeech']>>[0]) => events.lateSpeech!(e) } : {}),
      audio: (e) => events.audio(e),
      speechRanges: (e) => events.speechRanges(e),
      closed: (e) => { end(); events.closed(e); },
      reconnecting: (e) => events.reconnecting(e),
      reconnected: (e) => events.reconnected(e),
      failed: (e) => { end(); events.failed(e); },
      degraded: (e) => events.degraded(e),
      loading: (e) => events.loading(e),
      busy: (e) => events.busy(e),
      frame: (e) => events.frame(e),
    },
    onEnded: (stop) => { if (ended) stop(); else stops.push(stop); },
  };
}

function pathFor(route: TypedRoute | null, { leg, request, sink, voiced }: TypedLeg): TypedPath | null {
  if (route?.via === 'source') return new TypedPath({ leg, request, sink });
  if (route?.via !== 'own') return null;
  const { translation, speech } = route;
  if (speech === 'leg') return new TypedPath({ leg, request, sink: voiced ?? sink, translation });
  return new TypedPath({ leg, request, sink, translation, ...(speech ? { speech } : {}) });
}
