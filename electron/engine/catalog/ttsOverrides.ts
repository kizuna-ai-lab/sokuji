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

export const TTS_FAMILY_OVERRIDES: Readonly<Record<string, TtsFamilyOverride>> = {
  // facts §1: bare synth, clip optional (transcript optional), 4 voices by template + voice id; 44.1 kHz; MIT.
  ming3_tts: {
    batch: 1,
    cards: [{
      id: 'ming3-tts-0.5b', name: 'Ming 3.0 TTS 0.5B', family: 'ming3_tts', packages: /^ming_3_0_tts_0_5b_/,
      clones: true, sampleRate: 44100, presets: ['US_Emma', 'US_James', 'UK_George', 'UK_Charlotte'],
    }],
  },
  // facts §2: two checkpoints. VoiceClone needs a clip and its transcript; CustomVoice refuses clips, speaker "1". Apache-2.0.
  m5_tts: {
    batch: 1,
    cards: [
      {
        id: 'm5-tts-voiceclone', name: 'M5-TTS 50M (voice clone)', family: 'm5_tts_voiceclone', packages: /^m5_tts_50m_voiceclone_/,
        clones: true, transcriptRequired: true, voiceRequired: true, sampleRate: 24000,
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
      },
      {
        id: 'audio8-tts-preview', name: 'Audio8 TTS Preview 0.6B', family: 'audio8_tts', packages: /^audio8_tts_preview_0_6b_/,
        clones: true, transcriptRequired: true, sampleRate: 44100,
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
