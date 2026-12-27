// src/app/loadStores.optimize.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const textModelList = vi.hoisted(() => vi.fn());
const awaitsKeysMock = vi.hoisted(() => vi.fn((_p: unknown): boolean => false));
vi.mock('../lib/textModel/modelList', () => ({ textModelList }));
vi.mock('../lib/keys/migrate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/keys/migrate')>()),
  awaitsKeys: awaitsKeysMock,
}));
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
import { OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS, prepareSpeechOptimize } from './loadStores';
import { createVirtualClock } from '../lib/contract/clock';

const auth = { signedIn: false, getToken: async () => null };

describe('prepareSpeechOptimize', () => {
  const originalLoad = useProviderStore.getState().load;

  beforeEach(() => {
    textModelList.mockReset();
    forgetOptimizeModelIds();
    awaitsKeysMock.mockReturnValue(false);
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

  it('bounds a hanging optional provider load on the clock and still resolves an already usable target', async () => {
    const clock = createVirtualClock(0); setTimeout(() => console.log("TIMEOUT TICK now=" + clock.now()), 500);
    let geminiLoaded = 0;
    useProviderStore.setState({
      load: vi.fn(async (p: { id: string }) => {
        if (p.id === 'gemini_text') {
          geminiLoaded += 1;
          return new Promise<void>(() => {}); // keychain/vault hang with no prompt answer
        }
        if (p.id === 'openai_text') {
          useProviderStore.setState({
            entries: {
              ...useProviderStore.getState().entries,
              openai_text: { settings: { translationModel: { listed: 'gpt-4.1-mini', typed: '' } }, credentials: { apiKey: 'sk-fast' }, pair: { source: 'en', target: 'ja' } } as never,
            },
          });
        }
      }) as never,
    });

    let done = false;
    const work = prepareSpeechOptimize(auth, clock).then(() => { done = true; });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(done).toBe(false); // still within the provider-load bound
    expect(geminiLoaded).toBe(1);

    clock.advance(OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS);
    await work;
    expect(done).toBe(true);
    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, {})).toMatchObject({ providerId: 'openai_text', model: 'gpt-4.1-mini' });
  });

  it('never awaits a provider load held by a keychain question (awaitsKeys rule)', async () => {
    awaitsKeysMock.mockReturnValue(true);
    const started: string[] = [];
    useProviderStore.setState({
      load: vi.fn(async (p: { id: string }) => {
        started.push(p.id);
        return new Promise<void>(() => {}); // every load waits forever on a keychain prompt nobody answered
      }) as never,
    });
    const clock = createVirtualClock(0);
    await prepareSpeechOptimize(auth, clock); // resolves without advancing the clock
    expect(started).toEqual(expect.arrayContaining(['openai_text', 'openai_compatible']));
    expect(clock.now()).toBe(0);
  });
});
