/**
 * The translation cards (port of the translate half of sidecar/sokuji_sidecar/catalog.py): every card is a GGUF LLM
 * on the native_translate backend (the addon's llama.cpp runtime), one or two quant variants, three tiers each.
 */
import { LFM_LICENSE } from './ttsOverrides';
import { deployment, license, translateModelCard, type Deployment, type License, type TranslateModel } from './types';

/** "org/repo/path/to/file" → ["org/repo", "path/to/file"]; a plain repo → [repo, null]. */
export function splitArtifact(artifact: string): [repo: string, file: string | null] {
  const parts = artifact.split('/');
  if (parts.length > 2) return [parts.slice(0, 2).join('/'), parts.slice(2).join('/')];
  return [artifact, null];
}

// Upstream sources for the LLM translate cards' GGUF quants: (card_id, quant) ->
// (upstream repo, exact filename). Verified 2026-07-03 (Task-14 dry run + HF API
// size fetch). Upstream GGUF repos hold many quants each, so we must pin the
// exact filename per card-variant rather than snapshot-downloading the repo.
// NOTE the tencent filename case quirks are REAL upstream data (7B Q8 is
// `HY-MT2-...` while its siblings are `Hy-MT2-...`) — kept verbatim.
/** Keyed `${cardId}|${quant}`. */
export const GGUF_SOURCES: Readonly<Record<string, readonly [repo: string, file: string]>> = {
  'qwen2.5-0.5b|q8_0': ['Qwen/Qwen2.5-0.5B-Instruct-GGUF', 'qwen2.5-0.5b-instruct-q8_0.gguf'],
  'qwen2.5-0.5b|q4_k_m': ['Qwen/Qwen2.5-0.5B-Instruct-GGUF', 'qwen2.5-0.5b-instruct-q4_k_m.gguf'],
  'qwen3-0.6b|q8_0': ['Qwen/Qwen3-0.6B-GGUF', 'Qwen3-0.6B-Q8_0.gguf'],
  'qwen3-0.6b|q4_k_m': ['unsloth/Qwen3-0.6B-GGUF', 'Qwen3-0.6B-Q4_K_M.gguf'],
  'qwen3.5-0.8b|q4_k_m': ['unsloth/Qwen3.5-0.8B-GGUF', 'Qwen3.5-0.8B-Q4_K_M.gguf'],
  'qwen3.5-0.8b|q8_0': ['unsloth/Qwen3.5-0.8B-GGUF', 'Qwen3.5-0.8B-Q8_0.gguf'],
  'qwen3.5-2b|q4_k_m': ['unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q4_K_M.gguf'],
  'qwen3.5-2b|q8_0': ['unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q8_0.gguf'],
  'qwen3.5-4b|q4_k_m': ['unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q4_K_M.gguf'],
  'qwen3.5-4b|q8_0': ['unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q8_0.gguf'],
  'translategemma-4b|q4_k_m': ['mradermacher/translategemma-4b-it-GGUF', 'translategemma-4b-it.Q4_K_M.gguf'],
  'translategemma-4b|q8_0': ['mradermacher/translategemma-4b-it-GGUF', 'translategemma-4b-it.Q8_0.gguf'],
  // utter-project publishes no GGUFs of its own; mradermacher's are the same
  // community source the TranslateGemma rows already use.
  'eurollm-1.7b|q4_k_m': ['mradermacher/EuroLLM-1.7B-Instruct-GGUF', 'EuroLLM-1.7B-Instruct.Q4_K_M.gguf'],
  'eurollm-1.7b|q8_0': ['mradermacher/EuroLLM-1.7B-Instruct-GGUF', 'EuroLLM-1.7B-Instruct.Q8_0.gguf'],
  'hy-mt2-1.8b|q4_k_m': ['tencent/Hy-MT2-1.8B-GGUF', 'Hy-MT2-1.8B-Q4_K_M.gguf'],
  'hy-mt2-1.8b|q8_0': ['tencent/Hy-MT2-1.8B-GGUF', 'Hy-MT2-1.8B-Q8_0.gguf'],
  'hy-mt2-7b|q4_k_m': ['tencent/Hy-MT2-7B-GGUF', 'Hy-MT2-7B-Q4_K_M.gguf'],
  'hy-mt2-7b|q8_0': ['tencent/Hy-MT2-7B-GGUF', 'HY-MT2-7B-Q8_0.gguf'],
  'hy-mt15-1.8b|q4_k_m': ['tencent/HY-MT1.5-1.8B-GGUF', 'HY-MT1.5-1.8B-Q4_K_M.gguf'],
  'hy-mt15-1.8b|q8_0': ['tencent/HY-MT1.5-1.8B-GGUF', 'HY-MT1.5-1.8B-Q8_0.gguf'],
  'hy-mt15-7b|q4_k_m': ['tencent/HY-MT1.5-7B-GGUF', 'HY-MT1.5-7B-Q4_K_M.gguf'],
  'hy-mt15-7b|q8_0': ['tencent/HY-MT1.5-7B-GGUF', 'HY-MT1.5-7B-Q8_0.gguf'],
  // Added after the port (2026-12-09; sizes from the HF API).
  'hy-mt3-1.8b|q4_k_m': ['tencent/Hy-MT3-1.8B-GGUF', 'Hy-MT3-1.8B-Q4_K_M.gguf'],
  'hy-mt3-1.8b|q8_0': ['tencent/Hy-MT3-1.8B-GGUF', 'Hy-MT3-1.8B-Q8_0.gguf'],
  'hy-mt3-7b|q4_k_m': ['tencent/Hy-MT3-7B-GGUF', 'Hy-MT3-7B-Q4_K_M.gguf'],
  'hy-mt3-7b|q8_0': ['tencent/Hy-MT3-7B-GGUF', 'Hy-MT3-7B-Q8_0.gguf'],
  'index-translate-2b|q4_k_m': ['IndexTeam/Index-Translate-2B-GGUF', 'Index-Translate-2B.Q4_K_M.gguf'],
  'index-translate-2b|q8_0': ['IndexTeam/Index-Translate-2B-GGUF', 'Index-Translate-2B.Q8_0.gguf'],
  'index-translate-9b|q4_k_m': ['IndexTeam/Index-Translate-9B-GGUF', 'Index-Translate-9B.Q4_K_M.gguf'],
  'index-translate-9b|q8_0': ['IndexTeam/Index-Translate-9B-GGUF', 'Index-Translate-9B.Q8_0.gguf'],
  'lfm2-350m-enjp|q8_0': ['LiquidAI/LFM2-350M-ENJP-MT-GGUF', 'LFM2-350M-ENJP-MT-Q8_0.gguf'],
  'lfm2-350m-enjp|q4_k_m': ['LiquidAI/LFM2-350M-ENJP-MT-GGUF', 'LFM2-350M-ENJP-MT-Q4_K_M.gguf'],
  // PLaMo publishes no Q8_0; Q4_K_M is its largest k-quant.
  'plamo3-translate-0.8b|q4_k_m': ['pfnet/plamo-3-translate-0.8b-GGUF', 'plamo-3-translate-0.8b-Q4_K_M.gguf'],
  'plamo3-translate-2b|q4_k_m': ['pfnet/plamo-3-translate-2b-GGUF', 'plamo-3-translate-2b-Q4_K_M.gguf'],
  'plamo3-translate-8b|q4_k_m': ['pfnet/plamo-3-translate-8b-GGUF', 'plamo-3-translate-8b-Q4_K_M.gguf'],
  // Xiaomi publishes no GGUFs of MiLMMT-46; mradermacher's are the community source the TranslateGemma rows use.
  'milmmt-46-1b|q4_k_m': ['mradermacher/MiLMMT-46-1B-v1.0-GGUF', 'MiLMMT-46-1B-v1.0.Q4_K_M.gguf'],
  'milmmt-46-1b|q8_0': ['mradermacher/MiLMMT-46-1B-v1.0-GGUF', 'MiLMMT-46-1B-v1.0.Q8_0.gguf'],
  'milmmt-46-4b|q4_k_m': ['mradermacher/MiLMMT-46-4B-v1.0-GGUF', 'MiLMMT-46-4B-v1.0.Q4_K_M.gguf'],
  'milmmt-46-4b|q8_0': ['mradermacher/MiLMMT-46-4B-v1.0-GGUF', 'MiLMMT-46-4B-v1.0.Q8_0.gguf'],
};

// Sizes are the exact upstream GGUF file byte counts (HF API size fetch,
// 2026-07-03 — see _GGUF_SOURCES). The 13 Opus-MT (CTranslate2) rows that used
// to live here were removed in slice 3 along with the ct2_opus_translate
// backend and the ctranslate2 dependency: translation now runs entirely
// through native_translate (sokuji_native's in-process llama.cpp runtime).
function ggufArtifact(mid: string, quant: string): string {
  const source = GGUF_SOURCES[`${mid}|${quant}`];
  if (!source) throw new Error(`no GGUF source for (${mid}, ${quant})`);
  return `${source[0]}/${source[1]}`;
}

/**
 * A GGUF LLM translate card: the native_translate backend, one or two GGUF quant variants (`altQuant` null for a model
 * published in one quant only), three tiers each (gpu-metal / gpu-vulkan / cpu). The same GGUF serves every tier;
 * rank 2.0 marks the default quant. Plan order across tiers is the planner's TIER_RANK (gpu-metal 3.0 > gpu-vulkan 2.5 >
 * cpu 1.0), not this list's. `family` selects the prompt strategy (PlanConfig.promptFamily); `arch` is llama.cpp's
 * general.architecture for this GGUF (graphFamily) — unrelated to `family`, which is a prompt strategy, not a graph.
 * `languages` is the model's own list in the app's codes (['multi'] = any); a card is offered for a pair only when both
 * languages are in it.
 */
export function llmTranslateRow(
  mid: string, name: string, family: string, sortOrder: number,
  defaultQuant: string, defaultBytes: number, altQuant: string | null, altBytes: number,
  opts: {
    recommended?: boolean; disableThinking?: boolean; appendNoThink?: boolean; arch?: string;
    languages?: readonly string[]; license?: License;
  } = {},
): TranslateModel {
  const { recommended = false, disableThinking = false, appendNoThink = false, arch = '', languages = ['multi'], license } = opts;
  const variants: Array<readonly [string, number, number]> = [[defaultQuant, defaultBytes, 2.0]];
  if (altQuant !== null) variants.push([altQuant, altBytes, 1.0]);
  const deps: Deployment[] = [];
  for (const [quant, nbytes, rank] of variants) {
    const artifact = ggufArtifact(mid, quant);
    for (const tier of ['gpu-metal', 'gpu-vulkan', 'cpu']) deps.push(deployment('native_translate', tier, quant, artifact, rank, { estBytes: nbytes }));
  }
  return translateModelCard(mid, name, languages, deps, {
    recommended, sortOrder, sizeBytes: defaultBytes, disableThinking, appendNoThink, promptFamily: family, graphFamily: arch,
    ...(license ? { license } : {}),
  });
}

/**
 * Hy-MT3's 102 languages (its model card) in the app's codes: Traditional Chinese folds into zh, the Arabic- and
 * Cyrillic-script Kazakh and Mongolian into kk and mn, Norwegian (nb) is no, Filipino (tl) is fil.
 */
export const HY_MT3_LANGUAGES: readonly string[] = [
  'zh', 'en', 'fr', 'pt', 'es', 'ja', 'tr', 'ru', 'ar', 'ko', 'th', 'it', 'de', 'vi', 'ms', 'id', 'fil', 'hi', 'pl', 'cs',
  'nl', 'km', 'my', 'fa', 'gu', 'ur', 'te', 'mr', 'he', 'bn', 'ta', 'uk', 'bo', 'kk', 'mn', 'ug', 'yue', 'el', 'ro', 'hu',
  'bg', 'sr', 'hr', 'sk', 'sl', 'sq', 'mk', 'be', 'lt', 'lv', 'et', 'fi', 'sv', 'da', 'no', 'nn', 'is', 'ga', 'gd', 'cy',
  'ca', 'gl', 'eu', 'af', 'lb', 'mt', 'eo', 'yi', 'hy', 'ka', 'az', 'uz', 'ky', 'tk', 'tg', 'tt', 'ba', 'ku', 'ckb', 'ps',
  'ne', 'si', 'pa', 'sd', 'as', 'or', 'kn', 'ml', 'sa', 'lo', 'jv', 'su', 'ceb', 'war', 'sw', 'am', 'so', 'mg', 'ht',
];

/** PLaMo 3 Translate's languages (its model card) in the app's codes: Tagalog is fil, Simplified Chinese is zh. */
export const PLAMO_LANGUAGES: readonly string[] = [
  'ar', 'az', 'be', 'bg', 'bn', 'ca', 'ceb', 'de', 'en', 'es', 'et', 'eu', 'fa', 'fil', 'fr', 'gu', 'he', 'hi', 'hr',
  'hu', 'hy', 'id', 'it', 'ja', 'jv', 'ka', 'kk', 'km', 'ko', 'lt', 'lv', 'ml', 'mr', 'ms', 'my', 'ne', 'nl', 'pa', 'pl',
  'ru', 'si', 'sk', 'sl', 'sr', 'sw', 'ta', 'te', 'th', 'ur', 'uz', 'vi', 'zh',
];

/**
 * MiLMMT-46's languages (its model card) in the app's codes: Tagalog is fil, Burmese my, Cantonese yue, Simplified
 * Chinese zh. Its 46th, Traditional Chinese, has no code of its own in the app.
 */
export const MILMMT_LANGUAGES: readonly string[] = [
  'ar', 'az', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'fa', 'fi', 'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it',
  'ja', 'kk', 'km', 'ko', 'lo', 'ms', 'my', 'no', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'ta', 'th', 'fil', 'tr',
  'ur', 'uz', 'vi', 'yue', 'zh',
];

/**
 * The PLaMo Community License's terms for commercial use, verbatim from its English text (Article 1 (10) and Article 3
 * (3)): the consent dialog quotes them because they bind whoever downloads the model.
 */
export const PLAMO_NOTICE =
  'Article 1 (10): "COMMERCIAL PURPOSE" means any use beyond personal or academic use, namely use in business or for profit. '
  + 'Notably, COMMERCIAL PURPOSE also includes usage for developing, modifying, or providing the USER\'s products, services, or '
  + 'business (including through hosting services or APIs), and internal use within the USER\'s organization. '
  + 'Article 3 (3): The USER may utilize the MODEL MATERIALS (including creating and using DERIVED MODEL based on the MODEL) '
  + 'for COMMERCIAL PURPOSE only if the USER satisfies all of the following conditions. If the USER fails to meet any of these '
  + 'conditions, the USER may no longer use the MODEL MATERIALS for COMMERCIAL PURPOSE at that time, and must obtain a new '
  + 'commercial license from PFN if the USER wishes to use the MODEL MATERIALS for COMMERCIAL PURPOSE. '
  + '(i) Prior registration on PFN\'s official registration page (https://forms.gle/mTL8tBLrMYXKNZD56). '
  + '(ii) The revenue or sales of the USER or any of its affiliates for the most recent fiscal year must not exceed 1 billion '
  + 'yen (converted to the local currency of the USER\'s jurisdiction).';

/** The licence ships as LICENSE/en and LICENSE/ja; the URL points at the English text at the pinned revision. */
const PLAMO_LICENSE = (size: string, revision: string): License => license({
  spdx: 'LicenseRef-PLaMo-Community-License',
  name: 'PLaMo Community License',
  url: `https://huggingface.co/pfnet/plamo-3-translate-${size}-GGUF/blob/${revision}/LICENSE/en`,
  nonCommercial: false,
  sourceRepo: `pfnet/plamo-3-translate-${size}`,
  // The licence requires "Built with PLaMo" in the user interface of anything built with the model: the consent dialog
  // shows the attribution, the card the credit.
  attribution: 'Built with PLaMo',
  notice: PLAMO_NOTICE,
  credit: 'Built with PLaMo',
});

// "Recommended" sits on Hunyuan-MT2 1.8B and PLaMo 3 Translate 0.8B (2026-12-09), the best quality for their size
// on the bench; until then it was on the two Qwen cards below, the weakest translators in the list.
export const TRANSLATE_MODELS: readonly TranslateModel[] = [
  llmTranslateRow(
    'qwen2.5-0.5b',
    'Qwen 2.5 0.5B',
    'qwen',
    1,
    'q8_0',
    675_710_816,
    'q4_k_m',
    491_400_032,
    { arch: 'qwen2' },
  ),
  llmTranslateRow(
    'qwen3-0.6b',
    'Qwen 3 0.6B',
    'qwen',
    2,
    'q8_0',
    639_446_688,
    'q4_k_m',
    396_705_472,
    { disableThinking: true, appendNoThink: true, arch: 'qwen3' },
  ),
  llmTranslateRow(
    'qwen3.5-0.8b',
    'Qwen 3.5 0.8B',
    'qwen',
    3,
    'q4_k_m',
    532_517_120,
    'q8_0',
    811_843_840,
    { disableThinking: true, arch: 'qwen35' },
  ),
  llmTranslateRow(
    'qwen3.5-2b',
    'Qwen 3.5 2B',
    'qwen',
    4,
    'q4_k_m',
    1_280_835_840,
    'q8_0',
    2_012_012_800,
    { disableThinking: true, arch: 'qwen35' },
  ),
  // Same family and thinking handling as the 0.8B / 2B rows: Qwen3.5 has
  // no /no_think soft switch, so only the empty-<think> prefill applies.
  // The GGUF's text tower loads without the vision mmproj (added 2026-09-03).
  llmTranslateRow(
    'qwen3.5-4b',
    'Qwen 3.5 4B',
    'qwen',
    5,
    'q4_k_m',
    2_740_937_888,
    'q8_0',
    4_482_403_488,
    { disableThinking: true, arch: 'qwen35' },
  ),
  llmTranslateRow(
    'translategemma-4b',
    'TranslateGemma 4B',
    'gemma',
    6,
    'q4_k_m',
    2_489_909_760,
    'q8_0',
    4_130_417_920,
    { arch: 'gemma3' },
  ),
  // EuroLLM-1.7B-Instruct (utter-project, Apache-2.0): a translation-tuned
  // Llama-architecture model covering 35 languages (the EU set plus zh, ja,
  // ko, ru, uk, ar, hi). Its chat template is ChatML, which is what the
  // "qwen" strategy renders; no thinking mode. 4096-token context
  // (added 2026-09-03).
  llmTranslateRow(
    'eurollm-1.7b',
    'EuroLLM 1.7B',
    'qwen',
    7,
    'q4_k_m',
    1_045_157_088,
    'q8_0',
    1_763_775_712,
    { arch: 'llama' },
  ),
  // Hy-MT3 (Tencent, Apache-2.0; added 2026-12-09): the Hunyuan line's third generation, 102 languages. The 1.8B is
  // the same dense architecture as Hy-MT2 1.8B, so it shares that card's rendered template (see 'hunyuan-1.8b').
  llmTranslateRow(
    'hy-mt3-1.8b',
    'Hunyuan-MT3 1.8B',
    'hunyuan-1.8b',
    8,
    'q4_k_m',
    1_348_432_160,
    'q8_0',
    1_908_528_448,
    { arch: 'hunyuan-dense', languages: HY_MT3_LANGUAGES },
  ),
  llmTranslateRow(
    'hy-mt3-7b',
    'Hunyuan-MT3 7B',
    'hunyuan',
    9,
    'q4_k_m',
    5_145_531_232,
    'q8_0',
    8_725_748_608,
    { arch: 'hunyuan-dense', languages: HY_MT3_LANGUAGES },
  ),
  // The 1.8B Hunyuan GGUFs render through 'hunyuan-1.8b': llama.cpp mistakes their chat template for the VL one and
  // drops the assistant turn, so the strategy renders the template itself.
  llmTranslateRow(
    'hy-mt2-1.8b',
    'Hunyuan-MT2 1.8B',
    'hunyuan-1.8b',
    10,
    'q4_k_m',
    1_133_080_448,
    'q8_0',
    1_908_528_192,
    { recommended: true, arch: 'hunyuan-dense' },
  ),
  llmTranslateRow(
    'hy-mt2-7b',
    'Hunyuan-MT2 7B',
    'hunyuan',
    11,
    'q4_k_m',
    4_624_648_896,
    'q8_0',
    7_981_928_896,
    { arch: 'hunyuan-dense' },
  ),
  llmTranslateRow(
    'hy-mt15-1.8b',
    'Hunyuan-MT1.5 1.8B',
    'hunyuan-1.8b',
    12,
    'q4_k_m',
    1_133_080_512,
    'q8_0',
    1_908_528_288,
    { arch: 'hunyuan-dense' },
  ),
  llmTranslateRow(
    'hy-mt15-7b',
    'Hunyuan-MT1.5 7B',
    'hunyuan',
    13,
    'q4_k_m',
    4_624_649_312,
    'q8_0',
    7_981_929_344,
    { arch: 'hunyuan-dense' },
  ),
  // Index-Translate (IndexTeam, Apache-2.0; added 2026-12-09): Qwen3.5 fine-tunes for translation. Same thinking
  // handling as the Qwen 3.5 rows.
  llmTranslateRow(
    'index-translate-2b',
    'Index-Translate 2B',
    'qwen',
    14,
    'q4_k_m',
    1_312_164_352,
    'q8_0',
    2_076_674_560,
    { disableThinking: true, arch: 'qwen35' },
  ),
  llmTranslateRow(
    'index-translate-9b',
    'Index-Translate 9B',
    'qwen',
    15,
    'q4_k_m',
    5_780_090_304,
    'q8_0',
    9_786_060_224,
    { disableThinking: true, arch: 'qwen35' },
  ),
  // LFM2-350M-ENJP-MT (Liquid AI, LFM Open License v1.0; added 2026-12-09): English and Japanese only, prompted with
  // its own one-line system instruction. Q8_0 is the default: at 350M the Q4 saving is small and costs quality.
  llmTranslateRow(
    'lfm2-350m-enjp',
    'LFM2 350M EN↔JA',
    'lfm2-enjp',
    16,
    'q8_0',
    379_215_648,
    'q4_k_m',
    229_310_240,
    {
      arch: 'lfm2',
      languages: ['en', 'ja'],
      license: LFM_LICENSE('LiquidAI/LFM2-350M-ENJP-MT-GGUF', '889c88c3d3681b4f342ae210a1d2a1369aba0e10', 'LiquidAI/LFM2-350M-ENJP-MT'),
    },
  ),
  // PLaMo 3 Translate (Preferred Networks, PLaMo Community License; added 2026-12-09): fed in its own tag format, so it
  // ignores the app's prompt; one quant (Q4_K_M) per size.
  llmTranslateRow(
    'plamo3-translate-0.8b',
    'PLaMo 3 Translate 0.8B',
    'plamo',
    17,
    'q4_k_m',
    573_126_848,
    null,
    0,
    {
      recommended: true, arch: 'plamo3', languages: PLAMO_LANGUAGES,
      license: PLAMO_LICENSE('0.8b', '7de4409f84a9d70e3a5e87b81e84883d49f77b58'),
    },
  ),
  llmTranslateRow(
    'plamo3-translate-2b',
    'PLaMo 3 Translate 2B',
    'plamo',
    18,
    'q4_k_m',
    1_807_203_040,
    null,
    0,
    { arch: 'plamo3', languages: PLAMO_LANGUAGES, license: PLAMO_LICENSE('2b', 'caf0267797e8a4ae418e7d8c480746be2ea6040c') },
  ),
  llmTranslateRow(
    'plamo3-translate-8b',
    'PLaMo 3 Translate 8B',
    'plamo',
    19,
    'q4_k_m',
    5_280_445_728,
    null,
    0,
    { arch: 'plamo3', languages: PLAMO_LANGUAGES, license: PLAMO_LICENSE('8b', '724c63780fbdbd821c86d7b3378a630b10176246') },
  ),
  // MiLMMT-46 (Xiaomi, 2026-08): Gemma 3 1B / 4B trained for translation in 46 languages, prompted with its model card's
  // plain text (the 'milmmt' strategy). Gemma terms, as TranslateGemma. Its 12B is left out for size.
  llmTranslateRow(
    'milmmt-46-1b',
    'MiLMMT-46 1B',
    'milmmt',
    20,
    'q4_k_m',
    806_057_408,
    'q8_0',
    1_069_305_536,
    { recommended: true, arch: 'gemma3', languages: MILMMT_LANGUAGES },
  ),
  llmTranslateRow(
    'milmmt-46-4b',
    'MiLMMT-46 4B',
    'milmmt',
    21,
    'q4_k_m',
    2_489_893_152,
    'q8_0',
    4_130_401_312,
    { arch: 'gemma3', languages: MILMMT_LANGUAGES },
  ),
];

export function translateModels(): TranslateModel[] {
  return [...TRANSLATE_MODELS];
}

export function translateModel(modelId: string): TranslateModel | null {
  return TRANSLATE_MODELS.find((m) => m.id === modelId) ?? null;
}
