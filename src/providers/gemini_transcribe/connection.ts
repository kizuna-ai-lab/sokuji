/**
 * One Gemini Live connection: the socket, the setup, its answer, then the
 * server's messages. The adapter opens several (the current one, a
 * reconnect attempt, a handover spare), each with its own signal.
 */
import { AdapterStartError } from '../../lib/contract/adapter';
import type { Clock } from '../../lib/contract/clock';
import { describeCause } from '../../lib/diagnostics/describeCause';
import { WS_OPEN, type OpenSocket } from '../gemini/socket';
import { closeFailureCode, decodeServerMessage, liveUrl, type GeminiServerMessage } from './wire';

export const SETUP_TIMEOUT_MS = 15_000;

export interface LiveConnection {
  /** Sends while the socket is open; false otherwise. */
  send(frame: string): boolean;
  /** Detaches and closes with 1000; idempotent; synchronous. */
  close(): void;
  readonly live: boolean;
}

export interface ConnectionHandlers {
  /** The setup was answered: said before the promise resolves, so the caller holds the connection within the same task. */
  ready?(connection: LiveConnection): void;
  message(m: GeminiServerMessage): void;
  /** An unasked close after the setup was answered. */
  closed(code: number, reason: string): void;
}

/** The server closed the socket before it answered the setup: the start's refusal, with the close it came in, for a reconnect to read as a live close. */
export class SetupClosedError extends AdapterStartError {
  constructor(message: string, code: string, readonly close: { code: number; reason: string }) {
    super(message, code, { detail: message });
  }
}

/** Hears nothing more from a socket that has been moved on from. */
function detach(ws: WebSocket): void {
  ws.onopen = null;
  ws.onmessage = null;
  ws.onerror = null;
  ws.onclose = null;
}

/**
 * Resolves with the connection once the server answers the setup; rejects
 * when the server closes first, when `SETUP_TIMEOUT_MS` passes, or with the
 * signal's reason when it aborts (the socket is closed at once, no timer
 * left).
 */
export function openLiveConnection(o: {
  openSocket: OpenSocket;
  apiKey: string;
  setup: string;
  clock: Clock;
  signal: AbortSignal;
  frame(direction: 'in' | 'out', type: string, payload?: unknown): void;
  handlers: ConnectionHandlers;
}): Promise<LiveConnection> {
  const { signal, clock, handlers } = o;
  return new Promise<LiveConnection>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    // Opened before the timer starts: a browser refusing the socket rejects with no timer.
    const ws = o.openSocket(liveUrl(o.apiKey));
    // Binary frames as ArrayBuffers, decoded at once and in order.
    ws.binaryType = 'arraybuffer';
    let opened = false;
    let settled = false;
    let ended = false;
    // `server.unreadable` is said on the ok -> failing transition only.
    let readable = true;

    const connection: LiveConnection = {
      send: (frame) => {
        if (ended || ws.readyState !== WS_OPEN) return false;
        ws.send(frame);
        return true;
      },
      close: () => {
        if (ended) return;
        ended = true;
        detach(ws);
        ws.close(1000);
      },
      get live() {
        return !ended && ws.readyState === WS_OPEN;
      },
    };

    const settle = (error?: unknown) => {
      if (settled) return;
      settled = true;
      cancelTimeout();
      signal.removeEventListener('abort', onAbort);
      if (error === undefined) {
        handlers.ready?.(connection);
        resolve(connection);
        return;
      }
      ended = true;
      detach(ws);
      ws.close();
      reject(error);
    };
    const onAbort = () => settle(signal.reason);
    const cancelTimeout = clock.setTimeout(() => {
      const words = `Gemini did not answer the setup within ${SETUP_TIMEOUT_MS / 1000} s.`;
      settle(new AdapterStartError(words, opened ? 'server' : 'network', { detail: words }));
    }, SETUP_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });

    ws.onopen = () => {
      opened = true;
      ws.send(o.setup);
    };
    ws.onmessage = (event: MessageEvent) => {
      let message: GeminiServerMessage;
      try {
        message = decodeServerMessage(event.data);
      } catch (error) {
        if (readable) {
          readable = false;
          o.frame('in', 'server.unreadable', { message: describeCause(error) });
        }
        return;
      }
      readable = true;
      if (!settled) {
        // Nothing but the setup's answer is expected before it.
        if (!message.setupComplete) return;
        o.frame('in', 'server.setup_complete', message.setupComplete);
        settle();
        return;
      }
      handlers.message(message);
    };
    // An error event carries nothing, and a close follows it: a Logs line, never a failure.
    ws.onerror = () => o.frame('in', 'session.error');
    ws.onclose = (event: CloseEvent) => {
      if (!settled) {
        const words = `[Gemini ${event.code}] ${event.reason || 'the connection closed before the setup was answered'}`;
        settle(new SetupClosedError(words, closeFailureCode(event.code, event.reason), { code: event.code, reason: event.reason }));
        return;
      }
      if (ended) return;
      ended = true;
      handlers.closed(event.code, event.reason);
    };
  });
}
