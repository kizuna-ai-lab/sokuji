import { SPEED_DEFAULTS, engineSpeedFor } from '../../lib/audio/speed/setting';
import type { SessionContext } from '../../lib/contract/adapter';
import type { LegName } from '../../lib/conversation/types';
import { speakerCard, voiceCapability, type VoiceCapability } from '../../lib/local-inference/native/nativeCatalog';
import type { NativeModelInfo } from '../../lib/local-inference/native/nativeProtocol';
import { buildDefaultLocalPrompt } from '../../lib/local-inference/prompts';
import type { NativeDevice } from '../../lib/local-inference/native/nativeCatalog';
import type { NativeHost, NativeModels } from '../../lib/local-inference/native/nativeModels';
import type { VadWebConfig } from '../../lib/local-inference/types';
import type { SegmentLimit } from '../../lib/local-inference/workers/_shared/max-speech-frames';
import { TURN_DETECTION_DEFAULTS, vadConfigOf } from '../../lib/turn/turnDetectionSettings';
import type { TtsUnavailableCode } from '../../lib/local-inference/sessions/speech';
import type { ProviderRefusal, SharedSettings } from '../../lib/run/types';
import type { LocalNativeSettings } from './settings';

/**
 * The longest speech one segment runs. Not the client's to raise on this path: the sidecar never receives the cap and
 * keeps backstops of its own, 30 s of ring + segment on offline cards and 20 s of in-speech audio on streaming ones
 * (asr_engine.py). Whichever fires first owns the cut, and when the sidecar wins, whatever arrives before the client's
 * own mark is transcribed as a segment of its own (whisper-tiny turned a 0.7 s remainder into a 300-450 character
 * invented paragraph).
 *
 * So this sits strictly BELOW both backstops. At 20 the client and the streaming backstop both cut at 320000
 * in-speech samples, and their sample counters differ by a rounding step per 4096-sample chunk (24 kHz resampled to
 * 2730 samples on one side, 2731 on the other): the sidecar won 3 of 21 simulated forced cuts. 19 puts the client
 * about a second ahead, which covered an end mark up to 6 chunks late in replay.
 */
export const NATIVE_LIMIT: SegmentLimit = { maxSpeechSeconds: 19 };

/** One sidecar stage: the model, its pinned quant, and the device the settings ask for. */
export interface NativeStageConfig {
  modelId: string;
  variant?: string;
  device: NativeDevice;
}

/**
 * Local Native's `C`. Ports `LocalNativeSessionConfig` minus what the contract
 * carries elsewhere (direction, `textOnly` as `context.speech`, replay, turn
 * mode). Model resolution, the voice capability and the load order are
 * decided here, from this device's native facts — never in the adapter (spec:
 * "Structural gaps"). `host` is what the session asks of the app around it
 * (#578 ruling 18).
 */
export interface LocalNativeConfig {
  /** `streaming`: the card runs on the streaming backend, whose result durations count from the stream's start. */
  /** `transcriptStyle`: 'clean' when the user asked for fillers to go and the model can (its catalog's `cleanTranscript`). */
  /** `speakers`: label who speaks on this leg (its switch is on and this device has the model and can run it). */
  asr: NativeStageConfig & { streaming?: true; partials?: true; transcriptStyle?: 'clean'; speakers?: true };
  /** The app's turn detection (`settings.turnDetection.*`), as the detector reads it. */
  vad: VadWebConfig;
  /** The longest speech one segment runs: {@link NATIVE_LIMIT}. */
  limit: SegmentLimit;
  /** Null: no translation model resolved, so the leg is transcription only. */
  translation: (NativeStageConfig & { instructions: string; wrapTranscript: boolean }) | null;
  /**
   * Set only where the leg speaks. `capability`: the catalog's voice capability for the model; null while the catalog
   * does not list it (the adapter then reads the init reply's `clones`, as the old client did). `defaultVoice`: see
   * {@link speaksWithDefaultVoice}.
   */
  tts?: NativeStageConfig & { speed: number; voice: string; capability: VoiceCapability | null; leg: 'speaker' | 'participant'; defaultVoice?: true };
  /** The voice this leg's translations are read with, loaded by the speech unit beside this session (`SharedSettings.speechApart`): the engine counts it in its memory budget. */
  coLoadedTts?: string;
  /** ASR loads before translation (#578 ruling 15). */
  asrFirst: boolean;
  /** As LocalInference's: absent — one job per final; 0 — Auto; 1–5 — a job every N sentences. */
  jobSentences?: number;
  /** Voices, clip stores, the machine, and where each stage's plan is shown. `describe` and `admit` ignore it. */
  host: NativeHost;
  /** The transcription unit's config: only source segments are said, each final stating all of it stable. */
  transcribesAlone?: true;
  /** A leg that should speak but has no voice for its target: said once at the start, as LocalInference's (#619). */
  ttsUnavailable?: TtsUnavailableCode;
}

/** LocalInference's prompt rule (its `config.ts`), the same here: template mode uses the default; else the speaker's prompt, or, for the reverse direction, its own. */
export function localInstructions(context: SessionContext, s: LocalNativeSettings, shared: SharedSettings): string {
  const { source, target } = context.direction;
  if (s.useTemplateMode) return buildDefaultLocalPrompt(source, target);
  const speakerResolved = s.systemPrompt.trim() || buildDefaultLocalPrompt(source, target);
  if (!shared.reversed(context.direction)) return speakerResolved;
  return s.participantSystemPrompt.trim() || speakerResolved;
}

/**
 * Whether this leg speaks with the model's default voice for its target, not the stored one: the other side's leg
 * while the user's own leg runs in the same run (Both). The stored voice — a clip of the user's own above all — is the
 * user's leg's. A participant leg running alone (Other) keeps the stored voice and clip, as one leg always did: the
 * models page's voice picker sets it for that side then. The engine leg stays `participant` either way.
 */
export function speaksWithDefaultVoice(context: SessionContext, shared: Pick<SharedSettings, 'reversed' | 'bothLegs'>): boolean {
  return shared.reversed(context.direction) && shared.bothLegs === true;
}

function stage(resolved: { modelId: string; variant?: string }, device: NativeDevice): NativeStageConfig {
  return { modelId: resolved.modelId, ...(resolved.variant ? { variant: resolved.variant } : {}), device };
}

/**
 * Why a leg cannot number its speakers, or null: this machine has nowhere to run their model (`gpu`), or nowhere but
 * the CPU the recognizer was put on (`asr_device`); or the recognizer streams (`streaming`), which has no segments to
 * label. Whether the model is downloaded is apart: it can be.
 */
export type SpeakersBlocked = 'gpu' | 'asr_device' | 'streaming';
export function speakersBlocked(card: Pick<NativeModelInfo, 'device'>, asrDevice: NativeDevice, asr: Pick<NativeModelInfo, 'streaming'> | undefined): SpeakersBlocked | null {
  if (!card.device) return 'gpu';
  if (card.device === 'cpu' && asrDevice === 'cpu') return 'asr_device';
  return asr?.streaming ? 'streaming' : null;
}

/**
 * Whether a leg asks for speaker labels: its side's switch is on, their model is here, and it can run beside this leg's
 * recognizer. A CPU keeps up with one side only (the second fell 13 s behind in three minutes): with both sides in the
 * session and both able to, the other side has them.
 */
function labelsSpeakers(direction: SessionContext['direction'], asrId: string, s: LocalNativeSettings, facts: NativeModels, shared: SharedSettings): boolean {
  const theirs = shared.reversed(direction);
  if (!(theirs ? s.speakerLabelsOther : s.speakerLabelsMine)) return false;
  const catalog = facts.catalog();
  const card = speakerCard(catalog);
  if (!card || !facts.downloaded(card.id)) return false;
  const can = (id: string) => speakersBlocked(card, s.asrDevice, catalog[id]) === null;
  if (!can(asrId)) return false;
  if (theirs || card.device !== 'cpu' || !shared.bothLegs || !s.speakerLabelsOther) return true;
  const other = facts.resolve(direction.target, direction.source, s.selections).asr;
  return !other || !can(other.modelId);
}

/**
 * The recognition stage, as the whole session and the transcription unit both ask for it: a streaming card says it
 * streams (from the catalog) and never asks for partials; an offline one asks for live partials while `liveText` is on.
 * A card that can write a clean transcript asks for one while `removeFillers` is on. `direction` is the leg's: each
 * side has a switch of its own for speaker labels.
 */
export function asrStage(resolved: { modelId: string; variant?: string }, s: LocalNativeSettings, facts: NativeModels, shared: SharedSettings, direction: SessionContext['direction']): LocalNativeConfig['asr'] {
  const info = facts.catalog()[resolved.modelId];
  const streams = !!info?.streaming;
  return {
    ...stage(resolved, s.asrDevice),
    ...(streams ? { streaming: true as const } : s.liveText ? { partials: true as const } : {}),
    ...(s.removeFillers && info?.cleanTranscript ? { transcriptStyle: 'clean' as const } : {}),
    ...(labelsSpeakers(direction, resolved.modelId, s, facts, shared) ? { speakers: true as const } : {}),
  };
}

/**
 * Which stage claims VRAM first (#578 ruling 15; the old client's
 * `asrLoadsFirst`, unchanged): a GPU-only model (catalog tiers, none `cpu`)
 * loads first; when both or neither are GPU-only, the larger download, ASR on
 * a tie or when neither size is known; ASR first without a translation stage.
 * The sizes come with the catalog, so "no catalog" is "no sizes" in practice.
 */
export function asrLoadsFirst(
  asrId: string,
  translationId: string | undefined,
  catalog: Readonly<Record<string, NativeModelInfo>>,
  sizes: Readonly<Record<string, number>>,
): boolean {
  if (!translationId) return true;
  const gpuOnly = (id: string): boolean => {
    const info = catalog[id];
    return !!info && info.tiers.length > 0 && !info.tiers.some((t) => t.tier === 'cpu');
  };
  const asrGpuOnly = gpuOnly(asrId);
  if (asrGpuOnly !== gpuOnly(translationId)) return asrGpuOnly;
  return (sizes[asrId] ?? 0) >= (sizes[translationId] ?? 0);
}

/**
 * A direction with no recognition model, as the whole session and the transcription unit refuse it. It names this
 * provider: the code is the WASM/WebGPU engine's too, and its action opens the native engine's library.
 */
export function noAsr(source: string): ProviderRefusal {
  return { refused: `No speech recognition model for ${source}.`, code: 'no_asr', params: { source, provider: 'local_native' } };
}

/**
 * This device's native facts as a run hands them to a builder or to `admit` (`shared.nativeModels`). A run always
 * hands them; a caller that is not a run never builds Local Native.
 */
export function nativeModelsOf(shared: Pick<SharedSettings, 'nativeModels'>): NativeModels {
  if (!shared.nativeModels) throw new Error("The Local Native build was asked without this device's native models (SharedSettings.nativeModels).");
  return shared.nativeModels;
}

/** Local Native's builder, called once per leg: `context.direction` names the leg's direction. */
export function buildLocalNative(
  context: SessionContext,
  s: LocalNativeSettings,
  shared: SharedSettings,
): LocalNativeConfig | ProviderRefusal {
  const { source, target } = context.direction;
  const facts = nativeModelsOf(shared);
  const resolved = facts.resolve(source, target, s.selections);
  if (!resolved.asr) return noAsr(source);

  let translation: LocalNativeConfig['translation'] = null;
  if (resolved.translation) {
    const instructions = localInstructions(context, s, shared);
    const wrapTranscript = s.useTemplateMode
      || instructions === buildDefaultLocalPrompt(source, target)
      || instructions === buildDefaultLocalPrompt(target, source);
    translation = { ...stage(resolved.translation, s.translationDevice), instructions, wrapTranscript };
  }

  const asr = asrStage(resolved.asr, s, facts, shared, context.direction);
  const config: LocalNativeConfig = {
    asr,
    vad: vadConfigOf(shared.turnDetection ?? TURN_DETECTION_DEFAULTS, true),
    limit: NATIVE_LIMIT,
    translation,
    asrFirst: asrLoadsFirst(asr.modelId, translation?.modelId, facts.catalog(), facts.sizes()),
    host: facts,
  };
  if (shared.segmentation.mode === 'sentences') config.jobSentences = shared.segmentation.sentencesPerRow;
  if (context.speech && resolved.tts) {
    const catalog = facts.catalog();
    config.tts = {
      ...stage(resolved.tts, s.ttsDevice),
      speed: engineSpeedFor(shared.speed ?? SPEED_DEFAULTS, { min: 0.5, max: 2 }),
      voice: s.ttsVoice,
      capability: catalog[resolved.tts.modelId] ? voiceCapability(catalog[resolved.tts.modelId]) : null,
      leg: shared.reversed(context.direction) ? 'participant' : 'speaker',
      ...(speaksWithDefaultVoice(context, shared) ? { defaultVoice: true as const } : {}),
    };
  } else if (context.speech) {
    config.ttsUnavailable = shared.reversed(context.direction) ? 'participant_tts_missing' : 'speaker_tts_missing';
  } else if (shared.speechApart?.legSpeaks && resolved.tts) {
    config.coLoadedTts = resolved.tts.modelId;
  }
  return config;
}

export function describeLocalNative(c: LocalNativeConfig): { asrModel?: string; translationModel?: string; ttsModel?: string } {
  return { asrModel: c.asr.modelId, translationModel: c.translation?.modelId, ttsModel: c.tts?.modelId };
}

/** Both legs run: the engine keeps its recognition, translation and speech sessions per leg, sharing loaded models. */
export function admitLocalNative(_configs: Partial<Record<LegName, LocalNativeConfig>>): true | ProviderRefusal {
  return true;
}
