import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { stored, setSetting, model, failRead } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  const failRead = new Set<string>();
  const model = { scan: Promise.resolve() as Promise<void>, resolve: vi.fn() };
  return {
    stored,
    failRead,
    model,
    setSetting: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { success: true };
    }),
  };
});
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (key: string, def: unknown) => {
        if (failRead.has(key)) throw new Error(`could not read ${key}`);
        return stored.has(key) ? stored.get(key) : def;
      },
      setSetting,
    }),
  },
}));
// Nothing downloaded: today's list resolves translation to Bing and speech to Edge.
vi.mock('../stores/modelStore', () => ({
  useModelStore: {
    getState: () => ({ initialize: () => model.scan, initialized: true, resolve: model.resolve }),
    subscribe: () => () => {},
  },
}));

import { useLineUpStore, storedLocalStages, LINEUP_KEY } from '../stores/lineUpStore';
import { useProviderStore } from '../stores/providerStore';
import { runsOn } from '../stores/lineUpStore.testing';
import { useSegmentationStore } from '../stores/segmentationStore';
import useAudioStore from '../stores/audioStore';
import { loadSessionStores, reloadSessionStores } from './loadStores';

const providersBefore = useProviderStore.getState();

beforeEach(() => {
  stored.clear();
  setSetting.mockClear();
  model.resolve.mockReset();
  model.resolve.mockImplementation(() => ({
    asr: null, translation: { modelId: 'bing-translator', source: 'auto' }, tts: { modelId: 'edge-tts', source: 'auto' }, notes: [], prunes: [],
  }));
  runsOn(null);
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {} });
  useLineUpStore.setState({ lineUp: null, stored: false });
  useSegmentationStore.setState({ refresh: vi.fn(async () => {}) });
});

afterEach(() => {
  useProviderStore.setState(providersBefore, true);
});

describe('the first start of the new version, free provider, nothing downloaded', () => {
  it('writes the line-up once after the scan, and a session before it resolves as today', async () => {
    stored.set('settings.common.provider', 'local_inference');
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });

    await loadSessionStores();
    expect(stored.has(LINEUP_KEY)).toBe(false);
    // Until the line-up is written, the one the settings show runs: this device transcribes, Bing and Edge do the rest.
    expect(storedLocalStages()).toEqual({ translation: null, speech: null, transcription: 'local' });

    finishScan();
    await vi.waitFor(() => expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null } }));
    // Bing and Edge are providers of their own: this device serves recognition alone of the line-up it wrote.
    expect(storedLocalStages()).toEqual({ translation: null, speech: null, transcription: 'local' });

    setSetting.mockClear();
    useLineUpStore.setState({ lineUp: null, stored: false });
    model.scan = Promise.resolve();
    await loadSessionStores();
    expect(setSetting).not.toHaveBeenCalledWith(LINEUP_KEY, expect.anything());
  });
});

describe('a session preset applied with no line-up in it, on the free provider', () => {
  it("works the line-up out from the local choices the preset restored, not the previous preset's", async () => {
    // A direction with a model picked resolves to that model on this device; none picked, to Bing and Edge.
    model.resolve.mockImplementation((_src: string, _tgt: string, selections: object) => ({
      asr: null,
      translation: { modelId: Object.keys(selections).length > 0 ? 'local-mt' : 'bing-translator', source: 'auto' },
      tts: { modelId: 'edge-tts', source: 'auto' }, notes: [], prunes: [],
    }));
    vi.spyOn(useAudioStore.getState(), 'refreshDevices').mockResolvedValue({ defaultInputDevice: null, defaultMonitorDevice: null });
    stored.set('settings.common.provider', 'local_inference');
    model.scan = Promise.resolve();
    await loadSessionStores();
    await vi.waitFor(() => expect(stored.get(LINEUP_KEY)).toMatchObject({ stages: { translation: 'bing' } }));

    // The preset's values written: a translation model picked, and the line-up as it was when the preset was made.
    stored.set('settings.localInference.selections', { 'ja-en': { translation: { modelId: 'local-mt' } } });
    stored.delete(LINEUP_KEY);
    await reloadSessionStores();
    await vi.waitFor(() => expect(stored.get(LINEUP_KEY)).toMatchObject({ stages: { translation: 'local_inference' } }));
  });

  it('a provider entry that cannot be read leaves the line-up as it stands, not worked out from the previous preset', async () => {
    vi.spyOn(useAudioStore.getState(), 'refreshDevices').mockResolvedValue({ defaultInputDevice: null, defaultMonitorDevice: null });
    stored.set('settings.common.provider', 'local_inference');
    stored.set('settings.lineup', { version: 2, stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null } });
    stored.set('settings.localInference.selections', {});
    model.scan = Promise.resolve();
    await loadSessionStores();

    stored.delete(LINEUP_KEY);
    stored.set('settings.localInference.selections', { 'ja-en': { translation: { modelId: 'local-mt' } } });
    failRead.add('settings.common.targetLanguage');
    try {
      expect(await reloadSessionStores()).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      failRead.delete('settings.common.targetLanguage');
    }
    expect(stored.has(LINEUP_KEY)).toBe(false);
  });
});
