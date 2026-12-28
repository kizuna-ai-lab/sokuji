// src/app/loadStores.optimize.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const textModelList = vi.hoisted(() => vi.fn());
const awaitsKeysMock = vi.hoisted(() => vi.fn((_p: unknown): boolean => false));
// As the real one: a list that comes is remembered, for its service and key.
vi.mock('../lib/textModel/modelList', async () => {
  const { rememberListedModels } = await import('../lib/textModel/listedModels');
  return {
    textModelList: async (q: { service: 'openai'; apiKey?: string }, ...rest: unknown[]) => {
      const result = await textModelList(q, ...rest) as { ok: boolean; ids: string[] };
      if (result.ok) rememberListedModels(q.service, q.apiKey, result.ids);
      return result;
    },
  };
});
vi.mock('../lib/keys/migrate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/keys/migrate')>()),
  awaitsKeys: awaitsKeysMock,
}));
vi.mock('../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/environment')>()),
  getEnvironment: () => 'electron' as const,
  isElectron: () => true,
}));

import { optimizeTargetFromStore } from '../lib/textModel/optimizeTarget';
import { forgetListedModels } from '../lib/textModel/listedModels';
import { TEXT_MODEL_DEFAULTS } from '../lib/textModel/unit';
import { useProviderStore } from '../stores/providerStore';
import useAudioStore from '../stores/audioStore';
import useSettingsStore from '../stores/settingsStore';
import { useLineUpStore } from '../stores/lineUpStore';
import { planFromStores } from '../lib/plan/fromStores';
import { presentProviders } from '../providers/registry';
import { runsOn } from '../stores/lineUpStore.testing';
import { OPTIMIZE_MODEL_LIST_TIMEOUT_MS, OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS, prepareSpeechOptimize } from './loadStores';
import { createVirtualClock } from '../lib/contract/clock';

const auth = { signedIn: false, getToken: async () => null };

describe('prepareSpeechOptimize', () => {
  const originalLoad = useProviderStore.getState().load;

  beforeEach(() => {
    textModelList.mockReset();
    forgetListedModels();
    awaitsKeysMock.mockReturnValue(false);
    runsOn('soniox');
    useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text', reviewSpeech: true, textOnly: false });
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

    expect(optimizeTargetFromStore(auth, {}, 'openai_text')).toBeNull();
    await prepareSpeechOptimize(auth);

    expect(load.mock.calls.map(([p]) => p.id)).toEqual(['openai_text']);
    expect(textModelList).toHaveBeenCalledTimes(1);
    expect(textModelList).toHaveBeenCalledWith({ service: 'openai', apiKey: 'sk-cold' }, false, expect.anything());
    const target = optimizeTargetFromStore(auth, useProviderStore.getState().entries, 'openai_text');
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
    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, 'openai_text')).toBeNull();
  });

  it('neither reads a key nor lists models for a translation a run never optimizes', async () => {
    const load = vi.fn(async () => {});
    const entries = Object.fromEntries(['openai', 'openai_compatible', 'local_inference', 'edge'].map((id) => {
      const p = presentProviders().find((x) => x.id === id)!;
      return [id, { settings: p.settings.defaults, credentials: {}, pair: { source: 'en', target: 'ja' } }];
    }));
    for (const lineUp of [
      { transcription: 'openai', translation: 'openai', speech: 'openai', summarisation: null },
      { transcription: 'local_inference', translation: 'openai_compatible', speech: 'edge', summarisation: null },
    ]) {
      useProviderStore.setState({ load: load as never, entries: entries as never });
      useLineUpStore.setState({ lineUp, stored: true });
      expect(planFromStores().state, lineUp.translation).toBe('ready');
      await prepareSpeechOptimize(auth);
    }
    useLineUpStore.setState({ lineUp: null, stored: false });
    expect(load).not.toHaveBeenCalled();
    expect(textModelList).not.toHaveBeenCalled();
  });

  it('does nothing when optimization or speech is off', async () => {
    for (const off of [{ optimizeSpeechProvider: '', textOnly: false }, { optimizeSpeechProvider: 'openai_text', textOnly: true }]) {
      useSettingsStore.setState({ ...off, reviewSpeech: true });
      const load = vi.fn(async () => {});
      useProviderStore.setState({ load: load as never });
      await prepareSpeechOptimize(auth);
      expect(load, JSON.stringify(off)).not.toHaveBeenCalled();
      expect(textModelList).not.toHaveBeenCalled();
    }
  });

  it('does nothing where nothing of mine is translated aloud: only the other side runs, or my Translate is off', async () => {
    const entries = Object.fromEntries(['soniox', 'edge'].map((id) => {
      const p = presentProviders().find((x) => x.id === id)!;
      return [id, { settings: p.settings.defaults, credentials: {}, pair: { source: 'en', target: 'ja' } }];
    }));
    const load = vi.fn(async () => {});
    useProviderStore.setState({ load: load as never, entries: entries as never });
    const lineUp = { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null };
    try {
      useAudioStore.setState({ mode: 'participant' });
      await prepareSpeechOptimize(auth);
      useLineUpStore.setState({ lineUp, stored: true });
      await prepareSpeechOptimize(auth);
      useAudioStore.setState({ mode: 'both' });
      useLineUpStore.setState({ lineUp: { ...lineUp, translateBySide: { speaker: false, participant: true } } as never, stored: true });
      await prepareSpeechOptimize(auth);
      expect(load).not.toHaveBeenCalled();
      useLineUpStore.setState({ lineUp, stored: true });
      await prepareSpeechOptimize(auth);
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      useAudioStore.setState({ mode: 'speaker' });
      useLineUpStore.setState({ lineUp: null, stored: false });
    }
  });

  it('prepares the chosen service with review before speaking off too', async () => {
    useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text', reviewSpeech: false, textOnly: false });
    const load = vi.fn(async () => {});
    useProviderStore.setState({ load: load as never });
    await prepareSpeechOptimize(auth);
    expect(load).toHaveBeenCalled();
  });

  it('bounds a hanging load of the chosen service on the clock, then goes on without it', async () => {
    const clock = createVirtualClock(0);
    useProviderStore.setState({ load: vi.fn(() => new Promise<void>(() => {})) as never });
    let done = false;
    const work = prepareSpeechOptimize(auth, clock).then(() => { done = true; });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(done).toBe(false);
    clock.advance(OPTIMIZE_PROVIDER_LOAD_TIMEOUT_MS);
    await work;
    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, 'openai_text')).toBeNull();
  });

  it('never awaits a provider load held by a keychain question (awaitsKeys rule)', async () => {
    awaitsKeysMock.mockReturnValue(true);
    // Not the service of the test above, whose load still hangs and would be joined.
    useSettingsStore.setState({ optimizeSpeechProvider: 'gemini_text' });
    const started: string[] = [];
    useProviderStore.setState({
      load: vi.fn(async (p: { id: string }) => {
        started.push(p.id);
        return new Promise<void>(() => {}); // every load waits forever on a keychain prompt nobody answered
      }) as never,
    });
    const clock = createVirtualClock(0);
    await prepareSpeechOptimize(auth, clock); // resolves without advancing the clock
    expect(started).toEqual(['gemini_text']);
    expect(clock.now()).toBe(0);
  });
});

describe('prepareSpeechOptimize model-list clock deadline and supersession', () => {
  beforeEach(() => {
    textModelList.mockReset();
    forgetListedModels();
    awaitsKeysMock.mockReturnValue(false);
    runsOn('soniox');
    useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text', reviewSpeech: true, textOnly: false });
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

    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, 'openai_text'))
      .toMatchObject({ providerId: 'openai_text', apiKey: 'sk-B', model: 'gpt-from-key-B' });
  });

  it("never picks a model from another key's list, nor from an earlier check's", async () => {
    withAutomaticOpenAI('sk-old');
    textModelList.mockResolvedValueOnce({ ok: true, ids: ['gpt-only-old'] });
    await prepareSpeechOptimize(auth);
    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, 'openai_text')?.model).toBe('gpt-only-old');

    withAutomaticOpenAI('sk-new');
    useProviderStore.setState({ models: { openai_text: [{ id: 'gpt-only-old' }] } as never });
    textModelList.mockResolvedValueOnce({ ok: false, failure: { code: 'network', message: 'offline' } });
    await prepareSpeechOptimize(auth);
    expect(textModelList).toHaveBeenCalledTimes(2);
    expect(optimizeTargetFromStore(auth, useProviderStore.getState().entries, 'openai_text')).toBeNull();
  });
});
