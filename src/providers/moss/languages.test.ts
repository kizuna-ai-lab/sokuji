import { describe, it, expect } from 'vitest';
import { mossBase, mossLanguage, mossVoiceKey, mossWire } from './languages';

describe("MOSS's languages", () => {
  it('names each language as MOSS lists it', () => {
    expect(mossWire.codes).toHaveLength(43);
    expect(mossLanguage('ja')).toBe('Japanese');
    expect(mossLanguage('fa')).toBe('Farsi');
    expect(mossLanguage('es')).toBe('Spanish (Spain)');
  });

  it('reads a regional or written form as its language', () => {
    expect(mossLanguage('pt-BR')).toBe('Portuguese (Portugal)');
    expect(mossLanguage('zh-Hant')).toBe('Chinese');
    expect(mossLanguage('nb')).toBe('Norwegian');
    expect(mossBase('zh-TW')).toBe('zh');
  });

  it('has none for a language MOSS does not read', () => {
    for (const code of ['yue', 'he', 'auto', 'en+ja', 'xx']) expect(mossLanguage(code), code).toBeNull();
  });

  it('asks the voice list by its own keys', () => {
    expect(mossVoiceKey('en-GB')).toBe('en-US');
    expect(mossVoiceKey('es')).toBe('spanish');
    expect(mossVoiceKey('it')).toBeNull();
    expect(mossVoiceKey('yue')).toBeNull();
  });
});
