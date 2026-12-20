import { describe, it, expect } from 'vitest';
import type { GeminiTranscribeConfig } from './config';
import { AUDIO_STREAM_END, setupFrame } from './wire';

const base: GeminiTranscribeConfig = { model: 'gemini-transcribe-live-1', manual: false, languageCodes: ['ja-JP'], detected: false };

function expected(manual: boolean, vocabulary?: string[]) {
  return {
    setup: {
      model: 'models/gemini-transcribe-live-1',
      generationConfig: { responseModalities: ['TEXT'] },
      inputAudioTranscription: { languageCodes: ['ja-JP'], ...(vocabulary ? { customVocabulary: vocabulary } : {}) },
      realtimeInputConfig: { automaticActivityDetection: { disabled: manual } },
    },
  };
}

describe('setupFrame', () => {
  it.each([
    ['auto, no words', false, undefined],
    ['auto, with words', false, ['Sokuji', '同時通訳']],
    ['manual, no words', true, undefined],
    ['manual, with words', true, ['Sokuji']],
  ])('%s', (_name, manual, vocabulary) => {
    const c = { ...base, manual, ...(vocabulary ? { vocabulary } : {}) };
    expect(JSON.parse(setupFrame(c))).toEqual(expected(manual, vocabulary));
  });

  it('asks for detection with an empty language list and omits customVocabulary without words', () => {
    const frame = JSON.parse(setupFrame({ ...base, languageCodes: [], detected: true }));
    expect(frame.setup.inputAudioTranscription).toEqual({ languageCodes: [] });
  });

  it('never carries the keys this provider does not use', () => {
    const text = setupFrame({ ...base, vocabulary: ['a'] });
    for (const key of ['mode', 'outputAudioTranscription', 'speechConfig', 'sessionResumption']) expect(text).not.toContain(`"${key}"`);
  });
});

describe('AUDIO_STREAM_END', () => {
  it('is the audioStreamEnd realtime input', () => {
    expect(JSON.parse(AUDIO_STREAM_END)).toEqual({ realtimeInput: { audioStreamEnd: true } });
  });
});
