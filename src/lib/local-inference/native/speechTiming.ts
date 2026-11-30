/**
 * How long a sentence will take to say (streaming design §5.4), shared by NativeTtsClient's synthesis budget and the
 * streamed-speech pre-buffer. A rate per writing system: Chinese and Japanese say far fewer characters a second than
 * Latin text does, so the old single 12 chars/s understated them two to three times.
 */

/** Assumed RTF when the engine reported none (an older engine, or a plan with no measurement): the slowest family
 *  measured on the reference box (index_tts2, 7.87 on GB10 CPU), so an unknown model is treated like the worst known
 *  one rather than like a fast one. */
export const TTS_ASSUMED_RTF = 8;

/** Characters said per second, per script. Set from the measured sentences in the streaming measurements (Task 16). */
export const CHARS_PER_SECOND = { han: 4, kana: 7, hangul: 5, other: 12 } as const;

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;

function rateOf(ch: string): number {
  if (HAN.test(ch)) return CHARS_PER_SECOND.han;
  if (KANA.test(ch)) return CHARS_PER_SECOND.kana;
  if (HANGUL.test(ch)) return CHARS_PER_SECOND.hangul;
  return CHARS_PER_SECOND.other;
}

/** The sum, over the text's code points, of 1 / the rate of each one's script, in seconds. */
export function estimateSpeechSeconds(text: string): number {
  let s = 0;
  for (const ch of text) s += 1 / rateOf(ch);
  return s;
}
