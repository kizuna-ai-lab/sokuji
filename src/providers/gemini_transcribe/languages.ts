/**
 * Gemini Transcribe's languages and the table between the app's codes and Google's locales. Kept apart from
 * `settings.ts` so the session side (the adapter) can read it without reaching the settings side.
 */
import { AUTO } from '../../lib/language/code';
import { wireTable } from '../../lib/language/wire';
import { TEXT_MODEL_LANGUAGES } from '../../lib/textModel/languages';
import type { Provider } from '../../lib/provider/types';
import { sortLanguageOptions } from '../../utils/languages';
import type { GeminiTranscribeSettings } from './settings';

/** `[app code, locale sent, ...locales also read back]`: Google's table of 2026-12-20 (81 locales). */
export const GEMINI_TRANSCRIBE_LOCALES: ReadonlyArray<readonly [string, ...string[]]> = [
  ['af', 'af-ZA'], ['am', 'am-ET'], ['ar', 'ar-EG'], ['as', 'as-IN'], ['az', 'az-AZ'], ['be', 'be-BY'], ['bg', 'bg-BG'], ['bn', 'bn-BD', 'bn-IN'],
  ['bs', 'bs-BA'], ['ca', 'ca-ES'], ['ceb', 'ceb'], ['zh', 'cmn-Hans-CN'], ['cs', 'cs-CZ'], ['da', 'da-DK'], ['de', 'de-DE'], ['el', 'el-GR'],
  ['en', 'en-US', 'en-GB', 'en-IN'], ['es', 'es-419', 'es-US'], ['et', 'et-EE'], ['fa', 'fa-IR'], ['fi', 'fi-FI'], ['fil', 'fil-PH'], ['fr', 'fr-FR'],
  ['gl', 'gl-ES'], ['gu', 'gu-IN'], ['ha', 'ha-NG'], ['he', 'he-IL'], ['hi', 'hi-IN'], ['hr', 'hr-HR'], ['hu', 'hu-HU'], ['hy', 'hy-AM'], ['id', 'id-ID'],
  ['is', 'is-IS'], ['it', 'it-IT'], ['ja', 'ja-JP'], ['jv', 'jv-ID'], ['ka', 'ka-GE'], ['kk', 'kk-KZ'], ['km', 'km-KH'], ['kn', 'kn-IN'],
  ['ko', 'ko-KR'], ['ky', 'ky-KG'], ['ln', 'ln-CD'], ['lt', 'lt-LT'], ['lv', 'lv-LV'], ['mk', 'mk-MK'], ['ml', 'ml-IN'], ['mn', 'mn-MN'], ['mr', 'mr-IN'],
  ['ms', 'ms-MY'], ['mt', 'mt-MT'], ['my', 'my-MM'], ['no', 'nb-NO'], ['ne', 'ne-NP'], ['nl', 'nl-NL'], ['or', 'or-IN'], ['pa', 'pa-IN', 'pa-Guru-IN'],
  ['pl', 'pl-PL'], ['pt', 'pt-BR', 'pt-PT'], ['ro', 'ro-RO'], ['ru', 'ru-RU'], ['sd', 'sd-Arab-IN'], ['sk', 'sk-SK'], ['sl', 'sl-SI'],
  ['sr', 'sr-RS'], ['sv', 'sv-SE'], ['sw', 'sw-KE'], ['te', 'te-IN'], ['tg', 'tg-TJ'], ['th', 'th-TH'], ['tr', 'tr-TR'], ['uk', 'uk-UA'], ['uz', 'uz-UZ'],
  ['vi', 'vi-VN'], ['yue', 'yue-Hant-HK'],
];

/** Traditional Chinese has no locale of its own: it is heard through detection. */
const ZH_HANT = 'zh-Hant';

const SOURCES = sortLanguageOptions([...GEMINI_TRANSCRIBE_LOCALES.map(([app]) => app), ZH_HANT].map((value) => ({ value })));

const wire = wireTable([
  [AUTO],
  ...GEMINI_TRANSCRIBE_LOCALES.map(([app, locale]) => [app, locale] as const),
  [ZH_HANT],
  // Text-model targets Gemini does not hear: never sent, present so every offered code has a row.
  ['ur'], ['ta'], ['xh'], ['zu'],
]);

const HEARD = new Set<string>(SOURCES.map((o) => o.value));

export const geminiTranscribeLanguages: Provider<GeminiTranscribeSettings, never, never>['languages'] = {
  sources: () => [{ value: AUTO }, ...SOURCES],
  // The transcriber does not narrow what the translator may translate into.
  targets: (source) => TEXT_MODEL_LANGUAGES.filter((o) => o.value !== source),
  initial: () => ({ source: 'en', target: 'ja' }),
  // The other person's leg hears the target: a target Gemini does not hear (a text-model-only language) has no reverse.
  reverse: ({ source, target }) => (HEARD.has(target) ? { source: target, target: source } : null),
  wire,
};

/** The locales to ask Gemini to hear: none (detection) for `auto` and Traditional Chinese. */
export function languageCodesFor(source: string): string[] {
  return source === AUTO || source === ZH_HANT ? [] : [wire.toWire(source)];
}

const APP_OF_LOCALE = new Map<string, string>();
const APP_OF_PRIMARY = new Map<string, string>();
for (const [app, ...locales] of GEMINI_TRANSCRIBE_LOCALES) {
  for (const locale of locales) {
    APP_OF_LOCALE.set(locale.toLowerCase(), app);
    const primary = locale.split('-')[0].toLowerCase();
    if (!APP_OF_PRIMARY.has(primary)) APP_OF_PRIMARY.set(primary, app);
  }
}

const APP_OF_SOURCE = new Map<string, string>([...GEMINI_TRANSCRIBE_LOCALES.map(([app]) => app), ZH_HANT].map((app) => [app.toLowerCase(), app]));

/** Traditional Chinese as Gemini may report it: `zh-TW`, `zh-HK`, `zh-Hant…`, `cmn-Hant…` (lower-cased). */
const TRADITIONAL_CHINESE = /^(?:zh-(?:tw|hk|hant)|cmn-hant)(?:-|$)/;

/**
 * The app code for a language Gemini reported: Traditional Chinese, however tagged, as the app's own; a locale of a
 * row; else an offered source code itself (detection may answer `zh` or `no`); else the primary subtag's row or app
 * code; null when unknown.
 */
export function appLanguageOf(raw: string | undefined): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (TRADITIONAL_CHINESE.test(lower)) return ZH_HANT;
  const primary = lower.split('-')[0];
  return APP_OF_LOCALE.get(lower) ?? APP_OF_SOURCE.get(lower) ?? APP_OF_PRIMARY.get(primary) ?? APP_OF_SOURCE.get(primary) ?? null;
}
