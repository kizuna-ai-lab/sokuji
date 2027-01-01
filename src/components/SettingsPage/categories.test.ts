import de from '../../locales/de/translation.json';
import ja from '../../locales/ja/translation.json';
import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORIES, filterCategories, targetToCategory } from './categories';
import { registerReleasedCatalog } from '../../lib/lineup/catalog.testing';

registerReleasedCatalog();

const EN: Record<string, string> = {
  'settingsPage.categories.lineup': 'Session and audio',
  'settingsPage.categories.accounts': 'Accounts and keys',
  'settingsPage.categories.models': 'Local models and storage',
  'settingsPage.categories.display': 'Display',
  'settingsPage.categories.general': 'General',
};
const ZH: Record<string, string> = {
  'settingsPage.words.lineup': '语言 转写 翻译 麦克风 噪声抑制 扬声器 耳机',
  'settingsPage.words.models': '模型 下载 存储',
};
const t = (k: string) => EN[k] ?? '';
const zh = (k: string) => ZH[k] ?? '';

describe('the settings categories', () => {
  it('maps every navigation target used today to a category', () => {
    for (const target of ['languages', 'provider', 'microphone', 'speech', 'participant', 'system-audio', 'turn-detection', 'turn-detection-tuning', 'voice-settings', 'model-management', 'model-asr', 'model-translation', 'model-tts', 'user-account', 'system-instructions'])
      expect(targetToCategory(target).category).not.toBeUndefined();
    expect(targetToCategory('microphone')).toEqual({ category: 'lineup', anchor: 'microphone', tab: 'audio' });
    expect(targetToCategory('languages')).toEqual({ category: 'lineup', anchor: 'languages' });
    expect(targetToCategory('provider')).toEqual({ category: 'accounts', anchor: null });
    expect(targetToCategory('system-audio')).toEqual({ category: 'lineup', anchor: 'participant', tab: 'audio' });
    expect(targetToCategory('model-asr')).toEqual({ category: 'lineup', anchor: 'model-asr', tab: 'lineup' });
  });

  // B-20: each stage's models open in Local models and storage; the local engine's voices are in the speech card.
  it("maps each stage's models to its group in Local models and storage, where a slot's library opens", () => {
    for (const stage of ['asr', 'translation', 'tts'])
      expect(targetToCategory(`models-${stage}`)).toEqual({ category: 'models', anchor: `models-${stage}` });
  });

  it("maps each stage's native models to the native tab's group in Local models and storage", () => {
    for (const stage of ['asr', 'translation', 'tts'])
      expect(targetToCategory(`native-models-${stage}`)).toEqual({ category: 'models', anchor: `native-models-${stage}` });
  });

  // Owner, 2026-11-28: a notice that the native engine is missing or old leads to where it is downloaded.
  it("maps the native engine to its card at the top of the native tab in Local models and storage", () => {
    expect(targetToCategory('native-engine')).toEqual({ category: 'models', anchor: 'native-engine' });
  });

  it("maps Local models and storage itself, where This device's row in the accounts goes", () => {
    expect(targetToCategory('models')).toEqual({ category: 'models', anchor: null });
  });

  it('maps the trial to its own tab, and a search for the delay finds the category', () => {
    expect(targetToCategory('trial')).toEqual({ category: 'lineup', anchor: 'trial', tab: 'trial' });
    for (const word of ['latency', 'delay', 'trial']) expect(filterCategories(word, t).map((c) => c.id), word).toContain('lineup');
  });

  it("maps the local engine's voices to the line-up", () => {
    expect(targetToCategory('local-voices')).toEqual({ category: 'lineup', anchor: 'local-voices', tab: 'lineup' });
  });

  // B-27: the audio drawing goes to each speech row, not only to the speech section.
  it('maps the speech rows the audio drawing goes to', () => {
    for (const target of ['speech-other-hears', 'speech-me-too', 'speech-passthrough', 'speech-i-hear'])
      expect(targetToCategory(target)).toEqual({ category: 'lineup', anchor: target, tab: 'audio' });
    expect(targetToCategory('participant')).toEqual({ category: 'lineup', anchor: 'participant', tab: 'audio' });
  });

  // Owner, 2026-11-17: a link about one provider's key lands on that provider's row in Accounts and keys (the OpenAI services share
  // one row; the hosted ones are Kizuna AI's sign-in).
  it("maps a provider's key to its own row in the accounts", () => {
    expect(targetToCategory('provider:openai')).toEqual({ category: 'accounts', anchor: 'account-openai' });
    expect(targetToCategory('provider:openai_live')).toEqual({ category: 'accounts', anchor: 'account-openai' });
    expect(targetToCategory('provider:soniox')).toEqual({ category: 'accounts', anchor: 'account-soniox' });
    expect(targetToCategory('provider:kizunaai_soniox')).toEqual({ category: 'accounts', anchor: 'user-account' });
  });

  // The feature prompts lead to History and its notes switches, and import's needs to the transcription card.
  it('jumps to the notes switches and to the transcription card', () => {
    expect(targetToCategory('history')).toEqual({ category: 'history', anchor: null });
    expect(targetToCategory('liveNotes')).toEqual({ category: 'history', anchor: 'live-notes' });
    expect(targetToCategory('notesAfterSession')).toEqual({ category: 'history', anchor: 'notes-after-session' });
    expect(targetToCategory('lineup-transcription')).toEqual({ category: 'lineup', anchor: 'lineup-transcription', tab: 'lineup' });
  });

  it('filters categories by title and search words', () => {
    expect(filterCategories('key', t).map((c) => c.id)).toEqual(['accounts']);
    expect(filterCategories('麦克风', zh).map((c) => c.id)).toEqual(['lineup']);
  });

  it("finds the session page by its Translation card's optimize switch, by the name the interface shows", () => {
    expect(filterCategories('polish', t).map((c) => c.id)).toEqual(['lineup']);
    const named = (key: string) => (key === 'simpleConfig.optimizeSpeech' ? '润色译文' : key);
    expect(filterCategories('润色', named).map((c) => c.id)).toEqual(['lineup']);
    // The card's own title, which some languages word unlike the line that adds it.
    for (const locale of [de, ja]) {
      const title = locale.settingsPage.lineup.stages.optimize;
      expect(locale.simpleConfig.optimizeSpeech).not.toContain(title);
      const words: Record<string, string> = { 'settingsPage.lineup.stages.optimize': title, 'simpleConfig.optimizeSpeech': locale.simpleConfig.optimizeSpeech };
      expect(filterCategories(title, (key) => words[key] ?? key).map((c) => c.id)).toEqual(['lineup']);
    }
  });

  // Three views (spec 2026-12-09): the Display page is found by their names, as its search words say.
  it("finds Display by its views' names", () => {
    expect(filterCategories('focus view', t).map((c) => c.id)).toEqual(['display']);
    expect(filterCategories('detailed', t).map((c) => c.id)).toEqual(['display']);
  });

  it('lists the categories in the agreed order', () => {
    expect(CATEGORIES.map((c) => c.id)).toEqual(['lineup', 'words', 'accounts', 'models', 'display', 'history', 'general']);
  });

  // The registry registers the catalog as it loads; this module may load before it, so it reads the catalog only when
  // it searches.
  it('the settings categories load before any catalog is registered', async () => {
    vi.resetModules();
    const fresh = await import('./categories');
    expect(fresh.CATEGORIES.map((c) => c.id)).toContain('accounts');
    (await import('../../lib/lineup/catalog.testing')).registerReleasedCatalog();
    expect(fresh.filterCategories('Soniox', (k) => (k === 'providers.soniox.name' ? 'Soniox' : '')).map((c) => c.id)).toEqual(['accounts']);
  });
});

describe('the targets that lead into the line-up', () => {
  // The notice that leads from the WASM/WebGPU engine to the native one (owner, 2026-12-09), where the launch reminder
  // goes; with no notice on the page (nothing to move), the transcription card.
  it('leads to the notice about the engine no longer updated, else to the transcription card', () => {
    expect(targetToCategory('lineup-local-engine')).toEqual({ category: 'lineup', tab: 'lineup', anchor: 'lineup-local-engine', fallback: 'lineup-transcription' });
  });
  it("opens the provider's own options for what a provider needs besides a key, and the stage rows for choosing one", () => {
    expect(targetToCategory('provider-options')).toEqual({ category: 'lineup', anchor: 'provider-options', tab: 'lineup' });
    expect(targetToCategory('lineup')).toEqual({ category: 'lineup', anchor: 'lineup', tab: 'lineup' });
    expect(targetToCategory('provider')).toEqual({ category: 'accounts', anchor: null });
  });
});

// One category for the session and its audio (owner, 2026-12-08): each target names the tab it opens.
describe('the session and audio category', () => {
  it('has one category for the session and its audio, and none called audio', () => {
    expect(CATEGORIES.map((c) => c.id)).not.toContain('audio');
    expect(CATEGORIES[0]).toMatchObject({ id: 'lineup', lockedInSession: 'partly' });
  });
  it.each(['microphone', 'speech', 'participant', 'system-audio', 'speech-other-hears', 'speech-review', 'speech-me-too', 'speech-passthrough', 'speech-i-hear', 'participant-source', 'speech-playback'])('%s opens the Audio tab', (target) => {
    expect(targetToCategory(target)).toMatchObject({ category: 'lineup', tab: 'audio' });
  });
  it.each(['lineup', 'provider-options', 'turn-detection', 'lineup-transcription', 'lineup-translation', 'lineup-speech', 'lineup-notes', 'local-voices'])('%s opens the Line-up tab', (target) => {
    expect(targetToCategory(target)).toMatchObject({ category: 'lineup', tab: 'lineup' });
  });
  it('the languages are on top, in no tab', () => {
    expect(targetToCategory('languages').tab).toBeUndefined();
  });
  it('the participant source falls back to the participant section when its picker is absent', () => {
    expect(targetToCategory('participant-source')).toEqual({ category: 'lineup', anchor: 'participant-source', tab: 'audio', fallback: 'participant' });
  });
  it('finds the category by the words of both old ones', () => {
    expect(filterCategories('microphone', t).map((c) => c.id)).toEqual(['lineup']);
    expect(filterCategories('transcription', t).map((c) => c.id)).toEqual(['lineup']);
    expect(filterCategories('麦克风', zh).map((c) => c.id)).toEqual(['lineup']);
    expect(filterCategories('转写', zh).map((c) => c.id)).toEqual(['lineup']);
  });
  // The old name began with the languages ("Languages and line-up"), so a search for that word found the category by
  // its name; the new name has no such word, so the category's search words in each language carry it.
  const LANGUAGE_IN_OLD_NAME: Record<string, string> = {
    ar: 'لغات', bn: 'ভাষা', de: 'Sprachen', en: 'languages', es: 'idiomas', fa: 'زبان‌ها', fi: 'kielet', fil: 'wika',
    fr: 'langues', he: 'שפות', hi: 'भाषाएँ', id: 'bahasa', it: 'lingue', ja: '言語', ko: '언어', ms: 'bahasa', nl: 'talen',
    pl: 'języki', pt_BR: 'idiomas', pt_PT: 'idiomas', ru: 'языки', sv: 'språk', ta: 'மொழிகள்', te: 'భాషలు', th: 'ภาษา',
    tr: 'diller', uk: 'мови', vi: 'ngôn ngữ', zh_CN: '语言', zh_TW: '語言',
  };
  const LOCALES = join(__dirname, '..', '..', 'locales');
  const codes = readdirSync(LOCALES).filter((name) => statSync(join(LOCALES, name)).isDirectory()).sort();
  it('knows the word for every interface language', () => {
    expect(Object.keys(LANGUAGE_IN_OLD_NAME).sort()).toEqual(codes);
  });
  it.each(codes)('%s: still finds the category by the word for language that its old name used', (code) => {
    const json = JSON.parse(readFileSync(join(LOCALES, code, 'translation.json'), 'utf8'));
    const inLocale = (key: string) => {
      const value = key.split('.').reduce((o: any, k) => o?.[k], json);
      return typeof value === 'string' ? value : '';
    };
    expect(filterCategories(LANGUAGE_IN_OLD_NAME[code], inLocale).map((c) => c.id)).toContain('lineup');
  });
});
