import { describe, expect, it } from 'vitest';
import {
  effectiveTranscribeModel,
  GEMINI_TRANSCRIBE_DEFAULTS,
  isTranscribeLiveModel,
  migrateGeminiTranscribeSettings,
  sortTranscribeModels,
} from './settings';

const LISTED = [{ id: 'gemini-3.5-transcribe-live' }, { id: 'gemini-transcribe-live-1' }];

describe('gemini transcribe settings', () => {
  it('sorts numbered ids first, higher first, then the rest newest first', () => {
    expect(sortTranscribeModels(['gemini-3.5-transcribe-live', 'gemini-transcribe-live-1', 'gemini-transcribe-live-2'])).toEqual([
      'gemini-transcribe-live-2',
      'gemini-transcribe-live-1',
      'gemini-3.5-transcribe-live',
    ]);
  });

  it('sorts numbers numerically, not as text', () => {
    expect(sortTranscribeModels(['gemini-transcribe-live-2', 'gemini-transcribe-live-10'])).toEqual(['gemini-transcribe-live-10', 'gemini-transcribe-live-2']);
  });

  it('runs the default model when none is saved', () => {
    expect(effectiveTranscribeModel({ model: '' }, LISTED)).toBe('gemini-transcribe-live-1');
  });

  it('keeps a saved model the list has', () => {
    expect(effectiveTranscribeModel({ model: 'gemini-3.5-transcribe-live' }, LISTED)).toBe('gemini-3.5-transcribe-live');
  });

  it('falls to the default when the saved model is not listed', () => {
    expect(effectiveTranscribeModel({ model: 'gone' }, LISTED)).toBe('gemini-transcribe-live-1');
  });

  it('falls to the first sorted when the default is not listed either', () => {
    expect(effectiveTranscribeModel({ model: '' }, [{ id: 'gemini-3-transcribe-live' }, { id: 'gemini-3.5-transcribe-live' }])).toBe('gemini-3.5-transcribe-live');
  });

  it('keeps the saved model while nothing is listed', () => {
    expect(effectiveTranscribeModel({ model: 'saved' }, [])).toBe('saved');
  });

  it('recognises transcribe-live ids only', () => {
    expect(isTranscribeLiveModel('gemini-transcribe-live-1')).toBe(true);
    expect(isTranscribeLiveModel('Gemini-3.5-Transcribe-Live')).toBe(true);
    expect(isTranscribeLiveModel('gemini-transcribe-1')).toBe(false);
  });

  it('migrates: keeps a string model, drops anything else', () => {
    expect(migrateGeminiTranscribeSettings({ model: 'x' })).toEqual({ model: 'x' });
    expect(migrateGeminiTranscribeSettings({ model: 3 })).toEqual(GEMINI_TRANSCRIBE_DEFAULTS);
    expect(migrateGeminiTranscribeSettings({})).toEqual({ model: '' });
  });
});
