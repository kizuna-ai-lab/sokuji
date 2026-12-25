/**
 * Speech cards generated from audio.cpp's model specs (spec docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md
 * §6-§10): what the specs cannot say, by hand. The generator (scripts/tts-catalog/generate.ts) reads this table to know
 * which spec packages make which card; tts.ts reads it again at run time for each card's behaviour, and merges it with
 * the generated file data (ttsGenerated.ts) by card id. Values are cited per family from
 * work/native-ggml1/batch1-facts.md (Alan's workspace), which cites audio.cpp's sources line by line.
 *
 * `family` is what the card passes to sk_tts_load: the audio.cpp family, or one of its checkpoints where they behave
 * differently (native/src/sk_tts_request.cpp has the same names and the same preset lists).
 */
import { license, type License } from './types';

export interface TtsCardOverride {
  readonly id: string;
  readonly name: string;
  /** sk_tts_load's family string. */
  readonly family: string;
  /** Which of the spec's packages make this card (their precisions become its quant ladder). */
  readonly packages: RegExp;
  /** Replaces the spec's languages (a spec listing full names or "auto"); absent = the spec's ISO codes. */
  readonly languages?: readonly string[];
  /** Languages the spec claims that the card does not list, each with its reason (spec §11). Not for a language the
   * card speaks badly: that one stays listed and shows its F grade (owner, 2026-11-28); only for one it cannot run. */
  readonly dropLanguages?: Readonly<Record<string, string>>;
  /** The language sk_tts_load gets for this card (sanoTTS: a voice speaks only the language it was trained for). */
  readonly loadLanguage?: string;
  readonly clones: boolean;
  readonly transcriptRequired?: boolean;
  /** Cannot speak without a reference clip (joins VOICE_REQUIRED_FAMILIES). */
  readonly voiceRequired?: boolean;
  readonly sampleRate: number;
  /** Built-in voice names, default first; the same lists as sk_tts_request.cpp's static_presets. */
  readonly presets?: readonly string[];
  readonly license?: License;
  /** quant → that rung's GGUF header dtype set, tagged as weightDtypes tags it (a dtype only vectors hold:
   * ":vector"), read from the real file. Before download it stands in for the rung's deliberately wide fallback,
   * where that fallback would refuse a device the file runs on (cosyvoice3 q8_0: its bf16 is norms only). */
  readonly headerDtypes?: Readonly<Record<string, readonly string[]>>;
  /** Files the card needs from elsewhere in its repo, as repo-root paths (miotts: its MioCodec GGUF). The generator sizes
   * them at the card's revision; every rung downloads them, and sk_tts_load finds them by their place in the repo. */
  readonly companions?: readonly string[];
  /** The owner's per-card switch back to offline (streaming design §5.6a): the card loads with sk_tts_options.mode 1
   * though its family streams, and its device verdict is computed from its family's offline graph
   * (native/src/ops/tts-<graphFamily>.offline.ops; recordingFamily in tts.ts), never from the streaming one its family's
   * other cards run (streaming ledger, Task 5 ruling). Switching a card here needs that offline recording: add its
   * checkpoint to native/tests/test_ops_coverage.cpp's offline CASES (and its family to tests/CMakeLists.txt's
   * SK_TEST_OFFLINE_RECORDED_TTS), record it with `record_ops … <family> … 0 1`, and check its verdict; the catalog test
   * fails while the recording is missing. */
  readonly streaming?: false;
  /** Loads offline on a CPU deployment, streams on a GPU (task #213): its streamed synthesis on a CPU starts later than
   *  its whole sentence (native/tests/bench/stutter.json's CPU row fails). */
  readonly cpuStreams?: false;
  /** The commit this card's `main` downloads are pinned to, instead of the run's one commit per repo: a card added later to a
   * repo whose earlier cards must not move (audio-cpp/audio.cpp-gguf). */
  readonly pin?: string;
  /** The batch the card ships in, when it is not its family's (a later checkpoint of an earlier family). */
  readonly batch?: number;
}

export interface TtsFamilyOverride {
  /** The batch the family ships in (spec §12); orders the cards after the 14 shipped before batch 1. */
  readonly batch: number;
  /** Pin the family's `main` downloads to the commit `main` points at when the generator runs: audio-cpp/audio.cpp-gguf
   * is a rolling repo that replaces files under the same name (batch-2 facts, header). */
  readonly pinRevision?: true;
  readonly cards: readonly TtsCardOverride[];
}

/** One generated card's file data (ttsGenerated.ts holds these, written by the generator). */
export interface GeneratedTtsRow {
  readonly id: string;
  /** audio.cpp's family: the op-recording key. */
  readonly graphFamily: string;
  readonly languages: readonly string[];
  readonly repo: string;
  readonly revision: string | null;
  /** The GGUF's directory in the repo ('' at the root). */
  readonly dir: string;
  /** quant → [GGUF file name, bytes, the rung's other files as (name next to the GGUF, bytes)]. */
  readonly quants: Readonly<Record<string, readonly [string, number, ReadonlyArray<readonly [string, number]>]>>;
  readonly defaultQuant: string;
  readonly order: number;
  /** The card's companions (TtsCardOverride.companions) as ('/' + repo-root path, bytes): downloaded for every rung. */
  readonly extraFiles?: ReadonlyArray<readonly [string, number]>;
}

const LFM3_VOICES = [
  'american_english_female', 'arabic_female', 'arabic_male', 'danish_female', 'danish_male', 'german_female',
  'german_male', 'greek_female', 'greek_male', 'british_english_female', 'british_english_male', 'american_english_male',
  'finnish_female', 'finnish_male', 'french_female', 'french_male', 'hebrew_female', 'hebrew_male', 'italian_female',
  'italian_male', 'japanese_female', 'japanese_male', 'korean_female', 'korean_male', 'dutch_female', 'dutch_male',
  'polish_female', 'polish_male', 'portuguese_female', 'portuguese_male', 'spanish_female', 'spanish_male',
  'swedish_female', 'swedish_male', 'turkish_female', 'turkish_male', 'chinese_female', 'chinese_male',
] as const;

/** fireredtts3's 24 named languages as ISO codes (its spec lists full names; sk_tts_request.cpp maps them back). */
const FIRERED_LANGS = [
  'zh', 'en', 'yue', 'ja', 'ko', 'es', 'fr', 'ru', 'ar', 'tr', 'id', 'pt', 'it', 'nl', 'vi', 'de', 'uk', 'th', 'pl', 'ro',
  'el', 'cs', 'fi', 'hi',
] as const;

/** kokoro_tts.json ui.builtin_voices, the default (af_heart) first; the same list as sk_tts_request.cpp's. */
const KOKORO_VOICES = [
  'af_heart', 'af_alloy', 'af_aoede', 'af_bella', 'af_jessica', 'af_kore', 'af_nicole', 'af_nova', 'af_river', 'af_sarah',
  'af_sky', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'am_santa', 'bf_alice',
  'bf_emma', 'bf_isabella', 'bf_lily', 'bm_daniel', 'bm_fable', 'bm_george', 'bm_lewis', 'ef_dora', 'em_alex', 'em_santa',
  'ff_siwis', 'hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi', 'if_sara', 'im_nicola', 'jf_alpha', 'jf_gongitsune', 'jf_nezumi',
  'jf_tebukuro', 'jm_kumo', 'pf_dora', 'pm_alex', 'pm_santa', 'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi', 'zm_yunjian',
  'zm_yunxi', 'zm_yunxia', 'zm_yunyang',
] as const;

/** The 24 languages of the MiniMax multilingual test set dots.tts reports on (studio-dots-ai/dots.tts README, "MiniMax
 * Multilingual (24 languages)"); its spec says only "multilingual". */
const DOTS_LANGS = [
  'ar', 'yue', 'zh', 'cs', 'nl', 'en', 'fi', 'fr', 'de', 'el', 'hi', 'id', 'it', 'ja', 'ko', 'pl', 'pt', 'ro', 'ru', 'es', 'th',
  'tr', 'uk', 'vi',
] as const;

/** kitten_tts2.json's voice_id enum (the 20261021 GGUF's voices.json), the default (Bruno) first; sk_tts_request.cpp's list. */
const KITTEN_VOICES = [
  'Bruno', 'Bella', 'Jasper', 'Luna', 'Rosie', 'Hugo', 'Kiki', 'Leo',
  'Matthew', 'Elliot', 'Willow', 'Dolores', 'Victor', 'Dante', 'Alfred', 'Saoirse',
  'Claire', 'Raven', 'Marcus', 'Herbert', 'Diana', 'Laurence', 'Maeve', 'Walter',
  'Edith', 'Miles', 'Grace', 'Reginald', 'Iris', 'Frank', 'Serena', 'Julian',
  'Eleanor', 'Otis', 'Vincent', 'Martha', 'Sable', 'Victoria', 'PreparedBruno', 'Arabic',
  'Chinese', 'French', 'German', 'Hindi', 'Italian', 'Portuguese', 'Russian', 'Spanish',
  'AirportAnnouncer', 'ArabicChildSchool', 'ArabicFalconer', 'ArabicMother', 'ArabicNews', 'AudiobookNarratorFemale', 'BoredTeenager', 'CalmHostageNegotiator',
  'ChineseKidSpringFestival', 'ChineseLivestreamSeller', 'ChineseNewsCctv', 'ChineseXianxiaMaster', 'DutchBaker', 'DutchGrandpaStory', 'DutchWeatherPresenter', 'FairytaleNarratorWhimsical',
  'FrenchDocumentary', 'FrenchGrandmereRecette', 'FrenchTeacher', 'FrenchWaiter', 'GermanKidBirthday', 'GermanKneipe', 'GermanProfessor', 'GermanTrainAnnouncement',
  'GrandmaBedtimeStory', 'GriefEulogy', 'HindiBollywoodDrama', 'HindiCollegeFriends', 'HindiDadiKahani', 'HindiYogaTeacher', 'IndonesianNewsAnchor', 'IndonesianTourGuide',
  'ItalianChildSchool', 'ItalianFashionDesigner', 'ItalianFootballFan', 'ItalianGondolier', 'ItalianNonnaKitchen', 'ItalianOperaTenor', 'JapaneseAnimeHeroine', 'JapaneseGrandma',
  'JapaneseSalarymanApology', 'JapaneseTrainConductor', 'KoreanGrandpaAdvice', 'KoreanKdramaConfession', 'KoreanNewsAnchor', 'LittleGirlExplaining', 'NervousFirstDate', 'NewsAnchorFemale',
  'PilotCabinAnnouncement', 'PolishBabciaPierogi', 'PolishMountainGuide', 'PolishNewsAnchor', 'PolishPoetryStudent', 'PortugueseBeach', 'PortugueseBusiness', 'PortugueseFado',
  'PortugueseGrandpaFarm', 'PortugueseKidFutebol', 'PortugueseNewsAnchor', 'RussianBabushka', 'RussianFairyTale', 'RussianHockeyCheer', 'RussianLiteratureTeacher', 'RussianSpaceControl',
  'RussianTaxiDriver', 'SarcasticCoworker', 'SchoolboyPresentation', 'SpanishAbuela', 'SpanishBreakupSad', 'SpanishChildCuento', 'SpanishNews', 'SpanishTango',
  'TurkishFisherman', 'TurkishGrandmaCooking', 'TurkishNewsAnchor', 'WeatherPresenterCheerful',
] as const;

export const LFM_LICENSE = (repo: string, revision: string, source: string): License => license({
  spdx: 'LicenseRef-LFM-Open-License-v1.0',
  name: 'LFM Open License v1.0',
  url: `https://huggingface.co/${repo}/blob/${revision}/LICENSE`,
  nonCommercial: false,
  sourceRepo: source,
  attribution: 'Liquid AI',
});

/** sanoTTS's licence; each voice sets nonCommercial from its Piper teacher (A§4.10). */
const SANOTTS_LICENSE = (nonCommercial: boolean): License => license({
  spdx: 'GPL-3.0-only',
  name: 'GNU GPL v3.0',
  url: 'https://huggingface.co/ampixa/sanoTTS/blob/72ad9e997d03724e100aa0ca86200cd67ab5e8f2/README.md',
  nonCommercial,
  sourceRepo: 'ampixa/sanoTTS',
  attribution: 'Ampixa',
});

/** Both Pocket TTS families (Kyutai): CC-BY-4.0 weights whose model card gates on a prohibited-use notice (owner, 2026-11-30:
 * show it and ask before the first download; credit Kyutai in the card names). Commercial use is allowed. */
export const KYUTAI_POCKET_NOTICE =
  'Use of our model must comply with all applicable laws and regulations and must not result in, involve, or facilitate any illegal, harmful, deceptive, fraudulent, or unauthorized activity. Prohibited uses include, without limitation, voice impersonation or cloning without explicit and lawful consent; misinformation, disinformation, or deception (including fake news, fraudulent calls, or presenting generated content as genuine recordings of real people or events); and the generation of unlawful, harmful, libelous, abusive, harassing, discriminatory, hateful, or privacy-invasive content. We disclaim all liability for any non-compliant use.';
export const KYUTAI_POCKET_LICENSE: License = license({
  spdx: 'CC-BY-4.0',
  name: 'CC BY 4.0 with Kyutai use restrictions',
  url: 'https://huggingface.co/kyutai/pocket-tts',
  nonCommercial: false,
  sourceRepo: 'kyutai/pocket-tts',
  attribution: 'Kyutai',
  notice: KYUTAI_POCKET_NOTICE,
});

// Batch 4's non-commercial notices: the passage of each family's licence the owner has the consent dialog quote, verbatim (global constraints).
export const ZIPVOICE_NOTICE =
  'Our code is released under the Apache 2.0 License. The pre-trained model is licensed under the CC-BY-NC due to constraints from its training data (Emilia).';
export const ZIPVOICE_LICENSE: License = license({
  spdx: 'LicenseRef-ZipVoice-CC-BY-NC',
  name: 'ZipVoice pre-trained model: CC BY-NC (k2-fsa model card)',
  url: 'https://huggingface.co/k2-fsa/ZipVoice/blob/889dd609a42f0de9cf9aac335eae42677becb1b9/README.md',
  nonCommercial: true,
  sourceRepo: 'k2-fsa/ZipVoice',
  attribution: 'k2-fsa',
  notice: ZIPVOICE_NOTICE,
});

export const VOXTRAL_NOTICE =
  'The provided voice-references compatible with this model are licensed under CC BY-NC 4, e.g. from EARS, CML-TTS, IndicVoices-R and Arabic Natural Audio datasets. Thus, this model inherits the same license. You must not use this model in a manner that infringes, misappropriates, or otherwise violates any third party’s rights, including intellectual property rights.';
export const VOXTRAL_LICENSE: License = license({
  spdx: 'CC-BY-NC-4.0',
  name: 'Creative Commons Attribution-NonCommercial 4.0 International',
  url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/260c7cdefe0c7508190235869deae079782dd5e4/Voxtral-4B-TTS-2603-GGUF/LICENSE',
  nonCommercial: true,
  sourceRepo: 'mistralai/Voxtral-4B-TTS-2603',
  attribution: 'Mistral AI',
  notice: VOXTRAL_NOTICE,
});

export const BREEZE_NOTICE =
  'This Agreement permits research and non-commercial use of the Model Materials free of charge. It does not grant any commercial rights and is not an open source license. Commercial use requires a separate written license from BreezeBlue. … "Commercial Purpose" means any use primarily intended for or directed toward commercial advantage, business benefit, or monetary compensation, whether direct or indirect. Commercial Purpose includes, without limitation: (a) production use or use in a product, service, or business operation; (b) hosting or making the Model Materials, a Derivative Model, or their functionality available through an API, SaaS offering, application, plug-in, website, or other service; (c) creating or providing content, products, or services for a fee, for a client, in connection with advertising, sponsorship, subscription revenue, or any other monetized activity; … You will not, and will not permit any third party to: … (c) use the Model Materials, a Derivative Model, or any Output to clone, simulate, imitate, or impersonate a real person\'s voice, identity, likeness, or persona without that person\'s explicit and legally sufficient consent; (d) submit or use reference audio, speaker embeddings, voice prompts, recordings, performances, or other materials unless You have all rights, licenses, permissions, and consents necessary for that use; … Breeze TTS 2 is licensed under the BreezeBlue Research and Non-Commercial License Agreement. Copyright (c) 2026 RESONIA, INC. All Rights Reserved.';
export const BREEZE_LICENSE: License = license({
  spdx: 'LicenseRef-BreezeBlue-Research-NonCommercial-1.1',
  name: 'BreezeBlue Research and Non-Commercial License Agreement, Version 1.1',
  url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/260c7cdefe0c7508190235869deae079782dd5e4/Breeze-TTS-2-GGUF/LICENSE',
  nonCommercial: true,
  sourceRepo: 'BreezeBlue/Breeze-TTS-2',
  // Its NOTICE file's text; the licence forbids "Breeze TTS 2" only as the primary name of a derivative, so the descriptive card name stands (§4).
  attribution: 'Breeze TTS 2 is licensed under the BreezeBlue Research and Non-Commercial License Agreement. Copyright (c) 2026 RESONIA, INC. All Rights Reserved.',
  notice: BREEZE_NOTICE,
});

export const FISH_NOTICE =
  'Any use of the Fish Audio Materials or Derivative Works for a Commercial Purpose requires a separate written license agreement from Fish Audio. No commercial rights are granted under this Agreement. "Commercial Purpose" means any purpose other than a Research Purpose or Non-Commercial Purpose that is primarily intended for or directed toward commercial advantage or monetary compensation to You or others, including but not limited to: (i) creating, modifying, or distributing Your product or service, including via a hosted service or application programming interface, (ii) Your business\'s or organization\'s internal operations, and (iii) any use in connection with a product or service for which You charge a fee or generate revenue, whether directly or indirectly. … Your use of the Fish Audio Materials and Derivative Works, including any output or results of the Fish Audio Materials or Derivative Works, must comply with applicable laws and regulations (including Trade Control Laws and equivalent regulations) and adhere to Fish Audio\'s Acceptable Use Policy, which is hereby incorporated by reference. Furthermore, You will not use the Fish Audio Materials or Derivative Works, or any output or results of the Fish Audio Materials or Derivative Works, to create or improve any foundational generative AI model (excluding the Models or Derivative Works). … This model is licensed under the Fish Audio Research License, Copyright © 39 AI, INC. All Rights Reserved.';
export const FISH_LICENSE: License = license({
  spdx: 'LicenseRef-Fish-Audio-Research-License',
  name: 'Fish Audio Research License Agreement (March 7, 2026)',
  url: 'https://huggingface.co/fishaudio/s2-pro/blob/1de9996b6be38b745688de084d87a5633f714e4e/LICENSE.md',
  nonCommercial: true,
  sourceRepo: 'fishaudio/s2-pro',
  attribution: 'Built with Fish Audio',
  notice: FISH_NOTICE,
});
/** The 83 languages of fishaudio/s2-pro's `language:` front matter at 1de9996b (the spec says only "80+"), as the app's codes
 * (jw -> jv, tl -> fil); the same list as sk_tts_request.cpp's kFish. About 24 have no recognizer or no FLEURS sample: listed, unmeasured. */
const FISH_LANGS = [
  'zh', 'en', 'ja', 'ko', 'es', 'pt', 'ar', 'ru', 'fr', 'de', 'sv', 'it', 'tr', 'no',
  'nl', 'cy', 'eu', 'ca', 'da', 'gl', 'ta', 'hu', 'fi', 'pl', 'et', 'hi', 'la', 'ur',
  'th', 'vi', 'jv', 'bn', 'yo', 'sl', 'cs', 'sw', 'nn', 'he', 'ms', 'uk', 'id', 'kk',
  'bg', 'lv', 'my', 'fil', 'sk', 'ne', 'fa', 'af', 'el', 'bo', 'hr', 'ro', 'sn', 'mi',
  'yi', 'am', 'be', 'km', 'is', 'az', 'sd', 'br', 'sq', 'ps', 'mn', 'ht', 'ml', 'sr',
  'sa', 'te', 'ka', 'bs', 'pa', 'lt', 'kn', 'si', 'hy', 'mr', 'as', 'gu', 'fo',
];

/** Batch 5's commit of audio-cpp/audio.cpp-gguf (2026-12-25); the earlier cards stay at theirs. */
const AUDIOCPP_GGUF_BATCH5 = 'b0cc520b36ebcf0434a97184224a670677379895';

const CC_BY_NC_4 = {
  spdx: 'CC-BY-NC-4.0',
  name: 'Creative Commons Attribution-NonCommercial 4.0 International',
  nonCommercial: true,
} as const;

/** Gradium's 40M Phonon checkpoints: weights, tokenizer and default voice, CC BY-NC 4.0 (each folder's README.md and LICENSE). */
export const PHONON_40M_NOTICE =
  'The model weights, embedded tokenizer and bundled default voice are licensed by Gradium under Creative Commons Attribution-NonCommercial 4.0 International. … Noncommercial redistribution and use are permitted subject to the license conditions. Commercial use requires separate permission from the relevant rights holder. Converting or quantizing these assets does not remove that restriction; audio.cpp\'s software license does not replace the assets\' license.';
const PHONON_40M_LICENSE = (folder: string): License => license({
  ...CC_BY_NC_4,
  url: `https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/${AUDIOCPP_GGUF_BATCH5}/Gradium-Phonon-GGUF/${folder}/LICENSE`,
  sourceRepo: `gradium/phonon-${folder}`,
  attribution: 'Gradium',
  notice: PHONON_40M_NOTICE,
});

export const REVERB_NOTICE = 'Model weights: CC BY-NC 4.0, for non-commercial use with attribution.';
const REVERB_LICENSE: License = license({
  ...CC_BY_NC_4,
  url: 'https://huggingface.co/software-mansion/Reverb-TTS/blob/9e9eb5673cded5a27d7731cbe52c7c9ff568e2b2/README.md',
  sourceRepo: 'software-mansion/Reverb-TTS',
  attribution: 'Software Mansion',
  notice: REVERB_NOTICE,
});

/** The languages with a checkpoint of their own in audio.cpp's spec; the multilingual checkpoint speaks the other five (its model
 * card), whose one-language files on the hub have no package in the spec. */
const PHONON_40M_LANGS = ['ar', 'nl', 'fi', 'fr', 'hi', 'it', 'ja', 'ko', 'no', 'pl', 'sv'] as const;
const PHONON_40M_MULTILINGUAL = ['en', 'fr', 'de', 'es', 'pt'] as const;
const PHONON_40M_NAMES: Readonly<Record<(typeof PHONON_40M_LANGS)[number], string>> = {
  ar: 'Arabic', nl: 'Dutch', fi: 'Finnish', fr: 'French', hi: 'Hindi', it: 'Italian', ja: 'Japanese', ko: 'Korean', no: 'Norwegian',
  pl: 'Polish', sv: 'Swedish',
};
const phonon40m = (folder: string, name: string, languages: readonly string[], loadLanguage?: string): TtsCardOverride => ({
  id: folder === '40m-multilingual' ? 'gradium-phonon-40m' : `gradium-phonon-${folder}`, name, family: 'gradium_phonon_40m',
  packages: new RegExp(`^gradium_phonon_${folder.replace('-', '_')}_q8_0$`), languages, ...(loadLanguage ? { loadLanguage } : {}), clones: false,
  sampleRate: 24000, license: PHONON_40M_LICENSE(folder), pin: AUDIOCPP_GGUF_BATCH5, batch: 5,
});

/** Kitten TTS 2 Mini's voices, each named by the language it speaks; the same list as sk_tts_request.cpp's. */
const KITTEN_MINI2_VOICES = [
  'en.eleanor', 'en.martha', 'en.serena', 'en.iris', 'en.grace', 'en.edith', 'en.diana', 'en.otis',
  'en.vincent', 'en.max', 'en.danny', 'de.lena', 'de.greta', 'de.jonas', 'de.felix', 'de.eleanor',
  'de.martha', 'de.serena', 'de.iris', 'de.grace', 'de.edith', 'de.diana', 'de.otis', 'de.vincent',
  'es.lucia', 'es.carmen', 'es.javier', 'es.diego', 'es.eleanor', 'es.martha', 'es.serena', 'es.iris',
  'es.grace', 'es.edith', 'es.diana', 'es.otis', 'es.vincent', 'it.giulia', 'it.chiara', 'it.marco',
  'it.luca', 'it.eleanor', 'it.martha', 'it.serena', 'it.iris', 'it.grace', 'it.edith', 'it.diana',
  'it.otis', 'it.vincent', 'pt.beatriz', 'pt.camila', 'pt.rafael', 'pt.thiago', 'pt.eleanor', 'pt.martha',
  'pt.serena', 'pt.iris', 'pt.grace', 'pt.edith', 'pt.diana', 'pt.otis', 'pt.vincent', 'ru.anastasia',
  'ru.natasha', 'ru.dmitri', 'ru.ivan', 'ru.eleanor', 'ru.martha', 'ru.serena', 'ru.iris', 'ru.grace',
  'ru.edith', 'ru.diana', 'ru.otis', 'ru.vincent', 'hi.priya', 'hi.ananya', 'hi.arjun', 'hi.vikram',
  'da.freja', 'da.mads', 'da.rasmus', 'fi.aino', 'fi.helmi', 'fi.eero', 'fi.juho', 'fi.ville',
  'fr.camille', 'fr.chloe', 'fr.manon', 'fr.louis', 'fr.antoine', 'fr.julien', 'fr.mathis', 'fr.etienne',
  'ko.seoyeon', 'ko.minjun', 'ko.jihoon', 'nl.sanne', 'nl.fenna', 'nl.daan', 'nl.bram', 'nl.joris',
  'sv.astrid', 'sv.elsa', 'sv.oskar', 'sw.zawadi', 'sw.neema', 'sw.baraka', 'sw.juma', 'tr.elif',
  'tr.zeynep',
] as const;

export const TTS_FAMILY_OVERRIDES: Readonly<Record<string, TtsFamilyOverride>> = {
  // facts §1: bare synth, clip optional (transcript optional), 4 voices by template + voice id; 44.1 kHz; MIT.
  ming3_tts: {
    batch: 1,
    cards: [{
      id: 'ming3-tts-0.5b', name: 'Ming 3.0 TTS 0.5B', family: 'ming3_tts', packages: /^ming_3_0_tts_0_5b_/,
      clones: true, sampleRate: 44100, presets: ['US_Emma', 'US_James', 'UK_George', 'UK_Charlotte'],
      cpuStreams: false,   // CPU: streamed synthesis takes 2.14x the offline one (task #213, stutter.json)
    }],
  },
  // facts §2: two checkpoints. VoiceClone needs a clip and its transcript; CustomVoice refuses clips, speaker "1". Apache-2.0.
  m5_tts: {
    batch: 1,
    cards: [
      {
        id: 'm5-tts-voiceclone', name: 'M5-TTS 50M (voice clone)', family: 'm5_tts_voiceclone', packages: /^m5_tts_50m_voiceclone_/,
        clones: true, transcriptRequired: true, voiceRequired: true, sampleRate: 24000,
        // Whole sentences (owner, card 7e164bd7, task #199): it loads offline and is checked against its family's offline graph.
        streaming: false,
      },
      {
        id: 'm5-tts-customvoice', name: 'M5-TTS 50M (built-in voice)', family: 'm5_tts_customvoice', packages: /^m5_tts_50m_customvoice_/,
        clones: false, sampleRate: 24000, presets: ['1'],
      },
    ],
  },
  // facts §3: no bare synth (a clip always), transcript optional; offline; 24 kHz; Apache-2.0.
  cosyvoice3: {
    batch: 1,
    cards: [{
      id: 'cosyvoice3', name: 'Fun-CosyVoice3 0.5B', family: 'cosyvoice3', packages: /^cosyvoice3_/,
      clones: true, voiceRequired: true, sampleRate: 24000,
      // cosyvoice3-q8_0.gguf's header (2026-11-29): the wide q8_0 set asks its q8_0 head as bf16 x f16, which Vulkan refuses.
      headerDtypes: { q8_0: ['bf16:vector', 'f16', 'f32', 'q8_0'] },
    }],
  },
  // facts §4: three files from Zyphra's repo; bare synth; clip optional, never a transcript; 44.1 kHz; Apache-2.0.
  zonos3: {
    batch: 1,
    cards: [{
      id: 'zonos3-mini', name: 'ZONOS3 Mini', family: 'zonos3', packages: /^zonos3_mini_ptq$/,
      clones: true, sampleRate: 44100,
    }],
  },
  // facts §5: Realistic (audio.cpp's mirror) and Preview (js-byte's repo); a clip needs its transcript; 44.1 kHz; Apache-2.0.
  audio8_tts: {
    batch: 1,
    cards: [
      {
        id: 'audio8-tts-realistic', name: 'Audio8 TTS Realistic 0.6B', family: 'audio8_tts', packages: /^audio8_tts_realistic_0_6b_/,
        clones: true, transcriptRequired: true, sampleRate: 44100,
        // Whole sentences (owner, card 7e164bd7, task #199): it loads offline and is checked against its family's offline graph.
        streaming: false,
      },
      {
        id: 'audio8-tts-preview', name: 'Audio8 TTS Preview 0.6B', family: 'audio8_tts', packages: /^audio8_tts_preview_0_6b_/,
        clones: true, transcriptRequired: true, sampleRate: 44100,
        // Whole sentences (owner, card 7e164bd7, task #199): it loads offline and is checked against its family's offline graph.
        streaming: false,
      },
    ],
  },
  // facts §6: Base clones only (VoiceCloning session), Instruct speaks bare only through voice design (later): both need a clip.
  fireredtts3: {
    batch: 1,
    cards: [
      {
        id: 'fireredtts3-base', name: 'FireRedTTS3 Base', family: 'fireredtts3_base', packages: /^fireredtts3_base_/,
        languages: FIRERED_LANGS, clones: true, voiceRequired: true, sampleRate: 24000,
      },
      {
        id: 'fireredtts3-instruct', name: 'FireRedTTS3 Instruct', family: 'fireredtts3_instruct', packages: /^fireredtts3_instruct_/,
        languages: FIRERED_LANGS, clones: true, voiceRequired: true, sampleRate: 24000,
      },
    ],
  },
  // facts §7: TTS mode of an audio LLM; 38 built-in voices, no cloning; pinned revision; restricted licence (spec §9).
  lfm3_audio: {
    batch: 1,
    cards: [{
      id: 'lfm3-audio-2b', name: 'LFM3-Audio 2B', family: 'lfm3_audio', packages: /^lfm3_audio_2b_/,
      clones: false, sampleRate: 24000, presets: LFM3_VOICES,
      license: license({
        spdx: 'LicenseRef-LFM-Open-License-v1.0',
        name: 'LFM Open License v1.0',
        url: 'https://huggingface.co/LiquidAI/LFM3-Audio-2B-GGUF/blob/fcfae9027c00a6f3f872c48a841cfeb77e2b5a1c/LICENSE',
        nonCommercial: false,
        sourceRepo: 'LiquidAI/LFM3-Audio-2B',
        attribution: 'Liquid AI',
      }),
    }],
  },
  // ---- batch 2 (work/native-ggml1/batch2-facts.md: A§n part A, B§n part B; audio-cpp/audio.cpp-gguf pinned) ----
  // A§1: one GGUF for English and 18 other languages; a clip always, never a transcript; 24 kHz; MIT.
  chatterbox: {
    batch: 2, pinRevision: true,
    cards: [{ id: 'chatterbox', name: 'Chatterbox', family: 'chatterbox', packages: /^chatterbox_/, dropLanguages: { ja: 'needs a dictionary the pinned package does not carry', zh: 'needs the Cangjie table the pinned package does not carry' }, clones: true, voiceRequired: true, sampleRate: 24000 }],
  },
  // A§2: 13 region codes are 11 languages; 5 built-in voices, no cloning; 22.05 kHz; NVIDIA Open Model License (permissive).
  magpie_tts: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'magpie-tts-357m', name: 'MagpieTTS Multilingual 357M', family: 'magpie_tts', packages: /^magpie_tts_/,
      languages: ['ar', 'de', 'en', 'es', 'fr', 'hi', 'it', 'ko', 'pt', 'vi', 'zh'], clones: false, sampleRate: 22050,
      presets: ['Aria', 'Jason', 'John', 'Leo', 'Sofia'],
    }],
  },
  // A§3: eSpeak-ng phonemizes (built into the native library); the voice carries the language; 54 voices; Apache-2.0.
  kokoro_tts: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'kokoro-82m', name: 'Kokoro 82M', family: 'kokoro_tts', packages: /^kokoro_82m_/,
      languages: ['en', 'es', 'fr', 'hi', 'it', 'pt', 'zh', 'ja'],
      dropLanguages: { ja: 'needs MeCab and UniDic, which no spec package carries (batch2-facts A§3.3)' },
      clones: false, sampleRate: 24000, presets: KOKORO_VOICES,
      // Whole sentences (owner, card 7e164bd7, task #199): it loads offline and is checked against its family's offline graph.
      streaming: false,
    }],
  },
  // A§4: a clip always; MioCodec (MIT) from the same repo is its decoder; 44.1 kHz; Apache-2.0.
  miotts: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'miotts-1.7b', name: 'MioTTS 1.7B', family: 'miotts', packages: /^miotts_1_7b_/, clones: true, voiceRequired: true,
      sampleRate: 44100, companions: ['MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf'],
    }],
  },
  // A§5: SOAR and MeanFlow (the Edit checkpoint edits audio: not a speech card); a clip always; 48 kHz; Apache-2.0.
  dots_tts: {
    batch: 2, pinRevision: true,
    cards: [
      {
        id: 'dots-tts-soar', name: 'dots.tts SOAR', family: 'dots_tts_soar', packages: /^dots_tts_soar_/, languages: DOTS_LANGS,
        clones: true, voiceRequired: true, sampleRate: 48000,
        cpuStreams: false,   // CPU: replayed start 65.0 s vs 60.5 s offline, 2 of 5 sentences without a stall (task #213)
      },
      {
        id: 'dots-tts-mf', name: 'dots.tts MeanFlow', family: 'dots_tts_mf', packages: /^dots_tts_mf_/, languages: DOTS_LANGS,
        clones: true, voiceRequired: true, sampleRate: 48000,
        cpuStreams: false,   // CPU: stall-free start 52.5 s vs 26.6 s offline (task #213)
      },
    ],
  },
  // A§6: 1.5B (audio.cpp-gguf) and 7B (its own repo); clip optional; 24 kHz; MIT.
  vibevoice: {
    batch: 2, pinRevision: true,
    cards: [
      // CPU: 3 of 5 sentences without a stall when streamed (task #213), so it loads offline on a CPU.
      { id: 'vibevoice-1.5b', name: 'VibeVoice 1.5B', family: 'vibevoice', packages: /^vibevoice_1_5b_/, clones: true, sampleRate: 24000, cpuStreams: false },
      // Its own family name so the catalog can keep it off the CPU (owner, card f2231f4c; sk_tts_request.cpp has the row).
      // Whole sentences (owner, card 7e164bd7, task #199): it loads offline and is checked against vibevoice's offline graph.
      {
        id: 'vibevoice-7b', name: 'VibeVoice 7B', family: 'vibevoice_7b', packages: /^vibevoice_7b_/, clones: true, sampleRate: 24000,
        streaming: false,
      },
    ],
  },
  // B§1: bare synth; a clip needs its transcript; 24 kHz; Apache-2.0 (Vocos MIT).
  voxmel_tts: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'voxmel-tts-0.6b', name: 'VoxMel 0.6B', family: 'voxmel_tts', packages: /^voxmel_tts_06b_/, clones: true,
      transcriptRequired: true, sampleRate: 24000,
    }],
  },
  // B§3: Danish; 5 built-in voices, clip optional; 24 kHz; CC-BY-4.0, so the name credits the author.
  plapre: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'plapre-3', name: 'Plapre 3 · syv.ai', family: 'plapre', packages: /^plapre_3_/, clones: true, sampleRate: 24000,
      presets: ['tor', 'ida', 'liv', 'ask', 'kaj'],
      // Whole sentences (owner, card 7e164bd7, task #199): it loads offline and is checked against its family's offline graph.
      streaming: false,
    }],
  },
  // B§5: two checkpoints, four files a rung, at the spec's pinned revisions; EN 4 voices, JP 1; no cloning; LFM licence.
  lfm2_audio: {
    batch: 2,
    cards: [
      {
        id: 'lfm2.5-audio-1.5b', name: 'LFM2.5-Audio 1.5B', family: 'lfm2_audio_en', packages: /^lfm2_audio_1_5b_(q8_0|f16|q4_0)$/,
        languages: ['en'], clones: false, sampleRate: 24000, presets: ['us_male', 'us_female', 'uk_male', 'uk_female'],
        license: LFM_LICENSE('LiquidAI/LFM2.5-Audio-1.5B-GGUF', '7d525f883a077e20afb782f2ff618edcae0e39e4', 'LiquidAI/LFM2.5-Audio-1.5B'),
      },
      {
        id: 'lfm2.5-audio-1.5b-jp', name: 'LFM2.5-Audio 1.5B Japanese', family: 'lfm2_audio_ja', packages: /^lfm2_audio_1_5b_jp_/,
        languages: ['ja'], clones: false, sampleRate: 24000,
        license: LFM_LICENSE('LiquidAI/LFM2.5-Audio-1.5B-JP-GGUF', '64b96718b341dbd5650f9e85627cecdcbd4ac61b', 'LiquidAI/LFM2.5-Audio-1.5B-JP'),
      },
    ],
  },
  // B§2, owner card 71b1aa15 (pin): a clip and its transcript always; one Q8 file in a personal mirror; 24 kHz; MIT.
  glm_tts: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'glm-tts', name: 'GLM-TTS', family: 'glm_tts', packages: /^glm_tts_q8_0$/, clones: true, voiceRequired: true,
      transcriptRequired: true, sampleRate: 24000,
    }],
  },
  // B§4, owner card 71b1aa15 (consent): the voice carries the language; 124 voices; a clip needs its transcript; 24 kHz.
  // Stellon Labs Community License: commercial use needs registration and ends above USD 1M revenue or funding, and the
  // product must show "Powered by KittenML" (its §4a), which the card's name does. Only the 20261021 files: the older
  // 47-voice snapshot in a community repo would change which voices a rung has.
  kitten_tts2: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'kitten-tts-2', name: 'Kitten TTS 2 · Powered by KittenML', family: 'kitten_tts2', packages: /^kitten_tts2_20261021_/,
      clones: true, transcriptRequired: true, sampleRate: 24000, presets: KITTEN_VOICES,
      license: license({
        spdx: 'LicenseRef-Stellon-Labs-Community-License',
        name: 'Stellon Labs Community License',
        url: 'https://huggingface.co/KittenML/kitten-tts-2/blob/main/LICENSE.md',
        nonCommercial: false,
        sourceRepo: 'KittenML/kitten-tts-2',
        attribution: 'Powered by KittenML',
      }),
    }],
  },
  // B§6, owner card 71b1aa15 (consent): English; 9 built-in voices, no cloning; 24 kHz. The file we download embeds the
  // NeuTTS Open License v1.0 (commercial use only under USD 5M yearly revenue), whatever the hub page now says.
  neutts: {
    batch: 2, pinRevision: true,
    cards: [{
      id: 'neutts-2e', name: 'NeuTTS-2E', family: 'neutts', packages: /^neutts_2e_orig$/, clones: false, sampleRate: 24000,
      presets: ['emily', 'dave', 'greta', 'jo', 'juliette', 'mateo', 'paul', 'sophie', 'steven'],
      license: license({
        spdx: 'LicenseRef-NeuTTS-Open-License-v1.0',
        name: 'NeuTTS Open License v1.0',
        url: 'https://huggingface.co/neuphonic/neutts-2e',
        nonCommercial: false,
        sourceRepo: 'neuphonic/neutts-2e',
        attribution: 'Neuphonic',
      }),
    }],
  },
  // ---- batch 3 (work/native-ggml1/batch3-facts.md: A§n part A, B§n part B; every repo pinned) ----
  // A§1: English; 8 built-in voices (Leo first), no cloning; 24 kHz; Apache-2.0. Its voice names repeat Kitten TTS 2's.
  kitten_tts: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'kitten-tts-mini-0.8', name: 'KittenTTS Mini 0.8', family: 'kitten_tts', packages: /^kitten_tts_mini_0_8_/, languages: ['en'], clones: false,
      sampleRate: 24000, presets: ['Leo', 'Bella', 'Jasper', 'Luna', 'Bruno', 'Rosie', 'Hugo', 'Kiki'],
    }, {
      // Batch 5. Apache-2.0. Every voice speaks one language; the session language picks the model's own default voice for it.
      id: 'kitten-tts-2-mini', name: 'Kitten TTS 2 Mini', family: 'kitten_tts_mini2', packages: /^kitten_tts_2_mini_f32$/, clones: false,
      dropLanguages: { ja: 'takes phonemes only: audio.cpp has no Japanese front end for it' },
      sampleRate: 24000, presets: KITTEN_MINI2_VOICES, pin: AUDIOCPP_GGUF_BATCH5, batch: 5,
    }],
  },
  // A§2: English; one fixed voice, no cloning; 24 kHz; Apache-2.0. Upstream validated neither Vulkan nor Metal and it aborts
  // inside ggml-vulkan on every text, so the card stays CPU-only (no op recording).
  inflect_v2: {
    batch: 3, pinRevision: true,
    cards: [{ id: 'inflect-micro-v2', name: 'Inflect Micro v2', family: 'inflect_v2', packages: /^inflect_micro_v2_/, clones: false, sampleRate: 24000 }],
  },
  // A§3: English; one voice, no cloning; 22.05 kHz. Piper is MIT but this voice is trained on the Lessac Blizzard 2013
  // research-only data, so it is non-commercial and sits behind the consent gate (spec §9). Upstream reports non-finite
  // durations on plain Vulkan (A§3.7): if a Vulkan cell fails the card keeps CPU only there (its tiers are CPU until measured).
  piper_tts: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'piper-lessac-medium', name: 'Piper Lessac Medium', family: 'piper_tts', packages: /^piper_lessac_medium_orig$/, clones: false,
      sampleRate: 22050,
      license: license({
        spdx: 'LicenseRef-Lessac-Blizzard2013-Research',
        name: 'Piper (MIT), trained on the Lessac Blizzard 2013 research-only data',
        url: 'https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html',
        nonCommercial: true,
        sourceRepo: 'rhasspy/piper-voices',
        attribution: 'Rhasspy Piper',
      }),
    }],
  },
  // A§5: English; one voice, no cloning; 32 kHz; Apache-2.0. Weight-type session options stay at audio.cpp's defaults. The
  // test_soprano_stops_with_its_text pin passed without eos_bias, so no request option is set.
  soprano_tts: {
    batch: 3, pinRevision: true,
    cards: [{ id: 'soprano-1.1-80m', name: 'Soprano 1.1 80M', family: 'soprano_tts', packages: /^soprano_1_1_80m_/, clones: false, sampleRate: 32000,
      // soprano-1.1-80m-q8_0.gguf's header (2026-11-30): its bf16 sits in vectors only; the wide rung set would make Vulkan refuse it.
      headerDtypes: { q8_0: ['bf16:vector', 'f16', 'f32', 'q8_0'] },
      // Whole sentences (streaming ledger, Task 19: one chunk per sentence, first audio at the offline wall time on GPU and
      // CPU — the owner's reason for the 8, card 7e164bd7): it loads offline and is checked against soprano's offline graph.
      streaming: false,
    }],
  },
  // B§1: English; two built-in voices (M2, F2), no cloning; 24 kHz; Apache-2.0. Its own phonemizer reads `{...}` in the text as
  // CMUdict phonemes (B§1.7): reported, not changed.
  tiny_voca: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'tiny-voca-4.5m', name: 'tiny-voca 4.5M', family: 'tiny_voca', packages: /^tiny_voca_orig$/, clones: false,
      sampleRate: 24000, presets: ['M2', 'F2'],
    }],
  },
  // B§2: English; one voice (bare: default-voice.safetensors rides in the rung), no cloning; 24 kHz; Apache-2.0. Not in
  // AUDIOCPP_MODELS, so the generator gets it through --families; the safetensors package is not a GGUF rung.
  gradium_phonon: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'gradium-phonon-31m', name: 'Gradium Phonon 31M', family: 'gradium_phonon', packages: /^gradium_phonon_31m_en_q8_0$/, languages: ['en'], clones: false,
      sampleRate: 24000,
    },
    // Batch 5: the 40M generation (CC BY-NC 4.0, consent gate). A one-language checkpoint loads with its language, as sanoTTS's do.
    phonon40m('40m-multilingual', 'Gradium Phonon 40M', PHONON_40M_MULTILINGUAL),
    ...PHONON_40M_LANGS.map((l) => phonon40m(`40m-${l}`, `Gradium Phonon 40M (${PHONON_40M_NAMES[l]})`, [l], l)),
    ],
  },
  // A§4: 18 cards, one per voice (a voice is its own file and speaks one language). The rung is the voice's f32 GGUF plus its
  // config.json; the card loads the voice with its language (sk_tts_options.language: exact codes, so Portuguese is 'pt', and
  // the Brazilian voice speaks it). GPL-3.0 behind the consent gate; nonCommercial follows each voice's Piper teacher
  // (A§4.10): true where its data is CC-BY-NC-SA, research-only lessac lineage, or unverified. `ne` has no recognizer: listed, unmeasured.
  sanotts: {
    batch: 3, pinRevision: true,
    cards: [
      { id: 'sanotts-heart-nano', name: 'sanoTTS Heart Nano', family: 'sanotts_nano', packages: /^sanotts_heart_nano_orig$/, languages: ['en'], loadLanguage: 'en', clones: false, sampleRate: 24000, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-heart', name: 'sanoTTS Heart', family: 'sanotts_nano', packages: /^sanotts_heart_orig$/, languages: ['en'], loadLanguage: 'en', clones: false, sampleRate: 24000, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-amy', name: 'sanoTTS Amy', family: 'sanotts_piperlite', packages: /^sanotts_amy_orig$/, languages: ['en'], loadLanguage: 'en', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(true) },
      { id: 'sanotts-hfc', name: 'sanoTTS HFC', family: 'sanotts_piperlite', packages: /^sanotts_hfc_orig$/, languages: ['en'], loadLanguage: 'en', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(true) },
      { id: 'sanotts-kristin', name: 'sanoTTS Kristin', family: 'sanotts_piperlite', packages: /^sanotts_kristin_orig$/, languages: ['en'], loadLanguage: 'en', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-vi', name: 'sanoTTS (Vietnamese)', family: 'sanotts_piperlite', packages: /^sanotts_vi_orig$/, languages: ['vi'], loadLanguage: 'vi', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-id', name: 'sanoTTS (Indonesian)', family: 'sanotts_piperlite', packages: /^sanotts_id_orig$/, languages: ['id'], loadLanguage: 'id', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(true) },
      { id: 'sanotts-cs', name: 'sanoTTS (Czech)', family: 'sanotts_piperlite', packages: /^sanotts_cs_orig$/, languages: ['cs'], loadLanguage: 'cs', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-de', name: 'sanoTTS (German)', family: 'sanotts_piperlite', packages: /^sanotts_de_orig$/, languages: ['de'], loadLanguage: 'de', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-es', name: 'sanoTTS (Spanish)', family: 'sanotts_piperlite', packages: /^sanotts_es_orig$/, languages: ['es'], loadLanguage: 'es', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-fr', name: 'sanoTTS (French)', family: 'sanotts_piperlite', packages: /^sanotts_fr_orig$/, languages: ['fr'], loadLanguage: 'fr', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-it', name: 'sanoTTS (Italian)', family: 'sanotts_piperlite', packages: /^sanotts_it_orig$/, languages: ['it'], loadLanguage: 'it', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-pt', name: 'sanoTTS (Portuguese)', family: 'sanotts_piperlite', packages: /^sanotts_pt_orig$/, languages: ['pt'], loadLanguage: 'pt', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-ro', name: 'sanoTTS (Romanian)', family: 'sanotts_piperlite', packages: /^sanotts_ro_orig$/, languages: ['ro'], loadLanguage: 'ro', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-ru', name: 'sanoTTS (Russian)', family: 'sanotts_piperlite', packages: /^sanotts_ru_orig$/, languages: ['ru'], loadLanguage: 'ru', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(true) },
      { id: 'sanotts-tr', name: 'sanoTTS (Turkish)', family: 'sanotts_piperlite', packages: /^sanotts_tr_orig$/, languages: ['tr'], loadLanguage: 'tr', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(true) },
      { id: 'sanotts-ne', name: 'sanoTTS (Nepali)', family: 'sanotts_piperlite', packages: /^sanotts_ne_orig$/, languages: ['ne'], loadLanguage: 'ne', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(false) },
      { id: 'sanotts-hi', name: 'sanoTTS (Hindi)', family: 'sanotts_piperlite', packages: /^sanotts_hi_orig$/, languages: ['hi'], loadLanguage: 'hi', clones: false, sampleRate: 22050, license: SANOTTS_LICENSE(true) },
    ],
  },
  // A§6: en, pt, fr, de (its pt is European Portuguese); 24 kHz; Apache-2.0. Cannot speak without a clip, and a transcript is
  // never sent with it; the voice cache (voice_cache_slots=1) is a load-time session option, not a card fact. Only the f16
  // GGUF is a rung (the safetensors package is not).
  sopro_tts: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'sopro-v2-turbo', name: 'Sopro V2 Turbo', family: 'sopro_tts', packages: /^sopro_v2_turbo_f16$/, clones: true,
      voiceRequired: true, sampleRate: 24000,
    }],
  },
  // B§3: English; no built-in voice list (bare synthesis speaks alba, whose embedding rides in the rung), a clip is optional and
  // never sent with a transcript; 24 kHz; CC-BY-4.0 plus Kyutai's prohibited-use notice, so it gates on consent (KYUTAI_POCKET_LICENSE). Kyutai asks to be credited as the original model and
  // implementation (the mirror's README, "Attribution"), so the name carries it, as "Plapre 3 · syv.ai" does. Only the f32
  // 18m-ReFL checkpoint is a card.
  pocket_tts_small: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'pocket-tts-small-18m', name: 'Pocket TTS Small 18M · Kyutai', family: 'pocket_tts_small',
      packages: /^pocket_tts_small_english_18m_refl_f32$/, clones: true, sampleRate: 24000, license: KYUTAI_POCKET_LICENSE,
    }],
  },
  // B§4: English; one built-in voice, no cloning; 24 kHz; seed 1 (set in sk_tts_request.cpp); MIT. q8_0 only: the f16 package
  // would 404. Upstream calls it "testing" and covers no GPU, so its tiers come from the measurement alone (owner card 4291b3d8).
  // Its text front end turns `[laugh]` and similar into tags (B§4.7): reported, not changed.
  chatterbox_turbo: {
    batch: 3, pinRevision: true,
    cards: [{
      id: 'chatterbox-turbo', name: 'Chatterbox Turbo', family: 'chatterbox_turbo', packages: /^chatterbox_turbo_q8_0$/, clones: false,
      sampleRate: 24000,
    }],
  },
  // B4§10: en and zh; a clip and its transcript are required (it speaks nothing without them); eSpeak through its session option;
  // 24 kHz; CC BY-NC (the k2-fsa model card; the GGUF repo's apache-2.0 tag misses it). The spec's recommended package is the default
  // until the q8_0 rung is graded (open question 4). Streams one whole text chunk per event.
  zipvoice: {
    batch: 4, pinRevision: true,
    cards: [{
      id: 'zipvoice-distill', name: 'ZipVoice Distill', family: 'zipvoice', packages: /^zipvoice_distill_/, clones: true,
      voiceRequired: true, transcriptRequired: true, sampleRate: 24000, license: ZIPVOICE_LICENSE,
      cpuStreams: false,   // CPU: replayed start 14.6 s vs 14.3 s offline, worst sentence 900 ms over (batch 4 Task 14 replay, stutter.json; the rule is #213's)
    }],
  },
  // B4§6: nine languages; 20 built-in presets (casual_male first; the same list as sk_tts_request.cpp's static_presets) and no cloning
  // (a clip makes it throw); 24 kHz; streams. bf16 is the spec's recommended package and the default until q8_0 is graded (open question 4).
  // CC BY-NC 4.0 (its voice references are), so it gates on consent.
  voxtral_tts: {
    batch: 4, pinRevision: true,
    cards: [{
      id: 'voxtral-4b-tts-2603', name: 'Voxtral 4B TTS', family: 'voxtral_tts', packages: /^voxtral_4b_tts_2603_/, clones: false,
      sampleRate: 24000, license: VOXTRAL_LICENSE,
      cpuStreams: false,   // CPU: replayed start 20.1 s vs 21.9 s offline, but its worst sentence starts 122 ms after its offline one (batch 4 Task 14 replay, stutter.json; the rule is #213's)
      presets: [
        'casual_male', 'casual_female', 'cheerful_female', 'neutral_female', 'neutral_male', 'pt_male', 'pt_female', 'nl_male',
        'nl_female', 'it_male', 'it_female', 'fr_male', 'fr_female', 'es_male', 'es_female', 'de_male', 'de_female', 'ar_male',
        'hi_male', 'hi_female',
      ],
    }],
  },
  // B4§3: zh and en; q8_0 (default), q4_0 and bf16 (breeze-tts-2-q4_k.gguf is in the repo but in no spec package). Without a clip it speaks
  // a new random voice per request, so a clip and its transcript are required (voice design is the owner's later feature); 24 kHz;
  // streams; bf16_activations=on is set by sk_tts_request.cpp. BreezeBlue non-commercial licence: consent gate.
  // English text in parentheses can be read as a vocal event ("(laugh)"), and Chinese text in square brackets likewise (B4§3.1): reported, not changed.
  breeze_tts: {
    batch: 4, pinRevision: true,
    cards: [{
      id: 'breeze-tts-2', name: 'Breeze TTS 2', family: 'breeze_tts', packages: /^breeze_tts_2_(q8_0|q4_0|bf16)$/, clones: true,
      voiceRequired: true, transcriptRequired: true, sampleRate: 24000, license: BREEZE_LICENSE,
      cpuStreams: false,   // CPU: replayed start 25.9 s vs 20.2 s offline, 19 of 20 sentences without a stall (batch 4 Task 14 replay, stutter.json; the rule is #213's)
    }],
  },
  // B4§4: 83 languages; q8_0 (default) and bf16 (the Q6_K/Q4_K recipe has no package); 44.1 kHz; streams. Without a clip it speaks a new
  // random voice per request, so a clip and its transcript are required. Its licence (§IV(a)(iii)) requires "Built with Fish Audio",
  // so the name carries it as "Pocket TTS ... · Kyutai" carries Kyutai. Bracketed text in a translation can be read as an inline prosody tag (B4§4.3).
  fish_audio: {
    batch: 4, pinRevision: true,
    cards: [{
      id: 'fish-audio-s2-pro', name: 'S2 Pro · Built with Fish Audio', family: 'fish_audio', packages: /^fish_audio_s2_pro_/,
      languages: FISH_LANGS, clones: true, voiceRequired: true, transcriptRequired: true, sampleRate: 44100, license: FISH_LICENSE,
    }],
  },
  // Batch 5 (audio.cpp 0.9.9, 2026-12; native/src/sk_tts_request.cpp has each family's request rules).
  // cpuStreams is false on every card that streams: none has a CPU replay yet (stutter.json), so a CPU speaks
  // whole sentences until one passes (#213's rule).
  // Qwen3-TTS's CustomVoice checkpoint: nine named speakers, no cloning; Apache-2.0. The base checkpoints are tts.ts's own rows.
  qwen3_tts: {
    batch: 5, pinRevision: true,
    cards: [{
      id: 'qwen3-tts-0.6b-customvoice', name: 'Qwen3-TTS 0.6B CustomVoice', family: 'qwen3_tts_custom', packages: /^qwen3_tts_0_6b_customvoice_(q8_0|bf16)$/,
      cpuStreams: false,   // CPU: replayed start 11.3 s vs 7.4 s offline (#401, stutter.json)
      clones: false, sampleRate: 24000, presets: ['vivian', 'serena', 'uncle_fu', 'dylan', 'eric', 'ryan', 'aiden', 'ono_anna', 'sohee'], pin: 'ebba44113306dc996012876fda7ea0f0bd21b8f0',
    }],
  },
  // Japanese; an optional clip, no transcript; 48 kHz; MIT. The MeanFlow checkpoint needs fewer steps.
  irodori_tts_v5: {
    batch: 5, pinRevision: true,
    cards: [
      // Neither streams on a CPU: replayed start 56.9 s vs 40.6 s offline, and 27.9 s vs 11.3 s for MeanFlow (#401, stutter.json).
      { id: 'irodori-tts-v5-small', name: 'Irodori-TTS v5 Small', family: 'irodori_tts_v5', packages: /^irodori_tts_v5_small_(q8_0|f16)$/, clones: true, sampleRate: 48000, cpuStreams: false, pin: AUDIOCPP_GGUF_BATCH5 },
      { id: 'irodori-tts-v5-small-mf', name: 'Irodori-TTS v5 Small MeanFlow', family: 'irodori_tts_v5', packages: /^irodori_tts_v5_small_mf_(q8_0|f16)$/, clones: true, sampleRate: 48000, cpuStreams: false, pin: AUDIOCPP_GGUF_BATCH5 },
    ],
  },
  // Sixteen languages, eight named speakers, no cloning; 24 kHz; Apache-2.0.
  libra_tts: {
    batch: 5, pinRevision: true,
    cards: [{
      id: 'libra-tts', name: 'Libra-TTS', family: 'libra_tts', packages: /^libra_tts_(q8_0|f16|bf16)$/, clones: false, sampleRate: 24000,
      presets: ['nina', 'sofia', 'aliya', 'omar', 'jon', 'bob', 'maya', 'sam'], pin: AUDIOCPP_GGUF_BATCH5,
    }],
  },
  // English; ten voices; 24 kHz; Apache-2.0; eSpeak front end.
  kale_tts: {
    batch: 5, pinRevision: true,
    cards: (['nano', 'tiny'] as const).map((size) => ({
      id: `kale-tts-1-${size}`, name: `Kale TTS 1 ${size === 'nano' ? 'Nano' : 'Tiny'}`, family: 'kale_tts', packages: new RegExp(`^kale_tts_1_${size}_f32$`),
      languages: ['en'], clones: false, sampleRate: 24000, presets: ['kenzie', 'simone', 'amy', 'frankie', 'darlene', 'owen', 'toby', 'jack', 'earl', 'magnus'],
      pin: AUDIOCPP_GGUF_BATCH5,
    })),
  },
  // English; eight voices; 24 kHz; Apache-2.0. ggml-vulkan lacks an operation it needs, so CPU only (no op recording).
  chotu_tts: {
    batch: 5, pinRevision: true,
    cards: [{
      id: 'chotu-tts-0.3', name: 'Chotu-TTS v0.3', family: 'chotu_tts', packages: /^chotu_tts_v0_3_f32$/, clones: false, sampleRate: 24000,
      presets: ['af_heart', 'af_bella', 'af_nicole', 'am_adam', 'am_fenrir', 'am_michael', 'bf_emma', 'bm_lewis'],
    }],
  },
  // Russian; two voices; 24 kHz; MIT.
  gigaedge_tts: {
    batch: 5, pinRevision: true,
    cards: [{ id: 'gigaedge-tts', name: 'GigaEdge-TTS', family: 'gigaedge_tts', packages: /^gigaedge_tts_(f32|f16)$/, clones: false, sampleRate: 24000, presets: ['voice_1', 'voice_2'] }],
  },
  // Seven languages; sixteen voices, each of one language (the session language picks a default), or a clip with its transcript;
  // 24 kHz; weights CC BY-NC 4.0, so it gates on consent.
  reverb: {
    batch: 5, pinRevision: true,
    cards: [{
      id: 'reverb-tts', name: 'Reverb-TTS', family: 'reverb', packages: /^reverb_tts_(q8_0|f16)$/, clones: true, transcriptRequired: true,
      sampleRate: 24000, license: REVERB_LICENSE, pin: '180f437fe7970f1cb2a5e09bea4c168ee67899e0',
      presets: [
        'en_female_narrator', 'en_female_whisper', 'en_male_angry', 'en_male_narrator_1', 'en_male_narrator_2',
        'de_female_standard', 'de_male_standard', 'es_male_standard_1', 'es_male_standard_2', 'fr_female_standard',
        'fr_male_standard', 'it_male_expressive', 'it_male_standard', 'pl_male_standard', 'pt_female_standard',
        'pt_male_standard',
      ],
    }],
  },
  // zh and en; a clip and its transcript are required (without them it speaks a new random voice each time); 24 kHz; MIT.
  longcat_audiodit2: {
    batch: 5, pinRevision: true,
    cards: [{
      id: 'longcat-audiodit2', name: 'LongCat-AudioDiT 2', family: 'longcat_audiodit2', packages: /^longcat_audiodit2_nar_3_5b_dmdr_(f16|q8_0)$/,
      clones: true, voiceRequired: true, transcriptRequired: true, sampleRate: 24000, pin: '89bc6572ab532086ff3eee80116cbd429d551a82',
    }],
  },
};

/** The override of a generated card, by id. */
export function cardOverride(id: string): TtsCardOverride | undefined {
  for (const fam of Object.values(TTS_FAMILY_OVERRIDES)) {
    const card = fam.cards.find((c) => c.id === id);
    if (card) return card;
  }
  return undefined;
}

/** Built-in voices of a card's family that are names, not files (for a card that is not loaded); null otherwise. */
export function staticPresets(family: string): readonly string[] | null {
  for (const fam of Object.values(TTS_FAMILY_OVERRIDES)) {
    const card = fam.cards.find((c) => c.family === family && c.presets);
    if (card?.presets) return card.presets;
  }
  return null;
}
