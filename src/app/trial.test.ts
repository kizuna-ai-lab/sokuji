import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The stand-ins of session.test.ts, for the same reasons: no settings storage, Web Audio, device or model in jsdom.
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_key: string, def: unknown) => def,
      setSetting: async () => ({ success: true }),
      setSettings: async () => ({ success: true }),
    }),
  },
}));
const { getAppAudio } = vi.hoisted(() => {
  const queue = () => ({ position: () => null, pending: 0, subscribe: () => () => {} });
  const playback = {
    queues: { speaker: queue(), participant: queue(), replay: queue() },
    audio: vi.fn(), held: vi.fn(), clear: vi.fn(), live: vi.fn(), passthrough: vi.fn(), onVoiceIdle: vi.fn(() => () => {}),
    onClipReport: vi.fn(() => () => {}), backlogS: vi.fn(() => 0),
    ttsTap: { read: () => new Float32Array(0) },
    meter: vi.fn(() => null),
  };
  return { getAppAudio: vi.fn(async () => ({ playback, testTone: async () => {} })) };
});
vi.mock('../lib/audio/appAudio', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/audio/appAudio')>()), getAppAudio }));
const opened = vi.hoisted(() => ({ open: vi.fn<(kind: 'mic' | 'system') => Promise<unknown>>() }));
vi.mock('../lib/audio/capture/mic', () => ({ openMic: () => opened.open('mic') }));
vi.mock('../lib/audio/capture/systemAudio', () => ({ openSystemAudio: () => opened.open('system') }));
vi.mock('../lib/audio/capture/tab', () => ({ openTab: async () => { throw new Error('no tab in tests'); } }));
vi.mock('../lib/audio/capture/echoWatch', () => ({
  createEchoWatch: () => ({ attach: () => () => {}, onNotice: () => {}, setDiagnostics: () => {} }),
}));
const model = vi.hoisted(() => ({ punctuate: vi.fn(async (_lang: string, text: string) => ({ text })) }));
vi.mock('../lib/segmentation/PunctuationRuntime', () => ({
  PunctuationRuntime: class {
    enabled = true;
    punctuate = model.punctuate;
    dispose() {}
  },
  MODEL_IDS: {},
}));
vi.mock('../lib/export/appAutoSave', () => ({ autoSaveConversation: vi.fn(async () => 'saved') }));
vi.mock('../utils/environment', async (importOriginal) => ({ ...(await importOriginal<typeof import('../utils/environment')>()), getEnvironment: () => 'electron' }));

import { AdapterStartError } from '../lib/contract/adapter';
import type { AnalyticsEvents } from '../lib/analytics';
import { applySetting } from '../lib/trial/applySetting';
import { changesBetween } from '../lib/trial/changes';
import { numbersOf } from '../lib/trial/numbers';
import type { TunableSetting } from '../lib/trial/sharedSettings';
import { buildTimeline } from '../lib/trial/timeline';
import { createVirtualClock, type Clock } from '../lib/contract/clock';
import { autoSaveConversation } from '../lib/export/appAutoSave';
import type { HistoryPort } from '../lib/history/port';
import { useLiveNotes } from '../lib/notes/live/liveStore';
import { usePresetStore } from '../lib/presets/store';
import { DEFAULT_CLOSE_TIMEOUT_MS } from '../lib/session/runner';
import { fakeLeasedProvider } from '../providers/fake/leased';
import { fakeProvider } from '../providers/fake/provider';
import { createFakeSource, type FakeSource } from '../providers/fake/source';
import { bingProvider } from '../providers/bing/provider';
import { edgeProvider } from '../providers/edge/provider';
import { sonioxProvider } from '../providers/soniox/provider';
import useAudioStore from '../stores/audioStore';
import { runsOn } from '../stores/lineUpStore.testing';
import { useLineUpStore } from '../stores/lineUpStore';
import useLogStore from '../stores/logStore';
import { usePanelNotesStore } from '../stores/panelNotesStore';
import { useProviderStore } from '../stores/providerStore';
import { useRoutingStore } from '../stores/routingStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTurnModeStore } from '../stores/turnModeStore';
import { occupied } from './occupied';
import { configureAppSession, createAppSession, getAppSession, type AppSessionOptions } from './session';
import { createAppTrial, getAppTrial, trialNow, trialRefusal, trialSides, type AppTrial } from './trial';

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

/** A source that speaks with pauses: a tone that never pauses would be its own background. */
function talker(clock: Clock): FakeSource {
  const source = createFakeSource(clock, { voiced: true });
  return Object.assign(Object.create(Object.getPrototypeOf(source), Object.getOwnPropertyDescriptors(source)) as FakeSource, {
    onPcm: (listener: (pcm: Int16Array) => void) => {
      let n = 0;
      return source.onPcm((pcm) => { n += 1; listener(n % 5 === 0 ? new Int16Array(pcm.length) : pcm); });
    },
  });
}

/** `source` stops only once the returned function is called. */
function heldStop(source: FakeSource): () => void {
  let stopped!: () => void;
  const until = new Promise<void>((resolve) => { stopped = resolve; });
  source.stop = () => until;
  return stopped;
}

const stores = [useProviderStore, useAudioStore, useSettingsStore, useTurnModeStore, useRoutingStore, useLineUpStore, usePresetStore] as const;
const before = stores.map((store) => store.getState());
const detachers: Array<() => void> = [];

beforeEach(() => {
  vi.clearAllMocks();
  runsOn(null);
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {}, legs: ['speaker'] });
  useAudioStore.setState({ mode: 'speaker', isMicMuted: false, isParticipantMuted: false, selectedInputDevice: { deviceId: 'mic-1', label: 'Mic' } } as never);
});
afterEach(() => {
  for (const detach of detachers.splice(0)) detach();
  stores.forEach((store, i) => (store as typeof useAudioStore).setState(before[i] as never, true));
  useLogStore.getState().setEnabled(false);
  vi.restoreAllMocks();
});

async function setup(options: AppSessionOptions = {}) {
  const clock = createVirtualClock(0);
  await useProviderStore.getState().load(fakeProvider);
  runsOn('fake');
  const { entries } = useProviderStore.getState();
  useProviderStore.setState({ entries: { ...entries, fake: { ...entries.fake, pair: { source: 'en', target: 'ja' } } } });
  await useProviderStore.getState().refreshReadiness(fakeProvider, { signedIn: false, getToken: async () => null });
  const sources: FakeSource[] = [];
  opened.open.mockImplementation(async () => { const source = talker(clock); sources.push(source); return source; });
  let ids = 0;
  const session = createAppSession({ clock, newSessionId: () => `run${++ids}`, ipc: null, history: null, notes: null, liveNotes: null, ...options });
  const track = vi.fn();
  session.setBridges({ track });
  const trial = createAppTrial(session);
  const attach = () => { const off = session.attach(); detachers.push(off); return off; };
  const phase = () => trial.state.getState().phase;
  /** Records `side` for `ms` and lets its translation end. */
  const tryOnce = async (ms = 3000, side: 'speaker' | 'participant' = 'speaker') => {
    await trial.record(side);
    clock.advance(ms);
    trial.finishRecording();
    await flush();
    for (let i = 0; i < 60 && phase() !== 'idle'; i++) { clock.advance(1000); await flush(); }
  };
  return { clock, session, trial, track, sources, attach, phase, tryOnce };
}

describe('a session and a try, one at a time', () => {
  it('a running try locks what a session locks', async () => {
    const { session, trial, attach } = await setup();
    const detach = attach();
    const locked = () => [session.occupancy.get(), useLineUpStore.getState().locked];
    expect(locked()).toEqual([null, false]);

    const starting = trial.record('speaker');
    expect(locked()).toEqual(['trial', true]);
    await starting;
    expect(trial.state.getState().phase).toBe('recording');
    expect(locked()).toEqual(['trial', true]);
    expect(await useLineUpStore.getState().replace({ transcription: 'local_inference', translation: 'bing', speech: 'edge' })).toBe(false);

    await trial.stop();
    await flush();
    expect(locked()).toEqual([null, false]);
    detach();
  });

  it('a running try keeps the readiness checks for later, as a session does', async () => {
    const { trial, attach, clock } = await setup();
    attach();
    clock.advance(5000);
    await flush();
    await trial.record('speaker');
    const check = vi.fn(async () => {});
    useProviderStore.setState({ refreshReadiness: check } as never);
    useProviderStore.getState().forgetReadiness(fakeProvider);
    clock.advance(2000);
    expect(check).not.toHaveBeenCalled();

    await trial.stop();
    await flush();
    clock.advance(2000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('Start is refused during a try, and a try during a session', async () => {
    const { session, trial, attach, sources } = await setup();
    attach();
    await trial.record('speaker');
    expect(session.subtitle.get()).toMatchObject({
      canStart: false, idle: { kind: 'unready', code: 'trial_running', message: 'A trial is running. Stop it to start a session.' },
    });
    await session.start('button');
    expect(session.runner.state.getState()).toEqual({ phase: 'idle' });
    expect(sources).toHaveLength(1);

    await trial.stop();
    await flush();
    expect(session.subtitle.get().canStart).toBe(true);
    await session.start('button');
    expect(session.runner.state.getState().phase).toBe('running');
    expect(trial.refusal('speaker')).toEqual({ code: 'session' });
    await trial.record('speaker');
    await trial.again();
    expect(trial.state.getState().phase).toBe('idle');
    expect(sources).toHaveLength(2);
    await session.runner.stop();
  });

  it('a try waits for a session that still closes past its bound', async () => {
    const { session, trial, clock, sources } = await setup();
    await session.start();
    let save!: () => void;
    vi.mocked(autoSaveConversation).mockImplementationOnce(() => new Promise((resolve) => { save = () => resolve('saved'); }));
    // A capture that never stops, then a save held past the runner's bound.
    sources[0].stop = () => new Promise<void>(() => {});
    void session.runner.stop();
    await flush();
    clock.advance(DEFAULT_CLOSE_TIMEOUT_MS);
    await flush();
    expect(session.runner.state.getState().phase).toBe('idle');
    expect(trial.refusal('speaker')).toEqual({ code: 'session' });
    await trial.record('speaker');
    expect(sources).toHaveLength(1);
    save();
    await flush();
    expect(trial.refusal('speaker')).toBeNull();
  });

  it('says a try that is closing still stops: there is nothing left to stop', async () => {
    const { session, trial, attach, sources } = await setup();
    attach();
    await trial.record('speaker');
    const closed = heldStop(sources[0]);
    const stopping = trial.stop();
    await flush();
    expect(trial.state.getState().phase).toBe('finishing');
    const still = { code: 'still_stopping', message: 'The last session is still stopping.' };
    expect(session.subtitle.get()).toMatchObject({ canStart: false, idle: { kind: 'unready', ...still } });
    expect(trial.refusal('speaker')).toEqual({ code: 'start', notice: still });
    closed();
    await stopping;
    await flush();
    expect(session.subtitle.get().canStart).toBe(true);
    expect(trial.refusal('speaker')).toBeNull();
  });

  it('holds the app after an abandoned try until what it held is released', async () => {
    const { session, trial, attach, sources } = await setup();
    attach();
    await trial.record('speaker');
    const closed = heldStop(sources[0]);
    trial.abandon();
    expect(trial.state.getState().phase).toBe('idle');
    await flush();
    expect(useLineUpStore.getState().locked).toBe(true);
    expect(session.subtitle.get()).toMatchObject({ canStart: false, idle: { kind: 'unready', code: 'still_stopping' } });
    await session.start();
    await trial.record('speaker');
    expect(session.runner.state.getState().phase).toBe('idle');
    expect(sources).toHaveLength(1);
    closed();
    await flush();
    expect(useLineUpStore.getState().locked).toBe(false);
    await session.start();
    expect(session.runner.state.getState().phase).toBe('running');
    await session.runner.stop();
  });

  it('lets the app go after the bound of an ending when an abandoned try never releases', async () => {
    const { session, trial, attach, sources, clock } = await setup();
    attach();
    await trial.record('speaker');
    sources[0].stop = () => new Promise<void>(() => {});
    trial.abandon();
    clock.advance(DEFAULT_CLOSE_TIMEOUT_MS - 1);
    await flush();
    expect(session.occupancy.get()).toBe('trial');
    clock.advance(1);
    await flush();
    expect(session.occupancy.get()).toBeNull();
    expect(useLineUpStore.getState().locked).toBe(false);
  });

  it('holds the app when a try that closes past its bound is abandoned, until it is released', async () => {
    const { trial, attach } = await setup();
    attach();
    await trial.record('speaker');
    let lingers = true;
    let released!: () => void;
    let releasing: Promise<void> | null = null;
    Object.assign(trial.runner, { lingers: () => lingers, settled: () => (lingers ? new Promise<void>(() => {}) : Promise.resolve()), releasing: () => releasing });
    await trial.stop();
    expect(trial.state.getState().phase).toBe('idle');
    expect(useLineUpStore.getState().locked).toBe(true);
    lingers = false;
    releasing = new Promise((resolve) => { released = () => { releasing = null; resolve(); }; });
    trial.abandon();
    await flush();
    expect(useLineUpStore.getState().locked).toBe(true);
    released();
    await flush();
    expect(useLineUpStore.getState().locked).toBe(false);
  });

  it('pagehide abandons a running try', async () => {
    const { trial, attach, sources } = await setup();
    attach();
    await trial.record('speaker');
    window.dispatchEvent(new Event('pagehide'));
    expect(trial.state.getState().phase).toBe('idle');
    await flush();
    expect(sources[0].stopped).toBe(true);
  });
});

describe("Electron's side of a try", () => {
  function electronIpc() {
    const sent: unknown[][] = [];
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipc = {
      invoke: async (channel: string, data?: unknown) => { sent.push(data === undefined ? [channel] : [channel, data]); },
      receive: (channel: string, fn: (...args: unknown[]) => void) => { handlers.set(channel, fn); },
      removeListener: () => {},
    };
    return { ipc, sent, close: () => handlers.get('app:close-requested')!() };
  }

  it('the busy flag is up during a try and falls when it settled', async () => {
    const { ipc, sent } = electronIpc();
    const { trial, attach, sources } = await setup({ ipc });
    attach();
    await trial.record('speaker');
    expect(sent).toEqual([['app:session-busy', true]]);

    let closed!: () => void;
    sources[0].stop = () => new Promise<void>((resolve) => { closed = resolve; });
    const stopping = trial.stop();
    await flush();
    expect(sent).toHaveLength(1);
    closed();
    await stopping;
    await flush();
    expect(sent).toEqual([['app:session-busy', true], ['app:session-busy', false]]);
  });

  it('the busy flag stays up after an abandoned try until it released everything', async () => {
    const { ipc, sent } = electronIpc();
    const { trial, attach, sources } = await setup({ ipc });
    attach();
    await trial.record('speaker');
    const closed = heldStop(sources[0]);
    trial.abandon();
    await flush();
    expect(sent).toEqual([['app:session-busy', true]]);
    closed();
    await flush();
    expect(sent).toEqual([['app:session-busy', true], ['app:session-busy', false]]);
  });

  it('a close request waits for what an abandoned try still releases', async () => {
    const { ipc, sent, close } = electronIpc();
    const { trial, attach, sources } = await setup({ ipc });
    attach();
    await trial.record('speaker');
    const closed = heldStop(sources[0]);
    trial.abandon();
    const answering = close();
    await flush();
    expect(sent).not.toContainEqual(['app:close-ready']);
    closed();
    await answering;
    expect(sent).toContainEqual(['app:close-ready']);
  });

  it('a close request stops a try before it answers', async () => {
    const { ipc, sent, close } = electronIpc();
    const { trial, attach, sources } = await setup({ ipc });
    attach();
    await trial.record('speaker');
    let closed!: () => void;
    sources[0].stop = () => new Promise<void>((resolve) => { closed = resolve; });
    const answering = close();
    await flush();
    expect(trial.state.getState().phase).toBe('finishing');
    expect(sent).not.toContainEqual(['app:close-ready']);
    closed();
    await answering;
    expect(sent).toContainEqual(['app:close-ready']);
    expect(trial.state.getState().phase).toBe('idle');
  });
});

describe('what a try leaves alone', () => {
  it('a try leaves History, the conversation, live notes and session analytics untouched', async () => {
    const history = new Proxy({}, { get: (_t, name) => (name === 'then' ? undefined : port) }) as HistoryPort;
    const port = vi.fn(async () => undefined);
    const liveNotes = vi.fn();
    useSettingsStore.setState({ liveNotes: true });
    useLogStore.getState().setEnabled(true);
    const { session, trial, track, attach, tryOnce } = await setup({ history, historyEncoder: null, liveNotes: liveNotes as never });
    attach();
    usePanelNotesStore.getState().add({ severity: 'info', code: 'export_copied', message: 'copied' });
    const notes = useLiveNotes.getState();
    const view = session.view.get();
    const logs = JSON.stringify(useLogStore.getState().allLogs);

    await tryOnce();
    // The try did run, and did say something.
    const [tried] = trial.state.getState().tries;
    expect(JSON.stringify(tried.trace)).toContain('お元気ですか');
    expect(tried.heard.length).toBeGreaterThan(0);

    expect(port).not.toHaveBeenCalled();
    expect(session.runner.conversation.snapshot()).toEqual([]);
    expect(session.view.get()).toBe(view);
    expect(session.runner.state.getState()).toEqual({ phase: 'idle' });
    expect(liveNotes).not.toHaveBeenCalled();
    expect(useLiveNotes.getState()).toBe(notes);
    // One event of its own, and none of a session's.
    expect(track.mock.calls.map(([event]) => event)).toEqual(['latency_trial']);
    expect(autoSaveConversation).not.toHaveBeenCalled();
    expect(usePanelNotesStore.getState().notes).toHaveLength(1);
    expect(JSON.stringify(useLogStore.getState().allLogs)).toBe(logs);
    // Nothing was even loaded that could play it.
    expect(getAppAudio).not.toHaveBeenCalled();
    usePanelNotesStore.getState().clear();
  });

  it("asks the punctuation model again for every try, and counts nothing for the session", async () => {
    useSettingsStore.setState({ segmentationMode: 'sentences' });
    const { session, trial, clock, phase, tryOnce } = await setup();
    useProviderStore.getState().updateSettings(fakeProvider, { script: 'rewrite' });
    const counted = vi.spyOn(session.frames, 'countModelCall');
    await tryOnce();
    const first = model.punctuate.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    await trial.again();
    for (let i = 0; i < 60 && phase() !== 'idle'; i++) { clock.advance(1000); await flush(); }
    expect(model.punctuate.mock.calls.length).toBe(2 * first);
    expect(counted).not.toHaveBeenCalled();
    expect(session.punctuation.lastReady).toBe(false);
  });
});

describe('the analytics event', () => {
  const sent = (track: ReturnType<typeof vi.fn>) => track.mock.calls.map(([, properties]) => properties as AnalyticsEvents['latency_trial']);
  const speed = (value: number): TunableSetting => ({
    key: 'autoMaxSpeed', owner: { kind: 'playback' }, value, governs: 'speed', faster: 'higher', suggest: true, stage: 'speech',
    target: 'speech-speed', labelKey: 'audioPanel.speedMax', values: { kind: 'range', min: 1.1, max: 2, step: 0.1, unit: 'x' },
  });
  /** As the tab's button does. */
  const applyHint = (trial: AppTrial, to: number) => {
    const setting = speed(useSettingsStore.getState().autoMaxSpeed);
    const applied = applySetting(setting, to);
    trial.hintApplied(setting, applied.stands);
    return applied;
  };

  it('the event carries numbers and ids only', async () => {
    const { trial, track, tryOnce } = await setup();
    applyHint(trial, 1.8);
    await tryOnce();
    const [tried] = trial.state.getState().tries;
    expect(JSON.stringify(tried.trace)).toContain('お元気ですか');
    expect(track).toHaveBeenCalledTimes(1);
    const [event] = sent(track);

    /** Every value by its path, however deep. */
    const leaves = (value: unknown, path = ''): Array<[string, unknown]> =>
      (value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, its]) => leaves(its, path ? `${path}.${key}` : key)) : [[path, value]]);
    const number = expect.any(Number);
    expect(Object.fromEntries(leaves(event))).toEqual({
      'providers.transcription': 'fake', 'providers.translation': 'fake', 'providers.speech': 'fake',
      side: 'speaker', turn_mode: 'auto', kind: 'cut', output: 'sound', recording: 'new',
      first_ms: number, average_ms: number, after_stop_ms: number, cuts: number,
      end: 'quiet', hint_applied: 'autoMaxSpeed',
    });
    // A list or an object that is empty has no leaf: nothing but `providers` is one.
    expect(Object.entries(event).filter(([, value]) => value !== null && typeof value === 'object').map(([key]) => key)).toEqual(['providers']);
  });

  it('has the numbers the tab shows, in whole ms', async () => {
    const { trial, track, tryOnce } = await setup();
    await tryOnce();
    const { tries: [tried], recordings: [recording] } = trial.state.getState();
    const { firstMs, averageMs, afterStopMs, cuts } = numbersOf(buildTimeline(tried, recording));
    expect(cuts).toBeGreaterThan(0);
    expect(sent(track)[0]).toMatchObject({ first_ms: Math.round(firstMs!), average_ms: Math.round(averageMs!), after_stop_ms: Math.round(afterStopMs!), cuts });
  });

  it('says of a try with the translation as text only that its times are of the text', async () => {
    const { track, tryOnce } = await setup();
    useSettingsStore.setState({ textOnly: true });
    try { await tryOnce(); } finally { useSettingsStore.setState({ textOnly: false }); }
    expect(sent(track)).toEqual([expect.objectContaining({ output: 'text', first_ms: expect.any(Number) })]);
  });

  it('a number that is not known is null', async () => {
    const { track, tryOnce, trial, clock } = await setup();
    const [unit] = fakeProvider.units;
    const of = unit.capabilities.bind(unit);
    vi.spyOn(unit, 'capabilities').mockImplementation((s) => ({ ...of(s), streams: true }));
    await tryOnce();
    expect(sent(track)[0]).toMatchObject({ kind: 'stream', average_ms: null, cuts: 0 });
    track.mockClear();
    // Stopped before anything was heard.
    await trial.again();
    clock.advance(100);
    await trial.stop();
    await flush();
    expect(sent(track)).toEqual([expect.objectContaining({ recording: 'repeat', end: 'stopped', first_ms: null, average_ms: null, after_stop_ms: null })]);
  });

  it('once per finished try, and never for one that was dropped or made none', async () => {
    const { trial, track, clock, phase, tryOnce } = await setup();
    await tryOnce();
    await trial.again();
    for (let i = 0; i < 60 && phase() !== 'idle'; i++) { clock.advance(1000); await flush(); }
    expect(sent(track).map((e) => e.recording)).toEqual(['new', 'repeat']);

    await trial.again();
    clock.advance(1000);
    trial.abandon();
    await flush();
    await trial.record('speaker');
    clock.advance(500);
    trial.finishRecording();
    await flush();
    expect(trial.state.getState().problem).toBe('too-short');
    trial.clear();
    await flush();
    expect(track).toHaveBeenCalledTimes(2);
    // The first try after everything was deleted is a try like any other.
    await tryOnce();
    expect(track).toHaveBeenCalledTimes(3);
  });

  it('hint_applied: only what was applied since the try before, and still stands', async () => {
    const { trial, track, clock, tryOnce } = await setup();
    await tryOnce();
    applyHint(trial, 1.8);
    // A try that was dropped is none: the change is still to be seen.
    await trial.again();
    clock.advance(1000);
    trial.abandon();
    await flush();
    await tryOnce();
    await tryOnce();
    applyHint(trial, 1.6).undo();
    await tryOnce();
    applyHint(trial, 1.9);
    useSettingsStore.setState({ autoMaxSpeed: 1.2 });
    await tryOnce();
    applyHint(trial, 1.9);
    trial.clear();
    await tryOnce();
    expect(sent(track).map((e) => e.hint_applied)).toEqual([undefined, 'autoMaxSpeed', undefined, undefined, undefined, undefined]);
    expect(sent(track).filter((e) => 'hint_applied' in e)).toHaveLength(1);
  });

  it('goes the way of every other event, and a failing one costs the try nothing', async () => {
    const { session, trial, tryOnce } = await setup();
    const track = vi.fn(() => { throw new Error('no analytics'); });
    session.setBridges({ track });
    await tryOnce();
    expect(track).toHaveBeenCalledTimes(1);
    expect(trial.state.getState()).toMatchObject({ phase: 'idle', tries: [{ end: 'quiet' }] });
  });
});

describe('the account', () => {
  async function hosted() {
    const made = await setup();
    await useProviderStore.getState().load(fakeLeasedProvider);
    runsOn('fake_leased');
    const refetchQuota = vi.fn(async () => {});
    const auth = { signedIn: true, userId: 'u1', getToken: async () => 't' };
    made.session.setBridges({ refetchQuota, auth });
    await useProviderStore.getState().refreshReadiness(fakeLeasedProvider, auth);
    return { ...made, refetchQuota };
  }

  it("a hosted run's end still refetches the balance", async () => {
    const { session, trial, refetchQuota } = await hosted();
    await session.start();
    await session.runner.stop();
    expect(refetchQuota).toHaveBeenCalledTimes(1);
    await flush();

    const order: string[] = [];
    refetchQuota.mockImplementation(async () => { order.push('refetch'); });
    const acquire = fakeLeasedProvider.session!.acquire!;
    vi.spyOn(fakeLeasedProvider.session!, 'acquire').mockImplementationOnce(async (...args) => {
      const lease = await acquire(...args);
      return { ...lease, release: async () => { await lease.release(); order.push('released'); } };
    });
    await trial.record('speaker');
    expect(trial.state.getState().phase).toBe('recording');
    await trial.stop();
    await flush();
    expect(order).toEqual(['released', 'refetch']);
  });

  it('reads it again after an abandoned try only once its source and its lease are released', async () => {
    const { session, trial, sources, refetchQuota } = await hosted();
    const order: string[] = [];
    refetchQuota.mockImplementation(async () => { order.push('refetch'); });
    const acquire = fakeLeasedProvider.session!.acquire!;
    let returned!: () => void;
    vi.spyOn(fakeLeasedProvider.session!, 'acquire').mockImplementationOnce(async (...args) => {
      const lease = await acquire(...args);
      return { ...lease, release: async () => { await new Promise<void>((resolve) => { returned = resolve; }); await lease.release(); order.push('released'); } };
    });
    await trial.record('speaker');
    const closed = heldStop(sources[0]);
    trial.abandon();
    await flush();
    closed();
    await flush();
    // The source is back, the lease is not.
    expect([session.occupancy.get(), session.subtitle.get().canStart, order]).toEqual(['trial', false, []]);
    returned();
    await flush();
    expect(order).toEqual(['released', 'refetch']);
    expect([session.occupancy.get(), session.subtitle.get().canStart]).toEqual([null, true]);
  });

  it.each(['insufficient_balance', 'org_wallet_frozen'])('reads it again when the service refuses a try with %s', async (code) => {
    const { trial, refetchQuota } = await hosted();
    vi.spyOn(fakeLeasedProvider.session!, 'acquire').mockRejectedValueOnce(new AdapterStartError('Refused.', code));
    await trial.record('speaker');
    await flush();
    expect(trial.runner.state.getState()).toMatchObject({ phase: 'idle', lastEnd: { notice: { code } } });
    expect(refetchQuota).toHaveBeenCalledTimes(1);
  });

  it('leaves it alone when a try is refused for another reason', async () => {
    const { trial, refetchQuota } = await hosted();
    vi.spyOn(fakeLeasedProvider.session!, 'acquire').mockRejectedValueOnce(new AdapterStartError('Refused.', 'session_conflict'));
    await trial.record('speaker');
    await flush();
    expect(refetchQuota).not.toHaveBeenCalled();
  });
});

describe('muting', () => {
  it('muting the microphone ends the recording of my side, which is kept', async () => {
    const { trial, clock } = await setup();
    await trial.record('speaker');
    clock.advance(3000);
    useAudioStore.setState({ isMicMuted: true });
    expect(trial.state.getState()).toMatchObject({ phase: 'finishing', recording: { side: 'speaker' }, problem: null });
    await trial.stop();
  });

  it('ends one that begins muted: the mute came while it connected', async () => {
    const { trial, clock, phase } = await setup();
    useProviderStore.getState().updateSettings(fakeProvider, { startDelayMs: 500 });
    await useProviderStore.getState().refreshReadiness(fakeProvider, { signedIn: false, getToken: async () => null });
    const starting = trial.record('speaker');
    await flush();
    useAudioStore.setState({ isMicMuted: true });
    clock.advance(500);
    await starting;
    await flush();
    expect(phase()).toBe('idle');
    expect(trial.state.getState().problem).toBe('nothing-heard');
  });

  it("does not end the recording of the other side", async () => {
    useAudioStore.setState({ mode: 'both' });
    const { trial, phase } = await setup();
    await trial.record('participant');
    useAudioStore.setState({ isMicMuted: true });
    expect(phase()).toBe('recording');
    expect(opened.open.mock.calls).toEqual([['system']]);
    useAudioStore.setState({ isParticipantMuted: true });
    expect(phase()).not.toBe('recording');
    await trial.stop();
  });
});

describe('trialRefusal', () => {
  it('is null when the side can be tried', async () => {
    const { trial } = await setup();
    expect(trial.refusal('speaker')).toBeNull();
  });

  it('session: one runs', async () => {
    const { session, trial } = await setup();
    await session.start();
    expect(trial.refusal('speaker')).toEqual({ code: 'session' });
    await session.runner.stop();
    await flush();
    expect(trial.refusal('speaker')).toBeNull();
  });

  it('muted: my side, and nothing is opened', async () => {
    const { trial } = await setup();
    useAudioStore.setState({ isMicMuted: true });
    expect(trial.refusal('speaker')).toEqual({ code: 'muted' });
    await trial.record('speaker');
    expect(opened.open).not.toHaveBeenCalled();
  });

  it('transcribes-only: a side whose Translate is off', async () => {
    const { trial } = await setup();
    await useProviderStore.getState().load(sonioxProvider);
    useAudioStore.setState({ mode: 'both' });
    const lineUp = { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, transcriptionOnly: false, translateBySide: { speaker: true, participant: false } };
    useLineUpStore.setState({ stored: true, unstoredProvider: null, lineUp });
    expect(trial.refusal('speaker')).not.toEqual({ code: 'transcribes-only' });
    expect(trial.refusal('participant')).toEqual({ code: 'transcribes-only' });
  });

  it('face-to-face', async () => {
    const { trial } = await setup();
    const plan = fakeProvider.units[0];
    const of = plan.capabilities.bind(plan);
    vi.spyOn(plan, 'capabilities').mockImplementation((s) => ({ ...of(s), faceToFace: true }));
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' } as never);
    useProviderStore.setState({ entries: { ...useProviderStore.getState().entries } });
    expect(trial.refusal('speaker')).toEqual({ code: 'face-to-face' });
  });

  it("start: Start's own reason", async () => {
    const { trial } = await setup();
    useAudioStore.setState({ selectedInputDevice: null });
    expect(trial.refusal('speaker')).toMatchObject({ code: 'start', notice: { code: 'no_microphone' } });
  });

  it('start: checks under way, a preset half applied, a side the mode does not run', async () => {
    const { trial } = await setup();
    expect(trial.refusal('participant')).toMatchObject({ code: 'start', notice: { code: 'no_legs' } });
    usePresetStore.setState({ busy: true });
    expect(trial.refusal('speaker')).toMatchObject({ code: 'start', notice: { code: 'readiness_pending' } });
    usePresetStore.setState({ busy: false });
    useProviderStore.setState({ readiness: { fake: { state: 'checking' } } } as never);
    expect(trial.refusal('speaker')).toMatchObject({ code: 'start', notice: { code: 'readiness_pending' } });
  });

  it('needs-presses: a recording without the key cannot be replayed with one, and a new one can be made', async () => {
    const { trial, tryOnce, sources, clock } = await setup();
    await tryOnce();
    useTurnModeStore.setState({ turnMode: 'push-to-talk' });
    expect(trial.refusal('speaker')).toEqual({ code: 'needs-presses' });
    await trial.again();
    expect(trial.state.getState().phase).toBe('idle');
    await trial.record('speaker');
    expect(trial.state.getState().phase).toBe('recording');
    expect(sources).toHaveLength(2);
    clock.advance(100);
    await trial.stop();
  });

  it('stale-recording: another microphone, cleaning or language, until it is set back', async () => {
    const { trial, tryOnce } = await setup();
    await tryOnce();
    expect(trial.refusal('speaker')).toBeNull();
    const audio = useAudioStore.getState();
    const mic = { selectedInputDevice: audio.selectedInputDevice, noiseSuppressionMode: audio.noiseSuppressionMode, echoCancellationMode: audio.echoCancellationMode };
    for (const [changed, change] of [
      ['source', { selectedInputDevice: { deviceId: 'mic-2', label: 'Other' } }],
      ['noise-suppression', { noiseSuppressionMode: 'changed' }],
      ['echo-cancellation', { echoCancellationMode: 'changed' }],
    ] as const) {
      useAudioStore.setState(change as never);
      expect(trial.refusal('speaker')).toEqual({ code: 'stale-recording', changed });
      useAudioStore.setState(mic);
      expect(trial.refusal('speaker')).toBeNull();
    }
    const { entries } = useProviderStore.getState();
    useProviderStore.setState({ entries: { ...entries, fake: { ...entries.fake, pair: { source: 'zh', target: 'ja' } } } });
    expect(trial.refusal('speaker')).toEqual({ code: 'stale-recording', changed: 'language' });
  });
});

describe('trialSides', () => {
  it('the sides the mode runs and the line-up translates', async () => {
    await setup();
    await useProviderStore.getState().load(sonioxProvider);
    expect(trialSides()).toEqual(['speaker']);
    useAudioStore.setState({ mode: 'both' });
    expect(trialSides()).toEqual(['speaker', 'participant']);
    const lineUp = { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, transcriptionOnly: false, translateBySide: { speaker: true, participant: false } };
    useLineUpStore.setState({ stored: true, unstoredProvider: null, lineUp });
    expect(trialSides()).toEqual(['speaker']);
  });
});

describe('describe', () => {
  /** The plan of a try as it runs over the stores as `change` leaves them. */
  async function planOf(change: () => void = () => {}, side: 'speaker' | 'participant' = 'speaker') {
    const { trial, tryOnce } = await setup();
    change();
    await tryOnce(3000, side);
    return trial.state.getState().tries[0]?.plan;
  }

  it('names the units, the turn mode and the speed in effect', async () => {
    useSettingsStore.setState({ playbackSpeedMode: 'auto', autoMaxSpeed: 1.8 });
    expect(await planOf()).toEqual({
      stages: { transcription: 'fake:whole', translation: 'fake:whole', speech: 'fake:whole' },
      here: { transcription: false, translation: false, speech: false }, tunes: ['speed'], tunesRelease: false,
      streams: false, speaks: true, polish: false, turnMode: 'auto',
      settings: { playbackSpeedMode: 'auto', autoMaxSpeed: 1.8 },
      // What is stored, in effect or not.
      stored: {
        languages: { source: 'en', target: 'ja' }, fake: expect.objectContaining({ startDelayMs: 0 }),
        shared: { autoMaxSpeed: 1.8, fixedSpeed: 1, optimizeSpeechProvider: '' },
      },
      described: {
        'shared.autoMaxSpeed': { labelKey: 'audioPanel.speedMax', values: expect.objectContaining({ kind: 'range', unit: 'x' }) },
        'shared.fixedSpeed': expect.anything(), 'shared.optimizeSpeechProvider': expect.anything(),
      },
    });
  });

  it('here: the stages of a provider that runs on this computer', async () => {
    const kind = vi.spyOn(fakeProvider as { kind: string }, 'kind', 'get' as never);
    kind.mockReturnValue('local' as never);
    expect((await planOf()).here).toEqual({ transcription: true, translation: true, speech: true });
  });

  it('speaks: not with the translation as text only', async () => {
    expect((await planOf(() => useSettingsStore.setState({ textOnly: true }))).speaks).toBe(false);
  });

  it('speaks: for the other side only while I hear it', async () => {
    const both = (participantSpeech: boolean) => () => {
      useAudioStore.setState({ mode: 'both', selectedParticipantSource: { deviceId: 'app:1', label: 'Call' } } as never);
      useRoutingStore.setState({ participantSpeech });
    };
    expect((await planOf(both(false), 'participant')).speaks).toBe(false);
    expect((await planOf(both(true), 'participant')).speaks).toBe(true);
  });

  it('streams: what the unit says, else whether it cuts at silence only; and the value of each setting it names', async () => {
    const unit = fakeProvider.units[0];
    const of = unit.capabilities.bind(unit);
    const spy = vi.spyOn(unit, 'capabilities');
    spy.mockImplementation((s) => ({ ...of(s), boundaries: 'silence' }));
    expect((await planOf()).streams).toBe(true);
    spy.mockImplementation((s) => ({
      ...of(s), boundaries: 'silence', streams: false, appCuts: () => true,
      latencySettings: [{ key: 'startDelayMs', governs: 'cut', faster: 'lower', values: { kind: 'range', min: 0, max: 1, step: 1, unit: 'ms' }, suggest: true, target: 'languages', labelKey: 'x' }],
    }));
    const plan = await planOf();
    expect(plan.streams).toBe(false);
    expect(plan.tunes).toEqual(['cut', 'speed']);
    expect(plan.settings).toEqual({ 'fake.startDelayMs': 0, 'turnDetection.minSilence': 1.4, playbackSpeedMode: 'auto', autoMaxSpeed: 1.5 });
  });
});

describe('what changed from one try to the next', () => {
  const change = (next: object) => {
    const { entries } = useProviderStore.getState();
    useProviderStore.setState({ entries: { ...entries, fake: { ...entries.fake, ...next } } });
  };
  const settings = (next: object) => change({ settings: { ...(useProviderStore.getState().entries.fake.settings as object), ...next } });
  const lists = (...latencySettings: object[]) => {
    const unit = fakeProvider.units[0];
    const of = unit.capabilities.bind(unit);
    vi.spyOn(unit, 'capabilities').mockImplementation((s) => ({ ...of(s), appCuts: () => true, latencySettings: latencySettings as never }));
  };
  const CUT = { key: 'startDelayMs', governs: 'cut', faster: 'lower', values: { kind: 'range', min: 0, max: 1, step: 1, unit: 'ms' }, suggest: true, target: 'languages', labelKey: 'x' };
  /** What each of `steps` changed, in the plans the tries ran with. */
  async function after(...steps: Array<() => void>) {
    const { trial, tryOnce } = await setup();
    await tryOnce();
    for (const step of steps) { step(); await tryOnce(); }
    const plans = trial.state.getState().tries.map((t) => t.plan);
    expect(plans).toHaveLength(steps.length + 1);
    return plans.slice(1).map((now, i) => {
      const { named, other } = changesBetween(plans[i], now);
      return { named: named.map(({ id, to }) => [id, to]), other };
    });
  }
  const NOTHING = { named: [], other: false };

  it('a setting with a name, another one, a language', async () => {
    expect(await after(
      () => useSettingsStore.setState({ autoMaxSpeed: 1.8 }),
      () => settings({ somethingElse: 1 }),
      () => change({ pair: { source: 'en', target: 'zh' } }),
      () => {},
    )).toEqual([{ named: [['shared.autoMaxSpeed', 1.8]], other: false }, { named: [], other: true }, { named: [], other: true }, NOTHING]);
  });

  it('of a setting stored as an object, the member that has a name, and the others', async () => {
    lists({ ...CUT, key: 'effort', member: 'level', governs: 'translate', values: { kind: 'choice', slowToFast: ['high', 'low'] } });
    expect(await after(
      () => settings({ effort: { level: 'high', typed: '' } }),
      () => settings({ effort: { level: 'low', typed: '' } }),
      () => settings({ effort: { level: 'low', typed: 'most' } }),
    )).toEqual([expect.anything(), { named: [['fake.effort.level', 'low']], other: false }, { named: [], other: true }]);
  });

  it('text only and spoken again: no setting was changed', async () => {
    lists(CUT, { ...CUT, key: 'failAfterMs', governs: 'wait' });
    useSettingsStore.setState({ textOnly: false });
    expect(await after(() => useSettingsStore.setState({ textOnly: true }), () => useSettingsStore.setState({ textOnly: false }))).toEqual([NOTHING, NOTHING]);
  });

  it.each([['fake'], ['soniox']])('a held key and automatic again, over %s: no setting was changed, and the hint sees those in effect', async (id) => {
    await setup();
    if (id === 'soniox') await useProviderStore.getState().load(sonioxProvider);
    else lists(CUT);
    runsOn(id);
    const seen = (['auto', 'push-to-talk', 'auto'] as const).map((turnMode) => { useTurnModeStore.setState({ turnMode }); return trialNow('speaker')!; });
    expect(changesBetween(seen[0], seen[1])).toEqual(NOTHING);
    expect(changesBetween(seen[1], seen[2])).toEqual(NOTHING);
    const cuts = seen.map((now) => now.settings.filter((s) => s.governs === 'cut').length);
    expect(cuts[0]).toBeGreaterThan(cuts[1]);
    useSettingsStore.setState({ textOnly: true });
    const silent = trialNow('speaker')!;
    useSettingsStore.setState({ textOnly: false });
    expect(silent.settings.some((s) => s.governs === 'speed' || s.governs === 'wait')).toBe(false);
    expect(changesBetween(seen[2], silent)).toEqual(NOTHING);
    expect(changesBetween(silent, seen[2])).toEqual(NOTHING);
  });
});

describe('trialNow', () => {
  const kindOf = (kind: string) => vi.spyOn(fakeProvider as { kind: string }, 'kind', 'get' as never).mockReturnValue(kind as never);

  it('says what a try would run with now; null for a side that does not run', async () => {
    await setup();
    useSettingsStore.setState({ playbackSpeedMode: 'auto', autoMaxSpeed: 1.8 });
    expect(trialNow('speaker')).toMatchObject({
      stages: { transcription: 'fake:whole', translation: 'fake:whole', speech: 'fake:whole' }, turnMode: 'auto',
      settings: [{ key: 'autoMaxSpeed', value: 1.8 }],
    });
    expect(trialNow('speaker')!.speaks).toBe(true);
    useSettingsStore.setState({ textOnly: true });
    try { expect(trialNow('speaker')!.speaks).toBe(false); } finally { useSettingsStore.setState({ textOnly: false }); }
    expect(trialNow('participant')).toBeNull();
    runsOn(null);
    useProviderStore.setState({ entries: {} });
    expect(trialNow('speaker')).toBeNull();
  });

  it.each([['own-key', 'once'], ['managed', 'once'], ['local', 'no'], ['online', 'no']] as const)('billed: a %s service, %s', async (kind, billed) => {
    await setup();
    kindOf(kind);
    expect(trialNow('speaker')?.billed).toBe(billed);
  });

  it('billed twice with both sides on connections of their own, once when they share one', async () => {
    await setup();
    kindOf('own-key');
    useAudioStore.setState({ mode: 'both', selectedParticipantSource: { deviceId: 'app:1', label: 'Call' } } as never);
    expect(trialNow('speaker')?.billed).toBe('twice');
    const [unit] = fakeProvider.units;
    const of = unit.capabilities.bind(unit);
    vi.spyOn(unit, 'capabilities').mockImplementation((s) => ({ ...of(s), oneConnection: () => true }));
    expect(trialNow('speaker')?.billed).toBe('once');
  });

  describe('with one connection for both sides chosen, each still has its own, and is billed', () => {
    const line = async (next: object) => {
      await setup();
      for (const p of [sonioxProvider, edgeProvider, bingProvider]) await useProviderStore.getState().load(p as never);
      useProviderStore.getState().updateSettings(sonioxProvider, { bothModeSharedSession: true });
      useAudioStore.setState({ mode: 'both', selectedParticipantSource: { deviceId: 'app:1', label: 'Call' } } as never);
      useLineUpStore.setState({ stored: true, unstoredProvider: null, lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, transcriptionOnly: false, translateBySide: { speaker: true, participant: true }, ...next } });
      return trialNow('speaker')?.billed;
    };
    it('not where both sides ask for the same', async () => { expect(await line({})).toBe('once'); });
    it('where only one side is translated', async () => { expect(await line({ translateBySide: { speaker: true, participant: false } })).toBe('twice'); });
    it('where another service translates', async () => { expect(await line({ translation: 'bing', speech: 'edge' })).toBe('twice'); });
  });
});

describe('describe under a held key', () => {
  it.each([['inside', false], ['release', true]] as const)('a cut that works there, %s: whether it decides the one after a release too', async (whileHeld, tunesRelease) => {
    const unit = fakeProvider.units[0];
    const of = unit.capabilities.bind(unit);
    vi.spyOn(unit, 'capabilities').mockImplementation((s) => ({
      ...of(s),
      latencySettings: [{ key: 'startDelayMs', governs: 'cut', faster: 'lower', values: { kind: 'range', min: 0, max: 1, step: 1, unit: 'ms' }, whileHeld, suggest: true, target: 'languages', labelKey: 'x' }],
    }));
    const { trial, tryOnce } = await setup();
    await tryOnce();
    expect(trial.state.getState().tries[0].plan).toMatchObject({ tunes: ['cut', 'speed'], tunesRelease });
  });
});

describe('getAppTrial', () => {
  it("is one trial over the page's session, and what trialRefusal speaks for", async () => {
    const { clock } = await setup();
    configureAppSession({ clock, ipc: null, history: null, notes: null, liveNotes: null });
    const trial = getAppTrial();
    expect(getAppTrial()).toBe(trial);
    expect(getAppSession().occupancy.trial()?.state).toBe(trial.state);
    expect(trialRefusal('speaker')).toBeNull();
    await trial.record('speaker');
    expect(occupied.get()).toBe('trial');
    expect(trialRefusal('speaker')).toBeNull();
    await trial.stop();
    await flush();
    expect(occupied.get()).toBeNull();
    await getAppSession().start();
    expect(trialRefusal('speaker')).toEqual({ code: 'session' });
    await getAppSession().runner.stop();
  });
});
