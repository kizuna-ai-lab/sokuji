/**
 * The source transcript's hints (choice 5): the cases of
 * `openaiTranscriptionContext.test.ts`, which move with the copied module,
 * less the reverse helpers' (D17: the participant's hint is built for its
 * own direction — `config.test.ts` pins that).
 */
import { describe, it, expect } from 'vitest';
import { AUTO } from '../../lib/provider/languages';
import { REALTIME_LANGUAGES, TRANSCRIPT_MODELS } from './settings';
import { buildTranscriptionHint, normalizeTranscriptionLanguage } from './transcription';

describe('normalizeTranscriptionLanguage', () => {
  it('passes supported base codes through, and strips the region from variants the API refuses', () => {
    expect(normalizeTranscriptionLanguage('en')).toBe('en');
    expect(normalizeTranscriptionLanguage('ja')).toBe('ja');
    for (const [value, code] of [['en-AU', 'en'], ['en-GB', 'en'], ['en-US', 'en'], ['zh-CN', 'zh'], ['zh-TW', 'zh'], ['es-419', 'es'], ['pt-BR', 'pt'], ['pt-PT', 'pt']]) {
      expect(normalizeTranscriptionLanguage(value), value).toBe(code);
    }
  });

  it('keeps three-letter codes whole, and is case-insensitive', () => {
    expect(normalizeTranscriptionLanguage('fil')).toBe('fil');
    expect(normalizeTranscriptionLanguage('yue')).toBe('yue');
    expect(normalizeTranscriptionLanguage('EN_us')).toBe('en');
  });

  it('answers null for a language the API has no code for, for Auto-detect, and for nothing', () => {
    for (const code of ['am', 'bn', 'gu', 'ml', 'te', AUTO, 'xx', '', '   ']) expect(normalizeTranscriptionLanguage(code), code).toBeNull();
    expect(normalizeTranscriptionLanguage(undefined)).toBeNull();
  });

  it('never emits a code outside the verified allowlist for any language the provider offers', () => {
    const allowed = new Set([
      'af', 'ar', 'az', 'be', 'bg', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el',
      'en', 'es', 'et', 'fa', 'fi', 'fr', 'gl', 'he', 'hi', 'hr', 'hu', 'hy',
      'id', 'is', 'it', 'iw', 'ja', 'kk', 'kn', 'ko', 'lt', 'lv', 'mi', 'mk',
      'mr', 'ms', 'ne', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr',
      'sv', 'sw', 'ta', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'zh', 'fil', 'yue',
    ]);
    expect(REALTIME_LANGUAGES).toHaveLength(55);
    for (const option of REALTIME_LANGUAGES) {
      const code = normalizeTranscriptionLanguage(option.value);
      if (code !== null) expect(allowed.has(code), `${option.value} -> ${code}`).toBe(true);
    }
  });
});

describe('buildTranscriptionHint', () => {
  it('sends the language as languages and the written forms as keywords; the background goes nowhere', () => {
    expect(buildTranscriptionHint('gpt-live-transcribe', 'en-US', { terms: ['Sokuji', 'Kizuna AI'] })).toEqual({ model: 'gpt-live-transcribe', languages: ['en'], keywords: ['Sokuji', 'Kizuna AI'] });
    const words = { terms: ['Sokuji'], background: 'Weekly sync.' };
    expect(buildTranscriptionHint('gpt-transcribe', 'zh-CN', words)).toEqual({ model: 'gpt-transcribe', languages: ['zh'], keywords: ['Sokuji'] });
  });

  it('omits the language rather than sending an empty array or an unknown code — Auto-detect included — and keywords that parse to nothing', () => {
    expect(buildTranscriptionHint('gpt-live-transcribe', 'bn', {})).toEqual({ model: 'gpt-live-transcribe' });
    expect(buildTranscriptionHint('gpt-live-transcribe', AUTO, { terms: ['Sokuji'] })).toEqual({ model: 'gpt-live-transcribe', keywords: ['Sokuji'] });
    expect(buildTranscriptionHint('gpt-transcribe', 'ja', { terms: [] })).toEqual({ model: 'gpt-transcribe', languages: ['ja'] });
    expect(buildTranscriptionHint('gpt-transcribe', 'ja', { terms: ['Sokuji', 'Sokuji'] }).keywords).toEqual(['Sokuji']);
  });

  it('keeps every model the settings offer to a payload the API accepts', () => {
    expect(TRANSCRIPT_MODELS).toEqual(['gpt-live-transcribe', 'gpt-transcribe']);
    for (const model of TRANSCRIPT_MODELS) expect(buildTranscriptionHint(model, 'en-AU', { terms: ['Sokuji'] }), model).toEqual({ model, languages: ['en'], keywords: ['Sokuji'] });
  });
});
