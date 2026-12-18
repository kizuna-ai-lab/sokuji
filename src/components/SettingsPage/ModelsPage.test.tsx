// "Local models and storage" as the mock draws it (v18; the owner chose the mock, 2026-11-15): every model the
// "This device" service can use, downloaded or not, as the model library's cards (B-20: Download and Import side by
// side, In use, the progress, Delete); the helper models; the imported voices; a summary line with Clear all.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, waitFor } from '@testing-library/react';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) },
}));
const dict = vi.hoisted(() => ({ stored: true, deleteDictionary: vi.fn(async () => {}) }));
vi.mock('../../lib/reading/ja/readingModel', () => ({
  READING_MODEL_BYTES: 17_265_192,
  isReadingModelStored: async () => dict.stored,
  deleteReadingModel: dict.deleteDictionary,
}));
const voices = vi.hoisted(() => ({
  list: [] as Array<{ id: number; engine: 'supertonic-3'; name: string; jsonData: Blob; importedAt: number }>,
  deleteVoice: vi.fn(async (_id: number) => {}),
}));
vi.mock('../../lib/local-inference/voiceStorage', () => ({
  listVoices: async () => voices.list,
  deleteVoice: voices.deleteVoice,
}));
// The on-device engine row is the desktop's only (B-19).
const env = vi.hoisted(() => ({ electron: false }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => env.electron,
}));
// Whether the native engine is offered: the desktop build, with its provider registered.
const offered = vi.hoisted(() => ({ native: false }));
vi.mock('../../providers/registry', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../providers/registry')>();
  return { ...real, presentProviders: (...a: Parameters<typeof real.presentProviders>) => [...real.presentProviders(...a), ...(offered.native ? [{ id: 'local_native' } as never] : [])] };
});
vi.mock('./NativeModelsGroup', () => ({ NativeModelsGroup: () => <div data-testid="native-library" /> }));
vi.mock('../Settings/sections/EngineStatusLine', () => ({
  EngineStatusLine: ({ inline }: { inline?: boolean }) => <span data-testid="engine-status" data-inline={String(Boolean(inline))} />,
}));
vi.mock('../Settings/sections/ModelImportModal', () => ({
  ModelImportModal: ({ modelName }: { modelName: string }) => <div data-testid="import-modal">{modelName}</div>,
}));

import '../../locales';
import { ModelsPage } from './ModelsPage';
import { useModelStore } from '../../stores/modelStore';
import { useSmartTurnStore } from '../../stores/smartTurnStore';
import { useSegmentationStore } from '../../stores/segmentationStore';
import { LOCAL_INFERENCE_DEFAULTS } from '../../providers/localInference/settings';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';

const store = {
  downloadModel: vi.fn(async (_id: string) => {}),
  cancelDownload: vi.fn((_id: string) => {}),
  deleteModel: vi.fn(async (_id: string) => {}),
  deleteAllModels: vi.fn(async () => {}),
};
const turn = { download: vi.fn(async () => {}), remove: vi.fn(async () => {}), refresh: vi.fn(async () => {}) };
const punct = { download: vi.fn(async () => {}), cancel: vi.fn(), deleteModels: vi.fn(async () => {}), refresh: vi.fn(async () => {}) };
const engine = { refreshBundle: vi.fn(async () => {}), refreshBundleUsage: vi.fn(async () => {}), removeBundle: vi.fn(async () => {}) };

beforeEach(() => {
  for (const f of [...Object.values(store), ...Object.values(turn), ...Object.values(punct), ...Object.values(engine), dict.deleteDictionary, voices.deleteVoice]) f.mockClear();
  env.electron = false;
  offered.native = false;
  useLineUpStore.setState({ lineUp: null, stored: false } as never);
  useProviderStore.setState({ legs: ['speaker'] });
  useNativeModelStore.setState({ bundleStatus: 'ready', bundleVersion: '0.31.2', bundleUsage: 3_435_973_837, ...engine } as never);
  dict.stored = true;
  voices.list = [];
  useModelStore.setState({
    initialized: true, webgpuAvailable: false, deviceFeatures: [], storageUsedMb: 2867,
    modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded' },
    downloads: {}, downloadErrors: {},
    ...store,
  } as never);
  useSmartTurnStore.setState({ phase: 'ready', downloadedBytes: 0, error: null, ...turn } as never);
  useSegmentationStore.setState({ phase: 'missing', downloadedBytes: 0, error: null, ...punct } as never);
});
afterEach(() => cleanup());

const mount = (locked = false) =>
  render(<ModelsPage locked={locked} settings={LOCAL_INFERENCE_DEFAULTS} pair={{ source: 'ja', target: 'en' }} />);
const row = (name: string) => screen.getByText(name).closest('.model-row') as HTMLElement;
// A session model, as a library card (B-20).
const card = (name: string) => screen.getByText(name, { selector: '.model-card__name' }).closest('.model-card') as HTMLElement;

// The session models in three small groups, one per stage (owner 2026-11-15): each shows what is on disk and the
// recommended ones this computer can run; the rest, other languages' last, in "N more" at the group's end.
const stageGroup = (name: string) => screen.getByRole('group', { name });
const more = (name: string) => fireEvent.click(within(stageGroup(name)).getByRole('button', { name: /more/ }));

describe('Local models and storage — the session models', () => {
  it('splits the models this pair can use into recognition, translation and speech', () => {
    mount();
    const session = screen.getByRole('region', { name: /Models for the session/ });
    expect([...session.querySelectorAll('.models-stage__title')].map((t) => t.textContent)).toEqual(['Recognition', 'Translation', 'Speech']);
  });

  // B-20: an engine slot's "Browse library…" lands on its stage's group here.
  it("anchors each stage's group, where an engine slot's library opens", () => {
    mount();
    expect(document.getElementById('models-asr-section')).toBe(stageGroup('Recognition'));
    expect(document.getElementById('models-translation-section')).toBe(stageGroup('Translation'));
    expect(document.getElementById('models-tts-section')).toBe(stageGroup('Speech'));
  });

  it('shows what is on disk and the recommended ones it can run; the rest wait under "N more"', () => {
    mount();
    const asr = stageGroup('Recognition');
    expect(within(asr).getByText('SenseVoice Nano (int8)')).toBeInTheDocument();
    expect(within(asr).getByText('NeMo Parakeet TDT 0.6B (int8, 25 EU langs)')).toBeInTheDocument();
    expect(within(asr).queryByText('Moonshine Tiny EN (quantized)')).toBeNull();
    expect(within(asr).queryByText('Cohere Transcribe (WebGPU)')).toBeNull();
    more('Recognition');
    expect(within(asr).getByText('Moonshine Tiny EN (quantized)')).toBeInTheDocument();
    expect(within(asr).getByText('Cohere Transcribe (WebGPU)')).toBeInTheDocument();
  });

  it("puts the other languages' models last in the fold, under their own caption", () => {
    mount();
    expect(screen.queryByText('Opus-MT (en → de)')).toBeNull();
    more('Translation');
    const caption = within(stageGroup('Translation')).getByText(/Models for other languages/);
    const rows = [...stageGroup('Translation').querySelectorAll('.model-card__name')].map((n) => n.textContent);
    expect(rows).toContain('Opus-MT (en → de)');
    expect(caption.compareDocumentPosition(card('Opus-MT (en → de)')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the best one it can run when nothing on disk or recommended would be shown', () => {
    useModelStore.setState({ modelStatuses: {} } as never);
    mount();
    // Every recommended translation model needs WebGPU, which this computer lacks: one it can run stands in.
    expect(stageGroup('Translation').querySelectorAll('.models-stage__shown .model-card')).toHaveLength(1);
  });

  // B-20: the model library's card — its size, its languages, Recommended, and In use for what a session runs now.
  it('draws each model as a library card: size, languages, Recommended, and In use for what a session runs', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'opus-mt-ja-en': 'downloaded' } } as never);
    // Every stage on "This device", as the line-up stores it, and both sides translated.
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true } as never);
    useProviderStore.setState({ legs: ['speaker', 'participant'] });
    mount();
    const sense = card('SenseVoice Nano (int8)');
    expect(sense.querySelector('.model-card__size')?.textContent).toMatch(/^\d+\.\d (MB|GB)$/);
    expect(sense.querySelector('.model-card__languages')).not.toBeNull();
    // The models the session would run for this pair, both ways where both sides are translated: In use.
    expect(within(sense).getByText('Active')).toBeInTheDocument();
    expect(within(card('Opus-MT (en → ja)')).getByText('Active')).toBeInTheDocument();
    expect(card('SenseVoice Nano (int8)')).toHaveClass('model-card--selected');
    expect(within(card('NeMo Parakeet TDT 0.6B (int8, 25 EU langs)')).getByText('Recommended')).toBeInTheDocument();
    // The stage is the group's title; the cards carry no tag of their own.
    expect(stageGroup('Recognition').querySelector('.model-row__tag')).toBeNull();
  });

  // 窓の杜 screenshots: a direction no session runs had its models In use. In use follows the sides translated.
  it('marks In use only the direction a session runs: the forward pair for your side alone', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'opus-mt-ja-en': 'downloaded' } } as never);
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true } as never);
    mount();
    expect(within(card('Opus-MT (ja → en)')).getByText('Active')).toBeInTheDocument();
    expect(within(card('Opus-MT (en → ja)')).getByText('Downloaded')).toBeInTheDocument();
    expect(card('Opus-MT (en → ja)')).not.toHaveClass('model-card--selected');
  });

  it('marks In use only the other side’s direction where it alone is translated', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'opus-mt-ja-en': 'downloaded' } } as never);
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true } as never);
    useProviderStore.setState({ legs: ['participant'] });
    mount();
    expect(within(card('Opus-MT (en → ja)')).getByText('Active')).toBeInTheDocument();
    expect(within(card('Opus-MT (ja → en)')).getByText('Downloaded')).toBeInTheDocument();
  });

  // Spec 2026-12-12 per-side Translate §7.3: a side that only transcribes runs its recognition model alone.
  it("marks no translation model In use for a side that only transcribes", () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'opus-mt-ja-en': 'downloaded' } } as never);
    const lineUp = { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null };
    useLineUpStore.setState({ lineUp: { ...lineUp, transcriptionOnly: false, translateBySide: { speaker: false, participant: true } }, stored: true } as never);
    useProviderStore.setState({ legs: ['speaker', 'participant'] });
    mount();
    expect(within(card('Opus-MT (en → ja)')).getByText('Active')).toBeInTheDocument();
    expect(within(card('Opus-MT (ja → en)')).getByText('Downloaded')).toBeInTheDocument();
    // My side is still heard: its recognition model is in use.
    expect(within(card('SenseVoice Nano (int8)')).getByText('Active')).toBeInTheDocument();
  });

  it('warns of nothing on delete for a translation model only a side that only transcribes would use', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'opus-mt-ja-en': 'downloaded' } } as never);
    const lineUp = { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null };
    useLineUpStore.setState({ lineUp: { ...lineUp, transcriptionOnly: false, translateBySide: { speaker: false, participant: true } }, stored: true } as never);
    useProviderStore.setState({ legs: ['speaker', 'participant'] });
    mount();
    fireEvent.click(within(card('Opus-MT (ja → en)')).getByRole('button', { name: 'Delete: Opus-MT (ja → en)' }));
    expect(screen.getByRole('group', { name: 'Delete Opus-MT (ja → en)?' })).not.toHaveTextContent('sessions cannot start');
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete Opus-MT (ja → en)?' })).getByRole('button', { name: 'No' }));
    // The side that translates still warns.
    fireEvent.click(within(card('Opus-MT (en → ja)')).getByRole('button', { name: 'Delete: Opus-MT (en → ja)' }));
    expect(screen.getByRole('group', { name: 'Delete Opus-MT (en → ja)?' })).toHaveTextContent('sessions cannot start');
  });

  it('warns of nothing on delete for a model only a direction no session runs would use', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true } as never);
    mount();
    fireEvent.click(within(card('Opus-MT (en → ja)')).getByRole('button', { name: 'Delete: Opus-MT (en → ja)' }));
    expect(screen.getByRole('group', { name: 'Delete Opus-MT (en → ja)?' })).not.toHaveTextContent('sessions cannot start');
  });

  it('says Downloaded for a model on disk the session does not use', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-de': 'downloaded' } } as never);
    mount();
    expect(within(card('Opus-MT (en → de)')).getByText('Downloaded')).toBeInTheDocument();
    expect(card('Opus-MT (en → de)')).not.toHaveClass('model-card--selected');
  });

  it('offers Download and Import side by side for a model not on disk', () => {
    mount();
    const parakeet = card('NeMo Parakeet TDT 0.6B (int8, 25 EU langs)');
    const download = within(parakeet).getByRole('button', { name: 'Download: NeMo Parakeet TDT 0.6B (int8, 25 EU langs)' });
    const importer = within(parakeet).getByRole('button', { name: 'Import: NeMo Parakeet TDT 0.6B (int8, 25 EU langs)' });
    expect(download.parentElement).toBe(importer.parentElement);
    fireEvent.click(importer);
    expect(screen.getByTestId('import-modal')).toHaveTextContent('NeMo Parakeet TDT 0.6B (int8, 25 EU langs)');
  });

  it('downloads a model from its row, and cancels a download in progress', () => {
    useModelStore.setState({ downloads: { 'moonshine-tiny-ja-quant': { downloadedBytes: 1, totalBytes: 4, currentFile: 'a', percent: 25 } } } as never);
    mount();
    // A download in progress is shown without opening anything.
    const busy = card('Moonshine Tiny JA (quantized)');
    expect(busy.querySelector('.model-card__progress-percent')).toHaveTextContent('25%');
    fireEvent.click(within(busy).getByRole('button', { name: 'Cancel: Moonshine Tiny JA (quantized)' }));
    expect(store.cancelDownload).toHaveBeenCalledWith('moonshine-tiny-ja-quant');
    more('Recognition');
    fireEvent.click(within(card('Moonshine Tiny EN (quantized)')).getByRole('button', { name: /^Download/ }));
    expect(store.downloadModel).toHaveBeenCalledWith('moonshine-tiny-en-quant');
  });

  it('says what deleting the last model of a stage a session runs on this computer does', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true } as never);
    mount();
    fireEvent.click(within(card('SenseVoice Nano (int8)')).getByRole('button', { name: 'Delete: SenseVoice Nano (int8)' }));
    expect(screen.getByRole('group', { name: 'Delete SenseVoice Nano (int8)?' })).toHaveTextContent('sessions cannot start');
  });

  // Review (#728): a line-up on another service (Soniox here) uses none of these models.
  it('marks nothing In use, and warns of nothing on delete, when sessions run on another service', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'opus-mt-ja-en': 'downloaded' } } as never);
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true } as never);
    mount();
    expect(within(card('SenseVoice Nano (int8)')).getByText('Downloaded')).toBeInTheDocument();
    expect(card('SenseVoice Nano (int8)')).not.toHaveClass('model-card--selected');
    fireEvent.click(within(card('SenseVoice Nano (int8)')).getByRole('button', { name: 'Delete: SenseVoice Nano (int8)' }));
    expect(screen.getByRole('group', { name: 'Delete SenseVoice Nano (int8)?' })).not.toHaveTextContent('sessions cannot start');
  });

  it('deletes a downloaded model after asking', async () => {
    mount();
    fireEvent.click(within(card('Opus-MT (en → ja)')).getByRole('button', { name: 'Delete: Opus-MT (en → ja)' }));
    expect(store.deleteModel).not.toHaveBeenCalled();
    const ask = screen.getByRole('group', { name: 'Delete Opus-MT (en → ja)?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(store.deleteModel).toHaveBeenCalledWith('opus-mt-en-jap'));
  });

  it('says a download failed, and offers it again', () => {
    useModelStore.setState({ modelStatuses: { 'sensevoice-nano-int8': 'downloaded', 'opus-mt-en-jap': 'downloaded', 'moonshine-tiny-ja-quant': 'error' }, downloadErrors: { 'moonshine-tiny-ja-quant': 'network down' } } as never);
    mount();
    more('Recognition');
    const failed = card('Moonshine Tiny JA (quantized)');
    expect(within(failed).getByText('network down')).toBeInTheDocument();
    fireEvent.click(within(failed).getByRole('button', { name: 'Retry: Moonshine Tiny JA (quantized)' }));
    expect(store.downloadModel).toHaveBeenCalledWith('moonshine-tiny-ja-quant');
  });

  // The store has already put the failure on the card when its promise rejects; the page has nothing more to do
  // with it, and must not leave it as an unhandled rejection.
  it('leaves no unhandled rejection when a download fails', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      // A plain function: a mock keeps its own handler on the promise it returns, which would hide the rejection.
      const asked: string[] = [];
      const downloadModel = (id: string) => { asked.push(id); return Promise.reject(new TypeError('Failed to fetch')); };
      useModelStore.setState({ downloadModel } as never);
      mount();
      more('Recognition');
      fireEvent.click(within(card('Moonshine Tiny EN (quantized)')).getByRole('button', { name: /^Download/ }));
      expect(asked).toEqual(['moonshine-tiny-en-quant']);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('says a model this computer cannot run, and offers no download for it', () => {
    mount();
    more('Recognition');
    const gpu = card('Cohere Transcribe (WebGPU)');
    expect(within(gpu).getByText("This computer can't run it")).toBeInTheDocument();
    expect(within(gpu).queryByRole('button', { name: /^Download/ })).toBeNull();
    expect(within(gpu).queryByRole('button', { name: /^Import/ })).toBeNull();
  });

  it('takes no download or delete during a session', () => {
    mount(true);
    expect(within(card('NeMo Parakeet TDT 0.6B (int8, 25 EU langs)')).getByRole('button', { name: /^Download/ })).toBeDisabled();
    expect(within(card('NeMo Parakeet TDT 0.6B (int8, 25 EU langs)')).getByRole('button', { name: /^Import/ })).toBeDisabled();
    expect(within(card('SenseVoice Nano (int8)')).getByRole('button', { name: /^Delete/ })).toBeDisabled();
  });
});

describe('Local models and storage — the helper models', () => {
  it('manages Smart Turn here: Delete when it is on disk, Download when not', async () => {
    const first = mount();
    fireEvent.click(within(row('Smart Turn v3.2')).getByRole('button', { name: /^Delete/ }));
    fireEvent.click(within(row('Smart Turn v3.2')).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(turn.remove).toHaveBeenCalled());
    first.unmount();
    useSmartTurnStore.setState({ phase: 'missing' } as never);
    mount();
    fireEvent.click(within(row('Smart Turn v3.2')).getByRole('button', { name: /^Download/ }));
    expect(turn.download).toHaveBeenCalled();
  });

  it('downloads the three punctuation models together, as one row', () => {
    mount();
    const pack = screen.getByText(/Edge-Punct-Casing/).closest('.model-row') as HTMLElement;
    expect(within(pack).getByText('Sentences and punctuation')).toBeInTheDocument();
    fireEvent.click(within(pack).getByRole('button', { name: /^Download/ }));
    expect(punct.download).toHaveBeenCalled();
  });

  it('keeps the Japanese readings dictionary here: deleted from its row, downloaded from Display', async () => {
    const first = mount();
    const dictRow = await screen.findByText('Readings model (Japanese)');
    fireEvent.click(within(dictRow.closest('.model-row') as HTMLElement).getByRole('button', { name: /^Delete/ }));
    fireEvent.click(within(dictRow.closest('.model-row') as HTMLElement).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(dict.deleteDictionary).toHaveBeenCalled());
    first.unmount();
    dict.stored = false;
    mount();
    expect(await screen.findByText('Downloaded when Japanese readings are turned on in Display.')).toBeInTheDocument();
  });
});

describe('Local models and storage — imported voices and the summary', () => {
  it('lists the imported voices, each deleted from its row', async () => {
    voices.list = [{ id: 4, engine: 'supertonic-3', name: 'My voice 1', jsonData: new Blob(['x'.repeat(300_000)]), importedAt: Date.UTC(2026, 10, 2) }];
    mount();
    const voice = (await screen.findByText('My voice 1')).closest('.model-row') as HTMLElement;
    expect(within(voice).getByText('Voice')).toBeInTheDocument();
    fireEvent.click(within(voice).getByRole('button', { name: /^Delete/ }));
    fireEvent.click(within(voice).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(voices.deleteVoice).toHaveBeenCalledWith(4));
  });

  it('has no voices group without imported voices', async () => {
    mount();
    await screen.findByText('Readings model (Japanese)');
    expect(screen.queryByRole('region', { name: /Imported voices/ })).toBeNull();
  });

  it('counts what is downloaded and how much room it takes', async () => {
    mount();
    // SenseVoice, Opus-MT en→ja, Smart Turn, the dictionary.
    expect(await screen.findByText('4 downloaded, 2.8 GB in all')).toBeInTheDocument();
  });

  it('says so when nothing is downloaded, and offers no Clear all', async () => {
    useModelStore.setState({ modelStatuses: {}, storageUsedMb: 0 } as never);
    useSmartTurnStore.setState({ phase: 'missing' } as never);
    dict.stored = false;
    mount();
    expect(await screen.findByText('No models downloaded yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
  });

  it('lists what is on disk first, then what this computer can run, then what it cannot', () => {
    useModelStore.setState({ modelStatuses: { 'moonshine-tiny-ja-quant': 'downloaded' } } as never);
    mount();
    more('Recognition');
    const names = [...stageGroup('Recognition').querySelectorAll('.model-card__name')].map((n) => n.textContent);
    expect(names[0]).toBe('Moonshine Tiny JA (quantized)');
    expect(names.indexOf('SenseVoice Nano (int8)')).toBeLessThan(names.indexOf('Cohere Transcribe (WebGPU)'));
  });

  it('writes a size in the unit that reads best', () => {
    mount();
    more('Recognition');
    expect(within(card('Cohere Transcribe (WebGPU)')).getByText(/\d\.\d GB/)).toBeInTheDocument();
  });

  it('clears everything after asking, and tells the helper models\' own stores', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(store.deleteAllModels).toHaveBeenCalled());
    await waitFor(() => expect(punct.refresh).toHaveBeenCalled());
    expect(turn.refresh).toHaveBeenCalled();
  });

  // B-20: Import is on each card, beside its Download; no separate "import a model" link and list above.
  it('imports from the model\'s own card, with no separate import link', () => {
    mount();
    expect(screen.queryByRole('button', { name: 'Import a model from files' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Choose a model to import' })).toBeNull();
    more('Translation');
    fireEvent.click(within(card('Opus-MT (en → de)')).getByRole('button', { name: 'Import: Opus-MT (en → de)' }));
    expect(screen.getByTestId('import-modal')).toHaveTextContent('Opus-MT (en → de)');
  });
});

// PR review (#711): a row's buttons say which model they act on, so a screen reader's list of buttons is not a column of "Delete".
describe('Local models and storage — buttons named by their model', () => {
  it('names the model in each Download, Import, Delete and Cancel', () => {
    useModelStore.setState({ downloads: { 'moonshine-tiny-ja-quant': { downloadedBytes: 1, totalBytes: 4, currentFile: 'a', percent: 25 } } } as never);
    mount();
    expect(screen.getByRole('button', { name: 'Delete: SenseVoice Nano (int8)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download: NeMo Parakeet TDT 0.6B (int8, 25 EU langs)' })).toHaveTextContent('Download');
    expect(screen.getByRole('button', { name: 'Import: NeMo Parakeet TDT 0.6B (int8, 25 EU langs)' })).toHaveTextContent('Import');
    expect(screen.getByRole('button', { name: 'Cancel: Moonshine Tiny JA (quantized)' })).toBeInTheDocument();
  });
});

// B-19: the desktop engine earlier versions downloaded for on-device models takes several GB, and nothing else in
// the app can remove it now: Local models and storage lists it, with what it takes, and removes it after asking.
describe('Local models and storage — the on-device engine (B-19)', () => {
  const group = () => screen.queryByRole('region', { name: 'On-device engine' });

  it('on the desktop, shows the engine on disk, its version and what it takes', async () => {
    env.electron = true;
    mount();
    await waitFor(() => expect(group()).not.toBeNull());
    expect(within(group()!).getByText('Engine 0.31.2')).toBeInTheDocument();
    expect(group()).toHaveTextContent('3.2 GB on disk');
    // Read afresh when the page opens: whether it is there, and how much it takes.
    expect(engine.refreshBundle).toHaveBeenCalled();
    expect(engine.refreshBundleUsage).toHaveBeenCalled();
  });

  it('removes it after asking, saying how much that frees', async () => {
    env.electron = true;
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove: Engine 0.31.2' }));
    const ask = screen.getByRole('group', { name: 'Remove the on-device engine?' });
    expect(ask).toHaveTextContent('Frees 3.2 GB.');
    expect(engine.removeBundle).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: 'Yes' }));
    expect(engine.removeBundle).toHaveBeenCalledTimes(1);
  });

  it('keeps it when the answer is no', async () => {
    env.electron = true;
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove: Engine 0.31.2' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Remove the on-device engine?' })).getByRole('button', { name: 'No' }));
    expect(engine.removeBundle).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Remove the on-device engine?' })).toBeNull();
  });

  it('names it without a version when the version is not known', async () => {
    env.electron = true;
    useNativeModelStore.setState({ bundleVersion: null } as never);
    mount();
    await waitFor(() => expect(group()).not.toBeNull());
    expect(within(group()!).getByText('Engine')).toBeInTheDocument();
  });

  it('cannot be removed during a session, nor while an engine download is running', async () => {
    env.electron = true;
    mount(true);
    expect(await screen.findByRole('button', { name: 'Remove: Engine 0.31.2' })).toBeDisabled();
    cleanup();
    useNativeModelStore.setState({ bundleStatus: 'installing' } as never);
    mount();
    expect(await screen.findByRole('button', { name: 'Remove: Engine 0.31.2' })).toBeDisabled();
  });

  it('is not there on the web, where there is no engine', async () => {
    mount();
    await waitFor(() => expect(screen.getByRole('region', { name: /Helper models/ })).toBeInTheDocument());
    expect(group()).toBeNull();
    expect(engine.refreshBundle).not.toHaveBeenCalled();
  });

  it('is not there when nothing of the engine is on disk, or its size is not known yet', async () => {
    env.electron = true;
    useNativeModelStore.setState({ bundleUsage: 0 } as never);
    mount();
    await waitFor(() => expect(engine.refreshBundleUsage).toHaveBeenCalled());
    expect(group()).toBeNull();
    cleanup();
    useNativeModelStore.setState({ bundleUsage: null } as never);
    mount();
    expect(group()).toBeNull();
  });
});


// Two engines, two libraries (#578): the desktop with the native engine offered shows them under tabs.
describe('Local models and storage — the engines as tabs', () => {
  const tabs = () => screen.getAllByRole('tab');
  const desktopWithNative = () => { env.electron = true; offered.native = true; };

  it('shows no tabs in the extension or where the native engine is not offered', () => {
    mount();
    expect(screen.queryByRole('tablist')).toBeNull();
    cleanup();
    env.electron = true;
    mount();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByRole('region', { name: /Models for the session/ })).toBeTruthy();
  });

  it('puts the native engine first and opens on it', () => {
    desktopWithNative();
    mount();
    expect(tabs().map((t) => t.querySelector('.models-tabs__name')?.textContent)).toEqual(['Native engine', 'WASM/WebGPU engine']);
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('native-library')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Recognition' })).toBeNull();
  });

  it("labels each tab with what its library holds, so the other engine's models stay in sight", () => {
    desktopWithNative();
    useNativeModelStore.setState({ statuses: { a: 'ready', b: 'ready', c: 'absent' }, sizes: { a: 1_073_741_824, b: 1_073_741_824, c: 5 } } as never);
    mount();
    expect(tabs()[0].querySelector('.models-tabs__meta')?.textContent).toBe('2 downloaded, 2.0 GB');
    expect(tabs()[1].querySelector('.models-tabs__meta')?.textContent).toMatch(/^2 downloaded, /);
  });

  it('opens on the WASM/WebGPU engine where this computer has no native engine, unless a tab was already chosen', () => {
    desktopWithNative();
    useNativeModelStore.setState({ bundleStatus: 'unsupported' } as never);
    mount();
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tabs()[0]);
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
  });

  // Owner, 2026-11-28: under "Native engine", "None downloaded" read as the engine not downloaded; it is the models.
  it('says so when a library is empty, naming the models', () => {
    desktopWithNative();
    useNativeModelStore.setState({ statuses: {}, sizes: {} } as never);
    mount();
    expect(tabs()[0].querySelector('.models-tabs__meta')?.textContent).toBe('No models downloaded');
  });

  // Review on #888: with two engines on offer, "This device" alone no longer names the service that uses this library.
  // Owner, 2026-11-28: the engine's version, backend and device, at the end of the native engine's hint line.
  it("ends the native engine's hint with its status line: version, backend and device", () => {
    desktopWithNative();
    mount();
    const hint = screen.getByRole('region', { name: 'Native engine' }).querySelector('.models-group__hint')!;
    // The sentence, then the status line at its end (PR review: in that order).
    expect(hint.textContent?.trim()).toBe('Ships with the app and runs on this computer.');
    const status = within(hint as HTMLElement).getByTestId('engine-status');
    expect(status.dataset.inline).toBe('true');
    expect(hint.lastElementChild).toBe(status);
    expect(hint.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(hint.firstChild?.textContent).toContain('Ships with the app');
  });

  // Owner, 2026-12-09: where the native engine is offered the WASM/WebGPU engine is no longer updated; its library's
  // hint says so and where to switch, on a computer the native engine runs on.
  it("says in the WASM/WebGPU library's hint that it is no longer updated, and where to switch", () => {
    desktopWithNative();
    mount();
    fireEvent.click(tabs()[1]);
    const hint = screen.getByRole('region', { name: 'WASM/WebGPU engine' }).querySelector('.models-group__hint')!;
    expect(hint.querySelector('.models-group__retiring')).toHaveTextContent('No longer updated. Switch to This device (Native) in Session and audio.');
    expect(hint.textContent).toMatch(/^Runs in the app’s own window/);
  });

  it('says nothing of it where this computer has no native engine, or where the native engine is not offered', () => {
    desktopWithNative();
    useNativeModelStore.setState({ bundleStatus: 'unsupported' } as never);
    mount();
    expect(screen.getByRole('region', { name: 'WASM/WebGPU engine' })).toBeTruthy();
    expect(screen.queryByText(/No longer updated/)).toBeNull();
    cleanup();
    useNativeModelStore.setState({ bundleStatus: 'ready' } as never);
    env.electron = true;
    offered.native = false;
    mount();
    expect(screen.queryByText(/No longer updated/)).toBeNull();
  });

  it('names the service that uses the WASM/WebGPU library by its full name', () => {
    desktopWithNative();
    mount();
    fireEvent.click(tabs()[1]);
    expect(screen.getByText(/Stages set to “This device \(WASM\/WebGPU\)” in/)).toBeTruthy();
  });

  it('switches to the WASM/WebGPU library without touching the line-up, and keeps the helper models on both', () => {
    desktopWithNative();
    const before = JSON.stringify(useLineUpStore.getState());
    mount();
    expect(screen.getByRole('region', { name: 'Helper models' })).toBeTruthy();
    fireEvent.click(tabs()[1]);
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('native-library')).toBeNull();
    expect(screen.getByRole('group', { name: 'Recognition' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Helper models' })).toBeTruthy();
    expect(JSON.stringify(useLineUpStore.getState())).toBe(before);
  });

  it('jumps to the helper models from the page head', () => {
    desktopWithNative();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Helper models' }));
    expect(scroll).toHaveBeenCalled();
    expect((scroll.mock.instances[0] as HTMLElement).id).toBe('models-helpers-section');
  });

  it("opens the engine a navigation target belongs to", async () => {
    desktopWithNative();
    const { useSettingsStore } = await import('../../stores/settingsStore');
    mount();
    useSettingsStore.setState({ settingsNavigationTarget: 'models-asr' } as never);
    await waitFor(() => expect(tabs()[1].getAttribute('aria-selected')).toBe('true'));
    useSettingsStore.setState({ settingsNavigationTarget: 'native-models-asr' } as never);
    await waitFor(() => expect(tabs()[0].getAttribute('aria-selected')).toBe('true'));
    // The native engine's card is at the top of the native tab.
    useSettingsStore.setState({ settingsNavigationTarget: 'models-translation' } as never);
    await waitFor(() => expect(tabs()[1].getAttribute('aria-selected')).toBe('true'));
    useSettingsStore.setState({ settingsNavigationTarget: 'native-engine' } as never);
    await waitFor(() => expect(tabs()[0].getAttribute('aria-selected')).toBe('true'));
    useSettingsStore.setState({ settingsNavigationTarget: null } as never);
  });

  // Review on #888: where this computer has no native engine, the page fell back to WASM/WebGPU even when it was opened
  // on purpose for the native library, which then had no anchor to land on.
  // Review on #888: the page's one summary counts the native models, so "Clear all" (asked as "Delete all models?") must
  // delete them too; before, they stayed on disk and in the count.
  it('clears the native models with the rest, every quant of each', async () => {
    desktopWithNative();
    const deleteModel = vi.fn(async () => {});
    useNativeModelStore.setState({ statuses: { a: 'ready', b: 'ready', c: 'absent' }, sizes: { a: 1, b: 1 }, statusRepos: { a: 'org/a-gguf/a-Q8_0.gguf' }, deleteModel } as never);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(store.deleteAllModels).toHaveBeenCalled());
    await waitFor(() => expect(deleteModel).toHaveBeenCalledTimes(2));
    // No quant named: a speech card shares its repo, and naming one would leave its other quants on disk.
    expect(deleteModel).toHaveBeenCalledWith('a');
    expect(deleteModel).toHaveBeenCalledWith('b');
  });

  it('opens the native library when asked for it, even where this computer has no native engine', async () => {
    desktopWithNative();
    const { useSettingsStore } = await import('../../stores/settingsStore');
    useNativeModelStore.setState({ bundleStatus: 'unsupported' } as never);
    useSettingsStore.setState({ settingsNavigationTarget: 'native-models-asr' } as never);
    try {
      mount();
      expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    } finally {
      useSettingsStore.setState({ settingsNavigationTarget: null } as never);
    }
  });
});
