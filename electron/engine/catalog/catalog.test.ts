// @vitest-environment node
/**
 * The model catalog (ported from sidecar/tests/test_catalog.py): every card equals the Python catalog's
 * (catalog.json), and the facts the Python suite pins about the roster hold here too. Three Python tests need what
 * later tasks port and move with them: test_llm_vulkan_tier_ranks_above_cpu (planner, Task 5),
 * test_all_translate_backends_installed_names (accel, Task 6) and the backend half of
 * test_voice_required_families_is_the_single_source_of_truth (tts, Task 10); the addon-load half of
 * test_asr_graph_family_matches_native_arch runs in Task 11.
 */
import '../test/env';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import golden from '../test/golden/catalog.json';
import { SPEED_FAMILIES, appliedSpeed, honoursSpeed } from '../../../src/lib/local-inference/native/speechTiming';
import { GGML_TYPE_NAMES, readHeader } from '../ggufHeader';
import {
  ALL_PLATFORMS, GGUF_SOURCES, OFFLINE_RECORDING, RUNG_FALLBACK_DTYPES, STREAMING_FAMILIES, TRANSLATE_MODELS, TTS_TIERS,
  TTS_TIER_OVERRIDES, recordingFamily,
  NEEDS_A_VOICE_FAMILIES, VOICE_REQUIRED_FAMILIES, WEIGHT_CAPABLE_DTYPES, asrModel, asrModels, deployment, licenseDict, resolveTtsCard,
  MILMMT_LANGUAGES, generatedCard, llmTranslateRow, splitArtifact, tcRow, translateModel, translateModels, ttsGgufRow, ttsModel, ttsModels, voiceCapability,
  type ModelBase,
} from './index';
import { planConfig } from '../planner';
import { resolveStage } from '../../../src/lib/local-inference/selection/resolveStage';
import { nativeCandidates } from '../../../src/lib/local-inference/selection/candidates.native';
import type { NativeModelInfo } from '../../../src/lib/local-inference/native/nativeProtocol';
import { supportsCustomPrompt } from '../../../src/lib/local-inference/native/nativeCatalog';
import { MILMMT_LANG_NAME, STRATEGIES } from '../translate/strategies';
import { cardOverride, staticPresets, type GeneratedTtsRow } from './ttsOverrides';
import { TTS_GENERATED_ROWS } from './ttsGenerated';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const CACHE = path.join(os.homedir(), '.cache', 'sokuji-native-tests');
const allCards = (): ModelBase[] => [...asrModels(), ...translateModels(), ...ttsModels()];
const must = <T>(v: T | null): T => {
  if (v === null) throw new Error('missing card');
  return v;
};
const ctRank = (m: ModelBase) => Object.fromEntries(m.deployments.map((d) => [d.computeType, d.rank]));
const tiersOf = (m: ModelBase) => new Set(m.deployments.map((d) => d.tier));
const quantsOf = (m: ModelBase) => new Set(m.deployments.map((d) => d.computeType));

/** A card as the Python exporter wrote it: snake_case keys, nulls for None, lists for tuples. */
function snake(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snake);
  if (value instanceof Set) return [...value].map(snake);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), snake(v)]));
  }
  return value;
}

// Cards added after the Python sidecar was deleted: no golden case exists for them, so their own describe block
// below pins them instead. Every other card must still equal the golden the port was checked against.
const POST_PORT_ASR = [
  'cohere-transcribe-arabic-07-2026', 'granite-speech-5.0-470m-turboctc-nc', 'canary-1b', 'oruk-fourier-2b',
  'parakeet-ultra', 'orukeet', 'medasr',
  // transcribe.cpp 0.6.0
  'gigaam-v4-e2e-rnnt', 'gigaam-multilingual-v2-e2e-rnnt', 'nemotron-labs-unified-asr-0.6b',
] as const;
// Cohere Transcribe 2 (transcribe.cpp 0.6.0): added after the port too, but the large one is recommended, so the two are
// pinned by their own describe block rather than POST_PORT_ASR's "never recommended" one.
const COHERE_2_ASR = ['cohere-transcribe-2.0', 'cohere-transcribe-2.0-nano'] as const;
// Speech cards generated from audio.cpp's specs (batch 1); Task 13 of the batch-1 plan pins each of them.
const POST_PORT_TTS = [
  'm5-tts-voiceclone', 'm5-tts-customvoice', 'zonos3-mini', 'audio8-tts-realistic', 'audio8-tts-preview', 'lfm3-audio-2b',
  'cosyvoice3', 'ming3-tts-0.5b', 'fireredtts3-instruct', 'fireredtts3-base',
  // batch 2 (docs/superpowers/plans/2026-11-30-tts-batch2.md), pinned in 'batch-2 speech cards' below
  'kokoro-82m', 'plapre-3', 'voxmel-tts-0.6b', 'magpie-tts-357m', 'lfm2.5-audio-1.5b-jp', 'lfm2.5-audio-1.5b', 'chatterbox',
  'miotts-1.7b', 'dots-tts-soar', 'dots-tts-mf', 'vibevoice-1.5b', 'vibevoice-7b',
  // kept by the owner (card 71b1aa15)
  'glm-tts', 'kitten-tts-2', 'neutts-2e',
  // batch 3 (docs/superpowers/plans/2026-11-30-tts-batch3.md), pinned in 'batch-3 speech cards' below
  'kitten-tts-mini-0.8', 'inflect-micro-v2', 'piper-lessac-medium',
  'soprano-1.1-80m', 'tiny-voca-4.5m', 'gradium-phonon-31m',
  'sanotts-heart-nano', 'sanotts-heart', 'sanotts-amy', 'sanotts-hfc', 'sanotts-kristin', 'sanotts-vi', 'sanotts-id', 'sanotts-cs', 'sanotts-de', 'sanotts-es', 'sanotts-fr', 'sanotts-it', 'sanotts-pt', 'sanotts-ro', 'sanotts-ru', 'sanotts-tr', 'sanotts-ne', 'sanotts-hi',
  'sopro-v2-turbo', 'pocket-tts-small-18m', 'chatterbox-turbo',
  // batch 4 (docs/superpowers/plans/2026-12-02-tts-batch4.md), pinned in 'batch-4 speech cards' below
  'zipvoice-distill',
  'voxtral-4b-tts-2603',
  'breeze-tts-2',
  'fish-audio-s2-pro',
  // batch 5 (audio.cpp 0.9.9, 2026-12), pinned in 'batch-5 speech cards' below
  'chotu-tts-0.3', 'kale-tts-1-nano', 'gradium-phonon-40m', 'gradium-phonon-40m-ja', 'gradium-phonon-40m-ko',
  'gradium-phonon-40m-nl', 'gradium-phonon-40m-no', 'gradium-phonon-40m-sv', 'gradium-phonon-40m-it', 'gradium-phonon-40m-pl',
  'gradium-phonon-40m-fi', 'gradium-phonon-40m-fr', 'gradium-phonon-40m-ar', 'gradium-phonon-40m-hi', 'kale-tts-1-tiny',
  'gigaedge-tts', 'kitten-tts-2-mini', 'libra-tts', 'reverb-tts', 'qwen3-tts-0.6b-customvoice',
  'irodori-tts-v5-small', 'irodori-tts-v5-small-mf', 'longcat-audiodit2',
] as const;
const BATCH2_TTS = POST_PORT_TTS.slice(POST_PORT_TTS.indexOf('kokoro-82m'), POST_PORT_TTS.indexOf('kitten-tts-mini-0.8'));
const BATCH3_TTS = POST_PORT_TTS.slice(POST_PORT_TTS.indexOf('kitten-tts-mini-0.8'), POST_PORT_TTS.indexOf('zipvoice-distill'));
const BATCH4_TTS = POST_PORT_TTS.slice(POST_PORT_TTS.indexOf('zipvoice-distill'), POST_PORT_TTS.indexOf('chotu-tts-0.3'));
const BATCH5_TTS = POST_PORT_TTS.slice(POST_PORT_TTS.indexOf('chotu-tts-0.3'));
const BEFORE_BATCH2_TTS = POST_PORT_TTS.slice(0, POST_PORT_TTS.indexOf('kokoro-82m'));
// Translation cards added after the port, pinned in describe('translation cards').
const POST_PORT_TRANSLATE = [
  'hy-mt3-1.8b', 'hy-mt3-7b', 'index-translate-2b', 'index-translate-9b', 'lfm2-350m-enjp',
  'plamo3-translate-0.8b', 'plamo3-translate-2b', 'plamo3-translate-8b', 'milmmt-46-1b', 'milmmt-46-4b',
] as const;
const POST_PORT = new Set<string>([
  ...POST_PORT_ASR.map((id) => `asr:${id}`), ...COHERE_2_ASR.map((id) => `asr:${id}`), ...POST_PORT_TTS.map((id) => `tts:${id}`),
  ...POST_PORT_TRANSLATE.map((id) => `translate:${id}`),
]);
// Changes to translation cards since the port: the 1.8B Hunyuan cards render their template themselves (llama.cpp
// formats it as Hunyuan-VL, with no assistant turn); Hunyuan-MT3 sits before Hunyuan-MT2, moving the shipped Hunyuan
// cards two places down; and "recommended" moved from the two small Qwen cards to Hunyuan-MT2 1.8B and PLaMo 3
// Translate 0.8B (the owner's decision, 2026-12-09, on the bench in the 2026-12-09 design).
const TRANSLATE_SINCE_PORT: Readonly<Record<string, Record<string, unknown>>> = {
  'qwen2.5-0.5b': { recommended: false },
  'qwen3-0.6b': { recommended: false },
  'hy-mt2-1.8b': { prompt_family: 'hunyuan-1.8b', sort_order: 10, recommended: true },
  'hy-mt2-7b': { sort_order: 11 },
  'hy-mt15-1.8b': { prompt_family: 'hunyuan-1.8b', sort_order: 12 },
  'hy-mt15-7b': { sort_order: 13 },
};

const POCKET_IDS = ['pocket-tts-en', 'pocket-tts-de', 'pocket-tts-es', 'pocket-tts-it', 'pocket-tts-pt'] as const;
// Kyutai's prohibited-use notice, verbatim from the kyutai/pocket-tts model card.
const KYUTAI_NOTICE =
  'Use of our model must comply with all applicable laws and regulations and must not result in, involve, or facilitate any illegal, harmful, deceptive, fraudulent, or unauthorized activity. Prohibited uses include, without limitation, voice impersonation or cloning without explicit and lawful consent; misinformation, disinformation, or deception (including fake news, fraudulent calls, or presenting generated content as genuine recordings of real people or events); and the generation of unlawful, harmful, libelous, abusive, harassing, discriminatory, hateful, or privacy-invasive content. We disclaim all liability for any non-compliant use.';
const KYUTAI_LICENSE = {
  spdx: 'CC-BY-4.0', name: 'CC BY 4.0 with Kyutai use restrictions', url: 'https://huggingface.co/kyutai/pocket-tts',
  nonCommercial: false, requiresConsent: true, sourceRepo: 'kyutai/pocket-tts', attribution: 'Kyutai', notice: KYUTAI_NOTICE,
};

const POCKET_NEEDS_A_CLIP = new Set(['pocket-tts-de', 'pocket-tts-es', 'pocket-tts-it', 'pocket-tts-pt']);
// The owner's ruling on the streaming report (card 7e164bd7, "all as recommended"): these cards of streaming families
// speak whole sentences (task #199, design §5.6a). Soprano joined them on its measurement (streaming ledger, Task 19):
// one chunk per sentence, its first audio at the offline wall time.
const OFFLINE_CARDS = [
  'audio8-tts-preview', 'audio8-tts-realistic', 'index-tts2.5', 'kokoro-82m', 'm5-tts-voiceclone', 'plapre-3', 'soprano-1.1-80m',
  'supertonic-3', 'vibevoice-7b',
];
// The second deliberate change since the port (task #199, streaming design §5.2): a speech card streams exactly when
// its family's audio.cpp spec lists streaming, OmniVoice aside (its streaming path skips its own trim and fade).
const STREAMS_SINCE_PORT: Readonly<Record<string, boolean>> = {
  'moss-tts-nano': true, 'qwen3-tts-0.6b': true, 'qwen3-tts-1.7b': true, 'pocket-tts-en': true, 'pocket-tts-de': true,
  'pocket-tts-es': true, 'pocket-tts-it': true, 'pocket-tts-pt': true, 'irodori-tts-v4-small': true,
  'omnivoice-0.6b': false,
  // The third (owner, card 7e164bd7): these whole-sentence cards are switched back to offline.
  'index-tts2.5': false, 'supertonic-3': false,
};

// Task #213 (after the port): these golden cards load offline on a CPU deployment, since their streamed synthesis there
// starts later than their whole sentence; every other speech card streams on a CPU as on a GPU.
const CPU_OFFLINE_SINCE_PORT: ReadonlySet<string> = new Set([
  'qwen3-tts-0.6b', 'qwen3-tts-1.7b', 'voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small',
]);

describe('the catalog equals the Python catalog', () => {
  const byKind = { asr: asrModels(), translate: translateModels(), tts: ttsModels() } as const;
  it.each(golden.cases.map((c) => [`${c.kind}:${c.id}`, c] as const))('%s', (_label, c) => {
    const card = byKind[c.kind as keyof typeof byKind].find((m) => m.id === c.id);
    expect(card, c.id).toBeDefined();
    // The golden predates licences on ASR and translation cards; a card without one carries null, the default the
    // Python License field had too (TTS cases already list their licence, which this spread does not override).
    // It also predates pinned revisions and per-rung extra files on deployments, and the speech cards' default-rung
    // policy: every golden card has none of them.
    const golden = c.card as Record<string, unknown> & { deployments: Array<Record<string, unknown>> };
    const want = c.kind === 'tts' && c.id in STREAMS_SINCE_PORT ? { ...golden, streaming: STREAMS_SINCE_PORT[c.id] } : golden;
    expect(snake(card)).toEqual({
      license: null,
      ...(c.kind === 'tts' ? { pick_default_quant: false, cpu_streams: !CPU_OFFLINE_SINCE_PORT.has(c.id), speed: honoursSpeed((golden.family as string) ?? '') } : {}),
      ...want,
      // Owner decision 2026-11-30: Pocket TTS credits Kyutai in the name and asks for consent (the golden predates both).
      ...((POCKET_IDS as readonly string[]).includes(c.id) ? { name: `${want.name} · Kyutai`, license: snake(KYUTAI_LICENSE) } : {}),
      ...(c.kind === 'translate' ? TRANSLATE_SINCE_PORT[c.id] ?? {} : {}),
      // Owner decision 2026-12-08: Cohere Transcribe 2 took over Recommended from the first Cohere card.
      ...(c.id === 'cohere-transcribe-03-2026' ? { recommended: false } : {}),
      deployments: want.deployments.map((d) => ({ revision: null, extra_files: [], ...d })),
    });
    expect(c.split_artifact.map((s) => ({ artifact: s.artifact, result: splitArtifact(s.artifact) }))).toEqual(c.split_artifact);
    if (c.kind === 'tts') {
      const tts = card as ReturnType<typeof ttsModels>[number];
      // One deliberate change since the port (owner card 9e8c5593): Pocket's de/es/it/pt cards ship no built-in
      // voice and cannot speak without one, so they require a clip; the Python catalog said they did not.
      const fixed = POCKET_NEEDS_A_CLIP.has(c.id) ? { ...c.voice_capability, required: true } : c.voice_capability;
      expect(voiceCapability(tts)).toEqual(fixed);
      expect(licenseDict(tts)).toEqual((POCKET_IDS as readonly string[]).includes(c.id) ? KYUTAI_LICENSE : c.license_dict);
    }
  });

  it('exactly one ASR card is pinned to a Hugging Face revision: Oruk Fourier 2B, at the repository\'s latest commit', () => {
    const pinned = asrModels().filter((m) => m.deployments.some((d) => d.revision !== null));
    expect(pinned.map((m) => m.id)).toEqual(['oruk-fourier-2b']);
    expect(pinned[0].deployments.every((d) => d.revision === '78609f6900abefab0864699f9b8324f936ee6fac')).toBe(true);
    expect(asrModels().filter((m) => m.id !== 'oruk-fourier-2b').every((m) => m.deployments.every((d) => d.revision === null))).toBe(true);
  });

  it('tcRow puts an optional revision on every deployment of its card', () => {
    const row = (revision?: string) => tcRow('t', 'T', ['en'], 'o/r', 'b', 1, { Q8_0: 1, Q4_K_M: 1 }, { default: 'Q8_0', ...(revision ? { revision } : {}) });
    expect(row('78609f6900abefab0864699f9b8324f936ee6fac').deployments.every((d) => d.revision === '78609f6900abefab0864699f9b8324f936ee6fac')).toBe(true);
    expect(row().deployments.every((d) => d.revision === null)).toBe(true);
  });

  it('holds every card in the order asrModels/translateModels/ttsModels give them', () => {
    const order = golden.cases.map((c) => `${c.kind}:${c.id}`);
    const all = [...asrModels().map((m) => `asr:${m.id}`), ...translateModels().map((m) => `translate:${m.id}`), ...ttsModels().map((m) => `tts:${m.id}`)];
    expect(all.filter((k) => !POST_PORT.has(k))).toEqual(order);
  });

  it('every card is either in the golden or listed as added after the port', () => {
    const inGolden = new Set(golden.cases.map((c) => `${c.kind}:${c.id}`));
    const all = [...asrModels().map((m) => `asr:${m.id}`), ...translateModels().map((m) => `translate:${m.id}`), ...ttsModels().map((m) => `tts:${m.id}`)];
    // A post-port speech card is listed once its family is compiled in (the generator follows AUDIOCPP_MODELS).
    for (const k of all.filter((x) => !inGolden.has(x))) expect(POST_PORT.has(k), k).toBe(true);
    for (const id of POST_PORT_ASR) expect(all, id).toContain(`asr:${id}`);
  });
});

describe('a speech row from a third-party repo, pinned, with per-quant files', () => {
  const REV = 'fcfae9027c00a6f3f872c48a841cfeb77e2b5a1c';
  const row = ttsGgufRow('lfm3-like', 'LFM3-like', ['en', 'ja'], 'lfm3_audio', '', {
    q8_0: ['LFM3-Audio-2B-Q8_0.gguf', 1_846_236_704, [['mmproj-LFM3-Audio-2B-Q8_0.gguf', 337_862_080]]],
    f16: ['LFM3-Audio-2B-F16.gguf', 3_466_624_544, [['mmproj-LFM3-Audio-2B-F16.gguf', 570_846_400]]],
    q4_k_m: ['LFM3-Audio-2B-Q4_K_M.gguf', 1_099_626_016, [['mmproj-LFM3-Audio-2B-Q8_0.gguf', 337_862_080]]],
  }, { defaultQuant: 'q8_0', order: 50, repo: 'LiquidAI/LFM3-Audio-2B-GGUF', revision: REV, graphFamily: 'lfm3_audio', pickDefaultQuant: true });

  it('names the repo, the pinned revision and each rung its own extra files', () => {
    const byQuant = (q: string) => row.deployments.find((d) => d.computeType === q)!;
    expect(byQuant('q8_0').artifact).toBe('LiquidAI/LFM3-Audio-2B-GGUF/LFM3-Audio-2B-Q8_0.gguf');
    expect(row.deployments.every((d) => d.revision === REV)).toBe(true);
    expect(byQuant('q4_k_m').extraFiles).toEqual([['mmproj-LFM3-Audio-2B-Q8_0.gguf', 337_862_080]]);
    expect(byQuant('f16').extraFiles).toEqual([['mmproj-LFM3-Audio-2B-F16.gguf', 570_846_400]]);
    expect(row.deployments[0].computeType).toBe('q8_0');
  });

  it('counts the default rung with its extra files, and recommends the default', () => {
    expect(row.sizeBytes).toBe(1_846_236_704 + 337_862_080);
    expect(row.pickDefaultQuant).toBe(true);
    expect(row.graphFamily).toBe('lfm3_audio');
  });

  it('existing rows keep the audio.cpp mirror, no revision and no per-rung files', () => {
    const m = must(ttsModel('pocket-tts-en'));
    expect(m.deployments.every((d) => d.revision === null && d.extraFiles.length === 0)).toBe(true);
    expect(m.deployments[0].artifact.startsWith('audio-cpp/audio.cpp-gguf/')).toBe(true);
    expect(m.pickDefaultQuant).toBe(false);
  });
});

describe('a generated speech card (merge of the generator\'s data and its override)', () => {
  const row = (id: string, graphFamily: string, quants: GeneratedTtsRow['quants'], extra: Partial<GeneratedTtsRow> = {}): GeneratedTtsRow => ({
    id, graphFamily, languages: ['en', 'ja'], repo: 'audio-cpp/audio.cpp-gguf', revision: null, dir: 'D', quants,
    defaultQuant: Object.keys(quants)[0], order: 100, ...extra,
  });

  it("a checkpoint's own family, the audio.cpp graph, the override's voice needs", () => {
    const m = generatedCard(row('m5-tts-voiceclone', 'm5_tts', { f16: ['m5-f16.gguf', 1000, []], q8_0: ['m5-q8.gguf', 900, []] }));
    expect([m.family, m.graphFamily, m.pickDefaultQuant, m.clones, m.transcriptRequired]).toEqual(['m5_tts_voiceclone', 'm5_tts', true, true, true]);
    expect(voiceCapability(m)).toEqual({ builtin: 'none', custom: 'clip', required: true, transcriptRequired: true });
    expect(m.name).toBe('M5-TTS 50M (voice clone)');
  });

  it('named voices and a restricted licence', () => {
    const m = generatedCard(row('lfm3-audio-2b', 'lfm3_audio', { q8_0: ['L.gguf', 10, [['mmproj.gguf', 5]]] },
      { repo: 'LiquidAI/LFM3-Audio-2B-GGUF', revision: 'fcfae9027c00a6f3f872c48a841cfeb77e2b5a1c', dir: '' }));
    expect(voiceCapability(m)).toEqual({ builtin: 'named', custom: 'none', required: false });
    expect(must(licenseDict(m))).toMatchObject({ requiresConsent: true, nonCommercial: false, name: 'LFM Open License v1.0' });
    expect(m.deployments[0].artifact).toBe('LiquidAI/LFM3-Audio-2B-GGUF/L.gguf');
    expect(m.sizeBytes).toBe(15);
  });

  it('a sanoTTS voice loads with its language (the card passes it, the planner hands it to sk_tts_load)', () => {
    const m = generatedCard(row('sanotts-de', 'sanotts', { orig: ['de-f32.gguf', 100, [['config.json', 5]]] }, { repo: 'ampixa/sanoTTS', dir: 'gguf/de', languages: ['de'] }));
    expect(m.loadLanguage).toBe('de');
    expect(planConfig(m).ttsLanguage).toBe('de');
  });

  it('a row without an override is an error', () => {
    expect(() => generatedCard(row('nope', 'x', { q8_0: ['x.gguf', 1, []] }))).toThrow(/nope/);
  });
});

describe('batch-1 speech cards (audio.cpp 0.9.6)', () => {
  // id → [family, graph family, default quant, the default rung's exact download (GGUF + its own files), quants,
  //       language count, sample rate, tiers]. Sizes are the hub's, as the generator read them.
  const ROWS: Record<string, readonly [string, string, string, number, readonly string[], number, number, readonly string[]]> = {
    'm5-tts-voiceclone': ['m5_tts_voiceclone', 'm5_tts', 'f16', 999954592, ['f16', 'q8_0'], 7, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'm5-tts-customvoice': ['m5_tts_customvoice', 'm5_tts', 'f16', 999955584, ['f16', 'q8_0'], 7, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'zonos3-mini': ['zonos3', 'zonos3', 'q4_0', 1160861792, ['q4_0'], 9, 44100, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'audio8-tts-realistic': ['audio8_tts', 'audio8_tts', 'q8_0', 1429460800, ['q8_0', 'bf16'], 11, 44100, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'audio8-tts-preview': ['audio8_tts', 'audio8_tts', 'q8_0', 1429545312, ['q8_0'], 11, 44100, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'lfm3-audio-2b': ['lfm3_audio', 'lfm3_audio', 'q8_0', 2184098784, ['q8_0', 'f16', 'bf16', 'q4_k_m', 'q4_0'], 18, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'cosyvoice3': ['cosyvoice3', 'cosyvoice3', 'q8_0', 2257658336, ['q8_0', 'f32'], 10, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'ming3-tts-0.5b': ['ming3_tts', 'ming3_tts', 'bf16', 2998284288, ['bf16', 'q8_0'], 7, 44100, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'fireredtts3-instruct': ['fireredtts3_instruct', 'fireredtts3', 'q8_0', 4149194336, ['q8_0', 'orig'], 24, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'fireredtts3-base': ['fireredtts3_base', 'fireredtts3', 'q8_0', 4180336192, ['q8_0', 'orig'], 24, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
  };

  it.each(BEFORE_BATCH2_TTS.map((id) => [id] as const))('%s', (id) => {
    const [family, graphFamily, defaultQuant, size, quants, nLangs, rate, tiers] = ROWS[id];
    const m = must(ttsModel(id));
    expect([m.family, m.graphFamily, m.sampleRate, m.pickDefaultQuant]).toEqual([family, graphFamily, rate, true]);
    expect(m.deployments.find((d) => d.rank === 2)?.computeType).toBe(defaultQuant);
    expect(m.sizeBytes).toBe(size);
    expect([...new Set(m.deployments.map((d) => d.computeType))]).toEqual(quants);
    expect(m.languages.length).toBe(nLangs);
    expect(m.languages).not.toContain('auto');
    expect([...new Set(m.deployments.map((d) => d.tier))]).toEqual(tiers);
  });

  it('only LFM3-Audio carries a licence, and it asks for consent', () => {
    for (const id of BEFORE_BATCH2_TTS) {
      const lic = licenseDict(must(ttsModel(id)));
      if (id === 'lfm3-audio-2b') expect(must(lic)).toMatchObject({ requiresConsent: true, nonCommercial: false, spdx: 'LicenseRef-LFM-Open-License-v1.0' });
      else expect(lic, id).toBeNull();
    }
  });

  it('LFM3-Audio comes from the pinned revision, every rung with its mmproj', () => {
    const m = must(ttsModel('lfm3-audio-2b'));
    for (const d of m.deployments) {
      expect(d.revision, d.computeType).toBe('fcfae9027c00a6f3f872c48a841cfeb77e2b5a1c');
      expect(d.extraFiles.map(([n]) => n.startsWith('mmproj-LFM3-Audio-2B-')), d.computeType).toEqual([true]);
    }
    // The q4 rungs load the Q8_0 mmproj (no q4 mmproj at the pinned revision).
    for (const q of ['q4_k_m', 'q4_0']) expect(m.deployments.find((d) => d.computeType === q)!.extraFiles).toEqual([['mmproj-LFM3-Audio-2B-Q8_0.gguf', 337862080]]);
  });

  it('ZONOS3 Mini loads its codec and speaker encoder beside the backbone', () => {
    const d = must(ttsModel('zonos3-mini')).deployments[0];
    expect(d.artifact).toBe('Zyphra/ZONOS3-Mini/gguf/backbone-ptq.gguf');
    expect(d.extraFiles).toEqual([['zac-keep2.gguf', 452325440], ['spk-encoder.gguf', 45385728]]);
  });

  it('voice capability', () => {
    const cap = (id: string) => voiceCapability(must(ttsModel(id)));
    for (const id of ['cosyvoice3', 'fireredtts3-base', 'fireredtts3-instruct']) expect(cap(id), id).toEqual({ builtin: 'none', custom: 'clip', required: true });
    expect(cap('m5-tts-voiceclone')).toEqual({ builtin: 'none', custom: 'clip', required: true, transcriptRequired: true });
    for (const id of ['audio8-tts-realistic', 'audio8-tts-preview']) expect(cap(id), id).toEqual({ builtin: 'none', custom: 'clip', required: false, transcriptRequired: true });
    expect(cap('zonos3-mini')).toEqual({ builtin: 'none', custom: 'clip', required: false });
    for (const id of ['lfm3-audio-2b', 'm5-tts-customvoice']) expect(cap(id), id).toEqual({ builtin: 'named', custom: 'none', required: false });
    expect(cap('ming3-tts-0.5b')).toEqual({ builtin: 'named', custom: 'clip', required: false });
  });
});

describe('Cohere Transcribe 2 (transcribe.cpp 0.6.0)', () => {
  const COHERE_LANGS = ['en', 'de', 'fr', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'ar', 'vi', 'zh', 'ja', 'ko'];
  // id → [name, repo, file base, the Q4_K_M default's exact HF size, recommended, sort order]
  const ROWS: Record<(typeof COHERE_2_ASR)[number], readonly [string, string, string, number, boolean, number]> = {
    'cohere-transcribe-2.0': ['Cohere Transcribe 2', 'handy-computer/cohere-transcribe-2.0-gguf', 'cohere-transcribe-2.0', 1_404_711_296, true, 5],
    'cohere-transcribe-2.0-nano': ['Cohere Transcribe 2 Nano', 'handy-computer/cohere-transcribe-2.0-nano-gguf', 'cohere-transcribe-2.0-nano', 334_728_224, false, 15],
  };

  it.each(COHERE_2_ASR)('%s: its repo, graph, languages, ladder and default', (id) => {
    const [name, repo, base, size, recommended, order] = ROWS[id];
    const m = must(asrModel(id));
    expect(m.name).toBe(name);
    expect(m.languages).toEqual(COHERE_LANGS);
    expect(m.graphFamily).toBe('cohere_v2');
    expect(m.license).toBeNull();
    expect(m.recommended).toBe(recommended);
    expect(m.sortOrder).toBe(order);
    expect(m.sizeBytes).toBe(size);
    const d = m.deployments[0];
    expect([d.backend, d.computeType, d.rank, d.artifact, d.estBytes]).toEqual(['native_asr', 'q4_k_m', 2.0, `${repo}/${base}-Q4_K_M.gguf`, size]);
    expect(ctRank(m)).toEqual({ q4_k_m: 2.0, f16: 0.5, q8_0: 1.0, q6_k: 1.0, q5_k_m: 0.5 });
    expect(tiersOf(m)).toEqual(new Set(['gpu-vulkan', 'gpu-metal', 'cpu']));
  });

  it("every rung's exact Hub size", () => {
    const sizes = (id: string) => Object.fromEntries(must(asrModel(id)).deployments.filter((d) => d.tier === 'cpu').map((d) => [d.computeType, d.estBytes]));
    expect(sizes('cohere-transcribe-2.0')).toEqual({ q4_k_m: 1_404_711_296, f16: 4_343_263_616, q8_0: 2_352_361_856, q6_k: 1_838_045_568, q5_k_m: 1_660_023_168 });
    expect(sizes('cohere-transcribe-2.0-nano')).toEqual({ q4_k_m: 334_728_224, f16: 941_902_880, q8_0: 527_797_280, q6_k: 420_820_000, q5_k_m: 385_788_960 });
  });

  // How the app picks a session's recognizer (renderer `resolveStage` over `nativeCandidates`), over the real roster
  // shaped as the engine sends it: a chosen model that is downloaded and hears the language is kept; otherwise the
  // best downloaded one that hears it, Recommended first, then sort order.
  const roster = (): Record<string, NativeModelInfo> => Object.fromEntries(asrModels().map((m) => [m.id, {
    id: m.id, name: m.name, kind: 'asr', languages: [...m.languages], recommended: m.recommended, order: m.sortOrder,
    repo: m.deployments[0].artifact, sizeBytes: m.sizeBytes, tiers: [{ tier: 'cpu', backend: 'native_asr', available: true }],
  } as unknown as NativeModelInfo]));
  const pick = (direction: string, chosen: string, downloaded: string[]) => resolveStage(direction, 'asr',
    { [direction]: { asr: { modelId: chosen }, translation: { modelId: '' }, tts: { modelId: '' } } },
    nativeCandidates({ catalog: roster(), statuses: Object.fromEntries(downloaded.map((id) => [id, 'ready' as const])) })).resolved;

  it("a user who chose today's Cohere card keeps it, whatever else is downloaded", () => {
    const all = ['cohere-transcribe-03-2026', 'qwen3-asr-1.7b', 'cohere-transcribe-2.0'];
    expect(pick('ja→en', 'cohere-transcribe-03-2026', all)).toMatchObject({ modelId: 'cohere-transcribe-03-2026', source: 'explicit' });
  });

  // Auto takes the downloaded Recommended card before an unbadged one, so today's Cohere card, no longer Recommended,
  // gives way to any downloaded Recommended card that hears the language (owner, 2026-12-08).
  it("on Auto, today's Cohere card is used only when no downloaded Recommended card hears the language", () => {
    expect(pick('ja→en', '', ['cohere-transcribe-03-2026'])).toMatchObject({ modelId: 'cohere-transcribe-03-2026', source: 'auto' });
    expect(pick('ja→en', '', ['cohere-transcribe-03-2026', 'qwen3-asr-1.7b'])).toMatchObject({ modelId: 'qwen3-asr-1.7b', source: 'auto' });
    expect(pick('ja→en', '', ['cohere-transcribe-03-2026', 'qwen3-asr-1.7b', 'cohere-transcribe-2.0'])).toMatchObject({ modelId: 'cohere-transcribe-2.0', source: 'auto' });
  });

  it('a model that cannot hear the new language gives way to the best downloaded one: Cohere Transcribe 2 when it is there', () => {
    const all = ['sense-voice', 'cohere-transcribe-03-2026', 'cohere-transcribe-2.0-nano', 'cohere-transcribe-2.0'];
    expect(pick('de→en', 'sense-voice', all)).toMatchObject({ modelId: 'cohere-transcribe-2.0', source: 'auto' });
    expect(pick('de→en', 'sense-voice', all.slice(0, 3))).toMatchObject({ modelId: 'cohere-transcribe-03-2026', source: 'auto' });
    expect(pick('de→en', 'sense-voice', ['sense-voice'])).toBeNull();
  });
});

describe('ASR cards added after the port (transcribe.cpp 0.5.1)', () => {
  const NC_4 = { name: 'Creative Commons Attribution-NonCommercial 4.0 International', url: 'https://creativecommons.org/licenses/by-nc/4.0/' };
  // id → [repo, file base, arch, default quant, the default's exact HF size]
  const ROWS: Record<(typeof POST_PORT_ASR)[number], readonly [string, string, string, string, number]> = {
    'cohere-transcribe-arabic-07-2026': ['handy-computer/cohere-transcribe-arabic-07-2026-gguf', 'cohere-transcribe-arabic-07-2026', 'cohere_asr', 'q4_k_m', 1_558_162_848],
    'granite-speech-5.0-470m-turboctc-nc': ['handy-computer/granite-speech-5.0-470m-turboctc-nc-gguf', 'granite-speech-5.0-470m-turboctc-nc', 'granite_speech5_ctc', 'q8_0', 505_885_856],
    'canary-1b': ['handy-computer/canary-1b-gguf', 'canary-1b', 'canary', 'q4_k_m', 729_686_912],
    'oruk-fourier-2b': ['oruk/oruk-fourier-2b', 'Fourier-2B', 'qwen3_asr', 'q8_0', 2_185_030_848],
    'parakeet-ultra': ['handy-computer/parakeet-ultra-gguf', 'parakeet-ultra', 'parakeet', 'q8_0', 740_363_168],
    'orukeet': ['handy-computer/orukeet-gguf', 'orukeet', 'parakeet', 'q8_0', 739_508_704],
    'medasr': ['handy-computer/medasr-gguf', 'medasr', 'medasr', 'q8_0', 127_712_448],
    'gigaam-v4-e2e-rnnt': ['handy-computer/gigaam-v4-e2e-rnnt-gguf', 'gigaam-v4-e2e-rnnt', 'gigaam', 'q8_0', 255_076_352],
    'gigaam-multilingual-v2-e2e-rnnt': ['handy-computer/gigaam-multilingual-v2-e2e-rnnt-gguf', 'gigaam-multilingual-v2-e2e-rnnt', 'gigaam', 'q8_0', 827_548_800],
    'nemotron-labs-unified-asr-0.6b': ['handy-computer/nemotron-labs-unified-asr-0.6b-gguf', 'nemotron-labs-unified-asr-0.6b', 'parakeet', 'q8_0', 740_361_088],
  };

  it.each(POST_PORT_ASR)('%s: its repo, graph, default quant and size; never recommended', (id) => {
    const m = must(asrModel(id));
    const [repo, fileBase, arch, def, size] = ROWS[id];
    expect(m.graphFamily).toBe(arch);
    expect(m.recommended).toBe(false);
    expect(m.sizeBytes).toBe(size);
    expect(m.deployments[0].computeType).toBe(def);
    expect(m.deployments[0].estBytes).toBe(size);
    expect(m.deployments[0].artifact).toBe(`${repo}/${fileBase}-${def.toUpperCase()}.gguf`);
    expect(tiersOf(m)).toEqual(new Set(['gpu-vulkan', 'gpu-metal', 'cpu']));
  });

  it('the three non-commercial cards and MedASR ask for consent; the rest carry no licence', () => {
    expect(licenseDict(must(asrModel('canary-1b')))).toEqual({
      spdx: 'CC-BY-NC-4.0', ...NC_4, nonCommercial: true, requiresConsent: true, sourceRepo: 'nvidia/canary-1b', attribution: 'NVIDIA',
    });
    expect(licenseDict(must(asrModel('oruk-fourier-2b')))).toEqual({
      spdx: 'CC-BY-NC-4.0', ...NC_4, nonCommercial: true, requiresConsent: true, sourceRepo: 'oruk/oruk-fourier-2b', attribution: 'Oruk AI',
    });
    expect(licenseDict(must(asrModel('granite-speech-5.0-470m-turboctc-nc')))).toEqual({
      spdx: 'CC-BY-NC-SA-4.0',
      name: 'Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International',
      url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
      nonCommercial: true, requiresConsent: true,
      sourceRepo: 'ibm-granite/granite-speech-5.0-470m-turboctc-nc', attribution: 'IBM Granite',
    });
    // Google's Health AI Developer Foundations terms permit commercial use with use restrictions: it gates, but the
    // modal must not call it non-commercial.
    const med = must(licenseDict(must(asrModel('medasr'))));
    expect(med.spdx).toBe('LicenseRef-Health-AI-Developer-Foundations');
    expect(med.url).toBe('https://developers.google.com/health-ai-developer-foundations/terms');
    expect([med.nonCommercial, med.requiresConsent, med.sourceRepo]).toEqual([false, true, 'google/medasr']);
    for (const id of ['cohere-transcribe-arabic-07-2026', 'parakeet-ultra', 'orukeet', 'qwen3-asr-1.7b', 'granite-speech-5.0-470m-turboctc']) {
      expect(licenseDict(must(asrModel(id))), id).toBeNull();
    }
  });

  it('the Arabic and European cards list the languages their catalog entries name', () => {
    expect(must(asrModel('cohere-transcribe-arabic-07-2026')).languages).toEqual(['ar', 'en']);
    for (const id of ['parakeet-ultra', 'orukeet']) {
      const langs = must(asrModel(id)).languages;
      expect(langs, id).toHaveLength(25);
      expect([...langs].sort(), id).toEqual([...must(asrModel('parakeet-tdt-0.6b-v3')).languages].sort());
    }
    for (const id of ['granite-speech-5.0-470m-turboctc-nc', 'oruk-fourier-2b', 'medasr']) expect(must(asrModel(id)).languages, id).toEqual(['en']);
    expect(must(asrModel('canary-1b')).languages).toEqual(['en', 'de', 'es', 'fr']);
  });

  it('Oruk Fourier is a single-quant card; the handy cards carry the full ladder', () => {
    expect(quantsOf(must(asrModel('oruk-fourier-2b')))).toEqual(new Set(['q8_0']));
    for (const id of POST_PORT_ASR.filter((x) => x !== 'oruk-fourier-2b')) {
      expect(quantsOf(must(asrModel(id))), id).toEqual(new Set(['f16', 'q8_0', 'q6_k', 'q5_k_m', 'q4_k_m']));
    }
  });
});

describe('ASR cards', () => {
  it('have deployments and languages, on the native ASR backends and the three tiers', () => {
    for (const m of asrModels()) {
      expect(m.deployments.length, m.id).toBeGreaterThan(0);
      expect(m.languages.length, m.id).toBeGreaterThan(0);
      for (const d of m.deployments) {
        expect(['native_asr', 'native_asr_stream']).toContain(d.backend);
        expect(['gpu-vulkan', 'gpu-metal', 'cpu']).toContain(d.tier);
      }
    }
  });

  it('the system has a CPU floor', () => {
    expect(asrModels().some((m) => m.deployments.some((d) => d.tier === 'cpu'))).toBe(true);
  });

  it('ids are unique', () => {
    const ids = asrModels().map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('looks up a known id and answers null for an unknown one', () => {
    expect(must(asrModel('sense-voice')).name).toBe('SenseVoice');
    expect(asrModel('does-not-exist')).toBeNull();
  });

  it('language fixtures never silently regress', () => {
    expect(must(asrModel('sense-voice')).languages).toEqual(['zh', 'en', 'ja', 'ko', 'yue']);
    expect(must(asrModel('whisper-large-v3')).languages).toEqual(['multi']);
  });

  it('every row is a native ASR GGUF from handy-computer, except Oruk Fourier from its author\'s repo', () => {
    for (const m of asrModels()) {
      for (const d of m.deployments) {
        expect(['native_asr', 'native_asr_stream']).toContain(d.backend);
        const [repo, fname] = splitArtifact(d.artifact);
        const owner = m.id === 'oruk-fourier-2b' ? 'oruk/' : 'handy-computer/';
        expect(repo.startsWith(owner) && (fname ?? '').endsWith('.gguf'), d.artifact).toBe(true);
      }
    }
  });

  it('sense-voice: q8_0 default first, the full ladder after it', () => {
    const m = must(asrModel('sense-voice'));
    expect(m.recommended).toBe(false);
    expect(m.sortOrder).toBe(130);
    expect(m.deployments[0].computeType).toBe('q8_0');
    expect(m.deployments[0].rank).toBe(2.0);
    expect(m.deployments[0].artifact).toBe('handy-computer/SenseVoiceSmall-gguf/SenseVoiceSmall-Q8_0.gguf');
    expect(ctRank(m)).toEqual({ q8_0: 2.0, f16: 0.5, q6_k: 1.0, q5_k_m: 0.5, q4_k_m: 1.0 });
  });

  it('granite language fixtures', () => {
    expect(must(asrModel('granite-speech-4.1-2b')).languages).toEqual(['en', 'fr', 'de', 'es', 'pt', 'ja']);
    expect(must(asrModel('granite-speech-4.1-2b-plus')).languages).toEqual(['en', 'fr', 'de', 'es', 'pt']);
  });

  it('qwen3-asr-1.7b', () => {
    const m = must(asrModel('qwen3-asr-1.7b'));
    expect(m.languages).toEqual(['zh', 'en', 'ja', 'ko', 'yue', 'ar', 'de', 'es', 'fr', 'it', 'pt', 'ru', 'th', 'vi', 'hi', 'id']);
    expect(m.recommended).toBe(true);
    expect(m.sortOrder).toBe(40);
    const d = m.deployments[0];
    expect([d.backend, d.tier, d.computeType, d.artifact]).toEqual(['native_asr', 'gpu-vulkan', 'q4_k_m', 'handy-computer/Qwen3-ASR-1.7B-gguf/Qwen3-ASR-1.7B-Q4_K_M.gguf']);
  });

  it('granite speech 5.0 TurboCTC (its -nc sibling is a separate, licence-gated card)', () => {
    const m = must(asrModel('granite-speech-5.0-470m-turboctc'));
    expect(m.name).toBe('Granite Speech 5.0 TurboCTC (470M)');
    expect(m.languages).toEqual(['en']);
    expect(m.recommended).toBe(false);
    expect(m.sortOrder).toBe(22);
    expect(m.graphFamily).toBe('granite_speech5_ctc');
    expect(m.sizeBytes).toBe(505606496);
    const d = m.deployments[0];
    expect([d.backend, d.computeType, d.artifact]).toEqual(['native_asr', 'q8_0', 'handy-computer/granite-speech-5.0-470m-turboctc-gguf/granite-speech-5.0-470m-turboctc-Q8_0.gguf']);
    expect(m.license).toBeNull();
  });

  it('cohere transcribe', () => {
    const m = must(asrModel('cohere-transcribe-03-2026'));
    expect(m.name).toBe('Cohere Transcribe');
    expect(m.languages).toEqual(['en', 'de', 'fr', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'ar', 'vi', 'zh', 'ja', 'ko']);
    expect(m.recommended).toBe(false);             // Cohere Transcribe 2 took it over (owner, 2026-12-08)
    expect(m.sortOrder).toBe(10);
    expect(m.deployments[0].computeType).toBe('q4_k_m');
    expect(m.deployments[0].rank).toBe(2.0);
    expect(m.deployments[0].artifact).toBe('handy-computer/cohere-transcribe-03-2026-gguf/cohere-transcribe-03-2026-Q4_K_M.gguf');
    expect(ctRank(m)).toEqual({ q4_k_m: 2.0, f16: 0.5, q8_0: 1.0, q6_k: 1.0, q5_k_m: 0.5 });
    expect(m.sizeBytes).toBe(1558162944);
  });

  it('the roster is WER-ranked', () => {
    const ids = asrModels().map((m) => m.id);
    expect(ids[0]).toBe('cohere-transcribe-2.0');
    expect(ids).toHaveLength(67 + POST_PORT_ASR.length + COHERE_2_ASR.length);
    const orders = asrModels().map((m) => m.sortOrder);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(asrModels().filter((m) => m.recommended)).toHaveLength(7);
  });

  it('parakeet primeline', () => {
    const m = must(asrModel('parakeet-primeline'));
    expect(m.name).toBe('Parakeet Primeline (de)');
    expect(m.languages).toEqual(must(asrModel('parakeet-tdt-0.6b-v3')).languages);
    expect(m.recommended).toBe(false);
    expect(m.sortOrder).toBe(81);
    expect(m.deployments[0].backend).toBe('native_asr');
    expect(m.deployments[0].computeType).toBe('q8_0');
    expect(m.deployments[0].artifact).toBe('handy-computer/parakeet-primeline-gguf/parakeet-primeline-Q8_0.gguf');
    expect(m.sizeBytes).toBe(739508640);
  });

  it('moss transcribe diarize', () => {
    const m = must(asrModel('moss-transcribe-diarize'));
    expect(m.name).toBe('MOSS Transcribe (0.9B)');
    expect(m.languages).toEqual(['en', 'zh']);
    expect(m.recommended).toBe(false);
    expect(m.sortOrder).toBe(85);
    expect(m.deployments[0].backend).toBe('native_asr');
    expect(m.deployments[0].computeType).toBe('q8_0');
    expect(m.deployments[0].artifact).toBe('handy-computer/moss-transcribe-diarize-gguf/MOSS-Transcribe-Diarize-Q8_0.gguf');
    expect(m.sizeBytes).toBe(986899616);
    expect(ctRank(m)).toEqual({ q8_0: 2.0, f16: 0.5, q6_k: 1.0, q5_k_m: 0.5, q4_k_m: 1.0 });
  });

  it('multitalker parakeet streaming: the root GGUF, not the bundle one', () => {
    const m = must(asrModel('multitalker-parakeet-streaming-0.6b-v1'));
    expect(m.name).toBe('Parakeet Multitalker Streaming 0.6B (en)');
    expect(m.languages).toEqual(['en']);
    expect(m.recommended).toBe(false);
    expect(m.sortOrder).toBe(114);
    const d = m.deployments[0];
    expect(d.backend).toBe('native_asr_stream');
    expect(d.computeType).toBe('q8_0');
    expect(d.artifact).toBe('handy-computer/multitalker-parakeet-streaming-0.6b-v1-gguf/multitalker-parakeet-streaming-0.6b-v1-Q8_0.gguf');
    expect(m.sizeBytes).toBe(734123712);
  });

  it("whisper-large-v3-turbo's sizes match the 2026-07-21 re-upload", () => {
    const m = must(asrModel('whisper-large-v3-turbo'));
    expect(Object.fromEntries(m.deployments.map((d) => [d.computeType, d.estBytes]))).toEqual({
      q8_0: 886381760, f16: 1625935520, q6_k: 692536928, q5_k_m: 619628128, q4_k_m: 536069728,
    });
    expect(m.sizeBytes).toBe(886381760);
  });

  it('voxtral realtime: the streaming twin', () => {
    const m = must(asrModel('voxtral-mini-4b-realtime'));
    expect(m.name).toBe('Voxtral Mini 4B Realtime');
    expect(m.languages).toEqual(['en', 'fr', 'es', 'de', 'ru', 'zh', 'ja', 'it', 'pt', 'nl', 'ar', 'hi', 'ko']);
    expect(m.recommended).toBe(true);
    expect(m.sortOrder).toBe(100);
    const d = m.deployments[0];
    expect([d.backend, d.tier, d.computeType, d.artifact]).toEqual(['native_asr_stream', 'gpu-vulkan', 'q4_k_m', 'handy-computer/Voxtral-Mini-4B-Realtime-2602-gguf/Voxtral-Mini-4B-Realtime-2602-Q4_K_M.gguf']);
  });

  it('fun-asr-mlt-nano: q6_k default', () => {
    const m = must(asrModel('fun-asr-mlt-nano'));
    expect(m.name).toBe('Fun-ASR MLT Nano');
    expect(m.recommended).toBe(true);
    expect(m.languages).toHaveLength(31);
    expect(m.languages.slice(0, 6)).toEqual(['zh', 'en', 'yue', 'ja', 'ko', 'vi']);
    expect(m.deployments[0].computeType).toBe('q6_k');
    expect(m.deployments[0].rank).toBe(2.0);
    expect(m.deployments[0].artifact).toBe('handy-computer/Fun-ASR-MLT-Nano-2512-gguf/Fun-ASR-MLT-Nano-2512-Q6_K.gguf');
    expect(quantsOf(m)).toEqual(new Set(['q6_k', 'f16', 'q8_0', 'q5_k_m', 'q4_k_m']));
  });
});

const TTS_CARD_IDS = ['moss-tts-nano', 'supertonic-3', 'qwen3-tts-0.6b', 'qwen3-tts-1.7b', 'omnivoice-0.6b', 'pocket-tts-en', 'pocket-tts-de', 'pocket-tts-es',
  'pocket-tts-it', 'pocket-tts-pt', 'voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small', 'index-tts2.5'];
const NEW_2026_09_03_TTS_CARD_IDS = ['voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small', 'index-tts2.5'];
const EVERY_TIER = new Set(['cpu', 'gpu-vulkan', 'gpu-metal']);

describe('batch-2 speech cards (audio.cpp 0.9.6)', () => {
  // id → [family, graph family, default quant, the default rung's exact download (its files and the card's companions),
  //       quants, language count, sample rate, tiers]. Sizes are the hub's at the pinned revisions.
  const ROWS: Record<string, readonly [string, string, string, number, readonly string[], number, number, readonly string[]]> = {
    'kokoro-82m': ['kokoro_tts', 'kokoro_tts', 'q8_0', 189550976, ['q8_0', 'bf16'], 7, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'plapre-3': ['plapre', 'plapre', 'bf16', 1145069888, ['bf16', 'f32'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'voxmel-tts-0.6b': ['voxmel_tts', 'voxmel_tts', 'f16', 1446350400, ['f16', 'q8_0'], 2, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'magpie-tts-357m': ['magpie_tts', 'magpie_tts', 'q8_0', 1562142912, ['q8_0', 'orig'], 11, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'lfm2.5-audio-1.5b-jp': ['lfm2_audio_ja', 'lfm2_audio', 'q8_0', 1820023680, ['q8_0', 'f16', 'f32', 'q4_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'lfm2.5-audio-1.5b': ['lfm2_audio_en', 'lfm2_audio', 'q8_0', 1822397120, ['q8_0', 'f16', 'q4_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'chatterbox': ['chatterbox', 'chatterbox', 'q8_0', 2088399204, ['q8_0', 'f16'], 19, 24000, ['gpu-vulkan', 'cpu']],
    'miotts-1.7b': ['miotts', 'miotts', 'q8_0', 2496400928, ['q8_0', 'bf16', 'orig'], 2, 44100, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'dots-tts-soar': ['dots_tts_soar', 'dots_tts', 'q8_0', 2962751232, ['q8_0', 'bf16'], 24, 48000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'dots-tts-mf': ['dots_tts_mf', 'dots_tts', 'q8_0', 2965377472, ['q8_0', 'bf16'], 24, 48000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'vibevoice-1.5b': ['vibevoice', 'vibevoice', 'q8_0', 3224706114, ['q8_0', 'bf16'], 2, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // GPU only (owner, card f2231f4c): 0.13x real time on BigBlack's CPU for a 10.6 GB download.
    'vibevoice-7b': ['vibevoice_7b', 'vibevoice', 'q8_0', 10581659618, ['q8_0'], 2, 24000, ['gpu-vulkan', 'gpu-metal']],
    'glm-tts': ['glm_tts', 'glm_tts', 'q8_0', 5143764640, ['q8_0'], 2, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'kitten-tts-2': ['kitten_tts2', 'kitten_tts2', 'q8_0', 3343404128, ['q8_0', 'q4_0'], 16, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'neutts-2e': ['neutts', 'neutts', 'orig', 3016181288, ['orig'], 1, 24000, ['gpu-metal', 'cpu']],
  };

  it.each(BATCH2_TTS.map((id) => [id] as const))('%s', (id) => {
    const [family, graphFamily, defaultQuant, size, quants, nLangs, rate, tiers] = ROWS[id];
    const m = must(ttsModel(id));
    expect([m.family, m.graphFamily, m.sampleRate, m.pickDefaultQuant]).toEqual([family, graphFamily, rate, true]);
    expect(m.deployments.find((d) => d.rank === 2)?.computeType).toBe(defaultQuant);
    expect(m.sizeBytes).toBe(size);
    expect([...new Set(m.deployments.map((d) => d.computeType))]).toEqual(quants);
    expect(m.languages.length).toBe(nLangs);
    expect([...new Set(m.deployments.map((d) => d.tier))]).toEqual(tiers);
  });

  it('every rung on audio.cpp-gguf or VibeVoice-7B is pinned to the commit main was at; LFM2.5 to the spec\'s pins', () => {
    const pin: Record<string, string> = {
      'audio-cpp/audio.cpp-gguf': '260c7cdefe0c7508190235869deae079782dd5e4',
      'audio-cpp/VibeVoice-7B-GGUF': '4bad716c078324abfaf3cc35c4774e6a16877694',
      'LiquidAI/LFM2.5-Audio-1.5B-GGUF': '7d525f883a077e20afb782f2ff618edcae0e39e4',
      'LiquidAI/LFM2.5-Audio-1.5B-JP-GGUF': '64b96718b341dbd5650f9e85627cecdcbd4ac61b',
      'mirek190/audio.cpp': '94bbade143c5f62c0c842ef5b2119f7880fa9ee4',
    };
    for (const id of BATCH2_TTS) {
      for (const d of must(ttsModel(id)).deployments) {
        const repo = d.artifact.split('/').slice(0, 2).join('/');
        expect(d.revision, `${id} ${d.computeType}`).toBe(pin[repo]);
      }
    }
  });

  it('LFM2.5, Kitten TTS 2 and NeuTTS carry a licence that asks for consent; the rest none', () => {
    const spdx: Record<string, string> = {
      'lfm2.5-audio-1.5b': 'LicenseRef-LFM-Open-License-v1.0', 'lfm2.5-audio-1.5b-jp': 'LicenseRef-LFM-Open-License-v1.0',
      'kitten-tts-2': 'LicenseRef-Stellon-Labs-Community-License', 'neutts-2e': 'LicenseRef-NeuTTS-Open-License-v1.0',
    };
    for (const id of BATCH2_TTS) {
      const lic = licenseDict(must(ttsModel(id)));
      if (spdx[id]) expect(must(lic), id).toMatchObject({ requiresConsent: true, nonCommercial: false, spdx: spdx[id] });
      else expect(lic, id).toBeNull();
    }
  });

  it('Kitten TTS 2 shows "Powered by KittenML" where users see it, as its licence asks (section 4a)', () => {
    expect(must(ttsModel('kitten-tts-2')).name).toContain('Powered by KittenML');
  });

  it('GLM-TTS downloads its one file from the folder with spaces in the mirror repo', () => {
    expect(must(ttsModel('glm-tts')).deployments[0].artifact).toBe('mirek190/audio.cpp/Text to audio (TTS)/GLM-TTS_Q8.gguf');
  });

  it('LFM2.5 rungs bring their mmproj, vocoder and tokenizer; MioTTS brings MioCodec from its sibling folder', () => {
    for (const id of ['lfm2.5-audio-1.5b', 'lfm2.5-audio-1.5b-jp']) {
      for (const d of must(ttsModel(id)).deployments) {
        expect(d.extraFiles.map(([n]) => n.split('-')[0]), `${id} ${d.computeType}`).toEqual(['mmproj', 'vocoder', 'tokenizer']);
      }
    }
    expect(must(ttsModel('miotts-1.7b')).extraFiles).toEqual([['/MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf', 299068928]]);
  });

  it('voices: who needs a clip, who has named voices, who takes a transcript', () => {
    const cap = (id: string) => voiceCapability(must(ttsModel(id)));
    for (const id of ['chatterbox', 'miotts-1.7b', 'dots-tts-soar', 'dots-tts-mf']) expect(cap(id), id).toMatchObject({ custom: 'clip', required: true });
    expect(cap('glm-tts')).toMatchObject({ custom: 'clip', required: true, transcriptRequired: true });
    expect(cap('kitten-tts-2')).toMatchObject({ builtin: 'named', custom: 'clip', required: false, transcriptRequired: true });
    expect(cap('neutts-2e')).toMatchObject({ builtin: 'named', custom: 'none', required: false });
    for (const id of ['kokoro-82m', 'magpie-tts-357m', 'lfm2.5-audio-1.5b']) expect(cap(id), id).toMatchObject({ builtin: 'named', custom: 'none', required: false });
    expect(cap('lfm2.5-audio-1.5b-jp')).toMatchObject({ builtin: 'none', custom: 'none', required: false });
    expect(cap('plapre-3')).toMatchObject({ builtin: 'named', custom: 'clip', required: false });
    expect(cap('voxmel-tts-0.6b')).toMatchObject({ builtin: 'none', custom: 'clip', required: false, transcriptRequired: true });
    for (const id of ['vibevoice-1.5b', 'vibevoice-7b']) expect(cap(id), id).toMatchObject({ builtin: 'none', custom: 'clip', required: false });
  });

  it('Kokoro lists no Japanese: it needs MeCab and UniDic, which no package carries', () => {
    expect(must(ttsModel('kokoro-82m')).languages).toEqual(['en', 'es', 'fr', 'hi', 'it', 'pt', 'zh']);
  });
});

describe('batch-3 speech cards (audio.cpp 0.9.6)', () => {
  // id → [family, graph family, default quant, the default rung's exact download (its files and the card's companions),
  //       quants, language count, sample rate, tiers]. Sizes are the hub's at the pinned revisions. Tiers are the measured ones (Task 15).
  const ROWS: Record<string, readonly [string, string, string, number, readonly string[], number, number, readonly string[]]> = {
    'kitten-tts-mini-0.8': ['kitten_tts', 'kitten_tts', 'orig', 302167648, ['orig'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // Upstream validated neither Vulkan nor Metal, and it aborts inside ggml-vulkan on every text: CPU only, no op recording (Metal spoke, but nothing lets the app check another Apple GPU).
    'inflect-micro-v2': ['inflect_v2', 'inflect_v2', 'orig', 72082592, ['orig'], 1, 24000, ['cpu']],
    'piper-lessac-medium': ['piper_tts', 'piper_tts', 'orig', 62662016, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // The hub's tree sizes, not the README's.
    'soprano-1.1-80m': ['soprano_tts', 'soprano_tts', 'q8_0', 123162336, ['q8_0', 'bf16'], 1, 32000, ['gpu-vulkan', 'cpu']],
    'tiny-voca-4.5m': ['tiny_voca', 'tiny_voca', 'orig', 23568000, ['orig'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // The GGUF plus default-voice.safetensors (256,136), both at the root of the repo.
    'gradium-phonon-31m': ['gradium_phonon', 'gradium_phonon', 'q8_0', 85204768 + 256136, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // sanoTTS: one card per voice, each its f32 GGUF plus config.json (A§4); the voice's language is its load language.
    // en, pt, fr, de at 24 kHz; the f16 GGUF at the root of the repo (its safetensors package is no rung).
    'sopro-v2-turbo': ['sopro_tts', 'sopro_tts', 'f16', 317653216, ['f16'], 4, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // The 18m-ReFL f32 GGUF (111,809,536) plus embeddings/alba.safetensors (4,163,992), a rung file.
    'pocket-tts-small-18m': ['pocket_tts_small', 'pocket_tts_small', 'f32', 111809536 + 4163992, ['f32'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // q8_0 only (the f16 package would 404). Upstream calls it "testing" and gives it no GPU coverage: tiers come from the measurement.
    'chatterbox-turbo': ['chatterbox_turbo', 'chatterbox_turbo', 'q8_0', 699102368, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-heart-nano': ['sanotts_nano', 'sanotts', 'orig', 1197865, ['orig'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-heart': ['sanotts_nano', 'sanotts', 'orig', 9110089, ['orig'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-amy': ['sanotts_piperlite', 'sanotts', 'orig', 5840484, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-hfc': ['sanotts_piperlite', 'sanotts', 'orig', 7360930, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-kristin': ['sanotts_piperlite', 'sanotts', 'orig', 5609996, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-vi': ['sanotts_piperlite', 'sanotts', 'orig', 6285413, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-id': ['sanotts_piperlite', 'sanotts', 'orig', 6272061, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-cs': ['sanotts_piperlite', 'sanotts', 'orig', 6299079, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-de': ['sanotts_piperlite', 'sanotts', 'orig', 6288110, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-es': ['sanotts_piperlite', 'sanotts', 'orig', 6278510, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-fr': ['sanotts_piperlite', 'sanotts', 'orig', 6288136, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-it': ['sanotts_piperlite', 'sanotts', 'orig', 6288814, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-pt': ['sanotts_piperlite', 'sanotts', 'orig', 6288229, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-ro': ['sanotts_piperlite', 'sanotts', 'orig', 6287496, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-ru': ['sanotts_piperlite', 'sanotts', 'orig', 6293857, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-tr': ['sanotts_piperlite', 'sanotts', 'orig', 6275976, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-ne': ['sanotts_piperlite', 'sanotts', 'orig', 5927394, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    'sanotts-hi': ['sanotts_piperlite', 'sanotts', 'orig', 6026880, ['orig'], 1, 22050, ['gpu-vulkan', 'gpu-metal', 'cpu']],
  };

  // The batch-3 cards that stream: three of the four families whose spec streams (task #199). Soprano's family streams too,
  // but its card speaks whole sentences (one chunk per sentence anyway; streaming ledger, Task 19).
  const BATCH3_STREAMS = new Set(['sopro-v2-turbo', 'gradium-phonon-31m', 'pocket-tts-small-18m']);

  it.each(BATCH3_TTS.map((id) => [id] as const))('%s', (id) => {
    const [family, graphFamily, defaultQuant, size, quants, nLangs, rate, tiers] = ROWS[id];
    const m = must(ttsModel(id));
    expect([m.family, m.graphFamily, m.sampleRate, m.pickDefaultQuant, m.streaming])
      .toEqual([family, graphFamily, rate, true, BATCH3_STREAMS.has(id)]);
    expect(m.deployments.find((d) => d.rank === 2)?.computeType).toBe(defaultQuant);
    expect(m.sizeBytes).toBe(size);
    expect([...new Set(m.deployments.map((d) => d.computeType))]).toEqual(quants);
    expect(m.languages.length).toBe(nLangs);
    expect([...new Set(m.deployments.map((d) => d.tier))]).toEqual(tiers);
  });

  it('every rung is pinned to the commit its repo\'s main was at', () => {
    const pin: Record<string, string> = {
      'audio-cpp/audio.cpp-gguf': '260c7cdefe0c7508190235869deae079782dd5e4',
      'ampixa/sanoTTS': '72ad9e997d03724e100aa0ca86200cd67ab5e8f2',
      'WalkingCat/Soprano-1.1-80M-GGUF': '36c6f47cf91421b7f0cf3d862d28ae2e41aab3f2',
      'samuel-vitorino/sopro-v2-turbo': 'c12d0dc7c4a33b3cb6ea3d11ceb70bc60c7c6312',
      'n4ze3m/tiny-voca': '5fe06641d0afecb3c04bc9faca2cf64d9b2b1600',
      'gradium/phonon-31m-en-audiocpp': '2431a0781d54814ea1ddb067849a8c6f24f4aaae',
    };
    for (const id of BATCH3_TTS) {
      for (const d of must(ttsModel(id)).deployments) {
        const repo = d.artifact.split('/').slice(0, 2).join('/');
        expect(d.revision, `${id} ${d.computeType}`).toBe(pin[repo]);
      }
    }
  });

  it('Piper, sanoTTS and Pocket Small carry a licence that asks for consent; the rest none', () => {
    // Piper's voice is trained on research-only data (spec §9: non-commercial); the owner's consent card keeps the card.
    const spdx: Record<string, string> = { 'piper-lessac-medium': 'LicenseRef-Lessac-Blizzard2013-Research' };
    // Each voice's non-commercial flag follows its Piper teacher (A§4.10); every voice sits behind the consent gate.
    const sanoNonCommercial = new Set(['amy', 'hfc', 'id', 'ru', 'tr', 'hi']);
    for (const id of BATCH3_TTS) {
      const lic = licenseDict(must(ttsModel(id)));
      if (id.startsWith('sanotts-')) {
        expect(must(lic), id).toMatchObject({
          spdx: 'GPL-3.0-only', name: 'GNU GPL v3.0', requiresConsent: true, nonCommercial: sanoNonCommercial.has(id.slice(8)),
          url: 'https://huggingface.co/ampixa/sanoTTS/blob/72ad9e997d03724e100aa0ca86200cd67ab5e8f2/README.md',
          sourceRepo: 'ampixa/sanoTTS', attribution: 'Ampixa',
        });
      } else if (id === 'pocket-tts-small-18m') expect(lic).toEqual(KYUTAI_LICENSE);
      else if (spdx[id]) expect(must(lic), id).toMatchObject({ requiresConsent: true, nonCommercial: true, spdx: spdx[id] });
      else expect(lic, id).toBeNull();
    }
    expect(must(licenseDict(must(ttsModel('piper-lessac-medium'))))).toMatchObject({
      name: 'Piper (MIT), trained on the Lessac Blizzard 2013 research-only data',
      url: 'https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html',
      sourceRepo: 'rhasspy/piper-voices', attribution: 'Rhasspy Piper',
    });
  });

  it('voices: who has named voices, who clones', () => {
    const cap = (id: string) => voiceCapability(must(ttsModel(id)));
    expect(cap('kitten-tts-mini-0.8')).toEqual({ builtin: 'named', custom: 'none', required: false });
    expect(cap('inflect-micro-v2')).toEqual({ builtin: 'none', custom: 'none', required: false });
    expect(cap('piper-lessac-medium')).toEqual({ builtin: 'none', custom: 'none', required: false });
    expect(cap('soprano-1.1-80m')).toEqual({ builtin: 'none', custom: 'none', required: false });
    expect(cap('tiny-voca-4.5m')).toEqual({ builtin: 'named', custom: 'none', required: false });
    expect(cap('gradium-phonon-31m')).toEqual({ builtin: 'none', custom: 'none', required: false });
    // A clip is required and never goes with a transcript.
    expect(cap('sopro-v2-turbo')).toEqual({ builtin: 'none', custom: 'clip', required: true });
    // A clip is optional and never goes with a transcript; bare synthesis speaks alba.
    expect(cap('pocket-tts-small-18m')).toEqual({ builtin: 'none', custom: 'clip', required: false });
    expect(cap('chatterbox-turbo')).toEqual({ builtin: 'none', custom: 'none', required: false });
    for (const id of BATCH3_TTS.filter((x) => x.startsWith('sanotts-'))) expect(cap(id), id).toEqual({ builtin: 'none', custom: 'none', required: false });
  });
});

describe('batch-3 Pocket TTS Small', () => {
  it('the 18m-ReFL rung brings embeddings/alba.safetensors, and the card credits Kyutai', () => {
    const m = must(ttsModel('pocket-tts-small-18m'));
    expect(m.name).toBe('Pocket TTS Small 18M · Kyutai');
    expect(m.deployments[0].artifact).toBe('audio-cpp/audio.cpp-gguf/PocketTTS-Small-GGUF/english-18m-refl/english-18m-refl-f32.gguf');
    expect(m.deployments[0].extraFiles).toEqual([['embeddings/alba.safetensors', 4163992]]);
    expect(licenseDict(m)).toEqual(KYUTAI_LICENSE);
  });
});

describe('batch-3 sanoTTS cards', () => {
  it('each voice loads with its own language, and its rung carries config.json', () => {
    for (const id of BATCH3_TTS.filter((x) => x.startsWith('sanotts-'))) {
      const m = must(ttsModel(id));
      expect([m.loadLanguage, m.languages.length], id).toEqual([m.languages[0], 1]);
      expect(m.deployments[0].extraFiles.map(([f]) => f), id).toEqual(['config.json']);
    }
  });
});

describe('batch-3 gradium rung', () => {
  it('the rung brings default-voice.safetensors from the repo root', () => {
    const d = must(ttsModel('gradium-phonon-31m')).deployments[0];
    expect(d.artifact).toBe('gradium/phonon-31m-en-audiocpp/phonon-31m-en-q8_0.gguf');
    expect(d.extraFiles).toEqual([['default-voice.safetensors', 256136]]);
  });
});

describe('batch-3 soprano rungs', () => {
  it('q8_0 and bf16 only, with their tree sizes', () => {
    const m = must(ttsModel('soprano-1.1-80m'));
    expect(m.deployments.map((d) => [d.computeType, d.artifact.split('/').pop(), d.estBytes]).filter((x, i, a) => a.findIndex((y) => y[0] === x[0]) === i))
      .toEqual([['q8_0', 'soprano-1.1-80m-q8_0.gguf', 123162336], ['bf16', 'soprano-1.1-80m-bf16.gguf', 221809792]]);
  });
});

const VOXTRAL_NOTICE = 'The provided voice-references compatible with this model are licensed under CC BY-NC 4, e.g. from EARS, CML-TTS, IndicVoices-R and Arabic Natural Audio datasets. Thus, this model inherits the same license. You must not use this model in a manner that infringes, misappropriates, or otherwise violates any third party’s rights, including intellectual property rights.';
const BREEZE_NOTICE = 'This Agreement permits research and non-commercial use of the Model Materials free of charge. It does not grant any commercial rights and is not an open source license. Commercial use requires a separate written license from BreezeBlue. … "Commercial Purpose" means any use primarily intended for or directed toward commercial advantage, business benefit, or monetary compensation, whether direct or indirect. Commercial Purpose includes, without limitation: (a) production use or use in a product, service, or business operation; (b) hosting or making the Model Materials, a Derivative Model, or their functionality available through an API, SaaS offering, application, plug-in, website, or other service; (c) creating or providing content, products, or services for a fee, for a client, in connection with advertising, sponsorship, subscription revenue, or any other monetized activity; … You will not, and will not permit any third party to: … (c) use the Model Materials, a Derivative Model, or any Output to clone, simulate, imitate, or impersonate a real person\'s voice, identity, likeness, or persona without that person\'s explicit and legally sufficient consent; (d) submit or use reference audio, speaker embeddings, voice prompts, recordings, performances, or other materials unless You have all rights, licenses, permissions, and consents necessary for that use; … Breeze TTS 2 is licensed under the BreezeBlue Research and Non-Commercial License Agreement. Copyright (c) 2026 RESONIA, INC. All Rights Reserved.';
const FISH_NOTICE = 'Any use of the Fish Audio Materials or Derivative Works for a Commercial Purpose requires a separate written license agreement from Fish Audio. No commercial rights are granted under this Agreement. "Commercial Purpose" means any purpose other than a Research Purpose or Non-Commercial Purpose that is primarily intended for or directed toward commercial advantage or monetary compensation to You or others, including but not limited to: (i) creating, modifying, or distributing Your product or service, including via a hosted service or application programming interface, (ii) Your business\'s or organization\'s internal operations, and (iii) any use in connection with a product or service for which You charge a fee or generate revenue, whether directly or indirectly. … Your use of the Fish Audio Materials and Derivative Works, including any output or results of the Fish Audio Materials or Derivative Works, must comply with applicable laws and regulations (including Trade Control Laws and equivalent regulations) and adhere to Fish Audio\'s Acceptable Use Policy, which is hereby incorporated by reference. Furthermore, You will not use the Fish Audio Materials or Derivative Works, or any output or results of the Fish Audio Materials or Derivative Works, to create or improve any foundational generative AI model (excluding the Models or Derivative Works). … This model is licensed under the Fish Audio Research License, Copyright © 39 AI, INC. All Rights Reserved.';
const CLIP_WITH_TRANSCRIPT = { builtin: 'none', custom: 'clip', required: true, transcriptRequired: true } as const;
// The notices, verbatim from the plan's Global Constraints (docs/superpowers/plans/2026-12-02-tts-batch4.md) and the pinned Hugging Face sources (the model cards' and licences' own passages).
const ZIPVOICE_NOTICE = 'Our code is released under the Apache 2.0 License. The pre-trained model is licensed under the CC-BY-NC due to constraints from its training data (Emilia).';
const LICENSES: Record<string, ReturnType<typeof licenseDict>> = {
  'zipvoice-distill': {
    spdx: 'LicenseRef-ZipVoice-CC-BY-NC', name: 'ZipVoice pre-trained model: CC BY-NC (k2-fsa model card)',
    url: 'https://huggingface.co/k2-fsa/ZipVoice/blob/889dd609a42f0de9cf9aac335eae42677becb1b9/README.md',
    nonCommercial: true, requiresConsent: true, sourceRepo: 'k2-fsa/ZipVoice', attribution: 'k2-fsa', notice: ZIPVOICE_NOTICE,
  },
  'voxtral-4b-tts-2603': {
    spdx: 'CC-BY-NC-4.0', name: 'Creative Commons Attribution-NonCommercial 4.0 International',
    url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/260c7cdefe0c7508190235869deae079782dd5e4/Voxtral-4B-TTS-2603-GGUF/LICENSE',
    nonCommercial: true, requiresConsent: true, sourceRepo: 'mistralai/Voxtral-4B-TTS-2603', attribution: 'Mistral AI', notice: VOXTRAL_NOTICE,
  },
  'breeze-tts-2': {
    spdx: 'LicenseRef-BreezeBlue-Research-NonCommercial-1.1', name: 'BreezeBlue Research and Non-Commercial License Agreement, Version 1.1',
    url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/260c7cdefe0c7508190235869deae079782dd5e4/Breeze-TTS-2-GGUF/LICENSE',
    nonCommercial: true, requiresConsent: true, sourceRepo: 'BreezeBlue/Breeze-TTS-2',
    attribution: 'Breeze TTS 2 is licensed under the BreezeBlue Research and Non-Commercial License Agreement. Copyright (c) 2026 RESONIA, INC. All Rights Reserved.',
    notice: BREEZE_NOTICE,
  },
  'fish-audio-s2-pro': {
    spdx: 'LicenseRef-Fish-Audio-Research-License', name: 'Fish Audio Research License Agreement (March 7, 2026)',
    url: 'https://huggingface.co/fishaudio/s2-pro/blob/1de9996b6be38b745688de084d87a5633f714e4e/LICENSE.md',
    nonCommercial: true, requiresConsent: true, sourceRepo: 'fishaudio/s2-pro', attribution: 'Built with Fish Audio', notice: FISH_NOTICE,
  },
};
const VOICES: Record<string, ReturnType<typeof voiceCapability>> = {
  'zipvoice-distill': CLIP_WITH_TRANSCRIPT,
  'voxtral-4b-tts-2603': { builtin: 'named', custom: 'none', required: false },
  'breeze-tts-2': CLIP_WITH_TRANSCRIPT,
  'fish-audio-s2-pro': CLIP_WITH_TRANSCRIPT,
};

// The batch-5 cards under a non-commercial licence, each with its own notice.
const BATCH5_CONSENT: ReadonlySet<string> = new Set(['reverb-tts', ...BATCH5_TTS.filter((id) => id.startsWith('gradium-phonon-40m'))]);

describe('batch-5 speech cards (audio.cpp 0.9.9)', () => {
  // id → [family, graph family, default quant, the default rung's exact download, quants, language count, sample rate, tiers, commit].
  const ROWS: Record<string, readonly [string, string, string, number, readonly string[], number, number, readonly string[], string]> = {
    'chotu-tts-0.3': ['chotu_tts', 'chotu_tts', 'f32', 3691648, ['f32'], 1, 24000, ['cpu'], '4bac501eaae9134ea196d81b868121ca2e665a93'],
    'kale-tts-1-nano': ['kale_tts', 'kale_tts', 'f32', 39357540, ['f32'], 1, 24000, ['gpu-vulkan', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95561324, ['q8_0'], 5, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-ja': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95562378, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-ko': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95565016, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-nl': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95566148, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-no': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95566548, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-sv': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95566698, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-it': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95566922, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-pl': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95567553, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-fi': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95567696, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-fr': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95568736, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-ar': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95574404, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gradium-phonon-40m-hi': ['gradium_phonon_40m', 'gradium_phonon', 'q8_0', 95584326, ['q8_0'], 1, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'kale-tts-1-tiny': ['kale_tts', 'kale_tts', 'f32', 194146596, ['f32'], 1, 24000, ['gpu-vulkan', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'gigaedge-tts': ['gigaedge_tts', 'gigaedge_tts', 'f32', 306263584, ['f32', 'f16'], 1, 24000, ['gpu-vulkan', 'cpu'], '77a0cda3c61825fd146e2903a2590476188381ff'],
    'kitten-tts-2-mini': ['kitten_tts_mini2', 'kitten_tts', 'f32', 388796544, ['f32'], 15, 24000, ['gpu-vulkan', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'libra-tts': ['libra_tts', 'libra_tts', 'q8_0', 761771616, ['q8_0', 'f16', 'bf16'], 16, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'reverb-tts': ['reverb', 'reverb', 'q8_0', 875481472, ['q8_0', 'f16'], 7, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], '180f437fe7970f1cb2a5e09bea4c168ee67899e0'],
    'qwen3-tts-0.6b-customvoice': ['qwen3_tts_custom', 'qwen3_tts', 'q8_0', 1710439392, ['q8_0', 'bf16'], 10, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'ebba44113306dc996012876fda7ea0f0bd21b8f0'],
    'irodori-tts-v5-small': ['irodori_tts_v5', 'irodori_tts_v5', 'q8_0', 1917885920, ['q8_0', 'f16'], 1, 48000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'irodori-tts-v5-small-mf': ['irodori_tts_v5', 'irodori_tts_v5', 'q8_0', 1925535552, ['q8_0', 'f16'], 1, 48000, ['gpu-vulkan', 'gpu-metal', 'cpu'], 'b0cc520b36ebcf0434a97184224a670677379895'],
    'longcat-audiodit2': ['longcat_audiodit2', 'longcat_audiodit2', 'f16', 8104133952, ['f16', 'q8_0'], 2, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu'], '89bc6572ab532086ff3eee80116cbd429d551a82'],
  };

  it.each(BATCH5_TTS.map((id) => [id] as const))('%s', (id) => {
    const [family, graphFamily, defaultQuant, size, quants, nLangs, rate, tiers, commit] = ROWS[id];
    const m = must(ttsModel(id));
    expect([m.family, m.graphFamily, m.sampleRate, m.pickDefaultQuant]).toEqual([family, graphFamily, rate, true]);
    expect(m.deployments.find((d) => d.rank === 2)?.computeType).toBe(defaultQuant);
    expect(m.sizeBytes).toBe(size);
    expect([...new Set(m.deployments.map((d) => d.computeType))].sort()).toEqual([...quants].sort());
    expect(m.languages.length).toBe(nLangs);
    expect([...new Set(m.deployments.map((d) => d.tier))]).toEqual(tiers);
    expect(new Set(m.deployments.map((d) => d.revision))).toEqual(new Set([commit]));
  });

  it('only the non-commercial ones ask for consent, each with its notice', () => {
    for (const id of BATCH5_TTS) {
      const lic = licenseDict(must(ttsModel(id)));
      if (!BATCH5_CONSENT.has(id)) { expect(lic, id).toBeNull(); continue; }
      expect([lic?.spdx, lic?.nonCommercial, lic?.requiresConsent], id).toEqual(['CC-BY-NC-4.0', true, true]);
      expect(lic?.notice, id).toBeTruthy();
    }
  });

  it('a one-language Phonon loads with its language; the multilingual one speaks the five its model card names', () => {
    expect(must(ttsModel('gradium-phonon-40m')).languages).toEqual(['en', 'fr', 'de', 'es', 'pt']);
    expect(must(ttsModel('gradium-phonon-40m')).loadLanguage).toBe('');
    for (const id of BATCH5_TTS.filter((x) => /^gradium-phonon-40m-/.test(x))) {
      const m = must(ttsModel(id));
      expect(m.languages, id).toEqual([id.slice(-2)]);
      expect(m.loadLanguage, id).toBe(id.slice(-2));
    }
  });

  it('a new checkpoint of a shipped family leaves the shipped card\'s languages alone', () => {
    expect(must(ttsModel('kitten-tts-mini-0.8')).languages).toEqual(['en']);
    expect(must(ttsModel('gradium-phonon-31m')).languages).toEqual(['en']);
    expect(must(ttsModel('kitten-tts-2-mini')).languages).not.toContain('ja');
  });

  it('built-in voices are the native library\'s, in its order', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'native', 'src', 'sk_tts_request.cpp'), 'utf8');
    for (const family of ['qwen3_tts_custom', 'libra_tts', 'kitten_tts_mini2', 'kale_tts', 'chotu_tts', 'gigaedge_tts', 'reverb']) {
      const block = new RegExp(`if \\(is\\(f, "${family}"\\)\\)[^\\n]*(?:\\n\\s*)?return \\{([^}]*)\\};`).exec(src);
      expect([...(block?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]), family).toEqual(staticPresets(family));
    }
  });
});

describe('batch-4 speech cards (audio.cpp 0.9.6)', () => {
  // id → [family, graph family, default quant, the default rung's exact download (its files and the card's companions),
  //       quants, language count, sample rate, tiers]. Sizes are the hub's at the pinned revisions. Tiers are the measured ones.
  const ROWS: Record<string, readonly [string, string, string, number, readonly string[], number, number, readonly string[]]> = {
    // The spec's recommended package is the default; the author's README recommends q8_0 (open question 4).
    'zipvoice-distill': ['zipvoice', 'zipvoice', 'orig', 552696704, ['orig', 'q8_0'], 2, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // 20 presets, no cloning; streams. The spec's recommended package (bf16) is the default (open question 4).
    'voxtral-4b-tts-2603': ['voxtral_tts', 'voxtral_tts', 'bf16', 8030847808, ['bf16', 'q8_0'], 9, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // q8_0 default; q4_k is in the repo but in no spec package, so it is not offered. Streams.
    'breeze-tts-2': ['breeze_tts', 'breeze_tts', 'q8_0', 5079670336, ['q8_0', 'q4_0', 'bf16'], 2, 24000, ['gpu-vulkan', 'gpu-metal', 'cpu']],
    // q8_0 default and bf16; the Q6_K/Q4_K recipe has no package. 83 languages (the HF card's enumeration; the spec says only "80+"); 44.1 kHz; streams.
    'fish-audio-s2-pro': ['fish_audio', 'fish_audio', 'q8_0', 6317915552, ['q8_0', 'bf16'], 83, 44100, ['gpu-vulkan', 'gpu-metal']],
  };

  // The batch-4 cards that stream: every card of the four streaming families.
  const BATCH4_STREAMS = new Set(['fish-audio-s2-pro', 'breeze-tts-2', 'voxtral-4b-tts-2603', 'zipvoice-distill']);

  it.each(BATCH4_TTS.map((id) => [id] as const))('%s', (id) => {
    const [family, graphFamily, defaultQuant, size, quants, nLangs, rate, tiers] = ROWS[id];
    const m = must(ttsModel(id));
    expect([m.family, m.graphFamily, m.sampleRate, m.pickDefaultQuant, m.streaming])
      .toEqual([family, graphFamily, rate, true, BATCH4_STREAMS.has(id)]);
    expect(m.deployments.find((d) => d.rank === 2)?.computeType).toBe(defaultQuant);
    expect(m.sizeBytes).toBe(size);
    expect([...new Set(m.deployments.map((d) => d.computeType))]).toEqual(quants);
    expect(m.languages.length).toBe(nLangs);
    expect([...new Set(m.deployments.map((d) => d.tier))]).toEqual(tiers);
  });

  it('every rung is pinned to the commit its repo\'s main was at', () => {
    const pin: Record<string, string> = {
      'audio-cpp/audio.cpp-gguf': '260c7cdefe0c7508190235869deae079782dd5e4',
      'mirek190/audio.cpp': '94bbade143c5f62c0c842ef5b2119f7880fa9ee4',
      'davidxifeng/zipvoice-gguf': 'cf07ad4c9f87cf4b5cd99e140d6935b157c41347',
    };
    for (const id of BATCH4_TTS) {
      for (const d of must(ttsModel(id)).deployments) {
        const repo = d.artifact.split('/').slice(0, 2).join('/');
        expect(d.revision, `${id} ${d.computeType}`).toBe(pin[repo]);
      }
    }
  });

  it('every card asks for consent under its own non-commercial licence, with the verbatim notice', () => {
    for (const id of BATCH4_TTS) expect(licenseDict(must(ttsModel(id))), id).toEqual(LICENSES[id]);
  });

  it('Fish Audio\'s licence requires the name "Built with Fish Audio"', () => {
    expect(must(ttsModel('fish-audio-s2-pro')).name).toBe('S2 Pro · Built with Fish Audio');
  });

  it('voices: who has named voices, who needs a clip and its transcript', () => {
    const cap = (id: string) => voiceCapability(must(ttsModel(id)));
    for (const id of BATCH4_TTS) expect(cap(id), id).toEqual(VOICES[id]);
    // Voxtral's 20 presets, casual_male first (sk_tts_request.cpp's static_presets).
    expect(staticPresets('voxtral_tts')).toHaveLength(20);
    expect(staticPresets('voxtral_tts')?.[0]).toBe('casual_male');
  });
});

describe('TTS cards', () => {
  it('are the fourteen shipped before batch 1, then the generated cards of every compiled family', () => {
    const ids = ttsModels().map((m) => m.id);
    const generated = TTS_GENERATED_ROWS.map((r) => r.id);
    expect(ids).toEqual([...TTS_CARD_IDS.filter((id) => ids.includes(id)), ...generated]);
    expect(new Set(ids.slice(0, 14))).toEqual(new Set(TTS_CARD_IDS));
    for (const id of generated) expect(POST_PORT_TTS as readonly string[], id).toContain(id);
  });

  it('have deployments, languages and a family, on native_tts and the three tiers', () => {
    for (const m of ttsModels()) {
      expect(m.deployments.length, m.id).toBeGreaterThan(0);
      expect(m.languages.length, m.id).toBeGreaterThan(0);
      expect(m.family, m.id).toBeTruthy();
      for (const d of m.deployments) {
        expect(d.backend).toBe('native_tts');
        expect(EVERY_TIER.has(d.tier)).toBe(true);
      }
    }
  });

  it("artifacts are GGUF files: the 14 from audio.cpp's mirror, a generated card's from its spec's repo", () => {
    const repoOf = new Map(TTS_GENERATED_ROWS.map((r) => [r.id, r.repo]));
    for (const m of ttsModels()) {
      for (const d of m.deployments) {
        expect(d.artifact.startsWith(`${repoOf.get(m.id) ?? 'audio-cpp/audio.cpp-gguf'}/`), d.artifact).toBe(true);
        expect(d.artifact.endsWith('.gguf'), d.artifact).toBe(true);
      }
    }
  });

  it('have a CPU floor and unique ids', () => {
    const ids = ttsModels().map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    // GPU-only by the owner's decision (card f2231f4c: slower than 5x real time on a CPU, spec §10.4): greyed out on a
    // machine without a GPU tier (hardwareGated), like the 24B Voxtral recognition card.
    const GPU_ONLY = new Set(['vibevoice-7b', 'fish-audio-s2-pro']);
    for (const m of ttsModels()) expect(m.deployments.some((d) => d.tier === 'cpu'), m.id).toBe(!GPU_ONLY.has(m.id));
  });

  it('every quant carries every tier; the default is rank 2.0, any other 1.0', () => {
    for (const m of ttsModels()) {
      const byCt = new Map<string, Set<string>>();
      for (const d of m.deployments) byCt.set(d.computeType, (byCt.get(d.computeType) ?? new Set()).add(d.tier));
      // Every rung of a card runs where its family has earned a tier (R19): the three for the 14 shipped before batch 1.
      const earned = new Set(TTS_TIER_OVERRIDES[m.family] ?? ['cpu']);
      for (const [ct, tiers] of byCt) expect(tiers, `${m.id} ${ct}`).toEqual(TTS_CARD_IDS.includes(m.id) ? EVERY_TIER : earned);
      const ranks = Object.values(ctRank(m));
      expect(Math.max(...ranks), m.id).toBe(2.0);
      expect(ranks.every((r) => r === 1.0 || r === 2.0), m.id).toBe(true);
    }
  });

  it('pocket TTS has gpu-vulkan (R29)', () => {
    for (const mid of ['pocket-tts-en', 'pocket-tts-de', 'pocket-tts-es', 'pocket-tts-it', 'pocket-tts-pt']) {
      const m = must(ttsModel(mid));
      expect(m.family).toBe('pocket_tts');
      expect(tiersOf(m), mid).toEqual(EVERY_TIER);
    }
  });

  it('a family with no override is CPU only', () => {
    expect(TTS_TIER_OVERRIDES.some_future_unvalidated_family ?? TTS_TIERS).toEqual(['cpu']);
    expect('some_future_unvalidated_family' in TTS_TIER_OVERRIDES).toBe(false);
  });

  it('omnivoice', () => {
    const m = must(ttsModel('omnivoice-0.6b'));
    expect(m.family).toBe('omnivoice');
    expect(m.languages).toEqual(['multi']);
    expect(m.clones).toBe(true);
    expect(m.transcriptRequired).toBe(true);
    expect(m.namedVoices).toBe(false);
    expect(m.streaming).toBe(false);   // offline: its streaming path skips its trim and fade (task #199)
    expect(m.sampleRate).toBe(24000);
    expect(quantsOf(m)).toEqual(new Set(['q8_0', 'bf16']));
    const def = must(m.deployments.find((d) => d.rank === 2.0) ?? null);
    expect(def.computeType).toBe('q8_0');
    expect(def.artifact).toBe('audio-cpp/audio.cpp-gguf/OmniVoice-GGUF/omnivoice-q8_0.gguf');
    expect(m.sizeBytes).toBe(1_350_288_416);
  });

  it("omnivoice's licence, and none elsewhere", () => {
    const m = must(ttsModel('omnivoice-0.6b'));
    const lic = must(m.license);
    expect(lic.spdx).toBe('CC-BY-NC-4.0');
    expect(lic.nonCommercial).toBe(true);
    expect(lic.sourceRepo).toBe('audio-cpp/audio.cpp-gguf');
    expect(lic.attribution).toBe('k2-fsa/OmniVoice');
    expect(lic.requiresConsent).toBe(true);
    expect(licenseDict(m)).toEqual({
      spdx: 'CC-BY-NC-4.0',
      name: 'Creative Commons Attribution-NonCommercial 4.0 International',
      url: 'https://creativecommons.org/licenses/by-nc/4.0/',
      nonCommercial: true,
      requiresConsent: true,
      sourceRepo: 'audio-cpp/audio.cpp-gguf',
      attribution: 'k2-fsa/OmniVoice',
    });
    expect(must(ttsModel('moss-tts-nano')).license).toBeNull();
    expect(licenseDict(must(ttsModel('moss-tts-nano')))).toBeNull();
  });

  it('the 2026-09-03 cards carry every tier', () => {
    for (const mid of NEW_2026_09_03_TTS_CARD_IDS) {
      const m = must(ttsModel(mid));
      expect(TTS_TIER_OVERRIDES[m.family], mid).toEqual(['gpu-vulkan', 'gpu-metal', 'cpu']);
      expect(tiersOf(m), mid).toEqual(EVERY_TIER);
    }
  });

  it('the VoxCPM cards', () => {
    const v1 = must(ttsModel('voxcpm1-0.5b'));
    expect(v1.family).toBe('voxcpm1');
    expect(v1.languages).toEqual(['zh', 'en', 'ja', 'ko']);
    expect(v1.streaming && v1.clones).toBe(true);
    expect(v1.transcriptRequired || v1.namedVoices).toBe(false);
    expect(v1.sampleRate).toBe(16000);
    expect(v1.recommended).toBe(false);
    expect(quantsOf(v1)).toEqual(new Set(['q8_0']));
    expect(v1.sizeBytes).toBe(847_888_032);
    const v2 = must(ttsModel('voxcpm2'));
    expect(v2.family).toBe('voxcpm2');
    expect(v2.languages).toHaveLength(30);
    expect(v2.languages.includes('ja') && v2.languages.includes('zh')).toBe(true);
    expect(v2.languages.every((code) => !code.includes(' '))).toBe(true);
    expect(v2.streaming && v2.clones).toBe(true);
    expect(v2.transcriptRequired || v2.namedVoices).toBe(false);
    expect(v2.sampleRate).toBe(48000);
    expect(quantsOf(v2)).toEqual(new Set(['q8_0', 'bf16']));
    expect(must(v2.deployments.find((d) => d.rank === 2.0) ?? null).computeType).toBe('q8_0');
    expect(v2.sizeBytes).toBe(2_955_000_480);
  });

  it('irodori is Japanese only and streams', () => {
    const m = must(ttsModel('irodori-tts-v4-small'));
    expect(m.family).toBe('irodori_tts');
    expect(m.languages).toEqual(['ja']);
    expect(m.streaming).toBe(true);
    expect(m.clones).toBe(true);
    expect(m.transcriptRequired).toBe(false);
    expect(m.namedVoices).toBe(false);
    expect(m.sampleRate).toBe(48000);
    expect(quantsOf(m)).toEqual(new Set(['q8_0', 'f16']));
    expect(m.sizeBytes).toBe(1_368_991_360);
  });

  it('IndexTTS 2.5 and its licence', () => {
    const m = must(ttsModel('index-tts2.5'));
    expect(m.family).toBe('index_tts2');
    expect(m.languages).toEqual(['zh', 'en', 'ja', 'es', 'ar']);
    expect(m.streaming).toBe(false);   // one chunk per sentence anyway: switched to offline (owner, card 7e164bd7)
    expect(m.clones).toBe(true);
    expect(m.transcriptRequired).toBe(false);
    expect(m.namedVoices).toBe(false);
    expect(m.sampleRate).toBe(22050);
    expect(m.sizeBytes).toBe(3_502_955_328);
    const lic = must(m.license);
    expect(lic.spdx).toBe('LicenseRef-bilibili-Model-Use-License');
    expect(lic.nonCommercial).toBe(false);
    expect(lic.requiresConsent).toBe(true);
    expect(must(licenseDict(m)).requiresConsent).toBe(true);
    expect(must(licenseDict(m)).nonCommercial).toBe(false);
  });

  it('IndexTTS 2.5 is the only 2026-09-03 card with a licence', () => {
    for (const mid of ['voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small']) {
      const m = must(ttsModel(mid));
      expect(m.license, mid).toBeNull();
      expect(licenseDict(m), mid).toBeNull();
    }
  });

  it('MOSS-TTS-Nano streams and clones', () => {
    const m = must(ttsModel('moss-tts-nano'));
    expect(m.family).toBe('moss_tts_nano');
    expect(m.streaming).toBe(true);
    expect(m.clones).toBe(true);
    expect(m.namedVoices).toBe(false);
    expect(m.recommended).toBe(true);
    expect(m.sampleRate).toBe(48000);
  });

  it('an unknown TTS id is null', () => {
    expect(ttsModel('does-not-exist')).toBeNull();
  });

  it('resolveTtsCard returns the catalog row for a static id', () => {
    expect(resolveTtsCard('moss-tts-nano')).toBe(ttsModel('moss-tts-nano'));
  });

  it('resolveTtsCard answers null for an unknown id', () => {
    expect(resolveTtsCard('csukuangfj/vits-piper-xx-yy')).toBeNull();
    expect(resolveTtsCard('totally-unknown-xyz')).toBeNull();
  });

  it('pocket TTS cards carry their load language; only English has presets', () => {
    const langs: Record<string, string> = { 'pocket-tts-en': 'english', 'pocket-tts-de': 'german', 'pocket-tts-es': 'spanish', 'pocket-tts-it': 'italian', 'pocket-tts-pt': 'portuguese' };
    for (const [mid, loadLanguage] of Object.entries(langs)) {
      const m = must(ttsModel(mid));
      expect(m.family).toBe('pocket_tts');
      expect(m.loadLanguage).toBe(loadLanguage);
      expect(m.clones).toBe(true);
      expect(m.streaming).toBe(true);
      if (mid === 'pocket-tts-en') {
        expect(m.namedVoices).toBe(true);
        expect(m.extraFiles).toEqual([['embeddings/alba.safetensors', 6194424]]);
      } else {
        expect(m.namedVoices).toBe(false);
        expect(m.extraFiles).toEqual([]);
      }
    }
  });

  it("the languages cover the renderer's set", () => {
    const langs = new Set(ttsModels().flatMap((m) => m.languages));
    for (const l of ['en', 'de', 'es', 'fr', 'it', 'ru', 'zh']) expect(langs.has(l), l).toBe(true);
  });

  it('voice capability map', () => {
    const cap = (id: string) => voiceCapability(must(ttsModel(id)));
    expect(cap('moss-tts-nano')).toEqual({ builtin: 'none', custom: 'clip', required: false });
    expect(cap('supertonic-3')).toEqual({ builtin: 'named', custom: 'none', required: false });
    expect(cap('pocket-tts-en')).toEqual({ builtin: 'named', custom: 'clip', required: false });
    // Pocket cannot speak without a voice: its English card ships built-in ones, de/es/it/pt none, so they need a clip.
    for (const mid of ['pocket-tts-de', 'pocket-tts-es', 'pocket-tts-it', 'pocket-tts-pt']) expect(cap(mid), mid).toEqual({ builtin: 'none', custom: 'clip', required: true });
    expect(cap('omnivoice-0.6b')).toEqual({ builtin: 'none', custom: 'clip', required: true, transcriptRequired: true });
  });

  it('`required` is its own axis, not inferred from the shape', () => {
    const cap = (id: string) => voiceCapability(must(ttsModel(id)));
    for (const mid of ['moss-tts-nano', 'voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small', 'omnivoice-0.6b', 'index-tts2.5']) {
      const c = cap(mid);
      expect([c.builtin, c.custom], mid).toEqual(['none', 'clip']);
    }
    for (const mid of ['moss-tts-nano', 'voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small', 'supertonic-3', 'pocket-tts-en']) expect(cap(mid).required, mid).toBe(false);
    for (const mid of ['qwen3-tts-0.6b', 'qwen3-tts-1.7b', 'omnivoice-0.6b', 'index-tts2.5']) expect(cap(mid).required, mid).toBe(true);
    for (const m of ttsModels()) expect('required' in voiceCapability(m), m.id).toBe(true);
  });

  it('VOICE_REQUIRED_FAMILIES is what `required` reads', () => {
    expect(VOICE_REQUIRED_FAMILIES).toEqual(new Set([
      'qwen3_tts', 'omnivoice', 'index_tts2',
      // generated checkpoints that cannot speak without a clip (ttsOverrides.ts)
      'm5_tts_voiceclone', 'cosyvoice3', 'fireredtts3_base', 'fireredtts3_instruct',
      'chatterbox', 'miotts', 'dots_tts_soar', 'dots_tts_mf', 'glm_tts', 'sopro_tts',
      // batch 4
      'zipvoice', 'breeze_tts', 'fish_audio',
      // batch 5
      'longcat_audiodit2',
    ]));
    // …and a family that needs a voice (pocket_tts) requires one on a card that ships no built-in voice.
    for (const m of ttsModels()) {
      expect(voiceCapability(m).required, m.id).toBe(VOICE_REQUIRED_FAMILIES.has(m.family) || (NEEDS_A_VOICE_FAMILIES.has(m.family) && !m.namedVoices));
    }
    expect(NEEDS_A_VOICE_FAMILIES).toEqual(new Set(['pocket_tts']));
  });

  it('supertonic', () => {
    const m = must(ttsModel('supertonic-3'));
    expect(m.sampleRate).toBe(44100);
    expect(m.clones).toBe(false);
    expect(m.namedVoices).toBe(true);
    expect(m.family).toBe('supertonic');
    expect(new Set(m.deployments.map((d) => d.backend))).toEqual(new Set(['native_tts']));
    expect(tiersOf(m)).toEqual(EVERY_TIER);
    expect(quantsOf(m)).toEqual(new Set(['f16']));
  });

  it('the Qwen3 rows and their capability', () => {
    for (const mid of ['qwen3-tts-0.6b', 'qwen3-tts-1.7b']) {
      const m = must(ttsModel(mid));
      expect(m.clones && m.streaming && m.sampleRate === 24000, mid).toBe(true);
      expect(m.transcriptRequired).toBe(true);
      expect(m.recommended).toBe(false);
      expect(new Set(m.deployments.map((d) => d.backend))).toEqual(new Set(['native_tts']));
      expect(voiceCapability(m)).toEqual({ builtin: 'none', custom: 'clip', required: true, transcriptRequired: true });
    }
    expect(must(ttsModel('moss-tts-nano')).recommended).toBe(true);
    expect(must(ttsModel('supertonic-3')).recommended).toBe(true);
  });
});

describe('translation cards', () => {
  it('only TranslateGemma uses the gemma prompt family', () => {
    expect(new Set(TRANSLATE_MODELS.filter((m) => m.promptFamily === 'gemma').map((m) => m.id))).toEqual(new Set(['translategemma-4b']));
  });

  it('the LLM rows: two quants, three tiers each, one artifact per quant', () => {
    const m = must(translateModel('translategemma-4b'));
    const quants = quantsOf(m);
    expect(quants).toEqual(new Set(['q4_k_m', 'q8_0']));
    const tiers = new Set(m.deployments.map((d) => `${d.computeType}|${d.tier}`));
    for (const q of quants) for (const t of ['gpu-metal', 'gpu-vulkan', 'cpu']) expect(tiers.has(`${q}|${t}`)).toBe(true);
    expect(m.deployments.some((d) => d.tier === 'gpu-cuda')).toBe(false);
    const def = m.deployments.reduce((a, b) => (b.rank > a.rank ? b : a));
    expect(def.computeType).toBe('q4_k_m');
    expect(m.deployments.every((d) => d.backend === 'native_translate')).toBe(true);
    expect(m.promptFamily).toBe('gemma');
    for (const q of quants) expect(new Set(m.deployments.filter((d) => d.computeType === q).map((d) => d.artifact)).size).toBe(1);
  });

  it('the small Qwens default to q8_0', () => {
    for (const mid of ['qwen2.5-0.5b', 'qwen3-0.6b']) {
      const m = must(translateModel(mid));
      expect(m.deployments.reduce((a, b) => (b.rank > a.rank ? b : a)).computeType, mid).toBe('q8_0');
      expect(m.deployments.every((d) => d.backend === 'native_translate')).toBe(true);
      expect(m.promptFamily).toBe('qwen');
    }
  });

  it('Hunyuan: native_translate, no fp8; the 1.8B cards render their own template', () => {
    const family: Record<string, string> = {
      'hy-mt3-1.8b': 'hunyuan-1.8b', 'hy-mt3-7b': 'hunyuan', 'hy-mt2-1.8b': 'hunyuan-1.8b', 'hy-mt2-7b': 'hunyuan',
      'hy-mt15-1.8b': 'hunyuan-1.8b', 'hy-mt15-7b': 'hunyuan',
    };
    for (const [mid, fam] of Object.entries(family)) {
      const m = must(translateModel(mid));
      expect(m.deployments.every((d) => d.backend === 'native_translate')).toBe(true);
      expect(m.deployments.every((d) => d.computeType === 'q4_k_m' || d.computeType === 'q8_0')).toBe(true);
      expect([mid, m.promptFamily, m.graphFamily]).toEqual([mid, fam, 'hunyuan-dense']);
    }
  });

  it('the cards added after the port', () => {
    const want = {
      'hy-mt3-1.8b': ['hunyuan-1.8b', 'hunyuan-dense', 'q4_k_m', 1_348_432_160, 'tencent/Hy-MT3-1.8B-GGUF/Hy-MT3-1.8B-Q4_K_M.gguf', 'tencent/Hy-MT3-1.8B-GGUF/Hy-MT3-1.8B-Q8_0.gguf'],
      'hy-mt3-7b': ['hunyuan', 'hunyuan-dense', 'q4_k_m', 5_145_531_232, 'tencent/Hy-MT3-7B-GGUF/Hy-MT3-7B-Q4_K_M.gguf', 'tencent/Hy-MT3-7B-GGUF/Hy-MT3-7B-Q8_0.gguf'],
      'index-translate-2b': ['qwen', 'qwen35', 'q4_k_m', 1_312_164_352, 'IndexTeam/Index-Translate-2B-GGUF/Index-Translate-2B.Q4_K_M.gguf', 'IndexTeam/Index-Translate-2B-GGUF/Index-Translate-2B.Q8_0.gguf'],
      'index-translate-9b': ['qwen', 'qwen35', 'q4_k_m', 5_780_090_304, 'IndexTeam/Index-Translate-9B-GGUF/Index-Translate-9B.Q4_K_M.gguf', 'IndexTeam/Index-Translate-9B-GGUF/Index-Translate-9B.Q8_0.gguf'],
      'lfm2-350m-enjp': ['lfm2-enjp', 'lfm2', 'q8_0', 379_215_648, 'LiquidAI/LFM2-350M-ENJP-MT-GGUF/LFM2-350M-ENJP-MT-Q8_0.gguf', 'LiquidAI/LFM2-350M-ENJP-MT-GGUF/LFM2-350M-ENJP-MT-Q4_K_M.gguf'],
    } as const;
    for (const [mid, [fam, arch, def, bytes, defArtifact, altArtifact]] of Object.entries(want)) {
      const m = must(translateModel(mid));
      const top = m.deployments.reduce((a, b) => (b.rank > a.rank ? b : a));
      expect([mid, m.promptFamily, m.graphFamily, top.computeType, m.sizeBytes, m.recommended]).toEqual([mid, fam, arch, def, bytes, false]);
      expect(new Set(m.deployments.map((d) => d.artifact))).toEqual(new Set([defArtifact, altArtifact]));
      expect(tiersOf(m)).toEqual(new Set(['gpu-metal', 'gpu-vulkan', 'cpu']));
    }
    for (const mid of ['index-translate-2b', 'index-translate-9b']) expect(must(translateModel(mid)).disableThinking, mid).toBe(true);
    expect(must(translateModel('lfm2-350m-enjp')).deployments.find((d) => d.computeType === 'q4_k_m')?.estBytes).toBe(229_310_240);
  });

  it('a card lists the languages its model supports', () => {
    const langs = (mid: string) => must(translateModel(mid)).languages;
    expect(langs('lfm2-350m-enjp')).toEqual(['en', 'ja']);
    for (const mid of ['hy-mt3-1.8b', 'hy-mt3-7b']) {
      expect(langs(mid)).toHaveLength(99);
      expect(new Set(langs(mid)).size).toBe(99);
      expect(langs(mid)).not.toContain('bs');
      for (const code of ['ja', 'fil', 'no', 'yue', 'kk', 'mn', 'cy']) expect(langs(mid), code).toContain(code);
    }
    for (const mid of ['index-translate-2b', 'index-translate-9b', 'hy-mt2-1.8b', 'qwen2.5-0.5b']) expect(langs(mid), mid).toEqual(['multi']);
  });

  it('licences: LFM2 asks for consent to the LFM Open License; Apache cards carry none', () => {
    const lfm = must(translateModel('lfm2-350m-enjp')).license;
    expect(lfm).toMatchObject({
      spdx: 'LicenseRef-LFM-Open-License-v1.0', requiresConsent: true, nonCommercial: false, attribution: 'Liquid AI',
      sourceRepo: 'LiquidAI/LFM2-350M-ENJP-MT',
      url: 'https://huggingface.co/LiquidAI/LFM2-350M-ENJP-MT-GGUF/blob/889c88c3d3681b4f342ae210a1d2a1369aba0e10/LICENSE',
    });
    for (const mid of ['hy-mt3-1.8b', 'hy-mt3-7b', 'index-translate-2b', 'index-translate-9b']) expect(must(translateModel(mid)).license, mid).toBeNull();
  });

  it('PLaMo 3 Translate: one Q4_K_M variant, its own tag format, its own languages', () => {
    const want = {
      'plamo3-translate-0.8b': [573_126_848, 'pfnet/plamo-3-translate-0.8b-GGUF/plamo-3-translate-0.8b-Q4_K_M.gguf', 17],
      'plamo3-translate-2b': [1_807_203_040, 'pfnet/plamo-3-translate-2b-GGUF/plamo-3-translate-2b-Q4_K_M.gguf', 18],
      'plamo3-translate-8b': [5_280_445_728, 'pfnet/plamo-3-translate-8b-GGUF/plamo-3-translate-8b-Q4_K_M.gguf', 19],
    } as const;
    for (const [mid, [bytes, artifact, order]] of Object.entries(want)) {
      const m = must(translateModel(mid));
      expect([mid, m.promptFamily, m.graphFamily, m.sizeBytes, m.sortOrder]).toEqual([mid, 'plamo', 'plamo3', bytes, order]);
      expect(m.deployments).toHaveLength(3);
      expect(m.deployments.every((d) => d.computeType === 'q4_k_m' && d.artifact === artifact && d.estBytes === bytes)).toBe(true);
      expect(tiersOf(m)).toEqual(new Set(['gpu-metal', 'gpu-vulkan', 'cpu']));
      expect(m.languages).toHaveLength(52);
      expect(new Set(m.languages).size).toBe(52);
      for (const code of ['ja', 'en', 'zh', 'ko', 'fil', 'ceb']) expect(m.languages, code).toContain(code);
      for (const code of ['fr', 'de']) expect(m.languages, code).toContain(code);
      for (const code of ['pt', 'tr', 'uk', 'yue']) expect(m.languages, code).not.toContain(code);
    }
  });

  it('PLaMo 3 Translate asks for consent to the PLaMo Community License, quoting its commercial-use terms', () => {
    const revisions = {
      'plamo3-translate-0.8b': ['0.8b', '7de4409f84a9d70e3a5e87b81e84883d49f77b58'],
      'plamo3-translate-2b': ['2b', 'caf0267797e8a4ae418e7d8c480746be2ea6040c'],
      'plamo3-translate-8b': ['8b', '724c63780fbdbd821c86d7b3378a630b10176246'],
    } as const;
    for (const [mid, [size, rev]] of Object.entries(revisions)) {
      const lic = must(translateModel(mid)).license;
      expect(lic, mid).toMatchObject({
        spdx: 'LicenseRef-PLaMo-Community-License', name: 'PLaMo Community License', requiresConsent: true,
        nonCommercial: false, attribution: 'Built with PLaMo', sourceRepo: `pfnet/plamo-3-translate-${size}`,
        url: `https://huggingface.co/pfnet/plamo-3-translate-${size}-GGUF/blob/${rev}/LICENSE/en`,
      });
      expect(lic?.notice).toContain('(i) Prior registration on PFN\'s official registration page (https://forms.gle/mTL8tBLrMYXKNZD56).');
      expect(lic?.notice).toContain('must not exceed 1 billion yen');
      expect(lic?.notice).toContain('internal use within the USER\'s organization');
      // The licence requires "Built with PLaMo" in the user interface: on the card itself, not only in the dialog.
      expect(lic?.credit).toBe('Built with PLaMo');
      expect(licenseDict(must(translateModel(mid)))?.credit).toBe('Built with PLaMo');
    }
    expect(licenseDict(must(translateModel('lfm2-350m-enjp')))).not.toHaveProperty('credit');
  });

  it('MiLMMT-46: Gemma 3 GGUFs, two quants each, its own plain prompt and its own languages', () => {
    const want = {
      'milmmt-46-1b': ['MiLMMT-46 1B', 806_057_408, 1_069_305_536, 'mradermacher/MiLMMT-46-1B-v1.0-GGUF/MiLMMT-46-1B-v1.0', 20, true],
      'milmmt-46-4b': ['MiLMMT-46 4B', 2_489_893_152, 4_130_401_312, 'mradermacher/MiLMMT-46-4B-v1.0-GGUF/MiLMMT-46-4B-v1.0', 21, false],
    } as const;
    for (const [mid, [name, q4, q8, stem, order, recommended]] of Object.entries(want)) {
      const m = must(translateModel(mid));
      const top = m.deployments.reduce((a, b) => (b.rank > a.rank ? b : a));
      expect([mid, m.name, m.promptFamily, m.graphFamily, top.computeType, m.sizeBytes, m.sortOrder, m.recommended])
        .toEqual([mid, name, 'milmmt', 'gemma3', 'q4_k_m', q4, order, recommended]);
      expect(new Set(m.deployments.map((d) => d.artifact))).toEqual(new Set([`${stem}.Q4_K_M.gguf`, `${stem}.Q8_0.gguf`]));
      expect(m.deployments.find((d) => d.computeType === 'q8_0')?.estBytes).toBe(q8);
      expect(tiersOf(m)).toEqual(new Set(['gpu-metal', 'gpu-vulkan', 'cpu']));
      expect(m.languages).toEqual(MILMMT_LANGUAGES);
      // Gemma terms, as the TranslateGemma card: no consent dialog.
      expect(m.license, mid).toBeNull();
    }
    // The prompt names every listed language as the model card spells it.
    expect([...MILMMT_LANGUAGES].sort()).toEqual(Object.keys(MILMMT_LANG_NAME).sort());
    for (const code of ['ja', 'en', 'zh', 'ko', 'yue', 'fil', 'no', 'my', 'km', 'lo']) expect(MILMMT_LANGUAGES, code).toContain(code);
    for (const code of ['uk', 'et', 'sw', 'mt']) expect(MILMMT_LANGUAGES, code).not.toContain(code);
  });

  // MiLMMT-46 1B joined on the owner's decision (2026-12-11), on the bench in the 2026-12-09 design's MiLMMT addendum.
  it('recommends Hunyuan-MT2 1.8B, PLaMo 3 Translate 0.8B and MiLMMT-46 1B, and nothing else', () => {
    expect(translateModels().filter((m) => m.recommended).map((m) => m.id))
      .toEqual(['hy-mt2-1.8b', 'plamo3-translate-0.8b', 'milmmt-46-1b']);
  });

  it('a row with no alternative quant has one variant', () => {
    const m = llmTranslateRow('qwen3.5-4b', 'X', 'qwen', 1, 'q4_k_m', 1, null, 0);
    expect(m.deployments).toHaveLength(3);
    expect(m.deployments.every((d) => d.computeType === 'q4_k_m' && d.rank === 2)).toBe(true);
  });

  it('cards keep their family together, newest generation first', () => {
    expect(translateModels().map((m) => [m.id, m.sortOrder])).toEqual([
      ['qwen2.5-0.5b', 1], ['qwen3-0.6b', 2], ['qwen3.5-0.8b', 3], ['qwen3.5-2b', 4], ['qwen3.5-4b', 5], ['translategemma-4b', 6],
      ['eurollm-1.7b', 7], ['hy-mt3-1.8b', 8], ['hy-mt3-7b', 9], ['hy-mt2-1.8b', 10], ['hy-mt2-7b', 11], ['hy-mt15-1.8b', 12],
      ['hy-mt15-7b', 13], ['index-translate-2b', 14], ['index-translate-9b', 15], ['lfm2-350m-enjp', 16],
      ['plamo3-translate-0.8b', 17], ['plamo3-translate-2b', 18], ['plamo3-translate-8b', 19], ['milmmt-46-1b', 20],
      ['milmmt-46-4b', 21],
    ]);
  });

  it("GGUF artifact naming keeps upstream's case quirks", () => {
    const artifact = (mid: string, quant: string) => GGUF_SOURCES[`${mid}|${quant}`].join('/');
    expect(artifact('qwen3.5-2b', 'q4_k_m')).toBe('unsloth/Qwen3.5-2B-GGUF/Qwen3.5-2B-Q4_K_M.gguf');
    expect(artifact('hy-mt2-7b', 'q8_0')).toBe('tencent/Hy-MT2-7B-GGUF/HY-MT2-7B-Q8_0.gguf');
    expect(artifact('hy-mt2-7b', 'q4_k_m')).toBe('tencent/Hy-MT2-7B-GGUF/Hy-MT2-7B-Q4_K_M.gguf');
  });

  it('splitArtifact', () => {
    expect(splitArtifact('mradermacher/translategemma-4b-it-GGUF/translategemma-4b-it.Q4_K_M.gguf')).toEqual(['mradermacher/translategemma-4b-it-GGUF', 'translategemma-4b-it.Q4_K_M.gguf']);
    expect(splitArtifact('Qwen/Qwen3-0.6B-GGUF')).toEqual(['Qwen/Qwen3-0.6B-GGUF', null]);
    expect(splitArtifact('org/repo/onnx/model.onnx')).toEqual(['org/repo', 'onnx/model.onnx']);
  });

  it('twenty-one rows, all native_translate, no Opus-MT', () => {
    const models = translateModels();
    expect(models).toHaveLength(21);
    expect(models.every((m) => m.deployments.every((d) => d.backend === 'native_translate'))).toBe(true);
    expect(translateModel('opus-mt-ja-en')).toBeNull();
  });

  it("the prompt family is not the graph family", () => {
    const fams = Object.fromEntries(translateModels().map((m) => [m.id, m.promptFamily]));
    expect([fams['qwen3.5-4b'], fams['eurollm-1.7b'], fams['hy-mt2-7b']]).toEqual(['qwen', 'qwen', 'hunyuan']);
    const graph = Object.fromEntries(translateModels().map((m) => [m.id, m.graphFamily]));
    expect([graph['eurollm-1.7b'], graph['qwen3-0.6b'], graph['translategemma-4b']]).toEqual(['llama', 'qwen3', 'gemma3']);
    expect(graph['qwen3.5-4b']).not.toBe('qwen');
  });

  // The renderer cannot see a card's prompt family, so it pins the cards that ignore a custom prompt by id
  // (TEMPLATE_OWNS_PROMPT). This keeps that list in step with the strategies.
  it('the renderer knows which cards ignore a custom prompt', () => {
    for (const m of TRANSLATE_MODELS) {
      const strategy = STRATEGIES[m.promptFamily];
      expect(strategy, m.id).toBeDefined();
      expect(supportsCustomPrompt(m.id), m.id).toBe(strategy.honoursCustomPrompt);
    }
  });
});

describe('every card', () => {
  it('exposes a numeric sizeBytes', () => {
    for (const m of allCards()) expect(Number.isInteger(m.sizeBytes), m.id).toBe(true);
  });

  it('size regression values', () => {
    expect(must(asrModel('sense-voice')).sizeBytes).toBe(252684608);
    expect(must(ttsModel('moss-tts-nano')).sizeBytes).toBe(193337984);
    expect(must(ttsModel('supertonic-3')).sizeBytes).toBe(312784196);
    expect(must(ttsModel('pocket-tts-en')).sizeBytes).toBe(127856704 + 6194424);
    expect(must(ttsModel('pocket-tts-de')).sizeBytes).toBe(127857184);
  });

  it('a deployment is for every platform by default', () => {
    const d = deployment('be', 'cpu', 'int8', 'repo', 1.0);
    expect(d.platforms).toEqual(['linux', 'windows', 'macos']);
    expect('requiresAppleSilicon' in d).toBe(false);
  });

  it('every shipped deployment is for every platform', () => {
    for (const m of allCards()) for (const d of m.deployments) expect(d.platforms, `${m.id} ${d.tier}`).toEqual(ALL_PLATFORMS);
  });

  it('has a graph family', () => {
    for (const m of allCards()) expect(m.graphFamily, m.id).toBeTruthy();
  });

  it("a TTS card's graph family is its audio.cpp family", () => {
    // A generated card's family may name one checkpoint (m5_tts_voiceclone); its graph is audio.cpp's family's.
    const graphOf = new Map(TTS_GENERATED_ROWS.map((r) => [r.id, r.graphFamily]));
    for (const m of ttsModels()) expect(m.graphFamily, m.id).toBe(graphOf.get(m.id) ?? m.family);
    expect(must(ttsModel('m5-tts-voiceclone')).graphFamily).toBe('m5_tts');
    expect(must(ttsModel('m5-tts-voiceclone')).family).toBe('m5_tts_voiceclone');
  });

  // inflect_v2 aborts inside ggml-vulkan on every text: no op recording, and its card is CPU-only (the planner test pins that).
  const NO_RECORDING = new Set(['inflect_v2', 'chotu_tts']);
  it('a family without an op recording is CPU-only (the exemption cannot outlive its reason)', () => {
    for (const m of ttsModels().filter((x) => NO_RECORDING.has(x.graphFamily))) expect([...new Set(m.deployments.map((d) => d.tier))], m.id).toEqual(['cpu']);
  });

  it('every TTS card has an op recording of the graph it runs', () => {
    for (const m of ttsModels().filter((x) => !NO_RECORDING.has(x.graphFamily))) {
      expect(fs.existsSync(path.join(REPO_ROOT, 'native', 'src', 'ops', `tts-${recordingFamily(m)}.ops`)), m.id).toBe(true);
    }
  });

  it('every offline recording of a streaming family is read by a card that loads offline', () => {
    const shipped = fs.readdirSync(path.join(REPO_ROOT, 'native', 'src', 'ops'))
      .map((f) => /^tts-(.+)\.offline\.ops$/.exec(f)?.[1]).filter((g): g is string => g !== undefined);
    const read = ttsModels().filter((m) => planConfig(m).ttsMode === 1).map((m) => m.graphFamily);
    expect([...new Set(shipped)].sort()).toEqual([...new Set(read)].sort());
  });

  it.skipIf(!fs.existsSync(path.join(CACHE, 'Qwen3-0.6B-Q8_0.gguf')))('a translation card\'s graph family is its GGUF header\'s architecture', async () => {
    expect((await readHeader(path.join(CACHE, 'Qwen3-0.6B-Q8_0.gguf'))).architecture).toBe(must(translateModel('qwen3-0.6b')).graphFamily);
  });

  it.each([
    ['whisper-tiny-Q8_0.gguf', 'whisper-tiny'],
    ['moonshine-streaming-tiny-Q8_0.gguf', 'moonshine-streaming-tiny'],
    ['cohere-transcribe-03-2026-Q4_K_M.gguf', 'cohere-transcribe-03-2026'],
    ['cohere-transcribe-2.0-Q4_K_M.gguf', 'cohere-transcribe-2.0'],
    ['cohere-transcribe-2.0-nano-Q4_K_M.gguf', 'cohere-transcribe-2.0-nano'],
    ['granite-speech-4.1-2b-nar-Q4_K_M.gguf', 'granite-speech-4.1-2b-nar'],
    ['granite-speech-5.0-470m-turboctc-Q8_0.gguf', 'granite-speech-5.0-470m-turboctc'],
  ])("an ASR card's graph family is its GGUF's architecture: %s", async (gguf, cardId) => {
    const p = path.join(CACHE, gguf);
    if (!fs.existsSync(p)) return;                       // cached model absent
    expect((await readHeader(p)).architecture).toBe(must(asrModel(cardId)).graphFamily);
  });

  it('the rung fallback sets cover the cached GGUFs, once integer tables are filtered out', async () => {
    if (!fs.existsSync(CACHE)) return;                   // no cached models
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.gguf')) files.push(p);
      }
    };
    walk(CACHE);
    let checked = 0;
    for (const p of files) {
      const name = path.basename(p).toLowerCase().replaceAll('-', '_');
      const rung = ['q4_k_m', 'q5_k_m', 'q6_k', 'q8_0', 'bf16', 'f16'].find((r) => name.includes(r));
      if (!rung) continue;
      const weights = [...(await readHeader(p)).tensorDtypes].filter((t) => WEIGHT_CAPABLE_DTYPES.has(t));
      expect(weights.length, p).toBeGreaterThan(0);
      expect(weights.filter((w) => !RUNG_FALLBACK_DTYPES[rung].has(w)), p).toEqual([]);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  }, 120_000);

  it('the weight-capable dtypes exclude every integer type', () => {
    for (const t of ['i8', 'i16', 'i32', 'i64', 'f64']) expect(WEIGHT_CAPABLE_DTYPES.has(t), t).toBe(false);
    for (const t of ['f32', 'f16', 'bf16', 'q4_K', 'q8_0', 'q6_K', 'mxfp4', 'iq4_nl', 'tq1_0']) expect(WEIGHT_CAPABLE_DTYPES.has(t), t).toBe(true);
    const known = new Set(Object.values(GGML_TYPE_NAMES));
    for (const t of ['i8', 'i16', 'i32', 'i64', 'f64']) known.delete(t);
    expect(WEIGHT_CAPABLE_DTYPES).toEqual(known);
    for (const [rung, dts] of Object.entries(RUNG_FALLBACK_DTYPES)) expect([...dts].filter((d) => !WEIGHT_CAPABLE_DTYPES.has(d)), rung).toEqual([]);
  });

  it("the widest fallback matches gen_ops_data.py's WIDEST_FALLBACK", () => {
    const text = fs.readFileSync(path.join(REPO_ROOT, 'native', 'cmake', 'gen_ops_data.py'), 'utf8');
    const m = /WIDEST_FALLBACK\s*=\s*(\d+)/.exec(text);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(RUNG_FALLBACK_DTYPES.q4_k_m.size);
  });

  it('tcRow refuses a quant key outside the ladder', () => {
    const row = tcRow('x', 'X', ['en'], 'handy-computer/x-gguf', 'x', 99, { Q8_0: 10, Q4_K_M: 5 }, { default: 'Q8_0' });
    expect(row.sizeBytes).toBe(10);
    expect(quantsOf(row)).toEqual(new Set(['q8_0', 'q4_k_m']));
    expect(() => tcRow('x', 'X', ['en'], 'handy-computer/x-gguf', 'x', 99, { BF16: 10, Q8_0: 10 }, { default: 'Q8_0' })).toThrow(/BF16/);
    expect(() => tcRow('x', 'X', ['en'], 'handy-computer/x-gguf', 'x', 99, { q8_0: 10 }, { default: 'q8_0' })).toThrow(/q8_0/);
    expect(() => tcRow('x', 'X', ['en'], 'handy-computer/x-gguf', 'x', 99, { Q8_0: 10 }, { default: 'Q4_K_M' })).toThrow(/include default 'Q4_K_M'; unknown=\[\]/);
  });

  it('every shipped rung has a fallback dtype set', () => {
    const rungs = new Set(allCards().flatMap((m) => m.deployments.map((d) => d.computeType)));
    expect([...rungs].filter((r) => !(r in RUNG_FALLBACK_DTYPES)).sort()).toEqual([]);
  });

  it('the divergent arch names are pinned to Arch::name', () => {
    const expected: Record<string, string> = {
      'cohere-transcribe-03-2026': 'cohere_asr',
      'granite-speech-4.1-2b': 'granite_speech',
      'granite-speech-4.1-2b-plus': 'granite_speech',
      'granite-4.0-1b-speech': 'granite_speech',
      'granite-speech-4.1-2b-nar': 'granite_speech_nar',
    };
    expect(Object.fromEntries(Object.keys(expected).map((mid) => [mid, must(asrModel(mid)).graphFamily]))).toEqual(expected);
    expect(asrModels().filter((m) => ['cohere', 'granite', 'granite_nar'].includes(m.graphFamily)).map((m) => m.id)).toEqual([]);
  });
});

describe('speech cards stream with their family (task #199)', () => {
  it('STREAMING_FAMILIES is the native list', () => {
    expect([...STREAMING_FAMILIES].sort()).toEqual([
      'audio8_tts', 'dots_tts_mf', 'dots_tts_soar', 'gradium_phonon', 'index_tts2', 'irodori_tts', 'kokoro_tts', 'lfm2_audio_en',
      'lfm2_audio_ja', 'lfm3_audio', 'm5_tts_customvoice', 'm5_tts_voiceclone', 'ming3_tts', 'moss_tts_nano', 'neutts', 'plapre',
      'pocket_tts', 'pocket_tts_small', 'qwen3_tts', 'soprano_tts', 'sopro_tts', 'supertonic', 'vibevoice', 'vibevoice_7b', 'voxcpm1',
      'voxcpm2', 'zonos3',
      'breeze_tts', 'fish_audio', 'voxtral_tts', 'zipvoice',
      'chotu_tts', 'gigaedge_tts', 'gradium_phonon_40m', 'irodori_tts_v5', 'libra_tts', 'qwen3_tts_custom',
    ].sort());
  });

  it('every speech card streams exactly when its family does, but the owner\'s whole-sentence cards', () => {
    for (const m of ttsModels()) expect(m.streaming, m.id).toBe(STREAMING_FAMILIES.has(m.family) && !OFFLINE_CARDS.includes(m.id));
  });

  it("the owner's whole-sentence cards are exactly the streaming families' offline cards, and load offline", () => {
    const offline = ttsModels().filter((m) => STREAMING_FAMILIES.has(m.family) && !m.streaming);
    expect(offline.map((m) => m.id).sort()).toEqual(OFFLINE_CARDS);
    for (const m of offline) expect(planConfig(m).ttsMode, m.id).toBe(1);
    // Their graph families' other cards keep streaming.
    for (const id of ['m5-tts-customvoice', 'vibevoice-1.5b']) expect(planConfig(must(ttsModel(id))).ttsMode, id).toBe(0);
  });

  it('a streaming card streams on a CPU exactly when its CPU replay passes (task #213, native/tests/bench/stutter.json)', () => {
    const stutter = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'native', 'tests', 'bench', 'stutter.json'), 'utf8')) as
      Record<string, { pass: boolean }>;
    const judged: string[] = [];
    for (const m of ttsModels().filter((x) => x.streaming)) {
      const row = Object.entries(stutter).find(([key]) => key.startsWith(`${m.id}@`) && key.endsWith('/cpu'));
      if (!row) continue;   // no CPU tier, or never replayed on a CPU
      judged.push(m.id);
      expect(m.cpuStreams, `${m.id}: CPU replay ${row[1].pass ? 'passes' : 'fails'}`).toBe(row[1].pass);
      const cpu = m.deployments.find((d) => d.tier === 'cpu');
      if (cpu) expect(planConfig(m, cpu).ttsMode, m.id).toBe(row[1].pass ? 0 : 1);
    }
    // Every streaming card with a CPU tier has a CPU row to be judged by, but batch 5's: until one is replayed it speaks whole
    // sentences on a CPU.
    const unjudged = ttsModels().filter((x) => x.streaming && BATCH5_TTS.includes(x.id as never) && !judged.includes(x.id));
    for (const m of unjudged) expect(m.cpuStreams, `${m.id}: streams on a CPU without a replay`).toBe(false);
    const cpuStreaming = ttsModels().filter((x) => x.streaming && x.deployments.some((d) => d.tier === 'cpu') && !unjudged.includes(x)).map((x) => x.id);
    expect(judged.sort()).toEqual(cpuStreaming.sort());
  });

  it('a card is checked against the recording of the graph it runs: the offline one exactly when it loads offline', () => {
    for (const m of ttsModels()) {
      expect(recordingFamily(m), m.id).toBe(planConfig(m).ttsMode === 1 ? `${m.graphFamily}${OFFLINE_RECORDING}` : m.graphFamily);
    }
    expect(recordingFamily(must(ttsModel('m5-tts-voiceclone')))).toBe('m5_tts.offline');
    expect(recordingFamily(must(ttsModel('m5-tts-customvoice')))).toBe('m5_tts');
    expect(recordingFamily(must(ttsModel('vibevoice-7b')))).toBe('vibevoice.offline');
    expect(recordingFamily(must(ttsModel('vibevoice-1.5b')))).toBe('vibevoice');
    expect(recordingFamily(must(ttsModel('omnivoice-0.6b')))).toBe('omnivoice');   // offline by family: its one recording
    for (const m of [...asrModels(), ...translateModels()]) expect(recordingFamily(m), m.id).toBe(m.graphFamily);
    for (const m of ttsModels().filter((x) => x.streaming)) expect(recordingFamily(m).endsWith(OFFLINE_RECORDING), m.id).toBe(false);
  });

  it("a card's streaming: false switches it back to offline", () => {
    const row = TTS_GENERATED_ROWS.find((r) => STREAMING_FAMILIES.has(cardOverride(r.id)?.family ?? '') && cardOverride(r.id)?.streaming !== false)!;
    expect(generatedCard(row).streaming).toBe(true);
    expect(generatedCard(row, { ...cardOverride(row.id)!, streaming: false }).streaming).toBe(false);
  });
});

describe('Pocket TTS asks for consent and credits Kyutai', () => {
  const NAMES: Record<string, string> = {
    'pocket-tts-en': 'Pocket TTS (English) · Kyutai', 'pocket-tts-de': 'Pocket TTS (German) · Kyutai',
    'pocket-tts-es': 'Pocket TTS (Spanish) · Kyutai', 'pocket-tts-it': 'Pocket TTS (Italian) · Kyutai',
    'pocket-tts-pt': 'Pocket TTS (Portuguese) · Kyutai',
  };
  it.each([...POCKET_IDS, 'pocket-tts-small-18m'])('%s carries the Kyutai licence with the verbatim notice', (id) => {
    const lic = must(licenseDict(must(ttsModel(id))));
    expect(lic).toEqual(KYUTAI_LICENSE);
    expect(lic.notice).toBe(KYUTAI_NOTICE);
  });
  it('the five hand-written cards end with "· Kyutai" and keep their ids', () => {
    for (const [id, name] of Object.entries(NAMES)) expect(must(ttsModel(id)).name, id).toBe(name);
    expect(ttsModels().filter((m) => m.family === 'pocket_tts').map((m) => m.id)).toEqual([...POCKET_IDS]);
  });
  it('both families share one licence object, and no other card gained a notice', () => {
    expect(must(ttsModel('pocket-tts-en')).license).toBe(must(ttsModel('pocket-tts-small-18m')).license);
    for (const m of ttsModels()) if (m.family !== 'pocket_tts' && m.family !== 'pocket_tts_small' && !BATCH4_TTS.includes(m.id as never) && !BATCH5_CONSENT.has(m.id)) expect(m.license?.notice, m.id).toBeUndefined();
  });
});


describe('which speech families honour speed', () => {
  // The native engine passes speed / speaking_rate to some families only; the renderer hides its slider for the rest.
  // Read the real block, so the two lists cannot drift.
  const cppSpeedFamilies = (): Set<string> => {
    const src = fs.readFileSync(path.join(__dirname, '../../../native/src/sk_tts_request.cpp'), 'utf8');
    const out = new Set<string>();
    for (const raw of src.split('\n')) {
      const line = raw.replace(/\/\/.*$/, '');
      if (!/p\.options\["(speed|speaking_rate)"\]/.test(line)) continue;
      for (const m of line.matchAll(/\bis\(f, "([a-z0-9_]+)"\)/g)) out.add(m[1]);
      if (/\bis_sanotts\(f\)/.test(line)) out.add('sanotts');
    }
    return out;
  };
  it('SPEED_FAMILIES equals the families sk_tts_request.cpp passes speed to', () => {
    const cpp = cppSpeedFamilies();
    expect(cpp.size).toBeGreaterThan(0);
    expect([...SPEED_FAMILIES].sort()).toEqual([...cpp].sort());
  });
  it('appliedSpeed returns the speed for those families and 1 for the rest', () => {
    expect(appliedSpeed('kokoro_tts', 1.5)).toBe(1.5);
    expect(appliedSpeed('qwen3_tts', 1.5)).toBe(1);
    expect(appliedSpeed(undefined, 1.5)).toBe(1);
  });
  // The names a card loads by (the table's first column) and the engine family each resolves to (its second): sanoTTS has
  // two names, one per graph, both of the engine family `sanotts`.
  const cppLoadFamilies = (): Map<string, string> => {
    const src = fs.readFileSync(path.join(__dirname, '../../../native/src/sk_tts_request.cpp'), 'utf8');
    const out = new Map<string, string>();
    for (const m of src.matchAll(/^\s*\{"([a-z0-9_]+)",\s*"([a-z0-9_]+)",\s*Task::Tts,/gm)) out.set(m[1], m[2]);
    return out;
  };
  it('every load family resolves to an engine family that honours speed exactly when the engine passes it', () => {
    const loads = cppLoadFamilies();
    const cpp = cppSpeedFamilies();
    expect(loads.get('sanotts_nano')).toBe('sanotts');
    expect(loads.get('sanotts_piperlite')).toBe('sanotts');
    for (const [load, engine] of loads) expect(honoursSpeed(load), load).toBe(cpp.has(engine));
  });
  it('a sanoTTS card carries speed under either of its load names', () => {
    const sano = ttsModels().filter((m) => m.id.startsWith('sanotts-'));
    expect(new Set(sano.map((m) => m.family))).toEqual(new Set(['sanotts_nano', 'sanotts_piperlite']));
    for (const m of sano) expect(m.speed, m.id).toBe(true);
    expect(appliedSpeed('sanotts_nano', 1.5)).toBe(1.5);
    expect(appliedSpeed('sanotts_piperlite', 1.5)).toBe(1.5);
  });
  it('every speech card carries speed by its family', () => {
    for (const m of ttsModels()) expect(m.speed, m.id).toBe(honoursSpeed(m.family));
    expect(ttsModels().some((m) => m.speed)).toBe(true);
    expect(ttsModels().some((m) => !m.speed)).toBe(true);
  });
});
