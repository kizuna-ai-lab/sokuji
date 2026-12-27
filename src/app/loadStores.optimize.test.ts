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
import { OPTIMIZE_MODEL_LIST_TIMEOUT_MS, OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS, prepareSpeechOptimize } from './loadStores';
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
    expect(textModelList).toHaveBeenCalledWith({ service: 'openai', apiKey: 'sk-cold' }, false, expect.anything());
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
    const clock = createVirtualClock(0);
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

describe('prepareSpeechOptimize model-list clock deadline and supersession', () => {
  beforeEach(() => {
    textModelList.mockReset();
    forgetOptimizeModelIds();
    awaitsKeysMock.mockReturnValue(false);
    runsOn('soniox');
    useSettingsStore.setState({ optimizeSpeech: true, reviewSpeech: true, textOnly: false });
    useProviderStore.setState({ entries: {}, models: {} });
  });

  const withAutomaticOpenAI = (apiKey: string) => {
    useProviderStore.setState({
      entries: {
        openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey }, pair: { source: "en", target: "ja" } } as never,
      },
      load: vi.fn(async () => {}) as never,
    });
  };

  it('expires a never-settling model-list wait on the supplied virtual clock and leaves no timers armed', async () => {
    withAutomaticOpenAI('sk-clock');
    textModelList.mockImplementation(() => new Promise(() => {})); // transport never settles, even on abort
    const clock = createVirtualClock(0);
    let done = false;
    const work = prepareSpeechOptimize(auth, clock).then(() => { done = true; });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    clock.advance(OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS); // pass provider-load bound for any other providers
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(textModelList).toHaveBeenCalledTimes(1);
    expect(done).toBe(false); // model-list deadline (15s) not yet reached

    clock.advance(OPTIMIZE_MODEL_LIST_TIMEOUT_MS);
    await work;
    expect(done).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  it('settles immediately when its signal aborts and never lets an older request overwrite a newer key model list', async () => {
    withAutomaticOpenAI('sk-A');
    let resolve1!: (r: { ok: true; ids: string[] }) => void;
    let resolve2!: (r: { ok: true; ids: string[] }) => void;
    const p1 = new Promise<{ ok: true; ids: string[] }>((r) => { resolve1 = r; });
    const p2 = new Promise<{ ok: true; ids: string[] }>((r) => { resolve2 = r; });
    textModelList.mockImplementationOnce(() => p1).mockImplementationOnce(() => p2);

    const c1 = new AbortController();
    const clock1 = createVirtualClock(0);
    const first = prepareSpeechOptimize(auth, clock1, c1.signal);
    clock1.advance(OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS); // flush provider-load phase immediately
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(textModelList).toHaveBeenCalledTimes(1);

    // Credential changed to key B: newer preparation starts and finishes first.
    useProviderStore.setState({
      entries: {
        ...useProviderStore.getState().entries,
        openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey: 'sk-B' }, pair: { source: 'en', target: 'ja' } } as never,
      },
    });
    const c2 = new AbortController();
    const clock2 = createVirtualClock(0);
    const second = prepareSpeechOptimize(auth, clock2, c2.signal);
    clock2.advance(OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(textModelList).toHaveBeenCalledTimes(2);
    resolve2({ ok: true, ids: ['gpt-from-key-B'] });
    await second;

    // Settings effect cleanup aborts superseded preparation 1 before its slow answer arrives.
    c1.abort();
    await first;
    resolve1({ ok: true, ids: ['gpt-from-key-A'] });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, useProviderStore.getState().models, ['gpt-from-key-B']))
      .toMatchObject({ providerId: 'openai_text', apiKey: 'sk-B', model: 'gpt-from-key-B' });
  });
});
