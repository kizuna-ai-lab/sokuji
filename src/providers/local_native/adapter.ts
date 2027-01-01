import {
  type Adapter,
  type AdapterEventKind,
  type AdapterEvents,
  type AdapterSession,
  type Heard,
  type Ref,
  type StartRequest,
} from '../../lib/contract/adapter';
import { framePayload } from '../../lib/contract/framePayload';
import { fillIn, type Punctuator } from '../../lib/conversation/fillIn';
import type { ClientDiagnosticCode } from '../../lib/diagnostics/clientDiagnostics';
import { describeCause } from '../../lib/diagnostics/describeCause';
import { countSkeleton } from '../../lib/segmentation/sealCursor';
import { SentenceCut, runtimeOver } from '../../lib/segmentation/sentenceCut';
import { gateChars, type SealedChunk } from '../../lib/segmentation/SentenceStream';
import { DEFAULT_CHUNK_SENTENCES } from '../../lib/segmentation/segmentationMode';
import type { LocalNativeConfig } from './config';
import type { NativeHost, NativeInitReport, NativeStage } from '../../lib/local-inference/native/nativeModels';
import { nativeEngines, type LocalNativeEngines, type NativeAsrLike, type NativeAsrReady, type NativeTranslationLike, type NativeTtsLike, type NativeTtsReady, type NativeTurnsLike } from './engines';
import { appliedSpeed } from '../../lib/local-inference/native/speechTiming';
import { speakNative } from './speech';
import { SpokenPieces, ttsMissing } from '../../lib/local-inference/sessions/speech';
import { heardIn, weightOfLetters, weightOfText, type HeardSpan } from '../../lib/local-inference/sessions/heardSpan';
import type { LivePartial, SpeakerPiece } from '../../lib/local-inference/native/NativeAsrClient';
import type { AsrRerunStats, VadMarkEvent } from '../../lib/local-inference/native/nativeProtocol';
import { createSourceCutter, type SourceCutter } from '../../lib/translation/cutter';
import { requiresVoiceClip } from '../../lib/local-inference/native/nativeCatalog';
import { SpeakerRows } from './speakerRows';
import { applyParticipantVoice, applyVoiceOrExplain, refusalParams, voiceClipMissing } from './voice';
import type { TurnConnection } from '../../lib/turn/TurnRuntime';

/**
 * Local Native on the new contract (spec: "L0 — the client contract"): ASR,
 * translation and TTS in the Electron sidecar, turns from the app's turn
 * detector (the shared one, in its audio-and-marks delivery), ported from
 * `LocalNativeClient` without its display bookkeeping. The leg's audio goes to
 * the detector, which gives it back in order with its turn edges between the
 * samples; both are forwarded to the sidecar as they arrive, so the sidecar's
 * "cut when the mark arrives" is the cut at the position. Source segments come from the sidecar's
 * partials and finals; translation jobs run one at a time, each streaming
 * into its own segment and spoken before the next starts.
 */

export type LocalNativeCredentials = Record<string, never>;

/** The turn detector's model load: past this, the start fails (the old VAD worker's). */
export const VAD_INIT_TIMEOUT_MS = 15_000;

interface Job {
  text: string;
  origin: string;
  /** Punctuate before translating: a per-final or typed job under a sentences display; never a seal. */
  fill: boolean;
}

/** The translation segment a job fills: opened at its first text. */
interface Answer {
  ref: Ref | null;
  origin: string;
  text: string;
}

/** The whole unit's adapter. Its seams are made on the request's clock; its host is the one its config carries (#578 rulings 18, 23). */
export function createLocalNativeAdapter(engines: LocalNativeEngines = nativeEngines): Adapter<LocalNativeConfig, LocalNativeCredentials> {
  return {
    async start(request, events): Promise<AdapterSession> {
      if (request.signal.aborted) throw request.signal.reason ?? new Error('aborted');
      const session = new NativeSession(request, events, engines);
      await session.open();
      // Once the start has resolved: a start that failed owes no notice.
      queueMicrotask(() => session.announce());
      return session;
    },
  };
}

/** The piece a text of the recognizer's is of: it names one only while speakers are labelled. */
const pieceOf = (from: { seg?: number; piece?: number }): SpeakerPiece | null =>
  (from.seg !== undefined && from.piece !== undefined ? { seg: from.seg, piece: from.piece } : null);

class NativeSession implements AdapterSession {
  readonly info = { transport: 'sidecar' };

  private readonly config: LocalNativeConfig;
  private readonly asr: NativeAsrLike;
  private readonly translation: NativeTranslationLike | null;
  private tts: NativeTtsLike | null;
  private ttsReady: NativeTtsReady | null = null;
  /** The voice applied at load, for the Logs panel. */
  private voiceLabel = '';
  private readonly turns: NativeTurnsLike;
  private readonly connectTurn: (() => Promise<TurnConnection | null>) | undefined;
  /** The Smart Turn worker's connection, when the leg asked for Smart and the runtime had it. */
  private turn: TurnConnection | null = null;
  /** The last manual press begun. */
  private presses = 0;
  /** Releases whose drain the detector has not yet answered: each owes the sidecar one flush. */
  private flushesOwed = 0;

  /** Set by `stop()`, `failed`, or a start that did not open: nothing is emitted after it. */
  private ended = false;
  private live = false;
  private failOpening: ((error: unknown) => void) | null = null;
  private notices: Array<{ code: ClientDiagnosticCode; message: string; params?: Record<string, string>; cause?: unknown }> = [];
  private translationUnavailableAnnounced = false;
  private readonly ttsDeath: Promise<void>;
  private ttsDeathSettle: () => void = () => {};
  /** The pieces of the translation being spoken: a voice that dies ends the one being made. */
  private pieces: SpokenPieces | null = null;

  private nextRef: Ref = 1;
  private utterances = 0;
  /**
   * The open source segment. `seg`: the engine's segment its live text came from (offline re-runs only). `live`: its
   * latest live partial's heard — how much of `text` is settled, and when its letters were heard; set only for live text.
   */
  private utterance: { ref: Ref; origin: string; text: string; seg?: number; piece?: number; live?: Heard } | null = null;
  /** Whose rows are whose, while speakers are labelled (`config.asr.speakers`). */
  private readonly rows = new SpeakerRows((e) => this.emit('segmentText', e));
  /** The stretch of one person's speech the text being shown is of; null without speaker labels. */
  private hearing: SpeakerPiece | null = null;
  /** `start` marks sent to the sidecar since its ASR was initialised: the engine numbers segments by the same count. */
  private starts = 0;
  /** The segment between a `start` and its `end` or `cancel`; null between segments. */
  private liveSeg: number | null = null;
  /** The open utterance's cutter, while live partials are translated a settled sentence at a time. */
  private liveCut: { origin: string; cutter: SourceCutter } | null = null;
  private jobs: Job[] = [];
  private processing = false;
  /** The running job's translation segment: its partials fill it (one job runs at a time). */
  private answer: Answer | null = null;
  private readonly cut: SentenceCut | null;
  /** The stream shape: the utterance whose final is being sealed, so each chunk it seals is given its part of the span. */
  private sealing: HeardSpan | null = null;
  private readonly host: NativeHost;
  /** Audio entries each segment has had: the index the next one gets among its row's audio (#578 ruling 24). */
  private readonly audioCounts = new Map<Ref, number>();

  constructor(
    private readonly request: StartRequest<LocalNativeConfig, LocalNativeCredentials>,
    private readonly events: AdapterEvents,
    engines: LocalNativeEngines,
  ) {
    this.config = request.config;
    this.host = request.config.host;
    // The turns first: its factory can throw, and nothing is made yet that the throw would leave unended.
    this.turns = engines.turns();
    this.connectTurn = engines.turn;
    this.asr = engines.asr(request.clock);
    this.translation = this.config.translation ? engines.translation(request.clock) : null;
    this.tts = this.config.tts ? engines.tts(request.clock) : null;
    this.ttsDeath = new Promise<void>((resolve) => { this.ttsDeathSettle = resolve; });
    const { jobSentences } = this.config;
    const { punctuate } = request;
    this.cut = this.config.translation && jobSentences !== undefined && jobSentences >= 1 && jobSentences <= 5 && punctuate
      ? new SentenceCut({
        lang: request.context.direction.source,
        sentences: jobSentences,
        runtime: runtimeOver(punctuate, request.clock),
        onPending: (tail) => this.show(tail),
        onSeal: (chunk) => this.seal(chunk),
      })
      : null;
  }

  /**
   * Loads ASR and translation in the builder's order (#578 ruling 15), then
   * TTS, then the turn detector. ASR, translation or the detector failing rejects the start,
   * every seam ended first; TTS failing leaves the session without speech
   * (#578 ruling 10). The start's signal ends every seam and rejects at once.
   */
  open(): Promise<void> {
    const { config, request } = this;
    const { source, target } = request.context.direction;
    const total = 1 + (this.translation ? 1 : 0) + (this.tts ? 1 : 0);
    let done = 0;
    this.frame('out', 'local.native.init.start', {
      asr: config.asr.modelId,
      translation: config.translation?.modelId ?? null,
      tts: config.tts?.modelId ?? null,
      sourceLanguage: source,
      targetLanguage: target,
    });
    this.probeHardware();

    return new Promise<void>((resolve, reject) => {
      const { signal } = request;
      const fail = (error: unknown) => {
        if (this.ended) return;
        this.ended = true;
        this.failOpening = null;
        signal.removeEventListener('abort', onAbort);
        this.endSeams();
        reject(error);
      };
      const onAbort = () => fail(signal.reason ?? new Error('aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      this.failOpening = fail;
      const loaded = (stage: NativeStage) => this.emit('loading', { stage, done: ++done, total });
      /** Opening was cut short: what follows is nobody's business. */
      const alive = () => { if (this.ended) throw new Error('ended while opening'); };

      const loadAsr = async () => {
        const startedAt = request.clock.now();
        let report: NativeAsrReady;
        // No live text while the legacy sentence cutter is on: such a session runs as it did before live text.
        const partials = config.asr.partials && !this.cut;
        try {
          report = await this.asr.init({
            language: source, modelId: config.asr.modelId, device: config.asr.device, variant: config.asr.variant,
            ...(partials ? { partials: true } : {}), ...(config.asr.transcriptStyle ? { transcriptStyle: config.asr.transcriptStyle } : {}),
            ...(config.asr.speakers ? { speakers: true } : {}),
            // With no translation here nor in another unit, no sentence is ever sent on: all of them may change speaker.
            ...(config.asr.speakers && !config.translation && !config.transcribesAlone ? { textOnly: true } : {}),
          });
        } catch (error) {
          throw new Error(`ASR engine init failed: ${describeCause(error)}`);
        }
        alive();
        // The engine counts its segments from its init: so does the adapter.
        this.starts = 0;
        this.liveSeg = null;
        this.loadedStage('asr', config.asr.modelId, report, request.clock.now() - startedAt);
        if (report.speakersDevice) this.frame('in', 'local.native.init.speakers.ready', { device: report.speakersDevice });
        // The session goes on without labels, and says so once.
        if (report.speakersOff) this.notices.push({ code: 'speaker_labels_off', message: `Speaker labels are off for this session: ${report.speakersOff.message}` });
        this.listenToAsr();
        loaded('asr');
      };
      const loadTranslation = async () => {
        const { translation } = this;
        const tr = config.translation;
        if (!translation || !tr) return;
        const startedAt = request.clock.now();
        let report: NativeInitReport;
        try {
          report = await translation.init({
            sourceLang: source, targetLang: target, modelId: tr.modelId, device: tr.device, variant: tr.variant,
            // Co-loaded stages, so the sidecar accounts for their memory.
            asrModel: config.asr.modelId, ttsModel: config.tts?.modelId ?? config.coLoadedTts,
          });
        } catch (error) {
          throw new Error(`Translation engine init failed: ${describeCause(error)}`);
        }
        alive();
        this.loadedStage('translation', tr.modelId, report, request.clock.now() - startedAt);
        translation.onPartial = (text) => { if (this.answer) this.showAnswer(this.answer, text); };
        translation.onError = (message) => this.emit('degraded', { code: 'translation_failed', message });
        translation.onClosed = (message) => this.fatal(`The local engine stopped: ${message}`);
        loaded('translation');
      };

      const steps = async () => {
        if (config.asrFirst) { await loadAsr(); await loadTranslation(); }
        else { await loadTranslation(); await loadAsr(); }
        await this.loadTts(loaded);
        alive();
        await this.loadTurns();
        alive();
      };
      steps().then(() => {
        if (this.ended) return;
        signal.removeEventListener('abort', onAbort);
        this.failOpening = null;
        this.live = true;
        this.frame('out', 'local.native.init.ready', { ttsEnabled: this.tts !== null });
        resolve();
      }, (error: unknown) => fail(error));
    });
  }

  /** A stage's plan: the Logs line, its fallback line, and the library's badge (#578 ruling 14). */
  private loadedStage(stage: NativeStage, model: string, report: NativeInitReport, elapsedMs: number): void {
    const device = report.device ?? 'cpu';
    this.frame('in', `local.native.init.${stage}.ready`, {
      model, device, backend: report.backend, computeType: report.computeType,
      ...(report.rtf !== undefined ? { rtf: report.rtf } : {}),
      ...(report.tokensPerSec !== undefined ? { tokensPerSec: report.tokensPerSec } : {}),
      ...(report.memoryBytes !== undefined ? { memoryBytes: report.memoryBytes } : {}),
      loadTimeMs: report.loadTimeMs ?? elapsedMs,
      // A GPU ASR plan's warm-up before `ready` (none on other plans).
      ...(report.warmupMs !== undefined ? { warmupMs: report.warmupMs } : {}),
    });
    if (report.fallbackReason) this.frame('in', `local.native.init.${stage}.fallback`, { model, fallbackReason: report.fallbackReason });
    this.host.plan(stage, { ...report, model, device });
  }

  /** TTS, unless the model cannot speak without a clip the device lacks; failing — the clip lookup included — the session goes on without speech (#578 ruling 10). */
  private async loadTts(loaded: (stage: NativeStage) => void): Promise<void> {
    const { tts } = this;
    const ttsConfig = this.config.tts;
    if (!tts || !ttsConfig) return;
    const { target } = this.request.context.direction;
    try {
      // The other side, while the user's own leg runs too, never speaks with the stored voice, so a stored clip does
      // not open a clip-only model to it. Running alone it keeps the stored voice and clip.
      const defaultVoice = ttsConfig.defaultVoice === true;
      if (defaultVoice && ttsConfig.capability && requiresVoiceClip(ttsConfig.capability)) {
        if (this.ended) return;
        this.dropTts(tts);
        this.notices.push({ code: 'participant_tts_needs_clip', message: ttsMissing('participant_tts_needs_clip', target), params: { target } });
      } else if (!defaultVoice && await voiceClipMissing(ttsConfig, this.host)) {
        if (this.ended) return;
        this.dropTts(tts);
        this.notices.push({ code: 'tts_degraded', message: `TTS unavailable, continuing without it: "${ttsConfig.modelId}" needs a voice clip — record or import one in Settings first` });
      } else {
        if (this.ended) return;
        const startedAt = this.request.clock.now();
        const ready = await tts.init({ modelId: ttsConfig.modelId, device: ttsConfig.device, language: target, variant: ttsConfig.variant, leg: ttsConfig.leg });
        if (this.ended) return;
        // Heard from as soon as it has loaded: a socket that goes away while the voice is applied is said, not missed.
        tts.onError = (message) => {
          const notice = { code: 'tts_degraded' as const, message };
          if (this.live) this.emit('degraded', notice);
          else this.notices.push(notice);
        };
        tts.onClosed = (message) => this.ttsDied(tts, message);
        this.loadedStage('tts', ttsConfig.modelId, ready, this.request.clock.now() - startedAt);
        const applied = defaultVoice
          ? await applyParticipantVoice(tts, ttsConfig, target, this.host)
          : await applyVoiceOrExplain(tts, ttsConfig, target, ready, this.host);
        if (this.ended) return;
        // It died while the voice was applied: `ttsDied` has said so.
        if (this.tts !== tts) {
          loaded('tts');
          return;
        }
        this.ttsReady = ready;
        this.voiceLabel = applied.voice;
        if (applied.substituted) {
          this.notices.push({
            code: 'voice_fallback',
            message: `Configured voice ${applied.substituted.from} is no longer usable with this model (deleted, or missing a required transcript); substituted voice ${applied.substituted.to}. Update the selection in settings.`,
          });
        }
      }
    } catch (error) {
      if (this.ended) return;
      // A voice that failed because its socket went away has been said once, by `ttsDied`.
      if (this.tts !== tts) {
        loaded('tts');
        return;
      }
      this.frame('in', 'local.native.init.tts.error', { model: ttsConfig.modelId, error: describeCause(error) });
      this.dropTts(tts);
      this.notices.push({ code: 'tts_degraded', message: `TTS unavailable, continuing without it: ${describeCause(error)}`, ...refusalParams(error), cause: error });
    }
    loaded('tts');
  }

  /** The turn detector, bounded by the request's clock; its audio and its edges go to the sidecar as they come. */
  private async loadTurns(): Promise<void> {
    const { turns, request, config } = this;
    turns.onAudio = (pcm) => { if (!this.ended) this.asr.feedAudio(pcm); };
    turns.onMark = (event, back) => this.turnMark(event, back);
    turns.onDrained = () => this.flushSidecar();
    turns.onError = (message) => this.fatal(`Turn detection stopped: ${message}`);
    // Under manual turns the held key ends the turn.
    const turnPort = config.vad.smartTurn && request.context.turns === 'auto' && this.connectTurn
      ? await this.openTurn(this.connectTurn)
      : undefined;
    if (this.ended) throw new Error('ended');
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cancel = request.clock.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Turn detector init timeout'));
      }, VAD_INIT_TIMEOUT_MS);
      // An offline recognizer holds the open segment, so a cap can cut back at the last pause; a streaming one has
      // recognized it already and cuts where the cap falls.
      const cutBack = config.asr.streaming ? {} : { cutBack: true };
      const port = turnPort ? { turnPort } : {};
      turns.init({ turns: request.context.turns, vad: config.vad, limit: config.limit, ...port, ...cutBack }).then(
        () => { if (settled) return; settled = true; cancel(); resolve(); },
        (error: unknown) => { if (settled) return; settled = true; cancel(); reject(error); },
      );
    });
  }

  /** A Smart Turn port for the turn detector, or none: the run is then Normal. */
  private async openTurn(connect: () => Promise<TurnConnection | null>): Promise<MessagePort | undefined> {
    // A connection that never answers is no Smart Turn: the leg starts on Normal after the same wait the detector's load gets.
    let cancel = () => {};
    const timeout = new Promise<null>((resolve) => { cancel = this.request.clock.setTimeout(() => resolve(null), VAD_INIT_TIMEOUT_MS); });
    const connecting = connect().catch(() => null);
    const turn = await Promise.race([connecting, timeout]);
    cancel();
    // A connection that answers after the wait is nobody's: it is released, or the shared Smart Turn worker would stay up for it.
    void connecting.then((late) => { if (late && late !== turn) late.release(); });
    if (this.ended) {
      turn?.release();
      throw new Error('ended');
    }
    this.turn = turn;
    this.frame('out', 'local.native.turn', { smart: turn !== null });
    return turn?.port;
  }

  /**
   * A turn edge, sent to the sidecar as it comes (`confirm` included: live text waits for it). A `cancel` of the segment
   * whose live text is shown takes that text back; one of a segment never shown leaves the utterance awaiting its final alone.
   */
  private turnMark(event: VadMarkEvent, back?: number): void {
    if (this.ended) return;
    this.asr.sendVadMark(event, back);
    if (event === 'start') {
      this.liveSeg = ++this.starts;
      this.frame('out', 'local.native.speech_start', {});
    } else if (event === 'end') {
      this.liveSeg = null;
    } else if (event === 'cancel') {
      this.liveSeg = null;
      if (this.utterance?.seg === this.starts) this.retract('cancel');
    }
  }

  /** A machine snapshot for the Logs panel, never on the start's path. */
  private probeHardware(): void {
    this.host.hardware().then((hw) => {
      if (!hw) return;
      this.frame('in', 'local.native.hardware', {
        os: hw.os, arch: hw.arch, cpuCores: hw.cpuCores, gpus: hw.gpus,
        backendsInstalled: hw.backendsInstalled, accelAvailable: hw.accelAvailable,
        generation: hw.generation ?? null, devices: hw.devices ?? null,
      });
    }, () => { /* diagnostics only */ });
  }

  /**
   * The notices the start found, transcription-only's own and a missing voice's, once the start has resolved. A session
   * that transcribes alone is not transcription-only: another unit translates what it hears.
   */
  announce(): void {
    for (const notice of this.notices) this.emit('degraded', notice);
    this.notices = [];
    if (!this.config.translation && !this.config.transcribesAlone) this.announceTranslationUnavailable();
    if (this.config.ttsUnavailable && this.request.context.speech) {
      // A leg that should speak but cannot says so once, naming the language no model speaks (#619).
      const { target } = this.request.context.direction;
      this.emit('degraded', { code: this.config.ttsUnavailable, message: ttsMissing(this.config.ttsUnavailable, target), params: { target } });
    }
  }

  private announceTranslationUnavailable(): void {
    if (this.translationUnavailableAnnounced) return;
    this.translationUnavailableAnnounced = true;
    const { source, target } = this.request.context.direction;
    this.emit('degraded', { code: 'translation_unavailable', message: `No translation model for ${source} → ${target} — transcription only.` });
  }

  appendAudio(pcm: Int16Array): void {
    if (this.ended) return;
    // The detector takes the buffer (it is transferred to its worker), and the runner hands this same array to others.
    this.turns.feed(pcm.slice());
  }

  /** As LocalInference's: a source segment with exactly the typed text, then a job with its trimmed text. */
  appendText(text: string): void {
    if (this.ended || !text.trim()) return;
    const ref = this.nextRef++;
    const origin = this.nextOrigin();
    this.emit('segmentOpened', { ref, side: 'source', origin });
    this.emit('segmentText', { ref, text });
    this.emit('segmentClosed', { ref, origin });
    if (this.config.translation) this.enqueue({ text: text.trim(), origin, fill: this.config.jobSentences !== undefined });
    else if (!this.config.transcribesAlone) this.announceTranslationUnavailable();
  }

  /** A manual turn: the held key is a press the detector cuts, from where it went down to where it came up. */
  beginTurn(): void {
    if (this.ended) return;
    this.turns.begin(++this.presses);
  }

  /** The release drains the detector (its audio and its `end` mark reach the sidecar first); the sidecar's flush follows the drain's answer. */
  endTurn(): void {
    if (this.ended) return;
    this.flushesOwed++;
    // A release with no press begun has nothing in the detector to wait for: the sidecar is flushed at once.
    if (this.presses === 0) { this.flushSidecar(); return; }
    this.turns.drain(this.presses);
  }

  /** A cancelled press ends in a `cancel` mark: the sidecar drops what it holds of it. */
  cancelTurn(): void {
    if (this.ended) return;
    this.turns.cancel(this.presses);
  }

  /** The detector delivered everything of a release: now the sidecar's flush; a failed one costs nothing but a Logs line. */
  private flushSidecar(): void {
    if (this.ended || this.flushesOwed === 0) return;
    this.flushesOwed--;
    this.asr.flush().catch((error: unknown) => this.frame('in', 'local.native.asr.flush.error', { error: describeCause(error) }));
  }

  async stop(): Promise<void> {
    this.ended = true;
    this.jobs = [];
    this.cut?.reset();
    this.liveCut = null;
    this.endSeams();
  }

  private endSeams(): void {
    this.turns.dispose();
    this.turn?.release();
    this.turn = null;
    this.asr.dispose();
    this.translation?.dispose();
    this.tts?.dispose();
  }

  private listenToAsr(): void {
    const { asr } = this;
    asr.onPartialResult = (text, live) => (live ? this.livePartial(text, live) : this.partial(text));
    asr.onResult = (result) => this.final(result);
    asr.onSpeaker = (at, person) => {
      if (this.ended) return;
      this.frame('in', 'local.native.asr.speaker', { ...at, person });
      this.rows.speaker(at, String(person));
    };
    asr.onSpeakersOff = (reason, message) => {
      this.frame('in', 'local.native.asr.speakers_off', { reason, message });
      const notice = { code: 'speaker_labels_off' as const, message: `Speaker labels stopped: ${message}` };
      if (this.live) this.emit('degraded', notice);
      else this.notices.push(notice);
    };
    asr.onError = (error) => {
      this.frame('in', 'local.native.asr.error', { error });
      // One chunk failed (#578 ruling 10): close what the utterance showed — of live text, only what was settled — and
      // drop its cut. Jobs it queued still run.
      this.failUtterance();
      this.cut?.reset();
      this.emit('degraded', { code: 'transcription_failed', message: error });
    };
    asr.onClosed = (message) => this.fatal(`The local engine stopped: ${message}`);
  }

  /** The sidecar's cumulative hypothesis for the utterance: shown, or sliced by the cut. */
  private partial(raw: string): void {
    if (!raw || this.ended) return;
    this.frame('in', 'local.native.asr.partial', { text: raw });
    if (this.cut) this.cut.partial(raw);
    else this.show(raw);
  }

  /**
   * An offline recognizer's re-run (pseudo-streaming): its text so far, the first `stableLen` characters settled. One
   * of a segment cancelled or ended before it is dropped. Shown with its stable length and when its run heard it; its
   * settled sentences are translated one at a time, so a tentative word never reaches a job. None arrive while the
   * legacy `SentenceCut` is on: the ASR is then not asked for them.
   */
  private livePartial(raw: string, live: LivePartial): void {
    if (!raw || this.ended) return;
    if (live.seg !== undefined && live.seg !== this.utterance?.seg && live.seg !== this.liveSeg) return;
    this.frame('in', 'local.native.asr.partial', { text: raw, stableLen: live.stableLen });
    // An older segment's text still open (its final never came): it is never joined, but taken back.
    const open = this.utterance;
    if (live.seg !== undefined && open?.seg !== undefined
      && (live.seg > open.seg || (live.seg === open.seg && (live.piece ?? 0) > (open.piece ?? 0)))) this.retract('stale');
    this.hearing = pieceOf(live);
    const text = raw.trim();
    const lead = raw.length - raw.trimStart().length;
    const stable = Math.min(Math.max(live.stableLen - lead, 0), text.length);
    const span = this.heardSpan(live, text);
    const heard: Heard = { pieces: span ? heardIn(text, span)?.pieces ?? [] : [], stableLen: stable };
    this.show(raw, heard, live);
    // Shown (a text with no letter is not): kept, so a failed final closes with the settled part alone.
    if (this.utterance?.text === text) this.utterance.live = heard;
    if (this.config.translation) this.translateSettled(text, stable);
  }

  /** The open utterance's settled sentences not yet sent, each a job of its origin; the last waits for the final. */
  private translateSettled(text: string, stableLen: number): void {
    const { utterance } = this;
    if (!utterance) return;
    if (this.liveCut?.origin !== utterance.origin) this.liveCut = { origin: utterance.origin, cutter: createSourceCutter() };
    for (const stretch of this.liveCut.cutter.feed({ text, stableLen, closed: false })) {
      this.enqueue({ text: stretch.text, origin: utterance.origin, fill: false });
    }
  }

  /**
   * Live text that must not stand: a cancelled segment's (a cancelled push-to-talk press), one whose final came back
   * empty or failed with nothing settled, or an older segment's a newer one finds still open. The text is taken back —
   * emptied in the take-back form and closed — and the jobs it queued that have not started are dropped. One already
   * translating finishes: what was spoken cannot be unsaid. `rerun`: the empty final's re-run stats, for the Logs.
   */
  private retract(reason: 'cancel' | 'empty' | 'stale' | 'error', rerun?: AsrRerunStats): void {
    const current = this.utterance;
    if (!current) return;
    this.utterance = null;
    this.emit('segmentText', { ref: current.ref, text: '', heard: { pieces: [], stableLen: 0 } });
    this.emit('segmentClosed', { ref: current.ref, origin: current.origin });
    const waiting = this.jobs.length;
    this.jobs = this.jobs.filter((job) => job.origin !== current.origin);
    this.liveCut = null;
    this.cut?.reset();
    this.frame('in', 'local.native.asr.retract', {
      reason, seg: current.seg ?? null, text: current.text, droppedJobs: waiting - this.jobs.length, ...(rerun ? { rerun } : {}),
    });
  }

  /**
   * LocalInference's rule: the open source segment opens at the first text holding a letter or digit. `heard`: when it
   * was heard, sent even for an unchanged text. `from`: the engine's segment and piece a live partial came from, kept
   * by the segment it opens.
   */
  private show(raw: string, heard?: Heard, from: { seg?: number; piece?: number } = {}): void {
    const text = raw.trim();
    if (countSkeleton(text) === 0) return;
    if (!this.utterance) {
      this.utterance = { ref: this.nextRef++, origin: this.nextOrigin(), text: '', ...(from.seg !== undefined ? { seg: from.seg } : {}), ...(from.piece !== undefined ? { piece: from.piece } : {}) };
      this.openSource(this.utterance.ref, this.utterance.origin);
    }
    if (text === this.utterance.text && !heard) return;
    this.utterance.text = text;
    this.emit('segmentText', { ref: this.utterance.ref, text, ...(heard ? { heard } : {}) });
  }

  /**
   * A chunk the cut sealed: its segment closes and its job is queued; never filled in. A chunk the final seals is
   * given its part of when the utterance was heard; one sealed from a partial keeps the times its text arrived at.
   */
  private seal({ text, reason }: SealedChunk): void {
    this.frame('out', 'local.native.segmentation.seal', { reason, text });
    const sealed = text.trim();
    if (countSkeleton(sealed) === 0) return;
    this.show(sealed, this.sealing ? heardIn(sealed, this.sealing) : undefined);
    const segment = this.utterance!;
    this.utterance = null;
    this.emit('segmentClosed', { ref: segment.ref, origin: segment.origin });
    this.enqueue({ text: sealed, origin: segment.origin, fill: false });
  }

  /** A spoken source segment opens: its utterance is of the piece being heard, and says who spoke it when that is known. */
  private openSource(ref: Ref, origin: string): void {
    if (this.hearing) this.rows.own(origin, this.hearing);
    this.emit('segmentOpened', { ref, side: 'source', origin, ...this.rows.opened(ref, origin) });
  }

  private final(result: { text: string; durationMs: number; recognitionTimeMs: number; queuedMs?: number; rerun?: AsrRerunStats; seg?: number; piece?: number }): void {
    if (this.ended) return;
    this.hearing = pieceOf(result);
    const text = result.text.trim();
    if (!text) {
      this.cut?.reset();
      // Live text it showed was all tentative: taken back, never closed as shown (History would keep it as final text).
      if (this.utterance?.seg !== undefined) this.retract('empty', result.rerun);
      else this.abandonUtterance();
      return;
    }
    this.frame('in', 'local.native.asr.end', {
      text,
      modelId: this.config.asr.modelId,
      durationMs: result.durationMs,
      recognitionTimeMs: result.recognitionTimeMs,
      ...(result.queuedMs ? { queuedMs: result.queuedMs } : {}),
      ...(result.durationMs > 0 ? { rtf: Math.round((result.recognitionTimeMs / result.durationMs) * 1000) / 1000 } : {}),
      ...(result.rerun ? { rerun: result.rerun } : {}),
    });
    const span = this.heardSpan(result, text);
    if (this.cut) {
      // The end seal is synchronous: the chunks it seals share the span in order, after what partials already sealed.
      this.sealing = span ? { ...span, taken: weightOfLetters(text, this.cut.sealedBefore(text)) } : null;
      try {
        this.cut.final(text);
      } finally {
        this.sealing = null;
      }
      this.abandonUtterance();
      return;
    }
    const current = this.utterance;
    this.utterance = null;
    const segment = current ?? { ref: this.nextRef++, origin: this.nextOrigin(), text: '' };
    if (!current) this.openSource(segment.ref, segment.origin);
    // When it was heard, once known, even for a text the partials already showed, its span shared out by its
    // characters: History times each sentence by it, and auto speed its lag. Transcribing alone, a final always says that
    // all of it is stable, placed in time or not: the unit that translates reads how much of a source is stable from it.
    const timed = span ? heardIn(text, span) : undefined;
    const heard = timed ?? (this.config.transcribesAlone ? { pieces: [], stableLen: text.length } : undefined);
    if (text !== segment.text || heard) this.emit('segmentText', { ref: segment.ref, text, ...(heard ? { heard } : {}) });
    this.emit('segmentClosed', { ref: segment.ref, origin: segment.origin });
    if (this.config.translation) this.translateFinal(text, segment.origin);
  }

  /**
   * The final's job: all of it, as before live text; or, when its live partials were translated a sentence at a time,
   * only what they did not send.
   */
  private translateFinal(text: string, origin: string): void {
    const fill = this.config.jobSentences !== undefined;
    const live = this.liveCut;
    this.liveCut = null;
    if (live?.origin !== origin) {
      this.enqueue({ text, origin, fill });
      return;
    }
    for (const stretch of live.cutter.feed({ text, stableLen: text.length, closed: true })) this.enqueue({ text: stretch.text, origin, fill });
  }

  /**
   * When the utterance a final ends was heard, on the run's clock: LocalInference's offline rule — the result comes
   * after recognition, so its span ends when recognition began and starts its length before; a wait for the model
   * (behind the other side's call, `queuedMs`) moves it back by as much. None without a length,
   * and none from a streaming recognizer: the engine reports the audio fed to its stream so far, not this utterance's
   * length, so a later final would be spread back toward the session's start.
   */
  private heardSpan(result: { durationMs: number; recognitionTimeMs: number; queuedMs?: number }, text: string): HeardSpan | null {
    if (this.config.asr.streaming) return null;
    const duration = result.durationMs;
    if (!(Number.isFinite(duration) && duration > 0)) return null;
    const ms = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? Math.max(0, v) : 0);
    const endAt = this.request.clock.now() - ms(result.recognitionTimeMs) - ms(result.queuedMs);
    return { startAt: endAt - duration, endAt, total: weightOfText(text), taken: 0 };
  }

  /**
   * The utterance's final failed. Live text never stands as final text past what was settled: its segment closes with
   * the settled part alone, stated all stable with the times its letters were heard, and the cutter is given that part
   * closed, so its last sentence is translated too; with nothing settled, the segment is taken back. A segment never
   * shown live closes as shown.
   */
  private failUtterance(): void {
    const current = this.utterance;
    if (!current?.live) {
      this.abandonUtterance();
      return;
    }
    const settled = current.text.slice(0, current.live.stableLen).trimEnd();
    if (countSkeleton(settled) === 0) {
      this.retract('error');
      return;
    }
    this.utterance = null;
    const pieces = current.live.pieces.filter((p) => p.at + p.len <= settled.length);
    this.emit('segmentText', { ref: current.ref, text: settled, heard: { pieces, stableLen: settled.length } });
    this.emit('segmentClosed', { ref: current.ref, origin: current.origin });
    if (this.config.translation) this.translateFinal(settled, current.origin);
  }

  /** The utterance ends without a final to translate: its segment closes as shown, and its cutter goes (jobs it queued still run). */
  private abandonUtterance(): void {
    const current = this.utterance;
    this.utterance = null;
    this.liveCut = null;
    if (current) this.emit('segmentClosed', { ref: current.ref, origin: current.origin });
  }

  private nextOrigin(): string {
    return `u${++this.utterances}`;
  }

  private enqueue(job: Job): void {
    this.jobs.push(job);
    if (!this.processing) void this.drain();
  }

  private async drain(): Promise<void> {
    this.processing = true;
    try {
      while (this.jobs.length > 0 && !this.ended) await this.run(this.jobs.shift()!);
    } finally {
      this.processing = false;
    }
  }

  /** One job: its translation streams into its segment, is spoken, and the segment closes — after a failure, with what streamed (#578 ruling 8). */
  private async run(job: Job): Promise<void> {
    const answer: Answer = { ref: null, origin: job.origin, text: '' };
    this.answer = answer;
    try {
      const text = await this.translated(job);
      if (text === undefined || this.ended) return;
      this.showAnswer(answer, text, true);
      if (answer.ref !== null) await this.speak(answer.ref, text);
    } catch (error) {
      this.frame('in', 'local.native.pipeline.error', { error: describeCause(error) });
    } finally {
      this.answer = null;
      if (answer.ref !== null) this.emit('segmentClosed', { ref: answer.ref, origin: answer.origin });
    }
  }

  /**
   * The job's translation segment opens at its first text and shows each new one. The answer states all of it
   * stable, so a speech unit beside this one can read it before the segment closes (spec §7.1); a partial states none.
   */
  private showAnswer(answer: Answer, text: string, final = false): void {
    if (!text || this.ended) return;
    if (answer.ref === null) {
      answer.ref = this.nextRef++;
      this.emit('segmentOpened', { ref: answer.ref, side: 'translation', origin: answer.origin, ...this.rows.opened(answer.ref, answer.origin) });
    }
    if (text === answer.text && !final) return;
    answer.text = text;
    this.emit('segmentText', final ? { ref: answer.ref, text, stableLen: text.length } : { ref: answer.ref, text });
  }

  private async translated(job: Job): Promise<string | undefined> {
    const { translation } = this;
    const tr = this.config.translation;
    if (!translation || !tr) return undefined;
    const { punctuate } = this.request;
    const text = job.fill && punctuate ? await this.punctuate(job.text, punctuate) : job.text;
    if (this.ended) return undefined;
    this.frame('out', 'local.native.translation.start', { sourceText: text, modelId: tr.modelId, systemPrompt: tr.instructions, wrapTranscript: tr.wrapTranscript });
    let result: { translatedText: string; inferenceTimeMs: number };
    try {
      result = await translation.translate(text, tr.instructions, tr.wrapTranscript);
    } catch (error) {
      if (this.ended) return undefined;
      const message = describeCause(error);
      this.frame('in', 'local.native.translation.error', { modelId: tr.modelId, sourceText: text, error: message });
      this.emit('degraded', { code: 'translation_failed', message, cause: error });
      return undefined;
    }
    if (this.ended || !result.translatedText) return undefined;
    this.frame('in', 'local.native.translation.end', { sourceText: text, translatedText: result.translatedText, inferenceTimeMs: result.inferenceTimeMs, modelId: tr.modelId });
    return result.translatedText;
  }

  /** LocalInference's Auto shape: short text raw; longer text filled in within 1 s on the request's clock, else raw. */
  private async punctuate(text: string, punctuator: Punctuator): Promise<string> {
    const { source } = this.request.context.direction;
    if (text.length < gateChars(source, DEFAULT_CHUNK_SENTENCES)) return text;
    return new Promise<string>((resolve) => {
      let settled = false;
      const cancel = this.request.clock.setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(text);
      }, 1000);
      fillIn(source, text, punctuator).then((filled) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve(filled);
      });
    });
  }

  /** Speaks into the job's segment; a TTS that dies meanwhile ends the speech at once (`ttsDeath` wins the race). */
  private async speak(ref: Ref, text: string): Promise<void> {
    const { tts, ttsReady } = this;
    const ttsConfig = this.config.tts;
    if (!tts || !ttsReady || !ttsConfig || !this.request.context.speech) return;
    const { clock } = this.request;
    const pieces = new SpokenPieces(clock, clock.now(), (piece) => this.emit('speechPiece', { ref, ...piece }));
    // Before the synthesis is asked for: an engine may die while it is.
    this.pieces = pieces;
    const spoken = speakNative(
      tts,
      text,
      this.request.context.direction.target,
      { modelId: ttsConfig.modelId, voice: this.voiceLabel, speed: ttsConfig.speed, streaming: ttsReady.streaming, rtf: ttsReady.rtf ?? 0, family: ttsReady.family },
      {
        audio: (pcm, range) => {
          const index = this.audioCounts.get(ref) ?? 0;
          this.audioCounts.set(ref, index + 1);
          this.emit('audio', { ref, pcm, range, speed: appliedSpeed(ttsReady.family, ttsConfig.speed) });
          return index;
        },
        ranges: (entries) => this.emit('speechRanges', { ref, ranges: entries }),
        degraded: (message, cause) => this.emit('degraded', { code: 'tts_degraded', message, cause }),
        frame: (direction, type, payload) => this.frame(direction, type, payload),
      },
      () => this.ended || this.tts !== tts,
      clock,
      pieces,
    );
    try {
      await Promise.race([spoken, this.ttsDeath]);
    } finally {
      this.pieces = null;
    }
  }

  private dropTts(tts: NativeTtsLike): void {
    tts.dispose();
    if (this.tts === tts) this.tts = null;
  }

  /** The TTS socket closed: speech stops for the session and the text goes on (#578 ruling 10). */
  private ttsDied(tts: NativeTtsLike, error: string): void {
    if (this.ended || this.tts !== tts) return;
    this.dropTts(tts);
    this.ttsDeathSettle();
    const notice = { code: 'tts_degraded' as const, message: `Speech synthesis stopped: ${error}` };
    if (this.live) this.emit('degraded', notice);
    else this.notices.push(notice);
    // The sentence being made ends here, whether or not its synthesis ever settles.
    this.pieces?.end();
  }

  /** The session can no longer work: while opening, the start rejects; after, `failed`, and nothing more. */
  private fatal(message: string): void {
    if (this.ended) return;
    this.cut?.reset();
    if (!this.live) {
      this.failOpening?.(new Error(message));
      return;
    }
    this.emit('failed', { message });
    this.ended = true;
  }

  private frame(direction: 'in' | 'out', type: string, payload: Record<string, unknown>): void {
    this.emit('frame', { direction, type, payload: framePayload(payload) });
  }

  private emit<K extends AdapterEventKind>(kind: K, payload: Parameters<NonNullable<AdapterEvents[K]>>[0]): void {
    if (this.ended) return;
    // Kept as it reads, so that who spoke it can be said later.
    if (kind === 'segmentText') this.rows.text(payload as Parameters<AdapterEvents['segmentText']>[0]);
    (this.events[kind] as ((p: typeof payload) => void) | undefined)?.(payload);
  }
}
