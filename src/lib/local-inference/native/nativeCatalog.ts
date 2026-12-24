/**
 * Catalog of native (Electron sidecar) models per stage, plus the helpers that
 * turn settings into concrete model ids. Centralized so settings UI + session
 * config share one source of truth.
 */
import { catalogModelFor } from './asrBenchmarks';
import { rankTtsCards, ttsMeasuredQuant } from './ttsBenchmarks';
import type { NativeModelInfo, NativeModelLicense, NativeVoiceInfo } from './nativeProtocol';
import type { ResolutionNote, Selections } from '../selection/types';

/**
 * `jap` is an old catalog spelling of Japanese; app codes (`yue`, `fil`) need no
 * alias. The picker emits app codes, which is what catalog rows use.
 */
const LANG_ALIASES: Record<string, string> = {
  jap: 'ja',
};
const canonLang = (l: string): string => LANG_ALIASES[l] ?? l;

/** `['multi']` matches any language; otherwise the language must be listed (alias-aware). */
export function supportsLanguage(opt: { languages?: readonly string[] }, lang: string): boolean {
  if (!opt.languages) return false;
  if (opt.languages.includes('multi')) return true;
  const want = canonLang(lang);
  return opt.languages.some((l) => canonLang(l) === want);
}


/** The model that tells speakers apart, beside a recognition model: the catalog lists one, of a kind of its own. */
export function speakerCard(catalog: Readonly<Record<string, NativeModelInfo>>): NativeModelInfo | undefined {
  return Object.values(catalog).find((m) => m.kind === 'speakers');
}

/** Catalog entries of a kind, recommended-first then `order`. */
function catalogModels(catalog: Record<string, NativeModelInfo>, kind: NativeModelInfo['kind']): NativeModelInfo[] {
  return Object.values(catalog).filter((m) => m.kind === kind)
    .sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended) || a.order - b.order);
}

/** ASR models that support the source language, recommended then order first. */
export function compatibleNativeAsr(srcLang: string, catalog: Record<string, NativeModelInfo>): NativeModelInfo[] {
  return catalogModels(catalog, 'asr').filter((m) => supportsLanguage(m, srcLang));
}

/** ASR models that do NOT support the source language (shown behind a "show all" toggle). */
export function incompatibleNativeAsr(srcLang: string, catalog: Record<string, NativeModelInfo>): NativeModelInfo[] {
  return catalogModels(catalog, 'asr').filter((m) => !supportsLanguage(m, srcLang));
}

/** Auto-select an ASR model for the source language: keep current if it still
 *  supports the language, else the best (recommended) compatible model. */
export function nativeAsrForLanguage(srcLang: string, current: string, catalog: Record<string, NativeModelInfo>): string {
  const cur = catalog[current];
  if (cur && cur.kind === 'asr' && supportsLanguage(cur, srcLang)) return current;
  return (catalogModels(catalog, 'asr').filter((m) => supportsLanguage(m, srcLang))[0])?.id || current;
}

export type VoiceBuiltin = 'none' | 'named';
export type VoiceCustom = 'none' | 'clip';
export interface VoiceCapability {
  builtin: VoiceBuiltin;
  custom: VoiceCustom;
  /** The model cannot speak until a clip/preset is set (the sidecar's R16
   *  `catalog.VOICE_REQUIRED_FAMILIES`). Optional: a sidecar older than
   *  2026-09-03 does not send it, and absent means "cannot say". */
  required?: boolean;
  transcriptRequired?: boolean;
}

/** A TTS model's voice capability: which built-in voice control it exposes
 *  (none/named) and which custom-voice mechanism it supports (none/clip
 *  clone). Reads the sidecar-reported `voice` field when present; otherwise
 *  derives a safe approximation from `clones`. The old range/style axes (a
 *  sid-range slider, Supertonic's uploaded style-vector JSON) died with the
 *  ONNX backends that were their only producers (Task 5's catalog rewire
 *  onto native_tts) — the `numSpeakers` field they relied on is gone from
 *  the model info entirely, so there is nothing to read here. */
export function voiceCapability(model: NativeModelInfo | undefined): VoiceCapability {
  if (model?.voice) return model.voice;
  const custom: VoiceCustom = model?.clones ? 'clip' : 'none';
  const builtin: VoiceBuiltin = model?.clones ? 'named' : 'none';
  return { builtin, custom };
}

/** True when a TTS model produces no audio at all until the user records/imports
 *  a usable clip — the sidecar's R16 `catalog.VOICE_REQUIRED_FAMILIES`
 *  (qwen3_tts, omnivoice, index_tts2), reported on the wire as
 *  `voice.required`. Pairs with an eligible-clip count (respecting
 *  `transcriptRequired` — a clip with no transcript doesn't count for a model
 *  that needs one) to decide whether that clip actually exists yet.
 *
 *  This used to be inferred from voice SHAPE (`builtin === 'none' && custom ===
 *  'clip'`), which is not the same question and answered it wrong: MOSS-TTS-Nano
 *  has always had that shape while shipping a working built-in voice, and the
 *  four families added on 2026-09-03 made it three more — VoxCPM 0.5B, VoxCPM2
 *  and Irodori all clone, expose no presets, and speak fine with nothing set.
 *  Every one of them was refused a session with "needs a voice clip".
 *
 *  The shape check survives only as the fallback for a sidecar too old to send
 *  the axis: `undefined` keeps the historical behaviour rather than silently
 *  un-gating qwen3_tts/omnivoice, which would trade a false refusal for a
 *  per-sentence synth failure. */
export function requiresVoiceClip(capability: VoiceCapability): boolean {
  if (typeof capability.required === 'boolean') return capability.required;
  return capability.builtin === 'none' && capability.custom === 'clip';
}

/** The clips that actually count as a usable clone source, given
 *  `transcriptRequired`: a clip with no transcript doesn't count for a model
 *  that needs one. One predicate shared by the pre-init voice-required gate,
 *  the voice-selection reconciliation, and the picker UI, so "eligible" means
 *  the same thing everywhere a stored selection or clip count is decided —
 *  computing it separately at each call site is how a stale/ineligible clip
 *  (no transcript) can slip past a gate that only checked a DIFFERENT clip's
 *  eligibility and get applied anyway. */
export function eligibleCustomVoices<T extends { hasTranscript?: boolean }>(
  clips: T[], transcriptRequired?: boolean,
): T[] {
  return transcriptRequired ? clips.filter((v) => v.hasTranscript) : clips;
}

/** TTS models supporting the target language, recommended+order first. */
/**
 * Speech models that speak the target language, in the order the list shows them: Handy's Recommended pick, then its
 * Faster one, then by measured error, then the unmeasured in catalog order (ttsBenchmarks.ts). The first is the default.
 */
export function nativeTtsModels(tgt: string, catalog: Record<string, NativeModelInfo>): NativeModelInfo[] {
  return rankTtsCards(catalogModels(catalog, 'tts').filter((m) => supportsLanguage(m, tgt)), tgt);
}

/** The per-language default built-in voice ('' when the list is empty). Reads the
 *  sidecar descriptor flagged `default` for the target language; else the first
 *  curated voice; else any descriptor flagged `default` regardless of language
 *  (covers models whose voices aren't per-language, e.g. Supertonic presets);
 *  else ''. */
export function defaultTtsVoice(targetLanguage: string, voices: NativeVoiceInfo[]): string {
  const want = canonLang(targetLanguage);
  const def = voices.find((v) => v.default && v.language && canonLang(v.language) === want);
  if (def) return `builtin:${def.name}`;
  // Language-agnostic voice sets (e.g. Supertonic presets, language:null) mark one
  // preset as the default; honor it before falling back to first-curated. MOSS-safe:
  // MOSS defaults always carry a language, so this never matches a MOSS voice.
  const langlessDefault = voices.find((v) => v.default && !v.language);
  if (langlessDefault) return `builtin:${langlessDefault.name}`;
  const firstCurated = voices.find((v) => v.curated);
  return firstCurated ? `builtin:${firstCurated.name}` : '';
}

/** Split descriptors into curated (shown first; target-language curated before
 *  other curated) and the rest (alphabetical). */
export function curatedBuiltinVoices(
  targetLanguage: string, voices: NativeVoiceInfo[],
): { curated: NativeVoiceInfo[]; rest: NativeVoiceInfo[] } {
  const want = canonLang(targetLanguage);
  const curated = voices.filter((v) => v.curated);
  const rest = voices.filter((v) => !v.curated);
  curated.sort((a, b) => {
    const am = a.language && canonLang(a.language) === want ? 0 : 1;
    const bm = b.language && canonLang(b.language) === want ? 0 : 1;
    return am - bm || a.name.localeCompare(b.name);
  });
  rest.sort((a, b) => a.name.localeCompare(b.name));
  return { curated, rest };
}

/** Default native TTS model for the target language ('' = no speech output). */
export function pickNativeTts(tgt: string, catalog: Record<string, NativeModelInfo>): string {
  return nativeTtsModels(tgt, catalog)[0]?.id || '';
}

/** Whether a target language has native speech output available. */
export function hasNativeTts(tgt: string, catalog: Record<string, NativeModelInfo>): boolean {
  return nativeTtsModels(tgt, catalog).length > 0;
}

/**
 * Resolve the TTS model id from the settings choice + target language:
 *  - 'off'                 -> undefined (text only)
 *  - a voice valid for tgt -> that voice
 *  - '' or a stale voice   -> the default voice for tgt (Auto), or undefined
 */
export function resolveNativeTts(choice: string, tgt: string, catalog: Record<string, NativeModelInfo>): string | undefined {
  if (choice === 'off') return undefined;
  if (choice && nativeTtsModels(tgt, catalog).some((m) => m.id === choice)) return choice;
  return pickNativeTts(tgt, catalog) || undefined;
}

/**
 * Resolve the translation model id from the settings choice:
 *  - a model id     -> passed through unchanged (e.g. 'qwen2.5-0.5b', 'qwen3-0.6b')
 *  - '' (no choice) -> undefined; the sidecar then defaults to qwen2.5-0.5b
 */
export function resolveNativeTranslation(choice: string): string | undefined {
  return choice || undefined;
}

/**
 * Translation models whose prompt is fixed by the model's own format, leaving
 * nowhere for a user-supplied system prompt to go.
 *
 * TranslateGemma's upstream template raises on a system role and builds the whole
 * instruction from the source/target language codes, so the engine's
 * GemmaStrategy is right to discard `system_prompt` — the UI was wrong to ask for
 * one and then drop it silently (#526). LFM2 EN↔JA is trained on one fixed
 * one-line system instruction per direction; PLaMo 3 Translate and MiLMMT-46
 * take their own fixed input formats.
 *
 * Pinned by id because the renderer cannot see a card's prompt family: that field
 * is not on the wire. `electron/engine/catalog/catalog.test.ts` ("the renderer
 * knows which cards ignore a custom prompt") fails if a card's strategy and this
 * set disagree.
 */
const TEMPLATE_OWNS_PROMPT: ReadonlySet<string> = new Set([
  'translategemma-4b', 'lfm2-350m-enjp', 'plamo3-translate-0.8b', 'plamo3-translate-2b', 'plamo3-translate-8b',
  'milmmt-46-1b', 'milmmt-46-4b',
]);

/**
 * Whether a translation model honours a user-supplied system prompt.
 *
 * An unknown or still-unresolved id answers true: the control's resting state is
 * "available", not a claim that a model the user has not picked yet refuses it.
 */
export function supportsCustomPrompt(translationModelId: string): boolean {
  return !TEMPLATE_OWNS_PROMPT.has(translationModelId);
}

/**
 * The native model ids a given config requires (for download/readiness). Always
 * an ASR model + a translation model, plus a TTS model when speech output is on.
 * No substitution: '' now means "resolution found nothing", and the Start gate
 * must see that rather than a model nobody chose.
 */
export function requiredNativeModels(
  asrModel: string, translationChoice: string, ttsChoice: string, _src: string, tgt: string,
  catalog: Record<string, NativeModelInfo>, textOnly = false,
): string[] {
  const ids = [asrModel, resolveNativeTranslation(translationChoice)]
    .filter((id): id is string => Boolean(id));
  // TTS is only required when speech output is on (text-only skips it entirely).
  if (!textOnly) {
    const tts = resolveNativeTts(ttsChoice, tgt, catalog);
    if (tts) ids.push(tts);
  }
  return ids;
}

/** True when the sidecar feed reports any available non-cpu tier — i.e. this
 *  machine has a usable GPU/NPU, so the "Force GPU" device option is meaningful. */
export function gpuTierAvailable(catalog: Record<string, NativeModelInfo>): boolean {
  return Object.values(catalog).some((m) => m.tiers.some((t) => t.available && t.tier !== 'cpu'));
}

/** A model is hardware-gated when the sidecar reports tiers for it but NONE are
 *  available on this machine (e.g. a GPU-only model with no GPU). Unknown (no
 *  catalog entry yet) is NOT gated — we don't grey a card before the feed loads. */
export function hardwareGated(info: NativeModelInfo | undefined): boolean {
  return !!info && info.tiers.length > 0 && !info.tiers.some((t) => t.available);
}

/** One active native stage for the memory estimate: the model's download id and
 *  the device override chosen for that stage ('auto' resolves to GPU when one is
 *  available). TTS has no device override, so callers pass 'cpu'. 'gpu' is the
 *  pre-rename value ('gpu' is current) — kept accepted here defensively so a
 *  caller holding a stale value still counts it as VRAM instead of RAM. */
export interface NativeMemoryStage { id?: string | null; device: 'auto' | 'cpu' | 'gpu'; }

/**
 * Split the active native models into VRAM vs RAM, mirroring LOCAL_INFERENCE's
 * `estimateModelMemoryByDevice`: same "footprint ≈ on-disk size" heuristic, but
 * the GPU/CPU split comes from the per-stage device override and the sidecar's
 * tier availability instead of a static manifest flag.
 *
 * A stage counts toward VRAM when the user forced `gpu` (or the legacy
 * `gpu`), OR left it on `auto`
 * AND the model has an available non-cpu tier on this machine (so the resolver
 * would land it on the GPU). Everything else — explicit `cpu`, an auto model
 * with no usable GPU tier, or an unknown model (no catalog entry) — counts as
 * RAM. Sizes come from the sidecar's on-disk byte counts; a missing/zero size is
 * skipped so a not-yet-measured model doesn't show a phantom 0.
 */
export function estimateNativeMemoryByDevice(
  stages: NativeMemoryStage[],
  sizes: Record<string, number>,
  catalog: Record<string, NativeModelInfo>,
): { vramMb: number; ramMb: number } {
  let vramMb = 0;
  let ramMb = 0;
  for (const { id, device } of stages) {
    if (!id) continue;
    const mb = Math.round((sizes[id] || 0) / 1_048_576);
    if (mb === 0) continue;
    const gpuAvailable = !!catalog[id]?.tiers.some((t) => t.available && t.tier !== 'cpu');
    const usesGpu = device === 'gpu' || (device === 'auto' && gpuAvailable);
    if (usesGpu) vramMb += mb; else ramMb += mb;
  }
  return { vramMb, ramMb };
}

/** A resolved stage as stored after a session — device + the measured footprint
 *  on that device, plus the gate's fallback notice when it was moved off GPU. */
export interface NativeResolved { model: string; device: string; memoryBytes?: number; fallbackReason?: string; }

/** Format a megabyte figure: GB (one decimal) at/over 1024 MB, MB below. */
export function formatMemMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

/** Bytes of the file a native model's status stands for: the quant its status was asked for (`statusRepos`, the one
 *  on disk once it is ready) when the catalog lists that quant, else the model's own size, which is its default
 *  quant's. A recognition model downloads its measured quant (Q8_0 for Cohere Transcribe 2, 2.35 GB) while its own
 *  size is the default Q4_K_M's (1.40 GB), so the model's size alone undercounts what is on disk. */
export function nativeFileBytes(
  id: string,
  sizes: Record<string, number>,
  catalog: Record<string, NativeModelInfo>,
  statusRepos: Record<string, string>,
): number {
  const repo = statusRepos[id];
  const variant = repo ? catalog[id]?.variants?.find((v) => v.repo === repo) : undefined;
  return variant?.sizeBytes || sizes[id] || 0;
}

/** Sum the ACTUAL measured footprint of the resolved stages by their real
 *  device — VRAM for an accelerator device, RAM otherwise. Stages with no measured bytes are
 *  skipped (so a not-yet-measured stage doesn't show a phantom 0). Replaces the
 *  pre-session estimate once a session has resolved. */
export function actualNativeMemoryByDevice(
  ...resolveds: (NativeResolved | null | undefined)[]
): { vramMb: number; ramMb: number } {
  let vramMb = 0;
  let ramMb = 0;
  for (const r of resolveds) {
    if (!r?.memoryBytes) continue;
    const mb = Math.round(r.memoryBytes / 1_048_576);
    if (r.device === 'cpu') ramMb += mb; else vramMb += mb;
  }
  return { vramMb, ramMb };
}

/** Derive the model-card "live" tier badge from a resolved stage: the real tier,
 *  whether it degraded (CPU with a fallback reason — the gate moved it off GPU),
 *  and the measured memory in MB. null when nothing has resolved yet (the card
 *  then shows the catalog capability tier instead). */
export function resolvedTierState(
  resolved: NativeResolved | null | undefined,
): { tier: string; degraded: boolean; memoryMb?: number } | null {
  if (!resolved) return null;
  return {
    tier: resolved.device === 'cpu' ? 'cpu' : `gpu-${resolved.device}`,
    degraded: resolved.device === 'cpu' && !!resolved.fallbackReason,
    memoryMb: resolved.memoryBytes ? Math.round(resolved.memoryBytes / 1_048_576) : undefined,
  };
}

/** Human label for a measured RTF (process-time / audio-seconds): how many times
 *  faster than real-time. rtf 0.015 → "67× realtime". */
export function formatRtf(rtf: number): string {
  if (!(rtf > 0) || !Number.isFinite(rtf)) return 'realtime';
  const speed = 1 / rtf;
  // One decimal below 10× — there "1.6×" and "0.4×" carry the information
  // a rounded "2×" / "0×" threw away; whole numbers above, where the
  // decimal is noise.
  const shown = speed >= 10 ? String(Math.round(speed)) : String(Math.round(speed * 10) / 10);
  return `${shown}× realtime`;
}

/**
 * The quant a multi-variant card offers when nothing is pinned: the one its Download button fetches, and so the one
 * its status must be asked about until another is on disk. A recognition card offers the quant its published accuracy
 * was measured on (Handy's), a speech card the smallest graded no worse than its 16-bit one (ttsBenchmarks); any
 * other card, or one without a measurement among its variants, the engine's machine-aware pick. The Settings cards
 * and the store's status checks both read it: when the store asked about the engine's pick instead, the readiness
 * check that follows a download answered 'absent' for the quant just downloaded (Pocket TTS: q8_0 offered, bf16
 * picked on a GPU with room) and the card went back to Download until the app was restarted.
 */
export function offeredVariant(info: NativeModelInfo): string {
  const vs = info.variants ?? [];
  // `repo` is wire data: a row without one has no catalog model to look up.
  const measured = info.kind === 'asr' ? (typeof info.repo === 'string' ? catalogModelFor(info)?.quant.toLowerCase() : undefined)
    : info.kind === 'tts' ? ttsMeasuredQuant(info) : undefined;
  return (measured && vs.some((v) => v.id === measured) ? measured : undefined) ?? vs.find((v) => v.recommended)?.id ?? vs[0]?.id ?? '';
}

/**
 * The per-model status repo overrides: each card's CHOSEN variant repo —
 * pinned, else a rung that is actually downloaded, else recommended. Cards
 * without variant data are omitted → the sidecar checks their default repo.
 * Feeds the variant-aware model_status query.
 *
 * The downloaded-first step is what makes "downloaded ⇒ selectable" true.
 * `recommended` is the sidecar's memory-budget fit-walk, which knows nothing
 * about what is on disk, so resolving to it unconditionally pointed the status
 * query at a file the user never fetched: their card read 'absent' and its
 * click handler silently did nothing (reported 2026-09-18 for a Qwen3-TTS
 * 0.6B downloaded as q8_0 while bf16 is recommended).
 */
export function statusReposFor(
  ids: string[],
  // Structural minimum — only id/repo are required, so both the settings-store's
  // slim {id, repo} maps and full VariantInfo[] ladders satisfy it. `downloaded`
  // and `supported` are optional on purpose: a caller that cannot know them
  // gets exactly the previous pin-then-recommended behaviour.
  variantData: Record<string, {
    variants: { id: string; repo: string; downloaded?: boolean; supported?: boolean }[];
    recommended: string;
  }>,
  variantByModel: Record<string, string>,
): Record<string, string> {
  const repos: Record<string, string> = {};
  for (const id of ids) {
    const vd = variantData[id];
    if (!vd) continue;
    // Downloaded AND runnable: an unsupported rung is no better a resolution
    // for being on disk, which is the same call `deriveVariantRepos` already
    // makes when it drops a pin whose variant this machine cannot run.
    // Variants arrive size-desc, so `usable[0]` is the largest usable cached
    // rung — the same one the sidecar's own load-time planner settles on.
    const usable = vd.variants.filter((v) => v.downloaded === true && v.supported !== false);
    const chosenId = variantByModel[id]
      // A pin is the user naming a quant, so it wins even when that file is
      // not here yet — the download button has to target what they asked for.
      ?? (usable.some((v) => v.id === vd.recommended) ? vd.recommended : usable[0]?.id)
      ?? vd.recommended;
    const repo = vd.variants.find((v) => v.id === chosenId)?.repo;
    if (repo) repos[id] = repo;
  }
  return repos;
}

/** Human label for a measured translation throughput. tps 130.5 → "131 tok/s".
 *  Empty string for a non-positive/invalid value (caller omits the metric). */
export function formatTps(tps: number): string {
  if (!(tps > 0) || !Number.isFinite(tps)) return '';
  return `${Math.round(tps)} tok/s`;
}

/** One row of the model-card backend/device tooltip. `key` selects the localized
 *  label in the component; `warn` marks the degraded/fallback row. */
export type BackendTooltipRow = { key: string; value: string; warn?: boolean };

// Keyed by the backend ids the sidecar emits (catalog.py `_tc_row backend=`,
// `_llm_translate_row`, `_tts_gguf_row`; accel.py `tiers[].backend`). The ASR ids
// have been native_asr / native_asr_stream since the ggml-only sidecar (#459); the
// pre-#459 `transcribe_cpp*` spellings have no producer any more — the app's strict
// sidecar version gate (spec S2) never runs an older bundle — so they are not here.
const FRAMEWORK_LABELS: Record<string, string> = {
  native_asr: 'transcribe.cpp',
  native_asr_stream: 'transcribe.cpp',
  native_translate: 'llama.cpp',
  native_tts: 'audio.cpp',
};

/** Engine/library label for a sidecar backend id. Falls back by prefix so a new
 *  native_asr_X id still resolves (the underscore is part of the prefix:
 *  `native_asrfoo` is not a backend id shape and echoes raw), else echoes the raw
 *  id. The old `X_onnx` → 'ONNXRuntime' fallback died with the ONNX backends
 *  themselves (slice 5) — no backend id ends in `_onnx` anymore. */
export function frameworkLabel(backendId: string): string {
  if (FRAMEWORK_LABELS[backendId]) return FRAMEWORK_LABELS[backendId];
  if (backendId.startsWith('native_asr_')) return 'transcribe.cpp';
  return backendId;
}

/** Hardware acceleration API for a GPU tier; null for cpu/unknown (no API row).
 *  gpu-cuda/gpu-dml died with the ONNX/MLX TTS backends that were their last
 *  catalog producers (slice 4 — R4): every sidecar tier is now cpu/gpu-metal/
 *  gpu-vulkan. */
export function accelApiLabel(tier: string): string | null {
  switch (tier) {
    case 'gpu-metal': return 'Metal';
    case 'gpu-vulkan': return 'Vulkan';
    default: return null;
  }
}

/** Ordered rows for the tier-badge tooltip. `resolved` present = model loaded
 *  (adds precision/speed/memory/fallback); null/undefined = idle catalog view. */
export function buildBackendTooltipRows(input: {
  tier: string;
  backendId?: string;
  resolved?: { computeType?: string; rtf?: number; tokensPerSec?: number; memoryBytes?: number; fallbackReason?: string } | null;
  sizeMb?: number | null;
  repo?: string;
}): BackendTooltipRow[] {
  const { tier, backendId, resolved, sizeMb, repo } = input;
  const rows: BackendTooltipRow[] = [];
  if (backendId) rows.push({ key: 'framework', value: frameworkLabel(backendId) });
  rows.push({ key: 'device', value: tier === 'cpu' ? 'CPU' : 'GPU' });
  const api = accelApiLabel(tier);
  if (api) rows.push({ key: 'api', value: api });
  if (resolved?.computeType) rows.push({ key: 'precision', value: resolved.computeType.toUpperCase() });
  if (resolved) {
    // Guard rtf like tokensPerSec: a zero/unmeasured rtf is omitted rather than
    // shown as a degenerate "realtime" row (formatRtf already floors non-positive
    // rtf to 'realtime', so this is symmetry, not a divide-by-zero fix).
    if (resolved.rtf) rows.push({ key: 'speed', value: formatRtf(resolved.rtf) });
    else if (resolved.tokensPerSec !== undefined) {
      const tps = formatTps(resolved.tokensPerSec);
      if (tps) rows.push({ key: 'speed', value: tps });
    }
  }
  if (resolved?.memoryBytes) rows.push({ key: 'memory', value: formatMemMb(Math.round(resolved.memoryBytes / 1_048_576)) });
  if (sizeMb != null) rows.push({ key: 'size', value: formatMemMb(sizeMb) });
  // The #287 MLX repo-hiding guard (`repo && !(backendId && frameworkLabel(backendId)
  // === 'MLX')`) died with the ONNX/MLX TTS backends that were its only possible
  // match (Task 5's catalog rewire onto native_tts; frameworkLabel can no longer
  // produce 'MLX') — removed in slice 5 rather than left as dead code. The repo
  // row now shows unconditionally.
  if (repo) rows.push({ key: 'repo', value: repo });
  if (resolved?.fallbackReason) rows.push({ key: 'fallback', value: resolved.fallbackReason, warn: true });
  return rows;
}

/** Display label for a hardware tier string from the sidecar models_catalog.
 *  gpu-cuda/gpu-dml died with the ONNX/MLX TTS backends that were their last
 *  catalog producers (slice 4 — R4). */
export function tierLabel(tier: string): { label: string; accel: boolean } {
  switch (tier) {
    case 'cpu': return { label: 'CPU', accel: false };
    case 'gpu-metal': return { label: 'GPU · Metal', accel: true };
    case 'gpu-vulkan': return { label: 'GPU · Vulkan', accel: true };
    default: return { label: tier, accel: false };
  }
}

/**
 * A selectable + downloadable model card for the native settings UI.
 * `selectId` is written to localNative.{asr,translation,tts}Model; `downloadId`
 * is the id the sidecar downloads/reports status for (null = nothing to download,
 * e.g. the TTS "Off" option). The two may differ for a card whose download id is
 * not its select id; they're equal for every current model.
 */
export interface NativeModelCardSpec {
  selectId: string;
  downloadId: string | null;
  name: string;
  languages?: string[];
  recommended?: boolean;
  sortOrder?: number;
  note?: string;
  streaming?: boolean;
  clones?: boolean;
  variantIds?: string[];
  license?: NativeModelLicense;
}

/** Map a catalog NativeModelInfo entry to a NativeModelCardSpec. */
export function infoToCard(m: NativeModelInfo): NativeModelCardSpec {
  return {
    selectId: m.id, downloadId: m.id, name: m.name, languages: m.languages,
    recommended: m.recommended, sortOrder: m.order,
    streaming: m.streaming, clones: m.clones, variantIds: m.variantIds,
    license: m.license,
  };
}

/** ASR cards compatible with the source language, recommended/order first. */
export function nativeAsrCards(srcLang: string, catalog: Record<string, NativeModelInfo>): NativeModelCardSpec[] {
  return compatibleNativeAsr(srcLang, catalog).map(infoToCard);
}

/** ASR cards that do NOT support the source language (for the "show all" toggle). */
export function nativeAsrIncompatibleCards(srcLang: string, catalog: Record<string, NativeModelInfo>): NativeModelCardSpec[] {
  return incompatibleNativeAsr(srcLang, catalog).map(infoToCard);
}

/** Translation cards that cover both languages of the pair (`['multi']` covers any), recommended/order first. */
export function nativeTranslationCards(src: string, tgt: string, catalog: Record<string, NativeModelInfo>): NativeModelCardSpec[] {
  return catalogModels(catalog, 'translate')
    .filter((m) => supportsLanguage(m, src) && supportsLanguage(m, tgt))
    .map(infoToCard);
}

export function nativeTtsCards(tgt: string, catalog: Record<string, NativeModelInfo>): NativeModelCardSpec[] {
  // Voice picker only — there's no "Off" card; text-only is the common textOnly
  // toggle. Languages with no TTS models yield an empty list (the UI shows a
  // "text only" notice).
  return nativeTtsModels(tgt, catalog).map((m, i) => ({
    // Full language list, like ASR/translate cards — not just the selected target.
    selectId: m.id, downloadId: m.id, name: m.name, languages: m.languages,
    recommended: i === 0, sortOrder: m.order,
    streaming: m.streaming, clones: m.clones,
    // Its licence, as infoToCard passes it for the other kinds: the consent dialog gates the download on it.
    license: m.license,
  }));
}

/** Why a LOCAL_NATIVE selection is / isn't session-ready. `settingsStore` maps
 * each reason to a user-facing message; the store never owns i18n strings. */
export type NativeReadinessReason =
  | 'ready'
  | 'not-electron'
  | 'engine-mismatch'
  | 'engine-absent'
  | 'unavailable'
  | 'starting'
  | 'asr-incompatible'
  | 'translation-incompatible';

/** The selection fields readiness depends on. The three per-stage model ids and
 *  the variant-pin map used to live here too (a structural subset of
 *  LocalNativeSettings) — now that both are folded into `selections`, resolved
 *  through the model store's `resolve()` against the language pair below,
 *  there is nothing left to read off the flat settings shape. */
export interface NativeReadinessSelection {
  sourceLanguage: string;
  targetLanguage: string;
}

/** A stage's compute-device setting: Auto, or pinned to CPU or GPU. */
export type NativeDevice = 'auto' | 'cpu' | 'gpu';

/** The stages whose model a caller's start would load. */
export interface NativeNeeds { asr: boolean; translation: boolean }

/** Everything readiness reads, resolved in one go. Handed to the facade as a
 * thunk rather than a value: a cold sidecar start is slow, and the user can
 * change the pair / text-only while it runs, so the verdict must be computed
 * from the selection as of AFTER warmup — not a call-site snapshot. The
 * caller owns `selections` and `mode` (#578 ruling 6): the facade reads no
 * settings store and no audio store of its own. */
export interface NativeReadinessInput {
  selection: NativeReadinessSelection;
  /** The caller's own model choices, keyed `src→tgt`. */
  selections: Selections;
  /** The audio mode a start would run: `participant` alone gates the reverse direction. */
  mode: 'speaker' | 'participant' | 'both';
  textOnly: boolean;
  /** The stages whose model the caller's start would load; absent, both. A stage not
   * needed never blocks (#578 ruling 20). */
  needs?: NativeNeeds;
  /**
   * The leg whose direction gates the start, when the caller names it: in a Both run where one side only
   * transcribes, the leg whose side still translates (spec 2026-12-12 per-side Translate §7.3). Absent: the
   * mode's (the participant's alone in `participant`, else the speaker's).
   */
  mandatory?: 'speaker' | 'participant';
  /**
   * Another running leg whose recognition must resolve too: in that mixed run, the side that only transcribes
   * (`build` refuses its direction without a recognition model). Absent: only the gating leg is judged.
   */
  alsoAsr?: 'speaker' | 'participant';
}

export interface NativeReadinessResult {
  ready: boolean;
  reason: NativeReadinessReason;
  /**
   * Every stage note the speaker AND participant direction resolutions
   * produced (blocking or not), for the UI to render in place of the generic
   * `localNativeModelsRequired`-family strings. Empty before the sidecar has
   * warmed up far enough to resolve anything (`reason` is one of
   * 'not-electron' / 'engine-mismatch' / 'engine-absent' / 'unavailable' /
   * 'starting') — there is nothing to resolve yet at that point.
   */
  notes: ResolutionNote[];
}

/**
 * Collect every explicit (modelId, variant) pin recorded across the given
 * directions, keyed by model id — the shape {@link deriveVariantRepos}/
 * `statusReposFor` expect. Replaces the old global, misnamed
 * `translationVariantByModel` map: a pin is now scoped to the (direction,
 * stage) that carries it, so this walks exactly the directions the caller
 * cares about (never ALL of `selections` unless the caller passes every key)
 * rather than assuming one pin applies everywhere. A stage only contributes
 * when its choice is BOTH explicit (non-empty modelId) and carries a variant
 * — an auto stage's variant is always absent by the `StageSelection`
 * contract, so there is nothing to collect there.
 *
 * Collision rule: FIRST wins. Two directions can independently pin the same
 * model id to different variants (e.g. the speaker leg pins Q4_K_M, the
 * participant leg pins Q8_0 for the same translation model) — the sidecar's
 * status/repo protocol is keyed by model id alone, not by (direction, model
 * id), so only one pin can actually apply. Callers list the speaker
 * direction first specifically so the audible channel's pin wins over the
 * silent (participant, text-only) one when both exist. True per-direction
 * variant statuses would remove this collision entirely; that is a
 * structural follow-up, not fixed here.
 */
export function pinsFromSelections(selections: Selections, directions: string[]): Record<string, string> {
  const pins: Record<string, string> = {};
  for (const dir of directions) {
    const d = selections[dir];
    if (!d) continue;
    for (const stage of ['asr', 'translation', 'tts'] as const) {
      const sel = d[stage];
      if (sel?.modelId && sel.variant && !(sel.modelId in pins)) pins[sel.modelId] = sel.variant;
    }
  }
  return pins;
}

