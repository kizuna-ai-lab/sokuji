// Session and audio — the mode switch and the "where the sound goes" drawing, together on the page (the drawing is
// SessionFlow's now; it follows the Audio tab's switches). The real mode switch, drawing and speech section; the
// sentence, the line-up and the microphone and the other side's sections stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { resolve } from 'node:path';
import { compile } from 'sass';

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
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) },
}));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => null }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => 'electron', isElectron: () => true, isExtension: () => false,
  isMacOS: () => true, isWindows: () => false, isLinux: () => false,
}));
vi.mock('../../lib/audio/appAudio', () => ({ getAppAudio: async () => ({ earPreview: async () => {} }) }));
vi.mock('../VbCable/VbCableNotice', () => ({ default: () => null }));
vi.mock('../Settings/sections/AudioDeviceSection', () => ({ default: () => <div /> }));
vi.mock('../Settings/sections/SystemAudioSection', () => ({ default: () => <div /> }));
vi.mock('../providers/ProviderLanguages', () => ({ ProviderLanguages: () => <div /> }));
vi.mock('./LineUpCategory', () => ({ LineUpCategory: () => <div /> }));

import { SessionAudioCategory } from './SessionAudioCategory';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { RELEASED } from '../../providers/registry';

const ZOOM = { deviceId: 'app:pid:7', label: 'Zoom' };
const entry = (id: string) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials: {}, pair: { source: 'ja', target: 'en' } });

beforeEach(() => {
  // Speech made apart from the text, so the line between translating and speaking is drawn.
  runsOn('local_inference');
  useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true, locked: false } as never);
  useProviderStore.setState({ entries: { local_inference: entry('local_inference'), bing: entry('bing'), edge: entry('edge') }, readiness: {} } as never);
  useAudioStore.setState({
    mode: 'both', otherSide: 'meeting', isMicMuted: false, isParticipantMuted: false,
    audioMonitorDevices: [{ deviceId: 'mbp', label: 'MacBook Pro Speakers' }], selectedMonitorDevice: null,
    isMonitorMuted: true, isRealVoicePassthroughEnabled: true, realVoicePassthroughVolume: 0.2,
    // An application's audio, so that "Translation I hear" can be switched (a whole-system source blocks it).
    participantSources: [ZOOM], selectedParticipantSource: ZOOM, participantCaptureWidened: false,
    outlets: { other: { device: null, channel: 'auto' }, me: { device: null, channel: 'auto' }, them: { device: null, channel: 'auto' } },
  } as never);
  useRoutingStore.setState({ participantSpeech: true });
  useSettingsStore.setState({ textOnly: false, keepReplayAudio: false, settingsNavigationTarget: null, liveNotes: false, notesAfterSession: false });
  useTurnModeStore.setState({ turnMode: 'auto' });
});
afterEach(() => cleanup());

const side = (name: 'mine' | 'theirs') => document.querySelector(`.sound-flow [data-side="${name}"]`)!;
const leg = (name: string) => document.querySelector(`.sound-flow [data-leg="${name}"]`)!;
const mount = (tab: 'Line-up' | 'Audio' = 'Audio') => {
  const view = render(<SessionAudioCategory locked={false} />);
  if (tab === 'Audio') fireEvent.click(screen.getByRole('tab', { name: 'Audio' }));
  return view;
};
// The row named so (the drawing repeats some names).
const row = (label: string) => screen.getByText(label, { selector: '.setting-row__label' }).closest('.setting-row') as HTMLElement;

describe('session and audio: the mode and where the sound goes', () => {
  it('the mode switch takes effect on the drawing at once: the side the mode does not use is greyed', () => {
    mount();
    expect(side('mine')).not.toHaveClass('is-unused');
    expect(side('theirs')).not.toHaveClass('is-unused');
    fireEvent.click(screen.getByRole('button', { name: 'Me' }));
    expect(useAudioStore.getState().mode).toBe('speaker');
    expect(side('theirs')).toHaveClass('is-unused');
    expect(side('mine')).not.toHaveClass('is-unused');
    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    expect(side('mine')).toHaveClass('is-unused');
    expect(side('theirs')).not.toHaveClass('is-unused');
  });

  it('turning off the speech the other side hears dashes its lines; the translation is still made', () => {
    mount();
    expect(leg('mineSpeech')).toHaveClass('is-on');
    fireEvent.click(screen.getByRole('switch', { name: 'Translation the other side hears' }));
    expect(leg('mineSpeech')).toHaveClass('is-off');
    expect(leg('otherHears')).toHaveClass('is-off');
    // The voice still goes into its translation: that line stays lit.
    expect(side('mine').querySelector('.sound-flow__leg:not([data-leg])')).toHaveClass('is-on');
    expect([...side('mine').querySelectorAll('.sound-flow__box')].map((b) => [...b.querySelectorAll('text')].map((t) => t.textContent).join(''))).toContain('Translate');
    expect(leg('mineTranslate')).toHaveClass('is-on');
  });

  it('turning off the translation I hear dashes its lines only', () => {
    mount();
    expect(leg('iHear')).toHaveClass('is-on');
    fireEvent.click(screen.getByRole('switch', { name: 'Translation I hear' }));
    expect(leg('iHear')).toHaveClass('is-off');
    expect(leg('theirSpeech')).toHaveClass('is-off');
    expect(leg('otherHears')).toHaveClass('is-on');
  });

  it('draws a line that is off as a dashed line, a box that is off dashed, a box that is on filled (compiled SettingsPage.scss)', () => {
    const { css } = compile(resolve(__dirname, './SettingsPage.scss'));
    expect(css).toMatch(/\.sound-flow__leg\.is-off path \{[^}]*stroke-dasharray:/);
    expect(css).not.toMatch(/\.sound-flow__leg\.is-on path \{[^}]*stroke-dasharray:/);
    expect(css).toMatch(/\.sound-flow__box\.is-off rect \{[^}]*stroke-dasharray:/);
    expect(css).toMatch(/\.sound-flow__box\.is-on rect \{[^}]*fill:/);
    expect(css).not.toMatch(/\.sound-flow__box\.is-on rect \{[^}]*stroke-dasharray:/);
    expect(css).toMatch(/\.sound-flow__box\.is-warn rect \{[^}]*stroke:/);
  });
});

// Task 6 moved the drawing out of the Speech section; what its tests held lives here, against the drawing's new place.
describe('session and audio — where the sound goes', () => {
  it('draws it above the tabs, its lines following the switches', () => {
    mount();
    const flow = document.querySelector('.sound-flow')!;
    expect(flow).not.toBeNull();
    expect(flow.compareDocumentPosition(screen.getByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(flow.compareDocumentPosition(document.querySelector('.speech-card')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(flow.querySelector('[data-leg="otherHears"]')).toHaveClass('is-on');
    expect(flow.textContent).toContain('Passthrough 20%');
  });

  it('draws it on the Line-up tab too: it belongs to both', () => {
    mount('Line-up');
    expect(document.querySelector('.sound-flow')).not.toBeNull();
  });

  it('is not drawn face to face, where there is no virtual microphone', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    useProviderStore.setState({ entries: { local_inference: entry('local_inference'), bing: entry('bing'), edge: entry('edge'), soniox: entry('soniox') } } as never);
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null } } as never);
    mount();
    expect(document.querySelector('.sound-flow')).toBeNull();
  });

  // B-28: the drawing names passthrough's volume while it is off, as its row's slider shows it.
  it("names passthrough's volume while it is off", () => {
    useAudioStore.setState({ isRealVoicePassthroughEnabled: false, realVoicePassthroughVolume: 0.35 });
    mount();
    const flow = document.querySelector('.sound-flow')!;
    expect(flow.querySelector('[data-leg="passthrough"]')).toHaveClass('is-off');
    expect(flow.textContent).toContain('Passthrough 35%');
  });

  // B-27: each part of the drawing with a row below takes you to that row; the page scrolls to `#<target>-section`.
  it("takes each part to its setting: the microphone, the other side's voice, the playback device, and the four rows by their own anchors", () => {
    useAudioStore.setState({ mode: 'both' });
    mount();
    const go = (name: string) => {
      fireEvent.click(screen.getAllByRole('button', { name: `Go to the “${name}” setting` })[0]);
      return useSettingsStore.getState().settingsNavigationTarget;
    };
    expect(go('My microphone')).toBe('microphone');
    expect(go("The other side's voice")).toBe('participant');
    expect(go('Virtual mic → the other side')).toBe('speech-other-hears');
    expect(go('My playback device')).toBe('speech-playback');
    expect(go('Review before speaking')).toBe('speech-review');
    expect(go('I hear it too')).toBe('speech-me-too');
    expect(go('Passthrough')).toBe('speech-passthrough');
    expect(go('Translation I hear')).toBe('speech-i-hear');
    expect(document.getElementById('speech-other-hears-section')).toBe(row('Translation the other side hears'));
    expect(document.getElementById('speech-review-section')).toBe(row('Review before speaking'));
    expect(document.getElementById('speech-me-too-section')).toBe(row('I hear it too'));
    expect(document.getElementById('speech-passthrough-section')).toBe(row('Passthrough'));
    expect(document.getElementById('speech-i-hear-section')).toBe(row('Translation I hear'));
    expect(document.getElementById('speech-playback-section')).toBe(row('Default playback device'));
  });

  it('takes the stage boxes to the line-up cards', () => {
    mount();
    const go = (name: string) => {
      fireEvent.click(screen.getAllByRole('button', { name: `Go to the “${name}” setting` })[0]);
      return useSettingsStore.getState().settingsNavigationTarget;
    };
    expect(go('Transcribe')).toBe('lineup-transcription-part');
    expect(go('Translate')).toBe('lineup-translation-part');
    expect(go('Speech')).toBe('lineup-speech-part');
    expect(go('Notes')).toBe('lineup-notes');
  });
});
