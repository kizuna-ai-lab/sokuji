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
 * close. Every timer reads the request's clock, and nothing is
 * said but through events.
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
import { ACTIVITY_END, ACTIVITY_START, audioFrame, closeFailureCode, setupFrame, type GeminiServerMessage } from './wire';

/** The audio kept while no connection is live, for the next one: 10 s at 24 kHz, the oldest dropped past it. */
export const BACKLOG_SAMPLES = 240_000;
/** Why the leg fails when the reconnect gave up with no attempt's words. */
const CONNECTION_LOST = 'The Gemini connection was lost and could not be restored.';
const LOST = 'connection_lost';

export interface GeminiTranscribeAdapterDeps {
  /** `new WebSocket(url)` in the app; a `FakeSocket` factory in tests. */
  openSocket: OpenSocket;
}

type TranscribeRequest = StartRequest<GeminiTranscribeConfig, GeminiCredentials>;
type Transcription = NonNullable<NonNullable<GeminiServerMessage['serverContent']>['inputTranscription']>;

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
  /** A close heard before the link was the one in use (right behind the setup's answer): its drop once it is. */
  closedEarly(): { code: number; reason: string } | null;
}

/** A final as the Logs show it. */
function finalFrame(t: Transcription): Record<string, unknown> {
  return {
    ...(t.text !== undefined ? { text: t.text } : {}),
    ...(t.languageCode ? { languageCode: t.languageCode } : {}),
  };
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
    const segments = new TranscriptSegments({ sink: this.events, refs: this.refs, clock: request.clock, detected: request.config.detected });
    let link: Link | null = null;
    let closedEarly: { code: number; reason: string } | null = null;
    try {
      const connection = await openLiveConnection({
        openSocket: this.openSocket,
        apiKey: request.credentials.apiKey,
        setup: setupFrame(request.config),
        clock: request.clock,
        signal,
        frame: (direction, type, payload) => this.frame(direction, type, payload),
        handlers: {
          ready: (connection) => this.answered.add(connection),
          message: (m) => this.heard(segments, m),
          // A close can land before the code awaiting this connection makes it the one in use: kept for `adopt`.
          closed: (code, reason) => {
            if (link !== null && link === this.current) this.closed(link, code, reason);
            else closedEarly = { code, reason };
          },
        },
      });
      link = { connection, segments, closedEarly: () => closedEarly };
      return link;
    } catch (error) {
      segments.stop();
      throw error;
    }
  }

  /** Makes `link` the connection in use; a close it heard before that is its drop now. False when it dropped so. */
  private adopt(link: Link): boolean {
    this.answered.delete(link.connection);
    this.current = link;
    const early = link.closedEarly();
    if (early) this.closed(link, early.code, early.reason);
    return this.current === link;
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

  /** `activityStart` on the live connection, framed; kept in order with the audio while none is live. */
  private startActivity(): void {
    if (this.send(ACTIVITY_START)) {
      this.activityOpen = true;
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

  /** A connection's message, into that connection's segments. Interims are the hot path: never framed. */
  private heard(segments: TranscriptSegments, m: GeminiServerMessage): void {
    if (this.ended) return;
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
  }

  /**
   * A press: `activityStart`. Manual turns only. The segments' stretches follow the server's voice activity, not
   * the key: the server says it in order with its transcriptions, so a cancelled press's late words come before
   * the re-press's speech is said to begin. While no connection is live the press is kept with the audio.
   */
  private beginTurn(): void {
    if (this.ended || !this.request.config.manual || this.pressed) return;
    this.pressed = true;
    this.startActivity();
  }

  /** A release: `activityEnd`. A cancel also takes the press's segment back, and its late final with it. */
  private endTurn(cancelled: boolean): void {
    if (this.ended || !this.request.config.manual || !this.pressed) return;
    this.pressed = false;
    if (cancelled) this.current?.segments.takeBack();
    this.endActivity(cancelled);
  }

  /**
   * An unasked close of the connection in use (`dropAction`): a transport close reconnects; a refused key or a
   * spent quota fails the leg as such, any other close as the connection lost, in Google's words. Either way
   * the open segment closes as it stands first.
   */
  private closed(link: Link, code: number, reason: string): void {
    if (this.ended || link !== this.current) return;
    this.frame('in', 'session.closed', { code, reason });
    const action = dropAction(code, reason);
    if (action === 'reconnect') {
      this.dropped(link, code);
      return;
    }
    link.segments.abandon();
    this.end({
      code: action === 'end' ? LOST : action,
      message: `[Gemini ${code}] ${reason || 'the connection closed'}`,
      drop: { cause: 'close', closeCode: code, retryable: false, managed: false },
    });
  }

  /**
   * A drop worth retrying. Break before make: the open segment closes as it stands (the run hands it on as it
   * is, so a final for it would come too late), the connection is let go, and only then does the reconnector take
   * the drop up, its first attempt starting inside that call. A drop while an attempt is in flight is that
   * attempt's connection: the reconnector fails the attempt and goes on with the same drop.
   */
  private dropped(link: Link, code: number): void {
    this.release(link);
    this.current = null;
    // The press open on the dropped connection opens again on the next, ahead of what it kept.
    if (this.activityOpen) {
      this.backlog.unshift('start');
      this.activityOpen = false;
    }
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

  /** Closes the socket before it returns (the `stop()` rule), and any connection still opening; idempotent. */
  private shutdown(): void {
    if (this.ended) return;
    this.ended = true;
    // Waits and an attempt's connection still opening: cancelled, and nothing more said.
    this.reconnector.cancel();
    this.controller.abort(new Error('The session stopped.'));
    this.backlog = [];
    this.backlogSamples = 0;
    this.activityOpen = false;
    // Answered, not yet taken up: closed here, as the code awaiting it will only resume after this returns.
    for (const connection of this.answered) connection.close();
    this.answered.clear();
    const link = this.current;
    this.current = null;
    link?.connection.close();
    link?.segments.stop();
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
