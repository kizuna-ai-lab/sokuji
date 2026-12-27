// src/app/loadStores.optimize.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const textModelList = vi.hoisted(() => vi.fn());
vi.mock('../lib/textModel/modelList', () => ({ textModelList }));
vi.mock('../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/environment')>()),
  getEnvironment: () => 'electron' as const,
  isElectron: () => true,
}));

import { optimizeTargetFromStore, forgetOptimizeModelIds } from '../lib/textModel/optimizeTarget';
import { TEXT_MODEL_DEFAULTS } from '../lib/textModel/unit';
import { useProviderStore } from '../stores/providerStore';
import useSettingsStore from '../stores/settingsStore';
import { runsOn } from '../stores/lineUpStore.testing';
import { prepareSpeechOptimize } from './loadStores';

const auth = { signedIn: false, getToken: async () => null };

describe('prepareSpeechOptimize', () => {
  const originalLoad = useProviderStore.getState().load;

  beforeEach(() => {
    textModelList.mockReset();
    forgetOptimizeModelIds();
    runsOn('soniox');
    useSettingsStore.setState({ optimizeSpeech: true, reviewSpeech: true, textOnly: false });
    useProviderStore.setState({ entries: {}, models: {}, load: originalLoad });
  });

  it('loads an Automatic provider outside the line-up and fetches its model list before resolving a target', async () => {
    const load = vi.fn(async (p: { id: string }) => {
      if (p.id !== 'openai_text') return;
      useProviderStore.setState({
        entries: {
          ...useProviderStore.getState().entries,
          openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey: 'sk-cold' }, pair: { source: 'en', target: 'ja' } } as never,
        },
      });
    });
    useProviderStore.setState({ load: load as never });
    textModelList.mockResolvedValue({ ok: true, ids: ['gpt-4.1-mini', 'gpt-6-luna'] });

    expect(optimizeTargetFromStore(auth, {}, {})).toBeNull();
    await prepareSpeechOptimize(auth);

    expect(load.mock.calls.map(([p]) => p.id)).toEqual(expect.arrayContaining(['openai_text', 'gemini_text', 'openai_compatible']));
    expect(textModelList).toHaveBeenCalledTimes(1);
    expect(textModelList).toHaveBeenCalledWith({ service: 'openai', apiKey: 'sk-cold' });
    const target = optimizeTargetFromStore(auth, useProviderStore.getState().entries, useProviderStore.getState().models, []);
    expect(target).toMatchObject({ providerId: 'openai_text', service: 'openai', model: 'gpt-6-luna', apiKey: 'sk-cold' });
  });

  it('is non-fatal when provider load or model listing fails and leaves optimization bypassed', async () => {
    useProviderStore.setState({
      load: vi.fn(async (p: { id: string }) => {
        if (p.id === 'openai_text') {
          useProviderStore.setState({
            entries: {
              ...useProviderStore.getState().entries,
              openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey: 'sk-cold' }, pair: { source: 'en', target: 'ja' } } as never,
            },
          });
          return;
        }
        throw new Error('storage unavailable');
      }) as never,
    });
    textModelList.mockRejectedValue(new Error('offline'));

    await expect(prepareSpeechOptimize(auth)).resolves.toBeUndefined();
    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, useProviderStore.getState().models)).toBeNull();
  });

  it('does nothing when optimization, review or speech is off', async () => {
    useSettingsStore.setState({ optimizeSpeech: true, reviewSpeech: false });
    const load = vi.fn(async () => {});
    useProviderStore.setState({ load: load as never });
    await prepareSpeechOptimize(auth);
    expect(load).not.toHaveBeenCalled();
    expect(textModelList).not.toHaveBeenCalled();
  });
});
