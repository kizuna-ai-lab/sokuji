// src/components/Settings/sections/SpeechOutputSection.test.tsx
/**
 * The Speech block (spec 2026-10-10 §1.1–1.2): six two-line rows named by who
 * hears what, each with its own device and channel, greyed / blocked /
 * hidden per mode as the table says.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, def?: string | Record<string, unknown>, opts?: Record<string, unknown>) => {
      const o = typeof def === 'object' ? def : opts;
      const d = typeof def === 'string' ? def : (o?.defaultValue as string | undefined) ?? key;
      return d.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? ''));
    },
  }),
}));
vi.mock('../../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
const settingsWrites = vi.hoisted(() => ({ setSetting: vi.fn(async (_key: string, _value: unknown) => ({ success: true })) }));
vi.mock('../../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: settingsWrites.setSetting }) },
}));
import { forgetOptimizeModelIds, rememberOptimizeModelIds, optimizeTargetFromStore } from '../../../lib/textModel/optimizeTarget';
import type * as LoadStoresModule from '../../../app/loadStores';
const runSpeech = vi.hoisted(() => ({ value: null as boolean | null }));
vi.mock('../../../app/useRun', () => ({ useRunParticipantSpeech: () => runSpeech.value }));
const shapeOverride = vi.hoisted(() => ({ provider: null as null | { id: string; speech: 'always' | 'optional' | 'never'; participantSpeech?: boolean; speedLimit?: number } }));
// A stand-in for the speech flags of the plan's provider: the speech unit reads them, its provider stays the plan's.
vi.mock('../../../lib/plan/fromStores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/plan/fromStores')>();
  return {
    ...actual,
    useStageUnit: (stage: Parameters<typeof actual.useStageUnit>[0]) => {
      const unit = actual.useStageUnit(stage);
      const p = shapeOverride.provider;
      return p && unit ? { ...unit, capabilities: { speech: p.speech, participantSpeech: p.participantSpeech !== false, ...(p.speedLimit !== undefined ? { speedLimit: p.speedLimit } : {}) } as never } : unit;
    },
  };
});
const env = vi.hoisted(() => ({ platform: 'electron' as 'electron' | 'extension' | 'web', os: 'mac' as 'mac' | 'win' | 'linux' }));
vi.mock('../../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/environment')>()),
  getEnvironment: () => env.platform,
  isElectron: () => env.platform === 'electron',
  isExtension: () => env.platform === 'extension',
  isMacOS: () => env.os === 'mac',
  isWindows: () => env.os === 'win',
  isLinux: () => env.os === 'linux',
}));
// Each row's help text, as the page writes it under the row's label (mock v18).
const tooltips = () => Array.from(document.querySelectorAll('.setting-row__desc')).map((el) => el.textContent);
const preview = vi.hoisted(() => vi.fn(async (_outlet: string) => {}));
vi.mock('../../../lib/audio/appAudio', () => ({ getAppAudio: async () => ({ earPreview: preview }) }));
vi.mock('../../VbCable/VbCableNotice', () => ({ default: ({ variant }: { variant: string }) => <div data-testid={`vbcable-${variant}`} /> }));

import useAudioStore from '../../../stores/audioStore';
import { useProviderStore } from '../../../stores/providerStore';
import { runsOn } from '../../../stores/lineUpStore.testing';
import { useRoutingStore } from '../../../stores/routingStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { DEFAULT_OPTIMIZE_INSTRUCTION } from '../../../lib/textModel/optimize';
import { OPTIMIZE_PROMPT_DEBOUNCE_MS } from './SpeechOutputSection';
import { useTurnModeStore } from '../../../stores/turnModeStore';
import { SONIOX_DEFAULTS } from '../../../providers/soniox/settings';
import { LOCAL_INFERENCE_DEFAULTS } from '../../../providers/localInference/settings';
import { EDGE_DEFAULTS } from '../../../providers/edge/settings';
import { useLineUpStore } from '../../../stores/lineUpStore';
import { useModelStore } from '../../../stores/modelStore';
import { outletSelectValue } from '../../../lib/audio/outletOptions';
import SpeechOutputSection from './SpeechOutputSection';

const AIRPODS = { deviceId: 'airpods', label: 'AirPods Pro' };
const MBP = { deviceId: 'mbp', label: 'MacBook Pro Speakers' };
const SYSTEM = { deviceId: 'desktop-audio-loopback', label: 'System Audio (All Applications)' };
const ZOOM = { deviceId: 'app:pid:7', label: 'Zoom' };

const pick = (id: string) => {
  runsOn(id);
  useProviderStore.setState({
    entries: { [id]: { settings: SONIOX_DEFAULTS, credentials: {}, pair: { source: 'ja', target: 'en' } } },
  } as never);
};

beforeEach(() => {
  forgetOptimizeModelIds();
  shapeOverride.provider = null;
  runSpeech.value = null;
  env.platform = 'electron';
  env.os = 'mac';
  preview.mockClear();
  settingsWrites.setSetting.mockReset();
  settingsWrites.setSetting.mockImplementation(async () => ({ success: true }));
  optimizePrepMock.prepare.mockReset();
  optimizePrepMock.prepare.mockImplementation(async () => {});
  useLineUpStore.setState({ lineUp: null, stored: false });
  pick('soniox');
  useAudioStore.setState({
    mode: 'speaker', otherSide: 'meeting',
    audioMonitorDevices: [AIRPODS, MBP], selectedMonitorDevice: AIRPODS,
    isMonitorMuted: true, isRealVoicePassthroughEnabled: true, realVoicePassthroughVolume: 0.2,
    participantSources: [SYSTEM, ZOOM], selectedParticipantSource: SYSTEM, participantCaptureWidened: false,
    outlets: { other: { device: null, channel: 'auto' }, me: { device: null, channel: 'auto' }, them: { device: null, channel: 'auto' } },
  });
  useRoutingStore.setState({ participantSpeech: null });
  useSettingsStore.setState({ textOnly: false, keepReplayAudio: false, playbackSpeedMode: 'auto', autoMaxSpeed: 1.5, fixedSpeed: 1 });
  useTurnModeStore.setState({ turnMode: 'auto' });
});

const optimizePrepMock = vi.hoisted(() => ({ prepare: vi.fn(async (..._args: unknown[]) => {}) }));
vi.mock('../../../app/loadStores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../app/loadStores')>()),
  prepareSpeechOptimize: (...args: Parameters<typeof LoadStoresModule.prepareSpeechOptimize>) =>
    optimizePrepMock.prepare(...args),
}));

const mount = (isSessionActive = false) => render(<SpeechOutputSection isSessionActive={isSessionActive} />);
// The row named so (the drawing above the rows repeats some names).
const row = (label: string) => screen.getByText(label, { selector: '.setting-row__label' }).closest('.setting-row') as HTMLElement;
const sw = (label: string) => screen.getByRole('switch', { name: label });
const greyed = (label: string) => row(label).classList.contains('setting-row--greyed');

describe('SpeechOutputSection — the rows', () => {
  it('is the speech section, with the eight rows in order, under the Speech heading', () => {
    mount();
    expect(document.getElementById('speech-section')).not.toBeNull();
    expect(screen.getByRole('heading', { name: /Speech/ })).toBeInTheDocument();
    const labels = Array.from(document.querySelectorAll('.setting-row__label')).map((el) => el.textContent);
    expect(labels).toEqual(['Default playback device', 'Translation the other side hears', 'Review before speaking', 'Optimize translation before speaking', 'I hear it too', 'Passthrough', 'Translation I hear', 'Speed of the translated speech', 'Keep spoken translations for replay']);
    expect(document.querySelectorAll('.setting-row--inline .setting-row__desc')).toHaveLength(9);
    expect(document.querySelectorAll('.tooltip-trigger')).toHaveLength(0);
  });

  it('refreshes the device lists from the heading button, once per click', () => {
    const refreshDevices = vi.fn(async () => ({ defaultInputDevice: null, defaultMonitorDevice: null }));
    useAudioStore.setState({ refreshDevices, isLoading: false } as never);
    mount();
    fireEvent.click(screen.getByTitle('audioPanel.refreshDevices'));
    expect(refreshDevices).toHaveBeenCalledTimes(1);
  });

  it('Default playback device is a select over the devices, writing the monitor device', () => {
    mount();
    const select = within(row('Default playback device')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('airpods');
    fireEvent.change(select, { target: { value: 'mbp' } });
    expect(useAudioStore.getState().selectedMonitorDevice).toEqual(MBP);
  });

  it('Translation the other side hears is Text Only inverted, and shows the virtual microphone\'s name as a read-only field', () => {
    mount();
    expect(sw('Translation the other side hears')).toHaveAttribute('aria-checked', 'true');
    const field = row('Translation the other side hears').querySelector('.setting-row__field') as HTMLElement;
    expect(field.textContent).toBe('Virtual microphone · SokujiVirtualAudio');
    expect(field.getAttribute('title')).toBe(field.textContent);
    fireEvent.click(sw('Translation the other side hears'));
    expect(useSettingsStore.getState().textOnly).toBe(true);
    expect(sw('Translation the other side hears')).toHaveAttribute('aria-checked', 'false');
  });

  it('names the virtual microphone per platform: Linux, Windows, the extension\'s tab', () => {
    env.os = 'linux';
    const { unmount } = mount();
    expect(row('Translation the other side hears').querySelector('.setting-row__field')?.textContent).toBe('Virtual microphone · Sokuji_Virtual_Mic');
    unmount();
    env.os = 'win';
    const second = mount();
    expect(row('Translation the other side hears').querySelector('.setting-row__field')?.textContent).toBe('Virtual microphone · CABLE Output (VB-Audio Virtual Cable)');
    second.unmount();
    env.platform = 'extension';
    mount();
    expect(row('Translation the other side hears').querySelector('.setting-row__field')?.textContent).toBe('Virtual microphone · the meeting tab');
  });

  it('I hear it too is the monitor inverted, with its own device select; the select lists follow-default and each device three ways', () => {
    mount();
    expect(sw('I hear it too')).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw('I hear it too'));
    expect(useAudioStore.getState().isMonitorMuted).toBe(false);
    const select = within(row('I hear it too')).getByRole('combobox') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Follow default (AirPods Pro)', 'Follow default · left channel', 'Follow default · right channel',
      'AirPods Pro', 'AirPods Pro · left channel', 'AirPods Pro · right channel',
      'MacBook Pro Speakers', 'MacBook Pro Speakers · left channel', 'MacBook Pro Speakers · right channel',
    ]);
    fireEvent.change(select, { target: { value: 'mbp#left' } });
    expect(useAudioStore.getState().outlets.me).toEqual({ device: 'mbp', channel: 'left' });
    fireEvent.change(select, { target: { value: '#auto' } });
    expect(useAudioStore.getState().outlets.me).toEqual({ device: null, channel: 'auto' });
  });

  // Spec §8.1 (owner, 2026-12-08): with Translate off nothing is spoken, so the three speech rows say so, and keep
  // their choices for when it goes on again.
  it('greys the three speech rows with "This side only transcribes." while transcription only is on, keeping their values', () => {
    // One application's sound, not the whole system's: that has its own reason, said first.
    useAudioStore.setState({ mode: 'both', selectedParticipantSource: ZOOM });
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, transcriptionOnly: true }, stored: true });
    mount();
    for (const label of ['Translation the other side hears', 'I hear it too', 'Translation I hear']) {
      expect(greyed(label)).toBe(true);
      expect(row(label).getAttribute('title')).toBe('This side only transcribes.');
    }
    expect(useSettingsStore.getState().textOnly).toBe(false);
    expect(useAudioStore.getState().isMonitorMuted).toBe(true);
    act(() => { useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true }); });
    expect(greyed('Translation the other side hears')).toBe(false);
  });

  it('greys I hear it too and Passthrough when Translation the other side hears is off, keeping their values', () => {
    useSettingsStore.setState({ textOnly: true });
    mount();
    expect(greyed('I hear it too')).toBe(true);
    expect(greyed('Passthrough')).toBe(true);
    expect(sw('Translation the other side hears')).toHaveAttribute('aria-checked', 'false');
    expect(sw('Passthrough')).toHaveAttribute('aria-disabled', 'true');
    expect(sw('Passthrough')).toHaveAttribute('aria-checked', 'false');
    expect(within(row('Passthrough')).getByRole('slider')).toBeDisabled();
    expect(useAudioStore.getState().isRealVoicePassthroughEnabled).toBe(true);
    expect(useAudioStore.getState().isMonitorMuted).toBe(true);
  });

  it('Passthrough is live again with Text Only off', () => {
    useSettingsStore.setState({ textOnly: false });
    mount();
    expect(greyed('Passthrough')).toBe(false);
    expect(within(row('Passthrough')).getByRole('slider')).not.toBeDisabled();
  });

  it('greys Keep spoken translations for replay when no leg is spoken (Me mode, Text Only), keeping its value', () => {
    useSettingsStore.setState({ textOnly: true, keepReplayAudio: true });
    mount();
    expect(greyed('Keep spoken translations for replay')).toBe(true);
    expect(sw('Keep spoken translations for replay')).toHaveAttribute('aria-checked', 'false');
    expect(useSettingsStore.getState().keepReplayAudio).toBe(true);
  });

  it('keeps Keep spoken translations for replay live under Text Only while the other side is still spoken to me', () => {
    useSettingsStore.setState({ textOnly: true });
    useAudioStore.setState({ mode: 'both', otherSide: 'meeting', selectedParticipantSource: ZOOM });
    useRoutingStore.setState({ participantSpeech: true });
    mount();
    expect(greyed('Keep spoken translations for replay')).toBe(false);
  });

  it('Passthrough: its switch, a slider with its percent, and the push-to-translate lock', () => {
    mount();
    expect(sw('Passthrough')).toHaveAttribute('aria-checked', 'true');
    const slider = within(row('Passthrough')).getByRole('slider') as HTMLInputElement;
    expect(slider.max).toBe('0.6');
    // The slider as Display's background opacity draws it (owner 2026-11-15): the native track, the percent on its right.
    expect(slider).not.toHaveClass('slider');
    expect(within(row('Passthrough')).getByText('20%')).toHaveClass('setting-value');
    fireEvent.change(slider, { target: { value: '0.4' } });
    expect(useAudioStore.getState().realVoicePassthroughVolume).toBeCloseTo(0.4);
    fireEvent.click(sw('Passthrough'));
    expect(useAudioStore.getState().isRealVoicePassthroughEnabled).toBe(false);
    act(() => { useTurnModeStore.setState({ turnMode: 'push-to-translate' }); });
    expect(sw('Passthrough')).toHaveAttribute('aria-checked', 'true');
    expect(sw('Passthrough')).toHaveAttribute('aria-disabled', 'true');
    expect(within(row('Passthrough')).queryByRole('slider')).toBeNull();
  });

  it('Translation I hear is greyed in Me mode (the other side\'s leg does not run)', () => {
    mount();
    expect(greyed('Translation I hear')).toBe(true);
    expect(row('Translation I hear').getAttribute('title')).toBe('Not in "Me" mode. Your setting is kept.');
  });

  describe('the Playback speed block', () => {
    const SPEED = 'Speed of the translated speech';
    const auto = () => screen.getByRole('button', { name: 'Auto speed' });
    const fixed = () => screen.getByRole('button', { name: 'Fixed speed' });

    it('shows Auto speed pressed and a Maximum speed slider at 1.5 by default, under its own caption', () => {
      mount();
      expect(screen.getByText('Playback speed', { selector: '.speech-section__caption' })).toBeInTheDocument();
      expect(row(SPEED)).toBeInTheDocument();
      expect(auto()).toHaveAttribute('aria-pressed', 'true');
      expect(fixed()).toHaveAttribute('aria-pressed', 'false');
      const slider = screen.getByRole('slider', { name: 'Maximum speed' }) as HTMLInputElement;
      expect(slider.value).toBe('1.5');
      expect([slider.min, slider.max, slider.step]).toEqual(['1.1', '2', '0.1']);
      expect(within(row(SPEED)).getByText('1.5×')).toBeInTheDocument();
      expect(screen.getByText(/Always shortens long pauses; speeds up while the translation is behind, up to this speed/)).toBeInTheDocument();
      expect(tooltips()).toContain('Auto speed: always shortens long pauses; when the translation is more than 2 seconds behind, also speeds up, up to your maximum, at the same pitch, skipping nothing. Fixed speed: plays the whole session at one speed, at the same pitch, with pauses kept.');
    });

    it('Fixed speed sets the mode and shows the Speed slider over 0.5 to 2.0', () => {
      mount();
      fireEvent.click(fixed());
      expect(useSettingsStore.getState().playbackSpeedMode).toBe('fixed');
      expect(fixed()).toHaveAttribute('aria-pressed', 'true');
      const slider = screen.getByRole('slider', { name: 'Speed' }) as HTMLInputElement;
      expect([slider.value, slider.min, slider.max, slider.step]).toEqual(['1', '0.5', '2', '0.1']);
      expect(screen.queryByRole('slider', { name: 'Maximum speed' })).toBeNull();
      expect(screen.getByText('The whole session plays at this speed; pauses are kept. 1.0× is normal speed.')).toBeInTheDocument();
      fireEvent.click(auto());
      expect(useSettingsStore.getState().playbackSpeedMode).toBe('auto');
    });

    it('the slider writes the setting of its own mode', () => {
      mount();
      fireEvent.change(screen.getByRole('slider', { name: 'Maximum speed' }), { target: { value: '1.8' } });
      expect(useSettingsStore.getState().autoMaxSpeed).toBe(1.8);
      expect(useSettingsStore.getState().fixedSpeed).toBe(1);
      fireEvent.click(fixed());
      fireEvent.change(screen.getByRole('slider', { name: 'Speed' }), { target: { value: '0.8' } });
      expect(useSettingsStore.getState().fixedSpeed).toBe(0.8);
      expect(useSettingsStore.getState().autoMaxSpeed).toBe(1.8);
    });

    it('in fixed mode over a unit that sends speech only so fast, says so; not under the limit', () => {
      shapeOverride.provider = { id: 'soniox', speech: 'optional', speedLimit: 1 };
      useSettingsStore.setState({ playbackSpeedMode: 'fixed', fixedSpeed: 1.5 });
      const { unmount } = mount();
      expect(screen.getByText('soniox sends its translated speech only so fast: fixed speed plays at most 1.0×.')).toBeInTheDocument();
      unmount();
      useSettingsStore.setState({ fixedSpeed: 0.8 });
      mount();
      expect(screen.queryByText(/sends its translated speech only so fast/)).toBeNull();
    });

    it('does not say it in auto mode, nor without a limit', () => {
      shapeOverride.provider = { id: 'soniox', speech: 'optional', speedLimit: 1 };
      useSettingsStore.setState({ fixedSpeed: 1.5 });
      const { unmount } = mount();
      expect(screen.queryByText(/sends its translated speech only so fast/)).toBeNull();
      unmount();
      shapeOverride.provider = { id: 'soniox', speech: 'optional' };
      useSettingsStore.setState({ playbackSpeedMode: 'fixed' });
      mount();
      expect(screen.queryByText(/sends its translated speech only so fast/)).toBeNull();
    });

    it('is frozen during a run: both buttons and the slider disabled, titled and noted', () => {
      mount(true);
      const lock = 'Fixed for this session; stop it to change.';
      for (const control of [auto(), fixed(), screen.getByRole('slider', { name: 'Maximum speed' })]) {
        expect(control).toBeDisabled();
        expect(control).toHaveAttribute('title', lock);
      }
      expect(within(row(SPEED)).getByText(lock, { selector: '.setting-description' })).toBeInTheDocument();
    });

    it('is live when idle', () => {
      mount();
      expect(auto()).not.toBeDisabled();
      expect(screen.queryByText('Fixed for this session; stop it to change.', { selector: '.setting-description' })).toBeNull();
    });

    it('greys with its reason when no leg is spoken, keeping its value; live when one is', () => {
      useSettingsStore.setState({ textOnly: true });
      const { unmount } = mount();
      expect(greyed(SPEED)).toBe(true);
      expect(row(SPEED).getAttribute('title')).toBe('Nothing is spoken, so there is no speed to set. Your setting is kept.');
      expect(useSettingsStore.getState().playbackSpeedMode).toBe('auto');
      unmount();
      useSettingsStore.setState({ textOnly: false });
      mount();
      expect(greyed(SPEED)).toBe(false);
    });
  });

  it('Keep spoken translations for replay toggles the setting and is never locked', () => {
    mount(true);
    fireEvent.click(sw('Keep spoken translations for replay'));
    expect(useSettingsStore.getState().keepReplayAudio).toBe(true);
  });
});

describe("SpeechOutputSection — the run's frozen Translation I hear", () => {
  it('shows the run\'s value while it runs, whatever the stores say now', () => {
    useAudioStore.setState({ mode: 'both', selectedParticipantSource: ZOOM });
    useRoutingStore.setState({ participantSpeech: true });
    const { unmount } = mount(true);
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'true');
    unmount();
    runSpeech.value = false;
    mount(true);
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'false');
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
  });

  it("stays live in a run that speaks it: shows the switch as it stands and flips it (#595)", () => {
    useAudioStore.setState({ mode: 'participant', selectedParticipantSource: ZOOM });
    useRoutingStore.setState({ participantSpeech: true });
    runSpeech.value = true;
    mount(true);
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'true');
    expect(sw('Translation I hear')).not.toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear').closest('.toggle-switch-component')?.getAttribute('title')).not.toBe('Fixed for this session; stop it to change.');
    fireEvent.click(sw('Translation I hear'));
    expect(useRoutingStore.getState().participantSpeech).toBe(false);
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw('Translation I hear'));
    expect(useRoutingStore.getState().participantSpeech).toBe(true);
  });
});

describe('SpeechOutputSection — per mode (spec §1.2)', () => {
  it('Other: Translation the other side hears and its sub-rows greyed; Translation I hear blocked on a whole-system source with the reason line (Review Focus 4)', () => {
    useAudioStore.setState({ mode: 'participant' });
    mount();
    expect(greyed('Translation the other side hears')).toBe(true);
    expect(greyed('I hear it too')).toBe(true);
    expect(greyed('Passthrough')).toBe(true);
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/All system sound is being captured/)).toBeInTheDocument();
    act(() => { useAudioStore.setState({ selectedParticipantSource: ZOOM }); });
    expect(sw('Translation I hear')).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText(/All system sound is being captured/)).toBeNull();
  });

  it('Both · in a meeting · whole system: I hear it too and Translation I hear blocked, one reason line; Passthrough free', () => {
    useAudioStore.setState({ mode: 'both' });
    mount();
    expect(sw('I hear it too')).toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
    expect(sw('Passthrough')).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByText(/All system sound is being captured/)).toHaveLength(1);
  });

  it('a blocked switch shows off whatever is stored, wired to the one reason line', () => {
    useAudioStore.setState({ mode: 'both' });
    useRoutingStore.setState({ participantSpeech: true });
    useAudioStore.setState({ isMonitorMuted: false });
    mount();
    for (const label of ['I hear it too', 'Translation I hear']) {
      expect(sw(label)).toHaveAttribute('aria-checked', 'false');
      expect(sw(label)).toHaveAttribute('aria-disabled', 'true');
    }
    const reason = screen.getByText(/All system sound is being captured/).closest('.setting-row__reason') as HTMLElement;
    expect(sw('Translation I hear')).toHaveAttribute('aria-describedby', reason.id);
    expect(sw('I hear it too')).toHaveAttribute('aria-describedby', reason.id);
    expect(screen.getAllByText(/All system sound is being captured/)).toHaveLength(1);
  });

  it('an application capture that widens mid-run blocks Translation I hear live, and unblocks when it narrows', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'meeting', selectedParticipantSource: ZOOM });
    useRoutingStore.setState({ participantSpeech: true });
    mount();
    expect(sw('Translation I hear')).not.toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'true');
    act(() => { useAudioStore.setState({ participantCaptureWidened: true }); });
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getAllByText(/All system sound is being captured/)).toHaveLength(1);
    act(() => { useAudioStore.setState({ participantCaptureWidened: false }); });
    expect(screen.queryByText(/All system sound is being captured/)).toBeNull();
    expect(sw('Translation I hear')).not.toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'true');
  });

  it('extension, Other, whole-system source: nothing is blocked', () => {
    env.platform = 'extension';
    useAudioStore.setState({ mode: 'participant' });
    mount();
    expect(screen.queryByText(/All system sound is being captured/)).toBeNull();
    expect(sw('Translation I hear')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('a stored device that is no longer listed shows the follow-default entry', () => {
    useAudioStore.setState({ outlets: { other: { device: null, channel: 'auto' }, me: { device: 'gone', channel: 'both' }, them: { device: null, channel: 'auto' } } });
    mount();
    const select = within(row('I hear it too')).getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe(outletSelectValue('me', { device: null, channel: 'auto' }, false));
  });

  it('Both · in a meeting · application: nothing blocked; Translation I hear off until switched, then on', () => {
    useAudioStore.setState({ mode: 'both', selectedParticipantSource: ZOOM });
    mount();
    expect(sw('I hear it too')).not.toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw('Translation I hear'));
    expect(useRoutingStore.getState().participantSpeech).toBe(true);
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'true');
  });

  it('Both · beside me: device·channel selects with previews on both rows, no I hear it too, no Passthrough, the headphones hint; Japanese translation plays on on by auto', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    mount();
    expect(screen.queryByText('I hear it too')).toBeNull();
    expect(screen.queryByText('Passthrough')).toBeNull();
    const other = within(row('English translation plays on')).getByRole('combobox') as HTMLSelectElement;
    expect(other.value).toBe('#right');
    const them = within(row('Japanese translation plays on')).getByRole('combobox') as HTMLSelectElement;
    expect(them.value).toBe('#left');
    expect(sw('Japanese translation plays on')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/Use headphones, one side each/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Preview/ })).toHaveLength(2);
    // Each row's help says where that language's translation plays, not what the row is in a meeting.
    expect(tooltips()).toContain('The English translation plays here: choose the device and side (left or right) the English listener wears.');
    expect(tooltips()).toContain('The Japanese translation plays here: choose the device and side (left or right) the Japanese listener wears.');
  });

  it('Both · beside me: an auto source keeps the generic name and tooltip, since it names no language', () => {
    runsOn('soniox');
    useProviderStore.setState({ entries: { soniox: { settings: SONIOX_DEFAULTS, credentials: {}, pair: { source: 'auto', target: 'en' } } } } as never);
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    mount();
    expect(row('English translation plays on')).toBeInTheDocument();
    expect(row('Translation I hear')).toBeInTheDocument();
    expect(tooltips()).toContain('What the other side says, translated and read aloud to me.');
  });

  it('the preview plays on the row\'s outlet whatever its switch (Review Focus 3)', async () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    useRoutingStore.setState({ participantSpeech: false });
    mount();
    fireEvent.click(within(row('Japanese translation plays on')).getByRole('button', { name: /Preview/ }));
    await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('them'));
    fireEvent.click(within(row('English translation plays on')).getByRole('button', { name: /Preview/ }));
    await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('other'));
  });

  it('a run locks Translation the other side hears and Translation I hear, with the reason, and leaves the selects live', () => {
    useAudioStore.setState({ mode: 'both', selectedParticipantSource: ZOOM });
    mount(true);
    expect(sw('Translation the other side hears')).toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
    expect(sw('Translation I hear').closest('.toggle-switch-component')?.getAttribute('title')).toBe('Fixed for this session; stop it to change.');
    expect(within(row('I hear it too')).getByRole('combobox')).not.toBeDisabled();
    // Only the two spoken-translation switches lock (spec §1.2).
    expect(sw('I hear it too')).not.toHaveAttribute('aria-disabled', 'true');
    expect(sw('Passthrough')).not.toHaveAttribute('aria-disabled', 'true');
    expect(within(row('Passthrough')).getByRole('slider')).not.toBeDisabled();
    expect(within(row('Default playback device')).getByRole('combobox')).not.toBeDisabled();
    expect(within(row('Translation I hear')).getByRole('combobox')).not.toBeDisabled();
  });

  it("a provider that always speaks shows Translation the other side hears on and disabled; one whose participant never speaks disables Translation I hear", () => {
    useAudioStore.setState({ mode: 'both', selectedParticipantSource: ZOOM });
    shapeOverride.provider = { id: 'x', speech: 'always', participantSpeech: true };
    const first = mount();
    expect(sw('Translation the other side hears')).toHaveAttribute('aria-checked', 'true');
    expect(sw('Translation the other side hears')).toHaveAttribute('aria-disabled', 'true');
    first.unmount();
    shapeOverride.provider = { id: 'x', speech: 'optional', participantSpeech: false };
    mount();
    expect(sw('Translation I hear')).toHaveAttribute('aria-checked', 'false');
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
  });

  it("on the whole-system source a provider that does not speak for the participant still names itself: the tooltip is the not-offered text, beside the one reason line (the section's precedence)", () => {
    useAudioStore.setState({ mode: 'participant' }); // the whole-system source is the beforeEach's
    shapeOverride.provider = { id: 'x', speech: 'optional', participantSpeech: false };
    mount();
    expect(sw('Translation I hear')).toHaveAttribute('aria-disabled', 'true');
    expect(tooltips()).toContain("This service does not speak the other side's translation.");
    expect(tooltips()).not.toContain('What the other side says, translated and read aloud to me.');
    expect(screen.getAllByText(/All system sound is being captured/)).toHaveLength(1);
  });
});

describe('SpeechOutputSection — the voice each spoken row reads in', () => {
  const initialModelState = useModelStore.getState();
  afterEach(() => useModelStore.setState(initialModelState, true));
  const voiceLine = (label: string) => row(label).querySelector('.setting-row__voice');

  it("names the voice under each spoken row: mine, and the other party's", () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    mount();
    const named = (label: string) => {
      const line = voiceLine(label) as HTMLElement;
      expect(line.firstElementChild).toHaveTextContent('Voice');
      return within(line).getByRole('button').textContent;
    };
    expect(named('English translation plays on')).toBe('Adrian');
    expect(named('Japanese translation plays on')).toBe('Grace');
  });

  it('draws no line under a row that is off or not in this mode', () => {
    mount();
    expect(voiceLine('Translation the other side hears')).not.toBeNull();
    expect(voiceLine('Translation I hear')).toBeNull();
    act(() => useSettingsStore.setState({ textOnly: true }));
    expect(voiceLine('Translation the other side hears')).toBeNull();
  });

  it("draws no line under a row whose leg does not run in this mode, whatever its switch says (#621 review)", () => {
    useAudioStore.setState({ mode: 'participant' });
    mount();
    // Other only: my leg does not run, though Translation the other side hears is on.
    expect(voiceLine('Translation the other side hears')).toBeNull();
    act(() => { useAudioStore.setState({ mode: 'speaker' }); useRoutingStore.setState({ participantSpeech: true }); });
    // Me only: the other side's leg does not run, though Translation I hear was left on.
    expect(voiceLine('Translation I hear')).toBeNull();
  });

  it('the name opens the voice settings and no longer switches the settings layout; a run leaves it usable', () => {
    useSettingsStore.setState({ uiMode: 'basic', settingsNavigationTarget: null });
    mount(true);
    fireEvent.click(within(voiceLine('Translation the other side hears') as HTMLElement).getByRole('button', { name: 'Adrian' }));
    expect(useSettingsStore.getState().uiMode).toBe('basic');
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('voice-settings');
  });

  it('a provider with no voice summary draws no line', () => {
    pick('openai_translate');
    mount();
    expect(document.querySelector('.setting-row__voice')).toBeNull();
  });

  it("for a provider whose voices sit with its engine, the name opens its voices in the line-up's speech card (B-20)", () => {
    runsOn('local_inference');
    useProviderStore.setState({
      entries: { local_inference: { settings: { ...LOCAL_INFERENCE_DEFAULTS, voices: { 'ja→en': { speaker: 1 } } }, credentials: {}, pair: { source: 'ja', target: 'en' } } },
    } as never);
    useModelStore.setState({ resolve: () => ({ asr: null, translation: null, tts: { modelId: 'supertonic-3', source: 'auto' }, notes: [], prunes: [] }) } as never);
    useSettingsStore.setState({ uiMode: 'basic', settingsNavigationTarget: null, engineSlotTarget: null });
    mount();
    fireEvent.click(within(voiceLine('Translation the other side hears') as HTMLElement).getByRole('button', { name: 'Lily' }));
    expect(useSettingsStore.getState().uiMode).toBe('basic');
    expect(useSettingsStore.getState().engineSlotTarget).toBeNull();
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('local-voices');
  });

  it("with Edge speaking, the name opens Edge's voices in the line-up's speech card", () => {
    // Soniox transcribes and translates; Edge reads it, in the voice kept for the run's direction.
    const pair = { source: 'ja', target: 'en' };
    useProviderStore.setState({
      entries: {
        soniox: { settings: SONIOX_DEFAULTS, credentials: {}, pair },
        edge: { settings: { ...EDGE_DEFAULTS, voices: { 'ja→en': 'en-US-AvaNeural' } }, credentials: {}, pair },
      },
    } as never);
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null }, stored: true });
    useSettingsStore.setState({ uiMode: 'basic', settingsNavigationTarget: null, engineSlotTarget: { dir: 'ja→en', stage: 'tts' } });
    try {
      mount();
      fireEvent.click(within(voiceLine('Translation the other side hears') as HTMLElement).getByRole('button', { name: 'Ava' }));
      expect(useSettingsStore.getState().uiMode).toBe('basic');
      expect(useSettingsStore.getState().engineSlotTarget).toBeNull();
      expect(useSettingsStore.getState().settingsNavigationTarget).toBe('edge-voices');
    } finally {
      useLineUpStore.setState({ lineUp: null, stored: false });
    }
  });
});

describe('SpeechOutputSection — VB-CABLE on Windows (spec 2026-10-17 §4)', () => {
  const SPEAKERS = { deviceId: 'spk', label: 'Speakers (Realtek(R) Audio)' };
  const CABLE = { deviceId: 'cable', label: 'CABLE Input (VB-Audio Virtual Cable)' };
  const field = () => row('Translation the other side hears').querySelector('.setting-row__field');

  beforeEach(() => { env.os = 'win'; useAudioStore.setState({ outputLabelsKnown: true }); });
  afterEach(() => { useAudioStore.setState({ devicesLoaded: false, outputLabelsKnown: false }); });

  it('missing: no virtual-microphone field, no Passthrough, the notice under the row', () => {
    useAudioStore.setState({ devicesLoaded: true, audioMonitorDevices: [SPEAKERS], selectedMonitorDevice: SPEAKERS });
    mount();
    expect(field()).toBeNull();
    expect(screen.queryByText('Passthrough')).toBeNull();
    expect(within(row('Translation the other side hears')).getByTestId('vbcable-row')).toBeInTheDocument();
  });

  it('present: the field and Passthrough are back, and the notice stays mounted for the ready line', () => {
    useAudioStore.setState({ devicesLoaded: true, audioMonitorDevices: [SPEAKERS, CABLE], selectedMonitorDevice: SPEAKERS });
    mount();
    expect(field()?.textContent).toBe('Virtual microphone · CABLE Output (VB-Audio Virtual Cable)');
    expect(screen.getByText('Passthrough')).toBeInTheDocument();
    expect(screen.getByTestId('vbcable-row')).toBeInTheDocument();
  });

  it('not before the device list is known: the field as before, no notice content decided yet', () => {
    useAudioStore.setState({ devicesLoaded: false, audioMonitorDevices: [] });
    mount();
    expect(field()).not.toBeNull();
  });

  it('not while the outputs carry only placeholder names: the field and Passthrough stay', () => {
    const placeholder = { deviceId: 'abcdef01', label: 'Speaker abcde...' };
    useAudioStore.setState({ devicesLoaded: true, outputLabelsKnown: false, audioMonitorDevices: [placeholder], selectedMonitorDevice: placeholder });
    mount();
    expect(field()).not.toBeNull();
    expect(screen.getByText('Passthrough')).toBeInTheDocument();
  });

  it('nothing in Other mode, where no translation goes into the virtual microphone and the row is greyed', () => {
    useAudioStore.setState({ mode: 'participant', devicesLoaded: true, audioMonitorDevices: [SPEAKERS], selectedMonitorDevice: SPEAKERS });
    mount();
    expect(greyed('Translation the other side hears')).toBe(true);
    expect(screen.queryByTestId('vbcable-row')).toBeNull();
  });

  it('nothing while the translation is not spoken', () => {
    useAudioStore.setState({ devicesLoaded: true, audioMonitorDevices: [SPEAKERS], selectedMonitorDevice: SPEAKERS });
    useSettingsStore.setState({ textOnly: true });
    mount();
    expect(screen.queryByTestId('vbcable-row')).toBeNull();
  });

  it('not on macOS, where the virtual microphone is Sokuji\'s own', () => {
    env.os = 'mac';
    useAudioStore.setState({ devicesLoaded: true, audioMonitorDevices: [SPEAKERS], selectedMonitorDevice: SPEAKERS });
    mount();
    expect(screen.queryByTestId('vbcable-row')).toBeNull();
  });
});

describe('SpeechOutputSection — the aids (providers and stages design, section 8)', () => {
  it('names the two groups of speech rows and explains the default playback device', () => {
    mount();
    const mine = screen.getByText('What I say, as speech');
    const theirs = screen.getByText('What the other side says, as speech');
    const otherRow = row('Translation the other side hears');
    const themRow = row('Translation I hear');
    expect(mine.compareDocumentPosition(otherRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(theirs.compareDocumentPosition(themRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(otherRow.compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/Sounds on my side play here unless a row names its own device/)).toBeInTheDocument();
  });
});


// The mock's audio page (v18): a plain heading with its hint; the rows in one card, under the mock's captions.
describe('SpeechOutputSection — as the mock draws it', () => {
  it('heads the section with its name and hint, no icon or help mark', () => {
    mount();
    const heading = screen.getByRole('heading', { name: /Speech/ });
    expect(heading).toHaveTextContent('Which translations are spoken, to whom, and on which device.');
    expect(heading.querySelector('svg:not(.lucide-refresh-cw)')).toBeNull();
  });

  it('puts the rows in one card, under the captions for my speech, the other side\'s and replay', () => {
    mount();
    const card = document.querySelector('.speech-card')!;
    expect(card.querySelectorAll('.setting-row')).toHaveLength(9);
    expect(Array.from(card.querySelectorAll('.speech-section__caption')).map((c) => c.textContent))
      .toEqual(['What I say, as speech', 'What the other side says, as speech', 'Playback speed', 'Replay']);
  });

  it('says what the default playback device is for under its name', () => {
    mount();
    expect(within(row('Default playback device')).getByText(/Sounds on my side play here unless a row names its own device/)).toHaveClass('setting-row__desc');
  });
});

// The drawing of where the sound goes is not in this section any more: it sits above the page's tabs (owner,
// 2026-12-08). What stays here is the anchors its parts take you to.
describe('SpeechOutputSection — anchors', () => {
  it('draws no flow of its own', () => {
    mount();
    expect(document.querySelector('.sound-flow')).toBeNull();
  });

  // B-27: the page scrolls to `#<target>-section`; the four rows and the default playback row carry their own.
  it('gives the four rows and the default playback row their own anchors', () => {
    useAudioStore.setState({ mode: 'both' });
    mount();
    expect(document.getElementById('speech-other-hears-section')).toBe(row('Translation the other side hears'));
    expect(document.getElementById('speech-me-too-section')).toBe(row('I hear it too'));
    expect(document.getElementById('speech-passthrough-section')).toBe(row('Passthrough'));
    expect(document.getElementById('speech-i-hear-section')).toBe(row('Translation I hear'));
    expect(document.getElementById('speech-playback-section')).toBe(row('Default playback device'));
  });
});

describe('SpeechOutputSection — optimize translation before review', () => {
  const LABEL = 'Optimize translation before speaking';
  const PROMPT = 'Optimization instructions';
  const originalLoad = useProviderStore.getState().load;

  beforeEach(async () => {
    useSettingsStore.setState({
      reviewSpeech: false, optimizeSpeech: false, optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION,
    });
    useProviderStore.setState({ load: vi.fn(async () => {}) } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    useProviderStore.setState({ load: originalLoad } as never);
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeech: false, optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION });
  });

  it('is off by default and dims/disabled with its reason when Review before speaking is off, keeping its stored value', () => {
    expect(useSettingsStore.getState().optimizeSpeech).toBe(false);
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeech: true });
    mount();
    expect(greyed(LABEL)).toBe(true);
    expect(row(LABEL).getAttribute('title')).toBe('Turn on Review before speaking to optimize translations before they are spoken. Your setting is kept.');
    expect(sw(LABEL)).toHaveAttribute('aria-checked', 'false');
    expect(sw(LABEL)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sw(LABEL));
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
    expect(screen.getByText('Turn on Review before speaking to optimize translations before they are spoken. Your setting is kept.')).toBeInTheDocument();
  });

  it('is enabled and persists flips when Review before speaking is on', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: false });
    mount();
    expect(greyed(LABEL)).toBe(false);
    fireEvent.click(sw(LABEL));
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
    expect(sw(LABEL)).toHaveAttribute('aria-checked', 'true');
  });

  it('is locked during a session like Review before speaking', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount(true);
    expect(sw(LABEL)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sw(LABEL));
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
    expect(screen.getByRole('textbox', { name: PROMPT })).toBeDisabled();
  });

  it('prefills the default instruction, accepts edits, restores default from the button or a cleared box, and hints when no text model is set', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(screen.getByText(/Choose or enter a text model in Accounts and keys/)).toBeInTheDocument();

    fireEvent.change(box, { target: { value: 'Keep it very short' } });
    expect(box.value).toBe('Keep it very short');
    fireEvent.blur(box);
    await act(async () => { await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Keep it very short');
    const reset = screen.getByRole('button', { name: 'Restore default' });
    expect(reset).toBeEnabled();
    await act(async () => { fireEvent.click(reset); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);

    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.blur(box);
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('coalesces keystrokes into one debounced write, flushes on blur and unmount, and keeps draft on a failed save', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    const promptWrites = () => settingsWrites.setSetting.mock.calls.filter(([key]) => key === 'settings.common.optimizeSpeechPrompt');
    const view = mount();
    settingsWrites.setSetting.mockClear();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;

    for (const value of ['S', 'Sh', 'Short', 'Shorter']) fireEvent.change(box, { target: { value } });
    expect(promptWrites()).toHaveLength(0);
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    await act(async () => { vi.advanceTimersByTime(OPTIMIZE_PROMPT_DEBOUNCE_MS); });
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(promptWrites()).toHaveLength(1);
    expect(promptWrites()[0][1]).toBe('Shorter');

    fireEvent.change(box, { target: { value: 'Blur value' } });
    fireEvent.blur(box);
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(promptWrites()).toHaveLength(2);
    expect(promptWrites()[1][1]).toBe('Blur value');

    // Unmount while the debounce is still pending: the latest typed draft is flushed.
    fireEvent.change(box, { target: { value: 'Unmount value' } });
    view.unmount();
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Unmount value');

    // A failed persistence rolls the store back, never the in-progress draft in the box; blur retries it.
    settingsWrites.setSetting.mockImplementationOnce(async () => ({ success: false }) as never);
    const again = mount();
    const box2 = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box2, { target: { value: 'Keep typing me' } });
    fireEvent.blur(box2);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(box2.value).toBe('Keep typing me');
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Unmount value');
    // Blur with an unsaved failed draft retries and succeeds.
    fireEvent.blur(box2);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Keep typing me');
    again.unmount();
  });

  it('retries a failed debounced save on unmount so typed text is never lost', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true, optimizeSpeechPrompt: 'Stored prompt' });
    settingsWrites.setSetting.mockClear();
    const view = mount();
    settingsWrites.setSetting.mockImplementationOnce(async () => ({ success: false }) as never);
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Unsaved draft' } });
    await act(async () => { vi.advanceTimersByTime(OPTIMIZE_PROMPT_DEBOUNCE_MS); });
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(box.value).toBe('Unsaved draft');
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Stored prompt');
    settingsWrites.setSetting.mockClear();

    view.unmount();
    await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
    const writes = settingsWrites.setSetting.mock.calls.filter(([k]) => k === 'settings.common.optimizeSpeechPrompt');
    expect(writes.map(([, v]) => v)).toContain('Unsaved draft');
  });

  it('accepts an external preset restoring the default after a local custom save settled', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true, optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION });
    mount();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Local custom prompt' } });
    fireEvent.blur(box);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Local custom prompt');
    expect(box.value).toBe('Local custom prompt');

    // A session preset reloads stored settings into the store (including the default prompt).
    act(() => { useSettingsStore.setState({ optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION }); });
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('keeps a blank prompt blank in the focused box across debounce and normalizes it to default on blur', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true, optimizeSpeechPrompt: 'Before blank' });
    mount();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '' } });
    await act(async () => { vi.advanceTimersByTime(OPTIMIZE_PROMPT_DEBOUNCE_MS); });
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

    // Persisted as default for the run, but the focused editor still shows what the user typed (nothing yet).
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(box.value).toBe('');

    fireEvent.blur(box);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('re-resolves the disclosed Automatic recipient when a model list arrives after initial render, matching Start', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const prevUnstored = useLineUpStore.getState().unstoredProvider;
    try {
      act(() => {
        forgetOptimizeModelIds();
        useProviderStore.setState({
          entries: {
            ...useProviderStore.getState().entries,
            openai_text: {
              settings: { translationModel: { listed: '', typed: '' } }, // Automatic: needs a model list
              credentials: { apiKey: 'sk-openai' },
              pair: { source: 'en', target: 'ja' },
            } as never,
            gemini_text: {
              settings: { translationModel: { listed: '', typed: 'gemini-typed-model' } },
              credentials: { apiKey: 'gk-gemini' },
              pair: { source: 'en', target: 'ja' },
            } as never,
          },
        });
        useLineUpStore.setState({
          lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null },
          stored: true,
        });
      });
      // Before OpenAI's model list arrives, Automatic cannot resolve -> Gemini is the only usable target.
      expect(screen.getByText(/sent to gemini_text \(gemini-typed-model\)/)).toBeInTheDocument();
      expect(screen.queryByText(/sent to openai_text/)).toBeNull();

      // OpenAI's model list lands (as prepareSpeechOptimize fetches it at Start or on mount): hint updates to OpenAI.
      act(() => { rememberOptimizeModelIds('openai_text', ['gpt-4.1-mini']); });
      const expected = optimizeTargetFromStore({ signedIn: false, getToken: async () => null }, useProviderStore.getState().entries, useProviderStore.getState().models);
      expect(expected?.providerId).toBe('openai_text');
      expect(screen.getByText(new RegExp(`sent to openai_text \\(${expected!.model}\\)`))).toBeInTheDocument();
      expect(screen.queryByText(/sent to gemini_text/)).toBeNull();
    } finally {
      act(() => {
        forgetOptimizeModelIds();
        useLineUpStore.setState({ lineUp: null, stored: false });
        runsOn(prevUnstored);
      });
    }
  });

  it('warns when the recipient is a plain-http address off this computer, with no key too', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const prevUnstored = useLineUpStore.getState().unstoredProvider;
    const WARNING = /your conversation is sent as plain text/;
    const at = (baseUrl: string) => act(() => {
      useProviderStore.setState({
        entries: {
          ...useProviderStore.getState().entries,
          openai_compatible: {
            settings: { translationModel: { listed: '', typed: 'qwen' } },
            credentials: { baseUrl, apiKey: '' },
            pair: { source: 'en', target: 'ja' },
          } as never,
        },
      });
      useLineUpStore.setState({
        lineUp: { transcription: 'soniox', translation: 'openai_compatible', speech: 'soniox', summarisation: null },
        stored: true,
      });
    });
    try {
      at('http://192.168.1.10:11434/v1');
      expect(screen.getByText(/192\.168\.1\.10:11434\/v1\) \(qwen\)/)).toBeInTheDocument();
      expect(screen.getByText(WARNING)).toBeInTheDocument();
      at('http://localhost:11434/v1');
      expect(screen.getByText(/localhost:11434\/v1\) \(qwen\)/)).toBeInTheDocument();
      expect(screen.queryByText(WARNING)).toBeNull();
      at('https://192.168.1.10/v1');
      expect(screen.queryByText(WARNING)).toBeNull();
    } finally {
      act(() => {
        useLineUpStore.setState({ lineUp: null, stored: false });
        runsOn(prevUnstored);
      });
    }
  });

  it('names the same translation-priority recipient as Start when OpenAI and Gemini are both usable', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const prevUnstored = useLineUpStore.getState().unstoredProvider;
    try {
      act(() => {
        useProviderStore.setState({
          entries: {
            ...useProviderStore.getState().entries,
            openai_text: {
              settings: { translationModel: { listed: '', typed: 'gpt-openai-pick' } },
              credentials: { apiKey: 'sk-openai' },
              pair: { source: 'en', target: 'ja' },
            } as never,
            gemini_text: {
              settings: { translationModel: { listed: '', typed: 'gemini-google-pick' } },
              credentials: { apiKey: 'gk-gemini' },
              pair: { source: 'en', target: 'ja' },
            } as never,
          },
        });
        useLineUpStore.setState({
          lineUp: { transcription: 'soniox', translation: 'gemini_text', speech: 'soniox', summarisation: null },
          stored: true,
        });
      });
      expect(screen.getByText(/sent to gemini_text \(gemini-google-pick\) to polish each sentence/)).toBeInTheDocument();
      expect(screen.queryByText(/sent to openai_text/)).toBeNull();

      // Switching the line-up's translation provider updates the disclosed recipient and model.
      act(() => {
        useLineUpStore.setState({
          lineUp: { transcription: 'soniox', translation: 'openai_text', speech: 'soniox', summarisation: null },
          stored: true,
        });
      });
      expect(screen.getByText(/sent to openai_text \(gpt-openai-pick\) to polish each sentence/)).toBeInTheDocument();
      expect(screen.queryByText(/sent to gemini_text/)).toBeNull();
    } finally {
      act(() => {
        useLineUpStore.setState({ lineUp: null, stored: false });
        runsOn(prevUnstored);
      });
    }
  });

  it('hides the text-model hint once a configured text model with a key and model is in the store', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    expect(screen.getByText(/Choose or enter a text model in Accounts and keys/)).toBeInTheDocument();
    act(() => {
      useProviderStore.setState({
        entries: {
          ...useProviderStore.getState().entries,
          openai_text: {
            settings: { translationModel: { listed: 'gpt-4.1-mini', typed: '' } },
            credentials: { apiKey: 'sk-test' },
            pair: { source: 'en', target: 'ja' },
          } as never,
        },
      });
    });
    expect(screen.queryByText(/Choose or enter a text model in Accounts and keys/)).toBeNull();
    expect(screen.getByText(/gpt-4\.1-mini.*before you choose Send/)).toBeInTheDocument();
  });
});

describe('optimize recipient preparation cancellation', () => {
  it('passes an AbortSignal to prepareSpeechOptimize and aborts it on credential change or unmount', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    const view = mount();
    await act(async () => { await Promise.resolve(); });
    const signals = () => optimizePrepMock.prepare.mock.calls.map((c) => c[2]).filter((s): s is AbortSignal => s instanceof AbortSignal);
    expect(signals().length).toBeGreaterThanOrEqual(1);
    // Mount-time entry loads may supersede an earlier preparation; the latest signal is the active one.
    const activeBefore = signals()[signals().length - 1]!;
    expect(activeBefore.aborted).toBe(false);

    // Credential change updates providerEntries and re-runs the effect: active preparation's signal is aborted.
    act(() => {
      useProviderStore.setState((state) => ({
        entries: {
          ...state.entries,
          openai_text: { settings: { translationModel: { listed: '', typed: 'gpt-x' } }, credentials: { apiKey: '{{SECRET_6jmvq4ta}}' }, pair: { source: 'en', target: 'ja' } } as never,
        },
      }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(activeBefore.aborted).toBe(true);

    view.unmount();
    for (const sig of signals()) expect(sig.aborted).toBe(true);
  });
});
