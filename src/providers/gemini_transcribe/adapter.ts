/**
 * Gemini Transcribe on the adapter contract: one leg, one Live connection
 * (`connection.ts`) with this leg's setup, and Gemini's interim and final
 * transcriptions turned into source segments (`segments.ts`). It never
 * translates and never speaks. A start resolves once the server answers
 * the setup, so a refused key or model rejects it in words. Every timer
 * reads the request's clock, and nothing is said but through events.
 */
import type { Adapter, AdapterEvents, AdapterSession, StartRequest } from '../../lib/contract/adapter';
import { framePayload } from '../../lib/contract/framePayload';
import { nativeSocket, type OpenSocket } from '../gemini/socket';
import type { GeminiTranscribeConfig } from './config';
import { openLiveConnection, type LiveConnection } from './connection';
import { TranscriptSegments, type RefCounter } from './segments';
import type { GeminiCredentials } from './settings';
import { ACTIVITY_END, ACTIVITY_START, audioFrame, closeFailureCode, setupFrame, type GeminiServerMessage } from './wire';

export interface GeminiTranscribeAdapterDeps {
  /** `new WebSocket(url)` in the app; a `FakeSocket` factory in tests. */
  openSocket: OpenSocket;
}

type TranscribeRequest = StartRequest<GeminiTranscribeConfig, GeminiCredentials>;
type Transcription = NonNullable<NonNullable<GeminiServerMessage['serverContent']>['inputTranscription']>;

/** One connection and the segments its transcriptions build: each connection's words land in its own segments. */
interface Link {
  connection: LiveConnection;
  segments: TranscriptSegments;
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
  /** The connection in use; null until the setup is answered, and once the session has ended. */
  private current: Link | null = null;
  /** Manual turns: a press is held. */
  private pressed = false;

  constructor(private readonly request: TranscribeRequest, private readonly events: AdapterEvents, private readonly openSocket: OpenSocket) {}

  /** Resolves once the server answers the setup; rejects, leaving nothing open, when it refuses, drops, does not answer in time, or the signal aborts. */
  async open(): Promise<void> {
    const { signal, config } = this.request;
    // The request's signal cancels the start only: once open, the session ends by `stop()`.
    const onAbort = () => this.controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      this.current = await this.connect(this.controller.signal);
    } catch (error) {
      this.shutdown();
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    this.frame('out', 'session.opened', { model: config.model, manual: config.manual, languages: config.languageCodes, vocabulary: config.vocabulary?.length ?? 0 });
  }

  api(): AdapterSession {
    return {
      info: { transport: 'websocket' },
      // No frame per chunk (the hot-path rule).
      appendAudio: (pcm) => { this.send(audioFrame(pcm)); },
      // Not offered (`textInput: false`).
      appendText: () => {},
      beginTurn: () => this.beginTurn(),
      endTurn: () => this.endTurn(false),
      cancelTurn: () => this.endTurn(true),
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
    try {
      const connection = await openLiveConnection({
        openSocket: this.openSocket,
        apiKey: request.credentials.apiKey,
        setup: setupFrame(request.config),
        clock: request.clock,
        signal,
        frame: (direction, type, payload) => this.frame(direction, type, payload),
        handlers: {
          message: (m) => this.heard(segments, m),
          // Said only after the setup's answer, a socket event of its own: by then the link below is made.
          closed: (code, reason) => { if (link) this.dropped(link, code, reason); },
        },
      });
      link = { connection, segments };
      return link;
    } catch (error) {
      segments.stop();
      throw error;
    }
  }

  /** Sends on the current connection while it is live; false otherwise. */
  private send(frame: string): boolean {
    return !this.ended && this.current !== null && this.current.connection.send(frame);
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
   * the re-press's speech is said to begin.
   */
  private beginTurn(): void {
    if (this.ended || !this.request.config.manual || this.pressed) return;
    this.pressed = true;
    if (this.send(ACTIVITY_START)) this.frame('out', 'realtime_input.activity_start');
  }

  /** A release: `activityEnd`. A cancel also takes the press's segment back, and its late final with it. */
  private endTurn(cancelled: boolean): void {
    if (this.ended || !this.request.config.manual || !this.pressed) return;
    this.pressed = false;
    if (cancelled) this.current?.segments.takeBack();
    if (this.send(ACTIVITY_END)) this.frame('out', 'realtime_input.activity_end', cancelled ? { cancelled: true } : undefined);
  }

  /** An unasked close of the current connection after its setup: the open segment closes as it stands, and the leg fails. */
  private dropped(link: Link, code: number, reason: string): void {
    if (this.ended || link !== this.current) return;
    link.segments.abandon();
    const cause = closeFailureCode(code, reason);
    this.events.failed({
      code: cause === 'auth' || cause === 'rate_limit' ? cause : 'connection_lost',
      message: `[Gemini ${code}] ${reason || 'the connection closed'}`,
    });
    this.shutdown();
  }

  /** Closes the socket before it returns (the `stop()` rule), and any connection still opening; idempotent. */
  private shutdown(): void {
    if (this.ended) return;
    this.ended = true;
    this.controller.abort(new Error('The session stopped.'));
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
