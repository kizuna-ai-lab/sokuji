/**
 * One leg's voice at MOSS: a request per sentence, played as it arrives and in order. The next sentence is asked for
 * while the first still comes in, so there is no gap between them; two at once per voice, since MOSS lets an account
 * run four and two legs may speak. A refusal that may pass is tried once more before any audio. A failure costs its
 * sentence and is said once, until audio flows again or the reason changes; a refused key ends the voice.
 *
 * Every chunk carries a provisional range, filled in when its sentence ends, as Soniox's voice does (`ranges.ts`).
 */
import type { TextRange } from '../../lib/contract/adapter';
import { framePayload } from '../../lib/contract/framePayload';
import { SpeechPace, tileSpan } from '../../lib/contract/ranges';
import type { SpeechEvents, SpeechSession, SpeechStartRequest } from '../../lib/contract/speech';
import { describeCause } from '../../lib/diagnostics/describeCause';
import type { ClientDiagnosticCode } from '../../lib/diagnostics/clientDiagnostics';
import { mossLanguage } from './languages';
import { PcmTo24k } from './pcm';
import { hasWords, SentenceGatherer, type Sentence } from './sentences';
import { mossVoiceFor, type MossCredentials, type MossModel, type MossVoices } from './settings';
import { isPassing, MossError, mossFetch, type MossFailure } from './wire';

/** What the unit builds. `off`: for a leg that does not speak. */
export type MossSpeechConfig = { model: MossModel; voices: MossVoices; off?: undefined } | { off: true };

export interface MossSpeechDeps { fetch?: typeof fetch }

/** Requests open at once, per voice. */
const OPEN_LIMIT = 2;
const RETRY_AFTER_MS = 800;
const FIRST_AUDIO_MS = 15_000;
const STALL_MS = 10_000;
/** Network chunks are put together to at least this much audio: 40 ms at 24 kHz. */
const LEAST_SAMPLES = 960;

/** How each failure is told. A voice MOSS refuses says why (`tts_degraded_voice`). */
const CODES: Readonly<Record<MossFailure, ClientDiagnosticCode>> = {
  auth: 'tts_key_refused',
  credit: 'tts_no_credit',
  rate: 'tts_rate_limited',
  unreachable: 'tts_unreachable',
  server: 'tts_unreachable',
  voice: 'tts_degraded',
  blocked: 'tts_segment_lost',
  request: 'tts_segment_lost',
};

/** One sentence on its way. */
interface Reading {
  sentence: Sentence;
  stop: AbortController;
  /** When the sentence was whole, clock ms. */
  completeAt: number;
  /** When its request went out; absent: not yet. */
  freeAt?: number;
  /** When its first audio was said; absent: none was. */
  firstAudioAt?: number;
  /** Audio not said yet: too little of it, or the sentence before is still being read. */
  waiting: Int16Array[];
  /** What was said: its place among the row's audio, and its length. */
  said: Array<{ index: number; samples: number }>;
  samples: number;
  /** How far into the sentence the provisional ranges reached. */
  reached: number;
  ended: boolean;
  error?: unknown;
}

const samplesOf = (parts: readonly Int16Array[]) => parts.reduce((n, p) => n + p.length, 0);

function joined(parts: readonly Int16Array[]): Int16Array {
  if (parts.length === 1) return parts[0];
  const out = new Int16Array(samplesOf(parts));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export class MossSpeech implements SpeechSession {
  private readonly gatherer = new SentenceGatherer();
  /** In the order they are read; the first is the one being said. */
  private queue: Reading[] = [];
  private readonly pace = new SpeechPace();
  private on = true;
  /** Switched back on in the middle of a sentence: the rest of it is not read. */
  private skipOpen = false;
  /** Closed, or the key was refused: nothing more is read. */
  private over = false;
  /** The failure last told; null once audio flowed again. */
  private told: ClientDiagnosticCode | null = null;

  constructor(
    private readonly request: SpeechStartRequest<Exclude<MossSpeechConfig, { off: true }>, MossCredentials>,
    private readonly events: SpeechEvents,
    private readonly deps: MossSpeechDeps = {},
  ) {}

  /** Nothing to open: each sentence is a request of its own. */
  async open(): Promise<void> {}

  speak(...[ref, text, span, language, home]: Parameters<SpeechSession['speak']>): void {
    if (this.over) return;
    this.read(this.gatherer.add({ ref, text, span, language, ...(home === undefined ? {} : { home }), receivedAt: this.request.clock.now() }));
  }

  endUtterance(): void {
    if (this.over) return;
    this.read(this.gatherer.flush());
  }

  setOn(on: boolean): void {
    if (this.over || on === this.on) return;
    this.on = on;
    this.frame('out', 'tts.speech', { on });
    if (on) {
      this.skipOpen = this.gatherer.isOpen();
      return;
    }
    const [current] = this.drop();
    // The row would otherwise stay lit part way through the sentence that was cut.
    if (current) this.fillIn(current);
  }

  close(): void {
    this.over = true;
    this.drop();
  }

  /** Lets every request go, at MOSS too; answers what was on its way. */
  private drop(): Reading[] {
    const dropped = this.queue;
    this.queue = [];
    for (const r of dropped) r.stop.abort();
    return dropped;
  }

  private read(sentences: Sentence[]): void {
    for (const sentence of sentences) {
      if (this.skipOpen) {
        this.skipOpen = false;
        continue;
      }
      if (!this.on || !hasWords(sentence.text)) continue;
      if (mossLanguage(sentence.language) === null) {
        // The caller's line-up check keeps such a language from getting here; if one does, the Logs say so.
        this.frame('out', 'tts.language_unsupported', { language: sentence.language });
        continue;
      }
      this.queue.push({ sentence, stop: new AbortController(), completeAt: this.request.clock.now(), waiting: [], said: [], samples: 0, reached: 0, ended: false });
    }
    this.start();
  }

  private start(): void {
    for (const r of this.queue.slice(0, OPEN_LIMIT)) {
      if (r.freeAt !== undefined) continue;
      r.freeAt = this.request.clock.now();
      void this.fetchSentence(r).then(
        () => this.arrived(r),
        (error: unknown) => {
          r.error = error;
          this.arrived(r);
        },
      );
    }
  }

  private live(r: Reading): boolean {
    return !r.stop.signal.aborted && !this.over;
  }

  private async fetchSentence(r: Reading): Promise<void> {
    try {
      await this.attempt(r);
    } catch (error) {
      if (!this.live(r) || samplesOf(r.waiting) > 0 || r.said.length > 0 || !isPassing(error) || error instanceof LateError) throw error;
      this.frame('in', 'tts.retry', { message: describeCause(error) });
      await this.pause(RETRY_AFTER_MS, r.stop.signal);
      await this.attempt(r);
    }
  }

  /** One request for the sentence, its audio put in line as it comes. */
  private async attempt(r: Reading): Promise<void> {
    const { model, voices } = this.request.config;
    const { text, language } = r.sentence;
    const voice = mossVoiceFor(voices, language).id;
    const wire = mossLanguage(language)!;
    const stop = new AbortController();
    const onStop = () => stop.abort();
    r.stop.signal.addEventListener('abort', onStop, { once: true });
    if (r.stop.signal.aborted) stop.abort();
    let late: LateError | null = null;
    let cancel = () => {};
    /** Aborts the request unless called again within `ms`. */
    const within = (ms: number, what: string) => {
      cancel();
      cancel = this.request.clock.setTimeout(() => {
        late = new LateError(what);
        stop.abort();
      }, ms);
    };
    try {
      this.frame('out', 'tts.speak', { text: text.trim(), language: wire, voice, model });
      within(FIRST_AUDIO_MS, `MOSS sent no audio within ${FIRST_AUDIO_MS / 1000} s.`);
      const response = await mossFetch('/v1/audio/speech', {
        key: this.request.credentials.apiKey,
        signal: stop.signal,
        body: { model, input: text.trim(), voice_id: voice, language: wire, stream: true, response_format: 'pcm' },
        fetch: this.deps.fetch,
      });
      if (!response.body) throw new MossError('request', 'MOSS answered without audio.');
      const rate = Number(response.headers.get('x-sample-rate') ?? 48_000);
      const channels = Number(response.headers.get('x-channels') ?? 2);
      const pcm = new PcmTo24k(rate, channels);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (!this.live(r)) return;
        if (done) break;
        within(STALL_MS, `MOSS's audio stopped for ${STALL_MS / 1000} s.`);
        this.heard(r, pcm.push(value));
      }
      this.heard(r, pcm.end());
      if (r.said.length === 0 && r.waiting.length === 0) throw new MossError('server', 'MOSS answered with no audio.');
    } catch (error) {
      // An answer that cannot be played is not left coming in.
      stop.abort();
      if (late) throw late;
      if (error instanceof MossError || !this.live(r)) throw error;
      if (error instanceof RangeError) throw new MossError('request', describeCause(error));
      throw new MossError('unreachable', 'The audio from MOSS broke off.');
    } finally {
      cancel();
      r.stop.signal.removeEventListener('abort', onStop);
    }
  }

  private pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        cancel();
        reject(new Error('stopped'));
      };
      const cancel = this.request.clock.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private heard(r: Reading, pcm: Int16Array): void {
    if (pcm.length === 0) return;
    r.waiting.push(pcm);
    if (r === this.queue[0] && samplesOf(r.waiting) >= LEAST_SAMPLES) this.say(r);
  }

  /** Says what waits of the sentence being read. */
  private say(r: Reading): void {
    if (r.waiting.length === 0) return;
    const pcm = joined(r.waiting);
    r.waiting = [];
    const { ref, text, span, home } = r.sentence;
    this.frame('in', 'tts.audio', { bytes: pcm.byteLength });
    this.told = null;
    r.samples += pcm.length;
    const end = this.pace.reach(text, r.samples, r.reached);
    const range: TextRange | null = end === null ? null : [span[0] + r.reached, span[0] + end];
    if (end !== null) r.reached = end;
    // Right before the audio is said: a reader of the shared counter sees it move with the audio and at no other time.
    const { counts } = this.request;
    const index = counts.get(ref) ?? 0;
    counts.set(ref, index + 1);
    r.said.push({ index, samples: pcm.length });
    r.firstAudioAt ??= this.request.clock.now();
    this.events.audio({ pcm, ref, ...(range ? { range } : {}), ...(home === undefined ? {} : { home }) });
  }

  private fillIn(r: Reading): void {
    if (r.said.length === 0) return;
    const { ref, text, span, home } = r.sentence;
    const ranges = tileSpan([0, span[1] - span[0]], r.said.map((s) => s.samples), text);
    this.events.speechRanges({
      ref,
      ranges: r.said.map((s, k) => ({ index: s.index, range: [span[0] + ranges[k][0], span[0] + ranges[k][1]] as TextRange })),
      ...(home === undefined ? {} : { home }),
    });
  }

  /** Says when the sentence was asked for and first heard, now that it has been read or has failed. */
  private piece(r: Reading): void {
    // A listener of its audio may have let it go.
    if (!this.live(r) || r.freeAt === undefined) return;
    const { ref, span, home, receivedAt } = r.sentence;
    const { freeAt, completeAt, firstAudioAt } = r;
    this.events.speechPiece?.({
      ref, range: span, receivedAt, freeAt, completeAt,
      ...(firstAudioAt === undefined ? {} : { firstAudioAt }),
      ...(home === undefined ? {} : { home }),
    });
  }

  /** A sentence's request is over, well or not: those at the head that are done are finished, in order. */
  private arrived(r: Reading): void {
    if (!this.live(r)) return;
    r.ended = true;
    while (this.queue[0]?.ended) {
      const head = this.queue[0];
      this.say(head);
      this.fillIn(head);
      this.piece(head);
      if (head.error === undefined) this.pace.learn(head.sentence.text, head.samples);
      else this.fail(head.error);
      // An event's listener, or a refused key, may have let everything go.
      if (this.queue[0] !== head) return;
      this.queue.shift();
      // The next one is being read now: what came of it so far is said at once.
      if (this.queue[0]) this.say(this.queue[0]);
    }
    this.start();
  }

  private fail(error: unknown): void {
    const failure = error instanceof MossError ? error.failure : 'request';
    const message = describeCause(error);
    const code = CODES[failure];
    this.frame('in', 'tts.error', { failure, message });
    if (failure === 'auth') {
      this.over = true;
      this.drop();
    }
    if (this.told === code) return;
    this.told = code;
    this.events.degraded({ code, message: `MOSS: ${message}`, reason: `moss_${failure}`, params: { provider: 'MOSS', ...(failure === 'voice' ? { reason: message } : {}) } });
  }

  private frame(direction: 'in' | 'out', type: string, payload: unknown): void {
    this.events.frame({ direction, type, payload: framePayload(payload) });
  }
}

/** No answer, or no more of it, in time: waiting as long again would leave the voice far behind the talk. */
class LateError extends MossError {
  constructor(message: string) {
    super('unreachable', message);
  }
}

const SILENT: SpeechSession = { open: async () => {}, speak() {}, endUtterance() {}, setOn() {}, close() {} };

export function startMossSpeech(request: SpeechStartRequest<MossSpeechConfig, MossCredentials>, events: SpeechEvents, deps: MossSpeechDeps = {}): SpeechSession {
  const { config } = request;
  return config.off ? SILENT : new MossSpeech({ ...request, config }, events, deps);
}
