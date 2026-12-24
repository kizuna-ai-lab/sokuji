/**
 * How long a sentence will take to say (streaming design §5.4), shared by NativeTtsClient's synthesis budget and the
 * streamed-speech pre-buffer. A rate per writing system: Chinese and Japanese say far fewer characters a second than
 * Latin text does, so the old single 12 chars/s understated them two to three times.
 */

/**
 * The speech families the native engine passes the speed setting to (sk_tts_request.cpp's `speed` / `speaking_rate`
 * options); every other family ignores it. A test reads that block and compares, so the two cannot drift.
 */
export const SPEED_FAMILIES: ReadonlySet<string> = new Set([
  'supertonic', 'kokoro_tts', 'kitten_tts', 'inflect_v2', 'piper_tts', 'sanotts', 'tiny_voca', 'zipvoice',
  'kitten_tts_mini2', 'kale_tts', 'gigaedge_tts', 'reverb',
]);

/** Load families that resolve to an engine family of SPEED_FAMILIES under another name (sk_tts_request.cpp's table: sanoTTS has one name per graph). */
const SPEED_ALIASES: Readonly<Record<string, string>> = { sanotts_nano: 'sanotts', sanotts_piperlite: 'sanotts' };

/** The engine passes the speed setting to a card of this load family. */
export function honoursSpeed(family: string | undefined): boolean {
  return family !== undefined && SPEED_FAMILIES.has(SPEED_ALIASES[family] ?? family);
}

/**
 * The speed a family actually speaks at: the setting for a family that honours it, else 1. It does not clamp: the
 * settings slider (0.5-2.0) lies inside every family's own clamp in the engine (0.5-2.0 for inflect_v2, piper_tts and
 * sanotts; 0.25-4.0 for tiny_voca).
 */
export function appliedSpeed(family: string | undefined, speed: number): number {
  return honoursSpeed(family) ? speed : 1;
}

/** Assumed RTF when the engine reported none (an older engine, or a plan with no measurement): the slowest family
 *  measured on the reference box (index_tts2, 7.87 on GB10 CPU), so an unknown model is treated like the worst known
 *  one rather than like a fast one. */
export const TTS_ASSUMED_RTF = 8;

/** Characters said per second, per script, from the sentences measured in the streaming runs (every card's FLEURS
 *  sentences, characters vs audio seconds): each rate is the largest at which the estimate is at least the real length
 *  for 80 % of that language's sentences (other: en; han: zh; kana: ja with han fixed). Hangul keeps its 5:4 ratio to han. */
// digit: a digit is read out as a word ("seven", 七), so it takes about an ideograph's time; the native Qwen3-TTS length
// bound counts it the same way (sk_tts_request.cpp qwen3_max_tokens), and the engine's runaway cap must stay above it.
export const CHARS_PER_SECOND = { han: 3.3, kana: 5.5, hangul: 4.1, digit: 3.3, other: 13 } as const;

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
const DIGIT = /[0-9\uFF10-\uFF19]/u;

function rateOf(ch: string): number {
  if (HAN.test(ch)) return CHARS_PER_SECOND.han;
  if (KANA.test(ch)) return CHARS_PER_SECOND.kana;
  if (HANGUL.test(ch)) return CHARS_PER_SECOND.hangul;
  if (DIGIT.test(ch)) return CHARS_PER_SECOND.digit;
  return CHARS_PER_SECOND.other;
}

/** The sum, over the text's code points, of 1 / the rate of each one's script, divided by the speed it is said at, in
 *  seconds. Callers pass appliedSpeed(family, setting); a non-finite or non-positive speed counts as 1. */
export function estimateSpeechSeconds(text: string, speed = 1): number {
  let s = 0;
  for (const ch of text) s += 1 / rateOf(ch);
  return s / (Number.isFinite(speed) && speed > 0 ? speed : 1);
}
