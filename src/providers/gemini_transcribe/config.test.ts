import { describe, it, expect } from 'vitest';
import type { SessionContext } from '../../lib/contract/adapter';
import type { SharedSettings } from '../../lib/run/types';
import { buildGeminiTranscribe, describeGeminiTranscribe } from './config';
import { GEMINI_TRANSCRIBE_DEFAULTS } from './settings';

const MODEL = 'gemini-transcribe-live-1';
const SHARED: SharedSettings = {
  pauses: { sourceSeconds: 1.5, translationSeconds: 1.5 },
  reversed: () => false,
  segmentation: { mode: 'pause', sentencesPerRow: 0 },
  models: [{ id: MODEL }],
};
const ctx = (source: string, turns: 'auto' | 'manual' = 'auto'): SessionContext => ({ direction: { source, target: 'ja' }, speech: false, turns });
const build = (c: SessionContext, shared: SharedSettings = SHARED) => buildGeminiTranscribe(c, GEMINI_TRANSCRIBE_DEFAULTS, shared);

describe('buildGeminiTranscribe', () => {
  it('builds auto turns for a language Gemini has a locale for', () => {
    expect(build(ctx('en'))).toEqual({ model: MODEL, manual: false, languageCodes: ['en-US'], detected: false });
  });

  it('marks manual turns', () => {
    expect(build(ctx('en', 'manual'))).toMatchObject({ manual: true });
  });

  it('lets Gemini detect auto, and passes on the language it reports', () => {
    expect(build(ctx('auto'))).toMatchObject({ languageCodes: [], detected: true });
  });

  it('lets Gemini detect Traditional Chinese, which has no locale, but keeps the leg\'s language on its rows', () => {
    expect(build(ctx('zh-Hant'))).toMatchObject({ languageCodes: [], detected: false });
  });

  it('sends the first 1,000 written forms as the vocabulary', () => {
    const entries = Array.from({ length: 1200 }, (_, i) => ({ written: `w${i}` }));
    const c = build(ctx('en'), { ...SHARED, words: { entries, background: '' } }) as { vocabulary: string[] };
    expect(c.vocabulary).toHaveLength(1000);
    expect(c.vocabulary[0]).toBe('w0');
    expect(c.vocabulary[999]).toBe('w999');
  });

  it('has no vocabulary key without entries', () => {
    expect(build(ctx('en'))).not.toHaveProperty('vocabulary');
    expect(build(ctx('en'), { ...SHARED, words: { entries: [], background: '' } })).not.toHaveProperty('vocabulary');
  });

  it('refuses when no model is listed or saved', () => {
    expect(build(ctx('en'), { ...SHARED, models: [] })).toEqual({ refused: 'No Gemini live transcription model is available to this key.', code: 'models_required' });
  });

  it('describes its model as the ASR model', () => {
    expect(describeGeminiTranscribe({ model: MODEL, manual: false, languageCodes: [], detected: true })).toEqual({ asrModel: MODEL });
  });
});
