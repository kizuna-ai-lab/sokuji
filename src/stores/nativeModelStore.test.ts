import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useNativeModelStore, deriveVariantRepos, formatEngineReadyLog } from './nativeModelStore';
import useLogStore from './logStore';
import { requiredNativeModels } from '../lib/local-inference/native/nativeCatalog';
import type { NativeReadinessInput } from '../lib/local-inference/native/nativeCatalog';
import { directionKey, emptyDirection } from '../lib/local-inference/selection/types';
import type { HardwareInfoResultMsg, NativeModelInfo } from '../lib/local-inference/native/nativeProtocol';
import { settleReports, resetReportThrottle } from '../lib/diagnostics/report';
import { catalogModelFor } from '../lib/local-inference/native/asrBenchmarks';

// Kept from before the old audio service was deleted:
// The cases that seed the old settings slice reach settingsStore via a
// dynamic import, which used to drag in its real static import graph —
// including audioStore -> ServiceFactory, which imported
// ModernBrowserAudioService -> ModernAudioRecorder -> the
// @sapphi-red/web-noise-suppressor worklet's `?url` import, which this
// sandboxed Vite test transform denied outright. ServiceFactory no longer
// imports ModernBrowserAudioService at all; audioStore only calls its
// getSettingsService. Not needed by the current graph for that reason.
// Mocked anyway (same fix modelStore.test.ts and
// settingsStore.translationVariant.test.ts already use) so settingsStore's
// own persistence goes through this mock instead of a real settings backend.
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: vi.fn(() => ({
      setSetting: vi.fn().mockResolvedValue(undefined),
      getSetting: vi.fn(),
    })),
  },
}));

// The store's bundle IPC helpers (bundleInvoke/onBundleProgress) gate on the
// centralized isElectron() check; force the Electron branch so the FakeWS/
// window.electron mocks below actually get exercised under jsdom, which
// otherwise reports no Electron signals (mirrors settingsStore.nativeGate.test.ts).
vi.mock('../utils/environment', async () => {
  const actual = await vi.importActual<typeof import('../utils/environment')>('../utils/environment');
  return { ...actual, isElectron: () => true };
});

// ---------------------------------------------------------------------------
// Helpers for controlling FakeWS catalog behaviour in lifecycle tests
// ---------------------------------------------------------------------------
let _shouldReject = false;
let _asrExtraModels: any[] = [];
let _ttsExtraModels: any[] = [];
// Opt-in: a model_download finishes (progress, then done 'ready') and leaves the repo it fetched on disk, which a
// later model_status then reads per repo, as the engine's cache does: ready only for the repo that was downloaded.
let _finishDownloads = false;
let _onDisk = new Map<string, string>();
let _catalogCallCount = 0;
// Models the FakeWS should report as NOT downloaded on a `model_status` query.
// The FakeWS reports every queried model 'ready' by default (see below); this
// lets a test force a specific required model to read 'absent' — e.g. a
// missing TTS model, which never blocks readiness (see the session-gate
// table on ensureSelectionReady's interface doc).
let _notReadyModels = new Set<string>();
function mockModelsCatalogResolve() { _shouldReject = false; }
function mockModelsCatalogReject() { _shouldReject = true; }
function modelsCatalogCallCount() { return _catalogCallCount; }
function mockModelNotReady(id: string) { _notReadyModels.add(id); }

// hardware_info controls — default response mirrors a real ready sidecar
// (nativeVersion/engineVersions/lane/preferredDevice all populated); tests
// override or reject to exercise the best-effort engineInfo path.
let _hardwareInfoReject = false;
const DEFAULT_HARDWARE_INFO: Partial<Omit<HardwareInfoResultMsg, 'type' | 'id'>> = {
  nativeVersion: '1.0.1',
  engineVersions: { ggml: '0.22.0', transcribe: '0.2.2', llama: '0.3.0', audiocpp: '0.7.0' },
  lane: 'cpu-vulkan',
  preferredDevice: { kind: 'vulkan', name: 'gpu0', description: 'NVIDIA GB10' },
};
let _hardwareInfoResponse: typeof DEFAULT_HARDWARE_INFO = { ...DEFAULT_HARDWARE_INFO };
function mockHardwareInfoReject() { _hardwareInfoReject = true; }
function mockHardwareInfoResolve(overrides?: Partial<typeof DEFAULT_HARDWARE_INFO>) {
  _hardwareInfoReject = false;
  _hardwareInfoResponse = { ...DEFAULT_HARDWARE_INFO, ...overrides };
}

class FakeWS {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: any }) => void) | null = null;
  onerror: (() => void) | null = null;
  binaryType = 'arraybuffer';
  constructor(public url: string) { setTimeout(() => this.onopen?.(), 0); }
  private emit(o: any) { this.onmessage?.({ data: JSON.stringify(o) }); }
  send(d: any) {
    const msg = JSON.parse(d);
    if (msg.type === 'models_catalog') {
      _catalogCallCount++;
      if (_shouldReject) {
        queueMicrotask(() => this.emit({ type: 'error', id: msg.id, message: 'mock catalog error' }));
        return;
      }
      // The sidecar returns ASR, translation, or TTS models depending on `kind` (default asr).
      // Every real sidecar model row carries `kind` (nativeProtocol.NativeModelInfo requires
      // it) — the catalog-filtering helpers (nativeAsrCards/nativeTranslationCards/etc.) key
      // off it, so the fixture rows must too.
      let models;
      if (msg.kind === 'translate') {
        models = [{ id: 'qwen2.5-0.5b', name: 'Qwen 2.5 0.5B', kind: 'translate', languages: ['multi'], recommended: true,
             tiers: [{ tier: 'gpu-cuda', backend: 'native_translate', available: true },
                     { tier: 'cpu', backend: 'native_translate', available: true }], sizeBytes: 999604126 }];
      } else if (msg.kind === 'tts') {
        models = [{ id: 'moss-tts-nano', name: 'MOSS TTS Nano', kind: 'tts', languages: ['ja', 'zh'], recommended: true,
             tiers: [{ tier: 'cpu', backend: 'moss_tts', available: true }], sizeBytes: 763206064 },
           ..._ttsExtraModels];
      } else if (msg.kind === 'speakers') {
        models = [{ id: 'diar', name: 'Diar', kind: 'speakers', languages: [], recommended: true, tiers: [], device: 'gpu', repo: 'r-diar', sizeBytes: 108664384 }];
      } else {
        models = [{ id: 'sense-voice', name: 'SenseVoice', kind: 'asr', languages: ['zh'], recommended: true,
             tiers: [{ tier: 'cpu', backend: 'sherpa', available: true }], sizeBytes: 944624033 },
           ..._asrExtraModels];
      }
      queueMicrotask(() => this.emit({ type: 'models_catalog_result', id: msg.id, models }));
    }
    if (msg.type === 'model_status') {
      (globalThis as any).__lastStatusRepos = msg.repos;
      queueMicrotask(() => this.emit({ type: 'model_status_result', id: msg.id,
        statuses: Object.fromEntries((msg.models || []).map((m: string) =>
          [m, _onDisk.has(m) ? (msg.repos?.[m] === _onDisk.get(m) ? 'ready' : 'absent')
            : _notReadyModels.has(m) ? 'absent' : 'ready'])) }));
    }
    if (msg.type === 'model_download' && _finishDownloads) {
      _onDisk.set(msg.model, msg.repo);
      queueMicrotask(() => {
        this.emit({ type: 'model_progress', model: msg.model, downloaded: 100, total: 100 });
        this.emit({ type: 'model_download_done', model: msg.model, status: 'ready' });
      });
    }
    if (msg.type === 'model_delete') queueMicrotask(() =>
      this.emit({ type: 'model_delete_result', id: msg.id, freed: 0 }));
    if (msg.type === 'hardware_info') {
      if (_hardwareInfoReject) {
        queueMicrotask(() => this.emit({ type: 'error', id: msg.id, message: 'mock hardware_info error' }));
        return;
      }
      queueMicrotask(() => this.emit({
        type: 'hardware_info_result', id: msg.id,
        os: 'linux', arch: 'x64', cpuCores: 8, gpus: [], backendsInstalled: [], accelAvailable: true,
        ..._hardwareInfoResponse,
      }));
    }
  }
  close() {}
}

beforeEach(() => {
  (globalThis as any).WebSocket = FakeWS as any;
  (globalThis as any).window = (globalThis as any).window ?? {};
  (globalThis as any).window.electron = { invoke: vi.fn().mockResolvedValue({ ok: true, port: 9 }) };
  (globalThis as any).__lastStatusRepos = undefined;
  _shouldReject = false;
  _asrExtraModels = [];
  _ttsExtraModels = [];
  _finishDownloads = false;
  _onDisk = new Map();
  _catalogCallCount = 0;
  _notReadyModels = new Set();
  _hardwareInfoReject = false;
  _hardwareInfoResponse = { ...DEFAULT_HARDWARE_INFO };
  // deviceProfiles/profileGeneration/reportedUnsupportedOps reset here are test isolation
  // only — reportedUnsupportedOps is deliberately NOT reset by the store itself anywhere
  // (it's per-session by design); resetting it between tests just keeps one test's reported
  // keys from silently starving another test's assertions on the same key.
  useNativeModelStore.setState({
    catalog: {}, sidecarStatus: 'idle', sizes: {}, statusRepos: {}, statuses: {}, engineInfo: null,
    deviceProfiles: null, profileGeneration: null, reportedUnsupportedOps: new Set(),
  } as any);
  useLogStore.getState().clearLogs();
});

// These tests assert what reaches the log store, which records nothing unless
// diagnostic logs are switched on (they are off by default in the app).
beforeEach(() => {
  useLogStore.getState().setEnabled(true);
});

describe('nativeModelStore.isReady', () => {
  it('is true only when all listed models are ready', () => {
    useNativeModelStore.setState({ statuses: { a: 'ready', b: 'ready', c: 'absent' } });
    const { isReady } = useNativeModelStore.getState();
    expect(isReady(['a', 'b'])).toBe(true);
    expect(isReady(['a', 'c'])).toBe(false);
    expect(isReady([])).toBe(false);
  });
});

describe('requiredNativeModels', () => {
  // Fixture catalog — exercises derivation logic without pinning real production ids.
  const FIXTURE_CATALOG = {
    'sense-voice':       { id: 'sense-voice',       name: 'SenseVoice',        languages: ['multi'], recommended: true,  tiers: [], order: 0, repo: 'sense-voice',       kind: 'asr'       },
    'whisper-tiny':      { id: 'whisper-tiny',       name: 'Whisper Tiny',      languages: ['multi'], recommended: false, tiers: [], order: 1, repo: 'whisper-tiny',      kind: 'asr'       },
    'qwen2.5-0.5b':      { id: 'qwen2.5-0.5b',       name: 'Qwen 2.5 0.5B',     languages: ['multi'], recommended: true,  tiers: [], order: 0, repo: 'qwen2.5-0.5b',      kind: 'translate' },
    'translategemma-4b': { id: 'translategemma-4b',   name: 'TranslateGemma 4B', languages: ['multi'], recommended: false, tiers: [], order: 1, repo: 'translategemma-4b', kind: 'translate' },
    'piper-en':          { id: 'piper-en',            name: 'Piper EN',          languages: ['en'],    recommended: true,  tiers: [], order: 0, repo: 'piper-en',          kind: 'tts'       },
    'moss-tts-nano':     { id: 'moss-tts-nano',       name: 'MOSS TTS Nano',     languages: ['ja', 'zh'], recommended: true, tiers: [], order: 0, repo: 'moss-tts-nano',   kind: 'tts'       },
  } as any;

  it('lists asr + translation + tts from explicit choices (empty translation, off tts, and textOnly each omit their stage)', () => {
    // en target -> fixture piper-en TTS; '' translation -> no translation model (empty means nothing chosen)
    expect(requiredNativeModels('sense-voice', '', '', 'es', 'en', FIXTURE_CATALOG)).toEqual([
      'sense-voice', 'piper-en',
    ]);
    // explicit translation model, ja target -> fixture moss-tts-nano
    expect(requiredNativeModels('whisper-tiny', 'translategemma-4b', '', 'zh', 'ja', FIXTURE_CATALOG)).toEqual([
      'whisper-tiny', 'translategemma-4b', 'moss-tts-nano',
    ]);
    // 'off' tts choice -> no TTS regardless of language
    expect(requiredNativeModels('whisper-tiny', 'translategemma-4b', 'off', 'zh', 'ja', FIXTURE_CATALOG)).toEqual([
      'whisper-tiny', 'translategemma-4b',
    ]);
    // language with no voice in fixture (th) -> no TTS
    expect(requiredNativeModels('whisper-tiny', 'translategemma-4b', '', 'zh', 'th', FIXTURE_CATALOG)).toEqual([
      'whisper-tiny', 'translategemma-4b',
    ]);
    // textOnly=true -> TTS dropped even when language has a voice; '' translation -> no translation model
    expect(requiredNativeModels('sense-voice', '', '', 'es', 'en', FIXTURE_CATALOG, true)).toEqual([
      'sense-voice',
    ]);
  });
});

describe('nativeModelStore.refreshCatalog', () => {
  it('populates catalog from the sidecar models_catalog feed', async () => {
    await useNativeModelStore.getState().refreshCatalog(['sense-voice']);
    const cat = useNativeModelStore.getState().catalog;
    expect(cat['sense-voice']).toMatchObject({ recommended: true });
    expect(cat['sense-voice'].tiers[0]).toMatchObject({ tier: 'cpu', available: true });
  });

  it("ensureCatalog fetches the speaker-label model's card too", async () => {
    useNativeModelStore.setState({ catalog: {}, catalogLoaded: false } as never);
    await useNativeModelStore.getState().ensureCatalog();
    expect(useNativeModelStore.getState().catalog.diar).toMatchObject({ kind: 'speakers', device: 'gpu' });
  });

  it('also fetches the translation catalog so translation cards get tier badges', async () => {
    await useNativeModelStore.getState().refreshCatalog();
    const cat = useNativeModelStore.getState().catalog;
    // ASR and translation models coexist (ids never collide) in one catalog map.
    expect(cat['sense-voice']).toBeTruthy();
    expect(cat['qwen2.5-0.5b']).toBeTruthy();
    expect(cat['qwen2.5-0.5b'].tiers).toContainEqual(
      expect.objectContaining({ tier: 'gpu-cuda', available: true }));
  });

  it('populates sizes from each model sizeBytes — no separate model_sizes round-trip', async () => {
    await useNativeModelStore.getState().refreshCatalog();
    const sizes = useNativeModelStore.getState().sizes;
    expect(sizes['sense-voice']).toBe(944624033);
    expect(sizes['qwen2.5-0.5b']).toBe(999604126);
    expect(sizes['moss-tts-nano']).toBe(763206064);
  });
});

describe('catalog-derived statusRepos cache (cold-start variant awareness)', () => {
  // Field bug: ProviderSection's chips issue a bare refresh(ids) with no repos.
  // Before the Settings panel ever mounts, nothing had populated the statusRepos
  // cache, so the sidecar checked each card's DEFAULT quant repo — a card whose
  // downloaded quant is the machine-recommended one (Fun-ASR: default Q6_K,
  // downloaded Q8_0) read 'absent' and the ASR chip showed "None" until a
  // variant-aware caller happened to run. The catalog feed already carries the
  // full variant ladder, so the store derives the cache when the catalog lands.
  const FUN_ASR = {
    id: 'fun-asr-mlt-nano', name: 'Fun-ASR MLT Nano', kind: 'asr', languages: ['multi'], recommended: true,
    tiers: [{ tier: 'cpu', backend: 'native_asr', available: true }], sizeBytes: 690744384,
    variantIds: ['q6_k', 'q8_0'],
    variants: [
      { id: 'q6_k', sizeBytes: 690744384, repo: 'handy/Fun-ASR-gguf/Fun-ASR-Q6_K.gguf', supported: true, recommended: false },
      { id: 'q8_0', sizeBytes: 891271232, repo: 'handy/Fun-ASR-gguf/Fun-ASR-Q8_0.gguf', supported: true, recommended: true },
    ],
  };

  it('a bare refresh() after ensureCatalog checks the RECOMMENDED variant repo', async () => {
    _asrExtraModels = [FUN_ASR];
    await useNativeModelStore.getState().ensureCatalog();
    await useNativeModelStore.getState().refresh(['fun-asr-mlt-nano']);
    expect((globalThis as any).__lastStatusRepos).toMatchObject({
      'fun-asr-mlt-nano': 'handy/Fun-ASR-gguf/Fun-ASR-Q8_0.gguf',
    });
  });

  it("an explicit variant pin in Local Native's own settings wins over the recommendation (#578 ruling 6)", async () => {
    _asrExtraModels = [FUN_ASR];
    const { useProviderStore } = await import('./providerStore');
    const dir = directionKey('zh', 'en');
    const entry = {
      settings: { selections: { [dir]: { ...emptyDirection(), asr: { modelId: 'fun-asr-mlt-nano', variant: 'q6_k' } } } },
      credentials: {},
      pair: { source: 'zh', target: 'en' },
    };
    useProviderStore.setState({ entries: { ...useProviderStore.getState().entries, local_native: entry } });
    await useNativeModelStore.getState().ensureCatalog();
    await useNativeModelStore.getState().refresh(['fun-asr-mlt-nano']);
    expect((globalThis as any).__lastStatusRepos).toMatchObject({
      'fun-asr-mlt-nano': 'handy/Fun-ASR-gguf/Fun-ASR-Q6_K.gguf',
    });
    const { local_native: _dropped, ...rest } = useProviderStore.getState().entries;
    useProviderStore.setState({ entries: rest });
  });

  it('single-variant cards stay out of the cache (default repo is correct for them)', async () => {
    await useNativeModelStore.getState().ensureCatalog();
    await useNativeModelStore.getState().refresh(['sense-voice']);
    const repos = (globalThis as any).__lastStatusRepos ?? {};
    expect(repos['sense-voice']).toBeUndefined();
  });

  it('deriveVariantRepos skips single-variant cards (via catalog-derived statusRepos)', async () => {
    await useNativeModelStore.getState().ensureCatalog();
    // sense-voice (the fixture ASR) has no `variants` → no entry in statusRepos.
    expect(useNativeModelStore.getState().statusRepos['sense-voice']).toBeUndefined();
  });
});

describe('deriveVariantRepos', () => {
  // Pure-function unit tests (no store/settingsStore involvement) for the fix
  // site directly, per its own docstring: an unsupported pin must not drive
  // the readiness gate to validate a repo the sidecar's runnable-filter never
  // loads — it must fall back to the recommended (supported) variant.
  const CARD = {
    id: 'card', name: 'Card', kind: 'asr', languages: ['multi'], recommended: true,
    tiers: [], order: 0, repo: 'org/fake-fp32',
    variants: [
      { id: 'fp32', sizeBytes: 1000, repo: 'org/fake-fp32', supported: true, recommended: true },
      { id: 'bf16', sizeBytes: 1000, repo: 'org/fake-bf16', supported: false, recommended: false },
    ],
  } as any;

  it('ignores a pin whose variant is unsupported, falling back to the recommended repo', () => {
    expect(deriveVariantRepos([CARD], { card: 'bf16' })).toEqual({ card: 'org/fake-fp32' });
  });

  it('honours a pin whose variant IS supported', () => {
    const supportedPinCard = {
      ...CARD,
      variants: [
        { id: 'fp32', sizeBytes: 1000, repo: 'org/fake-fp32', supported: true, recommended: true },
        { id: 'bf16', sizeBytes: 1000, repo: 'org/fake-bf16', supported: true, recommended: false },
      ],
    };
    expect(deriveVariantRepos([supportedPinCard], { card: 'bf16' })).toEqual({ card: 'org/fake-bf16' });
  });

  it('falls back to recommended with no pin at all', () => {
    expect(deriveVariantRepos([CARD], {})).toEqual({ card: 'org/fake-fp32' });
  });

  // Regression guard: deriveVariantRepos ignores fields it does not read, so
  // adding `unsupportedTiers` to the wire/store type must not disturb the pin
  // logic — a variant refused on one GPU tier still runs (on CPU) and is still
  // pickable/pinnable.
  it('a variant with unsupportedTiers stays pickable and keeps its pin', () => {
    const card: NativeModelInfo = {
      ...CARD,
      id: 'voxcpm2', kind: 'tts', repo: 'r/voxcpm2',
      variants: [
        { id: 'q8_0', sizeBytes: 1, needBytes: 1, repo: 'r/voxcpm2', supported: true, recommended: true },
        { id: 'bf16', sizeBytes: 2, needBytes: 2, repo: 'r/voxcpm2-bf16', supported: true, recommended: false, unsupportedTiers: ['gpu-vulkan'] },
      ],
    };
    expect(deriveVariantRepos([card], { voxcpm2: 'bf16' })['voxcpm2']).toBe('r/voxcpm2-bf16');
  });
});

describe('nativeModelStore.deleteModel', () => {
  it('hides the model optimistically — status flips to absent before the sidecar delete resolves', () => {
    useNativeModelStore.setState({ statuses: { m: 'ready' } });
    // Fire and DO NOT await: the optimistic flip must be visible synchronously,
    // before the (slow) sidecar WS round-trip + disk rm completes.
    void useNativeModelStore.getState().deleteModel('m');
    expect(useNativeModelStore.getState().statuses['m']).toBe('absent');
  });

  it('still ends absent after the delete round-trip completes', async () => {
    useNativeModelStore.setState({ statuses: { m: 'ready' } });
    await useNativeModelStore.getState().deleteModel('m');
    expect(useNativeModelStore.getState().statuses['m']).toBe('absent');
  });
});

describe('nativeModelStore asr session channel', () => {
  it('tracks asrLoading and the resolved plan', () => {
    const s = useNativeModelStore.getState();
    s.setAsrLoading(true);
    expect(useNativeModelStore.getState().asrLoading).toBe(true);
    s.setAsrResolved({ model: 'granite-speech-4.1-2b', device: 'cuda', rtf: 0.015 });
    s.setAsrLoading(false);
    const st = useNativeModelStore.getState();
    expect(st.asrLoading).toBe(false);
    expect(st.asrResolved).toEqual({ model: 'granite-speech-4.1-2b', device: 'cuda', rtf: 0.015 });
  });
});

describe('nativeModelStore translation session channel', () => {
  it('tracks the resolved translation plan with measured tokens/sec', () => {
    const s = useNativeModelStore.getState();
    s.setTranslationResolved({ model: 'qwen3.5-2b', device: 'cuda', tokensPerSec: 59.4 });
    expect(useNativeModelStore.getState().translationResolved)
      .toEqual({ model: 'qwen3.5-2b', device: 'cuda', tokensPerSec: 59.4 });
  });
});

describe('nativeModelStore.refresh — variant-aware via cached statusRepos', () => {
  it('falls back to the cached statusRepos when the caller passes none (gate path)', async () => {
    useNativeModelStore.getState().setStatusRepos({ 'hy-mt2-1.8b': 'tencent/Hy-MT2-1.8B-FP8' });
    await useNativeModelStore.getState().refresh(['hy-mt2-1.8b']);   // no repos arg — the gate's call shape
    expect((globalThis as any).__lastStatusRepos).toEqual({ 'hy-mt2-1.8b': 'tencent/Hy-MT2-1.8B-FP8' });
  });

  it('an explicit repos arg overrides the cache', async () => {
    useNativeModelStore.getState().setStatusRepos({ 'hy-mt2-1.8b': 'cached' });
    await useNativeModelStore.getState().refresh(['hy-mt2-1.8b'], { 'hy-mt2-1.8b': 'explicit' });
    expect((globalThis as any).__lastStatusRepos).toEqual({ 'hy-mt2-1.8b': 'explicit' });
  });
});

// A multi-quant card downloads the quant it offers (a speech card the smallest graded no worse than its 16-bit one, a
// recognition card the one Handy measured), not the engine's machine-aware pick. The download's end moves the readiness
// key, so Local Native's watch (nativeModels.watch) checks readiness again at once; that check asked about the
// engine's pick, which is not on disk, and turned the card back to Download until the app was restarted.
describe('a download of the quant a card offers stays ready through the readiness check after it', () => {
  const read = (src: string, tgt: string, stage: 'asr' | 'tts', modelId: string) => (): NativeReadinessInput => ({
    selection: { sourceLanguage: src, targetLanguage: tgt },
    selections: { [directionKey(src, tgt)]: { ...emptyDirection(), [stage]: { modelId } } },
    mode: 'speaker', textOnly: false,
  });

  it('a speech card (Pocket TTS English: q8_0 offered, bf16 the engine pick on a GPU with room)', async () => {
    const dir = 'audio-cpp/audio.cpp-gguf/PocketTTS-GGUF/english';
    const q8 = `${dir}/pocket-tts-english-q8_0.gguf`;
    _ttsExtraModels = [{
      id: 'pocket-tts-en', name: 'Pocket TTS (English)', kind: 'tts', languages: ['en'], recommended: false, order: 5,
      repo: q8, tiers: [{ tier: 'gpu-vulkan', backend: 'native_tts', available: true }], sizeBytes: 134051128,
      variantIds: ['q8_0', 'bf16'],
      variants: [
        { id: 'bf16', sizeBytes: 219096064, needBytes: 251960473, repo: `${dir}/pocket-tts-english-bf16.gguf`, supported: true, recommended: true, downloaded: false },
        { id: 'q8_0', sizeBytes: 127856704, needBytes: 147035209, repo: q8, supported: true, recommended: false, downloaded: false },
      ],
    }];
    _finishDownloads = true;
    const store = useNativeModelStore.getState();
    await store.ensureCatalog();
    await store.download('pocket-tts-en', q8);
    expect(useNativeModelStore.getState().statuses['pocket-tts-en']).toBe('ready');
    await store.ensureSelectionReady(read('ja', 'en', 'tts', 'pocket-tts-en'));
    expect(useNativeModelStore.getState().statuses['pocket-tts-en']).toBe('ready');
  });

  it("a recognition card (the quant Handy measured offered, another the engine's pick)", async () => {
    const repo = 'handy-computer/cohere-transcribe-03-2026-gguf';
    const measured = catalogModelFor({ repo })!.quant.toLowerCase();
    const other = measured === 'q4_k_m' ? 'q6_k' : 'q4_k_m';
    const file = (q: string) => `${repo}/cohere-${q}.gguf`;
    _asrExtraModels = [{
      id: 'cohere-transcribe-03-2026', name: 'Cohere Transcribe', kind: 'asr', languages: ['ja', 'en'], recommended: true,
      order: 0, repo, tiers: [{ tier: 'gpu-vulkan', backend: 'native_asr', available: true }], sizeBytes: 1e9,
      variantIds: [other, measured],
      variants: [
        { id: other, sizeBytes: 2e9, repo: file(other), supported: true, recommended: true, downloaded: false },
        { id: measured, sizeBytes: 1e9, repo: file(measured), supported: true, recommended: false, downloaded: false },
      ],
    }];
    _finishDownloads = true;
    const store = useNativeModelStore.getState();
    await store.ensureCatalog();
    await store.download('cohere-transcribe-03-2026', file(measured));
    expect(useNativeModelStore.getState().statuses['cohere-transcribe-03-2026']).toBe('ready');
    await store.ensureSelectionReady(read('ja', 'en', 'asr', 'cohere-transcribe-03-2026'));
    expect(useNativeModelStore.getState().statuses['cohere-transcribe-03-2026']).toBe('ready');
  });
});

describe('nativeModelStore.refresh — a running download', () => {
  it('never overwrites a running download: the download sets the final status (#578)', async () => {
    // The sidecar answers 'absent' until the files are complete; the FakeWS never finishes a download.
    mockModelNotReady('asr-a');
    void useNativeModelStore.getState().download('asr-a');
    await useNativeModelStore.getState().refresh(['asr-a', 'asr-b']);
    const { statuses } = useNativeModelStore.getState();
    expect(statuses['asr-a']).toBe('downloading');
    expect(statuses['asr-b']).toBe('ready');
  });
});

// Review on #888: a download kept the coded reason of an earlier import refusal, so a download that then failed showed
// the old refusal instead of its own cause.
describe('nativeModelStore.download — after an import was refused', () => {
  it("forgets the import's coded reason when a download starts", () => {
    useNativeModelStore.setState({ errorInfo: { 'asr-a': { code: 'import_mismatch', params: { name: 'a.gguf' } } } });
    mockModelNotReady('asr-a');
    void useNativeModelStore.getState().download('asr-a');
    expect(useNativeModelStore.getState().errorInfo['asr-a']).toBeUndefined();
  });
});

describe('nativeModelStore TTS resolved', () => {
  beforeEach(() => { useNativeModelStore.setState({ ttsLoading: false, ttsResolved: null }); });

  it('setTtsResolved stores the resolved plan', () => {
    useNativeModelStore.getState().setTtsResolved({ model: 'moss-tts-nano', device: 'cpu', rtf: 0.44 });
    expect(useNativeModelStore.getState().ttsResolved).toEqual({ model: 'moss-tts-nano', device: 'cpu', rtf: 0.44 });
  });

  it('setTtsLoading toggles the connecting flag', () => {
    useNativeModelStore.getState().setTtsLoading(true);
    expect(useNativeModelStore.getState().ttsLoading).toBe(true);
  });
});

describe('nativeModelStore sidecar lifecycle', () => {
  it('ensureCatalog transitions starting → ready and populates the catalog', async () => {
    // The suite's client mock returns a model per kind from modelsCatalog.
    const store = useNativeModelStore.getState();
    expect(useNativeModelStore.getState().sidecarStatus).toBe('idle');
    const p = store.ensureCatalog();
    expect(useNativeModelStore.getState().sidecarStatus).toBe('starting');
    await p;
    expect(useNativeModelStore.getState().sidecarStatus).toBe('ready');
    expect(Object.keys(useNativeModelStore.getState().catalog).length).toBeGreaterThan(0);
    // Sizes arrive with the catalog response (sizeBytes per model) — no separate
    // model_sizes round-trip needed for the panel to show a download size.
    expect(useNativeModelStore.getState().sizes['sense-voice']).toBe(944624033);
  });

  it('ensureCatalog goes to unavailable when the catalog fetch throws', async () => {
    // Configure the suite mock so modelsCatalog rejects for this case.
    mockModelsCatalogReject();
    useNativeModelStore.setState({ sidecarStatus: 'idle', catalog: {} } as any);
    await useNativeModelStore.getState().ensureCatalog();
    expect(useNativeModelStore.getState().sidecarStatus).toBe('unavailable');
  });

  it('ensureCatalog is a no-op once ready (no refetch)', async () => {
    mockModelsCatalogResolve();
    useNativeModelStore.setState({ sidecarStatus: 'ready' } as any);
    const calls = modelsCatalogCallCount();
    await useNativeModelStore.getState().ensureCatalog();
    expect(modelsCatalogCallCount()).toBe(calls);
  });

  it('retrySidecar first asks the main process to clear the engine crash limit', async () => {
    mockModelsCatalogResolve();
    const invoke = vi.fn((_channel: string) => Promise.resolve({ ok: true }));
    (globalThis as any).window.electron = { invoke };
    useNativeModelStore.setState({ sidecarStatus: 'unavailable' });
    await useNativeModelStore.getState().retrySidecar();
    expect(invoke.mock.calls[0][0]).toBe('native-host:retry');
    delete (globalThis as any).window.electron;
  });

  it("retrySidecar boots the sidecar and leaves the old store's validation alone (#578 ruling 6)", async () => {
    mockModelsCatalogResolve();
    useNativeModelStore.setState({ sidecarStatus: 'unavailable' });
    const { useSettingsStore } = await import('./settingsStore');
    const validateApiKey = vi.fn(async () => ({ valid: true, validating: false }));
    useSettingsStore.setState({ provider: 'local_native', validateApiKey } as never);
    await useNativeModelStore.getState().retrySidecar();
    expect(useNativeModelStore.getState().sidecarStatus).toBe('ready');
    expect(validateApiKey).not.toHaveBeenCalled();
  });
});

// refreshBundle (called at the top of every ensureCatalog) re-derives
// bundleVersion/bundleDevVenv from the IPC 'sidecar-bundle:status' reply, so
// the log-line tests below must mock that channel explicitly rather than
// preset the store fields directly — a preset would be clobbered before the
// ready log is ever written.
function mockElectronBundleStatus(over: Record<string, unknown>) {
  (globalThis as any).window.electron = {
    invoke: vi.fn((channel: string) => {
      if (channel === 'sidecar-bundle:status') {
        return Promise.resolve({
          ok: true, sku: 'linux-x64', state: 'ready', installed: true,
          installedVersion: null, requiredVersion: null, stagedBytes: 0, devVenvPresent: false,
          ...over,
        });
      }
      return Promise.resolve({ ok: true, port: 9 });
    }),
  };
}

describe('nativeModelStore engineInfo (hardware_info identity)', () => {
  it('ensureCatalog populates engineInfo from hardware_info on ready', async () => {
    mockModelsCatalogResolve();
    mockHardwareInfoResolve();
    await useNativeModelStore.getState().ensureCatalog();
    expect(useNativeModelStore.getState().sidecarStatus).toBe('ready');
    expect(useNativeModelStore.getState().engineInfo).toEqual({
      nativeVersion: '1.0.1',
      engineVersions: { ggml: '0.22.0', transcribe: '0.2.2', llama: '0.3.0', audiocpp: '0.7.0' },
      lane: 'cpu-vulkan',
      preferredDevice: { kind: 'vulkan', name: 'gpu0', description: 'NVIDIA GB10' },
    });
  });

  it('a hardware_info failure leaves engineInfo null but the sidecar still ready (best-effort)', async () => {
    mockModelsCatalogResolve();
    mockHardwareInfoReject();
    await useNativeModelStore.getState().ensureCatalog();
    expect(useNativeModelStore.getState().sidecarStatus).toBe('ready');
    expect(useNativeModelStore.getState().engineInfo).toBeNull();
  });

  it('records one local.engine.ready event on the ready transition — release bundle', async () => {
    mockModelsCatalogResolve();
    mockHardwareInfoResolve();
    mockElectronBundleStatus({ installedVersion: '0.2.0', requiredVersion: '0.2.0', devVenvPresent: false });
    await useNativeModelStore.getState().ensureCatalog();
    const lines = useLogStore.getState().allLogs
      .flatMap((l) => l.events ?? [])
      .filter((e) => e.type === 'local.engine.ready')
      .map((e) => e.data?.message);
    expect(lines).toContain(
      'sidecar 0.2.0 ready: sokuji-native 1.0.1 (ggml 0.22.0, transcribe 0.2.2, llama 0.3.0, audiocpp 0.7.0) lane=cpu-vulkan device="NVIDIA GB10"'
    );
  });

  it('records one local.engine.ready event on the ready transition — dev venv (no bundleVersion)', async () => {
    mockModelsCatalogResolve();
    mockHardwareInfoResolve();
    mockElectronBundleStatus({ installedVersion: null, requiredVersion: null, devVenvPresent: true });
    await useNativeModelStore.getState().ensureCatalog();
    const lines = useLogStore.getState().allLogs
      .flatMap((l) => l.events ?? [])
      .filter((e) => e.type === 'local.engine.ready')
      .map((e) => e.data?.message);
    expect(lines).toContain(
      'sidecar dev venv ready: sokuji-native 1.0.1 (ggml 0.22.0, transcribe 0.2.2, llama 0.3.0, audiocpp 0.7.0) lane=cpu-vulkan device="NVIDIA GB10"'
    );
  });
});

describe('nativeModelStore device profiles (spec A §3.4)', () => {
  it('keeps device profiles and the generation beside engineInfo, and reports an unsupported tts node once per session', async () => {
    mockModelsCatalogResolve();
    const devices = [{
      index: 0, kind: 'vulkan', name: 'Vulkan0', description: 'GB10', memTotalMb: 98304, known: true, features: ['vk_coopmat'],
      driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'ab'.repeat(16), cpuFeatures: '',
      opCoverage: { 'tts/voxcpm2/q8_0': { allSupported: false, unsupported: ['NORM[f32,-,-,-,-]->f32'] } },
    }];
    mockHardwareInfoResolve({ generation: 'G1', devices });
    useLogStore.getState().clearLogs();
    await useNativeModelStore.getState().ensureCatalog();
    const s = useNativeModelStore.getState();
    expect(s.engineInfo).toEqual({
      nativeVersion: '1.0.1',
      engineVersions: { ggml: '0.22.0', transcribe: '0.2.2', llama: '0.3.0', audiocpp: '0.7.0' },
      lane: 'cpu-vulkan',
      preferredDevice: { kind: 'vulkan', name: 'gpu0', description: 'NVIDIA GB10' },
    });
    expect(s.profileGeneration).toBe('G1');
    expect(s.deviceProfiles?.[0].deviceUuid).toBe('ab'.repeat(16));
    await settleReports();
    const warnings = useLogStore.getState().logs.filter((l) => l.type === 'warning' && l.message.includes('NORM[f32,-,-,-,-]->f32'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('GB10');
    expect(useNativeModelStore.getState().reportedUnsupportedOps.has('tts/voxcpm2/q8_0')).toBe(true);
    // A second hardware_info in the same session with the same key must not add a
    // second line. The report throttle (5s per dedupeKey) would hide a second call
    // on its own, so reset it first — this assertion is about the store's per-
    // session set, not the throttle.
    useNativeModelStore.setState({ sidecarStatus: 'idle' });
    resetReportThrottle();
    await useNativeModelStore.getState().ensureCatalog();
    await settleReports();
    expect(useLogStore.getState().logs.filter((l) => l.type === 'warning' && l.message.includes('NORM[f32,-,-,-,-]->f32'))).toHaveLength(1);
  });

  // Regression for a static dedupeKey: report.ts throttles the panel per
  // `${clientId}|${scope}|${dedupeKey}`, so a dedupeKey that does not vary per
  // key collapses every distinct unsupported-op warning from one hardware_info
  // response into whichever key happened to reach reportWarning() first within
  // the 5s throttle window — silently dropping the rest from the panel forever
  // (reportedUnsupportedOps.add(key) runs unconditionally before the
  // throttled call, so a dropped key is never retried on a later probe).
  it('reports each distinct unsupported tts key once, even from one hardware_info response', async () => {
    mockModelsCatalogResolve();
    const devices = [{
      index: 0, kind: 'vulkan', name: 'Vulkan0', description: 'GB10', memTotalMb: 98304, known: true, features: [],
      driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'ab'.repeat(16), cpuFeatures: '',
      opCoverage: {
        'tts/voxcpm2/q8_0': { allSupported: false, unsupported: ['NORM[f32,-,-,-,-]->f32'] },
        'tts/index_tts2/q8_0': { allSupported: false, unsupported: ['CONV_2D[f32,-,-,-,-]->f32'] },
      },
    }];
    mockHardwareInfoResolve({ devices });
    await useNativeModelStore.getState().ensureCatalog();
    await settleReports();
    const warnings = useLogStore.getState().logs.filter((l) => l.type === 'warning' && l.message.includes('cannot run on'));
    expect(warnings).toHaveLength(2);
    expect(warnings.some((w) => w.message.includes('tts/voxcpm2/q8_0'))).toBe(true);
    expect(warnings.some((w) => w.message.includes('tts/index_tts2/q8_0'))).toBe(true);
    const s = useNativeModelStore.getState();
    expect(s.reportedUnsupportedOps.has('tts/voxcpm2/q8_0')).toBe(true);
    expect(s.reportedUnsupportedOps.has('tts/index_tts2/q8_0')).toBe(true);
  });

  // The warning is one line in a panel a user pastes into a bug report. A refused rung
  // repeats the same spelling many times (voxcpm2's false integer-dtype refusal listed
  // one MUL_MAT 16 times) and a genuinely missing op can produce hundreds, so the names
  // are deduplicated and capped.
  it('caps the listed unsupported op names at five distinct entries plus a count', async () => {
    mockModelsCatalogResolve();
    const unsupported = [
      'A_OP[f32,-,-,-,-]->f32', 'B_OP[f32,-,-,-,-]->f32', 'C_OP[f32,-,-,-,-]->f32',
      'D_OP[f32,-,-,-,-]->f32', 'E_OP[f32,-,-,-,-]->f32', 'F_OP[f32,-,-,-,-]->f32',
      'G_OP[f32,-,-,-,-]->f32',
    ];
    const devices = [{
      index: 0, kind: 'vulkan', name: 'Vulkan0', description: 'GB10', memTotalMb: 98304, known: true, features: [],
      driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'ee'.repeat(16), cpuFeatures: '',
      opCoverage: { 'tts/pocket_tts/q8_0': { allSupported: false, unsupported } },
    }];
    mockHardwareInfoResolve({ devices });
    await useNativeModelStore.getState().ensureCatalog();
    await settleReports();
    const warnings = useLogStore.getState().logs.filter((l) => l.type === 'warning' && l.message.includes('cannot run on'));
    expect(warnings).toHaveLength(1);
    const { message } = warnings[0];
    expect(typeof message).toBe('string');
    for (const name of unsupported.slice(0, 5)) expect(message).toContain(name);
    expect(message).not.toContain('F_OP');
    expect(message).not.toContain('G_OP');
    expect(message).toContain('… and 2 more');
  });

  it('collapses repeats before capping, so five distinct names carry no "and N more"', async () => {
    mockModelsCatalogResolve();
    const devices = [{
      index: 0, kind: 'vulkan', name: 'Vulkan0', description: 'GB10', memTotalMb: 98304, known: true, features: [],
      driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'ff'.repeat(16), cpuFeatures: '',
      opCoverage: {
        // 8 entries, 2 distinct — what a real refusal looks like.
        'tts/pocket_tts/bf16': {
          allSupported: false,
          unsupported: ['CPY[bf16,f16,-,-,-]->f16', 'CPY[bf16,f16,-,-,-]->f16', 'CPY[bf16,f16,-,-,-]->f16',
                        'CONV_TRANSPOSE_1D[f16,f32,-,-,-]->f32', 'CPY[bf16,f16,-,-,-]->f16',
                        'CONV_TRANSPOSE_1D[f16,f32,-,-,-]->f32', 'CONV_TRANSPOSE_1D[f16,f32,-,-,-]->f32',
                        'CONV_TRANSPOSE_1D[f16,f32,-,-,-]->f32'],
        },
      },
    }];
    mockHardwareInfoResolve({ devices });
    await useNativeModelStore.getState().ensureCatalog();
    await settleReports();
    const warnings = useLogStore.getState().logs.filter((l) => l.type === 'warning' && l.message.includes('cannot run on'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('CPY[bf16,f16,-,-,-]->f16, CONV_TRANSPOSE_1D[f16,f32,-,-,-]->f32 unsupported');
    expect(warnings[0].message).not.toContain('more');
  });

  it('the same unsupported key reported by two devices still yields one warning', async () => {
    mockModelsCatalogResolve();
    const devices = [
      {
        index: 0, kind: 'vulkan', name: 'Vulkan0', description: 'GB10', memTotalMb: 98304, known: true, features: [],
        driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'aa'.repeat(16), cpuFeatures: '',
        opCoverage: { 'tts/voxcpm2/q8_0': { allSupported: false, unsupported: ['NORM[f32,-,-,-,-]->f32'] } },
      },
      {
        index: 1, kind: 'vulkan', name: 'Vulkan1', description: 'GB10-2', memTotalMb: 98304, known: true, features: [],
        driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'bb'.repeat(16), cpuFeatures: '',
        opCoverage: { 'tts/voxcpm2/q8_0': { allSupported: false, unsupported: ['NORM[f32,-,-,-,-]->f32'] } },
      },
    ];
    mockHardwareInfoResolve({ devices });
    await useNativeModelStore.getState().ensureCatalog();
    await settleReports();
    const warnings = useLogStore.getState().logs.filter((l) => l.type === 'warning' && l.message.includes('tts/voxcpm2/q8_0'));
    expect(warnings).toHaveLength(1);
  });

  it('a refused non-tts key (e.g. asr) produces no warning', async () => {
    mockModelsCatalogResolve();
    const devices = [{
      index: 0, kind: 'vulkan', name: 'Vulkan0', description: 'GB10', memTotalMb: 98304, known: true, features: [],
      driverName: 'NVIDIA', driverVersion: '580', deviceUuid: 'cc'.repeat(16), cpuFeatures: '',
      opCoverage: { 'asr/whisper/q8_0': { allSupported: false, unsupported: ['SOME_OP[f32]->f32'] } },
    }];
    mockHardwareInfoResolve({ devices });
    await useNativeModelStore.getState().ensureCatalog();
    await settleReports();
    expect(useLogStore.getState().logs.filter((l) => l.type === 'warning')).toHaveLength(0);
    expect(useNativeModelStore.getState().reportedUnsupportedOps.has('asr/whisper/q8_0')).toBe(false);
  });
});

describe('formatEngineReadyLog', () => {
  it('never prints lane twice when the pins dict still carries a lane key (older bundles)', () => {
    expect(formatEngineReadyLog('0.2.0', false, {
      nativeVersion: '1.0.1',
      engineVersions: { ggml: '0.22.0', transcribe: '0.2.2', llama: '0.3.0', audiocpp: '0.7.0', lane: 'cpu-vulkan' },
      lane: 'cpu-vulkan', preferredDevice: { kind: 'vulkan', name: 'Vulkan0', description: 'NVIDIA GB10' },
    })).toBe('sidecar 0.2.0 ready: sokuji-native 1.0.1 (ggml 0.22.0, transcribe 0.2.2, llama 0.3.0, audiocpp 0.7.0) lane=cpu-vulkan device="NVIDIA GB10"');
  });

  it('omits the parenthesis when engineVersions is null', () => {
    expect(formatEngineReadyLog('0.2.0', false, {
      nativeVersion: '1.0.1', engineVersions: null, lane: 'cpu', preferredDevice: null,
    })).toBe('sidecar 0.2.0 ready: sokuji-native 1.0.1 lane=cpu');
  });

  it('omits device when preferredDevice is null', () => {
    expect(formatEngineReadyLog('0.2.0', false, {
      nativeVersion: '1.0.1', engineVersions: { ggml: '0.22.0' }, lane: 'cpu', preferredDevice: null,
    })).toBe('sidecar 0.2.0 ready: sokuji-native 1.0.1 (ggml 0.22.0) lane=cpu');
  });

  it('omits the sokuji-native segment entirely when engineInfo is null (best-effort failure)', () => {
    expect(formatEngineReadyLog('0.2.0', false, null)).toBe('sidecar 0.2.0 ready');
  });
});

describe('nativeModelStore resolved plans retain backend and computeType', () => {
  it('resolved plans retain backend and computeType', () => {
    const s = useNativeModelStore.getState();
    s.setAsrResolved({ model: 'a', device: 'cuda', backend: 'moss_onnx', computeType: 'int8', rtf: 0.02 });
    expect(useNativeModelStore.getState().asrResolved).toMatchObject({ backend: 'moss_onnx', computeType: 'int8' });
    s.setTranslationResolved({ model: 't', device: 'cpu', backend: 'native_translate', computeType: 'int8', tokensPerSec: 120 });
    expect(useNativeModelStore.getState().translationResolved).toMatchObject({ backend: 'native_translate', computeType: 'int8' });
    s.setTtsResolved({ model: 'v', device: 'metal', backend: 'mlx_audio_tts', computeType: 'fp32' });
    expect(useNativeModelStore.getState().ttsResolved).toMatchObject({ backend: 'mlx_audio_tts', computeType: 'fp32' });
  });
});

describe('ensureSelectionReady (facade)', () => {
  // The pair under test. Model choices and variant pins arrive in the
  // caller's `selections`, handed in per test through `read()` below.
  const SEL = { sourceLanguage: 'zh', targetLanguage: 'en' };

  /** The facade's thunk: the pair, the caller's own selections, the mode and the toggle. */
  const read = (over: Partial<NativeReadinessInput> = {}) => (): NativeReadinessInput =>
    ({ selection: SEL, selections: {}, mode: 'speaker', textOnly: false, ...over });

  it('resolves against the selections the caller hands in, never the old slice (#578 ruling 6)', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const { useSettingsStore } = await import('./settingsStore');
    const dir = directionKey('zh', 'en');
    // The old slice names a model the catalog does not know; the caller hands in nothing explicit.
    useSettingsStore.setState({
      localNative: { ...useSettingsStore.getState().localNative, selections: { [dir]: { ...emptyDirection(), asr: { modelId: 'gone-model' } } } },
    });
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: true }));
    expect(r.notes.filter((n) => n.from === 'gone-model')).toEqual([]);
    expect(r.ready).toBe(true);
  });

  it('writes nothing back, not even a dead id it found (#578 ruling 6)', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const { useSettingsStore } = await import('./settingsStore');
    const dir = directionKey('zh', 'en');
    const dead = { [dir]: { ...emptyDirection(), asr: { modelId: 'gone-model' } } };
    useSettingsStore.setState({ localNative: { ...useSettingsStore.getState().localNative, selections: dead } });
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ selections: dead }));
    expect(r.notes.some((n) => n.from === 'gone-model')).toBe(true);
    expect(useSettingsStore.getState().localNative.selections).toEqual(dead);
    expect('applyPrunes' in useNativeModelStore.getState()).toBe(false);
  });

  it("the mandatory leg follows the caller's mode, not audioStore", async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const { default: useAudioStore } = await import('./audioStore');
    useAudioStore.setState({ mode: 'speaker' } as never);
    // en → zh has no ASR in the fixture catalog (its ASR is zh-only): participant alone is mandatory and fails.
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ mode: 'participant' }));
    expect(r).toMatchObject({ ready: false, reason: 'asr-incompatible' });
  });

  it('a Both caller that names the participant leg as mandatory (my side only transcribes) is judged by that leg', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    // zh → en resolves; en → zh has no ASR in the fixture catalog.
    expect(await useNativeModelStore.getState().ensureSelectionReady(read({ mode: 'both' }))).toMatchObject({ ready: true });
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ mode: 'both', mandatory: 'participant' }));
    expect(r).toMatchObject({ ready: false, reason: 'asr-incompatible' });
  });

  it('a mixed Both run also asks for the recognition of the side that only transcribes', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    // zh → en resolves; en → zh has no ASR in the fixture catalog. The other side only transcribes, so its
    // recognition must still resolve: Start would otherwise be offered and refused with no_asr.
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ mode: 'both', mandatory: 'speaker', alsoAsr: 'participant' }));
    expect(r).toMatchObject({ ready: false, reason: 'asr-incompatible' });
  });

  it('a caller that needs no recognition model is ready without one (#578 ruling 20)', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    // en → zh has no ASR in the fixture catalog; its translation resolves.
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ mode: 'participant', needs: { asr: false, translation: true } }));
    expect(r).toMatchObject({ ready: true, reason: 'ready' });
  });

  it('a caller that needs no model at all is ready once the engine is, and answers the lifecycle first', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const none = { asr: false, translation: false };
    expect((await useNativeModelStore.getState().ensureSelectionReady(read({ selection: { sourceLanguage: 'en', targetLanguage: 'en' }, needs: none }))).ready).toBe(true);
    useNativeModelStore.setState({ sidecarStatus: 'unavailable', bundleStatus: 'absent' });
    (globalThis as any).window.electron.invoke = vi.fn().mockRejectedValue(new Error('no ipc'));
    mockModelsCatalogReject();
    expect(await useNativeModelStore.getState().ensureSelectionReady(read({ needs: none }))).toMatchObject({ ready: false, reason: 'engine-absent' });
  });

  it('with no needs given, both are needed, as before', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ mode: 'participant' }));
    expect(r).toMatchObject({ ready: false, reason: 'asr-incompatible' });
  });

  it('reads the selection AFTER sidecar warmup, not at call time', async () => {
    // The facade takes a READ THUNK, not a snapshot, and calls it only once the
    // sidecar is warm — matching the pre-facade gate, which read get().localNative
    // after `await ensureCatalog()`. A cold start can take seconds, so a snapshot
    // taken at the call site would resolve the verdict against a selection the
    // user has since changed (pair / text-only) mid-warmup.
    mockModelsCatalogResolve();
    // beforeEach seeds sidecarStatus 'idle' → ensureCatalog actually runs here.
    let statusWhenRead: string | undefined;
    await useNativeModelStore.getState().ensureSelectionReady(() => {
      statusWhenRead = useNativeModelStore.getState().sidecarStatus;
      return { selection: SEL, selections: {}, mode: 'speaker', textOnly: true };
    });
    // Would be 'idle' if the read were hoisted back above the warmup await.
    expect(statusWhenRead).toBe('ready');
  });

  it('unavailable sidecar → not ready, reason unavailable', async () => {
    useNativeModelStore.setState({ sidecarStatus: 'unavailable' });
    // ensureCatalog will try to (re)load; make the catalog fetch reject so it stays unavailable.
    mockModelsCatalogReject();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: false }));
    // There is nothing to resolve yet at this lifecycle stage, so notes is empty.
    expect(r).toEqual({ ready: false, reason: 'unavailable', notes: [] });
  });

  it('bundle absent → reason engine-absent', async () => {
    useNativeModelStore.setState({ sidecarStatus: 'unavailable', bundleStatus: 'absent' });
    // ensureCatalog's refreshBundle() re-queries the IPC bundle status before the
    // lifecycle check runs; make that call throw (caught, best-effort) so the
    // seeded bundleStatus survives instead of being overwritten by the default
    // `{ ok: true }` mock reply (which carries no `state`/`sku`).
    (globalThis as any).window.electron.invoke = vi.fn().mockRejectedValue(new Error('no ipc'));
    mockModelsCatalogReject();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: false }));
    expect(r.reason).toBe('engine-absent');
  });

  it('bundle installing → reason engine-absent, and the half-installed engine is not booted', async () => {
    useNativeModelStore.setState({ sidecarStatus: 'unavailable', bundleStatus: 'installing' });
    mockModelsCatalogReject();
    const before = modelsCatalogCallCount();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: false }));
    expect(r.reason).toBe('engine-absent');
    expect(modelsCatalogCallCount()).toBe(before);
    expect(useNativeModelStore.getState().bundleStatus).toBe('installing');
  });

  it('bundle mismatch → reason engine-mismatch', async () => {
    useNativeModelStore.setState({ sidecarStatus: 'unavailable', bundleStatus: 'mismatch' });
    (globalThis as any).window.electron.invoke = vi.fn().mockRejectedValue(new Error('no ipc'));
    mockModelsCatalogReject();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: false }));
    expect(r.reason).toBe('engine-mismatch');
  });

  it('ready + downloaded compatible pair → ready', async () => {
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog(); // status → ready, catalog seeded
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: true }));
    // FakeWS reports every queried model 'ready'; textOnly drops the TTS
    // requirement so readiness only needs the asr+translation pair.
    expect(r.ready).toBe(true);
    expect(r.reason).toBe('ready');
  });

  it('an explicit translation pick that is incompatible for its OWN direction → not ready, reason translation-incompatible', async () => {
    // FakeWS's default translate card (qwen2.5-0.5b) is `languages: ['multi']`,
    // which nativeTranslationCards treats as valid for ANY pair — so autoSelect
    // would always fall back to it and the selection would end up compatible
    // again. Replace it with a card that lists only en and ja, and add an 'en'
    // -capable ASR card (the default sense-voice is zh-only, which would
    // otherwise fail the ASR check first on this pair and mask the
    // translation-incompatible reason this test targets).
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const { 'qwen2.5-0.5b': _drop, ...catalogWithoutQwen } = useNativeModelStore.getState().catalog;
    useNativeModelStore.setState({ catalog: {
      ...catalogWithoutQwen,
      'whisper-en': { id: 'whisper-en', name: 'Whisper EN', kind: 'asr', languages: ['en'], recommended: false,
        tiers: [{ tier: 'cpu', backend: 'whisper', available: true }], order: 1, repo: 'whisper-en' },
      'lfm2-350m-enjp': { id: 'lfm2-350m-enjp', name: 'LFM2 350M EN↔JA', kind: 'translate', languages: ['en', 'ja'],
        recommended: false, tiers: [{ tier: 'cpu', backend: 'native_translate', available: true }], order: 16, repo: 'lfm2-350m-enjp' },
    } as any });
    // The direction under test is en→zh; ITS OWN selections entry pins the
    // translation choice to a card that does not list zh. resolveStage
    // finds it in the catalog (so it's not pruned as dead) but not in the
    // (language-filtered) candidate pool, so it reports lang-incompatible and
    // falls through to no auto candidate either — a pin can no longer leak
    // across directions the way a shared flat field once could.
    const dir = directionKey('en', 'zh');
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({
      selection: { sourceLanguage: 'en', targetLanguage: 'zh' },
      selections: {
        [dir]: { ...emptyDirection(), asr: { modelId: 'whisper-en' }, translation: { modelId: 'lfm2-350m-enjp' } },
      },
      textOnly: false,
    }));
    // lfm2-350m-enjp covers en and ja only — incompatible with en→zh even
    // though its status reports "downloaded".
    expect(r.ready).toBe(false);
    expect(r.reason).toBe('translation-incompatible');
  });

  it('resolves the selected model chosen variant repo on the required-models refresh', async () => {
    // Seed a multi-variant translate card into the FakeWS catalog for this test,
    // then assert the LAST model_status carried its recommended repo.
    // (Mirror the existing multi-variant fixtures at the top of this file.)
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const catalog = useNativeModelStore.getState().catalog;
    useNativeModelStore.setState({ catalog: { ...catalog, 'hy-mt2-1.8b': {
      id: 'hy-mt2-1.8b', name: 'HY', kind: 'translate', languages: ['multi'], recommended: false,
      tiers: [], order: 9, repo: '', variantIds: ['q4_k_m', 'q8_0'],
      variants: [
        { id: 'fp8', sizeBytes: 8e9, repo: 'tencent/Hy-MT2-1.8B-FP8', supported: true, recommended: true },
        { id: 'bf16', sizeBytes: 15e9, repo: 'tencent/Hy-MT2-1.8B', supported: true, recommended: false },
      ],
    } } as any });
    // ensureSelectionReady resolves against the selections its caller hands in
    // — without this entry the resolver would auto-pick the recommended
    // qwen2.5-0.5b instead of honoring hy-mt2-1.8b as explicit.
    const dir = directionKey(SEL.sourceLanguage, SEL.targetLanguage);
    await useNativeModelStore.getState().ensureSelectionReady(read({
      selections: { [dir]: { ...emptyDirection(), translation: { modelId: 'hy-mt2-1.8b' } } },
      textOnly: false,
    }));
    expect((globalThis as any).__lastStatusRepos).toMatchObject({ 'hy-mt2-1.8b': 'tencent/Hy-MT2-1.8B-FP8' });
  });

  it('resolves the PINNED tts variant repo on the required-models refresh, not the recommended one', async () => {
    // Same shape as the translation-model variant test above, but for TTS: a
    // multi-variant TTS card, pinned to its NON-recommended variant. The
    // required-models refresh (the one that queries exactly the models
    // requiredNativeModels() says are needed) must resolve the TTS card's
    // PINNED repo — ensureSelectionReady's second deriveVariantRepos() call
    // historically only listed asrModel/translationModel and silently dropped
    // ttsModel, so this card's status was checked against its default/
    // recommended repo instead of the one the user actually pinned. A pin now
    // lives ON the (direction, stage) selection alongside its modelId — there
    // is no longer a separate "Auto but still pinned" state to cover
    // (StageSelection's variant is always absent under auto), so choosing the
    // pinned variant is itself what makes moss-tts-pro the explicit pick.
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const catalog = useNativeModelStore.getState().catalog;
    useNativeModelStore.setState({ catalog: { ...catalog, 'moss-tts-pro': {
      id: 'moss-tts-pro', name: 'MOSS Pro', kind: 'tts', languages: ['ja', 'zh'], recommended: false,
      tiers: [], order: 9, repo: '',
      variants: [
        { id: 'fp32', sizeBytes: 3e9, repo: 'org/moss-pro-fp32', supported: true, recommended: false },
        { id: 'bf16', sizeBytes: 1.5e9, repo: 'org/moss-pro-bf16', supported: true, recommended: true },
      ],
    } } as any });
    // Without an explicit structured selection, the resolver would auto-pick
    // the recommended moss-tts-nano (from the base fixture) over moss-tts-pro —
    // see the note on the translation-variant test above.
    const dir = directionKey(SEL.sourceLanguage, 'ja');
    await useNativeModelStore.getState().ensureSelectionReady(read({
      selection: { ...SEL, targetLanguage: 'ja' },
      selections: { [dir]: { ...emptyDirection(), tts: { modelId: 'moss-tts-pro', variant: 'fp32' } } },
      textOnly: false,
    }));
    expect((globalThis as any).__lastStatusRepos).toMatchObject({ 'moss-tts-pro': 'org/moss-pro-fp32' });
  });

  it('sidecar still starting → not ready, reason starting', async () => {
    // ensureCatalog() early-returns when status is already 'starting' (see its
    // guard: `if (st === 'ready' || st === 'starting') return;`), so the status
    // never advances past 'starting' and refreshBundle() never runs — pin
    // bundleStatus to a value outside the mismatch/absent/paused branches (those
    // take precedence over 'starting' in the reason derivation) so a leftover
    // bundleStatus from an earlier test in this file can't steal the reason.
    useNativeModelStore.setState({ sidecarStatus: 'starting', bundleStatus: 'unknown' });
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ textOnly: false }));
    // There is nothing to resolve yet at this lifecycle stage, so notes is empty.
    expect(r).toEqual({ ready: false, reason: 'starting', notes: [] });
  });

  it('source language with no compatible ASR model → not ready, reason asr-incompatible', async () => {
    // The fixture catalog's only ASR card (sense-voice) is zh-only, so
    // nativeAsrCards('en', catalog) is empty — no candidate for auto to pick
    // regardless of the translation pairing, and asr precedence (checked
    // first) wins the reason.
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog(); // status → ready, catalog seeded
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({
      selection: { sourceLanguage: 'en', targetLanguage: 'en' },
      textOnly: true,
    }));
    expect(r.ready).toBe(false);
    expect(r.reason).toBe('asr-incompatible');
  });

  it('a required TTS model not yet downloaded → still ready — a missing voice degrades to subtitles, it never blocks Start', async () => {
    // zh source / ja target: sense-voice (asr) and qwen2.5-0.5b (translate, multi)
    // stay compatible and auto-select keeps them since the FakeWS reports them
    // 'ready'; ttsModel is '' (Auto), so autoSelect's TTS branch never fires
    // (it only revalidates an EXPLICIT choice) and leaves it at Auto, which
    // resolves to moss-tts-nano (the only 'ja'-capable TTS card in the
    // fixture). Force just that model 'absent': the asr+translation pair
    // stays fully compatible and downloaded, and per the session-gate table a
    // missing TTS model never blocks readiness.
    mockModelsCatalogResolve();
    mockModelNotReady('moss-tts-nano');
    await useNativeModelStore.getState().ensureCatalog();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({
      selection: { ...SEL, targetLanguage: 'ja' }, textOnly: false,
    }));
    expect(r.ready).toBe(true);
    expect(r.reason).toBe('ready');
    // The missing TTS model still shows up as a note the UI can render.
    expect(r.notes.some((n) => n.stage === 'tts' && n.reason === 'no-candidate')).toBe(true);
  });

  it('textOnly mode suppresses TTS notes even when TTS cannot resolve', async () => {
    // Same setup as above: TTS model missing, so textOnly: false would generate a note.
    // With textOnly: true, TTS resolution should be skipped entirely (no note generated).
    mockModelsCatalogResolve();
    mockModelNotReady('moss-tts-nano');
    await useNativeModelStore.getState().ensureCatalog();
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({
      selection: { ...SEL, targetLanguage: 'ja' }, textOnly: true,
    }));
    expect(r.ready).toBe(true);
    expect(r.reason).toBe('ready');
    // With textOnly on, TTS notes should not be present
    expect(r.notes.some((n) => n.stage === 'tts')).toBe(false);
  });

  it('participant direction: no ASR candidate and an incompatible translation pick → still ready, notes surface both', async () => {
    // The default sense-voice ASR card is zh-only, so the reversed PARTICIPANT
    // direction (en→zh) has no ASR candidate at all (the pools are
    // language-filtered before resolveStage ever runs). Its translation is
    // pinned to a card that lists only en and ja, so that pick is
    // lang-incompatible there and falls back to the multilingual card. The
    // speaker direction (zh→en) stays fully resolvable. Mirrors
    // ensureSelectionReady.test.ts's "does NOT block when the participant
    // direction cannot resolve" (gate table row 4), but exercised through the
    // native facade — not resolve() directly — since the facade
    // hand-duplicates the same gate formula.
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    useNativeModelStore.setState({ catalog: {
      ...useNativeModelStore.getState().catalog,
      'lfm2-350m-enjp': { id: 'lfm2-350m-enjp', name: 'LFM2 350M EN↔JA', kind: 'translate', languages: ['en', 'ja'],
        recommended: false, tiers: [{ tier: 'cpu', backend: 'native_translate', available: true }], order: 16, repo: 'lfm2-350m-enjp' },
    } as any });
    const participantDir = directionKey(SEL.targetLanguage, SEL.sourceLanguage); // 'en→zh'
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({
      selection: SEL, textOnly: false,
      selections: { [participantDir]: { ...emptyDirection(), translation: { modelId: 'lfm2-350m-enjp' } } },
    }));
    expect(r.ready).toBe(true);
    expect(r.reason).toBe('ready');
    expect(r.notes.some((n) => n.direction === 'en→zh' && n.stage === 'asr' && n.reason === 'no-candidate')).toBe(true);
    expect(r.notes.some((n) => n.direction === 'en→zh' && n.stage === 'translation' && n.reason === 'lang-incompatible'
      && n.from === 'lfm2-350m-enjp')).toBe(true);
  });

  it('notes a dead id on the PARTICIPANT direction and leaves it in place', async () => {
    // The direction the facade never gates Start on still resolves in the same
    // call as the speaker direction, and a dead id there is noted, not written
    // back: the caller owns its settings (#578 ruling 6).
    mockModelsCatalogResolve();
    await useNativeModelStore.getState().ensureCatalog();
    const { useSettingsStore } = await import('./settingsStore');
    const participantDir = directionKey(SEL.targetLanguage, SEL.sourceLanguage); // 'en→zh'
    const selections = {
      [participantDir]: { asr: { modelId: 'retired-xyz' }, translation: { modelId: '' }, tts: { modelId: '' } },
    };
    // The old slice holds the same dead id: were anything still pruning it, the entry would go.
    useSettingsStore.setState({ localNative: { ...useSettingsStore.getState().localNative, selections } });
    const r = await useNativeModelStore.getState().ensureSelectionReady(read({ selections }));
    expect(r.ready).toBe(true);
    expect(r.notes.some((n) => n.direction === participantDir && n.from === 'retired-xyz')).toBe(true);
    expect(useSettingsStore.getState().localNative.selections).toEqual(selections);
  });
});

describe('nativeModelStore bundle state machine (distribution spec)', () => {
  const statusReply = (over: Record<string, unknown> = {}) => ({
    ok: true, sku: 'linux-x64', state: 'ready', installed: true,
    installedVersion: '0.1.0', requiredVersion: '0.1.0',
    stagedBytes: 0, devVenvPresent: false,
    ...over,
  });

  beforeEach(() => {
    useNativeModelStore.setState({
      bundleStatus: 'unknown', bundlePhase: null, bundleSku: null, bundleVersion: null,
      bundleRequiredVersion: null, bundleStagedBytes: 0,
      bundleDevVenv: false, bundleSize: null, bundleInstalledSize: null,
      bundleProgress: { downloaded: 0, total: 0 }, bundleError: '',
    });
  });


  it('removeBundle resets sidecar lifecycle state so the engine gate re-derives', async () => {
    useNativeModelStore.setState({
      sidecarStatus: 'ready',
      catalog: { 'sense-voice': { id: 'sense-voice' } as any },
      statuses: { 'sense-voice': 'downloaded' as any },
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'sidecar-bundle:remove') return { ok: true };
      return statusReply({ state: 'absent', installed: false, installedVersion: null });
    });
    (globalThis as any).window.electron = { invoke };
    await useNativeModelStore.getState().removeBundle();
    const s = useNativeModelStore.getState();
    // The remove handler killed the sidecar and deleted the bundle: a stale
    // 'ready' would let ensureCatalog early-return and keep Start unlocked
    // against a nonexistent engine.
    expect(s.sidecarStatus).toBe('idle');
    expect(s.catalog).toEqual({});
    expect(s.statuses).toEqual({});
    expect(s.bundleStatus).toBe('absent');
  });

  // B-19: what the installed engine takes on disk, for the "On-device engine" row in Local models and storage.
  it('refreshBundleUsage reads what the installed engine takes on disk', async () => {
    useNativeModelStore.setState({ bundleUsage: null });
    const invoke = vi.fn(async (channel: string) => (channel === 'sidecar-bundle:usage' ? { ok: true, bytes: 3_400_000_000 } : { ok: false }));
    (globalThis as any).window.electron = { invoke };
    await useNativeModelStore.getState().refreshBundleUsage();
    expect(invoke).toHaveBeenCalledWith('sidecar-bundle:usage', undefined);
    expect(useNativeModelStore.getState().bundleUsage).toBe(3_400_000_000);
  });

  it('refreshBundleUsage leaves the size unknown when it cannot be read', async () => {
    useNativeModelStore.setState({ bundleUsage: null });
    (globalThis as any).window.electron = { invoke: vi.fn().mockResolvedValue({ ok: false, error: 'unsupported platform' }) };
    await useNativeModelStore.getState().refreshBundleUsage();
    expect(useNativeModelStore.getState().bundleUsage).toBeNull();
    (globalThis as any).window.electron = { invoke: vi.fn().mockRejectedValue(new Error('no ipc')) };
    await useNativeModelStore.getState().refreshBundleUsage();
    expect(useNativeModelStore.getState().bundleUsage).toBeNull();
  });

  it('removeBundle reads the size again, so a removed engine takes nothing', async () => {
    useNativeModelStore.setState({ bundleUsage: 3_400_000_000 });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'sidecar-bundle:remove') return { ok: true };
      if (channel === 'sidecar-bundle:usage') return { ok: true, bytes: 0 };
      return statusReply({ state: 'absent', installed: false, installedVersion: null });
    });
    (globalThis as any).window.electron = { invoke };
    await useNativeModelStore.getState().removeBundle();
    expect(invoke).toHaveBeenCalledWith('sidecar-bundle:usage', undefined);
    expect(useNativeModelStore.getState().bundleUsage).toBe(0);
  });

  it('refreshBundle maps ready + carries dev metadata', async () => {
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue(statusReply()),
    };
    await useNativeModelStore.getState().refreshBundle();
    const s = useNativeModelStore.getState();
    expect(s.bundleStatus).toBe('ready');
    expect(s.bundleVersion).toBe('0.1.0');
    expect(s.bundleRequiredVersion).toBe('0.1.0');
  });

  it('refreshBundle maps mismatch and unsupported', async () => {
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue(statusReply({
        state: 'mismatch', installedVersion: '0.1.0', requiredVersion: '0.2.0' })),
    };
    await useNativeModelStore.getState().refreshBundle();
    expect(useNativeModelStore.getState().bundleStatus).toBe('mismatch');

    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue(statusReply({ sku: null, state: 'unsupported', installed: false })),
    };
    await useNativeModelStore.getState().refreshBundle();
    expect(useNativeModelStore.getState().bundleStatus).toBe('unsupported');
  });

  it('refreshBundle maps absent+stagedBytes to paused', async () => {
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue(statusReply({
        state: 'absent', installed: false, installedVersion: null, stagedBytes: 812 })),
    };
    await useNativeModelStore.getState().refreshBundle();
    const s = useNativeModelStore.getState();
    expect(s.bundleStatus).toBe('paused');
    expect(s.bundleStagedBytes).toBe(812);
  });

  it('refreshBundle is a no-op while installing', async () => {
    useNativeModelStore.setState({ bundleStatus: 'installing' });
    const invoke = vi.fn();
    (globalThis as any).window.electron = { invoke };
    await useNativeModelStore.getState().refreshBundle();
    expect(invoke).not.toHaveBeenCalled();
    expect(useNativeModelStore.getState().bundleStatus).toBe('installing');
  });

  it('a status reply that lands after an install started leaves the install in place', async () => {
    useNativeModelStore.setState({ bundleStatus: 'absent' });
    let reply: (v: unknown) => void = () => {};
    (globalThis as any).window.electron = { invoke: vi.fn(() => new Promise((resolve) => { reply = resolve; })) };
    const refreshing = useNativeModelStore.getState().refreshBundle();
    useNativeModelStore.setState({ bundleStatus: 'installing' });     // an install starts while the status is asked
    reply(statusReply({ state: 'absent', installed: false, installedVersion: null, stagedBytes: 0 }));
    await refreshing;
    expect(useNativeModelStore.getState().bundleStatus).toBe('installing');
  });

  it('installBundle streams phased progress then flips to ready', async () => {
    let progressCb: ((p: any) => void) | null = null;
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue({ ok: true, sku: 'linux-x64', version: '0.1.0' }),
      receive: (ch: string, f: any) => { if (ch === 'sidecar-bundle-progress') progressCb = f; },
      removeListener: () => {},
    };
    const p = useNativeModelStore.getState().installBundle();
    expect(useNativeModelStore.getState().bundleStatus).toBe('installing');
    progressCb?.({ phase: 'download', downloaded: 5, total: 10 });
    expect(useNativeModelStore.getState().bundleProgress).toEqual({ downloaded: 5, total: 10 });
    expect(useNativeModelStore.getState().bundlePhase).toBe('download');
    progressCb?.({ phase: 'extract', downloaded: 10, total: 10 });
    expect(useNativeModelStore.getState().bundlePhase).toBe('extract');
    await p;
    const s = useNativeModelStore.getState();
    expect(s.bundleStatus).toBe('ready');
    expect(s.bundleVersion).toBe('0.1.0');
    expect(s.bundlePhase).toBeNull();
  });

  it('installBundle cancelled -> paused with staged bytes kept', async () => {
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue({ ok: false, sku: 'linux-x64', cancelled: true }),
      receive: (ch: string, f: any) => { if (ch === 'sidecar-bundle-progress') f({ phase: 'download', downloaded: 812, total: 2000 }); },
      removeListener: () => {},
    };
    await useNativeModelStore.getState().installBundle();
    const s = useNativeModelStore.getState();
    expect(s.bundleStatus).toBe('paused');
    expect(s.bundleStagedBytes).toBe(812);
  });

  it('installBundle surfaces an install error', async () => {
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue({ ok: false, error: 'not enough disk space: need ~7.4 GB free, have 3.1 GB' }),
      receive: () => {}, removeListener: () => {},
    };
    await useNativeModelStore.getState().installBundle();
    const s = useNativeModelStore.getState();
    expect(s.bundleStatus).toBe('error');
    expect(s.bundleError).toMatch(/disk space/);
  });

  it('fetchBundleEntry stores manifest sizes best-effort', async () => {
    (globalThis as any).window.electron = {
      invoke: vi.fn().mockResolvedValue({ ok: true, size: 2040, installedSize: 4900 }),
    };
    await useNativeModelStore.getState().fetchBundleEntry();
    const s = useNativeModelStore.getState();
    expect(s.bundleSize).toBe(2040);
    expect(s.bundleInstalledSize).toBe(4900);
  });
});

describe('nativeModelStore.resolve', () => {
  const ASR_FIXTURE = {
    'sense-voice': {
      id: 'sense-voice', name: 'SenseVoice', languages: ['ja', 'en'],
      recommended: true, tiers: [{ tier: 'cpu', backend: 'ct2', available: true }],
      order: 1, repo: 'r', kind: 'asr',
    },
  } as any;

  it('resolves from the sidecar catalog and download statuses', () => {
    useNativeModelStore.setState({ catalog: ASR_FIXTURE, statuses: { 'sense-voice': 'ready' } });
    expect(useNativeModelStore.getState().resolve('ja', 'en', {}).asr?.modelId).toBe('sense-voice');
  });

  it('falls to null when the only candidate is absent', () => {
    useNativeModelStore.setState({ catalog: ASR_FIXTURE, statuses: { 'sense-voice': 'absent' } });
    expect(useNativeModelStore.getState().resolve('ja', 'en', {}).asr).toBeNull();
  });
});
