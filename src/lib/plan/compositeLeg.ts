// src/lib/plan/compositeLeg.ts
//
// One leg of a plan in which a text unit transcribes and translates and a
// speech unit reads the translations: the wiring between the two, the order
// they open and close in, and what the failure of one does to the leg (spec
// §7.2, §7.4, §7.5).
import type { AdapterEvents, AdapterSession, Ref, SpeechPiece, StartRequest, TextRange } from '../contract/adapter';
import type { SpeechEvents, SpeechSession } from '../contract/speech';
import type { LegName } from '../conversation/types';
import { describeCause } from '../diagnostics/describeCause';
import { createSpeechFeed, type SpeechFeed } from './speechFeed';
import type { PlanConfigs, PlannedUnit, RunPlan } from './types';
import type { SpeechOptimizer } from '../textModel/optimize';

/** One leg's request over a plan: its configs by unit, and each unit's own credentials. */
export type PlanRequest = StartRequest<PlanConfigs, (unit: PlannedUnit) => unknown> & {
  /** Post-translation polish of this leg's rows (`optimizeSpeech`), spoken once polished where the leg speaks; absent: as translated. */
  speechOptimizer?: SpeechOptimizer;
};

/**
 * The two units of a plan this wiring runs: a text unit that serves transcription and translation, started through
 * the adapter contract, and a speech unit that serves speech, started through the speech contract. Null for any
 * other plan.
 */
export function textAndSpeech(plan: RunPlan): { text: PlannedUnit; speech: PlannedUnit } | null {
  const { transcription: text, translation, speech } = plan.byStage;
  if (!speech || plan.units.length !== 2 || translation !== text || speech === text) return null;
  if (!plan.units.includes(text) || !plan.units.includes(speech)) return null;
  if (!text.unit.start || text.unit.startSpeech || !speech.unit.startSpeech) return null;
  return { text, speech };
}

/** Which voice reads a stretch of a leg's translation, and where the audio of a row read by another leg's voice returns. */
export interface Voices {
  /** A stable stretch of a translation on `leg`, in `language`: asks the voice that reads it, if any does. */
  speak(leg: CompositeLeg, ref: Ref, text: string, span: TextRange, language: string): void;
  /** A translation on `leg` closed: every voice that read it ends its utterance. */
  end(leg: CompositeLeg, ref: Ref): void;
  /** The leg of that name: the row's leg, for audio its voice did not read. */
  leg(name: LegName): CompositeLeg | undefined;
}

/** An open translation row buffered for polish: its latest text, last stable length, and snapshots for a bypass. */
interface OptimizingRow {
  /** The optimizer's Clears when it opened: one since emptied the row, which then closes as it is (`clears`). */
  clears: number;
  text: string;
  language?: string;
  stable?: number;
  /** A stretch stated a language other than the leg's target: never polish the whole row under one direction. */
  offTarget?: boolean;
  snapshots: Array<Parameters<SpeechFeed['text']>[0]>;
}

/**
 * A sentence sent to polish, until it is handed to the voice: `spoken` once polished, none when it never will be.
 * Its row stays open until then (`closed`), so that the row's final words are the polished ones.
 */
interface PolishWait {
  done: boolean;
  spoken?: string;
  language: string;
  /** The row's whole translation as it came, and the part of it polished (up to its last stable length). */
  text: string;
  raw: string;
  /** The text unit's close of the row, passed on once polish is over. */
  close: Parameters<AdapterEvents['segmentClosed']>[0];
  closed: boolean;
  /** The optimizer's Clears when it closed: after another, nothing that still comes for the row is shown or read. */
  clears: number;
  /** Counts what the optimizer was asked for it: only the last ask's answer is its own. */
  ask: number;
  /** Late stretches its polish does not hold, as they came: read after its polished words. */
  tails: LateSpeech[];
}

/**
 * A row that is not polished, whose words for this leg's voice came while an earlier row's were in polish: from the
 * first of them on, what it says waits, in its own order and languages, until every earlier row was read or dropped.
 */
interface HeldRow {
  /** The optimizer's Clears when it began to wait: another since drops it. */
  clears: number;
  said: Array<{ text: string; span: TextRange; language: string } | 'end'>;
}

type LateSpeech = Parameters<NonNullable<AdapterEvents['lateSpeech']>>[0];

/** A polished row's text, and what it had before polish where that differs. Past what was polished it stays as it came. */
function shownOf({ spoken, raw, text }: PolishWait): { text: string; polishedFrom?: string } {
  return spoken === undefined || spoken === raw ? { text } : { text: spoken + text.slice(raw.length), polishedFrom: text };
}

/**
 * Polished words in the place of `raw`, with the space around it: a space-delimited script's sentences are joined by
 * it (a later Soniox translation starts with one). `raw` itself where polish kept its words.
 */
function inPlaceOf(raw: string, polished: string): string {
  const words = polished.trim();
  if (words === raw.trim()) return raw;
  return raw.slice(0, raw.length - raw.trimStart().length) + words + raw.slice(raw.trimEnd().length);
}

/** A segment's text without a stable length: none of it is promised to stay. */
function unstable(e: Parameters<AdapterEvents['segmentText']>[0]): Parameters<AdapterEvents['segmentText']>[0] {
  if (e.stableLen === undefined) return e;
  const out = { ...e };
  delete out.stableLen;
  return out;
}

/** A leg on its own speaks into its own target; a translation in another language has nobody to read it. */
const OWN_VOICE: Voices = {
  speak: (leg, ref, text, span, language) => { if (language === leg.target) leg.speak(ref, text, span, language); },
  end: (leg, ref) => leg.endUtterance(ref),
  leg: () => undefined,
};

/**
 * One leg's half of the wiring: the events its text unit emits through, its voice, and the session the caller gets.
 * The text unit is asked for no speech; the leg's voice, when its context speaks, is the speech unit's session.
 */
export class CompositeLeg {
  /** What the text unit emits through: every event passes on to the leg's own events; translations also drive the feed. */
  readonly textEvents: AdapterEvents;
  private voice: SpeechSession | null = null;
  /** `closing`: a stop is closing the voice, which may still say a frame. `closed`: nothing of it passes on. */
  private voiceState: 'none' | 'live' | 'closing' | 'closed' = 'none';
  /** The text unit has opened: until then a start can still fail, and a failed start says nothing of its voice. */
  private isOpen = false;
  /** What the voice said of itself before the leg opened (no key, a unit that could not start): said once it has. */
  private held: Array<Parameters<AdapterEvents['degraded']>[0]> = [];
  /** The leg said `failed` or `closed`, or was stopped: no voice is asked anything more, and no audio reaches its rows. */
  private ended = false;
  private unexpectedAudio = false;
  private readonly feed: SpeechFeed;
  /** Present when this leg's closed translations are polished (speaker leg), before they are spoken where it speaks. */
  private readonly optimizer?: SpeechOptimizer;
  /** Translation rows still buffered for polish. Rows in another language or routed to another voice leave for `feed`. */
  private readonly optimizingRows = new Map<Ref, OptimizingRow>();
  /** Rows whose closed translation went to `optimizer`, kept after: what the text unit still says of them joins polish's words. */
  private readonly optimizedRows = new Map<Ref, PolishWait>();
  /** Rows a Clear emptied before they closed: their late speech is not read either. */
  private readonly clearedRefs = new Set<Ref>();
  /** Sentences in polish, by ref: each reaches the voice only after every earlier one did, or never will. */
  private readonly polishing = new Map<Ref, PolishWait>();
  /** Rows not polished that wait behind those, by ref. */
  private readonly heldRows = new Map<Ref, HeldRow>();

  constructor(
    readonly name: LegName,
    private readonly text: PlannedUnit,
    private readonly speech: PlannedUnit,
    private readonly request: PlanRequest,
    private readonly events: AdapterEvents,
    private readonly voices: Voices = OWN_VOICE,
  ) {
    this.optimizer = request.speechOptimizer?.affects(this.name) ? request.speechOptimizer : undefined;
    const optimizer = this.optimizer;
    this.feed = createSpeechFeed({
      speak: (ref, stretch, span, language) => this.read(ref, stretch, span, language),
      end: (ref) => this.readEnd(ref),
    }, () => this.target);
    // The segment goes on first: a voice that answers at once speaks of text the leg already has.
    this.textEvents = {
      segmentOpened: (e) => {
        events.segmentOpened(e);
        if (this.ended) return;
        if (optimizer && e.side === 'translation') this.optimizingRows.set(e.ref, { clears: optimizer.clears, text: '', snapshots: [] });
        else this.feed.opened(e);
      },
      segmentText: (e) => {
        const polished = this.optimizedRows.get(e.ref);
        if (polished) {
          this.lateText(e, polished);
          return;
        }
        const row = optimizer ? this.optimizingRows.get(e.ref) : undefined;
        // Polish may rewrite any of a row it may polish: nothing of it is said to be stable before it closes.
        events.segmentText(row ? unstable(e) : e);
        if (this.ended) return;
        if (!row) {
          this.feed.text(e);
          return;
        }
        row.text = e.text;
        if (e.language !== undefined) {
          row.language = e.language;
          if (e.language !== this.target) row.offTarget = true;
        }
        if (e.stableLen !== undefined) row.stable = e.stableLen;
        row.snapshots.push(e);
        // A row Clear emptied stays, to close unread (`closeOptimized`).
        if ((row.offTarget || (row.language !== undefined && row.language !== this.target)) && row.clears === optimizer!.clears) {
          // Another language's stretches belong to their own voices (in shared Both, the participant's): hand them
          // to the normal feed exactly as they came, never polished into this leg's target or read by the wrong voice.
          this.optimizingRows.delete(e.ref);
          this.feed.opened({ ref: e.ref, side: 'translation' });
          for (const snapshot of row.snapshots) this.feed.text(snapshot);
        }
      },
      segmentClosed: (e) => {
        const row = optimizer && !this.ended ? this.optimizingRows.get(e.ref) : undefined;
        if (optimizer && row) {
          // Polish is the translation's last step: the row closes once its words are polished, or will not be.
          this.optimizingRows.delete(e.ref);
          this.closeOptimized(e, row, optimizer);
          return;
        }
        events.segmentClosed(e);
        if (!this.ended) this.feed.closed(e);
      },
      // Text that came after its segment closed: read as any stretch, by the voice that reads the row, and its
      // utterance ended again. It is not passed on: nothing above the contract takes it.
      lateSpeech: (e) => {
        if (this.ended || this.clearedRefs.has(e.ref)) return;
        const polished = this.optimizedRows.get(e.ref);
        if (polished) {
          this.latePolishedSpeech(e, polished);
          return;
        }
        this.read(e.ref, e.text, e.span, e.language);
        this.readEnd(e.ref);
      },
      audio: () => this.unexpected('audio'),
      speechRanges: () => this.unexpected('speechRanges'),
      speechPiece: () => this.unexpected('speechPiece'),
      // The leg is over: its voice goes first, unheard, so nothing follows the ending.
      closed: (e) => { this.end(); events.closed(e); },
      failed: (e) => { this.end(); events.failed(e); },
      reconnecting: (e) => events.reconnecting(e),
      // The blip that dropped the text unit's connection likely left the voice's half-open. What is open in the
      // feed stays: the text unit goes on with its segments, and nothing is spoken twice.
      reconnected: (e) => {
        if (this.voiceState === 'live') this.voice!.recycle?.();
        events.reconnected(e);
      },
      degraded: (e) => events.degraded(e),
      loading: (e) => events.loading(e),
      busy: (e) => events.busy(e),
      frame: (e) => events.frame(e),
    };
  }

  get target(): string {
    return this.request.context.direction.target;
  }

  /** Whether this leg has a voice that can be asked to read. */
  get speaks(): boolean {
    return this.voiceState === 'live';
  }

  /** The text unit's request: its own config and credentials, and a context that does not speak. */
  textRequest(): StartRequest<unknown, unknown> {
    const { request } = this;
    return { ...request, context: { ...request.context, speech: false }, config: request.config.get(this.text), credentials: request.credentials(this.text) };
  }

  /**
   * Starts the leg's voice, when its context speaks, and opens it without waiting: text that comes first waits in
   * the voice. `counts`: the audio entries per row, shared with every voice that may read the same rows.
   * A speech unit that cannot start leaves the leg without a voice. That, and anything a voice says of itself while
   * the text unit is still opening, is said by `opened()`.
   * A leg that has ended starts none: its text unit says nothing more, so the voice would stay open, unasked, until
   * the run stops.
   */
  openVoice(counts: Map<Ref, number>): void {
    const { request } = this;
    if (this.ended || !request.context.speech) return;
    try {
      this.voice = this.speech.unit.startSpeech!({
        leg: this.name,
        context: request.context,
        config: request.config.get(this.speech),
        credentials: request.credentials(this.speech),
        clock: request.clock,
        signal: request.signal,
        counts,
        ...(request.pacing ? { pacing: request.pacing } : {}),
      }, this.voiceEvents());
      this.voiceState = 'live';
      // An open never rejects by the contract; one that does is speech lost, not a failed leg: the voice is
      // closed and asked nothing more.
      this.voice.open().catch((error: unknown) => {
        this.closeVoice(false);
        this.voiceLost(error);
      });
    } catch (error) {
      this.closeVoice(false);
      this.voiceLost(error);
    }
  }

  /** The leg is open: what its voice said of itself meanwhile is said now, in order, so a start that fails says nothing of it. */
  opened(): void {
    this.isOpen = true;
    const held = this.held;
    this.held = [];
    for (const e of held) this.degraded(e);
  }

  /** Asks this leg's voice to read. `home`: the leg whose row it is, when not this one. */
  speak(ref: Ref, text: string, span: TextRange, language: string, home?: LegName): void {
    if (this.voiceState === 'live') this.voice!.speak(ref, text, span, language, home);
  }

  endUtterance(ref: Ref): void {
    if (this.voiceState === 'live') this.voice!.endUtterance(ref);
  }

  /** The caller is stopping the leg: the feed is forgotten, and no voice is asked anything more for its rows. */
  cut(): void {
    this.ended = true;
    this.feed.reset();
    this.optimizingRows.clear();
    this.heldRows.clear();
    // Rows still in polish close as they came, before the leg says it is over: nothing is spoken of them now.
    const open = [...this.polishing].sort(([a], [b]) => a - b);
    this.polishing.clear();
    for (const [ref, wait] of open) this.closeRow(ref, wait);
    this.optimizer?.cancelLeg(this.name);
  }

  /**
   * A translation closed under polish: its row says it is polishing, and closes once polish is over, with the polished
   * words (and the translation as it came, `polishedFrom`) or as it came. The voice then reads the polished text once (or
   * the stable original on fallback), in sentence order: a sentence polished before the one ahead of it waits for that
   * one to reach the voice, or to be dropped.
   */
  private closeOptimized(close: Parameters<AdapterEvents['segmentClosed']>[0], row: OptimizingRow, optimizer: SpeechOptimizer): void {
    const { ref } = close;
    // Like `SpeechFeed`, never read past the last supplied `stableLen` when the segment was abandoned or cut short.
    const raw = row.text.slice(0, Math.max(0, Math.min(row.stable ?? row.text.length, row.text.length)));
    // Nothing to polish, or a Clear emptied the row while it was open: it closes as it is, and nothing of it is read.
    if (!raw.trim() || row.clears !== optimizer.clears) {
      if (row.clears !== optimizer.clears) this.clearedRefs.add(ref);
      this.events.segmentClosed(close);
      this.voices.end(this, ref);
      return;
    }
    const wait: PolishWait = { done: false, language: this.target, text: row.text, raw, close, closed: false, clears: row.clears, ask: 0, tails: [] };
    this.optimizedRows.set(ref, wait);
    this.polishing.set(ref, wait);
    this.events.segmentText({ ref, text: row.text, polishing: true });
    this.polish(ref, wait, optimizer);
  }

  /** Asks for the sentence's polish. Asked again with more of it, the optimizer drops the ask before, whose word is not this one's. */
  private polish(ref: Ref, wait: PolishWait, optimizer: SpeechOptimizer): void {
    const { raw } = wait;
    const ask = ++wait.ask;
    const settle = (spoken?: string) => {
      if (this.polishing.get(ref) !== wait || wait.ask !== ask) return;
      wait.done = true;
      if (spoken !== undefined) wait.spoken = inPlaceOf(raw, spoken);
      this.closeRow(ref, wait);
      this.speakPolished();
    };
    optimizer.start(this.name, ref, raw, (spoken) => settle(spoken), () => settle());
  }

  /** Whether what still comes for a row closed into polish is dropped: the leg is over, or a Clear took the row. */
  private forgotten(wait: PolishWait): boolean {
    return this.ended || wait.clears !== this.optimizer?.clears;
  }

  /**
   * The text unit's word on a row it closed into polish: more of the translation, who spoke it, or both. What was
   * polished keeps polish's words, or awaits them; more of it follows them as it came.
   */
  private lateText(e: Parameters<AdapterEvents['segmentText']>[0], wait: PolishWait): void {
    if (this.forgotten(wait)) return;
    if (e.text.startsWith(wait.raw)) wait.text = e.text;
    this.events.segmentText({
      ref: e.ref,
      ...(wait.closed ? shownOf(wait) : { text: wait.text, polishing: true }),
      ...(e.language !== undefined ? { language: e.language } : {}),
      ...(e.person !== undefined ? { person: e.person } : {}),
    });
  }

  /**
   * A stretch that came after its row closed into polish. While it polishes, the sentence is polished again with it,
   * within the time it already has; once polished, or in another language, the stretch is read as it came, after it.
   */
  private latePolishedSpeech(e: LateSpeech, wait: PolishWait): void {
    const { ref, span: [from, to] } = e;
    if (this.forgotten(wait) || to <= wait.raw.length) return;
    // The row's text may already hold the stretch, or come after it.
    if (wait.text.slice(from, to) !== e.text) wait.text = wait.text.slice(0, from) + e.text;
    if (!wait.done && wait.tails.length === 0 && e.language === wait.language) {
      wait.raw = wait.text.slice(0, to);
      this.polish(ref, wait, this.optimizer!);
      return;
    }
    wait.tails.push(e);
    if (this.polishing.has(ref) || !this.optimizer!.stillSpeaks(this.name, ref)) return;
    this.speakTails(ref, wait);
    this.voices.end(this, ref);
  }

  /** Reads a row's late stretches, each where it now stands: behind the polished words, not those they replaced. */
  private speakTails(ref: Ref, wait: PolishWait): void {
    const shift = (wait.spoken ?? wait.raw).length - wait.raw.length;
    for (const { text, span, language } of wait.tails.splice(0)) this.voices.speak(this, ref, text, [span[0] + shift, span[1] + shift], language);
  }

  /**
   * Ends a row's polish, once: its polished words, when they differ, take the place of what was polished, then it closes.
   * Otherwise it only closes, which ends its polishing: a row Clear emptied meanwhile stays empty.
   */
  private closeRow(ref: Ref, wait: PolishWait): void {
    if (wait.closed) return;
    wait.closed = true;
    const shown = shownOf(wait);
    if (shown.polishedFrom !== undefined) this.events.segmentText({ ref, polishing: false, ...shown });
    this.events.segmentClosed(wait.close);
  }

  /** Reads a stretch of a row that is not polished: at once, or, for this leg's own voice, behind the earlier rows that wait. */
  private read(ref: Ref, text: string, span: TextRange, language: string): void {
    if (this.clearedRefs.has(ref)) return;
    let held = this.heldRows.get(ref);
    if (!held && language === this.target && [...this.polishing.keys(), ...this.heldRows.keys()].some((other) => other < ref)) {
      held = { clears: this.optimizer!.clears, said: [] };
      this.heldRows.set(ref, held);
    }
    if (held) held.said.push({ text, span, language });
    else this.voices.speak(this, ref, text, span, language);
  }

  private readEnd(ref: Ref): void {
    const held = this.heldRows.get(ref);
    if (held) held.said.push('end');
    else this.voices.end(this, ref);
  }

  /** A held row's turn: what it said so far is read, or, after a Clear, only ended. What it says next is read as it comes. */
  private release(ref: Ref, { clears, said }: HeldRow): void {
    this.heldRows.delete(ref);
    const cleared = clears !== this.optimizer?.clears;
    if (cleared) this.clearedRefs.add(ref);
    for (const s of said) {
      if (s === 'end') this.voices.end(this, ref);
      else if (!cleared) this.voices.speak(this, ref, s.text, s.span, s.language);
    }
  }

  /**
   * Hands sentences to the voice in sentence order, up to the first still being polished: the polished ones, and those
   * held behind them. One that waited is asked about again as it goes: a Clear meanwhile drops it.
   */
  private speakPolished(): void {
    for (const ref of [...this.polishing.keys(), ...this.heldRows.keys()].sort((a, b) => a - b)) {
      const held = this.heldRows.get(ref);
      if (held) {
        this.release(ref, held);
        continue;
      }
      const wait = this.polishing.get(ref);
      if (!wait) continue;
      if (!wait.done) return;
      this.polishing.delete(ref);
      if (this.ended || wait.spoken === undefined || !this.optimizer?.stillSpeaks(this.name, ref)) continue;
      this.voices.speak(this, ref, wait.spoken, [0, wait.spoken.length], wait.language);
      this.speakTails(ref, wait);
      this.voices.end(this, ref);
    }
  }

  /** Closes the voice, once. `graceful`: a stop, whose own last frames still pass on while it closes. */
  closeVoice(graceful: boolean): void {
    const voice = this.voice;
    if (!voice || this.voiceState === 'closed') return;
    this.voiceState = graceful ? 'closing' : 'closed';
    try {
      voice.close();
    } finally {
      this.voiceState = 'closed';
    }
  }

  /**
   * The session of this leg over its text session. Audio in, typed text, the turns, the network's return, agent
   * text and `info` are the text session's; `setSpeech` switches the voice. `stop`: the text session first, then
   * the voice, both before the first `await`.
   */
  session(text: AdapterSession, stop: () => Promise<void> = () => this.stop(text)): AdapterSession {
    return {
      info: text.info,
      appendAudio: (pcm) => text.appendAudio(pcm),
      appendText: (typed) => text.appendText(typed),
      beginTurn: () => text.beginTurn(),
      endTurn: () => text.endTurn(),
      cancelTurn: () => text.cancelTurn(),
      setSpeech: (on) => { if (this.voiceState === 'live') this.voice!.setOn(on); },
      ...(text.networkRestored ? { networkRestored: () => text.networkRestored!() } : {}),
      ...(text.agentText ? { agentText: (said: string, endOfSegment: boolean) => text.agentText!(said, endOfSegment) } : {}),
      stop,
    };
  }

  /** A row of this leg was read: its audio, by this leg's voice or the one named. */
  rowAudio(e: Parameters<AdapterEvents['audio']>[0]): void {
    if (!this.ended) this.events.audio(e);
  }

  rowRanges(e: Parameters<AdapterEvents['speechRanges']>[0]): void {
    if (!this.ended) this.events.speechRanges(e);
  }

  rowPiece(e: SpeechPiece): void {
    if (!this.ended) this.events.speechPiece?.(e);
  }

  private stop(text: AdapterSession): Promise<void> {
    this.cut();
    try {
      return text.stop();
    } finally {
      this.closeVoice(true);
    }
  }

  /** The text unit said the leg is over. */
  private end(): void {
    this.cut();
    this.closeVoice(false);
  }

  /** The leg whose row a voice's audio belongs to: this one, or the one the voice names. */
  private row(home: LegName | undefined): CompositeLeg | undefined {
    return home === undefined || home === this.name ? this : this.voices.leg(home);
  }

  /** What the voice says of itself names its stage (`runStage`), so the run files its errors under the unit that speaks. */
  private voiceEvents(): SpeechEvents {
    return {
      audio: ({ pcm, ref, range, home, speed }) => {
        if (this.voiceState !== 'live') return;
        const row = this.row(home);
        row?.rowAudio({ pcm, ref, ...(range ? { range } : {}), ...(speed !== undefined ? { speed } : {}), ...(row === this ? {} : { voice: this.name }) });
      },
      speechRanges: ({ ref, ranges, home }) => {
        if (this.voiceState === 'live') this.row(home)?.rowRanges({ ref, ranges });
      },
      speechPiece: ({ home, ...piece }) => {
        if (this.voiceState !== 'live') return;
        const row = this.row(home);
        row?.rowPiece({ ...piece, ...(row === this ? {} : { voice: this.name }) });
      },
      degraded: (e) => { if (this.voiceState === 'live') this.degraded(e); },
      frame: (e) => { if (this.voiceState === 'live' || this.voiceState === 'closing') this.events.frame({ ...e, runStage: 'speech' }); },
    };
  }

  /** Speech is gone for this leg and its subtitles go on (spec §7.5). */
  private voiceLost(error: unknown): void {
    this.degraded({ code: 'tts_degraded', message: `Translated speech could not start: ${describeCause(error)}`, cause: error });
  }

  /** Speech is degraded: said at once on an open leg, held while the text unit is still opening, dropped once the leg is over. */
  private degraded(e: Parameters<AdapterEvents['degraded']>[0]): void {
    if (this.ended) return;
    if (this.isOpen) this.events.degraded({ ...e, runStage: 'speech' });
    else this.held.push(e);
  }

  /** A text unit asked for no speech emitted some: a programming error, said once in the Logs and dropped. */
  private unexpected(event: 'audio' | 'speechRanges' | 'speechPiece'): void {
    if (this.unexpectedAudio || this.ended) return;
    this.unexpectedAudio = true;
    this.events.frame({ direction: 'in', type: 'composite.unexpected_audio', payload: { event } });
  }
}

/**
 * One leg over a text unit and a speech unit (spec §7.4): the voice is started and opened, not awaited, then the
 * text unit starts. A text unit that fails to start closes the voice and rejects with its own error.
 */
export async function startCompositeLeg(text: PlannedUnit, speech: PlannedUnit, request: PlanRequest, events: AdapterEvents, name: LegName): Promise<AdapterSession> {
  const leg = new CompositeLeg(name, text, speech, request, events);
  leg.openVoice(new Map());
  let session: AdapterSession;
  try {
    session = await text.unit.start!(leg.textRequest(), leg.textEvents);
  } catch (error) {
    leg.cut();
    leg.closeVoice(false);
    throw error;
  }
  leg.opened();
  return leg.session(session);
}
