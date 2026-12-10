/**
 * The source transcript's hints for a Realtime session's
 * `audio.input.transcription` (choice 5): copied, pure, from
 * `src/services/providers/openaiTranscriptionContext.ts` (deleted since
 * with the old client), less its reverse helpers — the
 * builder takes each leg's own direction, so the participant's hint is
 * built for the language it hears (D17).
 *
 * Both transcription models (`TRANSCRIPT_MODELS`) take `languages` (min
 * length 1) and `keywords` (an array of strings) — verified against the live
 * API on 2026-08-01 (model `gpt-realtime-2.1-mini`, session type `realtime`).
 * A field the model does not take refuses the whole `session.update`. The
 * retired models took a singular `language` and a `prompt` instead; their
 * branch went with them.
 *
 * The `openai` SDK's `AudioTranscription` type lacks `languages` and
 * `keywords`: the wire widens it.
 */

/**
 * Language codes the transcription config accepts: the enumeration the API
 * returns when it refuses a code, plus `fil` and `yue`, absent from it yet
 * accepted when probed. Anything else is dropped rather than sent: a
 * refused `session.update` is a dead session.
 */
const SUPPORTED_LANGUAGE_CODES: ReadonlySet<string> = new Set([
  'af', 'ar', 'az', 'be', 'bg', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el',
  'en', 'es', 'et', 'fa', 'fi', 'fr', 'gl', 'he', 'hi', 'hr', 'hu', 'hy',
  'id', 'is', 'it', 'iw', 'ja', 'kk', 'kn', 'ko', 'lt', 'lv', 'mi', 'mk',
  'mr', 'ms', 'ne', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr',
  'sv', 'sw', 'ta', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'zh',
  'fil', 'yue',
]);

/** The `audio.input.transcription` payload. */
export interface TranscriptionHint {
  model: string;
  languages?: string[];
  keywords?: string[];
}

/**
 * A language value as a code the config accepts, or null: the region
 * stripped (`en-AU`, `zh-CN`, `es-419` are refused), three-letter codes kept
 * whole, and a language with no supported code — `auto` among them — none.
 */
export function normalizeTranscriptionLanguage(value: string | undefined | null): string | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  if (!lower) return null;
  if (SUPPORTED_LANGUAGE_CODES.has(lower)) return lower;
  const base = lower.split(/[_-]/)[0];
  return SUPPORTED_LANGUAGE_CODES.has(base) ? base : null;
}

/**
 * The hint for `model` hearing `sourceLanguage`: the language as `languages` and the word list's written forms as
 * `keywords`, each left out when empty (`languages` refuses an empty array).
 */
export function buildTranscriptionHint(model: string, sourceLanguage: string | undefined, words: { terms?: readonly string[] } = {}): TranscriptionHint {
  const hint: TranscriptionHint = { model };
  const language = normalizeTranscriptionLanguage(sourceLanguage);
  const keywords = [...new Set(words.terms ?? [])];
  if (language) hint.languages = [language];
  if (keywords.length > 0) hint.keywords = keywords;
  return hint;
}
