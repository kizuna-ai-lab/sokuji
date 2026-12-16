/**
 * Participant audio section, including the per-application source picker
 * (issue #335).
 *
 * Regression guard: the picker was first added to AudioDeviceSection, which the
 * settings views once rendered twice (microphone and speaker instances).
 * Because it sat outside both instances' guards it appeared in both, giving
 * the user two "Participant audio" sections whose lock state disagreed. The
 * picker belongs here, in the one real participant section.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SystemAudioSection from './SystemAudioSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, def?: string) => def ?? key }),
}));

vi.mock('../../../lib/analytics', () => ({
  useAnalytics: () => ({ trackEvent: vi.fn() }),
}));

const env = { electron: true, extension: false };
vi.mock('../../../utils/environment', () => ({
  isElectron: () => env.electron,
  isExtension: () => env.extension,
}));

const store = {
  muted: false,
  sources: [] as Array<{ deviceId: string; label: string }>,
  selected: null as { deviceId: string; label: string } | null,
  select: vi.fn(),
  setMuted: vi.fn(),
  refresh: vi.fn(),
  read: vi.fn(),
};

vi.mock('../../../stores/audioStore', () => ({
  useIsParticipantMuted: () => store.muted,
  useSetParticipantMuted: () => store.setMuted,
  useParticipantSources: () => store.sources,
  useSelectedParticipantSource: () => store.selected,
  useSelectParticipantSource: () => store.select,
  useRefreshDevices: () => store.refresh,
  useReadParticipantSources: () => store.read,
  useIsAudioLoading: () => false,
  useMode: () => f2f.mode,
}));

const f2f = vi.hoisted(() => ({ mode: 'both' as string, offered: true, active: false }));
vi.mock('../../MainPanel/useFaceToFace', () => ({ useFaceToFace: () => ({ offered: f2f.offered, active: f2f.active }) }));
vi.mock('../../FaceToFace/OtherSideChoice', () => ({
  default: ({ locked }: { locked: boolean }) => <div data-testid="other-side-choice" data-locked={String(locked)} />,
}));

// The section reads the routing store; these keep the store's services (and,
// behind them, the locales) out of the test.
vi.mock('../../../services/ServiceFactory', () => ({ ServiceFactory: {} }));
vi.mock('../../../services/persistSetting', () => ({ persistSetting: vi.fn(), persistSettings: vi.fn(async () => true), onSettingWritten: vi.fn(() => () => {}), settled: vi.fn(async () => {}) }));

const SYSTEM = { deviceId: 'desktop-audio-loopback', label: 'System Audio (All Applications)' };
const CHROMIUM = { deviceId: 'app:pid:205', label: 'Chromium' };

beforeEach(() => {
  env.electron = true;
  env.extension = false;
  store.muted = false;
  store.sources = [SYSTEM, CHROMIUM];
  store.selected = SYSTEM;
  store.select.mockReset();
  store.setMuted.mockReset();
  store.refresh.mockReset();
  store.read.mockReset();
  f2f.mode = 'both';
  f2f.offered = true;
  f2f.active = false;
});

const mount = (props: Record<string, unknown> = {}) =>
  render(<SystemAudioSection isSessionActive={false} {...props} />);
// The sources are one select (the settings mock's "Source"), "Off" first.
const source = () => screen.getByRole('combobox', { name: 'Source' });
const pick = (deviceId: string) => fireEvent.change(source(), { target: { value: deviceId } });

describe('SystemAudioSection', () => {
  it('reads the sources when the picker is about to open, without the refresh', () => {
    mount();
    fireEvent.mouseDown(source());
    expect(store.read).toHaveBeenCalledTimes(1);
    expect(store.refresh).not.toHaveBeenCalled();
  });

  it('renders exactly one participant section', () => {
    const { container } = mount();
    expect(container.querySelectorAll('#participant-section')).toHaveLength(1);
  });

  it('lists the available participant sources', () => {
    mount();
    expect(screen.getByText('Chromium')).toBeInTheDocument();
    expect(screen.getByText('System Audio (All Applications)')).toBeInTheDocument();
  });

  it('selecting an application calls the store action and switches the channel on', () => {
    mount();
    pick(CHROMIUM.deviceId);
    expect(store.select).toHaveBeenCalledWith(CHROMIUM);
    // Picking a source is also how the channel is turned back on.
    expect(store.setMuted).toHaveBeenCalledWith(false);
  });

  it('replaces the on/off toggle with the list Off row on Electron', () => {
    const { container } = mount();
    // The list carries its own Off row, so a separate switch is redundant.
    expect(container.querySelector('.toggle-switch-component')).toBeNull();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('turning the channel off goes through the list Off row', () => {
    mount();
    pick('');
    expect(store.setMuted).toHaveBeenCalledWith(true);
  });

  it('keeps the list rendered while the channel is off, so it can be turned back on', () => {
    // Hiding the list when muted would strand the user with no control at all.
    store.muted = true;
    const { container } = mount();
    expect(container.querySelector('select.device-select')).not.toBeNull();
    expect(screen.getByText('Chromium')).toBeInTheDocument();
  });

  it('still renders the list when whole-system capture is the only source', () => {
    // Otherwise a machine with no per-app helper would have no on/off control.
    store.sources = [SYSTEM];
    mount();
    expect(screen.getByText('System Audio (All Applications)')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('switches source while the session is active', () => {
    // Live switching is supported - the open capture (capture/systemAudio.ts)
    // watches audioStore and reopens itself around the new source - so an
    // active session must not block the picker.
    mount({ isSessionActive: true });
    pick(CHROMIUM.deviceId);
    expect(store.select).toHaveBeenCalled();
  });

  it('still blocks selection when the caller locks it by mode scope', () => {
    mount({ isSessionActive: true, isLocked: true });
    pick(CHROMIUM.deviceId);
    expect(store.select).not.toHaveBeenCalled();
  });

  it('offers a refresh, since the application list goes stale as apps come and go', () => {
    mount();
    fireEvent.click(screen.getByTitle('audioPanel.refreshDevices'));
    expect(store.refresh).toHaveBeenCalled();
  });

  it('keeps the plain toggle in the browser extension', () => {
    // Tab capture is already scoped to one tab; there is nothing to pick, so
    // the list would have no purpose and the toggle remains the control.
    env.electron = false;
    env.extension = true;
    store.sources = [];
    const { container } = mount();
    expect(screen.queryByText('Chromium')).toBeNull();
    expect(container.querySelector('.toggle-switch-component')).not.toBeNull();
  });

  it('shows no Gemini token warning any more; the section no longer reads the provider', () => {
    mount();
    expect(screen.queryByText(/Gemini generates audio responses/)).toBeNull();
  });
});

describe('SystemAudioSection: the Other side choice', () => {
  it('shows the choice in Both under a provider that offers face-to-face', () => {
    mount();
    expect(screen.getByTestId('other-side-choice')).toBeInTheDocument();
  });

  it.each(['speaker', 'participant'])('does not show it in %s mode', (mode) => {
    f2f.mode = mode;
    mount();
    expect(screen.queryByTestId('other-side-choice')).toBeNull();
  });

  it('does not show it under a provider without face-to-face', () => {
    f2f.offered = false;
    mount();
    expect(screen.queryByTestId('other-side-choice')).toBeNull();
  });

  it("locks with the run, not the channel's mode scope", () => {
    const { rerender } = mount({ isSessionActive: true });
    expect(screen.getByTestId('other-side-choice')).toHaveAttribute('data-locked', 'true');
    rerender(<SystemAudioSection isSessionActive={false} />);
    expect(screen.getByTestId('other-side-choice')).toHaveAttribute('data-locked', 'false');
    rerender(<SystemAudioSection isSessionActive={false} isLocked />);
    expect(screen.getByTestId('other-side-choice')).toHaveAttribute('data-locked', 'false');
  });

  it('beside me: the note replaces the picker and the refresh button', () => {
    f2f.active = true;
    const { container } = mount();
    expect(screen.getByText('The other person shares your microphone; no system audio is captured.')).toBeInTheDocument();
    expect(screen.queryByText('Chromium')).toBeNull();
    expect(container.querySelector('.section-refresh-button')).toBeNull();
    expect(container.querySelector('.toggle-switch-component')).toBeNull();
    expect(screen.getByTestId('other-side-choice')).toBeInTheDocument();
  });
});

// The mock's audio page (v18): "Other's audio" with its hint, the sources as one select.
describe('SystemAudioSection as the mock draws it', () => {
  it('heads the section with its name and a hint, no icon or help mark', () => {
    mount();
    const heading = screen.getByRole('heading', { name: /Other's audio/ });
    expect(heading).toHaveTextContent("Where the other side's voice comes in");
    expect(heading.querySelector('svg:not(.lucide-refresh-cw)')).toBeNull();
  });

  it('labels the sources "Source"', () => {
    mount();
    expect(screen.getByText('Source')).toBeInTheDocument();
    expect(source()).toHaveValue(SYSTEM.deviceId);
  });

  it('says what the switch captures beside it in the extension', () => {
    env.electron = false;
    env.extension = true;
    store.sources = [];
    mount();
    expect(screen.getByText('Translate audio from the active browser tab. The original audio plays through your system default output.')).toBeInTheDocument();
  });
});
