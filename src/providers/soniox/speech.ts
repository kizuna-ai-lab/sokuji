/**
 * One leg's spoken translation over Soniox's TTS socket (survey §1.7–1.8,
 * §2.9; rulings 2 and 3). Final translation chunks arrive tagged with
 * their ref and span; audio streams back as it arrives, one `audio` per
 * chunk, so the first audio comes as early as the old client's. Each chunk
 * carries a provisional range: the span sent to its segment so far,
 * reached at the leg's learned speech rate (karaoke provisional ranges
 * design). When a TTS segment ends the chunks' ranges are filled in
 * (`speechRanges`): the segment's span divided by their sample counts. A
 * clean end also teaches the rate; one that ended uncleanly (a kill, a lost
 * socket, speech switched off) is filled in over the chunks that did
 * arrive, so its row stops being lit, and teaches nothing. Failures are the old client's
 * episodes (`SonioxClient.ts:1436-1492`): a lost segment once per episode,
 * "speech stopped" even after one; an idle drop is silent, and the next
 * text reconnects, flushing what waited in order (`ensureTts`, `:1059-1094`).
 */
import { SAMPLE_RATE, type AdapterEvents, type EnginePacing, type Ref, type TextRange } from '../../lib/contract/adapter';
import type { Clock } from '../../lib/contract/clock';
import type { LegName } from '../../lib/conversation/types';
import { framePayload } from '../../lib/contract/framePayload';
import { SpeechPace, tileSpan } from '../../lib/contract/ranges';
import { describeCause } from '../../lib/diagnostics/describeCause';
import type { SonioxRegion } from '../../lib/soniox/regions';
import { SONIOX_TTS_MODEL } from '../../lib/soniox/ttsCatalog';
import type { OpenSocket } from './socket';
import { classifyChunkEnd, SonioxTtsStream, type SonioxTtsErrorScope, type SonioxTtsSegmentEnd, type TextTag } from './ttsStream';

export interface LegSpeechOptions {
  /** The leg this voice belongs to: named as `voice` on audio it reads for another leg's row. */
  leg: LegName;
  /**
   * Per ref, the next audio entry's index — the place L1 gives it among the ref's `audio` events. Shared
   * between the two voices of one core: a row both read (a tail in the other language) numbers its entries
   * once, so each voice's `speechRanges` names its own.
   */
  counts?: Map<Ref, number>;
  region: SonioxRegion;
  /** The TTS socket's key (an own key: the STT key). */
  key: string;
  clientReferenceId?: string;
  voice: string;
  speed: number;
  /** Engine-side speed-up: asked at each new stream for the speed to open it at (design §6.5). Absent: the user's `speed`. */
  pacing?: EnginePacing;
  events: AdapterEvents;
  clock: Clock;
  openSocket: OpenSocket;
  /**
   * Called once, when this voice's socket opens for the first time: Soniox accepted the key. A later socket of
   * the same voice (an idle drop reopened, a recycle) is not said again. Given only where someone must hear it:
   * a voice-only lease's port (`ttsUnit.ts`).
   */
  opened?: () => void;
}

/** Soniox's accepted `speed` range. */
const SONIOX_SPEED_MIN = 0.7;
const SONIOX_SPEED_MAX = 1.3;

/** Said when a leg is asked to speak and holds no TTS key (a managed lease that issued none). */
export const NO_TTS_KEY_MESSAGE = 'No TTS key was issued for this leg: it runs text-only.';

type Pending = { kind: 'text'; text: string; language: string; tag: TextTag } | { kind: 'end'; ref?: Ref };

/** Lifted to the contract at its second user (Stage 2 Palabra, choice 2); re-exported, so this module's importers are unchanged. */
export { tileSpan } from '../../lib/contract/ranges';

export class LegSpeech {
  private stream: SonioxTtsStream | null = null;
  private connecting = false;
  /** The socket `ensure()` is opening — at start or on demand — so `close()` reaches it before it opens (the `stop()` rule): a stop during a connect must not leave a socket to open after it. */
  private opening: SonioxTtsStream | null = null;
  private closed = false;
  private pending: Pending[] = [];
  /** Per ref, the speech entries so far: the next audio's index (L1 appends one per `audio`); a core's voices share it. */
  private readonly counts: Map<Ref, number>;
  /** Per live stream of the current socket: its chunks' entry indices and sample counts. A new socket restarts the ids. */
  private segments = new Map<string, Array<{ index: number; samples: number }>>();
  /**
   * Per live stream of the current socket: its samples so far, where its
   * provisional ranges reached in its span, and the text they were placed
   * in — what an unclean close-out tiles over once speech switched off has
   * let the held chunks go.
   */
  private sweeps = new Map<string, { cum: number; reached: number; text: string }>();
  /**
   * Per ref, the chunks fed whose TTS segment has not ended yet: what a
   * segment's span indexes when its ranges are filled in (`tileSpan`'s
   * surrogate snap). A chunk is let go once its segment's ranges are filled
   * in or the segment is lost, so a session's translations do not pile up.
   */
  private texts = new Map<Ref, Array<{ span: TextRange; text: string }>>();
  /** What this utterance handed to speech, for the Logs' `tts.speak`. */
  private spoken = '';
  /** Per ref read for another leg's row: that leg's events, where the audio and its ranges go (the row is there). */
  private readonly homes = new Map<Ref, AdapterEvents>();
  /** The leg of each ref in `homes`: where its source is heard, for the engine factor. */
  private readonly homeLegs = new Map<Ref, LegName>();
  /** Translation I hear, live (#595): while off, nothing is sent to synthesis. */
  private on = true;
  /** The ref whose last chunk left a sentence open; null after a sentence or an utterance ended. */
  private openSentence: Ref | null = null;
  /** Back on in the middle of this ref's sentence: the rest of it is not spoken. */
  private skipping: Ref | null = null;
  /** The failure episode already reported: cleared when audio flows again or a reconnect succeeds. */
  private reported: SonioxTtsErrorScope | null = null;
  /** Refs whose segment loss was already emitted during the current segment-loss episode. */
  private readonly reportedLossRefs = new Set<Ref>();
  private readable = true;
  /** Whether a failed pacing has been said in the Logs. */
  private saidPacing = false;
  /** Whether `opened` has been said. */
  private saidOpened = false;

  /** The leg's speech rate, learned from its clean fill-ins. */
  private readonly pace: SpeechPace;

  constructor(private readonly o: LegSpeechOptions) {
    this.pace = new SpeechPace(o.speed);
    this.counts = o.counts ?? new Map();
  }

  /** Opens the socket at start; never rejects: a failure is said only in the Logs, and the first text reconnects (ruling 3, choice 6). */
  open(): Promise<void> {
    return this.ensure(true);
  }

  /**
   * `home`: another leg's row, read in this leg's voice (adapter, "route by the translation's language"):
   * spoken as any chunk, but its audio and its ranges go to that leg's events, named with this leg as the
   * `voice`, so the row keeps its karaoke and its replay and the sound reaches this leg's ear.
   */
  speak(ref: Ref, text: string, span: TextRange, language: string, home?: AdapterEvents, homeLeg?: LegName): void {
    if (this.closed) return;
    if (home) {
      this.homes.set(ref, home);
      if (homeLeg) this.homeLegs.set(ref, homeLeg);
    }
    const continues = this.openSentence === ref;
    this.openSentence = classifyChunkEnd(text) === 'sentence' ? null : ref;
    if (!this.on) return;
    if (this.skipping !== null) {
      if (continues && this.skipping === ref) return;
      this.skipping = null;
    }
    const tag: TextTag = { ref, span };
    this.hold(tag, text);
    this.spoken += text;
    if (this.stream?.isOpen()) {
      this.stream.sendText(text, language, tag);
    } else {
      this.pending.push({ kind: 'text', text, language, tag });
      void this.ensure();
    }
  }

  endUtterance(ref?: Ref): void {
    if (this.closed) return;
    this.openSentence = null;
    if (this.spoken) {
      this.frame('out', 'tts.speak', { text: this.spoken });
      this.spoken = '';
    }
    if (!this.on) {
      if (ref !== undefined) this.finishRow(ref);
      return;
    }
    if (this.connecting) this.pending.push({ kind: 'end', ...(ref !== undefined ? { ref } : {}) });
    else if (this.stream?.isOpen()) this.stream.endUtterance(ref);
    else if (ref !== undefined) this.finishRow(ref);
  }

  /**
   * Translation I hear switched mid-run (#595). Off: what waits is forgotten
   * and the live segment is dropped, on the same socket, and nothing more is
   * sent to synthesis. On: speech resumes at the next sentence.
   */
  setOn(on: boolean): void {
    if (this.closed || on === this.on) return;
    this.on = on;
    this.frame('out', 'tts.speech', { on });
    if (on) {
      this.skipping = this.openSentence;
      return;
    }
    this.pending = [];
    // Every chunk held belongs to the live segment, dropped now, or to text that waited and never will be
    // spoken. The dropped segment is still closed out, over the text its chunks were placed in (its sweep).
    this.texts = new Map();
    this.stream?.drop();
  }

  /**
   * Before the caller's first await (the `stop()` rule): every socket it
   * holds or is opening is closed, and nothing is emitted after it but the
   * line for the stream it ended with `text_end` (Stage 2 session end,
   * ruling 2 (ii)).
   */
  close(): void {
    const stream = this.stream;
    this.stream = null;
    const ended = stream?.close() ?? null;
    if (ended !== null) this.frame('out', 'tts.end', { streamId: ended });
    this.closed = true;
    this.pending = [];
    this.segments.clear();
    this.sweeps.clear();
    this.texts.clear();
    this.homes.clear();
    this.homeLegs.clear();
    // A close while CONNECTING rejects its connect(); ensure()'s catch sees `closed` and says nothing.
    this.opening?.close();
    this.opening = null;
  }

  /**
   * The leg's STT connection came back after a drop (spec 2026-11-05
   * reconnect §4.2): the TTS socket beside it is let go, and the next text
   * opens a fresh one on the same key (`ensure`). The blip that dropped the
   * STT socket most likely left this one half-open — still reading as open,
   * nothing coming back — and only the STT socket has a stall watchdog, so
   * translations would go on into a dead socket until the system timed it
   * out, minutes later. What the old socket had in flight is lost with it, as
   * the gap's audio is; text waiting on a socket being opened goes on a fresh
   * one at once. Deliberate, so nothing but its Logs line is said. A leg that
   * never got a socket has nothing to let go.
   */
  recycle(): void {
    if (this.closed || (!this.stream && !this.opening)) return;
    this.frame('out', 'tts.recycle');
    const stream = this.stream;
    this.stream = null;
    // Refs whose end markers live on this stream (or alone in pending with no text that would retry) are discarded here
    // and never synthesize further: report their row completion without saying a degradation for the deliberate recycle.
    const endedOnStream = stream?.endedRowRefs() ?? [];
    const pendingTextRefs = new Set(this.pending.filter((op): op is Extract<Pending, { kind: 'text' }> => op.kind === 'text').map((op) => op.tag.ref));
    const orphanedPendingEnds = this.pending
      .filter((op): op is Pending & { kind: 'end'; ref: number } => op.kind === 'end' && op.ref !== undefined && !pendingTextRefs.has(op.ref))
      .map((op) => op.ref);
    if (orphanedPendingEnds.length > 0) {
      // Removed from `pending` too so the let-go connect's `ensure()` catch does not report them a second time.
      const orphanedSet = new Set(orphanedPendingEnds);
      this.pending = this.pending.filter((op) => !(op.kind === 'end' && op.ref !== undefined && orphanedSet.has(op.ref)));
    }
    const ended = stream?.close() ?? null;
    if (ended !== null) this.frame('out', 'tts.end', { streamId: ended });
    this.segments = new Map();
    this.sweeps = new Map();
    this.holdOnlyPending();
    // A connect let go here rejects; `ensure()` sees it is no longer the one opening, says nothing, and opens afresh for what waits.
    const opening = this.opening;
    this.opening = null;
    opening?.close();
    for (const ref of new Set([...endedOnStream, ...orphanedPendingEnds])) if (!this.closed) this.finishRow(ref);
  }

  /** The speed a new stream for `ref` opens at: pacing's, within Soniox's 0.7..1.3; the user's own when there is none, or it fails (the speed-up is lost, not the speech). */
  private speedFor(ref: Ref | undefined): number {
    const { pacing, speed } = this.o;
    if (!pacing || ref === undefined) return speed;
    try {
      const asked = pacing.speedFor({ voice: this.o.leg, leg: this.homeLegs.get(ref) ?? this.o.leg, ref, speed, min: SONIOX_SPEED_MIN, max: SONIOX_SPEED_MAX });
      if (Number.isFinite(asked)) return asked;
      throw new Error(`answered ${String(asked)}`);
    } catch (error) {
      // A session side reports through its frames (the Logs), once: the pacing's own side reports the cause.
      if (!this.saidPacing) {
        this.saidPacing = true;
        this.frame('out', 'tts.pacing_failed', { message: describeCause(error) });
      }
      return speed;
    }
  }

  /** Delivers a row's completion to its home events and then lets go of the row's cross-leg mapping. */
  private finishRow(ref: Ref): void {
    const home = this.homes.get(ref);
    this.homes.delete(ref);
    this.homeLegs.delete(ref);
    (home ?? this.o.events).speechEnded?.({ ref });
  }

  private pendingEndRefs(): number[] {
    return this.pending.filter((op): op is Pending & { kind: 'end'; ref: number } => op.kind === 'end' && op.ref !== undefined).map((op) => op.ref);
  }

  private newStream(): SonioxTtsStream {
    const stream = new SonioxTtsStream(
      { apiKey: this.o.key, region: this.o.region, voice: this.o.voice, model: SONIOX_TTS_MODEL, sampleRate: SAMPLE_RATE, speed: this.o.speed, ...(this.o.pacing ? { speedFor: (ref) => this.speedFor(ref) } : {}), clientReferenceId: this.o.clientReferenceId },
      { clock: this.o.clock, openSocket: this.o.openSocket },
    );
    stream.setHandlers({
      onAudio: (pcm, info) => { if (stream === this.stream) this.onAudio(pcm, info.streamId, info.ref, info.span, info.speed); },
      onSegmentEnd: (end) => { if (stream === this.stream) this.onSegmentEnd(end); },
      onRowEnd: (ref) => { if (stream === this.stream && !this.closed) this.finishRow(ref); },
      onError: (code, message, hadActiveStream, scope, ref, lostRefs) => { if (stream === this.stream) this.failure(code, message, hadActiveStream, scope, ref, lostRefs); },
      onUnreadable: (error) => { if (stream === this.stream) this.unreadable(error); },
    });
    return stream;
  }

  /**
   * Opens a socket — at start, or because text needs one and it is down —
   * then sends what waited, in order. One at a time: text that arrives
   * while a socket opens, the start's included, waits for that socket.
   */
  private async ensure(atStart = false): Promise<void> {
    if (this.connecting || this.closed) return;
    this.connecting = true;
    this.stream?.close();
    this.stream = null;
    this.segments = new Map();
    this.sweeps = new Map();
    this.holdOnlyPending();
    const stream = this.newStream();
    this.opening = stream;
    let retry = false;
    const droppedEndRefs: number[] = [];
    try {
      await stream.connect();
      if (this.closed) {
        stream.close();
        return;
      }
      if (this.opening !== stream) {
        // Let go by `recycle()` as it opened: the next socket takes what waited.
        stream.close();
        retry = this.pending.some((op) => op.kind === 'text');
      } else {
        this.opening = null;
        this.stream = stream;
        if (!this.saidOpened) {
          this.saidOpened = true;
          this.o.opened?.();
        }
        this.reported = null;
        this.reportedLossRefs.clear();
        // A new socket, a new unreadable-frame episode (choice 7).
        this.readable = true;
        const pending = this.pending;
        this.pending = [];
        for (const op of pending) {
          if (op.kind === 'end') stream.endUtterance(op.ref);
          else stream.sendText(op.text, op.language, op.tag);
        }
      }
    } catch (error) {
      if (this.closed) return;
      if (this.opening !== stream) {
        // Let go by `recycle()`: deliberate, so nothing is said. Text that waited goes on a fresh socket.
        retry = this.pending.some((op) => op.kind === 'text');
        if (!retry) droppedEndRefs.push(...this.pendingEndRefs());
        if (!retry) this.pending = [];
      } else if (atStart) {
        // Silent until the first translation (choice 6): the Logs only. Text
        // that already waited on this socket is that translation: it retries.
        // An utterance end alone needs no socket.
        this.frame('in', 'tts.connect_failed', { message: describeCause(error) });
        retry = this.pending.some((op) => op.kind === 'text');
        if (!retry) droppedEndRefs.push(...this.pendingEndRefs());
        if (!retry) this.pending = [];
      } else {
        const lostRefs = [...new Set(this.pending.filter((op): op is Extract<Pending, { kind: 'text' }> => op.kind === 'text').map((op) => op.tag.ref))];
        droppedEndRefs.push(...this.pendingEndRefs());
        this.pending = [];
        // Trying to resume speech and failing is speech lost, whatever was active (the old client passed true).
        this.failure('connect_failed', describeCause(error), true, 'all', undefined, lostRefs);
      }
      for (const ref of droppedEndRefs) if (!this.closed) this.finishRow(ref);
      // What waited and was dropped here will never be spoken: its text goes too.
      this.holdOnlyPending();
    } finally {
      this.connecting = false;
      if (this.opening === stream) this.opening = null;
    }
    if (retry) void this.ensure();
  }

  private onAudio(pcm: Int16Array, streamId: string, ref: Ref | undefined, span: TextRange | undefined, speed: number | undefined): void {
    if (this.closed || ref === undefined || pcm.length === 0) return;
    this.frame('in', 'tts.audio', { bytes: pcm.byteLength });
    // Counted after the Logs line, right before the audio is said: a reader of a shared counter sees it move with the audio and at no other time.
    const index = this.counts.get(ref) ?? 0;
    this.counts.set(ref, index + 1);
    const entries = this.segments.get(streamId) ?? [];
    entries.push({ index, samples: pcm.length });
    this.segments.set(streamId, entries);
    // Speech flows again: a later failure is a new episode.
    this.reported = null;
    this.reportedLossRefs.clear();
    this.readable = true;
    const range = span ? this.provisional(streamId, ref, span, pcm.length) : undefined;
    const home = this.homes.get(ref);
    (home ?? this.o.events).audio({ ref, pcm, ...(range ? { range } : {}), ...(speed !== undefined ? { speed } : {}), ...(home ? { voice: this.o.leg } : {}) });
  }

  /** Where this chunk reaches in the span sent to its segment so far, at the leg's rate; none while the span has no letters. */
  private provisional(streamId: string, ref: Ref, span: TextRange, samples: number): TextRange | undefined {
    const sweep = this.sweeps.get(streamId) ?? { cum: 0, reached: 0, text: '' };
    this.sweeps.set(streamId, sweep);
    sweep.cum += samples;
    sweep.text = this.textOf(ref, span);
    const end = this.pace.reach(sweep.text, sweep.cum, sweep.reached);
    if (end === null) return undefined;
    const range: TextRange = [span[0] + sweep.reached, span[0] + end];
    sweep.reached = end;
    return range;
  }

  private onSegmentEnd(end: SonioxTtsSegmentEnd): void {
    const entries = this.segments.get(end.streamId);
    const sweep = this.sweeps.get(end.streamId);
    this.segments.delete(end.streamId);
    this.sweeps.delete(end.streamId);
    // Filled in or lost, the segment's text is done with either way. Speech switched off let it go
    // already: the text its chunks were placed in stands in, so a boundary still snaps past a surrogate pair.
    const held = end.ref !== undefined && end.span ? this.release(end.ref, end.span) : '';
    // The home of a ref whose chunks are all spoken is let go with them; a late chunk names it again (`speak`).
    // Kept until row completion (`finishRow`) delivers `speechEnded` through it: `onSegmentEnd` runs before `onRowEnd`.
    const home = end.ref !== undefined ? this.homes.get(end.ref) : undefined;
    const text = held.length > 0 ? held : sweep?.text ?? '';
    if (this.closed || !end.span || end.ref === undefined || !entries || entries.length === 0) return;
    // Clean or not, the chunks that arrived take the span: an unclean end (a kill, a lost socket,
    // speech switched off) would otherwise leave its row lit part way after the voice stopped.
    const [a, b] = end.span;
    const ranges = tileSpan([0, b - a], entries.map((e) => e.samples), text).map(([s, e]): TextRange => [a + s, a + e]);
    (home ?? this.o.events).speechRanges({ ref: end.ref, ranges: entries.map((e, k) => ({ index: e.index, range: ranges[k] })) });
    // Only a whole segment says how long its text takes to speak.
    if (end.clean) this.pace.learn(text, entries.reduce((n, e) => n + e.samples, 0));
  }

  private hold({ ref, span }: TextTag, text: string): void {
    const chunks = this.texts.get(ref) ?? [];
    chunks.push({ span, text });
    this.texts.set(ref, chunks);
  }

  /** The text of `ref`'s held chunks inside `span`, in order. */
  private textOf(ref: Ref, [a, b]: TextRange): string {
    return (this.texts.get(ref) ?? []).filter((c) => c.span[0] >= a && c.span[1] <= b).map((c) => c.text).join('');
  }

  /** The text of `ref`'s segment spanning `span`, and every chunk of `ref` up to its end let go: those segments are over. */
  private release(ref: Ref, span: TextRange): string {
    const chunks = this.texts.get(ref) ?? [];
    const text = this.textOf(ref, span);
    const left = chunks.filter((c) => c.span[1] > span[1]);
    if (left.length > 0) this.texts.set(ref, left);
    else this.texts.delete(ref);
    return text;
  }

  /** Only the text still waiting to be sent can end in a segment now: a socket that was let go took its live segments with it, unreported. */
  private holdOnlyPending(): void {
    this.texts = new Map();
    for (const op of this.pending) if (op.kind === 'text') this.hold(op.tag, op.text);
  }

  private failure(code: string, message: string, hadActiveStream: boolean, scope: SonioxTtsErrorScope, ref?: Ref, lostRefs?: number[]): void {
    // A drop that cost no speech is recovered silently the next time text needs the socket.
    if (this.closed || !hadActiveStream) return;
    const reported = this.reported;
    if (reported === 'all') return;
    if (scope === 'segment') {
      const newEpisode = reported !== 'segment';
      // Every distinct ref's loss is delivered (once per ref per episode) so review never waits on a killed ref;
      // frame logging and user notices stay deduplicated per episode.
      if (!newEpisode && (ref === undefined || this.reportedLossRefs.has(ref))) return;
      if (ref !== undefined) this.reportedLossRefs.add(ref);
      if (newEpisode) {
        this.reported = scope;
        this.frame('out', 'tts.degraded', { code, message, scope });
      }
      this.o.events.degraded({ code: 'tts_segment_lost', message: `Soniox TTS ${code}: ${message}`, reason: `tts_${code}`, ...(ref !== undefined ? { ref } : {}) });
      return;
    }
    this.reported = scope;
    this.reportedLossRefs.clear();
    this.frame('out', 'tts.degraded', { code, message, scope });
    this.o.events.degraded({ code: 'tts_stopped', message: `Soniox TTS ${code}: ${message}`, reason: `tts_${code}`, ...(lostRefs ? { lostRefs: lostRefs.filter((r) => !this.homes.has(r)) } : {}), ...(ref !== undefined ? { ref } : {}) });
  }

  /** The Logs only, on the ok → failing transition (choice 7): the old client dropped such a frame silently, and it costs the user nothing to act on. */
  private unreadable(error: unknown): void {
    if (this.closed || !this.readable) return;
    this.readable = false;
    this.frame('in', 'tts.unreadable', { message: describeCause(error) });
  }

  private frame(direction: 'in' | 'out', type: string, payload?: unknown): void {
    if (!this.closed) this.o.events.frame({ direction, type, ...(payload === undefined ? {} : { payload: framePayload(payload) }) });
  }
}
