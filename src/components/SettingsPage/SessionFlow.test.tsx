// The drawing's data on the session page: the boxes follow the run plan's units (spec §6.2), the parts take their
// state from the stores the Audio rows read (§6.1, §6.5); where the drawing does not fit (under 640 px, the extension,
// face to face) the switch list takes its place (§5.6, §6.7).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react';

vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => null }));
const env = vi.hoisted(() => ({ platform: 'electron' as 'electron' | 'extension' | 'web' }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => env.platform, isElectron: () => env.platform === 'electron', isExtension: () => env.platform === 'extension',
  isMacOS: () => true, isWindows: () => false, isLinux: () => false,
}));

import { SessionFlow } from './SessionFlow';
import { wholeSystemConflict } from './sessionSwitches';
import type { useHearingRows } from '../MainPanel/useHearingRows';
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

/** Each box's names as drawn: one, or one per stage's part of a merged box. */
/** A row's boxes but the review box, which stands on my row whatever the plan is. */
const boxNames = (side: 'mine' | 'theirs') => [...document.querySelectorAll(`.sound-flow [data-side="${side}"] .sound-flow__box:not([data-box="review"])`)]
  .map((b) => [...b.querySelectorAll('text')].map((t) => t.textContent).join(' | '));
/** The hover tip of the first box with this name: its name, its service, where it goes. */
const tip = (name: string) => [...document.querySelectorAll('.sound-flow__go')].find((g) => g.getAttribute('aria-label') === `Go to the “${name}” setting`)!.querySelector('title')!.textContent!;
const stageBoxes = (side: 'mine' | 'theirs') => boxNames(side).slice(1, side === 'mine' ? -1 : undefined);

describe('SessionFlow — the boxes follow the plan', () => {
  it('Soniox on all three: two groups, Transcribe + translate then Speech, named in the tips', () => {
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe | Translate', 'Speech']);
    expect(stageBoxes('theirs')).toEqual(['Transcribe | Translate', 'Speech']);
    for (const name of ['Transcribe', 'Translate']) expect(tip(name)).toContain('Transcribe + translate · Soniox');
    expect(tip('Speech')).toContain('Speech · Soniox');
  });

  it('a service that does all three at once: one box', () => {
    store({ transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference' });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe | Translate | Speech']);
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
    const boxes = [...document.querySelectorAll('[data-side="mine"] .sound-flow__box:not([data-box="review"])')];
    expect(boxes[1]).toHaveClass('is-on');
    expect(boxes[2]).toHaveClass('is-off');
    expect(boxes[3]).toHaveClass('is-off');
  });

  // Spec 2026-12-12 per-side Translate §6.1: each row from its own side's plan.
  it("a mixed line-up: each row from its own side's plan, the off row transcribing alone", () => {
    store({ transcriptionOnly: false, translateBySide: { speaker: false, participant: true } });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(stageBoxes('theirs')).toEqual(['Transcribe | Translate', 'Speech']);
    const mine = [...document.querySelectorAll('[data-side="mine"] .sound-flow__box:not([data-box="review"])')];
    expect(mine.slice(1, 4).map((b) => b.classList.contains('is-on'))).toEqual([true, false, false]);
    expect(document.querySelector('[data-side="mine"] [data-flow-stages="transcription"] title')!.textContent).toContain('Transcribe · Soniox');
    expect(document.querySelector('[data-side="theirs"] [data-flow-stages="transcription translation"] title')!.textContent).toContain('Transcribe + translate · Soniox');
  });

  it("a side the mode does not use is drawn by its own setting", () => {
    store({ transcriptionOnly: false, translateBySide: { speaker: true, participant: false } });
    useAudioStore.setState({ mode: 'speaker' } as never);
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe | Translate', 'Speech']);
    expect(stageBoxes('theirs')).toEqual(['Transcribe', 'Translate', 'Speech']);
  });

  it('a refused line-up: one box per stage, no service named', () => {
    // Soniox translates only what it transcribes: another transcriber under it is refused.
    store({ transcription: 'local_inference', translation: 'soniox', speech: 'soniox' });
    render(<SessionFlow locked={false} />);
    expect(stageBoxes('mine')).toEqual(['Transcribe', 'Translate', 'Speech']);
    expect(tip('Translate')).not.toContain('·');
  });

  // While there is no plan to follow (its providers still loading, or the line-up refused), Translate on draws one box
  // per stage; transcription only draws the transcription alone, as such a run would, and nothing translated or spoken.
  // My voice still passes into the virtual microphone by Passthrough's own switch (spec 2026-12-12 §6.7).
  describe('while the plan is not ready', () => {
    const notReady = [
      ['loading', () => useProviderStore.setState({ entries: {} } as never)],
      // A transcriber that cannot transcribe alone is refused under transcription only (lineup_not_transcribing_alone).
      ['refused', () => store({
        transcription: 'palabraai', translation: 'palabraai', speech: 'palabraai', transcriptionOnly: true,
      })],
    ] as const;
    const stageStates = (side: 'mine' | 'theirs') =>
      [...document.querySelectorAll(`[data-side="${side}"] .sound-flow__box:not([data-box="review"])`)]
        .slice(1, 4).map((b) => (b.classList.contains('is-on') ? 'on' : 'off'));
    const lit = (selector: string) => document.querySelector(selector)!.classList.contains('is-on');
    const SPOKEN = [
      '[data-leg="otherHears"]', '[data-leg="iHear"]', '[data-leg="meToo"]',
      '[data-leg="mineSpeech"]', '[data-leg="theirSpeech"]', '[data-box="playback"]',
    ];
    const INTO_MIC = ['[data-leg="passthrough"]', '[data-box="virtual-mic"]'];
    const SPEECH_PARTS = [...SPOKEN, ...INTO_MIC];
    const TRANSLATE_PARTS = ['[data-leg="mineTranslate"]', '[data-leg="theirTranslate"]'];

    it.each(notReady)('with transcription only (%s): Transcribe on, Translate and Speech off, nothing spoken', (_, arrange) => {
      store({ transcriptionOnly: true });
      arrange();
      useAudioStore.setState({ isMonitorMuted: false });
      render(<SessionFlow locked={false} />);
      for (const side of ['mine', 'theirs'] as const) {
        expect(stageBoxes(side)).toEqual(['Transcribe', 'Translate', 'Speech']);
        expect(stageStates(side), side).toEqual(['on', 'off', 'off']);
      }
      for (const part of [...SPOKEN, ...TRANSLATE_PARTS]) expect(lit(part), part).toBe(false);
      // Passthrough is on in the stores: it stands alone.
      for (const part of INTO_MIC) expect(lit(part), part).toBe(true);
    });

    it('with Translate on (loading): one box per stage, each on, as before', () => {
      useProviderStore.setState({ entries: {} } as never);
      useAudioStore.setState({ isMonitorMuted: false });
      render(<SessionFlow locked={false} />);
      for (const side of ['mine', 'theirs'] as const) expect(stageStates(side), side).toEqual(['on', 'on', 'on']);
      for (const part of SPEECH_PARTS) expect(lit(part), part).toBe(true);
    });
  });

});

describe('SessionFlow — the parts take their state from the stores', () => {
  const box = (text: string) => [...document.querySelectorAll('.sound-flow__box')].find((b) => [...b.querySelectorAll('text')].map((t) => t.textContent).join('') === text)!;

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

  it.each(['web'] as const)('draws no notes box, feed lines or way in to the notes card in the %s build', (platform) => {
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

// Spec §5.6: the drawing is drawn where its place is at least 640 px wide and not in the extension, and not face to
// face; otherwise the switch list takes its place.
describe('SessionFlow — the drawing or the switch list', () => {
  const placeWidth = { value: 800 };
  let observers: Array<() => void> = [];
  beforeEach(() => {
    placeWidth.value = 800;
    observers = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: placeWidth.value } as DOMRect));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const list = () => document.querySelector('.session-switch-list');

  it('draws the drawing at 640 px and wider, the list below', () => {
    placeWidth.value = 640;
    const { unmount } = render(<SessionFlow locked={false} />);
    expect(document.querySelector('.sound-flow')).not.toBeNull();
    expect(list()).toBeNull();
    unmount();
    placeWidth.value = 639;
    render(<SessionFlow locked={false} />);
    expect(document.querySelector('.sound-flow')).toBeNull();
    expect(list()).not.toBeNull();
  });

  it('follows the width as the place is resized', () => {
    const { rerender } = render(<SessionFlow locked={false} />);
    expect(document.querySelector('.sound-flow')).not.toBeNull();
    placeWidth.value = 500;
    act(() => observers.forEach((cb) => cb()));
    rerender(<SessionFlow locked={false} />);
    expect(list()).not.toBeNull();
    expect(document.querySelector('.sound-flow')).toBeNull();
  });

  it('shows the list in the extension, however wide', () => {
    env.platform = 'extension';
    render(<SessionFlow locked={false} />);
    expect(list()).not.toBeNull();
    expect(document.querySelector('.sound-flow')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Notes' })).toBeNull();
  });

  it('shows the list face to face, without I hear it too and Passthrough', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    render(<SessionFlow locked={false} />);
    expect(document.querySelector('.sound-flow')).toBeNull();
    expect(list()).not.toBeNull();
    expect(screen.queryByRole('switch', { name: /I hear it too|Passthrough/ })).toBeNull();
  });

  it('draws the same switches on the drawing as on the list, flipping the same settings', () => {
    const { unmount } = render(<SessionFlow locked={false} />);
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label')).sort())
      .toEqual(['After', 'I hear', 'I hear it too', 'Live', 'Passthrough', 'Review before speaking', 'The other side hears', 'Translate what I say', 'Translate what the other side says']);
    fireEvent.click(screen.getByRole('switch', { name: 'Translate what the other side says' }));
    expect(useLineUpStore.getState().lineUp).toMatchObject({ transcriptionOnly: false, translateBySide: { speaker: true, participant: false } });
    unmount();
    placeWidth.value = 500;
    render(<SessionFlow locked={false} />);
    expect(screen.getAllByRole('switch')).toHaveLength(9);
    const translateIn = (group: string) => within(screen.getByRole('group', { name: group })).getByRole('switch', { name: 'Translate' });
    expect(translateIn('What I say')).toHaveAttribute('aria-checked', 'true');
    expect(translateIn('What the other side says')).toHaveAttribute('aria-checked', 'false');
  });

  it('shows the notes explanation under the drawing the first time notes go on', () => {
    render(<SessionFlow locked={false} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Live' }));
    expect(screen.getByRole('group', { name: 'Before live notes are written' })).toBeInTheDocument();
    expect(useSettingsStore.getState().liveNotes).toBe(false);
  });

  // One hook call: the list and the explanation share it, so the explanation is not lost.
  it('shows the notes explanation under the list too, from the same call', () => {
    placeWidth.value = 500;
    render(<SessionFlow locked={false} />);
    fireEvent.click(screen.getByRole('switch', { name: 'After' }));
    expect(screen.getByRole('group', { name: 'Before notes are written' })).toBeInTheDocument();
  });
});

// Spec §7.2–§7.3: the whole system captured as the other side's voice is the conflict the drawing marks in amber.
describe('SessionFlow — the whole-system conflict', () => {
  const SYSTEM = { deviceId: 'default', label: 'Entire system' };
  const box = (text: string) => [...document.querySelectorAll('.sound-flow__box')].find((b) => [...b.querySelectorAll('text')].map((t) => t.textContent).join('') === text)!;
  const iHearLine = () => document.querySelector('[data-leg="iHear"]')!;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 800 } as DOMRect));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    useAudioStore.setState({ participantSources: [SYSTEM, ZOOM], selectedParticipantSource: SYSTEM });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("marks the other side's voice amber, with \"not in effect yet\" only when hear was chosen", () => {
    const { unmount } = render(<SessionFlow locked={false} />);
    expect(box("The other side's voice")).toHaveClass('is-warn');
    expect(iHearLine().textContent).toMatch(/Translation I hear.*· not in effect yet/);
    unmount();
    // A stored "read" (or a speech stage that never speaks): amber, plain label.
    useRoutingStore.setState({ participantSpeech: false });
    render(<SessionFlow locked={false} />);
    expect(box("The other side's voice")).toHaveClass('is-warn');
    expect(iHearLine().textContent).not.toContain('not in effect yet');
  });

  it('sends the amber box to the other side\'s source', () => {
    render(<SessionFlow locked={false} />);
    // The box's way in is the group around it; the click goes there, so a box with no group fails.
    fireEvent.click(box("The other side's voice").querySelector('.sound-flow__go')!);
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('participant-source');
  });

  it('choosing an application source turns hear on without changing the stored choice', () => {
    useRoutingStore.setState({ participantSpeech: true });
    const { unmount } = render(<SessionFlow locked={false} />);
    expect(iHearLine()).toHaveClass('is-off');
    unmount();
    act(() => { useAudioStore.getState().selectParticipantSource(ZOOM); });
    render(<SessionFlow locked={false} />);
    expect(useRoutingStore.getState().participantSpeech).toBe(true);
    expect(box("The other side's voice")).not.toHaveClass('is-warn');
    expect(iHearLine()).toHaveClass('is-on');
    expect(iHearLine().textContent).not.toContain('not in effect yet');
  });
});

describe('wholeSystemConflict', () => {
  type Rows = ReturnType<typeof useHearingRows>;
  const rows = (over: Partial<Rows>) => ({ themLocked: false, participantOffered: true, recaptured: true, wantsHear: true, ...over }) as Rows;

  it("is 'none' unless the whole-system reason is what blocks \"I hear\"", () => {
    expect(wholeSystemConflict(rows({}), true)).toBe('none');
    expect(wholeSystemConflict(rows({ themLocked: true }), false)).toBe('none');
    expect(wholeSystemConflict(rows({ participantOffered: false }), false)).toBe('none');
    expect(wholeSystemConflict(rows({ recaptured: false }), false)).toBe('none');
  });

  it("is 'blocked-wanted' when hear is wanted, 'blocked' when it is not (a stored read, or a speech stage that never speaks)", () => {
    expect(wholeSystemConflict(rows({ wantsHear: true }), false)).toBe('blocked-wanted');
    expect(wholeSystemConflict(rows({ wantsHear: false }), false)).toBe('blocked');
  });
});
