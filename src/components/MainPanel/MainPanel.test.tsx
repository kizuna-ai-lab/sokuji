import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, within } from '@testing-library/react';

// Kept from before the old audio service was deleted: ServiceFactory used to
// import ModernBrowserAudioService -> ModernAudioRecorder -> a worklet
// `?url` import that this sandboxed Vite test transform denied outright.
// ServiceFactory no longer reaches ModernAudioRecorder; this test's subject,
// session.ts, reaches it only via `appCapture`, which is mocked directly
// below. Not needed by the current graph for that reason.
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_key: string, def: unknown) => def,
      setSetting: async () => ({ success: true }),
    }),
  },
}));

// The replay queue karaoke reads: a case says which clip it is playing.
const replayQueue = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let playing: { key: string; t: number; ms: number } | null = null;
  return {
    position: () => playing,
    pending: 0,
    clears: 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Plays `key` (or nothing) and tells the listeners, as a clip starting or ending does. */
    play(key: string | null) {
      playing = key ? { key, t: 0, ms: 1000 } : null;
      for (const listener of [...listeners]) listener();
    },
  };
});

// The page's playback, as far as the panel reaches it: the queues karaoke
// reads, the ports the runner calls, and the bus meters the advanced footer asks for.
const playback = vi.hoisted(() => {
  const queue = { position: () => null, pending: 0, clears: 0, subscribe: () => () => {} };
  return {
    queues: { speaker: queue, participant: queue, replay: replayQueue },
    audio() {}, held() {}, clear() {}, live() {}, passthrough() {}, onVoiceIdle: () => () => {},
    replay(_leg: string, _segments: { ref: number } | readonly { ref: number }[]) {}, stopReplay() {}, preview: async (_clip: unknown) => {}, stopPreview() {},
    ttsTap: { read: () => new Float32Array(0) },
    meter: (_bus: string): null => null,
  };
});
// `failures`: how many loads fail before one succeeds (the session retries a failed load on its next call).
const load = vi.hoisted(() => ({ failures: 0 }));
// The test tone: a case gives it `AppAudio.testTone`'s behaviour (appAudio.test.ts covers the real one).
const tone = vi.hoisted(() => ({ testTone: vi.fn(async (_signal?: AbortSignal) => {}) }));
vi.mock('../../lib/audio/appAudio', () => ({
  getAppAudio: async () => {
    if (load.failures > 0) {
      load.failures -= 1;
      throw new Error('the graph did not build');
    }
    return { playback, testTone: tone.testTone };
  },
}));

const capture = vi.hoisted(() => ({
  openSource: async () => { throw new Error('no capture in tests'); },
  echo: { attach: () => () => {}, onNotice: vi.fn(), setDiagnostics: () => {} },
  levels: {
    speaker: { push() {}, read: () => new Float32Array(32), reset() {} },
    participant: { push() {}, read: () => new Float32Array(32), reset() {} },
  },
}));
vi.mock('../../lib/audio/appCapture', () => ({ createAppCapture: () => capture }));

vi.mock('../../lib/segmentation/PunctuationRuntime', () => {
  class FakePunctuationRuntime {
    dispose = vi.fn();
    punctuate = vi.fn(async () => null);
    constructor(public opts: { isEnabled(): boolean }) {}
    get enabled(): boolean {
      return this.opts.isEnabled();
    }
  }
  const PunctuationRuntime = vi.fn(function (opts: { isEnabled(): boolean }) {
    return new FakePunctuationRuntime(opts);
  });
  const MODEL_IDS = {
    'fireredpunc': 'punct-zh-fireredpunc',
    'edge-punct-en': 'punct-en-edge',
    'sat-3l-sm': 'punct-multi-sat',
  };
  return { PunctuationRuntime, MODEL_IDS };
});

// Every assertion below is a key. One `t` for the whole file, as i18next's is
// stable: the panel's notice action (and the list's per-notice cache) keep
// their identity across renders, as they do in the app.
const t = vi.hoisted(() => (key: string) => key);
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: () => ({ t }) };
});

const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent }) }));
// The prompts' events and History's opening go through the page's `appTrack`; the session still hands it its bridge.
vi.mock('../../app/appTrack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/appTrack')>()),
  appTrack: vi.fn(),
}));

vi.mock('../../config/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../config/analytics')>()),
  isDevelopment: () => true,
}));

// The gate's own rules are Task 9's tests; this file checks what the panel hands it.
const gate = vi.hoisted(() => ({ spy: vi.fn(), actual: null as null | ((...args: never[]) => boolean) }));
const replayBlockedSpy = gate.spy;
vi.mock('./panel/replayGate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./panel/replayGate')>();
  gate.actual = actual.replayBlocked;
  gate.spy.mockImplementation(actual.replayBlocked);
  return { replayBlocked: gate.spy };
});

vi.mock('../../lib/auth/refreshSession', () => ({ refreshSession: vi.fn() }));
// The real opener, made replaceable per case (the session-gone case answers a 401 without a network).
vi.mock('../../lib/auth/openSitePage', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/auth/openSitePage')>();
  return { ...real, openSitePage: vi.fn(real.openSitePage) };
});

const env = vi.hoisted(() => ({ extension: false, electron: false }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isExtension: () => env.extension,
  isElectron: () => env.electron,
}));


// A marker: what the panel asks the permission modal to show.
interface ModalProps { isOpen: boolean; onClose(): void; type: string | null; note?: string | null }
const modal = vi.hoisted(() => ({ calls: [] as ModalProps[] }));
vi.mock('../Settings/shared/WarningModal', () => ({
  default: (props: ModalProps) => { modal.calls.push(props); return null; },
}));

import { configureAppSession, getAppSession } from '../../app/session';
import { createStore } from 'zustand/vanilla';
import type { RunState } from '../../lib/session/types';
import type { TrialState } from '../../lib/trial/types';
import { createVirtualClock } from '../../lib/contract/clock';
import { PunctuationRuntime } from '../../lib/segmentation/PunctuationRuntime';
import type { LanguagePair } from '../../lib/run/types';
import type { AnalyticsPort } from '../../lib/session/ports';
import { VIEW_INTERVAL_MS } from '../../lib/view/conversationView';
import { TRANSIENT_NOTICE_MS } from '../../lib/view/filter';
import { FAKE_WHOLE, fakeProvider } from '../../providers/fake/provider';
import { createFakeSource } from '../../providers/fake/source';
import useAudioStore from '../../stores/audioStore';
import { useProviderStore } from '../../stores/providerStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSubtitleStore } from '../../stores/subtitleStore';
import { useConversationDisplayStore } from '../../stores/conversationDisplayStore';
import { useFocusViewStore } from '../../stores/focusViewStore';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';
import { usePanelNotesStore } from '../../stores/panelNotesStore';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { DEFAULT_FLAGS } from '../../lib/prompts/coordinator';
import { testFacts } from '../../lib/prompts/testing';
import { appTrack } from '../../app/appTrack';
import { useScreenContextStore } from '../../stores/screenContextStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import type { Sampler, SamplerState } from '../../lib/screen/sampler';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import { useLiveNotesLayout } from '../../lib/notes/live/livePanel';
import { usePresetStore } from '../../lib/presets/store';
import MainPanel from './MainPanel';
import { refreshSession } from '../../lib/auth/refreshSession';
import { openSitePage } from '../../lib/auth/openSitePage';

const clock = createVirtualClock(0);
// Before any render builds the page's session: the fake source, no microphone needed.
configureAppSession({
  clock,
  newSessionId: () => 'r1',
  capture: () => async () => createFakeSource(clock),
  microphoneRequired: () => false,
});

const runner = () => getAppSession().runner;
const mainAction = (container: HTMLElement) => container.querySelector('[data-tour="main-action"]') as HTMLButtonElement;
const rowTexts = (container: HTMLElement) => [...container.querySelectorAll('.conversation-list .row-text')].map((el) => el.textContent);
const lastModal = () => modal.calls[modal.calls.length - 1];

/** Renders the panel and lets the page's playback land, which it loads after the first render. */
async function renderPanel() {
  const result = render(<MainPanel />);
  await act(() => getAppSession().audio());
  return result;
}

/**
 * The footer's strips draw one frame on mount; nothing schedules the next, and no canvas is real here. Returns the restore.
 * Every case stubs it (the full footer is everyone's now); a case may stub it again, and only the outermost restore undoes it.
 */
let canvasStubs = 0;
let undoCanvas: (() => void) | null = null;
function stubCanvas(): () => void {
  if (canvasStubs++ === 0) {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    undoCanvas = () => {
      getContext.mockRestore();
      vi.unstubAllGlobals();
    };
  }
  return () => {
    if (--canvasStubs === 0) undoCanvas?.();
  };
}
let restoreCaseCanvas: () => void = () => {};

/** Clicks the main action and waits, inside act, until the run's state says `done`. */
async function click(container: HTMLElement, done: () => void): Promise<void> {
  await act(async () => {
    fireEvent.click(mainAction(container));
    await vi.waitFor(done);
  });
}

/** Clicks Start and waits for the run to be live. */
async function start(container: HTMLElement): Promise<void> {
  await click(container, () => expect(runner().state.getState().phase).toBe('running'));
}

/** Plays the fake's first exchange and lets the view draw it. */
function playFirstExchange(): void {
  act(() => { clock.advance(2500); });
  act(() => { clock.advance(VIEW_INTERVAL_MS); });
}

async function stop(): Promise<void> {
  await act(async () => {
    await runner().stop();
    await runner().settled();
  });
}

beforeAll(async () => {
  await useProviderStore.getState().load(fakeProvider);
  runsOn('fake');
  // The session's own analytics (the runner's events) reach the page through its bridge.
  getAppSession().setBridges({ track: trackEvent as unknown as AnalyticsPort['track'] });
});

afterEach(() => restoreCaseCanvas());

beforeEach(async () => {
  restoreCaseCanvas = stubCanvas();
  // The page's one session outlives each case: no run, no conversation, no last end.
  await runner().stop();
  await runner().settled();
  runner().clear();
  runner().state.setState({ phase: 'idle' }, true);
  clock.advance(VIEW_INTERVAL_MS);
  useProviderStore.getState().updateSettings(fakeProvider, { checkFails: false });
  useTurnModeStore.setState({ turnMode: 'auto' });
  useSettingsStore.setState({ uiMode: 'basic', keepReplayAudio: false, subtitleModeActive: false });
  useAudioStore.setState({ mode: 'speaker', participantSources: [], selectedParticipantSource: useAudioStore.getInitialState().selectedParticipantSource });
  env.extension = false;
  env.electron = false;
  usePanelNotesStore.setState({ notes: [] });
  modal.calls.length = 0;
  trackEvent.mockClear();
  // Answers as the real gate does, unless a case says otherwise.
  replayBlockedSpy.mockReset();
  replayBlockedSpy.mockImplementation(gate.actual!);
});

// First in the file: the page's session keeps its playback once loaded, and
// this case needs the page's first load to fail.
describe('MainPanel before its playback has loaded', () => {
  it('asks for the playback again when the phase moves, and picks it up', async () => {
    load.failures = 1;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<MainPanel />);
      await act(async () => {
        await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('The playback did not load'), expect.anything()));
      });
      // No playback, no capture: the echo notice has nothing to listen to.
      expect(capture.echo.onNotice).not.toHaveBeenCalled();

      // A start retries the load (the runner's own call); the panel asks again when the phase moves.
      act(() => { runner().state.setState({ phase: 'starting', participantSpeech: false, step: 'checking' }, true); });
      // The load the panel's own call began: its answer reaches the panel first.
      await act(() => getAppSession().audio());
      expect(capture.echo.onNotice).toHaveBeenCalledWith(expect.any(Function));
    } finally {
      error.mockRestore();
      act(() => { runner().state.setState({ phase: 'idle' }, true); });
    }
  });
});

describe('MainPanel', () => {
  it('draws the empty state and a Start before anything has happened', async () => {
    const { container } = await renderPanel();
    expect(container.querySelector('.conversation-display .empty-state')?.textContent).toContain('simplePanel.startToBegin');
    expect(mainAction(container)).not.toBeNull();
    expect(mainAction(container).disabled).toBe(false);
    expect(mainAction(container).textContent).toContain('mainPanel.startSession');
  });

  // Roadmap 1e-3a: "or the page runs two punctuation runtimes". The old
  // panel built its own (`useSegmentationRuntime`); this one uses the root's.
  it("constructs no punctuation runtime of its own: the page's one is the root's", async () => {
    await renderPanel();
    const { results } = vi.mocked(PunctuationRuntime).mock;
    expect(results).toHaveLength(1);
    expect(results[0].value).toBe(getAppSession().punctuation.runtime);
  });

  it("starts the root runner and draws the run's rows, with the export menu", async () => {
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    expect(container.querySelectorAll('.conversation-list .conversation-row').length).toBeGreaterThan(0);
    expect(rowTexts(container)).toContain('Hello, how are you?');
    expect(container.querySelector('.conversation-toolbar .export-btn')).not.toBeNull();
    await stop();
  });

  // Ruling 11: a click while the provider's entry loads is not refused as
  // "no provider" — Start honors the gate even when the click beat the
  // render that would have turned the button off.
  it('never starts while the gate is shut, even from a click that beat its render', async () => {
    const { container } = await renderPanel();
    try {
      await act(async () => {
        // Selected, not loaded: the gate shuts, and the button is not drawn off yet.
        runsOn('local_inference');
        expect(getAppSession().subtitle.get().canStart).toBe(false);
        expect(mainAction(container).disabled).toBe(false);
        fireEvent.click(mainAction(container));
      });
      expect(runner().state.getState()).toEqual({ phase: 'idle' });
    } finally {
      act(() => { runsOn('fake'); });
    }
  });

  // A session never starts on half-applied settings: Start is off while a preset is being switched to.
  it('keeps Start off while a preset switch is under way', async () => {
    const { container } = await renderPanel();
    expect(mainAction(container).disabled).toBe(false);
    try {
      act(() => { usePresetStore.setState({ busy: true }); });
      expect(mainAction(container).disabled).toBe(true);
    } finally {
      act(() => { usePresetStore.setState({ busy: false }); });
    }
    expect(mainAction(container).disabled).toBe(false);
  });

  it('keeps the conversation after Stop, and the clear button empties it', async () => {
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    await click(container, () => expect(runner().state.getState().phase).toBe('idle'));
    await act(() => runner().settled());
    expect(container.querySelectorAll('.conversation-list .conversation-row').length).toBeGreaterThan(0);

    fireEvent.click(container.querySelector('.clear-conversation-btn') as HTMLButtonElement);
    expect(runner().conversation.snapshot().every((leg) => leg.segments.length === 0)).toBe(true);
    act(() => { clock.advance(VIEW_INTERVAL_MS); });
    expect(container.querySelector('.conversation-display .empty-state')).not.toBeNull();
  });

  it('offers typed text while the speaker leg is live, and sends it through the runner', async () => {
    const { container } = await renderPanel();
    expect(container.querySelector('.text-input')).toBeNull();
    await start(container);
    const input = container.querySelector('.text-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    fireEvent.change(input, { target: { value: 'hi' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => { clock.advance(VIEW_INTERVAL_MS); });
    // The fake answers typed text with a row of its own and its translation.
    expect(rowTexts(container)).toEqual(expect.arrayContaining(['hi', '«hi»']));
    expect(trackEvent).toHaveBeenCalledWith('text_input_sent', expect.objectContaining({ provider: 'fake', text_length: 2 }));

    await click(container, () => expect(runner().state.getState().phase).toBe('idle'));
    await act(() => runner().settled());
    expect(container.querySelector('.text-input')).toBeNull();
  });

  it('holds a turn with the Space key under push-to-talk', async () => {
    useTurnModeStore.setState({ turnMode: 'push-to-talk' });
    const { container } = await renderPanel();
    expect(container.querySelector('.push-to-talk-button')).toBeNull();
    await start(container);
    const hold = () => container.querySelector('.push-to-talk-button span')?.textContent;
    expect(hold()).toBe('mainPanel.pushToTalk');

    fireEvent.keyDown(window, { code: 'Space' });
    expect(hold()).toBe('mainPanel.release');
    act(() => { clock.advance(300); });
    fireEvent.keyUp(window, { code: 'Space' });
    expect(hold()).toBe('mainPanel.pushToTalk');
    // The run counts a release only for a turn it had open: the press reached it.
    expect(trackEvent).toHaveBeenCalledWith('push_to_talk_used', expect.objectContaining({ mode: 'push-to-talk', hold_duration_ms: 300 }));
    await stop();
  });

  // Ruling 16: both follow the speaker leg being live, not the run alone.
  // The web has no participant leg to run (the gate refuses it), so the
  // runner's store is set as a run on the desktop would leave it.
  it('offers neither the hold button nor typed text while the speaker leg is not live', async () => {
    useTurnModeStore.setState({ turnMode: 'push-to-talk' });
    const { container } = await renderPanel();
    for (const legs of [{ participant: 'live' }, { speaker: 'reconnecting', participant: 'live' }] as const) {
      act(() => { runner().state.setState({ phase: 'running', participantSpeech: false, since: 0, legs }, true); });
      expect(container.querySelector('[data-tour="main-action"]')?.textContent).toContain('mainPanel.endSession');
      expect(container.querySelector('.push-to-talk-button')).toBeNull();
      expect(container.querySelector('.text-input')).toBeNull();
    }
    act(() => { runner().state.setState({ phase: 'idle' }, true); });
  });

  // Settings are locked while a run is live, so the stored ones are the run's.
  it("offers typed text only when the provider takes it with the stored settings (Live Translate takes none)", async () => {
    const textInput = vi.spyOn(FAKE_WHOLE, 'textInput').mockReturnValue(false);
    try {
      const { container } = await renderPanel();
      act(() => { runner().state.setState({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } }, true); });
      expect(container.querySelector('[data-tour="main-action"]')?.textContent).toContain('mainPanel.endSession');
      expect(container.querySelector('.text-input')).toBeNull();
      expect(textInput).toHaveBeenCalledWith(useProviderStore.getState().entries.fake!.settings);
    } finally {
      textInput.mockRestore();
      act(() => { runner().state.setState({ phase: 'idle' }, true); });
    }
  });

  it('draws why a refused start did not happen as the status line, in words, with no action for a code with no Settings target', async () => {
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    await stop();

    act(() => { useProviderStore.getState().updateSettings(fakeProvider, { checkFails: true }); });
    await click(container, () => expect(runner().state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'refused' } }));

    const list = container.querySelector('.conversation-list') as HTMLElement;
    // A refused start keeps the last conversation; the status line says why, outside the list.
    expect(list.querySelectorAll('.conversation-row').length).toBeGreaterThan(0);
    expect(list.querySelector('.sys-row')).toBeNull();
    const line = container.querySelector('.status-line');
    // The live gate (the provider is known unready now) outranks the refusal it caused.
    expect(line?.getAttribute('data-status')).toBe('unready:message');
    expect(line?.querySelector('.status-line__text')?.textContent).toContain('The fake reports not ready');
    expect(container.querySelector('.status-line__action')).toBeNull();
  });

  it("disables every replay while the gate says so, and hands the gate the run, the platform and Other's source", async () => {
    replayBlockedSpy.mockReturnValue(true);
    useSettingsStore.setState({ keepReplayAudio: true });
    useAudioStore.setState({ selectedParticipantSource: { deviceId: 'app:42', label: 'Meeting app' } });
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('.row-play-btn')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('mainPanel.replayBlockedWholeSystem');
    }
    const [input] = replayBlockedSpy.mock.lastCall!;
    expect(input.run).toBe(runner().state.getState());
    expect(input.platform).toBe('web');
    expect(input.participantSourceId).toBe(useAudioStore.getState().selectedParticipantSource?.deviceId);
    expect(input.participantSourceId).toBe('app:42');
    await stop();
  });

  it('opens the Screen Recording modal on a loopback denial, with the application note, and reopens it from the status line', async () => {
    useAudioStore.setState({ participantSources: [{ deviceId: 'system', label: 'System' }, { deviceId: 'app:1', label: 'App' }] });
    const { container } = await renderPanel();
    expect(lastModal()).toMatchObject({ isOpen: false, type: null });

    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'loopback_denied', message: 'm', leg: 'participant' } } }, true);
    });
    expect(lastModal()).toMatchObject({ isOpen: true, type: 'screen-recording-denied', note: 'audioPanel.screenRecordingHasAlternative' });

    act(() => { lastModal().onClose(); });
    expect(lastModal()).toMatchObject({ isOpen: false, type: null });

    const line = container.querySelector('.status-line');
    expect(line?.getAttribute('data-status')).toBe('last-end:loopback_denied');
    expect(line?.querySelector('.status-line__text')?.textContent).toBe('notices.loopback_denied');
    expect(container.querySelector('.sys-row')).toBeNull();
    const actions = container.querySelectorAll<HTMLButtonElement>('.status-line__action');
    expect(actions.length).toBe(1);
    expect(actions[0].textContent).toBe('audioPanel.openSystemSettings');
    fireEvent.click(actions[0]);
    expect(lastModal()).toMatchObject({ isOpen: true, type: 'screen-recording-denied' });
  });

  it("opens Windows' microphone privacy page from the status line when Windows keeps Sokuji off the microphone (spec 2026-10-13 §3)", async () => {
    const { container } = await renderPanel();
    // After the render: the listeners the panel mounts need the whole bridge, the click only `invoke`.
    const invoke = vi.fn();
    env.electron = true;
    (window as unknown as { electron: { invoke: typeof invoke } }).electron = { invoke };
    try {
      act(() => {
        runner().state.setState({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'mic_blocked', message: 'm', leg: 'speaker' } } }, true);
      });
      expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:mic_blocked');
      const actions = container.querySelectorAll<HTMLButtonElement>('.status-line__action');
      expect(actions.length).toBe(1);
      expect(actions[0].textContent).toBe('audioPanel.openSystemSettings');
      fireEvent.click(actions[0]);
      expect(invoke).toHaveBeenCalledWith('open-windows-settings', 'microphone-privacy');
      expect(lastModal()).toMatchObject({ isOpen: false });
    } finally {
      env.electron = false;
      delete (window as unknown as { electron?: unknown }).electron;
    }
  });

  it('leaves the note out when no application is on offer', async () => {
    await renderPanel();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'loopback_denied', message: 'm', leg: 'participant' } } }, true);
    });
    expect(lastModal()).toMatchObject({ isOpen: true, type: 'screen-recording-denied', note: null });
  });

  it('draws the advanced footer: both input strips, the output strip on the virtual bus, and the debug button', async () => {
    const restoreCanvas = stubCanvas();
    const meter = vi.spyOn(playback, 'meter');
    try {
      useAudioStore.setState({ mode: 'both' });
      const { container } = await renderPanel();
      expect(container.querySelector('.control-footer.advanced')).not.toBeNull();
      expect(container.querySelector('.control-footer.basic')).toBeNull();
      expect(container.querySelectorAll('.waveform-input-group .waveform-strip').length).toBe(2);
      expect(container.querySelector('.waveform-strip--output')).not.toBeNull();
      expect(container.querySelector('.debug-button')).not.toBeNull();
      // What the meeting hears (ruling 3), from the loaded playback.
      expect(meter).toHaveBeenCalledWith('virtual');
      expect(meter.mock.calls.every(([bus]) => bus === 'virtual')).toBe(true);
    } finally {
      meter.mockRestore();
      restoreCanvas();
    }
  });

  // One settings page, no Quick or Advanced layout (settings page plan, ruling 4): a stored 'basic' is read and ignored.
  it("everyone gets today's full footer with the language pair at the right", async () => {
    const restoreCanvas = stubCanvas();
    const navigate = vi.fn();
    const original = useSettingsStore.getState().navigateToSettings;
    useSettingsStore.setState({ uiMode: 'basic', navigateToSettings: navigate });
    try {
      const { container } = await renderPanel();
      expect(container.querySelector('.control-footer.advanced')).not.toBeNull();
      expect(container.querySelector('.control-footer.basic')).toBeNull();
      fireEvent.click(container.querySelector<HTMLElement>('.control-footer .language-pair')!);
      expect(navigate).toHaveBeenCalledWith('languages');
    } finally {
      act(() => { useSettingsStore.setState({ navigateToSettings: original }); });
      restoreCanvas();
    }
  });

  it("gives a notice whose code has a Settings target that section's button", async () => {
    const navigate = vi.fn();
    const original = useSettingsStore.getState().navigateToSettings;
    useSettingsStore.setState({ navigateToSettings: navigate });
    try {
      const { container } = await renderPanel();
      act(() => {
        runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'no_microphone', message: 'm', leg: 'speaker' } } }, true);
      });
      expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:no_microphone');
      const actions = container.querySelectorAll<HTMLButtonElement>('.status-line__action');
      expect(actions.length).toBe(1);
      expect(actions[0].textContent).toBe('settings.title');
      fireEvent.click(actions[0]);
      expect(navigate).toHaveBeenCalledWith('microphone');
    } finally {
      act(() => { useSettingsStore.setState({ navigateToSettings: original }); });
    }
  });

  // The line's key names an end by its code: a later end must not show an earlier one's action.
  it("gives each end its own action, not the one the panel drew for an earlier end", async () => {
    const { container } = await renderPanel();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'not_ready', message: 'm' } } }, true);
    });
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:not_ready');
    expect(container.querySelector('.status-line__action')).toBeNull();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'no_microphone', message: 'm', leg: 'speaker' } } }, true);
    });
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:no_microphone');
    expect(container.querySelector('.status-line__action')?.textContent).toBe('settings.title');
  });

  // Today's toggle (`MainPanel.tsx:3543-3551`): the playing item's button stops it.
  it('stops the replay that is playing when its button is clicked again', async () => {
    useSettingsStore.setState({ keepReplayAudio: true });
    const replay = vi.spyOn(playback, 'replay');
    const stopReplay = vi.spyOn(playback, 'stopReplay');
    try {
      const { container } = await renderPanel();
      await start(container);
      playFirstExchange();
      await stop();
      const button = container.querySelector<HTMLButtonElement>('.row-play-btn')!;
      expect(button.disabled).toBe(false);

      fireEvent.click(button);
      expect(replay).toHaveBeenCalledTimes(1);
      const [leg, line] = replay.mock.calls[0];
      // The line's one segment (an exchange's line holds its sentences, in order).
      expect(line).toHaveLength(1);
      const segment = (line as readonly { ref: number }[])[0];
      // The replay queue plays that segment: karaoke says so, and the row shows it.
      act(() => { replayQueue.play(`${leg}:${segment.ref}:0`); });
      expect(button.classList.contains('playing')).toBe(true);

      fireEvent.click(button);
      expect(stopReplay).toHaveBeenCalledTimes(1);
      expect(replay).toHaveBeenCalledTimes(1);
    } finally {
      act(() => { replayQueue.play(null); });
      replay.mockRestore();
      stopReplay.mockRestore();
    }
  });

  // The end stays on the runner (the subtitle surfaces read it); Clear dismisses the panel's line for it.
  it("clears a failed start's line, and draws a later end again", async () => {
    const { container } = await renderPanel();
    const clear = () => container.querySelector('.clear-conversation-btn') as HTMLButtonElement;
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'start_failed', message: 'socket closed' } } }, true);
    });
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:start_failed');
    expect(container.querySelector('.sys-row')).toBeNull();
    expect(clear().disabled).toBe(false);

    fireEvent.click(clear());
    expect(container.querySelector('.status-line')).toBeNull();
    expect(container.querySelector('.conversation-display .empty-state')).not.toBeNull();
    expect(clear().disabled).toBe(true);

    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'start_failed', message: 'socket closed again' } } }, true);
    });
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:start_failed');
  });

  it("clears a refused start's line with the conversation it kept", async () => {
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    await stop();
    act(() => { useProviderStore.getState().updateSettings(fakeProvider, { checkFails: true }); });
    await click(container, () => expect(runner().state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'refused' } }));
    expect(container.querySelectorAll('.conversation-list .conversation-row').length).toBeGreaterThan(0);
    expect(container.querySelector('.sys-row')).toBeNull();

    fireEvent.click(container.querySelector('.clear-conversation-btn') as HTMLButtonElement);
    act(() => { clock.advance(VIEW_INTERVAL_MS); });
    expect(container.querySelector('.conversation-list')).toBeNull();
    // The gate is still shut (the provider is unready now): that line is a live condition, not the end Clear hid.
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('unready:message');
    expect(container.querySelector('.conversation-display .empty-state')).not.toBeNull();
  });

  it('shows why Start is off as the status line, not as a tooltip (spec 2026-10-05 §3)', async () => {
    // The web has no participant leg to run: the start gate refuses it, which makes the subtitle session's idle `unready`.
    useAudioStore.setState({ mode: 'participant' });
    const { container } = await renderPanel();
    expect(getAppSession().subtitle.get().canStart).toBe(false);
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('unready:participant_source_unavailable');
    expect(mainAction(container).disabled).toBe(true);
    expect(mainAction(container).getAttribute('title')).toBeNull();
    expect(container.querySelector('.tooltip')).toBeNull();
  });

  it('mounts the status line directly above the advanced footer', async () => {
    const restoreCanvas = stubCanvas();
    try {
      useAudioStore.setState({ mode: 'participant' });
      const { container } = await renderPanel();
      const line = container.querySelector('.status-line');
      expect(line).not.toBeNull();
      expect(line!.nextElementSibling?.matches('.control-footer.advanced')).toBe(true);
    } finally {
      restoreCanvas();
    }
  });

  it('reports a detected echo with its levels', async () => {
    await renderPanel();
    act(() => { capture.echo.onNotice.mock.lastCall![0]({ cause: 'meeting-echo', lagMs: 120.4, rho: 0.8, probeDb: -41.26, echoDb: -47.64 }); });
    expect(trackEvent).toHaveBeenCalledWith('echo_detected', { cause: 'meeting-echo', lag_ms: 120, probe_db: -41, echo_db: -48 });
  });

  it('dismissing the echo line hides it', async () => {
    const { container } = await renderPanel();
    act(() => { capture.echo.onNotice.mock.lastCall![0]({ cause: 'tts-echo', lagMs: 120, rho: 0.8, probeDb: -30, echoDb: -32 }); });
    expect(container.querySelector('[data-status="echo:tts-echo"]')).not.toBeNull();
    fireEvent.click(container.querySelector('.status-line__dismiss')!);
    expect(container.querySelector('.status-line')).toBeNull();
  });

  it('dismissing the subtitle-entry hint clears it from the store', async () => {
    // The hint is a running line (Ruling 11); a selected input, or the line is the microphone wait, which outranks it.
    const selected = useAudioStore.getState().selectedInputDevice;
    useAudioStore.setState({ selectedInputDevice: { deviceId: 'mic', label: 'Mic', isVirtual: false } as never });
    const { container } = await renderPanel();
    try {
      act(() => {
        runner().state.setState({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } }, true);
        useSubtitleStore.setState({ entryHint: 'refresh' });
      });
      expect(container.querySelector('[data-status="subtitle-entry"]')).not.toBeNull();
      fireEvent.click(container.querySelector('.status-line__dismiss')!);
      expect(useSubtitleStore.getState().entryHint).toBeNull();
    } finally {
      act(() => {
        runner().state.setState({ phase: 'idle' }, true);
        useAudioStore.setState({ selectedInputDevice: selected });
      });
    }
  });

  it('the wait for a microphone is the line', async () => {
    const selected = useAudioStore.getState().selectedInputDevice;
    useAudioStore.setState({ selectedInputDevice: null });
    try {
      const { container } = await renderPanel();
      act(() => { runner().state.setState({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } }, true); });
      expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('mic-waiting');
    } finally {
      act(() => {
        runner().state.setState({ phase: 'idle' }, true);
        useAudioStore.setState({ selectedInputDevice: selected });
      });
    }
  });

  // Ruling 16's toggle: a second press stops the tone, even one still decoding.
  it('stops the test tone on a second press: a playing one ends, a decoding one never plays', async () => {
    const restoreCanvas = stubCanvas();
    const preview = vi.spyOn(playback, 'preview');
    const stopPreview = vi.spyOn(playback, 'stopPreview');
    // `AppAudio.testTone`'s contract: decode, then play unless the press's signal aborted meanwhile.
    let decoded!: (clip: { audio: Float32Array; sampleRate: number }) => void;
    const decode = new Promise<{ audio: Float32Array; sampleRate: number }>((resolve) => { decoded = resolve; });
    tone.testTone.mockImplementation(async (signal?: AbortSignal) => {
      const clip = await decode;
      if (signal?.aborted) return;
      await playback.preview(clip);
    });
    try {
      const { container } = await renderPanel();
      const debug = () => container.querySelector('.debug-button') as HTMLButtonElement;

      // Pressed, then pressed again while the tone still decodes.
      fireEvent.click(debug());
      expect(debug().classList.contains('active')).toBe(true);
      fireEvent.click(debug());
      expect(debug().classList.contains('active')).toBe(false);
      const [firstPress] = tone.testTone.mock.calls[0];
      expect(firstPress?.aborted).toBe(true);
      const clip = { audio: new Float32Array(8), sampleRate: 24000 };
      await act(async () => { decoded(clip); });
      expect(preview).not.toHaveBeenCalled();

      // Pressed once more: it plays; a second press stops it.
      let ended!: () => void;
      preview.mockImplementation(() => new Promise<void>((resolve) => { ended = resolve; }));
      stopPreview.mockImplementation(() => ended());
      await act(async () => { fireEvent.click(debug()); });
      expect(preview).toHaveBeenCalledWith(clip);
      expect(debug().classList.contains('active')).toBe(true);
      await act(async () => { fireEvent.click(debug()); });
      expect(stopPreview).toHaveBeenCalled();
      expect(debug().classList.contains('active')).toBe(false);
      expect(tone.testTone.mock.calls[1][0]?.aborted).toBe(true);
    } finally {
      tone.testTone.mockReset();
      tone.testTone.mockImplementation(async () => {});
      preview.mockRestore();
      stopPreview.mockRestore();
      restoreCanvas();
    }
  });

  it("draws the extension's overlay placeholder in place of the list, and no toolbar while idle with nothing to show", async () => {
    env.extension = true;
    useSettingsStore.setState({ subtitleModeActive: true });
    const { container } = await renderPanel();
    expect(container.querySelector('.empty-state')?.textContent).toContain('mainPanel.subtitleTakeover');
    expect(container.querySelector('.conversation-list')).toBeNull();
    expect(container.querySelector('.conversation-toolbar')).toBeNull();
  });

  // Electron's takeover covers the whole window (MainLayout), so its panel draws on as usual.
  it('draws the list as usual in subtitle mode outside the extension', async () => {
    useSettingsStore.setState({ subtitleModeActive: true });
    const { container } = await renderPanel();
    expect(container.querySelector('.empty-state')?.textContent).toContain('simplePanel.startToBegin');
    expect(container.querySelector('.conversation-toolbar')).not.toBeNull();
  });
});

describe('panel notes (spec 2026-10-05 §5)', () => {
  afterEach(() => { delete (window as unknown as { electron?: unknown }).electron; });

  it('draws a note after the conversation as a system row with its own action', async () => {
    const invoke = vi.fn();
    usePanelNotesStore.getState().add({ severity: 'info', code: 'autosave_saved', message: 'saved', params: { filename: 'a.txt' }, action: { kind: 'show-in-folder', dir: '/d' } });
    const { container } = await renderPanel();
    // After the render: the update listeners the panel mounts need the whole bridge, the click only `invoke`.
    env.electron = true;
    (window as unknown as { electron: { invoke: typeof invoke } }).electron = { invoke };
    const row = container.querySelector('.sys-row--info');
    expect(row).not.toBeNull();
    fireEvent.click(row!.querySelector('.sys-row__action')!);
    expect(invoke).toHaveBeenCalledWith('open-directory', '/d');
  });

  it('an expired transient note leaves Clear off over an empty list', async () => {
    usePanelNotesStore.getState().add({ severity: 'info', code: 'export_copied', message: 'copied', lifetime: 'transient' }, Date.now() - TRANSIENT_NOTICE_MS - 1);
    const { container } = await renderPanel();
    expect(container.querySelector('.sys-row--info')).toBeNull();
    expect((container.querySelector('.clear-conversation-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  // Ruling 8 (final review C1): the overlay draws L1 only, so while it runs the panel's
  // placeholder carries the notes under it — the one place they show.
  it("draws a note under the extension overlay's placeholder while the overlay runs", async () => {
    env.extension = true;
    useSettingsStore.setState({ subtitleModeActive: true });
    usePanelNotesStore.getState().add({ severity: 'info', code: 'export_copied', message: 'copied', lifetime: 'transient' });
    const { container } = await renderPanel();
    try {
      act(() => { runner().state.setState({ phase: 'running', participantSpeech: false, since: 0, legs: { speaker: 'live' } }, true); });
      const placeholder = container.querySelector('.conversation-display > .empty-state')!;
      expect(placeholder.querySelector('p')?.textContent).toContain('mainPanel.subtitleTakeover');
      const row = placeholder.querySelector('.sys-row--info');
      expect(row).not.toBeNull();
      expect(placeholder.querySelector('p')!.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      act(() => { runner().state.setState({ phase: 'idle' }, true); });
    }
  });

  it('Clear removes the notes with the conversation', async () => {
    usePanelNotesStore.getState().add({ severity: 'info', code: 'export_copied', message: 'copied', lifetime: 'transient' });
    const { container } = await renderPanel();
    expect(container.querySelector('.sys-row--info')).not.toBeNull();
    fireEvent.click(container.querySelector('.clear-conversation-btn')!);
    expect(usePanelNotesStore.getState().notes).toEqual([]);
  });
});

describe('the saved row (③ Saved to History)', () => {
  const savedRow = () => usePanelNotesStore.getState().add({ severity: 'info', code: 'saved_to_history', message: 'Saved to History.', prompt: 'saved_to_history', action: { kind: 'open-history', recordId: 'rec1' } });
  beforeEach(() => {
    vi.mocked(appTrack).mockClear();
    useFeaturePrompts.setState({ loaded: true, flags: DEFAULT_FLAGS });
  });
  afterEach(() => {
    useLayoutStore.setState({ historyOpen: false, historyRecord: null, historyImport: false });
    useFeaturePrompts.setState(useFeaturePrompts.getInitialState(), true);
  });

  it('opens History at the record from the saved row, and ends the row', async () => {
    savedRow();
    const { container } = await renderPanel();
    expect(container.querySelector('.sys-row__action')?.textContent).toBe('prompts.savedRow.open');
    fireEvent.click(container.querySelector('.sys-row__action')!);
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, historyRecord: 'rec1' });
    expect(useFeaturePrompts.getState().flags.savedRowDismissed).toBe(true);
    expect(usePanelNotesStore.getState().notes).toEqual([]);
    expect(container.querySelector('.sys-row')).toBeNull();
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'saved_to_history', action: 'open_record' });
    expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'saved_row' });
  });

  it('takes the saved row away with its ×', async () => {
    savedRow();
    const { container } = await renderPanel();
    const row = container.querySelector<HTMLElement>('.sys-row')!;
    fireEvent.click(within(row).getByRole('button', { name: 'common.dismiss' }));
    expect(usePanelNotesStore.getState().notes).toEqual([]);
    expect(container.querySelector('.sys-row')).toBeNull();
    expect(useFeaturePrompts.getState().flags.savedRowDismissed).toBe(true);
    expect(appTrack).toHaveBeenCalledWith('prompt_dismissed', { prompt: 'saved_to_history' });
    expect(useLayoutStore.getState().historyOpen).toBe(false);
  });

  it('gives a note that is not a prompt no ×', async () => {
    usePanelNotesStore.getState().add({ severity: 'info', code: 'autosave_saved', message: 'saved', params: { filename: 'a.txt' }, action: { kind: 'show-in-folder', dir: '/d' } });
    const { container } = await renderPanel();
    const row = container.querySelector<HTMLElement>('.sys-row')!;
    expect(within(row).getAllByRole('button')).toHaveLength(1);
  });
});

describe('the idle hint (② live notes, before a meeting)', () => {
  beforeEach(() => {
    env.electron = true;
    useFeaturePrompts.setState({ slot: 'live_notes_idle', facts: testFacts() });
  });
  afterEach(() => {
    useFeaturePrompts.setState(useFeaturePrompts.getInitialState(), true);
  });

  it('sits in the footer’s flow above the status line, never in the conversation’s area', async () => {
    act(() => { useProviderStore.getState().updateSettings(fakeProvider, { checkFails: true }); });
    const { container } = await renderPanel();
    // A refused start leaves the status line at idle.
    await click(container, () => expect(runner().state.getState()).toMatchObject({ phase: 'idle', lastEnd: { reason: 'refused' } }));
    const hint = container.querySelector('.main-panel > .prompt-hint');
    expect(hint).toHaveTextContent('prompts.liveNotesIdle.text');
    expect(container.querySelector('.conversation-area .prompt-hint')).toBeNull();
    expect(hint?.previousElementSibling).toHaveClass('conversation-area');
    expect(hint?.nextElementSibling).toHaveClass('status-line');
    expect(container.querySelector('.main-panel > .prompt-hint ~ .control-footer')).not.toBeNull();
  });
});

describe('Top up (spec 2026-11-23: one click to the billing page)', () => {
  let open: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { open = vi.spyOn(window, 'open').mockImplementation(() => null); });
  afterEach(() => { open.mockRestore(); });

  it("opens the billing page from the status line's Top up, not the account popover, and says where it was clicked", async () => {
    const { container } = await renderPanel();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'insufficient_balance', message: 'm' } } }, true);
    });
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:insufficient_balance');
    const action = container.querySelector<HTMLButtonElement>('.status-line__action')!;
    expect(action.textContent).toBe('common.topUp');
    fireEvent.click(action);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(String(open.mock.calls[0][0])).toMatch(/\/dashboard\/billing$/);
    expect(trackEvent).toHaveBeenCalledWith('top_up_clicked', { source: 'status_line' });
    expect(useSettingsStore.getState().accountPopoverRequested).toBe(false);
  });

  it("re-checks the session when the one-time token says it is gone, as the popover does, and opens nothing", async () => {
    const { container } = await renderPanel();
    // The token endpoint's 401, as openSitePage reports it (its own tests cover how it reads one).
    vi.mocked(openSitePage).mockImplementationOnce(async (_path, deps) => { deps.onSessionExpired(); return 'session-expired'; });
    vi.mocked(refreshSession).mockClear();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'insufficient_balance', message: 'm' } } }, true);
    });
    fireEvent.click(container.querySelector<HTMLButtonElement>('.status-line__action')!);
    await vi.waitFor(() => expect(refreshSession).toHaveBeenCalledTimes(1));
    expect(trackEvent).toHaveBeenCalledWith('session_expired_detected', { source: 'one_time_token' });
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the organization's wallet on the billing page when an organization's owner tops up", async () => {
    const { container } = await renderPanel();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'org_insufficient_balance', message: 'm', params: { organization: 'Acme', role: 'owner' } } } }, true);
    });
    fireEvent.click(container.querySelector<HTMLButtonElement>('.status-line__action')!);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(String(open.mock.calls[0][0])).toMatch(/\/dashboard\/billing\?subject=organization$/);
  });

  it("opens the billing page from a row's Top up, as a notice", async () => {
    usePanelNotesStore.getState().add({ severity: 'error', code: 'budget_exhausted', message: 'used up', action: { kind: 'top-up' } });
    const { container } = await renderPanel();
    fireEvent.click(container.querySelector('.sys-row')!.querySelector('.sys-row__action')!);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(String(open.mock.calls[0][0])).toMatch(/\/dashboard\/billing$/);
    expect(trackEvent).toHaveBeenCalledWith('top_up_clicked', { source: 'notice' });
  });

  it('counts a start the balance blocks, once each time the status line begins saying so', async () => {
    const { container, rerender } = await renderPanel();
    expect(trackEvent).not.toHaveBeenCalledWith('start_blocked', expect.anything());
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'insufficient_balance', message: 'm' } } }, true);
    });
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('last-end:insufficient_balance');
    rerender(<MainPanel />);
    const blocked = () => trackEvent.mock.calls.filter(([name]) => name === 'start_blocked');
    expect(blocked()).toEqual([['start_blocked', { reason: 'insufficient_balance' }]]);
    // The line goes away and comes back: counted again.
    act(() => { runner().state.setState({ phase: 'idle' }, true); });
    expect(container.querySelector('.status-line')).toBeNull();
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'refused', notice: { code: 'insufficient_balance', message: 'm' } } }, true);
    });
    expect(blocked()).toHaveLength(2);
    // A refusal that is not about money is not counted.
    act(() => {
      runner().state.setState({ phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'no_microphone', message: 'm' } } }, true);
    });
    expect(blocked()).toHaveLength(2);
  });
});

describe('the ears strip (face-to-face)', () => {
  // The fake offers face-to-face for these cases only, on a pair that reverses (D20).
  let pair: LanguagePair;
  beforeEach(() => {
    Object.assign(FAKE_WHOLE, { faceToFace: true });
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    pair = useProviderStore.getState().entries.fake!.pair;
    useProviderStore.getState().setPair(fakeProvider, { source: 'en', target: 'ja' });
  });
  afterEach(() => {
    delete (FAKE_WHOLE as { faceToFace?: boolean }).faceToFace;
    delete (FAKE_WHOLE as { participantSpeech?: boolean }).participantSpeech;
    // The panel is still mounted here: its cleanup runs after this hook.
    act(() => {
      useProviderStore.getState().setPair(fakeProvider, pair);
      useAudioStore.setState({ otherSide: useAudioStore.getInitialState().otherSide });
      useSettingsStore.setState({ textOnly: false });
      useRoutingStore.setState({ participantSpeech: null });
    });
  });

  it('sits directly above the control footer beside me, and is gone in a meeting and under Text Only', async () => {
    const restoreCanvas = stubCanvas();
    try {
      const { container } = await renderPanel();
      const strip = container.querySelector('.ears-legend');
      expect(strip).not.toBeNull();
      expect(strip!.nextElementSibling?.matches('.control-footer.advanced')).toBe(true);
      expect(container.querySelector('.control-footer .ears-legend')).toBeNull();

      act(() => { useAudioStore.setState({ otherSide: 'meeting' }); });
      expect(container.querySelector('.ears-legend')).toBeNull();

      // Text Only silences mine; theirs keeps playing on auto until its switch is off.
      act(() => { useAudioStore.setState({ otherSide: 'beside' }); useSettingsStore.setState({ textOnly: true }); useRoutingStore.setState({ participantSpeech: false }); });
      expect(container.querySelector('.ears-legend')).toBeNull();
    } finally {
      restoreCanvas();
    }
  });

  // The run's shape and capture are frozen at Start; the routing reads the other side live.
  it('locks the other side in the popover while a run is live, and frees it when idle', async () => {
    const { container } = await renderPanel();
    const openPopover = () => fireEvent.click(container.querySelector('.mode-picker__segment--active')!);
    const radios = () => [...document.querySelectorAll<HTMLInputElement>('.other-side-choice input[type="radio"]')];
    openPopover();
    expect(radios()).toHaveLength(2);
    expect(radios().every((r) => !r.disabled)).toBe(true);
    openPopover(); // closes it

    await start(container);
    openPopover();
    expect(radios()).toHaveLength(2);
    expect(radios().every((r) => r.disabled)).toBe(true);
    expect(radios()[0].closest('label')?.getAttribute('title')).toBe('modePicker.switchDisabled');
    openPopover();
    await stop();
  });

  it('keeps Start and the mode picker off while a try of the latency trial runs, and says why', async () => {
    const state = createStore<TrialState>(() => ({ phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null }));
    const run = createStore<RunState>(() => ({ phase: 'idle' }));
    getAppSession().occupancy.join({ state, runner: { state: run, settled: async () => {}, lingers: () => false, releasing: () => null }, stop: async () => {}, abandon: () => {} });
    act(() => { useAudioStore.setState({ mode: 'speaker' }); });
    const { container } = await renderPanel();
    expect(mainAction(container).disabled).toBe(false);

    act(() => { state.setState({ phase: 'recording' }); });
    expect(mainAction(container).disabled).toBe(true);
    expect(container.querySelector('.status-line')?.getAttribute('data-status')).toBe('unready:trial_running');
    expect(container.querySelector('.status-line__text')?.textContent).toBe('notices.trial_running');
    fireEvent.click(container.querySelectorAll<HTMLElement>('.mode-picker__segment')[1]);
    expect(useAudioStore.getState().mode).toBe('speaker');

    await act(async () => { state.setState({ phase: 'idle' }); });
    await vi.waitFor(() => expect(mainAction(container).disabled).toBe(false));
    expect(container.querySelector('.status-line')).toBeNull();
  });

  describe('the one-time popover on the first pick of Both', () => {
    const bothSegment = (container: HTMLElement) => container.querySelectorAll<HTMLElement>('.mode-picker__segment')[2];
    const radios = () => document.querySelectorAll('.other-side-choice input[type="radio"]');
    beforeEach(() => { useAudioStore.setState({ mode: 'speaker', bothPopoverSeen: false }); });
    afterEach(() => { act(() => { useAudioStore.setState({ bothPopoverSeen: false }); }); });

    it('opens the popover and sets the flag on the first pick, then switches without opening on the next', async () => {
      const { container } = await renderPanel();
      fireEvent.click(bothSegment(container));
      expect(useAudioStore.getState().mode).toBe('both');
      expect(radios()).toHaveLength(2);
      expect(useAudioStore.getState().bothPopoverSeen).toBe(true);

      fireEvent.click(container.querySelectorAll<HTMLElement>('.mode-picker__segment')[0]);
      expect(useAudioStore.getState().mode).toBe('speaker');
      expect(radios()).toHaveLength(0);
      fireEvent.click(bothSegment(container));
      expect(useAudioStore.getState().mode).toBe('both');
      expect(radios()).toHaveLength(0);
    });

    it('opening the popover by hand on Both marks it seen, so a later switch back does not open it', async () => {
      useAudioStore.setState({ mode: 'both', bothPopoverSeen: false });
      const { container } = await renderPanel();
      fireEvent.click(bothSegment(container));
      expect(radios()).toHaveLength(2);
      expect(useAudioStore.getState().bothPopoverSeen).toBe(true);
      fireEvent.click(bothSegment(container));
      fireEvent.click(container.querySelectorAll<HTMLElement>('.mode-picker__segment')[0]);
      fireEvent.click(bothSegment(container));
      expect(radios()).toHaveLength(0);
    });

    it('does nothing of the kind when face-to-face is not offered', async () => {
      delete (FAKE_WHOLE as { faceToFace?: boolean }).faceToFace;
      const { container } = await renderPanel();
      fireEvent.click(bothSegment(container));
      expect(useAudioStore.getState().mode).toBe('both');
      expect(radios()).toHaveLength(0);
      expect(useAudioStore.getState().bothPopoverSeen).toBe(false);
    });

    it('leaves a pick during a run unchanged', async () => {
      const { container } = await renderPanel();
      await start(container);
      fireEvent.click(bothSegment(container));
      expect(useAudioStore.getState().mode).toBe('speaker');
      expect(radios()).toHaveLength(0);
      expect(useAudioStore.getState().bothPopoverSeen).toBe(false);
      await stop();
    });
  });

  /** The translation rows of a leg. */
  const translations = (container: HTMLElement, leg: 'speaker' | 'participant') =>
    [...container.querySelectorAll(`.conversation-row.source-${leg}`)].filter((row) => row.querySelector('.row-text.tr'));

  // Ruling P7: replay works face-to-face. The participant's slot follows the run's own rule, not the hidden switch.
  it("gives the other person's translations a replay slot when their leg speaks", async () => {
    useSettingsStore.setState({ keepReplayAudio: true });
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    expect(translations(container, 'participant').length).toBeGreaterThan(0);
    for (const row of translations(container, 'participant')) expect(row.querySelector('.row-play-btn')).not.toBeNull();
    await stop();
  });

  // Kizuna Soniox today: the provider's flag keeps the participant's leg silent.
  it("shows no slot, no ear and no not-played mark on a silent participant leg, and only the speaker's ear in the strip", async () => {
    Object.assign(FAKE_WHOLE, { participantSpeech: false });
    useSettingsStore.setState({ keepReplayAudio: true });
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    const theirs = translations(container, 'participant');
    expect(theirs.length).toBeGreaterThan(0);
    for (const row of theirs) {
      expect(row.querySelector('.row-play-btn')).toBeNull();
      expect(row.querySelector('.ear-tag')).toBeNull();
    }
    // My translations still play, in the other person's ear (right, unswapped).
    const mine = translations(container, 'speaker');
    expect(mine.length).toBeGreaterThan(0);
    for (const row of mine) {
      expect(row.querySelector('.row-play-btn')).not.toBeNull();
      expect(row.querySelector('.ear-tag--right')).not.toBeNull();
    }
    const strip = container.querySelector('.ears-legend')!;
    expect([...strip.querySelectorAll('.ears-legend__ear')].map((ear) => ear.className)).toEqual(['ears-legend__ear ears-legend__ear--other']);
    expect(strip.querySelector('.ears-legend__ear-name')?.textContent).toBe('faceToFace.rightEar');
    await stop();
  });

  // The two legs read the same rule: a leg that is not voiced has no ear and no slot. Text Only silences mine.
  it("shows no slot and no ear on my translations under Text Only, while the other person's keep both", async () => {
    useSettingsStore.setState({ keepReplayAudio: true, textOnly: true });
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    const mine = translations(container, 'speaker');
    expect(mine.length).toBeGreaterThan(0);
    for (const row of mine) {
      expect(row.querySelector('.row-play-btn')).toBeNull();
      expect(row.querySelector('.ear-tag')).toBeNull();
    }
    const theirs = translations(container, 'participant');
    expect(theirs.length).toBeGreaterThan(0);
    for (const row of theirs) {
      expect(row.querySelector('.row-play-btn')).not.toBeNull();
      expect(row.querySelector('.ear-tag--left')).not.toBeNull();
    }
    await stop();
  });
});

describe('MainPanel — screen context', () => {
  const live: SamplerState = { status: 'live', name: 'Slides', kind: 'window', sent: 2, lastSentAt: 0, lastReason: 'changed', lastJpeg: null };

  beforeEach(() => {
    useScreenContextStore.setState({ sampler: null, state: null, preparing: false, picked: null, pickSource: null });
  });

  it('draws the chip from the store, named, and none while idle', async () => {
    const restoreCanvas = stubCanvas();
    try {
      const advanced = await renderPanel();
      expect(advanced.container.querySelector('.screen-context-chip')).toBeNull();
      act(() => { useScreenContextStore.setState({ sampler: {} as Sampler, state: live }); });
      const chip = advanced.container.querySelector('.control-footer.advanced .screen-context-chip');
      expect(chip?.classList.contains('screen-context-chip--icon-only')).toBe(false);
      expect(chip?.textContent).toContain('Slides');
      act(() => { useScreenContextStore.setState({ state: { ...live, status: 'idle' } }); });
      expect(advanced.container.querySelector('.screen-context-chip')).toBeNull();
    } finally {
      restoreCanvas();
    }
  });

  it('is icon-only in the extension side panel', async () => {
    const restoreCanvas = stubCanvas();
    try {
      env.extension = true;
      const { container } = await renderPanel();
      act(() => { useScreenContextStore.setState({ sampler: {} as Sampler, state: live }); });
      expect(container.querySelector('.screen-context-chip')?.classList.contains('screen-context-chip--icon-only')).toBe(true);
    } finally {
      restoreCanvas();
    }
  });

  it('on the desktop registers the picker, keeps it up checking while the pick is checked with Start off, and takes it away on unmount', async () => {
    env.electron = true;
    const invoke = vi.fn(async (channel: string) => (channel === 'list-capture-sources'
      ? { ok: true, sources: [{ id: 'window:1', name: 'Slides', kind: 'window', thumbnail: 'data:,', appIcon: null }] }
      : { mode: 'list', screenRecording: 'granted' }));
    const setBridges = vi.spyOn(getAppSession(), 'setBridges');
    try {
      const { container, unmount } = await renderPanel();
      // The picker's IPC only: set after the render, which reaches for the rest of `window.electron` when it is there.
      (window as unknown as { electron: { invoke: typeof invoke } }).electron = { invoke };
      expect(setBridges).toHaveBeenCalledWith({ pickScreenSource: expect.any(Function) });
      expect(document.querySelector('.source-picker')).toBeNull();

      // A Start's pick: the picker answers, and stays up checking the area it chose.
      const bridge = setBridges.mock.calls.map(([next]) => next.pickScreenSource).filter((pick) => typeof pick === 'function').pop()!;
      let answered!: Promise<unknown>;
      act(() => { answered = bridge(); });
      await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
      act(() => { (document.querySelector('.source-picker__source') as HTMLButtonElement).click(); });
      await expect(answered).resolves.toMatchObject({ kind: 'desktop' });
      act(() => { useScreenContextStore.setState({ preparing: true }); });
      expect(document.querySelector('.source-picker')?.textContent).toContain('screenContext.picker.checking');
      expect(mainAction(container).disabled).toBe(true);
      expect(mainAction(container).querySelector('.spinner')).not.toBeNull();

      act(() => { useScreenContextStore.setState({ preparing: false }); });
      expect(document.querySelector('.source-picker')).toBeNull();
      expect(mainAction(container).disabled).toBe(false);

      // A Start opening the area held from before asks nothing: Start shows the check, no picker does.
      act(() => { useScreenContextStore.setState({ preparing: true }); });
      expect(document.querySelector('.source-picker')).toBeNull();
      expect(mainAction(container).disabled).toBe(true);
      act(() => { useScreenContextStore.setState({ preparing: false }); });

      unmount();
      expect(setBridges).toHaveBeenLastCalledWith({ pickScreenSource: null });
      expect(useScreenContextStore.getState().pickSource).toBeNull();
    } finally {
      setBridges.mockRestore();
      delete (window as unknown as { electron?: unknown }).electron;
    }
  });
});

// Owner, 2026-11-18: the live notes share the conversation's area, between its toolbar and its footer; the toolbar's
// switch shows them beside it or either alone (livePanel.ts).
describe('MainPanel — the live notes in the conversation\'s area', () => {
  afterEach(() => {
    useLiveNotesLayout.setState({ layout: 'both' });
    useSettingsStore.setState({ liveNotes: false });
  });
  const renderWithNotes = async () => {
    const result = render(<MainPanel liveNotes={<aside className="live-notes" />} />);
    await act(() => getAppSession().audio());
    return result;
  };

  it('draws them after the conversation, in the area between the toolbar and the footer', async () => {
    const { container } = await renderWithNotes();
    const area = container.querySelector('.main-panel > .conversation-area')!;
    expect([...area.children].map((c) => c.className)).toEqual(['conversation-column', 'live-notes']);
    expect(area.querySelector('.conversation-column > .conversation-display')).not.toBeNull();
    expect(area.previousElementSibling).toHaveClass('conversation-toolbar');
    expect(container.querySelector('.main-panel > .conversation-area ~ .control-footer')).not.toBeNull();
  });

  it('hides the conversation, kept, while the notes are alone; with no notes panel, the conversation shows', async () => {
    env.electron = true;
    useSettingsStore.setState({ liveNotes: true });
    useLiveNotesLayout.setState({ layout: 'notes' });
    const { container } = await renderWithNotes();
    const column = container.querySelector('.conversation-column')!;
    expect(column).toHaveAttribute('hidden');
    expect(column.querySelector('.conversation-display')).not.toBeNull();
    act(() => useLiveNotesLayout.setState({ layout: 'conversation' }));
    expect(column).not.toHaveAttribute('hidden');
    act(() => useLiveNotesLayout.setState({ layout: 'notes' }));
    expect(column).toHaveAttribute('hidden');
    // Live notes turned off with nothing written: no panel, so nothing hides the conversation.
    act(() => useSettingsStore.setState({ liveNotes: false }));
    expect(column).not.toHaveAttribute('hidden');
  });

  // Review: a panel drawn without the notes (a preview) never hides its conversation for them.
  it('given no notes to draw, shows the conversation whatever the layout', async () => {
    env.electron = true;
    useSettingsStore.setState({ liveNotes: true });
    useLiveNotesLayout.setState({ layout: 'notes' });
    const { container } = await renderPanel();
    expect(container.querySelector('.conversation-column')).not.toHaveAttribute('hidden');
  });
});

// A leg set to translations shows the original where its run only transcribed; which run it was is the run's own
// fact, not the setting's now (owner, 2026-12-08).
describe('MainPanel under the translations-only display mode', () => {
  const ORIGINAL = 'Hello, how are you?';
  const TRANSLATION = 'こんにちは、お元気ですか？';
  const lineUp = (transcriptionOnly: boolean) => ({ transcription: 'fake', translation: 'fake', speech: 'fake', summarisation: null, transcriptionOnly });
  let lineUpBefore = useLineUpStore.getState();

  beforeEach(() => {
    lineUpBefore = useLineUpStore.getState();
    useSettingsStore.setState({ speakerDisplayMode: 'translation' });
  });
  afterEach(() => {
    useLineUpStore.setState(lineUpBefore, true);
    useSettingsStore.setState({ speakerDisplayMode: 'both' });
  });

  /**
   * One run, left stopped with its conversation on screen. The fake always speaks both sides, so a run that
   * "only transcribed" is told to the conversation as its stages say it (translation: null), the way a
   * transcription-only run's shape freezes them: the real run does so (`app/session.transcriptionOnly.test.ts`), which
   * the fake here cannot be made to do.
   */
  async function runOnce(container: HTMLElement, transcribedOnly: boolean | readonly ('speaker' | 'participant')[]): Promise<void> {
    await start(container);
    playFirstExchange();
    await click(container, () => expect(runner().state.getState().phase).toBe('idle'));
    await act(() => runner().settled());
    const { conversation } = runner();
    const info = conversation.info!;
    const legs = new Map(conversation.snapshot().map((leg) => [leg.leg, conversation.get(leg.leg)!] as const));
    act(() => {
      conversation.replace(legs, typeof transcribedOnly === 'boolean'
        ? { ...info, stages: transcribedOnly ? { ...info.stages, translation: null, speech: null } : info.stages }
        // A mixed run (spec 2026-12-12 per-side Translate): the record names the side that only transcribed.
        : { ...info, transcribedOnlySides: transcribedOnly });
      clock.advance(VIEW_INTERVAL_MS);
    });
  }

  // The toolbar's button says what the rows show; the stored mode stays.
  const speakerButtonMode = (container: HTMLElement) =>
    container.querySelector('.display-mode-btn[data-scope="speaker"]')?.getAttribute('data-mode');

  it('keeps showing the original of a run that only transcribed, after Translate is switched back on', async () => {
    const { container } = await renderPanel();
    act(() => { useLineUpStore.setState({ lineUp: lineUp(true) }); });
    await runOnce(container, true);
    expect(rowTexts(container)).toContain(ORIGINAL);
    expect(speakerButtonMode(container)).toBe('source');

    act(() => { useLineUpStore.setState({ lineUp: lineUp(false) }); });
    expect(rowTexts(container)).toContain(ORIGINAL);
    expect(rowTexts(container)).not.toContain(TRANSLATION);
    expect(speakerButtonMode(container)).toBe('source');
    expect(useSettingsStore.getState().speakerDisplayMode).toBe('translation');
  });

  it('keeps showing only the translations of a run that translated, after Translate is switched off', async () => {
    const { container } = await renderPanel();
    act(() => { useLineUpStore.setState({ lineUp: lineUp(false) }); });
    await runOnce(container, false);
    expect(rowTexts(container)).toContain(TRANSLATION);
    expect(rowTexts(container)).not.toContain(ORIGINAL);
    expect(speakerButtonMode(container)).toBe('translation');

    act(() => { useLineUpStore.setState({ lineUp: lineUp(true) }); });
    expect(rowTexts(container)).toContain(TRANSLATION);
    expect(rowTexts(container)).not.toContain(ORIGINAL);
    expect(speakerButtonMode(container)).toBe('translation');
  });

  // Per-side Translate (spec 2026-12-12 §7.3): in a mixed run each side shows by its own fact.
  it('a mixed run: my side, only transcribed, shows its original; the toolbar button says so for my side alone', async () => {
    const { container } = await renderPanel();
    await runOnce(container, ['speaker']);
    expect(rowTexts(container)).toContain(ORIGINAL);
    expect(rowTexts(container)).not.toContain(TRANSLATION);
    expect(speakerButtonMode(container)).toBe('source');
    expect(useSettingsStore.getState().speakerDisplayMode).toBe('translation');
  });

  it('a mixed run where only the other side was transcribed: my side keeps its translations', async () => {
    const { container } = await renderPanel();
    await runOnce(container, ['participant']);
    expect(rowTexts(container)).toContain(TRANSLATION);
    expect(rowTexts(container)).not.toContain(ORIGINAL);
    expect(speakerButtonMode(container)).toBe('translation');
  });

  // Spec §9: it is the run on screen that says so, not the switches now.
  it('a past mixed run keeps each side as it ran after the switches change', async () => {
    const { container } = await renderPanel();
    act(() => { useLineUpStore.setState({ lineUp: { ...lineUp(false), translateBySide: { speaker: false, participant: true } } }); });
    await runOnce(container, ['speaker']);
    expect(rowTexts(container)).toContain(ORIGINAL);
    // My side back on, the other side off: the run on screen still had my side only transcribed.
    act(() => { useLineUpStore.setState({ lineUp: { ...lineUp(false), translateBySide: { speaker: true, participant: false } } }); });
    expect(rowTexts(container)).toContain(ORIGINAL);
    expect(rowTexts(container)).not.toContain(TRANSLATION);
    expect(speakerButtonMode(container)).toBe('source');
  });

  describe('in the Focus view', () => {
    const focusLines = (container: HTMLElement) => [...container.querySelectorAll('.focus-list .focus-line')].map((el) => el.textContent);
    afterEach(() => {
      useConversationDisplayStore.setState({ view: 'expanded', compactMode: false });
      useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation } });
    });

    it('draws the exchange as a Focus block, by its own side modes, in place of the rows', async () => {
      act(() => {
        useConversationDisplayStore.setState({ view: 'focus', compactMode: false });
        useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation, mine: 'both' } });
      });
      const { container } = await renderPanel();
      act(() => { useLineUpStore.setState({ lineUp: lineUp(false) }); });
      await runOnce(container, false);
      expect(container.querySelector('.conversation-row')).toBeNull();
      expect(focusLines(container)).toEqual([ORIGINAL, TRANSLATION]);
      expect(container.querySelector('.focus-line--big')!.textContent).toBe(TRANSLATION);
    });

    it("shows the original of a run that only transcribed when Focus shows only translations", async () => {
      act(() => {
        useConversationDisplayStore.setState({ view: 'focus', compactMode: false });
        useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation, mine: 'translation' } });
      });
      const { container } = await renderPanel();
      act(() => { useLineUpStore.setState({ lineUp: lineUp(true) }); });
      await runOnce(container, true);
      expect(focusLines(container)).toEqual([ORIGINAL]);
      expect(speakerButtonMode(container)).toBe('source');
      expect(useFocusViewStore.getState().conversation.mine).toBe('translation');
    });

    it('a mixed run with my side only transcribed: Focus draws my original big, even under both', async () => {
      act(() => {
        useConversationDisplayStore.setState({ view: 'focus', compactMode: false });
        useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation, mine: 'both' } });
      });
      const { container } = await renderPanel();
      await runOnce(container, ['speaker']);
      expect(focusLines(container)).toEqual([ORIGINAL]);
      expect(container.querySelector('.focus-line--big')?.textContent).toBe(ORIGINAL);
    });

    // PR review: under the default "both" the translation was the big side, and a run that only transcribed has none,
    // so its originals stayed small for the whole run.
    it('draws the original big in a run that only transcribed, when Focus shows both sides', async () => {
      act(() => {
        useConversationDisplayStore.setState({ view: 'focus', compactMode: false });
        useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation, mine: 'both' } });
      });
      const { container } = await renderPanel();
      act(() => { useLineUpStore.setState({ lineUp: lineUp(true) }); });
      await runOnce(container, true);
      expect(focusLines(container)).toEqual([ORIGINAL]);
      expect(container.querySelector('.focus-line--big')?.textContent).toBe(ORIGINAL);
      expect(useFocusViewStore.getState().conversation.mine).toBe('both');
    });

    it("draws an unset big colour in the scheme's colour, not in a colour picked for Detailed's translations", async () => {
      act(() => {
        useConversationDisplayStore.setState({ view: 'focus', compactMode: false, translationTextColor: '#ff00ff' });
      });
      const { container } = await renderPanel();
      const display = container.querySelector<HTMLElement>('.focus-display')!;
      expect(display.style.getPropertyValue('--focus-big-color')).toBe('#e8e8e8');
      act(() => { useConversationDisplayStore.setState({ translationTextColor: null }); });
    });
  });
});

describe('MainPanel — the footer preset button', () => {
  const some = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Preset ${i}`, values: {} }));
  afterEach(() => { act(() => { usePresetStore.setState({ presets: [], current: null }); }); });

  it.each([0, 1])('is not drawn with %i preset(s)', async (n) => {
    act(() => { usePresetStore.setState({ presets: some(n) as never, current: null }); });
    const { container } = await renderPanel();
    expect(container.querySelector('.preset-footer-button')).toBeNull();
    expect(container.querySelector('.control-footer--preset')).toBeNull();
  });

  it('is drawn first in the footer metadata with 2 presets', async () => {
    act(() => { usePresetStore.setState({ presets: some(2) as never, current: 'p1' }); });
    const { container } = await renderPanel();
    const button = container.querySelector('.footer-metadata .preset-footer-button');
    expect(button).toHaveTextContent('Preset 1');
    expect(container.querySelector('.footer-metadata')!.firstElementChild).toBe(button);
    expect(container.querySelector('.control-footer.advanced')).toHaveClass('control-footer--preset');
  });
});

describe('MainPanel — speech reviewed before it plays', () => {
  afterEach(() => {
    // Every run here is 'r1': its marks would match the next case's rows.
    useSpeechReviewStore.setState(useSpeechReviewStore.getInitialState(), true);
    useSettingsStore.setState({ reviewSpeech: false, liveNotes: false, speakerDisplayMode: 'both' });
    useConversationDisplayStore.setState({ view: 'expanded', compactMode: false });
    useLiveNotesLayout.setState({ layout: 'both' });
  });
  /** A live run whose first sentence, complete, waits for Send. */
  async function waiting() {
    useSettingsStore.setState({ reviewSpeech: true, textOnly: false });
    const result = render(<MainPanel liveNotes={<aside className="live-notes" />} />);
    await act(() => getAppSession().audio());
    await start(result.container);
    playFirstExchange();
    expect(useSpeechReviewStore.getState().items.length).toBeGreaterThan(0);
    return result.container;
  }
  const places = (container: HTMLElement) => ({
    row: container.querySelectorAll('.conversation-column .speech-review__button--send').length,
    hint: container.querySelectorAll('.speech-review--hint').length,
    bar: container.querySelectorAll('.main-panel > .speech-review:not(.speech-review--hint)').length,
  });

  it('offers Send in the sentence\'s row, in every view, and only the short hint below', async () => {
    const container = await waiting();
    for (const view of ['expanded', 'compact', 'focus'] as const) {
      act(() => { useConversationDisplayStore.setState({ view, compactMode: view === 'compact' }); });
      expect(places(container)).toEqual({ row: 1, hint: 1, bar: 0 });
    }
    await stop();
  });

  it('Send in the row lets it out, and the row keeps its mark after the run', async () => {
    const container = await waiting();
    const approve = vi.spyOn(runner(), 'approveSpeech');
    const line = container.querySelector('[data-review-oldest]')!;
    fireEvent.click(line.querySelector('.speech-review__button--send')!);
    expect(approve).toHaveBeenCalledWith('speaker', expect.any(Number));
    approve.mockRestore();
    await stop();
    expect(places(container)).toEqual({ row: 0, hint: 0, bar: 0 });
    expect(container.querySelector('.row-review')).not.toBeNull();
  });

  it('puts the full bar back whenever the row is not on screen', async () => {
    env.electron = true;
    useSettingsStore.setState({ liveNotes: true });
    const container = await waiting();
    act(() => { useSettingsStore.setState({ speakerDisplayMode: 'source' }); });
    expect(places(container)).toEqual({ row: 0, hint: 0, bar: 1 });
    act(() => { useSettingsStore.setState({ speakerDisplayMode: 'both' }); });
    expect(places(container)).toMatchObject({ hint: 1, bar: 0 });
    act(() => { useLiveNotesLayout.setState({ layout: 'notes' }); });
    expect(places(container)).toMatchObject({ hint: 0, bar: 1 });
    await stop();
  });

  it('puts the full bar back while a side panel hides the conversation in the narrow layout', async () => {
    let resized: ((width: number) => void) | undefined;
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly told: (entries: unknown[]) => void) {}
      observe(el: Element) {
        if (el.className === 'conversation-area') resized = (width) => this.told([{ contentRect: { width, height: width } }]);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const container = await waiting();
      expect(places(container)).toMatchObject({ hint: 1, bar: 0 });
      act(() => resized!(0));
      expect(places(container)).toMatchObject({ hint: 0, bar: 1 });
      act(() => resized!(400));
      expect(places(container)).toMatchObject({ hint: 1, bar: 0 });
      await stop();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it('adds nothing with the review off', async () => {
    const { container } = await renderPanel();
    await start(container);
    playFirstExchange();
    expect(container.querySelector('.row-review, .speech-review')).toBeNull();
    await stop();
  });
});
