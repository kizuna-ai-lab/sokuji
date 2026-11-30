/** How long a sentence will take to say, per writing system (streaming design §5.4). */
import { describe, expect, it } from 'vitest';
import { CHARS_PER_SECOND, TTS_ASSUMED_RTF, estimateSpeechSeconds } from './speechTiming';

describe('estimateSpeechSeconds', () => {
  it('counts each code point at its script rate', () => {
    expect(estimateSpeechSeconds('Hello world')).toBeCloseTo(11 / 12, 10);
    expect(estimateSpeechSeconds('你好世界')).toBeCloseTo(1.0, 10);
    expect(estimateSpeechSeconds('こんにちは')).toBeCloseTo(5 / 7, 10);
    expect(estimateSpeechSeconds('안녕하세요')).toBeCloseTo(1.0, 10);
    expect(estimateSpeechSeconds('Hi 世界')).toBeCloseTo(3 / 12 + 2 / 4, 10);
  });

  it('a 30-character Chinese sentence is three times the old 12 chars/s guess', () => {
    expect(estimateSpeechSeconds('我'.repeat(30))).toBeCloseTo(3 * (30 / 12), 10);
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
