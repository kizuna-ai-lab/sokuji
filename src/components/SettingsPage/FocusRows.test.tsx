import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) },
}));
// The readings switch is a marker: its own tests cover it; these rows decide whether it is offered.
vi.mock('../Display/DisplaySettingsPopover', () => ({
  SurfaceReadingsRow: ({ surface, targets }: { surface: string; targets?: ReadonlySet<string> }) =>
    <div data-testid={`readings-${surface}`} data-readings={[...(targets ?? [])].join(',')} />,
}));

import { FocusRows } from './FocusRows';
import { useFocusViewStore } from '../../stores/focusViewStore';
import useSettingsStore from '../../stores/settingsStore';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';

const JA = new Set(['ja']) as never;
const main = () => useFocusViewStore.getState().conversation;
const caption = () => useFocusViewStore.getState().subtitle;

beforeEach(() => {
  useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation }, subtitle: { ...FOCUS_DEFAULTS.subtitle } });
  useSettingsStore.setState({ speakerDisplayMode: 'both', participantDisplayMode: 'both' } as never);
});
afterEach(() => cleanup());

// The Focus view's rows on the Display settings page (spec 2026-12-09, Settings): the table's fields, in its order.
describe("the Focus view's rows: the main window", () => {
  it("sets Focus's own side modes, not the ones Detailed and Compact share", async () => {
    render(<FocusRows surface="conversation" readingTargets={JA} />);
    const mine = screen.getByRole('group', { name: 'What my side shows' });
    fireEvent.click(within(mine).getByRole('button', { name: 'Translation only' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'What the other side shows' })).getByRole('button', { name: 'Original only' }));
    await waitFor(() => expect(main()).toMatchObject({ mine: 'translation', theirs: 'source' }));
    expect(useSettingsStore.getState().speakerDisplayMode).toBe('both');
  });

  it('offers four heads, the big side, the big size by 2, the small size by 5 %, and the big weight', async () => {
    render(<FocusRows surface="conversation" readingTargets={JA} />);
    const head = screen.getByRole('group', { name: 'Name and time' });
    expect(within(head).getAllByRole('button').map((b) => b.textContent)).toEqual(['One line', 'With avatar', 'Time only', 'Hidden']);
    expect(within(head).getByRole('button', { name: 'One line' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(head).getByRole('button', { name: 'Time only' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Big text shows' })).getByRole('button', { name: 'Original' }));
    fireEvent.click(screen.getByRole('button', { name: 'Larger big text' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Big text weight' })).getByRole('button', { name: 'Bold' }));
    await waitFor(() => expect(main()).toMatchObject({ header: 'time', emphasis: 'source', size: 24, weight: 700 }));
    const small = screen.getByLabelText('Small text size');
    expect(small).toHaveAttribute('min', '40');
    expect(small).toHaveAttribute('max', '100');
    expect(small).toHaveAttribute('step', '5');
  });

  it("stops the big size at its range's ends", () => {
    useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation, size: 64 } });
    render(<FocusRows surface="conversation" />);
    expect(screen.getByRole('button', { name: 'Larger big text' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Smaller big text' })).not.toBeDisabled();
  });

  it("draws the colour rows worded, dims what I said, and offers readings; caption mode's rows are not here", async () => {
    render(<FocusRows surface="conversation" readingTargets={JA} />);
    expect(screen.getByRole('button', { name: 'Follow theme' })).toBeInTheDocument();
    expect(screen.getAllByLabelText('Small text size')).toHaveLength(1);
    fireEvent.click(screen.getByRole('switch', { name: 'Dim what I said' }));
    await waitFor(() => expect(main().dimMine).toBe(true));
    expect(screen.getByTestId('readings-conversation')).toHaveAttribute('data-readings', 'ja');
    expect(screen.queryByRole('group', { name: 'Sentences shown' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Alignment' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Fade older sentences' })).toBeNull();
  });
});

describe("the Focus view's rows: caption mode", () => {
  it('adds lines, alignment and fading, its background and opacity, and has no head', async () => {
    render(<FocusRows surface="subtitle" />);
    expect(screen.queryByRole('group', { name: 'Name and time' })).toBeNull();
    const lines = screen.getByRole('group', { name: 'Sentences shown' });
    expect(within(lines).getAllByRole('button').map((b) => b.textContent)).toEqual(['1', '2', '3', '4']);
    fireEvent.click(within(lines).getByRole('button', { name: '3' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Alignment' })).getByRole('button', { name: 'Left' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Fade older sentences' }));
    await waitFor(() => expect(caption()).toMatchObject({ lines: 3, align: 'start', fadeOlder: false }));
    expect(screen.getByText('Display background')).toBeInTheDocument();
    expect(screen.getByText('Background opacity')).toBeInTheDocument();
    expect(main()).toEqual(FOCUS_DEFAULTS.conversation);
  });

  it('offers no readings switch without targets', () => {
    render(<FocusRows surface="subtitle" />);
    expect(screen.queryByTestId('readings-subtitle')).toBeNull();
  });
});
