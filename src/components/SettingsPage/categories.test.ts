import { describe, expect, it, vi } from 'vitest';
import { CATEGORIES, filterCategories, targetToCategory } from './categories';
import { registerReleasedCatalog } from '../../lib/lineup/catalog.testing';

registerReleasedCatalog();

const EN: Record<string, string> = {
  'settingsPage.categories.lineup': 'Languages and line-up',
  'settingsPage.categories.accounts': 'Accounts and keys',
  'settingsPage.categories.models': 'Local models and storage',
  'settingsPage.categories.audio': 'Audio',
  'settingsPage.categories.display': 'Display',
  'settingsPage.categories.general': 'General',
};
const ZH: Record<string, string> = {
  'settingsPage.categories.audio': '音频',
  'settingsPage.words.audio': '麦克风 噪声抑制 扬声器 耳机',
  'settingsPage.words.models': '模型 下载 存储',
};
const t = (k: string) => EN[k] ?? '';
const zh = (k: string) => ZH[k] ?? '';

describe('the settings categories', () => {
  it('maps every navigation target used today to a category', () => {
    for (const target of ['languages', 'provider', 'microphone', 'speech', 'participant', 'system-audio', 'turn-detection', 'turn-detection-tuning', 'voice-settings', 'model-management', 'model-asr', 'model-translation', 'model-tts', 'user-account', 'system-instructions'])
      expect(targetToCategory(target).category).not.toBeUndefined();
    expect(targetToCategory('microphone')).toEqual({ category: 'audio', anchor: 'microphone' });
    expect(targetToCategory('languages')).toEqual({ category: 'lineup', anchor: 'languages' });
    expect(targetToCategory('provider')).toEqual({ category: 'accounts', anchor: null });
    expect(targetToCategory('system-audio')).toEqual({ category: 'audio', anchor: 'participant' });
    expect(targetToCategory('model-asr')).toEqual({ category: 'lineup', anchor: 'model-asr' });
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

  it("maps the local engine's voices to the line-up", () => {
    expect(targetToCategory('local-voices')).toEqual({ category: 'lineup', anchor: 'local-voices' });
  });

  // B-27: the audio drawing goes to each speech row, not only to the speech section.
  it('maps the speech rows the audio drawing goes to', () => {
    for (const target of ['speech-other-hears', 'speech-me-too', 'speech-passthrough', 'speech-i-hear'])
      expect(targetToCategory(target)).toEqual({ category: 'audio', anchor: target });
    expect(targetToCategory('participant')).toEqual({ category: 'audio', anchor: 'participant' });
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
    expect(targetToCategory('lineup-transcription')).toEqual({ category: 'lineup', anchor: 'lineup-transcription' });
  });

  it('filters categories by title and search words', () => {
    expect(filterCategories('key', t).map((c) => c.id)).toEqual(['accounts']);
    expect(filterCategories('麦克风', zh).map((c) => c.id)).toEqual(['audio']);
  });

  it('lists the categories in the agreed order', () => {
    expect(CATEGORIES.map((c) => c.id)).toEqual(['lineup', 'words', 'accounts', 'models', 'audio', 'display', 'history', 'general']);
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
  it("opens the provider's own options for what a provider needs besides a key, and the stage rows for choosing one", () => {
    expect(targetToCategory('provider-options')).toEqual({ category: 'lineup', anchor: 'provider-options' });
    expect(targetToCategory('lineup')).toEqual({ category: 'lineup', anchor: 'lineup' });
    expect(targetToCategory('provider')).toEqual({ category: 'accounts', anchor: null });
  });
});
