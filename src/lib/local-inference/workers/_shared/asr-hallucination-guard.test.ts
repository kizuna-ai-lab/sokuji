import { describe, it, expect } from 'vitest';
import {
  MIN_SPEECH_PEAK,
  MIN_SPEECH_RMS,
  computeAudioEnergy,
  isAsrHallucination,
  isSilentAudio,
  shouldKeepAsrPartial,
  shouldKeepAsrText,
} from './asr-hallucination-guard';

describe('ASR audio energy gate', () => {
  it('flags near-silent ambient hum as silent audio', () => {
    const hum = new Float32Array(16000);
    for (let i = 0; i < hum.length; i++) hum[i] = 0.0015 * Math.sin(i * 0.1);
    const energy = computeAudioEnergy(hum);
    expect(isSilentAudio(energy)).toBe(true);
  });

  it('preserves quiet real speech (-40 dBFS RMS with speech peaks)', () => {
    const speech = new Float32Array(16000);
    for (let i = 0; i < speech.length; i++) speech[i] = 0.015 * Math.sin(i * 0.05);
    const energy = computeAudioEnergy(speech);
    expect(isSilentAudio(energy)).toBe(false);
  });

  it('requires both RMS and peak to fall below floors before dropping a segment', () => {
    expect(isSilentAudio({ rms: MIN_SPEECH_RMS - 0.001, peak: MIN_SPEECH_PEAK })).toBe(false);
    expect(isSilentAudio({ rms: MIN_SPEECH_RMS, peak: MIN_SPEECH_PEAK - 0.001 })).toBe(false);
    expect(isSilentAudio({ rms: MIN_SPEECH_RMS - 0.0001, peak: MIN_SPEECH_PEAK - 0.0001 })).toBe(true);
  });

  it('handles empty buffers safely', () => {
    expect(computeAudioEnergy(new Float32Array(0))).toEqual({ rms: 0, peak: 0 });
    expect(isSilentAudio(computeAudioEnergy(new Float32Array(0)))).toBe(true);
  });
});

describe('ASR non-speech-only filter', () => {
  it('drops empty, punctuation-only, and recognized non-speech-tag-only outputs', () => {
    const nonSpeech = [
      '[music]',
      '[BLANK_AUDIO]',
      '[音楽]',
      '(applause)',
      '（笑）',
      '【拍手】',
      '♪ music ♪',
      '♪ MUSIC ♪',
      '♪ ♪',
      '♪♪',
      '♪ music applause ♪',
      '♪ ... ♪',
      '[music] (applause)',
      '...',
      '！？',
      '   ',
    ];
    for (const sample of nonSpeech) {
      expect(isAsrHallucination(sample), `should drop: ${sample}`).toBe(true);
    }
  });

  it('never drops backchannels, natural repeats, parenthetical speech, or real utterances', () => {
    const realSpeech = [
      // Real backchannels must never be dropped.
      'ええええ',
      'ああああああ',
      'mmmm',
      'eeeee',
      // Natural spoken repeats and counting stay intact.
      'はいはいはいはい',
      'no no no no',
      'ハハハハ',
      '1, 2, 3, 4, 5, 6, 7, 8, 9, 10',
      // Genuine speech and parenthetical content.
      'お疲れ様でした。',
      'よろしくお願いします。',
      'Sounds good, let us review the pull request.',
      '[music] Welcome back everyone.',
      '(see section 2 for details)',
      '10000',
      // Lyrics inside musical notes are speech, not a music cue.
      '♪ 愛してる ♪',
      '♪ la la la, my love ♪',
      '♪ music is my life ♪',
    ];
    for (const sample of realSpeech) {
      expect(isAsrHallucination(sample), `should keep: ${sample}`).toBe(false);
    }
  });

  it('drops unfinished non-speech cue prefixes from partials, but not from finals', () => {
    const unfinishedCues = [
      '[music', '[mus', '[MUSIC', '(appl', '(L', '(laugh', '（笑', '【拍', '♪ mus', '♪ MUSIC', '♪ music appl',
      '[blank', '[blank a', '[blank_audio',
      // A complete cue followed by an unfinished one (`[music] (appl`).
      '[music] (appl', '[music] [mus', '(applause) ♪ mus', '♪♪ (laugh',
    ];
    for (const sample of unfinishedCues) {
      expect(shouldKeepAsrPartial(sample, true), `partial should drop: ${sample}`).toBe(false);
      expect(shouldKeepAsrText(sample, true), `final keeps (not a cue yet): ${sample}`).toBe(true);
    }

    const realPartials = [
      '(Let me explain',
      '[music] Welcome back',
      '[music] (Let me',
      '♪ music is my life ♪',
      '♪ 愛してる',
      '♪ la la',
      'music',
      '(see section 2)',
      '10000',
    ];
    for (const sample of realPartials) {
      expect(shouldKeepAsrPartial(sample, true), `partial should keep: ${sample}`).toBe(true);
    }
  });

  it('partials keep text as-is when filterHallucinations is false, still dropping empty strings', () => {
    expect(shouldKeepAsrPartial('[music', false)).toBe(true);
    expect(shouldKeepAsrPartial('...', false)).toBe(true);
    expect(shouldKeepAsrPartial('   ', false)).toBe(false);
    expect(shouldKeepAsrPartial('', true)).toBe(false);
  });

  it('keeps non-speech tags and punctuation when filterHallucinations is false, still dropping empty strings', () => {
    expect(shouldKeepAsrText('[music]', true)).toBe(false);
    expect(shouldKeepAsrText('...', true)).toBe(false);
    expect(shouldKeepAsrText('[music]', false)).toBe(true);
    expect(shouldKeepAsrText('(applause)', false)).toBe(true);
    expect(shouldKeepAsrText('...', false)).toBe(true);
    expect(shouldKeepAsrText('   ', false)).toBe(false);
  });
});
