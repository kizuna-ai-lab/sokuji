// The drawing's data on the session page: the boxes follow the run plan's units (spec §6.2), the parts take their
// state from the stores the Audio rows read (§6.1, §6.5), nothing is drawn face to face (the list of switches takes its
// place later).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => null }));
const env = vi.hoisted(() => ({ platform: 'electron' as 'electron' | 'extension' | 'web' }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => env.platform, isElectron: () => env.platform === 'electron', isExtension: () => env.platform === 'extension',
  isMacOS: () => true, isWindows: () => false, isLinux: () => false,
}));

import { SessionFlow } from './SessionFlow';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { RELEASED } from '../../providers/registry';

const ZOOM = { deviceId: 'app:pid:7', label: 'Zoom' };
const entry = (id: string, credentials: Record<string, string> = {}) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair: { source: 'en', target: 'ja' } });
const lineUp = (over: Record<string, unknown>) => ({ transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, ...over });
const store = (over: Record<string, unknown>) => useLineUpStore.setState({ lineUp: lineUp(over), stored: true, locked: false } as never);

beforeEach(() => {
  env.platform = 'electron';
  runsOn('soniox');
  useProviderStore.setState({
    entries: { soniox: entry('soniox', { apiKey: 'k' }), kizunaai_soniox: entry('kizunaai_soniox'), local_inference: entry('local_inference'), bing: entry('bing'), edge: entry('edge') },
    readiness: {},
  } as never);
  useAudioStore.setState({
    mode: 'both', otherSide: 'meeting', isMicMuted: false, isParticipantMuted: false,
    audioMonitorDevices: [{ deviceId: 'mbp', label: 'MacBook Pro Speakers' }], selectedMonitorDevice: null,
    isMonitorMuted: true, isRealVoicePassthroughEnabled: true, realVoicePassthroughVolume: 0.2,
    participantSources: [ZOOM], selectedParticipantSource: ZOOM, participantCaptureWidened: false,
  } as never);
  useRoutingStore.setState({ participantSpeech: true });
  useSettingsStore.setState({ textOnly: false, liveNotes: false, notesAfterSession: false });
  useTurnModeStore.setState({ turnMode: 'auto' });
  store({});
});
afterEach(() => cleanup());

const boxNames = (side: 'mine' | 'theirs') => [...document.querySelectorAll(`.sound-flow [data-side="${side}"] .sound-flow__box`)].map((b) => b.textContent);
/** The hover tip of the first box with this name: its name, its service, where it goes. */
const tip = (name: string) => [...document.querySelectorAll('.sound-flow__go')].find((g) => g.getAttribute('aria-label') === `Go to the “${name}” setting`)!.querySelector('title')!.textContent!;
const stageBoxes = (side: 'mine' | 'theirs') => boxNames(side).slice(1, side === 'mine' ? -1 : undefined);

describe('SessionFlow — the boxes follow the plan', () => {
  it('Soniox on all three: two groups, Transcribe + translate then Speech, named in the tips', () => {
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe + translate', 'Speech']);
    expect(stageBoxes('theirs')).toEqual(['Transcribe + translate', 'Speech']);
    expect(tip('Transcribe + translate')).toContain('Transcribe + translate · Soniox');
    expect(tip('Speech')).toContain('Speech · Soniox');
  });

  it('a service that does all three at once: one box', () => {
    store({ transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference' });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe + translate + speech']);
  });

  it('three services: three boxes, the service named in each tip', () => {
    store({ transcription: 'local_inference', translation: 'bing', speech: 'edge' });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('theirs')).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(tip('Transcribe')).toContain('· This device');
    expect(tip('Translate')).toContain('Translate · Bing');
    expect(tip('Speech')).toContain('Speech · Edge');
  });

  it('a transcription-only line-up: Transcribe on, Translate and Speech off, one box each', () => {
    store({ transcription: 'soniox', translation: 'soniox', speech: 'soniox', transcriptionOnly: true });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe', 'Translate', 'Speech']);
    const boxes = [...document.querySelectorAll('[data-side="mine"] .sound-flow__box')];
    expect(boxes[1]).toHaveClass('is-on');
    expect(boxes[2]).toHaveClass('is-off');
    expect(boxes[3]).toHaveClass('is-off');
  });

  it('a refused line-up: one box per stage, no service named', () => {
    // Soniox translates only what it transcribes: another transcriber under it is refused.
    store({ transcription: 'local_inference', translation: 'soniox', speech: 'soniox' });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(tip('Translate')).not.toContain('·');
  });

  it('draws nothing face to face', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    const { container } = render(<SessionFlow locked={false} />);
    expect(container.querySelector('.sound-flow')).toBeNull();
  });
});

describe('SessionFlow — the parts take their state from the stores', () => {
  const box = (text: string) => [...document.querySelectorAll('.sound-flow__box')].find((b) => b.textContent === text)!;

  it('the microphone and the other side\'s input follow their mute switches', () => {
    useAudioStore.setState({ isMicMuted: true, isParticipantMuted: true });
    render(<SessionFlow locked={false} />);
    expect(box('My microphone')).toHaveClass('is-off');
    expect(box("The other side's voice")).toHaveClass('is-off');
  });

  it('the side the mode does not use is dimmed', () => {
    useAudioStore.setState({ mode: 'speaker' });
    render(<SessionFlow locked={false} />);
    expect(document.querySelector('[data-side="theirs"]')).toHaveClass('is-unused');
  });

  it('the notes box is on while live notes or notes after a session are on', () => {
    const { unmount } = render(<SessionFlow locked={false} />);
    expect(box('Notes')).toHaveClass('is-off');
    unmount();
    useSettingsStore.setState({ notesAfterSession: true });
    render(<SessionFlow locked={false} />);
    expect(box('Notes')).toHaveClass('is-on');
  });

  // Spec §5.6: the notes box appears only where the notes card does (Electron).
  it('draws the notes box in Electron', () => {
    render(<SessionFlow locked={false} />);
    expect(box('Notes')).toBeDefined();
    expect(document.querySelector('[data-leg="notesMine"]')).not.toBeNull();
  });

  it.each(['extension', 'web'] as const)('draws no notes box, feed lines or way in to the notes card in the %s build', (platform) => {
    env.platform = platform;
    render(<SessionFlow locked={false} />);
    expect(document.querySelector('.sound-flow')).not.toBeNull();
    expect(document.querySelector('[data-box="notes"]')).toBeNull();
    expect(document.querySelector('[data-leg^="notes"]')).toBeNull();
    expect(document.querySelector('[aria-label="Go to the “Notes” setting"]')).toBeNull();
  });

  it('draws no passthrough line where there is no virtual microphone (the browser)', () => {
    env.platform = 'web';
    render(<SessionFlow locked={false} />);
    expect(document.querySelector('[data-leg="passthrough"]')).toBeNull();
  });
});
