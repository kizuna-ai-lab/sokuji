/**
 * The Gemini Transcribe suites' fixtures: the models, a key, the settings the
 * adapter suites build from, the server's frames as the binary frames the
 * Live API sends, and the harness that starts a leg over `FakeSocket`s on a
 * clock that counts its live timers. Test-only: nothing but a test imports
 * it (the session-side guard counts every provider's `testing.ts` as kit),
 * and the adapter's session walk never reaches it.
 */
import type { SessionContext } from '../../lib/contract/adapter';
import { recordEvents, type AdapterEvent } from '../../lib/contract/events';
import { fakeSockets } from '../../lib/contract/testing/fakeSocket';
import { trackedClock } from '../../lib/contract/testing/trackedClock';
import type { ModelOption, SharedSettings } from '../../lib/run/types';
import { createGeminiTranscribeAdapter } from './adapter';
import { buildGeminiTranscribe, type GeminiTranscribeConfig } from './config';
import { GEMINI_TRANSCRIBE_DEFAULTS, type GeminiCredentials, type GeminiTranscribeSettings } from './settings';

/** Shaped as a real key (`AIza…`), which `redact()` masks: a frame that carried it fails the kit's `frame-secret` rule. */
export const KEY: GeminiCredentials = { apiKey: 'AIzaTestKey0123456789' };

/** The two live transcription models, as the readiness check lists them. */
export const MODELS: readonly ModelOption[] = [{ id: 'gemini-transcribe-live-1' }, { id: 'gemini-3.5-transcribe-live' }];

export const SHARED: SharedSettings = {
  pauses: { sourceSeconds: 1.5, translationSeconds: 1.5 },
  reversed: () => false,
  segmentation: { mode: 'pause', sentencesPerRow: 0 },
  models: MODELS,
};

/** English heard as English, automatic turns: a transcriber never speaks. */
export const AUTO_CTX: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: false, turns: 'auto' };

/** A leg's config: the defaults with `patch` saved. */
export function configFor(context: SessionContext = AUTO_CTX, patch: Partial<GeminiTranscribeSettings> = {}): GeminiTranscribeConfig {
  return buildGeminiTranscribe(context, { ...GEMINI_TRANSCRIBE_DEFAULTS, ...patch }, SHARED) as GeminiTranscribeConfig;
}

/** A server frame as the Live API sends it: binary JSON, read as an ArrayBuffer (`binaryType = 'arraybuffer'`). */
export function serverFrame(message: Record<string, unknown>): ArrayBuffer {
  const bytes = new TextEncoder().encode(JSON.stringify(message));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** The server frames the suites send, by name. */
export const SERVER = {
  setupComplete: () => serverFrame({ setupComplete: {} }),
  interim: (text: string) => serverFrame({ serverContent: { interimInputTranscription: { text } } }),
  /** `languageCode` comes bare (`"en"`), and only when the setup asked for detection. */
  final: (text: string, languageCode?: string) => serverFrame({ serverContent: { inputTranscription: { text, ...(languageCode ? { languageCode } : {}) } } }),
  activity: (type: 'ACTIVITY_START' | 'ACTIVITY_END') => serverFrame({ voiceActivity: { type } }),
  goAway: (timeLeft: string) => serverFrame({ goAway: { timeLeft } }),
};

/** The timers a connection in use keeps for the handover before the session cap: the begin and the forced switch. */
export const HANDOVER_TIMERS = 2;

/** A Gemini Transcribe leg started over `FakeSocket`s on a tracked virtual clock; its socket not yet opened. */
export function startTranscribe(o: { context?: SessionContext; patch?: Partial<GeminiTranscribeSettings>; config?: Partial<GeminiTranscribeConfig> } = {}) {
  const sockets = fakeSockets();
  const { clock, timers } = trackedClock();
  const { events, log } = recordEvents();
  const controller = new AbortController();
  const context = o.context ?? AUTO_CTX;
  const config: GeminiTranscribeConfig = { ...configFor(context, o.patch), ...o.config };
  const starting = createGeminiTranscribeAdapter({ openSocket: sockets.create }).start({ context, config, credentials: KEY, clock, signal: controller.signal }, events);
  const socket = () => sockets.last();
  const of = <K extends AdapterEvent['kind']>(kind: K) => log.filter((e): e is Extract<AdapterEvent, { kind: K }> => e.kind === kind);
  /** The payloads of the frames of one type, in order. */
  const frames = (type: string) => of('frame').filter((e) => e.payload.type === type).map((e) => e.payload.payload);
  /** The types of the frames said in one direction, in order. */
  const frameTypes = (direction: 'in' | 'out') => of('frame').filter((e) => e.payload.direction === direction).map((e) => e.payload.type);
  /** The log without its frames: what L1 folds. */
  const content = () => log.filter((e) => e.kind !== 'frame');
  return { sockets, clock, timers, log, controller, config, starting, socket, of, frames, frameTypes, content };
}

/** Started, opened and set up: the start resolved. */
export async function liveTranscribe(o?: Parameters<typeof startTranscribe>[0]) {
  const h = startTranscribe(o);
  h.socket().open();
  h.socket().receive(SERVER.setupComplete());
  const session = await h.starting;
  return { ...h, session };
}
