/**
 * Gemini Transcribe on the adapter contract: one leg, one Live connection
 * (`connection.ts`) with this leg's setup, and Gemini's interim and final
 * transcriptions turned into source segments (`segments.ts`). It never
 * translates and never speaks. A start resolves once the server answers
 * the setup, so a refused key or model rejects it in words. A connection
 * that closes unasked is judged by `dropAction`: a transport close comes
 * back through the shared reconnector, a new connection with the same key
 * and setup, the audio said meanwhile (up to `BACKLOG_SAMPLES`) and the
 * presses made or released meanwhile going up on it first, in order; a
 * refused key or a spent quota fails the leg at once, as does any other
 * close. Gemini ends every session at 10 minutes, so before that (and when
 * the server says `goAway`) the session hands over to a spare connection
 * opened alongside (a failed one retried once), at a gap between segments,
 * the old one kept until its last segment closes or for `RETIRE_MS`: the
 * run hears nothing of it, and a close of the connection in use while the
 * spare is ready is the spare's to take over.
 * Every timer reads the request's clock, and nothing is said but through
 * events.
 */
import { AdapterStartError, type Adapter, type AdapterEvents, type AdapterSession, type StartRequest } from '../../lib/contract/adapter';
import { framePayload } from '../../lib/contract/framePayload';
import { describeCause } from '../../lib/diagnostics/describeCause';
import { closeCodeAction, createReconnector, type AttemptResult, type DropInfo, type GiveUp, type Reconnector } from '../../lib/session/reconnect';
import { nativeSocket, type OpenSocket } from '../gemini/socket';
import type { GeminiTranscribeConfig } from './config';
import { openLiveConnection, SetupClosedError, type LiveConnection } from './connection';
import { TranscriptSegments, type RefCounter } from './segments';
import type { GeminiCredentials } from './settings';
import { ACTIVITY_END, ACTIVITY_START, AUDIO_STREAM_END, audioFrame, closeFailureCode, setupFrame, type GeminiServerMessage } from './wire';

/** The audio kept while no connection is live, for the next one: 10 s at 24 kHz, the oldest dropped past it. */
export const BACKLOG_SAMPLES = 240_000;
/** How long after its setup's answer a connection in use begins handing over: Gemini closes a session at 10 minutes. */
export const HANDOVER_AT_MS = 540_000;
/** How long after its setup's answer the switch no longer waits for a gap between segments. */
export const FORCE_AT_MS = 585_000;
/** How long a connection handed over from may keep its open segment waiting for its final. */
export const RETIRE_MS = 5_000;
/** How long before a `goAway`'s time is up the switch is forced. */
export const GO_AWAY_MARGIN_MS = 5_000;
/** How long after a spare failed another is opened, once per handover cause. */
export const SPARE_RETRY_MS = 3_000;
/** The time a spare is allowed to set up before the forced switch: a retry that could not be ready by then is not made. */
export const SPARE_SETUP_MS = 5_000;
/** Why the leg fails when the reconnect gave up with no attempt's words. */
const CONNECTION_LOST = 'The Gemini connection was lost and could not be restored.';
const LOST = 'connection_lost';

export interface GeminiTranscribeAdapterDeps {
  /** `new WebSocket(url)` in the app; a `FakeSocket` factory in tests. */
  openSocket: OpenSocket;
}

type TranscribeRequest = StartRequest<GeminiTranscribeConfig, GeminiCredentials>;
type Transcription = NonNullable<NonNullable<GeminiServerMessage['serverContent']>['inputTranscription']>;
type SegmentSink = Pick<AdapterEvents, 'segmentOpened' | 'segmentText' | 'segmentClosed'>;
/** What began a handover: the session cap's time, or the server's `goAway`. */
type HandoverCause = 'cap' | 'go_away';

/**
 * What an unasked close of the live connection means: a refused key or a
 * spent quota, said in its reason, ends the leg as such whatever the code
 * (another connection would only hear it again); else the close by its code,
 * a transport close reconnecting and anything else ending the leg.
 */
export function dropAction(code: number, reason: string): 'reconnect' | 'auth' | 'rate_limit' | 'end' {
  const cause = closeFailureCode(code, reason);
  if (cause === 'auth' || cause === 'rate_limit') return cause;
  return closeCodeAction(code);
}

/**
 * What waits for the next connection while none is live, in order: the audio, and push-to-talk's turn markers —
 * `'start'` and `'end'` for an `activityStart` / `activityEnd` not yet sent. Under manual turns Gemini transcribes
 * only inside an activity, so a press's audio goes up between its own markers.
 */
type Kept = Int16Array | 'start' | 'end';

/** One connection and the segments its transcriptions build: each connection's words land in its own segments. */
interface Link {
  connection: LiveConnection;
  segments: TranscriptSegments;
  /** When the server answered its setup: its session's times count from it. */
  answeredAt: number;
  /** Why it is no use as a spare: the server said `goAway` to it before it could take over. */
  goneAway?: string;
  /** A close heard before the link had its part (the one in use, a spare) — right behind the setup's answer. */
  closedEarly(): { code: number; reason: string } | null;
}

/** A handover under way: a spare connection opening alongside the one in use, with the same setup. */
interface Handover {
  cause: HandoverCause;
  /** Closes the spare while it opens; the session's own abort reaches it too. */
  controller: AbortController;
  /** The spare, once its setup is answered. */
  spare: Link | null;
}

/** A final as the Logs show it. */
function finalFrame(t: Transcription): Record<string, unknown> {
  return {
    ...(t.text !== undefined ? { text: t.text } : {}),
    ...(t.languageCode ? { languageCode: t.languageCode } : {}),
  };
}

/** A close in Google's words. */
function closeMessage(code: number, reason: string): string {
  return `[Gemini ${code}] ${reason || 'the connection closed'}`;
}

/** A duration as Google's JSON writes one (`"50s"`, `"1.5s"`), in ms; null for anything else. */
function durationMs(text: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(text ?? '');
  return m ? Number(m[1]) * 1_000 : null;
}

class GeminiTranscribeSession {
  private ended = false;
  /** Aborted by the stop: whatever connection is still opening closes at once. */
  private readonly controller = new AbortController();
  /** Shared by every connection's segments, so refs keep counting across them. */
  private readonly refs: RefCounter = { next: 0 };
  /** The connection in use; null until the setup is answered, while a reconnect runs, and once the session has ended. */
  private current: Link | null = null;
  /** Manual turns: a press is held. */
  private pressed = false;
  /** Manual turns: the connections the last press's `activityStart` went up on, a forced switch carrying it onto the next. */
  private pressedOn: Link[] = [];
  private readonly reconnector: Reconnector;
  /** The drop the reconnector took up last: what a give-up reports with. */
  private drop: DropInfo | null = null;
  /** Why this drop's last attempt failed, in words: what the leg's failure says at a give-up. */
  private lastFailure: string | null = null;
  /** What was said while no connection was live, oldest first: at most `BACKLOG_SAMPLES` of audio in all, every marker kept. */
  private backlog: Kept[] = [];
  private backlogSamples = 0;
  /** Manual turns: an `activityStart` went up on the connection in use and its `activityEnd` has not. */
  private activityOpen = false;
  /** Connections whose setup was answered that nothing has taken up yet (an attempt's, before its code resumes): a stop closes them too. */
  private readonly answered = new Set<LiveConnection>();
  /** The handover under way, from its begin to the switch or the spare's failure. */
  private handover: Handover | null = null;
  /** The connection in use's times: the handover's begin, and the forced switch (the cap's or a `goAway`'s, the earlier). */
  private cancelBegin: (() => void) | null = null;
  private forceTimer: { at: number; cancel: () => void } | null = null;
  /** The switch no longer waits for a gap between segments. */
  private forced = false;
  /** A failed spare's retry, waiting to open; and the causes whose spare was retried already, for the connection in use. */
  private cancelRetry: (() => void) | null = null;
  private readonly retried = new Set<HandoverCause>();
  /** Connections handed over from, each until its open segment closes: what began it, and its `RETIRE_MS` timer. */
  private readonly retiring = new Map<Link, { cause: HandoverCause; cancel: () => void }>();
  /** Inside a call that may close the current segment: the switch waits until it is done (`settling`). */
  private handling = 0;

  constructor(private readonly request: TranscribeRequest, private readonly events: AdapterEvents, private readonly openSocket: OpenSocket) {
    this.reconnector = createReconnector({
      clock: request.clock,
      frame: (type, payload) => this.frame('in', type, payload),
      reconnecting: (e) => this.events.reconnecting(e),
      reconnected: (e) => this.events.reconnected(e),
      gaveUp: (e) => this.gaveUp(e),
      attempt: ({ signal }) => this.attempt(signal),
    });
  }

  /** Resolves once the server answers the setup; rejects, leaving nothing open, when it refuses, drops, does not answer in time, or the signal aborts. */
  async open(): Promise<void> {
    const { signal, config } = this.request;
    // The request's signal cancels the start only: once open, the session ends by `stop()`.
    const onAbort = () => this.controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    let link: Link;
    try {
      link = await this.connect(this.controller.signal);
    } catch (error) {
      this.shutdown();
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    this.frame('out', 'session.opened', { model: config.model, manual: config.manual, languages: config.languageCodes, vocabulary: config.vocabulary?.length ?? 0 });
    this.adopt(link);
  }

  api(): AdapterSession {
    return {
      info: { transport: 'websocket' },
      appendAudio: (pcm) => this.appendAudio(pcm),
      // Not offered (`textInput: false`).
      appendText: () => {},
      beginTurn: () => this.beginTurn(),
      endTurn: () => this.endTurn(false),
      cancelTurn: () => this.endTurn(true),
      networkRestored: () => this.reconnector.wake(),
      stop: () => {
        this.shutdown();
        return Promise.resolve();
      },
    };
  }

  /** One connection with this leg's setup, and its own segments; resolves once the server answers the setup. */
  private async connect(signal: AbortSignal): Promise<Link> {
    const { request } = this;
    // Made as the setup is answered, before any of its messages is handed on.
    let link = null as Link | null;
    let closedEarly: { code: number; reason: string } | null = null;
    const segments = new TranscriptSegments({
      sink: this.sinkOf(() => link),
      refs: this.refs,
      clock: request.clock,
      detected: request.config.detected,
      report: (type, payload) => this.frame('in', type, payload),
    });
    try {
      await openLiveConnection({
        openSocket: this.openSocket,
        apiKey: request.credentials.apiKey,
        setup: setupFrame(request.config),
        clock: request.clock,
        signal,
        frame: (direction, type, payload) => this.frame(direction, type, payload),
        handlers: {
          ready: (connection) => {
            this.answered.add(connection);
            link = { connection, segments, answeredAt: request.clock.now(), closedEarly: () => closedEarly };
          },
          message: (m) => this.heard(link!, m),
          // A close can land before the code awaiting this connection gives it its part: kept for that code.
          closed: (code, reason) => {
            if (!this.linkClosed(link!, code, reason)) closedEarly = { code, reason };
          },
        },
      });
      return link!;
    } catch (error) {
      segments.stop();
      throw error;
    }
  }

  /**
   * A connection's segments speak as the session's own; a segment closing may be the gap a handover waits for, or
   * the last a retiring connection waits for. A close whose final leaves later stretches open is neither: the
   * segments are still open, with those stretches as their open segment.
   */
  private sinkOf(linkOf: () => Link | null): SegmentSink {
    return {
      segmentOpened: (e) => this.events.segmentOpened(e),
      segmentText: (e) => this.events.segmentText(e),
      segmentClosed: (e) => {
        this.events.segmentClosed(e);
        const link = linkOf();
        if (!link || link.segments.open) return;
        if (this.retiring.has(link)) this.retired(link);
        else if (link === this.current) this.maySwitch();
      },
    };
  }

  /**
   * Makes `link` the connection in use, with its own handover times counted from its setup's answer; a close it
   * heard before that is its drop now. False when it dropped so.
   */
  private adopt(link: Link): boolean {
    this.answered.delete(link.connection);
    this.clearTimes();
    this.current = link;
    this.retried.clear();
    const { clock } = this.request;
    this.cancelBegin = clock.setTimeout(() => {
      this.cancelBegin = null;
      this.beginHandover('cap');
    }, Math.max(0, link.answeredAt + HANDOVER_AT_MS - clock.now()));
    this.forceBy(link.answeredAt + FORCE_AT_MS);
    const early = link.closedEarly();
    if (early) this.closed(link, early.code, early.reason);
    return this.current === link;
  }

  /** The connection in use's handover times cancelled, a spare's retry with them: it is no longer in use, or the session ended. */
  private clearTimes(): void {
    this.cancelBegin?.();
    this.cancelBegin = null;
    this.forceTimer?.cancel();
    this.forceTimer = null;
    this.forced = false;
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  /**
   * A close of one of the session's connections, by its part: the one in use drops (`closed`); a spare's or a
   * retiring one's is never a drop. False when the connection has no part yet.
   */
  private linkClosed(link: Link, code: number, reason: string): boolean {
    if (link === this.current) this.closed(link, code, reason);
    else if (this.handover && link === this.handover.spare) this.spareFailed(this.handover, closeMessage(code, reason));
    else if (this.retiring.has(link)) this.retired(link);
    else return false;
    return true;
  }

  /** Sends on the current connection while it is live; false otherwise. */
  private send(frame: string): boolean {
    return !this.ended && this.current !== null && this.current.connection.send(frame);
  }

  /** On the live connection, with no frame per chunk (the hot-path rule); kept for the next connection while none is live. */
  private appendAudio(pcm: Int16Array): void {
    if (this.ended) return;
    const connection = this.current?.connection;
    if (connection?.live) {
      connection.send(audioFrame(pcm));
      return;
    }
    this.backlog.push(pcm);
    this.backlogSamples += pcm.length;
    // Past the limit the oldest audio goes; a marker never does.
    while (this.backlogSamples > BACKLOG_SAMPLES) {
      const excess = this.backlogSamples - BACKLOG_SAMPLES;
      const at = this.backlog.findIndex((k) => typeof k !== 'string');
      const oldest = this.backlog[at] as Int16Array;
      if (oldest.length <= excess) {
        this.backlog.splice(at, 1);
        this.backlogSamples -= oldest.length;
      } else {
        this.backlog[at] = oldest.subarray(excess);
        this.backlogSamples -= excess;
      }
    }
  }

  /**
   * `activityStart` on the live connection, framed, and owed its server ACTIVITY_START by that connection's segments
   * (a cancel takes back only what follows it); kept in order with the audio while none is live.
   */
  private startActivity(): void {
    if (this.send(ACTIVITY_START)) {
      this.activityOpen = true;
      this.pressedOn.push(this.current!);
      this.current!.segments.pressBegan();
      this.frame('out', 'realtime_input.activity_start');
    } else {
      this.backlog.push('start');
    }
  }

  /** `activityEnd` on the live connection, framed; kept in order with the audio while none is live, unless the press was cancelled. */
  private endActivity(cancelled: boolean): void {
    if (this.send(ACTIVITY_END)) {
      this.activityOpen = false;
      this.frame('out', 'realtime_input.activity_end', cancelled ? { cancelled: true } : undefined);
    } else if (cancelled) {
      this.dropCancelledPress();
    } else {
      this.backlog.push('end');
    }
  }

  /**
   * A press cancelled while no connection is live: its kept audio goes, with its `'start'`, so nothing of it goes up
   * (its segment was taken back already). Its audio is what was kept after the last marker; when that marker is not
   * its `'start'`, its `activityStart` went up on the connection that is going, and nothing opens it again.
   */
  private dropCancelledPress(): void {
    let from = this.backlog.length;
    while (from > 0 && typeof this.backlog[from - 1] !== 'string') from -= 1;
    if (from > 0 && this.backlog[from - 1] === 'start') from -= 1;
    else this.activityOpen = false;
    for (const k of this.backlog.splice(from)) if (typeof k !== 'string') this.backlogSamples -= k.length;
  }

  /** The kept audio and markers go up on the connection that came back, in order; a press left with no audio between its markers goes. */
  private sendKept(): void {
    const kept = this.backlog;
    this.backlog = [];
    this.backlogSamples = 0;
    for (let i = 0; i < kept.length; i += 1) {
      const k = kept[i];
      if (k === 'start' && kept[i + 1] === 'end') i += 1;
      else if (k === 'start') this.startActivity();
      else if (k === 'end') this.endActivity(false);
      else this.appendAudio(k);
    }
  }

  /**
   * A connection's message, into that connection's segments, whichever part it has: a retiring one's last words
   * still reach its own. Interims are the hot path: never framed. Only the connection in use's `goAway` counts.
   */
  private heard(link: Link, m: GeminiServerMessage): void {
    if (this.ended) return;
    const { segments } = link;
    this.settling(() => {
      if (m.usageMetadata) this.frame('in', 'server.usage_metadata', m.usageMetadata);
      const activity = m.voiceActivity;
      if (activity) {
        this.frame('in', 'server.voice_activity', {
          ...(activity.type ? { type: activity.type } : {}),
          ...(activity.audioOffset ? { audioOffset: activity.audioOffset } : {}),
        });
        if (activity.type === 'ACTIVITY_START') segments.activityStarted();
        else if (activity.type === 'ACTIVITY_END') segments.activityEnded();
      }
      const content = m.serverContent;
      const interim = content?.interimInputTranscription?.text;
      if (interim) segments.interim(interim);
      const final = content?.inputTranscription;
      if (final) {
        this.frame('in', 'server_content.input_transcription', finalFrame(final));
        if (final.text !== undefined) segments.final(final.text, final.languageCode);
      }
      if (m.goAway) {
        const { timeLeft } = m.goAway;
        this.frame('in', 'server.go_away', timeLeft ? { timeLeft } : {});
        if (link === this.current) this.goAway(timeLeft);
        else if (!this.retiring.has(link)) this.spareGoneAway(link, timeLeft);
      }
    });
  }

  /**
   * Runs `fn`, which may close the current segment, and checks the switch once it is done: a switch from inside
   * the segments' own call would retire a connection whose segments are still at work, or come between a release
   * and its `activityEnd`.
   */
  private settling(fn: () => void): void {
    this.handling += 1;
    try {
      fn();
    } finally {
      this.handling -= 1;
    }
    this.maySwitch();
  }

  /**
   * A press: `activityStart`. Manual turns only. The segments' stretches follow the server's voice activity, not
   * the key: the server says it in order with its transcriptions, so a cancelled press's late words come before
   * the re-press's speech is said to begin. While no connection is live the press is kept with the audio.
   */
  private beginTurn(): void {
    if (this.ended || !this.request.config.manual || this.pressed) return;
    this.pressed = true;
    this.pressedOn = [];
    this.startActivity();
  }

  /**
   * A release: `activityEnd`. A cancel also takes back what the press said, and its late final with it, never what an
   * earlier press's row shows (`takeBack`): on the connection in use, and on one retiring that the press went up on
   * before a forced switch. A switch held back by the press may follow.
   */
  private endTurn(cancelled: boolean): void {
    if (this.ended || !this.request.config.manual || !this.pressed) return;
    this.pressed = false;
    const pressedOn = this.pressedOn;
    this.pressedOn = [];
    this.settling(() => {
      if (cancelled) {
        this.current?.segments.takeBack();
        for (const link of new Set(pressedOn)) if (link !== this.current && this.retiring.has(link)) link.segments.takeBack();
      }
      this.endActivity(cancelled);
    });
  }

  /**
   * An unasked close of the connection in use (`dropAction`): a refused key or a spent quota fails the leg as
   * such. Otherwise a spare already set up takes over at once, unannounced; with none, a spare still opening is
   * closed, a transport close reconnects, and any other close fails the leg as the connection lost, in Google's
   * words. Either way the open segments close as they stand first, a retiring connection's with them, and the
   * handover's times go.
   */
  private closed(link: Link, code: number, reason: string): void {
    if (this.ended || link !== this.current) return;
    this.frame('in', 'session.closed', { code, reason });
    this.clearTimes();
    for (const old of [...this.retiring.keys()]) this.retired(old);
    const action = dropAction(code, reason);
    // A spare already set up takes over, unless the close says the key or the quota is spent: it would hear it too.
    const spare = action === 'auth' || action === 'rate_limit' ? null : this.handover?.spare;
    if (spare) {
      this.dropOnto(link, this.handover!, spare);
      return;
    }
    this.dropSpare();
    if (action === 'reconnect') {
      this.dropped(link, code);
      return;
    }
    link.segments.abandon();
    this.end({
      code: action === 'end' ? LOST : action,
      message: closeMessage(code, reason),
      drop: { cause: 'close', closeCode: code, retryable: false, managed: false },
    });
  }

  /**
   * The connection in use let go after its close: its open segment closes as it stands (the run hands it on as it
   * is, so a final for it would come too late), and a press open on it opens again on the next connection, ahead
   * of what was kept meanwhile.
   */
  private letGo(link: Link): void {
    this.current = null;
    this.release(link);
    if (this.activityOpen) {
      this.backlog.unshift('start');
      this.activityOpen = false;
    }
  }

  /**
   * A drop worth retrying. Break before make: the connection is let go, and only then does the reconnector take
   * the drop up, its first attempt starting inside that call. A drop while an attempt is in flight is that
   * attempt's connection: the reconnector fails the attempt and goes on with the same drop.
   */
  private dropped(link: Link, code: number): void {
    this.letGo(link);
    const drop: DropInfo = { cause: 'close', closeCode: code, retryable: true, managed: false };
    if (this.reconnector.active) {
      this.reconnector.dropped(drop);
      return;
    }
    // A drop the reconnector takes up: its words start afresh.
    this.drop = drop;
    this.lastFailure = null;
    this.reconnector.dropped(drop);
  }

  /** A connection done with: its open segment closed as it stands, nothing more said from it, its socket closed. */
  private release(link: Link): void {
    this.answered.delete(link.connection);
    link.segments.abandon();
    link.segments.stop();
    link.connection.close();
  }

  /** A handover begins: a spare opens alongside the connection in use. One at a time; a retry waiting gives way to it. */
  private beginHandover(cause: HandoverCause, retry = false): void {
    if (this.ended || !this.current || this.handover) return;
    this.cancelRetry?.();
    this.cancelRetry = null;
    const handover: Handover = { cause, controller: new AbortController(), spare: null };
    this.handover = handover;
    this.frame('in', 'session.handover', { phase: 'begin', cause, ...(retry ? { retry: true } : {}) });
    void this.openSpare(handover);
  }

  /**
   * The spare: a connection with the start's key and setup, on a signal the session's abort reaches, so a stop
   * closes it as it opens. Set up, it waits for the switch; failing, the handover ends with a frame and nothing
   * else but one retry (`retrySpare`), the connection in use going on (its cap's close then reconnects).
   */
  private async openSpare(handover: Handover): Promise<void> {
    const abort = () => handover.controller.abort(new Error('The handover was abandoned.'));
    this.controller.signal.addEventListener('abort', abort, { once: true });
    let link: Link;
    try {
      link = await this.connect(handover.controller.signal);
    } catch (error) {
      this.spareFailed(handover, describeCause(error));
      return;
    } finally {
      this.controller.signal.removeEventListener('abort', abort);
    }
    if (this.ended || this.handover !== handover) {
      this.release(link);
      return;
    }
    this.answered.delete(link.connection);
    const early = link.closedEarly();
    const unusable = early ? closeMessage(early.code, early.reason) : link.goneAway;
    if (unusable !== undefined) {
      this.release(link);
      this.spareFailed(handover, unusable);
      return;
    }
    handover.spare = link;
    this.maySwitch();
  }

  /**
   * A `goAway` to a connection not in use: a spare the server is already ending is no use, so it fails as a spare
   * does, leaving the next handover free to open a fresh one (the connection in use keeps its forced switch). Heard
   * right behind its setup's answer, before the spare is placed, it is kept for `openSpare`.
   */
  private spareGoneAway(link: Link, timeLeft: string | undefined): void {
    link.goneAway = `The spare connection was told to go away${timeLeft ? ` (${timeLeft} left)` : ''}.`;
    if (this.handover && link === this.handover.spare) this.spareFailed(this.handover, link.goneAway);
  }

  /** The spare failed to set up, or closed before the switch: the handover ends, said in a frame only, and another spare may follow. */
  private spareFailed(handover: Handover, message: string): void {
    if (this.ended || this.handover !== handover) return;
    this.handover = null;
    if (handover.spare) this.release(handover.spare);
    this.frame('in', 'session.handover_failed', { cause: handover.cause, message });
    this.retrySpare(handover.cause);
  }

  /**
   * One more spare `SPARE_RETRY_MS` after a failed one (a transient failure need not leave the cap to the visible
   * reconnect), once per cause for the connection in use, and only when it could still be set up before the forced
   * switch; else, as when the retry fails too, the connection in use goes on alone.
   */
  private retrySpare(cause: HandoverCause): void {
    if (this.retried.has(cause) || this.cancelRetry || !this.current || !this.forceTimer) return;
    const { clock } = this.request;
    if (clock.now() + SPARE_RETRY_MS + SPARE_SETUP_MS > this.forceTimer.at) return;
    this.retried.add(cause);
    this.cancelRetry = clock.setTimeout(() => {
      this.cancelRetry = null;
      this.beginHandover(cause, true);
    }, SPARE_RETRY_MS);
  }

  /** The handover under way given up: its spare closes, set up or still opening. */
  private dropSpare(): void {
    const handover = this.handover;
    if (!handover) return;
    this.handover = null;
    handover.controller.abort(new Error('The handover was abandoned.'));
    if (handover.spare) this.release(handover.spare);
  }

  /** The server is ending the connection in use: hand over now, forced `GO_AWAY_MARGIN_MS` before its time is up, at once when it names none. */
  private goAway(timeLeft: string | undefined): void {
    this.beginHandover('go_away');
    const ms = durationMs(timeLeft);
    this.forceBy(this.request.clock.now() + (ms === null ? 0 : Math.max(0, ms - GO_AWAY_MARGIN_MS)));
  }

  /** The switch is forced at `at`, or earlier when it already was due earlier; at once when `at` has come. */
  private forceBy(at: number): void {
    if (this.forced) return;
    const { clock } = this.request;
    if (at <= clock.now()) {
      this.force();
      return;
    }
    if (this.forceTimer && this.forceTimer.at <= at) return;
    this.forceTimer?.cancel();
    this.forceTimer = { at, cancel: clock.setTimeout(() => this.force(), at - clock.now()) };
  }

  private force(): void {
    this.forced = true;
    this.forceTimer?.cancel();
    this.forceTimer = null;
    this.maySwitch();
  }

  /**
   * The switch, once the spare is set up and the connection in use is at a gap: no segment open, no press held;
   * forced, whatever is open. Checked as the spare is set up, as the current segment closes, at a release, and
   * when forced. Both must still be live: one closing is about to say so.
   */
  private maySwitch(): void {
    const { current, handover } = this;
    const spare = handover?.spare;
    if (this.ended || this.handling > 0 || !current || !handover || !spare) return;
    if (!current.connection.live || !spare.connection.live) return;
    if (!this.forced && (current.segments.open || this.pressed)) return;
    this.switchOver(current, handover, spare);
  }

  /**
   * Make before break: the spare becomes the connection in use, the audio going to it from now on (both were
   * live, so nothing was kept), and the old one retires. A press held through a forced switch ends on the old
   * connection and opens on the new; else the old one's stream ends, so its server says what it still holds.
   */
  private switchOver(old: Link, handover: Handover, spare: Link): void {
    this.handover = null;
    this.frame('in', 'session.handover', { phase: 'switch', cause: handover.cause, ...(this.forced ? { forced: true } : {}) });
    if (this.pressed) {
      old.connection.send(ACTIVITY_END);
      this.frame('out', 'realtime_input.activity_end');
    } else {
      old.connection.send(AUDIO_STREAM_END);
      this.frame('out', 'realtime_input.audio_stream_end');
    }
    this.activityOpen = false;
    this.adopt(spare);
    if (this.pressed) this.startActivity();
    this.retire(old, handover.cause);
  }

  /** The connection in use dropped with a spare set up: the spare takes over at once, no reconnect; what was kept meanwhile goes up on it first. */
  private dropOnto(old: Link, handover: Handover, spare: Link): void {
    this.letGo(old);
    this.handover = null;
    this.frame('in', 'session.handover', { phase: 'switch', cause: handover.cause, forced: true });
    this.adopt(spare);
    this.sendKept();
  }

  /**
   * A connection handed over from stays until its open segment closes (its final, the stall), or `RETIRE_MS` after
   * the switch. With nothing open it still waits: what it heard last may not have come back yet (a press released
   * just before the switch, speech whose first interim had not come), and a late interim or final opens its own
   * segment, the one it then waits for.
   */
  private retire(link: Link, cause: HandoverCause): void {
    this.retiring.set(link, { cause, cancel: this.request.clock.setTimeout(() => this.retired(link), RETIRE_MS) });
  }

  /** A retiring connection done with: what is still open closes as it stands, and its socket closes. */
  private retired(link: Link): void {
    const entry = this.retiring.get(link);
    if (!entry) return;
    this.retiring.delete(link);
    entry.cancel();
    this.release(link);
    this.frame('in', 'session.handover', { phase: 'retired', cause: entry.cause });
  }

  /**
   * One reconnect attempt: a connection with the start's key and setup, opened on a signal that either the
   * reconnector's (the budget's end, a stop) or the session's own abort ends, so a stop closes a socket still
   * opening before it returns. Made current, what was kept goes up on it first, in order. A setup refused as a live
   * connection's close would end the leg (`dropAction`) stops the attempts, as does a refused key or a spent quota;
   * any other failure lets the next attempt follow.
   */
  private async attempt(signal: AbortSignal): Promise<AttemptResult> {
    // An answer nobody reads; it leaves the last failure's words as they were.
    const abandoned: AttemptResult = { ok: false, final: false, code: LOST, message: 'The attempt was abandoned.', reissued: false, reissueMs: 0 };
    const failed = (code: string, message: string): AttemptResult => {
      this.lastFailure = message;
      return { ok: false, final: false, code, message, reissued: false, reissueMs: 0 };
    };
    if (signal.aborted || this.ended) return abandoned;
    const either = new AbortController();
    const abort = () => either.abort(new Error('The attempt was abandoned.'));
    // The reconnector's signal is every attempt's of this drop: the listener goes when this attempt ends.
    signal.addEventListener('abort', abort, { once: true });
    this.controller.signal.addEventListener('abort', abort, { once: true });
    let link: Link;
    try {
      link = await this.connect(either.signal);
    } catch (error) {
      // Closed by the abort: not the attempt's own failure.
      if (signal.aborted || this.ended) return abandoned;
      const code = error instanceof AdapterStartError ? error.code : 'network';
      const message = describeCause(error);
      // Another attempt would only hear the same answer.
      const ends = error instanceof SetupClosedError && dropAction(error.close.code, error.close.reason) === 'end';
      if (code === 'auth' || code === 'rate_limit' || ends) {
        this.lastFailure = message;
        return { ok: false, final: true, reason: 'refused', code: ends ? LOST : code, message };
      }
      return failed(code, message);
    } finally {
      signal.removeEventListener('abort', abort);
      this.controller.signal.removeEventListener('abort', abort);
    }
    if (signal.aborted || this.ended) {
      this.release(link);
      return abandoned;
    }
    // It dropped right behind its setup's answer (`adopt` made that its drop): the next attempt follows.
    if (!this.adopt(link)) return failed(LOST, 'The new connection dropped as it opened.');
    this.sendKept();
    return { ok: true, reissued: false, reissueMs: 0 };
  }

  /**
   * The attempts ended without a connection: the leg fails with the policy's code and the drop it gave up on, in
   * the last attempt's words, or the lost connection's when none failed in words; the verdict stays in `giveUp`.
   */
  private gaveUp(e: GiveUp): void {
    const { code, message: _verdict, ...giveUp } = e;
    this.end({ code, message: this.lastFailure ?? CONNECTION_LOST, ...(this.drop ? { drop: this.drop } : {}), giveUp });
  }

  /** The session ends by itself: said once, then nothing. */
  private end(failure: Parameters<AdapterEvents['failed']>[0]): void {
    if (this.ended) return;
    this.shutdown();
    this.events.failed(failure);
  }

  /** Closes every socket before it returns (the `stop()` rule): the one in use, a spare, the retiring ones, any still opening; idempotent. */
  private shutdown(): void {
    if (this.ended) return;
    this.ended = true;
    // Waits and an attempt's or a spare's connection still opening: cancelled, and nothing more said.
    this.reconnector.cancel();
    this.controller.abort(new Error('The session stopped.'));
    this.clearTimes();
    this.backlog = [];
    this.backlogSamples = 0;
    this.activityOpen = false;
    // Answered, not yet taken up: closed here, as the code awaiting it will only resume after this returns.
    for (const connection of this.answered) connection.close();
    this.answered.clear();
    for (const { cancel } of this.retiring.values()) cancel();
    const links = [this.current, this.handover?.spare, ...this.retiring.keys()];
    this.current = null;
    this.handover = null;
    this.retiring.clear();
    for (const link of links) {
      link?.connection.close();
      link?.segments.stop();
    }
  }

  private frame(direction: 'in' | 'out', type: string, payload?: unknown): void {
    if (!this.ended) this.events.frame({ direction, type, ...(payload === undefined ? {} : { payload: framePayload(payload) }) });
  }
}

export function createGeminiTranscribeAdapter(deps: Partial<GeminiTranscribeAdapterDeps> = {}): Adapter<GeminiTranscribeConfig, GeminiCredentials> {
  const openSocket = deps.openSocket ?? nativeSocket;
  return {
    async start(request, events) {
      if (request.signal.aborted) throw request.signal.reason ?? new Error('aborted');
      const session = new GeminiTranscribeSession(request, events, openSocket);
      await session.open();
      return session.api();
    },
  };
}
