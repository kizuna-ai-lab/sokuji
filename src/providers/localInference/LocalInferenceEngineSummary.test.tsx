import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// The stored line-up: none unless a test sets one, so local models resolve as today.
const mockStored = vi.hoisted(() => ({ value: null as null | { translation: 'bing' | 'local' | null; speech: 'edge' | 'local' | null } }));
// Each side's Translate: both on unless a test turns one off.
const mockSides = vi.hoisted(() => ({ speaker: true, participant: true }));
vi.mock('../../stores/lineUpStore', () => ({
  useStoredLocalStages: () => mockStored.value, storedLocalStages: () => mockStored.value,
  useTranslateSide: (side: 'speaker' | 'participant') => mockSides[side],
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, def?: any, opts?: any) => {
      const str = typeof def === 'string' ? def : _k;
      const o = typeof def === 'object' && def !== null ? def : opts;
      return str.replace(/\{\{(\w+)\}\}/g, (_m: string, n: string) => String(o?.[n] ?? ''));
    },
  }),
}));

const mockResolve = vi.fn();
vi.mock('../../stores/modelStore', () => ({
  useModelStore: Object.assign(
    (select: (s: { deviceFeatures: string[]; modelStatuses: Record<string, string> }) => unknown) =>
      select({ deviceFeatures: [], modelStatuses: {} }),
    { getState: () => ({ resolve: mockResolve }) },
  ),
}));

const mockEstimate = vi.fn((_ids: (string | undefined | null)[], _deviceFeatures: string[]) => ({ vramMb: 0, ramMb: 0 }));
const MANIFEST: Record<string, { name: string; shortName?: string; isCloudModel?: boolean }> = {
  'local-tts': { name: 'Local Voice' },
  'asr-model': { name: 'Asr Model' },
  'old-asr': { name: 'Old Asr' },
  'cloud-tts': { name: 'Cloud Voice', isCloudModel: true },
};
vi.mock('../../lib/local-inference/modelManifest', () => ({
  getManifestEntry: (id: string) => MANIFEST[id],
  estimateModelMemoryByDevice: (ids: (string | undefined | null)[], deviceFeatures: string[]) => mockEstimate(ids, deviceFeatures),
}));

import { LocalInferenceEngineSummary } from './LocalInferenceEngineSummary';
import { LOCAL_INFERENCE_DEFAULTS } from './settings';

const noNotes = { notes: [], prunes: [] };

beforeEach(() => {
  mockStored.value = null;
  mockSides.speaker = true;
  mockSides.participant = true;
  mockResolve.mockReset();
  mockEstimate.mockReset();
  mockEstimate.mockReturnValue({ vramMb: 0, ramMb: 0 });
});

describe('LocalInferenceEngineSummary', () => {
  it('declares the tour anchor on its wrapper', () => {
    mockResolve.mockReturnValue({ asr: null, translation: null, tts: null, ...noNotes });
    const { container } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />,
    );
    const wrapper = container.querySelector('.local-inference-info');
    expect(wrapper?.getAttribute('data-tour')).toBe('engine-chips');
  });

  it('shows three chips for the speaker leg alone (ja→en)', () => {
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? { asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'asr-model' }, ...noNotes }
        : { asr: null, translation: null, tts: null, ...noNotes },
    );
    const { container } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />,
    );
    expect(container.querySelectorAll('.model-chip')).toHaveLength(3);
  });

  it('shows no chip for a stage another provider serves: nothing of this machine runs for it, and nothing is missing', () => {
    mockResolve.mockReturnValue({ asr: null, translation: null, tts: { modelId: 'local-tts' }, ...noNotes });
    mockStored.value = { translation: null, speech: 'local' };
    const voiceOnly = render(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />);
    expect([...voiceOnly.container.querySelectorAll('.model-chip-label')].map((e) => e.textContent)).toEqual(['TTS']);
    expect(voiceOnly.container.querySelector('.model-warn')).toBeNull();
    voiceOnly.unmount();

    mockResolve.mockReturnValue({ asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: null, ...noNotes });
    mockStored.value = { translation: 'local', speech: null };
    const textOnly = render(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />);
    expect([...textOnly.container.querySelectorAll('.model-chip-label')].map((e) => e.textContent)).toEqual(['ASR', 'MT']);
    expect(textOnly.container.querySelector('.model-warn')).toBeNull();
  });

  it('shows two chips for the participant leg alone (en→ja, no TTS)', () => {
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'en' && tgt === 'ja'
        ? { asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'asr-model' }, ...noNotes }
        : { asr: null, translation: null, tts: null, ...noNotes },
    );
    const { container } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['participant']} openSlot={vi.fn()} />,
    );
    expect(container.querySelectorAll('.model-chip')).toHaveLength(2);
  });

  // Spec 2026-12-12 per-side Translate §7.3: a side that only transcribes runs its recognition model alone.
  it('shows only the ASR chip, and counts only its model, for a side that only transcribes', () => {
    mockResolve.mockReturnValue({ asr: { modelId: 'asr-model' }, translation: { modelId: 'mt-model' }, tts: { modelId: 'local-tts' }, ...noNotes });
    mockSides.speaker = false;
    const { container } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={vi.fn()} participantSpeaks />,
    );
    const groups = [...container.querySelectorAll('.model-inline-group')].map((g) => [...g.querySelectorAll('.model-chip-label')].map((e) => e.textContent));
    expect(groups).toEqual([['ASR'], ['ASR', 'MT', 'TTS']]);
    expect(mockEstimate.mock.calls[mockEstimate.mock.calls.length - 1][0]).toEqual(['asr-model', 'asr-model', 'mt-model', 'local-tts']);
  });

  it('shows two labelled groups (Me / Other) when both legs run', () => {
    mockResolve.mockReturnValue({ asr: null, translation: null, tts: null, ...noNotes });
    render(
      <LocalInferenceEngineSummary
        settings={LOCAL_INFERENCE_DEFAULTS}
        update={vi.fn()}
        legs={['speaker', 'participant']}
        openSlot={vi.fn()}
      />,
    );
    expect(screen.getByText('Me')).toBeInTheDocument();
    expect(screen.getByText('Other')).toBeInTheDocument();
  });

  it('shows a resolved stage as its short name with model-ok, and a missing stage as None with model-warn', () => {
    mockResolve.mockReturnValue({ asr: { modelId: 'asr-model' }, translation: null, tts: null, ...noNotes });
    const { container } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />,
    );
    const values = container.querySelectorAll('.model-chip-value');
    expect(values[0].textContent).toBe('Asr Model');
    expect(values[0].className).toContain('model-ok');
    expect(values[1].textContent).toBe('None');
    expect(values[1].className).toContain('model-warn');
  });

  it('clicking a chip calls openSlot with its own direction and stage', () => {
    const openSlot = vi.fn();
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? { asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'asr-model' }, ...noNotes }
        : { asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'asr-model' }, ...noNotes },
    );
    const { container, rerender } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={openSlot} />,
    );
    const chips = container.querySelectorAll('.model-chip');
    fireEvent.click(chips[0]);
    expect(openSlot).toHaveBeenCalledWith({ dir: 'ja→en', stage: 'asr' });

    rerender(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['participant']} openSlot={openSlot} />,
    );
    const participantChips = container.querySelectorAll('.model-chip');
    fireEvent.click(participantChips[0]);
    expect(openSlot).toHaveBeenCalledWith({ dir: 'en→ja', stage: 'asr' });
  });

  it('shows the estimated memory, counting the participant direction only when it runs, and skipping a cloud TTS model', () => {
    mockResolve.mockReturnValue({ asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'cloud-tts' }, ...noNotes });
    mockEstimate.mockReturnValue({ vramMb: 1536, ramMb: 300 });
    const { rerender } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />,
    );
    expect(screen.getByText('VRAM ~1.5 GB')).toBeInTheDocument();
    expect(screen.getByText('RAM ~300 MB')).toBeInTheDocument();
    expect(mockEstimate).toHaveBeenLastCalledWith(['asr-model', 'asr-model', undefined], []);

    rerender(
      <LocalInferenceEngineSummary
        settings={LOCAL_INFERENCE_DEFAULTS}
        update={vi.fn()}
        legs={['speaker', 'participant']}
        openSlot={vi.fn()}
      />,
    );
    expect(mockEstimate).toHaveBeenLastCalledWith(['asr-model', 'asr-model', undefined, 'asr-model', 'asr-model'], []);
  });

  it('names the stale model in the resolution notes line; Review opens its slot, Switch to Auto clears it', () => {
    const update = vi.fn();
    const openSlot = vi.fn();
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? {
            asr: { modelId: 'asr-model' }, translation: null, tts: null,
            notes: [{ direction: 'ja→en', stage: 'asr', from: 'old-asr', to: 'asr-model', reason: 'not-downloaded' }],
            prunes: [],
          }
        : { asr: null, translation: null, tts: null, ...noNotes },
    );
    render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={update} legs={['speaker']} openSlot={openSlot} />,
    );
    const notes = screen.getByTestId('language-resolution-notes');
    expect(notes.textContent).toContain('Old Asr');

    fireEvent.click(screen.getByTestId('resolution-notes-review'));
    expect(openSlot).toHaveBeenCalledWith({ dir: 'ja→en', stage: 'asr' });

    fireEvent.click(screen.getByTestId('resolution-notes-use-auto'));
    expect(update).toHaveBeenCalledWith({
      selections: { 'ja→en': { asr: { modelId: '' }, translation: { modelId: '' }, tts: { modelId: '' } } },
    });
  });

  // Per-side Translate: a side that only transcribes runs no translation or voice, so no fallback is in use there.
  it('names no fallback of a translation a side that only transcribes does not run, and keeps its recognition notes', () => {
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? {
            asr: { modelId: 'asr-model' }, translation: { modelId: 'mt-model' }, tts: null,
            notes: [{ direction: 'ja→en', stage: 'translation', from: 'old-mt', to: 'mt-model', reason: 'not-downloaded' }],
            prunes: [],
          }
        : { asr: { modelId: 'asr-model' }, translation: null, tts: null, notes: [], prunes: [] },
    );
    mockSides.speaker = false;
    const { rerender } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={vi.fn()} />,
    );
    expect(screen.queryByTestId('language-resolution-notes')).toBeNull();
    // Translate back on: the note is shown again.
    mockSides.speaker = true;
    rerender(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={vi.fn()} />);
    expect(screen.getByTestId('language-resolution-notes').textContent).toContain('old-mt');
  });

  it('keeps the recognition fallback of a side that only transcribes', () => {
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? {
            asr: { modelId: 'asr-model' }, translation: null, tts: null,
            notes: [{ direction: 'ja→en', stage: 'asr', from: 'old-asr', to: 'asr-model', reason: 'not-downloaded' }],
            prunes: [],
          }
        : { asr: { modelId: 'asr-model' }, translation: null, tts: null, notes: [], prunes: [] },
    );
    mockSides.speaker = false;
    render(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={vi.fn()} />);
    expect(screen.getByTestId('language-resolution-notes').textContent).toContain('Old Asr');
  });

  it('excludes a no-candidate note from the resolution notes line', () => {
    mockResolve.mockReturnValue({
      asr: null, translation: null, tts: null,
      notes: [{ direction: 'ja→en', stage: 'asr', from: null, to: null, reason: 'no-candidate' }],
      prunes: [],
    });
    render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />,
    );
    expect(screen.queryByTestId('language-resolution-notes')).not.toBeInTheDocument();
  });

  it('a note for the reverse direction shows only with the participant leg', () => {
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? { asr: { modelId: 'asr-model' }, translation: null, tts: null, ...noNotes }
        : {
            asr: null, translation: null, tts: null,
            notes: [{ direction: 'en→ja', stage: 'asr', from: 'old-asr', to: 'asr-model', reason: 'not-downloaded' }],
            prunes: [],
          },
    );
    const { rerender } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={vi.fn()} />,
    );
    expect(screen.queryByTestId('language-resolution-notes')).not.toBeInTheDocument();

    rerender(
      <LocalInferenceEngineSummary
        settings={LOCAL_INFERENCE_DEFAULTS}
        update={vi.fn()}
        legs={['speaker', 'participant']}
        openSlot={vi.fn()}
      />,
    );
    expect(screen.getByTestId('language-resolution-notes')).toBeInTheDocument();
  });

  it('disabled leaves the chips clickable (they navigate) and disables Switch to Auto', () => {
    const openSlot = vi.fn();
    mockResolve.mockImplementation((src: string, tgt: string) =>
      src === 'ja' && tgt === 'en'
        ? {
            asr: { modelId: 'asr-model' }, translation: null, tts: null,
            notes: [{ direction: 'ja→en', stage: 'asr', from: 'old-asr', to: 'asr-model', reason: 'not-downloaded' }],
            prunes: [],
          }
        : { asr: null, translation: null, tts: null, ...noNotes },
    );
    const { container } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker']} openSlot={openSlot} disabled />,
    );
    const chips = container.querySelectorAll('.model-chip');
    fireEvent.click(chips[0]);
    expect(openSlot).toHaveBeenCalledWith({ dir: 'ja→en', stage: 'asr' });
    expect(screen.getByTestId('resolution-notes-use-auto')).toBeDisabled();
  });

  it("adds the other side's TTS chip while that leg speaks, and counts its model unless it is a cloud voice (#619)", () => {
    mockResolve.mockImplementation((src: string) =>
      src === 'ja'
        ? { asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'cloud-tts' }, ...noNotes }
        : { asr: { modelId: 'asr-model' }, translation: { modelId: 'asr-model' }, tts: { modelId: 'local-tts' }, ...noNotes },
    );
    const openSlot = vi.fn();
    const { container, rerender } = render(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={openSlot} />,
    );
    expect(container.querySelectorAll('.model-chip')).toHaveLength(5);
    expect(mockEstimate).toHaveBeenLastCalledWith(['asr-model', 'asr-model', undefined, 'asr-model', 'asr-model'], []);

    rerender(
      <LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={openSlot} participantSpeaks />,
    );
    expect(container.querySelectorAll('.model-chip')).toHaveLength(6);
    expect(screen.getByText('Local Voice')).toBeInTheDocument();
    expect(mockEstimate).toHaveBeenLastCalledWith(['asr-model', 'asr-model', undefined, 'asr-model', 'asr-model', 'local-tts'], []);
    fireEvent.click(screen.getByText('Local Voice'));
    expect(openSlot).toHaveBeenCalledWith({ dir: 'en→ja', stage: 'tts' });
  });

  it("shows the other side's TTS as None in the warning colour when nothing speaks my language", () => {
    mockResolve.mockImplementation((src: string) =>
      src === 'ja'
        ? { asr: { modelId: 'asr-model' }, translation: null, tts: null, ...noNotes }
        : { asr: { modelId: 'asr-model' }, translation: null, tts: null, ...noNotes },
    );
    const { container } = render(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['participant']} openSlot={vi.fn()} participantSpeaks />);
    const chips = container.querySelectorAll('.model-chip');
    expect(chips).toHaveLength(3);
    expect(chips[2].querySelector('.model-chip-value')).toHaveClass('model-warn');
  });

  it("leaves a note about the other side's TTS out while that leg does not speak", () => {
    mockResolve.mockImplementation((src: string) =>
      src === 'ja'
        ? { asr: { modelId: 'asr-model' }, translation: null, tts: null, ...noNotes }
        : { asr: null, translation: null, tts: null, notes: [{ direction: 'en→ja', stage: 'tts', from: 'old-asr', to: 'asr-model', reason: 'not-downloaded' }], prunes: [] },
    );
    const { rerender } = render(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={vi.fn()} />);
    expect(screen.queryByTestId('language-resolution-notes')).not.toBeInTheDocument();
    rerender(<LocalInferenceEngineSummary settings={LOCAL_INFERENCE_DEFAULTS} update={vi.fn()} legs={['speaker', 'participant']} openSlot={vi.fn()} participantSpeaks />);
    expect(screen.getByTestId('language-resolution-notes')).toBeInTheDocument();
  });
});
