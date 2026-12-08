// The engine the "No key needed" path sets up: where the native engine is offered (the desktop app) it is the native
// one, since the WASM/WebGPU engine is no longer updated there (owner, 2026-12-09), with Bing and Edge beside it as
// before; on a computer the native engine cannot run on, and in the extension and on the web, the WASM/WebGPU one.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../utils/environment', async (orig) => ({
  ...(await orig<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => true, isExtension: () => false,
}));
// The desktop app's providers, or the extension's: everything released but the native engine.
const native = vi.hoisted(() => ({ offered: true }));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED.filter((p) => native.offered || p.id !== 'local_native') };
});

import { Provider } from '../../types/Provider';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { lineUpOf, offersRecord, offlineFit, offlineOptions, pathOf, rerunProvider } from './providerPaths';

const engine = (status: ReturnType<typeof useNativeModelStore.getState>['bundleStatus']) => useNativeModelStore.setState({ bundleStatus: status });

afterEach(() => { native.offered = true; engine('unknown'); });

describe('the engine the no-key path sets up', () => {
  it('is the native engine on the desktop app, on a computer it runs on, installed yet or not', () => {
    for (const status of ['absent', 'paused', 'installing', 'mismatch', 'ready', 'error'] as const) {
      engine(status);
      expect(offlineOptions(), status).toEqual([Provider.LOCAL_NATIVE]);
    }
  });

  it('sets the native engine up with Bing and Edge beside it, the shape of the free line-up', () => {
    engine('absent');
    expect(lineUpOf(offlineOptions()[0])).toEqual({ transcription: 'local_native', translation: 'bing', speech: 'edge' });
  });

  it('is the WASM/WebGPU engine on a computer the native engine cannot run on, and before the engine was asked', () => {
    engine('unsupported');
    expect(offlineOptions()).toEqual([Provider.LOCAL_INFERENCE]);
    engine('unknown');
    expect(offlineOptions()).toEqual([Provider.LOCAL_INFERENCE]);
  });

  it('is the WASM/WebGPU engine where the native one is not offered: the extension and the web are unchanged', () => {
    native.offered = false;
    engine('ready');
    expect(offlineOptions()).toEqual([Provider.LOCAL_INFERENCE]);
    expect(lineUpOf(offlineOptions()[0])).toEqual({ transcription: 'local_inference', translation: 'bing', speech: 'edge' });
    expect(pathOf('local_inference')).toBe('offline');
  });

  it('puts the native engine on the no-key path, and no longer the WASM/WebGPU one where the native one runs', () => {
    engine('ready');
    expect(pathOf('local_native')).toBe('offline');
    expect(pathOf('local_inference')).toBeNull();
    expect(offersRecord({ scenario: 'be-heard', providerPath: 'offline', provider: Provider.LOCAL_NATIVE })).toBe(true);
    // The WASM/WebGPU engine has no card of its own there: a re-run from it starts on the native one (below).
    expect(offersRecord({ scenario: 'be-heard', providerPath: 'offline', provider: Provider.LOCAL_INFERENCE })).toBe(false);
  });

  it('re-runs a setup on the WASM/WebGPU engine as the no-key path where that path sets up the native engine', () => {
    engine('ready');
    expect(rerunProvider(Provider.LOCAL_INFERENCE)).toBe(Provider.LOCAL_NATIVE);
    expect(rerunProvider(Provider.LOCAL_NATIVE)).toBe(Provider.LOCAL_NATIVE);
    expect(rerunProvider(Provider.SONIOX)).toBe(Provider.SONIOX);
    engine('unsupported');
    expect(rerunProvider(Provider.LOCAL_INFERENCE)).toBe(Provider.LOCAL_INFERENCE);
    native.offered = false;
    engine('ready');
    expect(rerunProvider(Provider.LOCAL_INFERENCE)).toBe(Provider.LOCAL_INFERENCE);
  });

  it("judges the no-key path's fit from the engine it sets up", () => {
    engine('ready');
    expect(offlineFit('two-way-voice')).toEqual({ ok: true });
    expect(offlineFit('subtitle-myself')).toEqual({ ok: true });
    expect(offlineFit('face-to-face-voice')).toEqual({ ok: false, reason: 'cannot-face-to-face' });
  });
});
