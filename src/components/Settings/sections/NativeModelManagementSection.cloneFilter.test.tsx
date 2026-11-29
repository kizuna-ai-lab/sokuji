/**
 * The "Clones voices" tag and the switch that shows only speech models able to clone a voice (owner, card e16ac928:
 * tag and filter, off by default). With the switch on, Recommended and Faster are chosen among the cloning cards.
 * Scaffolding trimmed from NativeModelManagementSection.ttsBench.test.tsx.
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
  'tts-clone-b': {
    id: 'tts-clone-b', name: 'Cloning Voice', languages: ['en'], recommended: false, tiers: [], order: 0,
    repo: 'org/clone-b', kind: 'tts', sizeBytes: 100, clones: true,
  },
  'tts-plain-a': {
    id: 'tts-plain-a', name: 'Plain Voice', languages: ['en'], recommended: false, tiers: [], order: 1,
    repo: 'org/plain-a', kind: 'tts', sizeBytes: 100, clones: false,
  },
  'tts-clone-new': {
    id: 'tts-clone-new', name: 'New Cloning Voice', languages: ['en'], recommended: false, tiers: [], order: 2,
    repo: 'org/clone-new', kind: 'tts', sizeBytes: 100, clones: true,
  },
};

// clone-b graded worse than plain-a in English (so plain-a is the pick with the switch off); clone-new unmeasured.
const bench = vi.hoisted(() => ({ cloneMeasured: true }));

vi.mock('../../../lib/local-inference/native/ttsBenchmarks', async (orig) => {
  const real = await orig<typeof import('../../../lib/local-inference/native/ttsBenchmarks')>();
  const { catalog } = await import('@handy-computer/models');
  const entry = (id: string) => ({
    id: `${id}@q8_0`, name: id, description: '', repository: '', revision: '', previousRevisions: [], license: '', family: '',
    parameters: '', languages: ['en'], capabilities: { streaming: false, translate: false, languageDetection: true, timestamps: false },
    quant: 'Q8_0', role: 'asr', curated: true, minEngine: '0.0.0', files: {},
  });
  const now = () => real.ttsBench({
    schema: 2, transcribeCpp: catalog.data.transcribeCpp, methodology: catalog.data.methodology, benchmarks: catalog.data.benchmarks,
    languageDetector: catalog.data.languageDetector,
    models: [catalog.data.models.find((m) => m.id === catalog.data.languageDetector), entry('tts-clone-b'), entry('tts-plain-a')],
    results: {
      ...(bench.cloneMeasured ? { 'tts-clone-b@q8_0': { accuracy: { en: { error: 8 } }, performance: { accelerated: 30, cpu: 10 } } } : {}),
      'tts-plain-a@q8_0': { accuracy: { en: { error: 2 } }, performance: { accelerated: 30, cpu: 10 } },
    },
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
  bench.cloneMeasured = true;
  Object.keys(mockStatuses).forEach((k) => delete mockStatuses[k]);
  Object.keys(mockSizes).forEach((k) => delete mockSizes[k]);
});

describe('NativeModelManagementSection — voices that clone', () => {
  const view = (settings = mockSettings) => {
    render(<NativeModelManagementSection stageFilter="tts" settings={settings} update={mockUpdate}
      pair={{ source: settings.sourceLanguage, target: settings.targetLanguage }} />);
    const fold = document.querySelector('.models-group__fold-btn');
    if (fold) fireEvent.click(fold);
  };
  const shown = () => screen.queryAllByTestId(/^model-card-/).map((el) => el.getAttribute('data-testid')!.replace('model-card-', ''));
  // The unbadged cards fold under "N more"; view() opened the fold and it stays open across the switch.
  const flip = () => fireEvent.click(screen.getByTestId('tts-clone-only'));

  it('is off by default: every card listed, the cloning ones tagged, the best one Recommended', () => {
    view();
    expect(shown().sort()).toEqual(['tts-clone-b', 'tts-clone-new', 'tts-plain-a']);
    expect(screen.getByTestId('tts-clone-only')).not.toBeChecked();
    expect(screen.getByTestId('clones-tts-clone-b')).toHaveTextContent('Clones voices');
    expect(screen.getByTestId('clones-tts-clone-new')).toBeInTheDocument();
    expect(screen.queryByTestId('clones-tts-plain-a')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('model-card-tts-plain-a')).getByText('Recommended')).toBeInTheDocument();
  });

  it('on: only cloning cards, and the pick is made among them', () => {
    view();
    flip();
    expect(shown().sort()).toEqual(['tts-clone-b', 'tts-clone-new']);
    expect(within(screen.getByTestId('model-card-tts-clone-b')).getByText('Recommended')).toBeInTheDocument();
  });

  it('on, with no cloning card measured in the language: they are listed, unbadged', () => {
    bench.cloneMeasured = false;
    view();
    flip();
    expect(shown().sort()).toEqual(['tts-clone-b', 'tts-clone-new']);
    expect(screen.queryByText('Recommended')).not.toBeInTheDocument();
  });

  it('turning it on and off again keeps the chosen voice chosen', () => {
    const settings = { ...mockSettings, selections: { 'ja→en': { tts: { modelId: 'tts-plain-a' } } } };
    view(settings as typeof mockSettings);
    expect(screen.getByTestId('model-card-tts-plain-a')).toHaveClass('model-card--selected');
    flip();
    flip();
    expect(screen.getByTestId('model-card-tts-plain-a')).toHaveClass('model-card--selected');
    expect(shown().sort()).toEqual(['tts-clone-b', 'tts-clone-new', 'tts-plain-a']);
  });
});
