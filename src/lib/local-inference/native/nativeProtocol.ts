// WS message contract between the renderer and the python sidecar (TTS, translation, ASR, model management, hardware info).
export interface ReadyMsg {
  type: 'ready'; id: number; sampleRate?: number; loadTimeMs: number;   // sampleRate only on audio (ASR/TTS) ready; translate_init omits it
  backend?: string; device?: string; computeType?: string; rtf?: number; tokensPerSec?: number; memoryBytes?: number; fallbackReason?: string;
  streaming?: boolean; clones?: boolean;
  speakersDevice?: string;   // asr_init with `speakers`: where the speaker-label model runs
  speakersOff?: SpeakersOff;   // asr_init with `speakers`: this session has no labels, and why
  warmupMs?: number;   // GPU ASR plans only: the warm-up before `ready`
  family?: string;   // native_tts only: the resolved card's family (moss_tts_nano | qwen3_tts | omnivoice | pocket_tts | supertonic | voxcpm1 | voxcpm2 | irodori_tts | index_tts2)
}
/** Why a session has no speaker labels: this machine cannot run them, the model is not downloaded, or it did not load. */
export interface SpeakersOff { reason: 'unavailable' | 'missing' | 'failed'; message: string }
export interface NativeTier { tier: string; backend: string; available: boolean; }
/** Non-standard license terms on a model card, as catalog.license_dict emits them.
 *  `requiresConsent` — not `nonCommercial` — is what raises the download gate: a
 *  license can need acknowledging while still permitting commercial use (IndexTTS
 *  2.5's bilibili Model Use License allows it below a MAU/revenue ceiling), and
 *  labelling that "non-commercial" in the modal would be untrue. `nonCommercial`
 *  only picks which wording the modal shows. */
export interface NativeModelLicense {
  spdx: string; name: string; url: string;
  nonCommercial: boolean;
  /** Optional so a producer that omits it cannot silently drop an existing
   *  card's gate: every consumer must treat `undefined` as "gate it" (test
   *  `!== false`), which is also what the Python side's default True emits. */
  requiresConsent?: boolean;
  sourceRepo: string; attribution: string;
  /** The author's own legal text, shown verbatim as a quoted block in the consent dialog. */
  notice?: string;
  /** A line the licence requires in the user interface ("Built with PLaMo"), shown verbatim on the card. */
  credit?: string;
}
export interface NativeModelInfo {
  id: string; name: string; languages: string[]; recommended: boolean; tiers: NativeTier[];
  order: number; repo: string; kind: 'asr' | 'translate' | 'tts' | 'speakers';
  /** speakers only: where the model runs beside a recognition model on this machine's best device; null = it cannot. */
  device?: string | null;
  clones?: boolean;   // tts only
  /** A speech model that speaks as it generates, or a recognition model run by the streaming backend. */
  streaming?: boolean;
  /** asr only: the model can leave fillers, repetitions and false starts out of its transcript (Cohere Transcribe 2). */
  cleanTranscript?: boolean;
  /** tts only: the engine applies the speed setting to this model's family. Absent from an older engine: treat as true. */
  speed?: boolean;
  /** tts only; native_tts has no style-vector custom voice equivalent.
   *  `required` (catalog.VOICE_REQUIRED_FAMILIES) is its OWN axis, not a shape
   *  inference: moss_tts_nano, voxcpm1, voxcpm2 and irodori_tts all report
   *  builtin 'none' + custom 'clip' and still speak with nothing set, while
   *  qwen3_tts/omnivoice/index_tts2 report the identical shape and cannot.
   *  Optional here only because a sidecar older than 2026-09-03 does not send
   *  it — absent means "cannot say", not "false" (see requiresVoiceClip). */
  voice?: { builtin: 'none' | 'named'; custom: 'none' | 'clip'; required?: boolean; transcriptRequired?: boolean };
  license?: NativeModelLicense;  // non-commercial / restricted models only
  sizeBytes?: number;   // total download size; 0/absent = unknown
  variantIds?: string[];   // quant variants (default first), >1 → show the picker
  /** Precomputed machine-aware quant ladder (quality-desc): the sidecar owns
   *  supported (fits this machine) + recommended (stable download pick). */
  variants?: { id: string; sizeBytes: number; needBytes?: number; repo?: string;
               supported: boolean; recommended: boolean;
               // whether this rung's artifact is already in the local HF cache.
               // `recommended` is a memory-budget fit-walk and knows nothing
               // about the disk, so resolving a pinless selection to it pointed
               // the status query at a file the user had never fetched — their
               // downloaded card then read 'absent' and would not select.
               downloaded: boolean;
               // gpu tiers the sidecar's op coverage refused for this rung (spec A); the rung still runs on cpu
               unsupportedTiers?: string[] }[];
  /** Stable budget basis (primary device total memory) the supported flags
   *  were computed against — feeds the localized "this machine has X" reason. */
  deviceMemBytes?: number | null;
}
/** A built-in TTS voice as the renderer consumes it. NOT a wire shape: the
 *  ggml-only sidecar publishes preset NAMES only (spec 2026-08-30 §5.5 —
 *  audio.cpp's sk_tts_presets carries no language/curation metadata), and
 *  NativeModelClient.listTtsVoices lifts each name into one of these with every
 *  flag false. The flags survive so a renderer-side curation table can fill
 *  them in later without touching the consumers (curatedBuiltinVoices,
 *  defaultTtsVoice, reconcileTtsVoice), which all read `.name`. */
export interface NativeVoiceInfo {
  name: string; language?: string; curated: boolean; unstable: boolean; default: boolean;
}
/** One device's profile as hardware_info reports it (spec A §3.4). `known=false` means the
 *  sidecar could not read it; every field but index/kind/name/description is then empty. */
export interface NativeDeviceProfile {
  index: number; kind: string; name: string; description: string; memTotalMb: number;
  known: boolean; features: string[]; driverName: string; driverVersion: string; deviceUuid: string;
  cpuFeatures: string;
  opCoverage: Record<string, { allSupported: boolean; unsupported: string[] }>;   // "stage/family/compute_type"
}
export interface HardwareInfoResultMsg {
  type: 'hardware_info_result'; id: number;
  os: string; arch: string; cpuCores: number;
  gpus: { vendor: string; name: string; vramMb: number }[];
  backendsInstalled: string[]; accelAvailable: boolean;
  // sokuji_native identity, reported once hardware_info succeeds against a loaded native runtime.
  nativeVersion?: string | null;
  engineVersions?: Record<string, string> | null;
  lane?: string | null;
  preferredDevice?: { kind: string; name: string; description: string } | null;
  // Spec A §3.4: bench-cache generation + per-device profiles (op coverage etc.).
  generation?: string | null;
  devices?: NativeDeviceProfile[] | null;
}
export interface ModelsCatalogResultMsg {
  type: 'models_catalog_result'; id: number; models: NativeModelInfo[];
}
export interface VariantInfo {
  id: string;
  computeType: string;
  repo: string;
  sizeBytes: number;
  supported: boolean;
  reason: string;
  unsupportedTiers?: string[];
  /** Whether this rung's artifact is already in the local HF cache. The
   *  sidecar has always known (its LOAD-time quant pick restricts itself to
   *  cached rungs — `_downloaded_quants`); it now says so, because the
   *  renderer cannot otherwise honour "downloaded ⇒ selectable": it holds one
   *  status boolean per MODEL, whose meaning is "the one repo I asked about is
   *  cached". Required, not optional — local_native ships gated off, so there
   *  is no older sidecar in the field to be compatible with. */
  downloaded: boolean;
}
export interface ListVariantsResultMsg {
  type: 'list_variants_result'; id: number; variants: VariantInfo[]; recommended: string;
}
export interface OkMsg { type: 'ok'; id: number; }
export interface TtsGenerateResultMsg { type: 'tts_generate_result'; id: number; sampleRate: number; generationTimeMs: number; samples: number; }
export interface ErrorMsg { type: 'error'; id?: number; model?: string; message: string; code?: string; params?: Record<string, string>; }
export interface TranslateResultMsg { type: 'translate_result'; id: number; sourceText: string; translatedText: string; inferenceTimeMs: number; }
/** Id-less push during translate() generation: one per token, each carrying the
 *  cleaned full accumulation so far (not a delta) — same shape choice as AsrPartialMsg. */
export interface TranslatePartialMsg { type: 'translate_partial'; text: string; }
/** A turn edge the renderer forwards to the engine: `confirm` marks speech confirmed past the minimum duration. */
export type VadMarkEvent = 'start' | 'end' | 'cancel' | 'confirm';
/** `stableLen`..`seg` ride only on an offline model's live partials (streaming models send `text` alone):
 *  `stableLen` is the UTF-16 length of the settled prefix of `text`; `seg` the 1-based count of start marks;
 *  `piece` (speaker labels only) counts from 0 the stretches the segment was cut into where the speaker changed. */
export interface AsrPartialMsg { type: 'partial'; text: string; stableLen?: number; durationMs?: number; recognitionTimeMs?: number; seg?: number; piece?: number; }
/** What an utterance's re-runs cost (the engine's `RerunStats`), sent with its result while `partials` is on. */
export interface AsrRerunStats { runs: number; aborted: number; failed: number; p50Ms: number | null; maxMs: number | null; intervalMs: [number, number] | null; stopped: boolean; off: boolean }
export interface AsrResultMsg { type: 'result'; text: string; startSample?: number; durationMs: number; recognitionTimeMs: number; queuedMs?: number; rerun?: AsrRerunStats; seg?: number; piece?: number; }
/** Who spoke most of a segment's piece: persons count from 1 in the order they were first heard. May come after the result, and again. */
export interface AsrSpeakerMsg { type: 'speaker'; seg: number; piece: number; person: number; }
/** The labels stop here for the session (`slow`: too far behind the audio); recognition goes on. */
export interface AsrSpeakersOffMsg { type: 'speakers_off'; reason: 'slow' | 'failed'; message: string; }
export type NativeModelState = 'ready' | 'absent';
export interface ModelStatusResultMsg { type: 'model_status_result'; id: number; statuses: Record<string, NativeModelState>; }
export interface ModelDeleteResultMsg { type: 'model_delete_result'; id: number; model: string; freed: number; }
export interface ModelFileInfo { repo: string; file: string; url: string; /** Bytes, where the published catalog lists the file. */ size?: number; }
export interface ModelFilesResultMsg { type: 'model_files_result'; id: number; model: string; files: ModelFileInfo[]; }
export interface ModelProgressMsg { type: 'model_progress'; model: string; downloaded: number; total: number; }
export type ModelDownloadStatus = 'ready' | 'cancelled';
export interface ModelDownloadDoneMsg { type: 'model_download_done'; model: string; status: ModelDownloadStatus; }
export interface TtsChunkMsg { type: 'tts_chunk'; id: number; seq: number; }
export interface TtsDoneMsg { type: 'tts_done'; id: number; totalSamples: number; generationTimeMs: number; }
/** `voices` is the flat preset-name list the sidecar's tts_voices.list_builtin_voices
 *  returns (sidecar-v0.2.0+); see NativeVoiceInfo for why it is not the descriptor. */
export interface ListTtsVoicesResultMsg { type: 'list_tts_voices_result'; id: number; voices: string[]; }
export type ServerMsg = ReadyMsg | OkMsg | TtsGenerateResultMsg | TranslateResultMsg | TranslatePartialMsg | AsrPartialMsg | AsrResultMsg | AsrSpeakerMsg | AsrSpeakersOffMsg | ModelStatusResultMsg | ModelDeleteResultMsg | ModelFilesResultMsg | ModelProgressMsg | ModelDownloadDoneMsg | ErrorMsg | HardwareInfoResultMsg | ModelsCatalogResultMsg | ListVariantsResultMsg | TtsChunkMsg | TtsDoneMsg | ListTtsVoicesResultMsg;
