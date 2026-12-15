/**
 * Shared type definitions for local inference workers and engines.
 */

// ─── VAD Configuration ──────────────────────────────────────────────────────

/**
 * VAD config for vad-web FrameProcessor (Silero VAD v5 + @ricky0123/vad-web).
 * Read by the turn detector (every recognizer it serves) and by the Voxtral 4B worker.
 * All durations in seconds. All fields optional — workers use vad-web defaults.
 *
 * NOTE: sherpa-onnx workers use a different VAD engine (C++ Silero via Emscripten)
 * with different semantics (single threshold with internal hysteresis). They use
 * SherpaOnnxVadConfig instead.
 */
export interface VadWebConfig {
  /** Positive speech threshold (default 0.3) */
  threshold?: number;
  /** Negative threshold to confirm silence — hysteresis gap prevents oscillation (default 0.25) */
  negativeThreshold?: number;
  /** Min silence duration in seconds before ending speech segment (default 1.4) */
  minSilenceDuration?: number;
  /** Min speech duration in seconds to emit a segment (default 0.4) */
  minSpeechDuration?: number;
  /** Pre-speech pad in seconds — audio context prepended before speech start (default 0.8) */
  preSpeechPadDuration?: number;
  /** Max speech segment duration in seconds before forced split (default 20) */
  maxSpeechDuration?: number;
  /** Smart Turn: after `checkAfter` s of silence, end the segment when the turn model says above `threshold`. Needs a turn port. */
  smartTurn?: { checkAfter: number; threshold: number };
}

/**
 * VAD config for sherpa-onnx C++ engine. Different semantics from vad-web:
 * single threshold with internal hysteresis (threshold - 0.15).
 */
export interface SherpaOnnxVadConfig {
  threshold?: number;
  minSilenceDuration?: number;
  minSpeechDuration?: number;
}

// ─── ASR Worker Messages (Main → Worker) ─────────────────────────────────────

export interface AsrInitMessage {
  type: 'init';
  /** Map of filename → blob URL for model-specific files (.data only) */
  fileUrls: Record<string, string>;
  /** ASR engine type — determines which config builder the worker uses */
  asrEngine: string;
  /** The leg's language, for an engine that takes one (SenseVoice); absent, the model guesses it. */
  language?: string;
  /** The turn detector's segments: the worker runs no VAD and decodes what arrives on it. */
  segmentPort: MessagePort;
  /** Base URL for bundled ASR runtime (JS/WASM shared across all models) */
  runtimeBaseUrl: string;
  /** Emscripten loadPackage metadata (file offsets/sizes from package-metadata.json) */
  dataPackageMetadata: Record<string, unknown>;
}

export interface AsrAudioMessage {
  type: 'audio';
  /** Raw audio samples from the recorder (Int16Array @ 24kHz) */
  samples: Int16Array;
  /** Sample rate of the incoming audio */
  sampleRate: number;
}

export interface AsrDisposeMessage {
  type: 'dispose';
}

/**
 * A stop raises the recognizer's epoch: the older epoch's queued segments are dropped and acknowledged, and its
 * drained marks are never answered. A stop that does not exceed the current epoch changes nothing.
 */
export interface AsrStopMessage {
  type: 'stop';
  epoch: number;
}

export interface WhisperAsrInitMessage {
  type: 'init';
  /** Map of filename → blob URL for model files from IndexedDB */
  fileUrls: Record<string, string>;
  /** HuggingFace model ID for Transformers.js pipeline identification */
  hfModelId: string;
  /** Source language for Whisper (e.g. 'ja', 'en') or undefined for auto-detect */
  language?: string;
  /** ONNX dtype config for WebGPU models */
  dtype?: string | Record<string, string>;
  /** Resolved absolute URL for bundled ORT WASM files */
  ortWasmBaseUrl?: string;
  /** The turn detector's segments for this recognizer (transferred): one ordered port, the worker's `SegmentInbox`. */
  segmentPort: MessagePort;
  /** Filter near-silent segments, Qwen3 decode loops, and non-speech-only outputs. Absent means true. */
  filterHallucinations?: boolean;
}

/**
 * Qwen3-ASR (raw onnxruntime-web worker) takes the same init fields as the Whisper worker;
 * `dtype` carries the manifest variant key ('q4' | 'q4f16') that selects the file set in
 * the model repo's prompt_config.json, and `language` (when not 'auto') forces the model's
 * `language <Name><asr_text>` prefix.
 */
export type Qwen3AsrInitMessage = WhisperAsrInitMessage;

export type AsrWorkerInMessage = AsrInitMessage | WhisperAsrInitMessage | VoxtralAsrInitMessage | Voxtral3BAsrInitMessage | CohereTranscribeAsrInitMessage | CohereTranscribeV2AsrInitMessage | GraniteSpeechInitMessage | AsrAudioMessage | AsrStopMessage | AsrDisposeMessage;

// ─── ASR Worker Messages (Worker → Main) ─────────────────────────────────────

export interface AsrReadyMessage {
  type: 'ready';
  loadTimeMs: number;
}

export interface AsrStatusMessage {
  type: 'status';
  message: string;
}

/**
 * How a speech segment ended, for the Logs panel: `silence`, the
 * FrameProcessor's silence rule; `smart`, Smart Turn; `cap`, the max-speech
 * cap; `release`, a press's release; `flush`, an automatic leg's drain (and,
 * while Voxtral 4B still cuts its own segments, push-to-talk release
 * and session end); `kept`, a short reply after a Smart end that the processor
 * dropped and Smart Turn's gate handed back.
 */
export interface SegmentEnd {
  endedBy: 'silence' | 'smart' | 'cap' | 'release' | 'flush' | 'kept';
  /** Smart Turn's probability that the speaker was done; `smart` only. */
  smartTurnProbability?: number;
}

export interface AsrResultMessage extends Partial<SegmentEnd> {
  type: 'result';
  text: string;
  /** Start sample index of the speech segment from VAD */
  startSample: number;
  /** Duration of the speech segment in seconds */
  durationMs: number;
  /** Time taken for recognition in milliseconds */
  recognitionTimeMs: number;
  /** The press this segment belongs to (manual turns), as the detector tagged it. */
  press?: number;
  /** The detector's epoch the segment was cut in. */
  epoch?: number;
}

export interface AsrErrorMessage {
  type: 'error';
  error: string;
}

export interface AsrDisposedMessage {
  type: 'disposed';
}

export interface AsrSpeechStartMessage {
  type: 'speech_start';
}

/** Everything the detector sent before its drain mark `seq` (epoch `epoch`) is decoded or dropped. */
export interface AsrDrainedMessage {
  type: 'drained';
  epoch: number;
  seq: number;
}

export type AsrWorkerOutMessage =
  | AsrReadyMessage
  | AsrStatusMessage
  | AsrSpeechStartMessage
  | AsrResultMessage
  | AsrDrainedMessage
  | AsrErrorMessage
  | AsrDisposedMessage;

// ─── Streaming ASR Worker Messages (Main → Worker) ──────────────────────────

export interface StreamingAsrInitMessage {
  type: 'init';
  /** Map of filename → blob URL for model-specific files (.data only) */
  fileUrls: Record<string, string>;
  /** ASR engine type — for future use when streaming models get explicit config */
  asrEngine?: string;
  /** Base URL for bundled streaming ASR runtime (JS/WASM shared across all models) */
  runtimeBaseUrl: string;
  /** Emscripten loadPackage metadata (file offsets/sizes from package-metadata.json) */
  dataPackageMetadata: Record<string, unknown>;
}

export interface VoxtralAsrInitMessage {
  type: 'init';
  /** Map of filename → blob URL for model files from IndexedDB */
  fileUrls: Record<string, string>;
  /** HuggingFace model ID for Transformers.js from_pretrained */
  hfModelId: string;
  /** Source language hint (optional, for future use) */
  language?: string;
  /** Only `preSpeechPadDuration` is read: how much audio before a turn's start mark is kept while idle. */
  vadConfig?: VadWebConfig;
  /** ONNX dtype config — 'q4f16' or 'q4', or per-component mapping */
  dtype: string | Record<string, string>;
  /** Resolved absolute URL for bundled ORT WASM files */
  ortWasmBaseUrl?: string;
  /** Finalize a result on terminal punctuation instead of waiting for the turn's end.
   *  Absent means true — the worker's historical behaviour. */
  punctuationEndpoint?: boolean;
  /**
   * The turn detector's audio-and-marks port: the worker feeds the audio it receives (24 kHz Int16, in order) to the
   * model and acts on each `start`, `end` and `cancel` mark where it arrives (spec C1).
   */
  segmentPort: MessagePort;
}

export interface CohereTranscribeAsrInitMessage {
  type: 'init';
  /** Map of filename → blob URL for model files from IndexedDB */
  fileUrls: Record<string, string>;
  /** HuggingFace model ID for Transformers.js pipeline identification */
  hfModelId: string;
  /** Source language code (e.g. 'ja', 'en') — required, no auto-detect */
  language?: string;
  /** ONNX dtype config — 'q4f16' or 'q4', or per-component mapping */
  dtype: string | Record<string, string>;
  /** Resolved absolute URL for bundled ORT WASM files */
  ortWasmBaseUrl?: string;
  /** The turn detector's segments for this recognizer (transferred). */
  segmentPort: MessagePort;
  /** Filter near-silent segments and non-speech-only outputs. Absent means true. */
  filterHallucinations?: boolean;
}

export interface CohereTranscribeV2AsrInitMessage extends CohereTranscribeAsrInitMessage {
  /** Transcript style: `'clean'` (default, removes filler words/disfluencies) or `'verbatim'`. */
  transcriptMode?: 'clean' | 'verbatim';
}

export interface Voxtral3BAsrInitMessage {
  type: 'init';
  /** Map of filename → blob URL for model files from IndexedDB */
  fileUrls: Record<string, string>;
  /** HuggingFace model ID for Transformers.js from_pretrained */
  hfModelId: string;
  /** Source language hint (e.g. 'ja', 'en-US'). Normalized to ISO 639-1 inside the worker. */
  language?: string;
  /** ONNX dtype config — per-component mapping (audio_encoder, embed_tokens, decoder_model_merged) */
  dtype: string | Record<string, string>;
  /** Resolved absolute URL for bundled ORT WASM files */
  ortWasmBaseUrl?: string;
  /** The turn detector's segments for this recognizer (transferred). */
  segmentPort: MessagePort;
  /** Filter near-silent segments and non-speech-only outputs. Absent means true. */
  filterHallucinations?: boolean;
}

export interface GraniteSpeechInitMessage {
  type: 'init';
  /** Map of filename -> blob URL for model files from IndexedDB */
  fileUrls: Record<string, string>;
  /** HuggingFace model ID for Transformers.js from_pretrained */
  hfModelId: string;
  /** Source language hint (e.g. 'ja', 'en') */
  language?: string;
  /** Task: 'transcribe' for ASR, 'translate' for AST (speech translation) */
  task: 'transcribe' | 'translate';
  /** Target language for AST (only when task === 'translate') */
  targetLanguage?: string;
  /** ONNX dtype config — per-component mapping (audio_encoder, embed_tokens, decoder_model_merged) */
  dtype: string | Record<string, string>;
  /** Resolved absolute URL for bundled ORT WASM files */
  ortWasmBaseUrl?: string;
  /** The turn detector's segments for this recognizer (transferred). */
  segmentPort: MessagePort;
  /** Filter near-silent segments and non-speech-only outputs. Absent means true. */
  filterHallucinations?: boolean;
}

// ─── Streaming ASR Worker Messages (Worker → Main) ──────────────────────────
// Inbound messages reuse StreamingAsrInitMessage, AsrAudioMessage, AsrDisposeMessage.

/** Streaming ASR: partial (interim) result message */
export interface StreamingAsrPartialMessage {
  type: 'partial';
  text: string;
  /** The segment's press and epoch, when the worker decodes the detector's segments (Cohere, Voxtral 3B). */
  press?: number;
  epoch?: number;
}

/** Streaming ASR: final result (at endpoint) */
export interface StreamingAsrResultMessage extends Partial<SegmentEnd> {
  type: 'result';
  text: string;
  /** Where the segment starts on the leg's timeline; posted by the workers that decode the detector's segments (Cohere, Voxtral 3B). */
  startSample?: number;
  durationMs: number;
  recognitionTimeMs: number;
  press?: number;
  epoch?: number;
}

export type StreamingAsrWorkerOutMessage =
  | AsrReadyMessage
  | AsrStatusMessage
  | AsrSpeechStartMessage
  | StreamingAsrPartialMessage
  | StreamingAsrResultMessage
  | AsrDrainedMessage
  | AsrErrorMessage
  | AsrDisposedMessage;

// ─── TTS Worker Messages (Main → Worker) ─────────────────────────────────────

export interface TtsInitMessage {
  type: 'init';
  /** Model .onnx filename (without path prefix), e.g. 'en_US-libritts_r-medium.onnx' */
  modelFile: string;
  /** Map of filename → blob URL for loading model files from IndexedDB */
  fileUrls: Record<string, string>;
}

export interface TtsGenerateMessage {
  type: 'generate';
  /** Text to synthesize */
  text: string;
  /** Speaker ID (0 to numSpeakers-1) */
  sid: number;
  /** Speech rate multiplier (default 1.0) */
  speed: number;
  /** Language code for multilingual models (e.g. 'ja', 'en') */
  lang?: string;
}

export interface TtsDisposeMessage {
  type: 'dispose';
}

export type TtsWorkerInMessage = TtsInitMessage | TtsGenerateMessage | TtsDisposeMessage;

// ─── Supertonic 3 worker — separate init shape ───────────────────────────────
// Supertonic has its own init contract (multi-onnx + voice list) and doesn't
// fit the legacy `modelFile: string` shape. The worker also responds to
// `generate` / `dispose` with the standard shapes above.

/** Voice metadata passed from main thread to worker at init time. */
export interface SupertonicVoiceListEntry {
  sid: number;
  name: string;
  source: 'preset' | 'imported';
  gender?: 'M' | 'F';
  /** Blob URL for the voice_style JSON file (revoked by main thread after `ready`). */
  blobUrl: string;
}

export interface SupertonicTtsConfig {
  /** Diffusion iteration count (defaults to 16). */
  totalStep?: number;
  /** Sid to fall back to when the requested one isn't loaded. */
  defaultSid?: number;
}

export interface SupertonicTtsInitMessage {
  type: 'init';
  /** Map of filename → blob URL for the 4 ONNX + tts.json + unicode_indexer.json. */
  fileUrls: Record<string, string>;
  /** Preset + imported voices to build tensors for. */
  voiceList: SupertonicVoiceListEntry[];
  /** Absolute URL to /wasm/ort/ — used as `ort.env.wasm.wasmPaths`. */
  ortWasmBaseUrl: string;
  /** Subset of the manifest's `ttsConfig` field. */
  ttsConfig: SupertonicTtsConfig;
}

export type SupertonicTtsWorkerInMessage =
  | SupertonicTtsInitMessage
  | TtsGenerateMessage
  | TtsDisposeMessage;

// ─── TTS Worker Messages (Worker → Main) ─────────────────────────────────────

export interface TtsReadyMessage {
  type: 'ready';
  loadTimeMs: number;
  numSpeakers: number;
  sampleRate: number;
  /**
   * Optional named voice list. When present, the UI renders a labeled
   * dropdown using these names instead of falling back to "Speaker 0..N-1"
   * derived from `numSpeakers`. Supertonic populates this; other engines
   * leave it undefined.
   */
  voices?: Array<{
    sid: number;
    name: string;
    source: 'preset' | 'imported';
    gender?: 'M' | 'F';
  }>;
  /** Optional backend hint for UI/debug. Supertonic sets this. */
  backend?: 'webgpu' | 'wasm';
}

export interface TtsStatusMessage {
  type: 'status';
  message: string;
}

export interface TtsResultMessage {
  type: 'result';
  /** Synthesized audio samples (Float32Array, range [-1.0, 1.0]) */
  samples: Float32Array;
  /** Output sample rate */
  sampleRate: number;
  /** Time taken for generation in milliseconds */
  generationTimeMs: number;
}

export interface TtsErrorMessage {
  type: 'error';
  error: string;
}

export interface TtsDisposedMessage {
  type: 'disposed';
}

export interface TtsAudioChunkMessage {
  type: 'audio-chunk';
  samples: Float32Array;
  sampleRate: number;
}

export interface TtsAudioDoneMessage {
  type: 'audio-done';
  generationTimeMs: number;
}

export interface TtsDecodeReadyMessage {
  type: 'decode-ready';
}

export type TtsWorkerOutMessage =
  | TtsReadyMessage
  | TtsStatusMessage
  | TtsResultMessage
  | TtsErrorMessage
  | TtsDisposedMessage
  | TtsAudioChunkMessage
  | TtsAudioDoneMessage
  | TtsDecodeReadyMessage;

