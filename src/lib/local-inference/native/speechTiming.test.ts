/** How long a sentence will take to say, per writing system (streaming design §5.4). */
import { describe, expect, it } from 'vitest';
import { CHARS_PER_SECOND, TTS_ASSUMED_RTF, estimateSpeechSeconds } from './speechTiming';

describe('estimateSpeechSeconds', () => {
  it('counts each code point at its script rate', () => {
    expect(estimateSpeechSeconds('Hello world')).toBeCloseTo(11 / 13, 10);
    expect(estimateSpeechSeconds('你好世界')).toBeCloseTo(4 / 3.3, 10);
    expect(estimateSpeechSeconds('こんにちは')).toBeCloseTo(5 / 5.5, 10);
    expect(estimateSpeechSeconds('안녕하세요')).toBeCloseTo(5 / 4.1, 10);
    expect(estimateSpeechSeconds('Hi 世界')).toBeCloseTo(3 / 13 + 2 / 3.3, 10);
  });

  it('a digit is read out as a word: it counts at the ideograph rate, ASCII and full-width alike', () => {
    expect(estimateSpeechSeconds('1234567890')).toBeCloseTo(10 / CHARS_PER_SECOND.digit, 10);
    expect(estimateSpeechSeconds('１２３')).toBeCloseTo(3 / CHARS_PER_SECOND.digit, 10);
    expect(CHARS_PER_SECOND.digit).toBe(CHARS_PER_SECOND.han);
    expect(estimateSpeechSeconds('Call 911')).toBeCloseTo(5 / 13 + 3 / 3.3, 10);
  });

  it('a 30-character Chinese sentence is four times the Latin-rate guess', () => {
    expect(estimateSpeechSeconds('我'.repeat(30))).toBeCloseTo(30 / 3.3, 10);
    expect(estimateSpeechSeconds('我'.repeat(30))).toBeGreaterThan(3.9 * (30 / CHARS_PER_SECOND.other));
  });

  it('Thai, Arabic and emoji text use the other rate and stay finite (Review Focus 5)', () => {
    for (const t of ['สวัสดีครับ', 'مرحبا بالعالم', '👋🌍👋']) {
      const s = estimateSpeechSeconds(t);
      expect(Number.isFinite(s), t).toBe(true);
      expect(s, t).toBeCloseTo([...t].length / CHARS_PER_SECOND.other, 10);
    }
    expect(estimateSpeechSeconds('')).toBe(0);
  });

  it('keeps the assumed RTF of an unmeasured model', () => {
    expect(TTS_ASSUMED_RTF).toBe(8);
  });
});
