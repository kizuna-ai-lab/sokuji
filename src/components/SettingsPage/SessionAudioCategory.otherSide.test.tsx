// The "Other side" choice under the mode switch on the session page (owner, 2026-12-08): shown for Both when the service
// offers face to face (or a stored "beside me" is refused), and the same setting as the Audio tab's one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

const f2f = vi.hoisted(() => ({ offered: true, refused: false }));
vi.mock('../MainPanel/useFaceToFace', () => ({ useFaceToFace: () => ({ offered: f2f.offered, active: false, refused: f2f.refused }) }));
vi.mock('./SessionSentence', () => ({ SessionSentence: () => <div data-testid="sentence" /> }));
vi.mock('./SessionFlow', () => ({ SessionFlow: () => <div data-testid="flow" /> }));
vi.mock('./LineUpCategory', () => ({ LineUpCategory: () => <div data-testid="lineup" /> }));
// The Audio tab is the real section that holds the other copy of the choice, the "Other's audio" one.
vi.mock('./DeviceCategories', async () => {
  const { default: SystemAudioSection } = await import('../Settings/sections/SystemAudioSection');
  return { AudioCategory: ({ locked }: { locked: boolean }) => <SystemAudioSection isSessionActive={locked} isLocked={false} /> };
});
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
vi.mock('../../services/ServiceFactory', () => ({ ServiceFactory: { isElectron: () => false, getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) } }));

import { SessionAudioCategory } from './SessionAudioCategory';
import useAudioStore from '../../stores/audioStore';
import { useSettingsStore } from '../../stores/settingsStore';

beforeEach(() => {
  f2f.offered = true; f2f.refused = false;
  useAudioStore.setState({ mode: 'both', otherSide: 'meeting' });
  useSettingsStore.setState({ settingsNavigationTarget: null });
});
afterEach(cleanup);

const choice = () => screen.queryByRole('radiogroup', { name: 'Other side' });

describe('the Other side choice on the session page', () => {
  it('shows under the mode switch and above the sentence for Both with face to face offered', () => {
    render(<SessionAudioCategory locked={false} />);
    const modes = screen.getByRole('group', { name: 'Translation mode' });
    const other = choice()!;
    expect(other).toBeTruthy();
    const sentence = screen.getByTestId('sentence');
    expect(modes.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(other.compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sentence.compareDocumentPosition(screen.getByTestId('flow')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each(['speaker', 'participant'] as const)('is not shown for %s', (mode) => {
    useAudioStore.setState({ mode });
    render(<SessionAudioCategory locked={false} />);
    expect(choice()).toBeNull();
  });

  it('is not shown when face to face is not offered', () => {
    f2f.offered = false;
    render(<SessionAudioCategory locked={false} />);
    expect(choice()).toBeNull();
  });

  it('is shown when a stored "beside me" is refused', () => {
    f2f.offered = false; f2f.refused = true;
    render(<SessionAudioCategory locked={false} />);
    expect(choice()).not.toBeNull();
  });

  it('is locked during a session', () => {
    render(<SessionAudioCategory locked />);
    for (const r of within(choice()!).getAllByRole('radio')) expect(r).toBeDisabled();
  });

  const beside = (scope: HTMLElement) => within(within(scope).getByRole('radiogroup', { name: 'Other side' })).getByRole('radio', { name: /Beside me/ });
  const meeting = (scope: HTMLElement) => within(within(scope).getByRole('radiogroup', { name: 'Other side' })).getByRole('radio', { name: /In a meeting|meeting/i });

  // The page top and the Audio tab's section are the same setting: the choice at the top is not shown on the Audio
  // tab at the same moment, so each is read after the other was used.
  it("picking Beside me at the top is what the Audio tab's own choice shows, and the other way round", () => {
    render(<SessionAudioCategory locked={false} />);
    const top = () => document.querySelector<HTMLElement>('.session-other-side')!;
    fireEvent.click(beside(top()));
    expect(useAudioStore.getState().otherSide).toBe('beside');
    fireEvent.click(screen.getByRole('tab', { name: 'Audio' }));
    const panel = screen.getByRole('tabpanel');
    // The Audio tab's copy, drawn by its own section, shows the choice made at the top.
    expect(beside(panel)).toBeChecked();
    // And a pick there is the page top's.
    fireEvent.click(meeting(panel));
    expect(useAudioStore.getState().otherSide).toBe('meeting');
    expect(beside(top())).not.toBeChecked();
    expect(meeting(top())).toBeChecked();
  });
});
