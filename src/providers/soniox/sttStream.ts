/**
 * Soniox real-time STT WebSocket wire component: transcription with its
 * translation on the one socket, or transcription alone.
 *
 * Protocol-only: this class knows the Soniox STT wire protocol and nothing
 * about IClient or Sokuji conversation semantics (that is `adapter.ts`'s job).
 *
 * Live-verified protocol facts (2026-07-18):
 * - The first frame after open MUST be a JSON config message.
 * - Raw headerless PCM requires explicit audio_format/sample_rate/num_channels;
 *   "auto" only sniffs containers and 408s on raw PCM.
 * - End-of-stream is an EMPTY TEXT frame (""): the server flushes remaining
 *   tokens, replies {finished:true} and closes the connection.
 * - {"type":"finalize"} only finalizes pending tokens (emits a <fin> token);
 *   it does NOT end the session.
 * - ~20 s without input triggers "408 Request timeout"; {"type":"keepalive"}
 *   prevents it. We send one after 5 s without audio, checked every second, so
 *   the worst case is about 6 s and leaves ~14 s for timer jitter or a busy
 *   thread (Soniox's own SDK sends one every 5 s while paused). The earlier
 *   15 s threshold checked every 5 s had no margin at all: a check that read
 *   14 999 ms was skipped, and the keepalive slipped to exactly 20 s — the
 *   repeated 408s of push-to-talk sessions, which send no audio between turns.
 */

import { sonioxHosts, type SonioxRegion } from '../../lib/soniox/regions';
import { every, realClock, pinnedRealClock, type Clock } from '../../lib/contract/clock';
import { nativeSocket, sonioxProtocols, WS_OPEN, type OpenSocket, type SonioxWireDeps } from './socket';

/** The Soniox real-time model this app transcribes with, shared with the mobile app. */
export const SONIOX_STT_MODEL = 'stt-rt-v6';

export interface SonioxToken {
  text: string;
  is_final?: boolean;
  translation_status?: 'original' | 'translation' | 'none';
  language?: string;
  source_language?: string;
  speaker?: string;
  start_ms?: number;
  end_ms?: number;
  confidence?: number;
}

export interface SonioxSttMessage {
  tokens?: SonioxToken[];
  finished?: boolean;
  error_code?: number | string;
  error_message?: string;
}

export type SonioxTranslationConfig =
  | { type: 'one_way'; target_language: string }
  | { type: 'two_way'; language_a: string; language_b: string };

export interface SonioxSttConfig {
  apiKey: string;
  /** Which Soniox deployment `apiKey` belongs to. Required, not defaulted: a
   *  key and a host are ONE credential, and a default would silently send a
   *  regional key to the US host, where it 401s. */
  region: SonioxRegion;
  model: string;
  sampleRate: number;
  languageHints?: string[];
  /** Absent: the socket transcribes alone. The frame then names no translation, and no token is one. */
  translation?: SonioxTranslationConfig;
  /** Custom vocabulary and background text, wire-shaped (snake_case). Omitted from the config frame when absent. */
  context?: {
    terms?: string[];
    translation_terms?: Array<{ source: string; target: string }>;
    text?: string;
  };
  /**
   * False: Soniox ends no utterance on its own, and only `finalize()` does. Its tuning knobs are then left out.
   * Absent: endpoint detection is on.
   */
  endpointDetection?: false;
  /** endpoint_sensitivity, -1.0..1.0. 0/undefined = omit (server default). v5-only. */
  endpointSensitivity?: number;
  /** endpoint_latency_adjustment_level, 0..3. 0/undefined = omit (server default). v5-only. */
  endpointLatencyAdjustmentLevel?: number;
  /** max_endpoint_delay_ms, 500..3000. 2000/undefined = omit (server default). */
  endpointMaxDelayMs?: number;
  /** Label tokens with a speaker id ("1", "2", …). Enabled only for the
   *  Both shared session; falsy = key omitted (wire unchanged). */
  enableSpeakerDiarization?: boolean;
  /** Soniox agent text input: the client may send the text its own voice is
   *  about to play. Falsy: key omitted (wire unchanged). */
  enableAgentTextInput?: boolean;
  // Managed-mode only: correlates this session's usage logs back to the
  // backend's billing lease. BYOK sessions omit it (the field is simply
  // absent from the wire config).
  clientReferenceId?: string;
}

export interface SonioxSttStreamHandlers {
  onMessage?: (message: SonioxSttMessage) => void;
  onFinished?: () => void;
  onError?: (code: string, message: string) => void;
  onClose?: (event: { code?: number; reason?: string }) => void;
  /** A frame that would not parse: the caller decides what an episode of them is worth (choice 7). */
  onUnreadable?: (error: unknown) => void;
}

const CONNECTION_TIMEOUT_MS = 15000;

/** A connect that did not open within CONNECTION_TIMEOUT_MS: no answer came, unlike a socket the server refused. */
export class SonioxSttConnectTimeout extends Error {
  constructor() {
    super('Soniox STT connection timeout');
  }
}

const KEEPALIVE_AFTER_IDLE_MS = 5000;
const KEEPALIVE_CHECK_INTERVAL_MS = 1000;

export class SonioxSttStream {
  private ws: WebSocket | null = null;
  private handlers: SonioxSttStreamHandlers = {};
  private readonly clock: Clock;
  /** The raw dependency, kept alongside the resolved `clock`: the keepalive
   *  interval needs to know whether a clock was injected at all, so it can
   *  pin the real timer functions itself when it starts (see startKeepalive). */
  private readonly injectedClock: Clock | undefined;
  private readonly openSocket: OpenSocket;
  private stopKeepaliveTimer: (() => void) | null = null;
  private lastAudioAt = 0;
  /** This socket's config asked for agent text: Soniox ends a stream that gets `agent_text` without it. */
  private agentText = false;

  constructor(deps: SonioxWireDeps = {}) {
    this.injectedClock = deps.clock;
    this.clock = deps.clock ?? realClock;
    this.openSocket = deps.openSocket ?? nativeSocket;
  }

  setHandlers(handlers: SonioxSttStreamHandlers): void {
    this.handlers = handlers;
  }

  connect(config: SonioxSttConfig): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = this.openSocket(`wss://${sonioxHosts(config.region).sttRt}/transcribe-websocket`, sonioxProtocols(config.apiKey));
      this.ws = ws;
      this.agentText = config.enableAgentTextInput === true;
      let opened = false;
      const cancelTimeout = this.clock.setTimeout(() => {
        if (!opened) {
          // Reject with the timeout reason BEFORE closing: ws.close() triggers
          // onclose, whose pre-open branch would otherwise settle the promise
          // first and mask the timeout reason.
          reject(new SonioxSttConnectTimeout());
          ws.close();
        }
      }, CONNECTION_TIMEOUT_MS);

      ws.onopen = () => {
        opened = true;
        cancelTimeout();
        const endpoints = config.endpointDetection !== false;
        ws.send(JSON.stringify({
          model: config.model,
          audio_format: 'pcm_s16le',
          sample_rate: config.sampleRate,
          num_channels: 1,
          enable_endpoint_detection: endpoints,
          // 0 is the server default for both tuning knobs, so falsy checks
          // double as the "omit at default" rule (negative sensitivity is truthy).
          ...(endpoints && config.endpointSensitivity ? { endpoint_sensitivity: config.endpointSensitivity } : {}),
          ...(endpoints && config.endpointLatencyAdjustmentLevel
            ? { endpoint_latency_adjustment_level: config.endpointLatencyAdjustmentLevel }
            : {}),
          // Max delay's server default is 2000, not 0, so its omit-at-default
          // check is an explicit comparison (issue #464: a hardcoded 500 here
          // used to cap how long the endpoint model could wait at a pause).
          ...(endpoints && config.endpointMaxDelayMs && config.endpointMaxDelayMs !== 2000
            ? { max_endpoint_delay_ms: config.endpointMaxDelayMs }
            : {}),
          ...(config.context ? { context: config.context } : {}),
          ...(config.enableSpeakerDiarization ? { enable_speaker_diarization: true } : {}),
          ...(config.enableAgentTextInput ? { enable_agent_text_input: true } : {}),
          enable_language_identification: true,
          ...(config.languageHints?.length ? { language_hints: config.languageHints } : {}),
          ...(config.translation ? { translation: config.translation } : {}),
          ...(config.clientReferenceId ? { client_reference_id: config.clientReferenceId } : {}),
        }));
        this.lastAudioAt = this.clock.now();
        this.startKeepalive();
        resolve();
      };

      ws.onmessage = (event) => {
        let message: SonioxSttMessage;
        try {
          message = JSON.parse(event.data as string);
        } catch (error) {
          this.handlers.onUnreadable?.(error);
          return;
        }
        if (message.error_code != null) {
          this.handlers.onError?.(String(message.error_code), message.error_message ?? '');
          return;
        }
        this.handlers.onMessage?.(message);
        if (message.finished) this.handlers.onFinished?.();
      };

      ws.onerror = (error) => {
        cancelTimeout();
        if (!opened) {
          reject(error instanceof Error ? error : new Error('Soniox STT connection failed'));
        } else {
          this.handlers.onError?.('socket_error', String(error));
        }
      };

      ws.onclose = (event) => {
        cancelTimeout();
        this.stopKeepalive();
        if (!opened) {
          // Closed before it ever opened → settle connect() now rather than
          // hang until the connection timeout fires.
          reject(new Error('Soniox STT socket closed before opening'));
          return;
        }
        this.handlers.onClose?.({ code: (event as CloseEvent).code, reason: (event as CloseEvent).reason });
      };
    });
  }

  sendAudio(audio: Int16Array): void {
    if (!this.isOpen()) return;
    this.lastAudioAt = this.clock.now();
    this.ws!.send(audio);
  }

  /**
   * Agent text input: `{"type":"agent_text","text":…,"end_of_segment":…}`.
   * Sent only while open and only on a stream connected with
   * `enableAgentTextInput`. Not audio, so it leaves `lastAudioAt` alone.
   * Returns whether it was sent.
   */
  sendAgentText(text: string, endOfSegment: boolean): boolean {
    if (!this.isOpen() || !this.agentText) return false;
    this.ws!.send(JSON.stringify({ type: 'agent_text', text, end_of_segment: endOfSegment }));
    return true;
  }

  /** Finalize pending tokens without ending the session. */
  finalize(): void {
    if (!this.isOpen()) return;
    this.ws!.send(JSON.stringify({ type: 'finalize' }));
  }

  /** End the audio stream: the server flushes, sends {finished:true}, closes. */
  end(): void {
    if (!this.isOpen()) return;
    // Must be an empty TEXT frame — an empty binary frame is NOT recognized.
    this.ws!.send('');
  }

  close(): void {
    this.stopKeepalive();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  isOpen(): boolean {
    return this.ws?.readyState === WS_OPEN;
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    // No injected clock: pin the real timer functions AT START, not read
    // them fresh on every re-arm — otherwise a stream left open past its own
    // test hands its next re-arm to whichever `setTimeout` a later test's
    // `vi.useFakeTimers()` installs.
    this.stopKeepaliveTimer = every(this.injectedClock ?? pinnedRealClock(), KEEPALIVE_CHECK_INTERVAL_MS, () => {
      if (!this.isOpen()) return;
      if (this.clock.now() - this.lastAudioAt >= KEEPALIVE_AFTER_IDLE_MS) {
        this.ws!.send(JSON.stringify({ type: 'keepalive' }));
        this.lastAudioAt = this.clock.now();
      }
    });
  }

  private stopKeepalive(): void {
    this.stopKeepaliveTimer?.();
    this.stopKeepaliveTimer = null;
  }
}
