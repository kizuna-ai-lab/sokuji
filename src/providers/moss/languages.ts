/**
 * What MOSS reads and in whose voices. Its speech request takes a language by an English name from a fixed list
 * (platform.moss.cn, "Single-speaker Speech": the 2.0 models' 43); its voice list is filtered by keys of its own, for
 * twelve languages. Both are read by an app code's primary language: `pt-BR` and `zh-TW` are Portuguese and Chinese.
 */
import { baseLanguage, type LanguageCode } from '../../lib/language/code';
import { wireTable } from '../../lib/language/wire';

export const mossWire = wireTable([
  ['ar', 'Arabic'], ['be', 'Belarusian'], ['bs', 'Bosnian'], ['bg', 'Bulgarian'], ['ca', 'Catalan'], ['zh', 'Chinese'],
  ['hr', 'Croatian'], ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch'], ['en', 'English'], ['fa', 'Farsi'],
  ['fil', 'Filipino'], ['fi', 'Finnish'], ['fr', 'French'], ['ka', 'Georgian'], ['de', 'German'], ['el', 'Greek'],
  ['hi', 'Hindi'], ['hu', 'Hungarian'], ['is', 'Icelandic'], ['id', 'Indonesian'], ['it', 'Italian'], ['ja', 'Japanese'],
  ['ko', 'Korean'], ['lv', 'Latvian'], ['lt', 'Lithuanian'], ['mk', 'Macedonian'], ['ms', 'Malay'], ['no', 'Norwegian'],
  ['pl', 'Polish'], ['pt', 'Portuguese (Portugal)'], ['ro', 'Romanian'], ['ru', 'Russian'], ['sk', 'Slovak'],
  ['sl', 'Slovenian'], ['es', 'Spanish (Spain)'], ['sw', 'Swahili'], ['sv', 'Swedish'], ['th', 'Thai'], ['tr', 'Turkish'],
  ['uk', 'Ukrainian'], ['vi', 'Vietnamese'],
]);

/** Norwegian's written forms are read as Norwegian. */
const SAME: Readonly<Record<string, string>> = { nb: 'no', nn: 'no' };

/** The language a voice is kept under and MOSS is asked in, as an app code; null for one MOSS does not read. */
export function mossBase(code: LanguageCode): LanguageCode | null {
  const base = baseLanguage(code);
  if (base === null) return null;
  const read = SAME[base] ?? base;
  return mossWire.codes.includes(read) ? read : null;
}

/** MOSS's name for the language, or null for one it does not read. */
export function mossLanguage(code: LanguageCode): string | null {
  const base = mossBase(code);
  return base === null ? null : mossWire.toWire(base);
}

/** The languages MOSS's voice list can be asked for, by its own keys. Some hold no voice yet. */
const VOICE_KEYS: Readonly<Record<string, string>> = {
  en: 'en-US', zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR', es: 'spanish', fr: 'french', de: 'german', ru: 'russian',
  pt: 'pt-PT', pl: 'polish', no: 'norwegian', fa: 'farsi',
};

/** The voice list's key for a language, or null where MOSS keeps no list. */
export function mossVoiceKey(code: LanguageCode): string | null {
  const base = mossBase(code);
  return base === null ? null : VOICE_KEYS[base] ?? null;
}
