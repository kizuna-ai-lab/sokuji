import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import SubtitleBar from './SubtitleBar';

// i18n: return the default string passed to t(key, default).
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, d?: string) => d ?? _k }),
}));

// The fullscreen flag + setter come from settingsStore.
const setSubtitleFullscreen = vi.fn(async () => {});
let fullscreenValue = false;
vi.mock('../../stores/settingsStore', () => ({
  __esModule: true,
  default: { getState: () => ({}) },
  useSubtitleFullscreen: () => fullscreenValue,
  useSetSubtitleFullscreen: () => setSubtitleFullscreen,
}));

// subtitleStore: provide the settings object + the action hooks SubtitleBar uses.
const modes = vi.hoisted(() => ({ speaker: 'both', participant: 'both' }));
vi.mock('../../stores/subtitleStore', () => ({
  useSubtitleSettings: () => ({
    fontSize: 24, compactMode: false, positionLocked: false, alwaysOnTop: false,
  }),
  useSetSubtitleFontSize: () => vi.fn(),
  useSetSubtitleCompactMode: () => vi.fn(),
  useToggleSubtitleAlwaysOnTop: () => vi.fn(),
  useToggleSubtitlePositionLocked: () => vi.fn(),
  useSubtitleSpeakerDisplayMode: () => modes.speaker,
  useSubtitleParticipantDisplayMode: () => modes.participant,
  useSetSubtitleSpeakerDisplayMode: () => vi.fn(),
  useSetSubtitleParticipantDisplayMode: () => vi.fn(),
  FONT_SIZE_MIN: 12,
  FONT_SIZE_MAX: 64,
}));

// Drag/resize hook is irrelevant here.
vi.mock('./useOverlayDragResize', () => ({
  useOverlayDragResize: () => ({ dragHandleProps: {}, resizeHandleProps: {} }),
}));

// Stub the child components so we only assert SubtitleBar's own controls and
// don't pull conversationDisplayStore / ServiceFactory transitively.
// The display-mode button is a marker of the mode it is handed: its own tests cover the click.
vi.mock('../MainPanel/DisplayModeButton', () => ({
  default: (p: { scope: string; value: string }) =>
    require('react').createElement('div', { 'data-testid': `display-mode-${p.scope}`, 'data-mode': p.value }),
}));
vi.mock('../MainPanel/ExportButton', () => ({
  ExportMenuButton: (p: { popoverHost?: string }) =>
    require('react').createElement('div', { 'data-testid': 'export-menu-button', 'data-host': p.popoverHost }),
}));
vi.mock('../Display/DisplaySettingsPopover', () => ({ default: () => null }));

const baseProps = {
  sessionElapsedMs: 0,
  sourceLanguageCode: 'EN',
  targetLanguageCode: 'ZH',
  onClearConversation: vi.fn(),
  speakerActive: false,
  participantActive: false,
  onExit: vi.fn(),
};

beforeEach(() => {
  cleanup();
  setSubtitleFullscreen.mockClear();
  fullscreenValue = false;
  modes.speaker = 'both';
  modes.participant = 'both';
});

// A session that only transcribes shows a leg set to translations as the original (SubtitleView): the bar's buttons
// say what the bands show, and the stored mode stays (owner, 2026-12-08).
describe('SubtitleBar display-mode buttons', () => {
  it('show a leg set to translations as showing the original while the session only transcribes', () => {
    modes.speaker = 'translation';
    render(<SubtitleBar {...baseProps} speakerActive participantActive transcribesOnly />);
    expect(screen.getByTestId('display-mode-speaker').getAttribute('data-mode')).toBe('source');
    expect(screen.getByTestId('display-mode-participant').getAttribute('data-mode')).toBe('both');
  });

  it('show the stored mode while the session translates', () => {
    modes.speaker = 'translation';
    render(<SubtitleBar {...baseProps} speakerActive />);
    expect(screen.getByTestId('display-mode-speaker').getAttribute('data-mode')).toBe('translation');
  });
});

describe('SubtitleBar fullscreen button', () => {
  it('renders the fullscreen button on the electron surface', () => {
    render(<SubtitleBar {...baseProps} surface="electron" />);
    expect(screen.getByLabelText('Fullscreen')).toBeInTheDocument();
  });

  it('does NOT render the fullscreen button on the extension-overlay surface', () => {
    render(<SubtitleBar {...baseProps} surface="extension-overlay" />);
    expect(screen.queryByLabelText('Fullscreen')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Exit fullscreen')).not.toBeInTheDocument();
  });

  it('clicking the button enters fullscreen when currently windowed', () => {
    fullscreenValue = false;
    render(<SubtitleBar {...baseProps} surface="electron" />);
    fireEvent.click(screen.getByLabelText('Fullscreen'));
    expect(setSubtitleFullscreen).toHaveBeenCalledWith(true);
  });

  it('shows the exit-fullscreen affordance and exits when already fullscreen', () => {
    fullscreenValue = true;
    render(<SubtitleBar {...baseProps} surface="electron" />);
    const btn = screen.getByLabelText('Exit fullscreen');
    expect(btn.classList.contains('active')).toBe(true);
    fireEvent.click(btn);
    expect(setSubtitleFullscreen).toHaveBeenCalledWith(false);
  });
});

describe('SubtitleBar export button', () => {
  // Export lives in History on the desktop, and the overlay's tail is not the whole conversation: the caption bar has
  // no export menu on any surface.
  it('has no export menu on any surface', () => {
    render(<SubtitleBar {...baseProps} surface="electron" />);
    expect(screen.queryByTestId('export-menu-button')).not.toBeInTheDocument();
    cleanup();
    render(<SubtitleBar {...baseProps} surface="extension-overlay" />);
    expect(screen.queryByTestId('export-menu-button')).not.toBeInTheDocument();
  });
});

describe('SubtitleBar session pill', () => {
  // Shaped by hand rather than derived from the component's props type — this
  // test file does not import React.
  interface SessionControl {
    isSessionActive: boolean;
    isInitializing: boolean;
    canStart: boolean;
    onStart: ReturnType<typeof vi.fn>;
    onStop: ReturnType<typeof vi.fn>;
  }
  const control = (over: Partial<SessionControl> = {}): SessionControl => ({
    isSessionActive: false,
    isInitializing: false,
    canStart: true,
    onStart: vi.fn(),
    onStop: vi.fn(),
    ...over,
  });

  it('renders a start pill when idle and ready', () => {
    const c = control();
    render(<SubtitleBar {...baseProps} surface="electron" sessionControl={c} />);
    const btn = screen.getByLabelText('Start session');
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(c.onStart).toHaveBeenCalledTimes(1);
  });

  it('disables the start pill when the session cannot start', () => {
    const c = control({ canStart: false });
    render(<SubtitleBar {...baseProps} surface="electron" sessionControl={c} />);
    expect(screen.getByLabelText('Start session')).toBeDisabled();
  });

  it('renders a stop pill during a session', () => {
    const c = control({ isSessionActive: true });
    render(<SubtitleBar {...baseProps} surface="electron" sessionControl={c} />);
    const btn = screen.getByLabelText('Stop session');
    fireEvent.click(btn);
    expect(c.onStop).toHaveBeenCalledTimes(1);
  });

  it('disables the pill while initializing', () => {
    const c = control({ isInitializing: true });
    render(<SubtitleBar {...baseProps} surface="electron" sessionControl={c} />);
    expect(screen.getByLabelText('Start session')).toBeDisabled();
  });

  // Regression: the disabled expression used to be
  // `isInitializing || (!isSessionActive && !canStart)`, which read as
  // disabled whenever isInitializing was true regardless of session state.
  // Stop must always be clickable during a session — pin that invariant
  // directly rather than relying on MainPanel never setting isInitializing
  // true while isSessionActive is also true.
  it('keeps the stop pill enabled during a session even if isInitializing/canStart say otherwise', () => {
    const c = control({ isSessionActive: true, isInitializing: true, canStart: false });
    render(<SubtitleBar {...baseProps} surface="electron" sessionControl={c} />);
    expect(screen.getByLabelText('Stop session')).toBeEnabled();
  });

  // Start/stop from the overlay is out of scope: the side panel is always
  // visible there and owns session control.
  it('does NOT render the pill on the extension-overlay surface', () => {
    render(<SubtitleBar {...baseProps} surface="extension-overlay" sessionControl={control()} />);
    expect(screen.queryByLabelText('Start session')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Stop session')).not.toBeInTheDocument();
  });

  it('renders nothing when no session control is supplied', () => {
    render(<SubtitleBar {...baseProps} surface="electron" />);
    expect(screen.queryByLabelText('Start session')).not.toBeInTheDocument();
  });
});

describe('SubtitleBar hold-to-talk control', () => {
  const holdToTalk = () => ({ onPress: vi.fn(), onRelease: vi.fn(), onHeldChange: vi.fn() });

  it('renders it on the extension-overlay surface when holdToTalk is given', () => {
    render(<SubtitleBar {...baseProps} surface="extension-overlay" holdToTalk={holdToTalk()} />);
    expect(screen.getByRole('button', { name: 'Hold' })).toBeInTheDocument();
  });

  it('renders nothing without holdToTalk, on either surface', () => {
    render(<SubtitleBar {...baseProps} surface="extension-overlay" />);
    expect(screen.queryByRole('button', { name: 'Hold' })).not.toBeInTheDocument();
    cleanup();
    render(<SubtitleBar {...baseProps} surface="electron" />);
    expect(screen.queryByRole('button', { name: 'Hold' })).not.toBeInTheDocument();
  });

  // Defence in depth: SubtitleView only ever hands holdToTalk to the overlay
  // surface, but the bar does not trust that alone.
  it('does NOT render it on the electron surface even if holdToTalk is given', () => {
    render(<SubtitleBar {...baseProps} surface="electron" holdToTalk={holdToTalk()} />);
    expect(screen.queryByRole('button', { name: 'Hold' })).not.toBeInTheDocument();
  });

  it('presses and releases through the given callbacks, aria-pressed following the held state', () => {
    const hold = holdToTalk();
    render(<SubtitleBar {...baseProps} surface="extension-overlay" holdToTalk={hold} />);
    const button = screen.getByRole('button', { name: 'Hold' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.pointerDown(button);
    expect(hold.onPress).toHaveBeenCalledTimes(1);
    expect(hold.onHeldChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('button', { name: 'Release' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.pointerUp(screen.getByRole('button', { name: 'Release' }));
    expect(hold.onRelease).toHaveBeenCalledTimes(1);
    expect(hold.onHeldChange).toHaveBeenLastCalledWith(false);
  });
});

describe('SubtitleBar exit button', () => {
  // On the desktop the bar IS the main window, shrunk: a bare ✕ there reads
  // as "quit the app" (user feedback 2026-10-07), so the exit says where it
  // goes, and names its key.
  it('is a labelled "Return to main window" button that calls onExit, on the electron surface', () => {
    const onExit = vi.fn();
    render(<SubtitleBar {...baseProps} surface="electron" onExit={onExit} />);
    const btn = screen.getByRole('button', { name: 'Return to main window' });
    expect(btn).toHaveTextContent('Return to main window');
    expect(btn).toHaveAttribute('title', 'Return to main window (Esc)');
    expect(btn).toHaveAttribute('aria-keyshortcuts', 'Escape');
    expect(screen.queryByLabelText('Exit subtitle mode')).not.toBeInTheDocument();
    fireEvent.click(btn);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  // Escape is layered (subtitle fullscreen design): in fullscreen the first
  // press only leaves fullscreen, so the exit does not name it there.
  it('does not name Esc while the bar is fullscreen', () => {
    fullscreenValue = true;
    render(<SubtitleBar {...baseProps} surface="electron" />);
    const btn = screen.getByRole('button', { name: 'Return to main window' });
    expect(btn).toHaveAttribute('title', 'Return to main window');
    expect(btn).not.toHaveAttribute('aria-keyshortcuts');
  });

  // The overlay closes over the meeting page; the side panel never left, so
  // there is no main window to return to and ✕ means what it says.
  it('keeps the ✕ on the extension-overlay surface', () => {
    render(<SubtitleBar {...baseProps} surface="extension-overlay" />);
    expect(screen.getByLabelText('Exit subtitle mode')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Return to main window' })).not.toBeInTheDocument();
  });

  it('✕ calls onExit, on the extension-overlay surface', () => {
    const onExit = vi.fn();
    render(<SubtitleBar {...baseProps} surface="extension-overlay" onExit={onExit} />);
    fireEvent.click(screen.getByLabelText('Exit subtitle mode'));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
