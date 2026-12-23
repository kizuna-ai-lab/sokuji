// Which of the saved keys a stage uses, beside its service's name (spec 2026-12-24 §5).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const rich = vi.hoisted(() => ({ on: false }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => true, isExtension: () => false,
}));
vi.mock('../../utils/supportsBaseSelect', () => ({ supportsBaseSelect: () => rich.on }));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED };
});
vi.mock('../Settings/sections/SpeechSection', () => ({ SpeechSection: () => <div /> }));
vi.mock('./LocalVoices', () => ({ LocalVoices: () => <div /> }));
vi.mock('../providers/ProviderOwnSettings', () => ({ ProviderEngine: () => <div />, ProviderOwnSettings: () => <div />, ProviderTurnDetectionControls: () => <div /> }));
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: true, getToken: async () => null }) }));
vi.mock('./notesReadiness', () => ({ useNotesReadiness: () => ({ state: 'unknown' }) }));
vi.mock('../../lib/notes/notesPricing', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/notes/notesPricing')>()), useNotesPricing: () => null }));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));

import type { KeyEntry } from '../../lib/keys/types';
import { PROVIDERS } from '../../providers/registry';
import { setVaultBackend } from '../../services/vault/backend';
import { memoryBackend } from '../../services/vault/memoryBackend';
import { loadVault, showRef } from '../../stores/keyStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useProviderStore } from '../../stores/providerStore';
import { LineUpCategory } from './LineUpCategory';

const key = (id: string, place: string, apiKey: string): KeyEntry => ({ id, place, values: { apiKey }, with: {} });
const chosen = (name: string) => {
  const select = screen.getByRole('combobox', { name }) as HTMLSelectElement;
  return select.selectedOptions[0].textContent;
};

beforeEach(async () => {
  rich.on = false;
  setVaultBackend(memoryBackend({ version: 1, migrated: {}, keys: [
    key('g1', 'gemini', 'AIzaFREE000000000000x7Kp'), key('g2', 'gemini', 'AIzaPAID000000000000Q2dF'), key('o1', 'openai', 'sk-pOPENAI00000000009mTb'),
  ] }));
  await loadVault();
  runsOn('local_inference');
  useProviderStore.setState({ entries: {}, readiness: {} });
  for (const id of ['gemini_text', 'openai_text']) await useProviderStore.getState().load(PROVIDERS.find((p) => p.id === id)!);
  showRef('gemini', 'g1');
  showRef('openai', 'o1');
  useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'gemini_text', speech: 'edge', summarisation: 'openai' }, stored: true });
});
afterEach(() => cleanup());

describe('the key a stage uses', () => {
  it("stands beside an own-key service's name, on the Notes card too, and follows the choice of another", () => {
    render(<LineUpCategory locked={false} />);
    expect(chosen('Translation')).toBe('Gemini Text Model · AIza…x7Kp');
    expect(chosen('Notes')).toBe('OpenAI Text Model · sk-p…9mTb');
    act(() => showRef('gemini', 'g2'));
    expect(chosen('Translation')).toBe('Gemini Text Model · AIza…Q2dF');
  });

  it('is not said of a local or online service, a hosted one, one without a key, or a service not chosen', () => {
    act(() => { showRef('gemini', ''); useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'gemini_text', speech: 'edge', summarisation: 'kizunaai_openai' } }); });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryAllByText(/…/).filter((el) => el.tagName === 'OPTION')).toEqual([]);
  });

  it('is drawn apart from the name where the list can draw it', () => {
    rich.on = true;
    render(<LineUpCategory locked={false} />);
    const select = screen.getByRole('combobox', { name: 'Translation' }) as HTMLSelectElement;
    expect(select.selectedOptions[0].querySelector('.key-mask')).toHaveTextContent('AIza…x7Kp');
  });
});
