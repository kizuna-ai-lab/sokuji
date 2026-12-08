// One rule per session switch (owner, 2026-12-08): the hook computes on / disabled / dim / reason once, and the
// Audio tab's rows read it, so a switch flipped in one place shows the same state and the same lock everywhere.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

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
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
const runSpeech = vi.hoisted(() => ({ value: null as boolean | null }));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => runSpeech.value }));
const shapeOverride = vi.hoisted(() => ({ speech: null as null | 'always' | 'optional' | 'never', participantSpeech: true }));
vi.mock('../../lib/plan/fromStores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/plan/fromStores')>();
  return {
    ...actual,
    useStageUnit: (stage: Parameters<typeof actual.useStageUnit>[0]) => {
      const unit = actual.useStageUnit(stage);
      const speech = shapeOverride.speech;
      return speech && unit && stage === 'speech' ? { ...unit, capabilities: { speech, participantSpeech: shapeOverride.participantSpeech } as never } : unit;
    },
  };
});
const env = vi.hoisted(() => ({ platform: 'electron' as 'electron' | 'extension' | 'web' }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => env.platform,
  isElectron: () => env.platform === 'electron',
  isExtension: () => env.platform === 'extension',
  isMacOS: () => true, isWindows: () => false, isLinux: () => false,
}));
vi.mock('../../lib/audio/appAudio', () => ({ getAppAudio: async () => ({ earPreview: async () => {} }) }));
vi.mock('../VbCable/VbCableNotice', () => ({ default: () => null }));
// The drawing or the list: SessionFlow picks by the width of its place, which jsdom does not measure.
const flow = vi.hoisted(() => ({ fits: true }));
vi.mock('./useFlowFits', () => ({ FLOW_MIN: 640, useFlowFits: () => flow.fits }));

import SpeechOutputSection from '../Settings/sections/SpeechOutputSection';
import { useSessionSwitches, wholeSystemConflict, type SessionSwitch, type SwitchId } from './sessionSwitches';
import { SessionFlow } from './SessionFlow';
import { useHearingRows } from '../MainPanel/useHearingRows';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useProviderStore } from '../../stores/providerStore';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { SONIOX_DEFAULTS } from '../../providers/soniox/settings';
import { RELEASED } from '../../providers/registry';

const ZOOM = { deviceId: 'app:pid:7', label: 'Zoom' };
const SYSTEM = { deviceId: 'desktop-audio-loopback', label: 'System Audio (All Applications)' };
const entry = (id: string, credentials: Record<string, string> = {}) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair: { source: 'en', target: 'ja' } });
const lineUp = (over: Record<string, unknown> = {}) => ({ transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, ...over });
const store = (over: Record<string, unknown> = {}) => useLineUpStore.setState({ lineUp: lineUp(over), stored: true, locked: false } as never);

let seen: ReturnType<typeof useSessionSwitches> | null = null;
function Probe({ locked }: { locked: boolean }) {
  seen = useSessionSwitches(locked);
  return <>{seen.consent}</>;
}
const switches = () => seen!.switches;

beforeEach(() => {
  seen = null;
  runSpeech.value = null;
  shapeOverride.speech = null;
  shapeOverride.participantSpeech = true;
  env.platform = 'electron';
  runsOn('soniox');
  useProviderStore.setState({
    entries: { soniox: { settings: SONIOX_DEFAULTS, credentials: {}, pair: { source: 'ja', target: 'en' } }, kizunaai_qwen: entry('kizunaai_qwen') },
    readiness: {},
  } as never);
  useAudioStore.setState({
    mode: 'both', otherSide: 'meeting',
    audioMonitorDevices: [{ deviceId: 'mbp', label: 'MacBook Pro Speakers' }], selectedMonitorDevice: null,
    isMonitorMuted: true, isRealVoicePassthroughEnabled: true, realVoicePassthroughVolume: 0.2,
    participantSources: [ZOOM, SYSTEM], selectedParticipantSource: ZOOM, participantCaptureWidened: false,
  } as never);
  useRoutingStore.setState({ participantSpeech: true });
  useSettingsStore.setState({ textOnly: false, liveNotes: false, notesAfterSession: false, notesExplained: false, liveNotesExplained: false } as never);
  useTurnModeStore.setState({ turnMode: 'auto' });
  store();
});
afterEach(() => cleanup());

const ROW_IDS = { otherHears: 'speech-other-hears-section', iHear: 'speech-i-hear-section', meToo: 'speech-me-too-section', passthrough: 'speech-passthrough-section' } as const;

interface State { name: string; locked?: boolean; set(): void }
const STATES: State[] = [
  { name: 'idle, Both', set: () => {} },
  { name: 'session running', locked: true, set: () => {} },
  { name: 'transcription only', set: () => store({ transcriptionOnly: true }) },
  { name: 'transcription only in a session', locked: true, set: () => store({ transcriptionOnly: true }) },
  { name: 'whole-system capture with hear stored', set: () => useAudioStore.setState({ selectedParticipantSource: SYSTEM } as never) },
  { name: 'a service that always speaks', set: () => { shapeOverride.speech = 'always'; } },
  { name: 'a service that never speaks', set: () => { shapeOverride.speech = 'never'; } },
  { name: 'push-to-translate', set: () => useTurnModeStore.setState({ turnMode: 'push-to-translate' }) },
  { name: 'mode Me (their side unused)', set: () => useAudioStore.setState({ mode: 'speaker' } as never) },
  { name: 'mode Other (my side unused)', set: () => useAudioStore.setState({ mode: 'participant' } as never) },
  { name: 'face to face', set: () => useAudioStore.setState({ mode: 'both', otherSide: 'beside' } as never) },
  { name: 'the other side does not hear', set: () => useSettingsStore.setState({ textOnly: true }) },
];

describe('useSessionSwitches — every switch matches its row', () => {
  /** What one place shows of a switch: on, disabled and the reason written for it (null: none written). */
  interface Shown { on: string | null; disabled: string | null; reason: string | null }
  const SWITCH_IDS = ['translate', 'otherHears', 'iHear', 'meToo', 'passthrough', 'liveNotes', 'notesAfter'] as const;
  // The list's groups, in their order: its items are read by position, since they carry no id of their own.
  const LIST_ORDER = ['translate', 'otherHears', 'meToo', 'passthrough', 'iHear', 'liveNotes', 'notesAfter'] as const;

  const inDrawing = (): Partial<Record<SwitchId, Shown>> => {
    const found: Partial<Record<SwitchId, Shown>> = {};
    for (const id of SWITCH_IDS) {
      const el = document.querySelector(`.sound-flow [data-switch="${id}"][role="switch"]`);
      if (el) found[id] = { on: el.getAttribute('aria-checked'), disabled: el.getAttribute('aria-disabled'), reason: el.querySelector('desc')?.textContent ?? null };
    }
    return found;
  };
  const inList = (present: readonly SwitchId[]): Partial<Record<SwitchId, Shown>> => {
    const found: Partial<Record<SwitchId, Shown>> = {};
    const items = [...document.querySelectorAll('.session-switch-list__item')];
    const ids = LIST_ORDER.filter((id) => present.includes(id));
    // One item per switch the rule gives, each with its switch: face to face no item stands for a switch the rows leave out.
    expect(items.map((i) => i.querySelector('[role="switch"]') !== null)).toEqual(ids.map(() => true));
    ids.forEach((id, i) => {
      const el = items[i].querySelector('[role="switch"]')!;
      found[id] = { on: el.getAttribute('aria-checked'), disabled: el.getAttribute('aria-disabled'), reason: items[i].querySelector('.session-switch-list__reason')?.textContent ?? null };
    });
    return found;
  };
  const inRow = (id: keyof typeof ROW_IDS): (Omit<Shown, 'reason'> & { shown: string | null }) | null => {
    const el = document.querySelector(`#${ROW_IDS[id]} [role="switch"]`);
    if (!el) return null;
    // What the row writes of its state: the greyed reason on the row, or the lock's title on its switch's wrapper.
    const row = el.closest('.setting-row') as HTMLElement;
    return { on: el.getAttribute('aria-checked'), disabled: el.getAttribute('aria-disabled'), shown: row.getAttribute('title') ?? el.closest('.toggle-switch-component')?.getAttribute('title') ?? null };
  };

  it.each(STATES)('$name', ({ name, locked = false, set }) => {
    set();
    flow.fits = true;
    const wide = render(<><Probe locked={locked} /><SessionFlow locked={locked} /><SpeechOutputSection isSessionActive={locked} /></>);
    const rule = switches();
    const drawing = inDrawing();
    const rows = Object.fromEntries((['otherHears', 'iHear', 'meToo', 'passthrough'] as const).map((id) => [id, inRow(id)]));
    wide.unmount();
    flow.fits = false;
    render(<SessionFlow locked={locked} />);
    const list = inList(Object.keys(rule) as SwitchId[]);

    for (const id of Object.keys(rule) as SwitchId[]) {
      const sw = rule[id] as SessionSwitch;
      // What every place shows: a dim switch reads off and takes no input, whatever choice it keeps; the reason is
      // written once, as the one the rule gives.
      const expected: Shown = { on: String(sw.on && !sw.dim), disabled: String(sw.disabled || sw.dim), reason: sw.reason };
      expect(list[id], `${id} in the list`).toEqual(expected);
      // Face to face the drawing is not drawn: the list stands in its place.
      if (name !== 'face to face') expect(drawing[id], `${id} in the drawing`).toEqual(expected);
      if (id in ROW_IDS) {
        const row = rows[id];
        // Face to face the rows for I hear it too and Passthrough are not offered, and neither are their switches.
        if (name === 'face to face' && (id === 'meToo' || id === 'passthrough')) expect(row, id).toBeNull();
        else {
          expect([row!.on, row!.disabled], `${id} in its row`).toEqual([expected.on, expected.disabled]);
          // The row writes what the rule says it shows: its greyed reason, else the session's lock, else nothing.
          expect(row!.shown, `${id} row's title`).toBe(sw.row.greyed ?? sw.row.title);
        }
      }
    }
  });

  it('with transcription only on, the Audio tab\'s three speech rows are greyed with "This session only transcribes."', () => {
    store({ transcriptionOnly: true });
    render(<SpeechOutputSection isSessionActive={false} />);
    for (const name of ['Translation the other side hears', 'I hear it too', 'Translation I hear']) {
      const row = screen.getByText(name, { selector: '.setting-row__label' }).closest('.setting-row') as HTMLElement;
      expect(row.classList.contains('setting-row--greyed'), name).toBe(true);
      expect(row.getAttribute('title'), name).toBe('This session only transcribes.');
    }
  });

  it('with transcription only on, the four speech switches are dim with that reason', () => {
    store({ transcriptionOnly: true });
    render(<Probe locked={false} />);
    for (const id of ['otherHears', 'iHear', 'meToo', 'passthrough'] as const) {
      expect(switches()[id]).toMatchObject({ dim: true, reason: 'This session only transcribes.' });
    }
  });

  it('in the whole-system conflict, I hear is off and locked, as its row is', () => {
    useAudioStore.setState({ selectedParticipantSource: SYSTEM } as never);
    render(<Probe locked={false} />);
    expect(switches().iHear).toMatchObject({ on: false, disabled: true });
  });
});

describe('useSessionSwitches — the reason of a locked switch is complete', () => {
  it('the other side hears: a service that always speaks says so', () => {
    shapeOverride.speech = 'always';
    render(<Probe locked={false} />);
    expect(switches().otherHears).toMatchObject({ disabled: true, dim: false, reason: 'This service always speaks.' });
  });

  it('the other side hears: a service that never speaks says so', () => {
    shapeOverride.speech = 'never';
    render(<Probe locked={false} />);
    expect(switches().otherHears).toMatchObject({ disabled: true, reason: 'This service never speaks.' });
  });

  it('I hear: a service that does not speak the other side says so', () => {
    shapeOverride.speech = 'optional';
    shapeOverride.participantSpeech = false;
    render(<Probe locked={false} />);
    expect(switches().iHear).toMatchObject({ disabled: true, dim: false, reason: "This service does not speak the other side's translation." });
  });

  it('I hear: a service that always speaks says so', () => {
    shapeOverride.speech = 'always';
    render(<Probe locked={false} />);
    expect(switches().iHear).toMatchObject({ disabled: true, reason: 'This service always speaks.' });
  });

  it('a dim reason comes first: it is the reason shown, the lock stays as why it cannot change, and the row shows the dim one', () => {
    // The other side hears: "Other" mode leaves my side unused (dim), and a service that always speaks locks the switch.
    shapeOverride.speech = 'always';
    useAudioStore.setState({ mode: 'participant' } as never);
    render(<><Probe locked={false} /><SpeechOutputSection isSessionActive={false} /></>);
    const notInMode = 'Not in "Other" mode. Your setting is kept.';
    expect(switches().otherHears).toMatchObject({ dim: true, disabled: true, reason: notInMode, blocked: 'This service always speaks.' });
    expect(switches().otherHears.row).toEqual({ greyed: notInMode, title: null });
    const otherRow = screen.getByText('Translation the other side hears', { selector: '.setting-row__label' }).closest('.setting-row') as HTMLElement;
    expect(otherRow.getAttribute('title')).toBe(notInMode);
    // Without the dim reason the lock is what is shown.
    useAudioStore.setState({ mode: 'both' } as never);
    cleanup();
    render(<Probe locked={false} />);
    expect(switches().otherHears).toMatchObject({ dim: false, reason: 'This service always speaks.', blocked: 'This service always speaks.' });
  });
});

describe('useSessionSwitches — Translate', () => {
  it('cannot be turned off face to face, saying why', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' } as never);
    render(<Probe locked={false} />);
    expect(switches().translate).toMatchObject({
      on: true, disabled: true, reason: 'Not available face to face: no service that transcribes alone supports it yet.',
    });
  });

  it('cannot be turned off with a transcriber that cannot transcribe alone, saying why', () => {
    store({ transcription: 'kizunaai_qwen' });
    render(<Probe locked={false} />);
    expect(switches().translate).toMatchObject({
      on: true, disabled: true,
      reason: 'This service translates as soon as it connects, so it cannot transcribe only. Choose a transcriber that can.',
    });
  });

  it('with no transcription service chosen, says so rather than describing a transcriber', () => {
    store({ transcription: null });
    render(<Probe locked={false} />);
    expect(switches().translate).toMatchObject({ on: true, disabled: true, reason: 'Choose a service for transcription first.' });
  });

  it('can always be turned back on outside a session', () => {
    store({ transcription: 'kizunaai_qwen', transcriptionOnly: true });
    render(<Probe locked={false} />);
    expect(switches().translate).toMatchObject({ on: false, disabled: false, reason: null });
  });

  it('is locked in a session, with the run\'s reason', () => {
    render(<Probe locked />);
    expect(switches().translate).toMatchObject({ disabled: true, reason: 'Fixed for this session; stop it to change.' });
  });

  it('can be turned off with a transcriber that transcribes alone', () => {
    render(<Probe locked={false} />);
    expect(switches().translate).toMatchObject({ on: true, disabled: false, dim: false, reason: null });
  });

  it('flips the stored line-up flag', async () => {
    render(<Probe locked={false} />);
    await act(async () => { switches().translate!.flip(); await Promise.resolve(); });
    expect(useLineUpStore.getState().lineUp?.transcriptionOnly).toBe(true);
    await act(async () => { switches().translate!.flip(); await Promise.resolve(); });
    expect(useLineUpStore.getState().lineUp?.transcriptionOnly).toBe(false);
  });
});

describe('useSessionSwitches — notes', () => {
  it('turning a notes switch on the first time asks first, then turns on', async () => {
    render(<Probe locked={false} />);
    act(() => switches().liveNotes!.flip());
    const group = screen.getByRole('group', { name: 'Before live notes are written' });
    expect(useSettingsStore.getState().liveNotes).toBe(false);
    await act(async () => { fireEvent.click(group.querySelector('.notes-consent__btn--primary')!); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().liveNotes).toBe(true);
  });

  it('is never locked, in a session too', () => {
    render(<Probe locked />);
    expect(switches().liveNotes).toMatchObject({ disabled: false, dim: false, reason: null });
    expect(switches().notesAfter).toMatchObject({ disabled: false, dim: false, reason: null });
  });
});

describe('useSessionSwitches — what is not offered is absent', () => {
  it('leaves out the notes switches outside Electron', () => {
    env.platform = 'web';
    render(<Probe locked={false} />);
    expect(switches().liveNotes).toBeUndefined();
    expect(switches().notesAfter).toBeUndefined();
    expect(switches().translate).toBeDefined();
  });

  it('leaves out I hear it too and Passthrough face to face', () => {
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' } as never);
    render(<Probe locked={false} />);
    expect(switches().meToo).toBeUndefined();
    expect(switches().passthrough).toBeUndefined();
    expect(switches().otherHears).toBeDefined();
    expect(switches().iHear).toBeDefined();
  });

  it('leaves out Passthrough with no virtual microphone', () => {
    env.platform = 'web';
    render(<Probe locked={false} />);
    expect(switches().passthrough).toBeUndefined();
    expect(switches().meToo).toBeDefined();
  });
});

describe('whole-system conflict ties to the "I hear" lock', () => {
  const WHOLE_SYSTEM = 'All system sound is being captured: these playback options are off, so the translation is not translated again.';
  let hearing: ReturnType<typeof useHearingRows> | null = null;
  function Both({ locked }: { locked: boolean }) {
    hearing = useHearingRows(locked);
    seen = useSessionSwitches(locked);
    return null;
  }
  const wholeSystem = () => ({ set: () => useAudioStore.setState({ selectedParticipantSource: SYSTEM } as never) });
  const RUN = 'Fixed for this session; stop it to change.';
  // Each case says the two sides it ties: why "I hear" cannot change, and what the drawing flags. In a session the
  // drawing flags nothing, whatever the lock says (the session's own lock comes first for a switch the run fixed).
  const CASES: Array<{ name: string; locked?: boolean; set(): void; lock: string | null; conflict: 'none' | 'blocked' | 'blocked-wanted' }> = [
    { name: 'idle, an application is the source', set: () => {}, lock: null, conflict: 'none' },
    { name: 'idle, whole system', ...wholeSystem(), lock: WHOLE_SYSTEM, conflict: 'blocked-wanted' },
    { name: 'whole system, hear not wanted', set: () => { wholeSystem().set(); useRoutingStore.setState({ participantSpeech: false }); }, lock: WHOLE_SYSTEM, conflict: 'blocked' },
    { name: 'whole system, the service does not speak the other side', set: () => { wholeSystem().set(); shapeOverride.speech = 'optional'; shapeOverride.participantSpeech = false; }, lock: "This service does not speak the other side's translation.", conflict: 'none' },
    { name: 'whole system, a service that never speaks', set: () => { wholeSystem().set(); shapeOverride.speech = 'never'; }, lock: WHOLE_SYSTEM, conflict: 'blocked' },
    { name: 'whole system, mode Me', set: () => { wholeSystem().set(); useAudioStore.setState({ mode: 'speaker' } as never); }, lock: null, conflict: 'none' },
    { name: 'whole system, face to face', set: () => { wholeSystem().set(); useAudioStore.setState({ otherSide: 'beside' } as never); }, lock: null, conflict: 'none' },
    { name: 'whole system, a session that did not ask for their speech', locked: true, set: () => { wholeSystem().set(); runSpeech.value = false; }, lock: RUN, conflict: 'none' },
    { name: 'whole system, a session that speaks their side', locked: true, set: () => { wholeSystem().set(); runSpeech.value = true; }, lock: WHOLE_SYSTEM, conflict: 'none' },
    { name: 'a session running', locked: true, set: () => { runSpeech.value = true; }, lock: null, conflict: 'none' },
  ];

  it.each(CASES)('$name', ({ locked = false, set, lock, conflict }) => {
    set();
    render(<Both locked={locked} />);
    // The reason it cannot change, and what the drawing says of it: the two are read from one rule and must agree.
    expect(seen!.switches.iHear.blocked).toBe(lock);
    expect(wholeSystemConflict(hearing!, locked)).toBe(conflict);
  });
});
