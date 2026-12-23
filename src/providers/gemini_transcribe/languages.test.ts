import { describe, expect, it } from 'vitest';
import { AUTO } from '../../lib/language/code';
import { reverseSupported } from '../../lib/provider/languages';
import { TEXT_MODEL_LANGUAGES } from '../../lib/textModel/languages';
import { appLanguageOf, GEMINI_TRANSCRIBE_LOCALES, geminiTranscribeLanguages as languages, languageCodesFor } from './languages';

const settings = { model: '' };
const values = (xs: readonly { value: string }[]) => xs.map((o) => o.value);

describe('gemini transcribe languages', () => {
  it('holds the 81 locales of Google\'s table', () => {
    expect(GEMINI_TRANSCRIBE_LOCALES.reduce((n, row) => n + row.length - 1, 0)).toBe(81);
  });

  it('names the locale to send', () => {
    expect(languageCodesFor('ja')).toEqual(['ja-JP']);
    expect(languageCodesFor('zh')).toEqual(['cmn-Hans-CN']);
    expect(languageCodesFor('no')).toEqual(['nb-NO']);
  });

  it('sends none for auto and Traditional Chinese: detection', () => {
    expect(languageCodesFor('auto')).toEqual([]);
    expect(languageCodesFor('zh-Hant')).toEqual([]);
  });

  it('reads a reported language back as an app code', () => {
    expect(appLanguageOf('en')).toBe('en');
    expect(appLanguageOf('en-GB')).toBe('en');
    expect(appLanguageOf('EN-gb')).toBe('en');
    expect(appLanguageOf('cmn-Hans-CN')).toBe('zh');
    expect(appLanguageOf('cmn')).toBe('zh');
    expect(appLanguageOf('nb')).toBe('no');
    expect(appLanguageOf('yue')).toBe('yue');
    expect(appLanguageOf('pt-PT')).toBe('pt');
    expect(appLanguageOf('zh')).toBe('zh');
    expect(appLanguageOf('no')).toBe('no');
    expect(appLanguageOf('zh-CN')).toBe('zh');
    expect(appLanguageOf('zh-Hant')).toBe('zh-Hant');
    expect(appLanguageOf('NB')).toBe('no');
    expect(appLanguageOf('xx')).toBeNull();
    expect(appLanguageOf(undefined)).toBeNull();
  });

  it("reads Traditional Chinese back as the app's Traditional Chinese, however Gemini tags it", () => {
    for (const raw of ['zh-TW', 'zh-HK', 'zh-Hant', 'zh-Hant-TW', 'ZH-HANT-HK', 'cmn-Hant', 'cmn-Hant-TW']) expect(appLanguageOf(raw), raw).toBe('zh-Hant');
    // Simplified Chinese and Cantonese stay as they were.
    for (const raw of ['zh', 'zh-CN', 'cmn', 'cmn-Hans-CN']) expect(appLanguageOf(raw), raw).toBe('zh');
    expect(appLanguageOf('yue-Hant-HK')).toBe('yue');
  });

  it('offers auto, then 76 languages with Traditional Chinese and Cantonese', () => {
    const sources = values(languages.sources(settings));
    expect(sources[0]).toBe(AUTO);
    expect(sources).toContain('zh-Hant');
    expect(sources).toContain('yue');
    expect(sources).toHaveLength(77);
  });

  it('targets the text model\'s languages but the source, never auto, yue or zh-Hant', () => {
    const targets = values(languages.targets('en', settings));
    expect(targets).not.toContain(AUTO);
    expect(targets).not.toContain('yue');
    expect(targets).not.toContain('zh-Hant');
    expect(languages.targets('en', settings)).toEqual(TEXT_MODEL_LANGUAGES.filter((o) => o.value !== 'en'));
  });

  it('supports the reverse of en to ja, not of yue to en', () => {
    expect(reverseSupported({ languages } as never, settings, { source: 'en', target: 'ja' })).toBe(true);
    expect(reverseSupported({ languages } as never, settings, { source: 'yue', target: 'en' })).toBe(false);
  });

  it('has a wire row for every source and target: round-trips sources, never throws on targets', () => {
    for (const source of values(languages.sources(settings))) {
      const wire = languages.wire.toWire(source);
      expect(languages.wire.fromWire(wire)).toBe(source);
      for (const target of values(languages.targets(source, settings))) {
        expect(() => languages.wire.toWire(target)).not.toThrow();
      }
    }
  });

  it('reverses a pair whose target is heard, and has no reverse for a text-model-only target', () => {
    expect(languages.reverse?.({ source: 'en', target: 'ja' }, settings)).toEqual({ source: 'ja', target: 'en' });
    expect(languages.reverse?.({ source: 'en', target: 'ur' }, settings)).toBeNull();
  });
});
