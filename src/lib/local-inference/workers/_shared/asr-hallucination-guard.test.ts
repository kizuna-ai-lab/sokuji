import { describe, it, expect } from 'vitest';
import {
  MIN_SPEECH_PEAK,
  MIN_SPEECH_RMS,
  collapseAsrRepetition,
  computeAudioEnergy,
  isAsrHallucination,
  isSilentAudio,
  sanitizeAsrTranscript,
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

describe('ASR non-speech and pure-filler filter', () => {
  it('drops empty, punctuation-only, non-speech-tag-only, and single-letter filler outputs', () => {
    const nonSpeech = [
      '[音楽]',
      '(applause)',
      '（笑）',
      '【拍手】',
      '♪ music ♪',
      '[music] (applause)',
      'ああああああ',
      'eeeee',
      'uuuuuu',
      '...',
      '！？',
      '   ',
    ];
    for (const sample of nonSpeech) {
      expect(isAsrHallucination(sample), `should drop: ${sample}`).toBe(true);
    }
  });

  it('never drops genuine spoken utterances across languages or video/meeting closings', () => {
    const realSpeech = [
      'お疲れ様でした。',
      'よろしくお願いします。',
      'ご視聴ありがとうございました。',
      'Hôm nay, chúng tôi muốn bắt đầu cuộc thảo luận với một tình huống cụ thể.',
      'Vâng, để tôi kiểm tra lại lịch trình triển khai nhé.',
      'Cảm ơn các bạn đã lắng nghe.',
      'Hẹn gặp lại các bạn trong những video tiếp theo.',
      '次回のミーティングで確認しましょう。',
      'Sounds good, let us review the pull request.',
      'Thank you for watching this video.',
      '[music] Welcome back everyone.',
      '(see section 2 for details)',
      '10000',
    ];
    for (const sample of realSpeech) {
      expect(isAsrHallucination(sample), `should keep: ${sample}`).toBe(false);
    }
  });

  it('drops repeated single-letter fillers before repetition collapse while keeping genuine 1-char speech', () => {
    expect(sanitizeAsrTranscript('eeeee')).toBe('');
    expect(sanitizeAsrTranscript('ああああああ')).toBe('');
    expect(sanitizeAsrTranscript('[music]')).toBe('');
    expect(sanitizeAsrTranscript('あ')).toBe('あ');
    expect(sanitizeAsrTranscript('設定、設定、設定、設定、設定')).toBe('設定');
  });
});

describe('ASR runaway repetition collapser', () => {
  it('collapses single-unit repetition loops down to one copy', () => {
    expect(collapseAsrRepetition('設定、設定、設定、設定、設定')).toBe('設定');
    expect(collapseAsrRepetition('設定設定設定設定設定')).toBe('設定');
    expect(collapseAsrRepetition('Okay, yeah, yeah, yeah, yeah, yeah')).toBe('Okay, yeah');
    expect(collapseAsrRepetition('Number 5, 5, 5, 5, 5')).toBe('Number 5');
  });

  it('preserves large numbers with repeated digits and short legitimate repeats', () => {
    expect(collapseAsrRepetition('Budget is 10000 dollars.')).toBe('Budget is 10000 dollars.');
    expect(collapseAsrRepetition('Revenue reached 1,000,000 USD.')).toBe('Revenue reached 1,000,000 USD.');
    expect(collapseAsrRepetition('Tổng chi phí là 100,000,000 đồng.')).toBe('Tổng chi phí là 100,000,000 đồng.');
    expect(collapseAsrRepetition('Budget is 1 000 000 000 000 dollars.')).toBe('Budget is 1 000 000 000 000 dollars.');
    expect(collapseAsrRepetition('Budget is 1 000 000 000 000 000 000 000 000 dollars.')).toBe(
      'Budget is 1 000 000 000 000 000 000 000 000 dollars.',
    );
    expect(collapseAsrRepetition('予算は100000000円です。')).toBe('予算は100000000円です。');
    expect(collapseAsrRepetition('Wait... yes, yes, yes.')).toBe('Wait... yes, yes, yes.');
    expect(collapseAsrRepetition('Wait.... let me check')).toBe('Wait.... let me check');
    expect(collapseAsrRepetition('えっと……確認します')).toBe('えっと……確認します');
  });

  it('collapses multi-word phrase loops while preserving preceding speech', () => {
    expect(
      collapseAsrRepetition('Tôi muốn hỏi cái gì, cái gì, cái gì, cái gì, cái gì'),
    ).toBe('Tôi muốn hỏi cái gì');
    expect(
      collapseAsrRepetition('We should check it out, check it out, check it out, check it out'),
    ).toBe('We should check it out');
  });

  it('drops a truncated trailing fragment of a multi-word loop cut off by max_new_tokens', () => {
    expect(
      collapseAsrRepetition('Em nghĩ là cái gì thế, cái gì thế, cái gì thế, cái gì thế, cái gì'),
    ).toBe('Em nghĩ là cái gì thế');
  });

  it('preserves real speech following a mid-sentence phrase loop', () => {
    expect(
      collapseAsrRepetition('First, go back, go back, go back, go back, then open settings.'),
    ).toBe('First, go back, then open settings.');
  });

  it('handles case-insensitive multi-word loops', () => {
    expect(
      collapseAsrRepetition('Not yet, not yet, Not yet, not yet, not yet'),
    ).toBe('Not yet');
  });

  it('collapses monotonic counting hallucinations down to the first number', () => {
    expect(
      collapseAsrRepetition('Dự kiến vào tháng 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,'),
    ).toBe('Dự kiến vào tháng 6');
    expect(
      collapseAsrRepetition('Item 1, 2, 3, 4, 5, 6, 7, 8, 9 and done.'),
    ).toBe('Item 1 and done.');
  });

  it('preserves legitimate short counting sequences and non-consecutive numbers', () => {
    expect(collapseAsrRepetition('Steps 1, 2, 3, 4, 5, 6, 7 are ready.')).toBe(
      'Steps 1, 2, 3, 4, 5, 6, 7 are ready.',
    );
    expect(collapseAsrRepetition('Odd ports: 1, 3, 5, 7, 9, 11, 13, 15, 17.')).toBe(
      'Odd ports: 1, 3, 5, 7, 9, 11, 13, 15, 17.',
    );
  });

  it('handles pathological digit/comma inputs in linear time without regex backtracking', () => {
    const start = performance.now();
    const out = collapseAsrRepetition('1 '.repeat(40) + '1,1');
    expect(performance.now() - start).toBeLessThan(100);
    expect(out.length).toBeLessThan(20);
  });

  it('normalizes extra whitespace while keeping normal utterances intact', () => {
    expect(collapseAsrRepetition('  Let us   deploy   the release   today.  ')).toBe(
      'Let us deploy the release today.',
    );
  });
});
