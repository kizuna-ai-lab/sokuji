import { describe, it, expect } from 'vitest';
import type { SharedSettings } from '../../lib/run/types';
import { DEFAULT_VOICES, migrateMossSettings, MOSS_DEFAULTS, mossVoiceFor } from './settings';
import { mossSpeechUnit } from './unit';

const shared: SharedSettings = { pauses: { sourceSeconds: 0, translationSeconds: 0 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 }, models: [] };
const context = (speech: boolean) => ({ direction: { source: 'ja', target: 'en' }, speech, turns: 'auto' as const });

describe("MOSS's speech unit", () => {
  it('occupies speech alone', () => {
    expect(mossSpeechUnit.occupies(MOSS_DEFAULTS, new Set(['speech']))).toEqual(['speech']);
    expect(mossSpeechUnit.occupies(MOSS_DEFAULTS, new Set(['translation', 'speech']))).toBeNull();
  });

  it('builds the model and the voices, and nothing for a leg that does not speak', () => {
    const s = { ...MOSS_DEFAULTS, voices: { en: 'v' } };
    const config = mossSpeechUnit.build(context(true), s, shared);
    expect(config).toEqual({ model: 'moss-tts-2.0-flash-preview', voices: { en: 'v' } });
    expect(mossSpeechUnit.describe(config as never)).toEqual({ ttsModel: 'moss-tts-2.0-flash-preview' });
    expect(mossSpeechUnit.build(context(false), s, shared)).toEqual({ off: true });
    expect(mossSpeechUnit.describe({ off: true })).toEqual({});
  });

  it('speaks what MOSS reads', () => {
    const { speaks } = mossSpeechUnit.capabilities(MOSS_DEFAULTS);
    expect(speaks!('pt-BR')).toBe(true);
    expect(speaks!('ko')).toBe(true);
    expect(speaks!('yue')).toBe(false);
  });
});

describe("MOSS's settings", () => {
  it("reads a language in its chosen voice, else its first one, else an English one", () => {
    expect(mossVoiceFor({ ja: 'mine' }, 'ja')).toBe('mine');
    expect(mossVoiceFor({}, 'zh-TW')).toBe(DEFAULT_VOICES.zh.id);
    expect(mossVoiceFor({}, 'ko')).toBe(DEFAULT_VOICES.en.id);
    expect(mossVoiceFor({ en: 'mine' }, 'ko')).toBe(DEFAULT_VOICES.en.id);
    expect(mossVoiceFor({ ko: 'k' }, 'ko')).toBe('k');
  });

  it('keeps only what it knows of what was stored', () => {
    expect(migrateMossSettings({ model: 'moss-tts-1.0-pro', voices: { ja: 'a', en: '', ko: 3 } })).toEqual({ model: 'moss-tts-2.0-flash-preview', voices: { ja: 'a' } });
    expect(migrateMossSettings({ model: 'moss-tts-2.0-pro-preview', voices: null })).toEqual({ model: 'moss-tts-2.0-pro-preview', voices: {} });
  });
});
