import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key) }),
}));
vi.mock('../../components/Tooltip/Tooltip', () => ({ default: () => null }));

import type { SettingsProps } from '../../lib/provider/types';
import { GEMINI_TRANSCRIBE_DEFAULTS, type GeminiTranscribeSettings } from './settings';
import { GeminiTranscribeSettingsView } from './GeminiTranscribeSettings';

const props = (patch: Partial<SettingsProps<GeminiTranscribeSettings>> = {}): SettingsProps<GeminiTranscribeSettings> => ({
  settings: GEMINI_TRANSCRIBE_DEFAULTS,
  update: vi.fn(),
  models: [{ id: 'gemini-transcribe-live-1' }, { id: 'gemini-transcribe-live-2' }],
  ...patch,
});

describe('GeminiTranscribeSettingsView', () => {
  it('draws one model select showing the effective model, and writes the choice', () => {
    const update = vi.fn();
    render(<GeminiTranscribeSettingsView {...props({ update })} />);
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe('gemini-transcribe-live-1');
    fireEvent.change(select, { target: { value: 'gemini-transcribe-live-2' } });
    expect(update).toHaveBeenCalledWith({ model: 'gemini-transcribe-live-2' });
  });
});
