// src/lib/textModel/optimizeDefaults.test.ts
//
// Polishing's fixed parameters are its own: with values here that differ from the translation's, polishing follows
// them and the translation does not.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => 'electron' as const,
  isElectron: () => true,
}));
vi.mock('./optimizeDefaults', () => ({
  OPTIMIZE_TEMPERATURE: 0.9,
  OPTIMIZE_ANSWER_TOKENS: 100,
  OPTIMIZE_MODEL_PREFERENCES: { openai: ['gpt-4o'], gemini: ['gemini-2.5-flash'] },
  DEFAULT_OPTIMIZE_REASONING_CHOICE: { level: 'low', typed: '' },
}));

import { optimizeTargetFromStore } from './optimizeTarget';
import { forgetListedModels, rememberListedModels } from './listedModels';
import { buildTextModelTranslation, migrateTextModelSettings, TEXT_MODEL_DEFAULTS } from './unit';

describe("polishing's own parameters", () => {
  it('temperature, answer length, Automatic model and default reasoning are not the translation\'s', () => {
    const ids = ['gpt-4.1-mini', 'gpt-4o'];
    const settings = migrateTextModelSettings({});
    expect(settings).toEqual(TEXT_MODEL_DEFAULTS);

    forgetListedModels();
    rememberListedModels('openai', 'sk-live', ids);
    const entries = { openai_text: { settings, credentials: { apiKey: 'sk-live' }, pair: { source: 'en', target: 'ja' } } } as never;
    const polish = optimizeTargetFromStore({ signedIn: false, getToken: async () => null } as never, entries, 'openai_text');
    // Low reasoning doubles the room.
    expect(polish).toMatchObject({ model: 'gpt-4o', temperature: 0.9, reasoning: { exact: 'low' }, maxTokens: 200 });

    const translation = buildTextModelTranslation(
      'openai', { direction: { source: 'en', target: 'ja' } } as never, settings,
      { models: ids.map((id) => ({ id })), words: { entries: [], background: '' } } as never,
    );
    expect(translation).toMatchObject({ model: 'gpt-4.1-mini', temperature: 0.2, reasoning: 'lowest', maxTokens: 1024 });
  });
});
