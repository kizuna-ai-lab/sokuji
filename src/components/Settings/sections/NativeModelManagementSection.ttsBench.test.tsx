/**
 * Speech cards carry measured grades, speed and Handy's picks (spec docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md
 * §7-§8): the measurement file is replaced by a fixture graded with the real ttsBench, so the card shows what that
 * file says — a grade and a speed meter when measured, "—" when not, and the quant the grades pick preselected.
 * Mocking pattern trimmed from NativeModelManagementSection.licenseGate.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NativeModelManagementSection } from './NativeModelManagementSection';
import type { NativeModelInfo } from '../../../lib/local-inference/native/nativeProtocol';

const mockSettings = {
  sourceLanguage: 'ja',
  targetLanguage: 'en',
  asrDevice: 'auto' as const,
  translationDevice: 'auto' as const,
  ttsDevice: 'auto' as const,
  ttsVoice: '',
  selections: {},
};

const mockCatalog: Record<string, NativeModelInfo> = {
  'tts-unmeasured': {
    id: 'tts-unmeasured', name: 'Unmeasured Voice', languages: ['en'], recommended: false, tiers: [], order: 0,
    repo: 'org/unmeasured', kind: 'tts', sizeBytes: 100,
  },
  'tts-measured': {
    id: 'tts-measured', name: 'Measured Voice', languages: ['en'], recommended: false, tiers: [], order: 1,
    repo: 'org/measured', kind: 'tts', sizeBytes: 100, variantIds: ['bf16', 'q8_0'],
    variants: [
      { id: 'bf16', sizeBytes: 200, repo: 'org/measured/m-bf16.gguf', supported: true, recommended: true, downloaded: false },
      { id: 'q8_0', sizeBytes: 100, repo: 'org/measured/m-q8_0.gguf', supported: true, recommended: false, downloaded: false },
    ],
  },
};

// The measured card's q8_0 error, per test (3 → A+; 80 → F).
const bench = vi.hoisted(() => ({ q8Error: 3.0, measured: true }));

// The measurement file: q8_0 graded as well as bf16, so q8_0 is the pick; 30 s of speech in 1 s on the GPU.
vi.mock('../../../lib/local-inference/native/ttsBenchmarks', async (orig) => {
  const real = await orig<typeof import('../../../lib/local-inference/native/ttsBenchmarks')>();
  const { catalog } = await import('@handy-computer/models');
  const entry = (id: string, quant: string) => ({
    id: `${id}@${quant}`, name: id, description: '', repository: '', revision: '', previousRevisions: [], license: '', family: '',
    parameters: '', languages: ['en'], capabilities: { streaming: false, translate: false, languageDetection: true, timestamps: false },
    quant: quant.toUpperCase(), role: 'asr', curated: true, minEngine: '0.0.0', files: {},
  });
  const now = () => real.ttsBench({
    schema: 2, transcribeCpp: catalog.data.transcribeCpp, methodology: catalog.data.methodology, benchmarks: catalog.data.benchmarks,
    languageDetector: catalog.data.languageDetector,
    models: [catalog.data.models.find((m) => m.id === catalog.data.languageDetector), entry('tts-measured', 'q8_0'), entry('tts-measured', 'bf16')],
    results: bench.measured ? {
      'tts-measured@q8_0': { accuracy: { en: { error: bench.q8Error } }, performance: { accelerated: 30, cpu: 10 } },
      'tts-measured@bf16': { accuracy: { en: { error: bench.q8Error } }, performance: {} },
    } : {},
  });
  return {
    ...real,
    ttsFacts: (...a: Parameters<ReturnType<typeof now>['facts']>) => now().facts(...a),
    ttsRoles: (...a: Parameters<ReturnType<typeof now>['roles']>) => now().roles(...a),
    ttsMeasuredQuant: (...a: Parameters<ReturnType<typeof now>['measuredQuant']>) => now().measuredQuant(...a),
    ttsMeasuredIn: (...a: Parameters<ReturnType<typeof now>['measuredIn']>) => now().measuredIn(...a),
    rankTtsCards: (...a: Parameters<ReturnType<typeof now>['rank']>) => now().rank(...a),
  };
});

const mockStatuses: Record<string, string> = {};
const mockSizes: Record<string, number> = {};
const mockDownload = vi.fn();
const mockUpdate = vi.fn();
const mockRefresh = vi.fn().mockResolvedValue(undefined);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, fallback?: string, vars?: Record<string, unknown>) =>
      typeof fallback === 'string'
        ? fallback.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? ''))
        : fallback ?? _k,
  }),
}));

// Tooltip uses FloatingPortal which causes jsdom issues; replace with a passthrough.
vi.mock('../../Tooltip/Tooltip', () => ({
  default: ({ children, content }: { children?: ReactNode; content?: ReactNode }) => (
    <>{children}{content}</>
  ),
}));

vi.mock('../../../stores/nativeModelStore', () => {
  // Lightweight stand-in for the real selection resolver: an explicit,
  // catalog-known pick resolves; everything else (auto, or an id the mock
  // catalog doesn't carry) resolves to null. Good enough for these tests,
  // which only exercise the license-consent gate on the Download button, not
  // readiness/hardware gating.
  const mockResolve = (src: string, tgt: string, selections: any) => {
    const d = selections?.[`${src}→${tgt}`];
    const pick = (stage: 'asr' | 'translation' | 'tts') => {
      const sel = d?.[stage];
      return sel?.modelId && mockCatalog[sel.modelId]
        ? { modelId: sel.modelId, variant: sel.variant, source: 'explicit' as const }
        : null;
    };
    return { asr: pick('asr'), translation: pick('translation'), tts: pick('tts'), notes: [], prunes: [] };
  };
  const mockStoreState = () => ({
    statuses: mockStatuses,
    sizes: mockSizes,
    progress: {},
    errors: {},
    catalog: mockCatalog,
    resolve: mockResolve,
    sidecarStatus: 'ready',
    download: mockDownload,
    deleteModel: vi.fn(),
    cancelDownload: vi.fn(),
    refresh: mockRefresh,
    refreshCatalog: vi.fn().mockResolvedValue(undefined),
    setStatusRepos: vi.fn(),
    autoSelect: vi.fn().mockReturnValue(null),
    retrySidecar: vi.fn(),
    asrLoading: false,
    asrResolved: null,
    translationResolved: null,
  });
  const useNativeModelStore = Object.assign(
    (sel: Function) => sel(mockStoreState()),
    { getState: () => mockStoreState() },
  );
  return {
    useNativeModelStore,
    useNativeModelStatuses: () => ({ ...mockStatuses }),
    useNativeModelProgress: () => ({}),
    useNativeModelSizes: () => ({ ...mockSizes }),
    useNativeModelErrors: () => ({}),
    useNativeModelErrorInfo: () => ({}),
    useNativeCatalog: () => mockCatalog,
    useNativeAsrLoading: () => false,
    useNativeAsrResolved: () => null,
    useNativeTranslationResolved: () => null,
    useNativeTtsResolved: () => null,
    useNativeSidecarStatus: () => 'ready',
    nativeListVariants: vi.fn(),
    nativeListTtsVoices: () => Promise.resolve([]),
  };
});

beforeEach(() => {
  bench.q8Error = 3.0;
  bench.measured = true;
  mockCatalog['tts-unmeasured'].recommended = false;
  Object.keys(mockStatuses).forEach((k) => delete mockStatuses[k]);
  Object.keys(mockSizes).forEach((k) => delete mockSizes[k]);
});

describe('NativeModelManagementSection — measured speech cards', () => {
  // The unbadged cards fold under "N more", as recognition cards do; open the fold to see them.
  const view = () => {
    render(<NativeModelManagementSection stageFilter="tts" settings={mockSettings} update={mockUpdate}
      pair={{ source: mockSettings.sourceLanguage, target: mockSettings.targetLanguage }} />);
    const fold = document.querySelector('.models-group__fold-btn');
    if (fold) fireEvent.click(fold);
  };

  it("the measured card is Handy's pick, first, with its grade and a full speed meter", () => {
    view();
    const card = screen.getByTestId('model-card-tts-measured');
    expect(within(card).getByText('Recommended')).toBeInTheDocument();
    expect(within(card).getByTestId('grade-tts-measured-en')).toHaveTextContent(/EN\s*A\+?/);
    expect(within(card).getByTestId('speed-tts-measured').querySelectorAll('i.on')).toHaveLength(5);
    const cards = screen.getAllByTestId(/^model-card-/).map((el) => el.getAttribute('data-testid'));
    expect(cards.indexOf('model-card-tts-measured')).toBeLessThan(cards.indexOf('model-card-tts-unmeasured'));
  });

  it('where every measured card is F, no card is Recommended: not even one our catalog marks so', () => {
    bench.q8Error = 80;                                   // the only measured card: F
    mockCatalog['tts-unmeasured'].recommended = true;     // the catalog's own mark (as moss-tts-nano carries)
    view();
    expect(within(screen.getByTestId('model-card-tts-measured')).getByTestId('grade-tts-measured-en')).toHaveTextContent(/EN\s*F/);
    expect(screen.queryByText('Recommended')).not.toBeInTheDocument();
  });

  it('where no card is measured in the language, our catalog\'s mark still shows', () => {
    bench.measured = false;                               // nothing measured in the target language
    mockCatalog['tts-unmeasured'].recommended = true;
    view();
    expect(within(screen.getByTestId('model-card-tts-unmeasured')).getByText('Recommended')).toBeInTheDocument();
    expect(within(screen.getByTestId('model-card-tts-measured')).queryByText('Recommended')).not.toBeInTheDocument();
  });

  it('an unmeasured card shows "—" and an empty meter', () => {
    view();
    const card = screen.getByTestId('model-card-tts-unmeasured');
    expect(within(card).getByTestId('grade-tts-unmeasured-en')).toHaveTextContent(/EN\s*—/);
    expect(within(card).getByTestId('speed-tts-unmeasured').querySelectorAll('i.on')).toHaveLength(0);
  });

  it('the quant the grades pick is the one offered for download, not the engine\'s largest', () => {
    view();
    const card = screen.getByTestId('model-card-tts-measured');
    expect(within(card).getAllByText(/Q8_0/).length).toBeGreaterThan(0);
    expect(within(card).queryByText(/BF16 ·/)).not.toBeInTheDocument();
  });
});
