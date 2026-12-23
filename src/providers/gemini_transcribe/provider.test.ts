import { describe, it, expect } from 'vitest';
import { ALL_STAGES, TR, TR_TL } from '../../lib/lineup/types';
import { GEMINI_KEY_STORED_AT } from '../geminiKey';
import { GEMINI_TRANSCRIBE_DEFAULTS } from './settings';
import { geminiTranscribeProvider as p } from './provider';

describe('Gemini Transcribe', () => {
  const [unit] = p.units;

  it('is an own-key provider on every platform, on the Gemini key', () => {
    expect(p.kind).toBe('own-key');
    expect(p.platforms).toEqual(['electron', 'extension', 'web']);
    expect(p.credentials.storedAt).toBe(GEMINI_KEY_STORED_AT);
    expect(p.settings.key).toBe('geminiTranscribe');
    expect(p.settingsStages).toEqual([TR]);
    expect(p.endToEnd).toBeUndefined();
  });

  it('has one unit, which occupies transcription alone', () => {
    expect(p.units.map((u) => u.id)).toEqual(['transcription']);
    expect(unit.occupies(GEMINI_TRANSCRIBE_DEFAULTS, new Set(['transcription']))).toEqual(['transcription']);
    expect(unit.occupies(GEMINI_TRANSCRIBE_DEFAULTS, new Set(TR_TL))).toBeNull();
    expect(unit.occupies(GEMINI_TRANSCRIBE_DEFAULTS, new Set(ALL_STAGES))).toBeNull();
  });

  it('never speaks, takes both turn modes and the provider\'s boundaries', () => {
    expect(unit.capabilities(GEMINI_TRANSCRIBE_DEFAULTS)).toEqual({
      speech: 'never', turns: ['auto', 'manual'], boundaries: 'provider', textInput: false, faceToFace: false, participantSpeech: true,
    });
  });

  it('reads the Gemini key', () => {
    const auth = { signedIn: false, getToken: async () => null };
    expect(p.credentials.read({ apiKey: 'k' }, auth)).toEqual({ apiKey: 'k' });
    expect(p.credentials.read({ apiKey: '' }, auth)).toHaveProperty('missing');
  });
});
