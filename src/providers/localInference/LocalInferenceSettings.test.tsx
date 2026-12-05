import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// The stored line-up: none here, so local models resolve as today.
vi.mock('../../stores/lineUpStore', () => ({ useStoredLocalStages: () => null, storedLocalStages: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, fb?: string) => fb ?? _k }),
}));

const mockResolve = vi.fn();
vi.mock('../../stores/modelStore', () => ({
  useModelStore: { getState: () => ({ resolve: mockResolve }) },
  useModelStatuses: () => ({}),
}));

let mockAsrEntry: { type?: string; asrWorkerType?: string } | undefined;
vi.mock('../../lib/local-inference/modelManifest', () => ({
  getManifestEntry: (id: string) => (id === 'asr-model' ? mockAsrEntry : undefined),
}));

import { LocalInferenceSettingsView } from './LocalInferenceSettings';
import { LOCAL_INFERENCE_DEFAULTS } from './settings';

const pair = { source: 'ja', target: 'en' };

beforeEach(() => {
  mockResolve.mockReset();
  mockAsrEntry = { type: 'asr', asrWorkerType: 'whisper-webgpu' };
  mockResolve.mockImplementation(() => ({
    asr: { modelId: 'asr-model' },
    translation: null,
    tts: null,
  }));
});

describe('LocalInferenceSettingsView', () => {
  it('renders the prompt control and no speed slider', () => {
    render(<LocalInferenceSettingsView settings={LOCAL_INFERENCE_DEFAULTS} update={() => {}} pair={pair} />);
    expect(screen.queryByLabelText('Speech Speed')).toBeNull();
    expect(screen.getByText('Translation Prompt')).toBeTruthy();
  });

  // The VAD knobs are the provider's `TurnDetection` now, drawn by the
  // Provider tab as their own block (LocalInferenceTurnDetection.test.tsx
  // pins their rules) — never twice.
  it('no longer draws the VAD knobs, even for an ASR that takes all five', () => {
    const { container } = render(<LocalInferenceSettingsView settings={LOCAL_INFERENCE_DEFAULTS} update={() => {}} pair={pair} />);
    expect(screen.queryByText('VAD Settings')).toBeNull();
    expect(screen.queryByText('Min Silence Duration')).toBeNull();
    // The speech speed is the shared playback speed: no slider is left.
    expect(container.querySelectorAll('input[type="range"]')).toHaveLength(0);
  });

});
