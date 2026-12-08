// The "Other side" choice under the mode switch on the session page (owner, 2026-12-08): shown for Both when the service
// offers face to face (or a stored "beside me" is refused), and the same setting as the Audio tab's one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

const f2f = vi.hoisted(() => ({ offered: true, refused: false }));
vi.mock('../MainPanel/useFaceToFace', () => ({ useFaceToFace: () => ({ offered: f2f.offered, active: false, refused: f2f.refused }) }));
vi.mock('./SessionSentence', () => ({ SessionSentence: () => <div data-testid="sentence" /> }));
vi.mock('./SessionFlow', () => ({ SessionFlow: () => <div data-testid="flow" /> }));
vi.mock('./LineUpCategory', () => ({ LineUpCategory: () => <div data-testid="lineup" /> }));
vi.mock('./DeviceCategories', () => ({ AudioCategory: () => <div data-testid="audio" /> }));

import { SessionAudioCategory } from './SessionAudioCategory';
import OtherSideChoice from '../FaceToFace/OtherSideChoice';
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

  it("picking Beside me changes the setting the Audio tab's choice shows", () => {
    render(<><div data-testid="page"><SessionAudioCategory locked={false} /></div><div data-testid="other-copy"><OtherSideChoice locked={false} /></div></>);
    fireEvent.click(within(within(screen.getByTestId('page')).getByRole('radiogroup', { name: 'Other side' })).getByRole('radio', { name: /Beside me/ }));
    expect(useAudioStore.getState().otherSide).toBe('beside');
    const copy = within(screen.getByTestId('other-copy')).getByRole('radio', { name: /Beside me/ });
    expect(copy).toBeChecked();
  });
});
