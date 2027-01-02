// The Trial tab after a try: what to change next, the tries beside each other, and hearing one again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { PreviewClip } from '../../lib/audio/previewClip';
import type { RunState } from '../../lib/session/types';
import { storedAt, type TunableSetting } from '../../lib/trial/sharedSettings';
import type { Recording, TrialState, Try, TryPlan } from '../../lib/trial/types';

const env = vi.hoisted(() => ({
  trial: null as unknown,
  refusal: null as unknown,
  sides: ['speaker'],
  /** The plan in effect, by side; null: it is not known. */
  now: null as null | ((side: string) => unknown),
  holds: null as null | 'session' | 'trial',
  occupancy: new Set<() => void>(),
}));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) },
}));
vi.mock('../../app/trial', () => ({
  getAppTrial: () => env.trial,
  trialRefusal: () => env.refusal,
  trialSides: () => env.sides,
  trialNow: (side: string) => env.now?.(side) ?? null,
}));
vi.mock('../../app/session', () => ({
  getAppSession: () => ({
    occupancy: {
      get: () => env.holds, sessionHolds: () => env.holds === 'session',
      subscribe: (l: () => void) => { env.occupancy.add(l); return () => { env.occupancy.delete(l); }; },
    },
    subtitle: { get: () => ({}), subscribe: () => () => {} },
  }),
}));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: () => {} }) }));
const sound = vi.hoisted(() => ({
  shots: [] as Array<{ clip: { audio: Float32Array; sampleRate: number }; outlet: string; end(): void; fail(e: Error): void }>,
  playedS: 0 as number | null,
  stopPreview: vi.fn(),
}));
vi.mock('../../lib/audio/appAudio', () => ({
  getAppAudio: async () => ({
    playback: {
      preview: (clip: PreviewClip, outlet: string) => new Promise<void>((end, fail) => { sound.shots.push({ clip, outlet, end, fail }); }),
      stopPreview: sound.stopPreview,
      previewedS: () => sound.playedS,
    },
  }),
}));
const mixes = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../lib/trial/listen', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/trial/listen')>();
  return { ...actual, mixForListening: (...a: Parameters<typeof actual.mixForListening>) => { mixes.count += 1; return actual.mixForListening(...a); } };
});

import { fixture, recordingWith, type FixtureName } from '../../lib/trial/fixtures/load';
import { sonioxProvider } from '../../providers/soniox/provider';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { TrialTab } from './TrialTab';
import { resetTrialView, useTrialView } from './useTrial';

const IDLE: TrialState = { phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null };
let trial: { state: StoreApi<TrialState>; runner: { state: StoreApi<RunState> }; again: ReturnType<typeof vi.fn>; record: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn>; hintApplied: ReturnType<typeof vi.fn> };

const range = (min: number, max: number, step: number, unit: 'ms' | 's' | 'x' | '') => ({ kind: 'range', min, max, step, unit }) as const;
const of = (s: Partial<TunableSetting>): TunableSetting => ({
  key: 'endpointMaxDelayMs', owner: { kind: 'provider', id: 'soniox' }, value: 2000, governs: 'cut', faster: 'lower', suggest: true,
  target: 'turn-detection-tuning', labelKey: 'settings.sonioxEndpointMaxDelay', stage: 'transcription', values: range(500, 3000, 100, 'ms'), ...s,
});
const WAIT = of({ key: 'speechWaitMs', governs: 'wait', value: 1600, stage: 'speech', target: 'voice-settings', labelKey: 'settings.sonioxSpeechWait', values: range(0, 2000, 100, 'ms') });
const SPEED = of({ key: 'autoMaxSpeed', owner: { kind: 'playback' }, governs: 'speed', faster: 'higher', value: 1.5, stage: 'speech', target: 'speech-speed', labelKey: 'audioPanel.speedMax', values: range(1.1, 2, 0.1, 'x') });
const idOf = ({ owner, key }: TunableSetting) => (owner.kind === 'provider' ? `${owner.id}.${key}` : key);
/** As the plan of a try has them, where nothing but `settings` is stored. */
const storedOf = (settings: readonly TunableSetting[]): Pick<TryPlan, 'stored' | 'described'> => {
  const stored: Record<string, Record<string, TunableSetting['value']>> = {};
  const described: NonNullable<TryPlan['described']> = Object.fromEntries(settings.map((s) => {
    const { owner, key } = storedAt(s);
    (stored[owner] ??= {})[key] = s.value;
    return [`${owner}.${key}`, { labelKey: s.labelKey, values: s.values }];
  }));
  return { stored, described };
};
const ranWith = (settings: readonly TunableSetting[]): Pick<TryPlan, 'settings' | 'stored' | 'described' | 'tunes'> => ({
  settings: Object.fromEntries(settings.map((s) => [idOf(s), s.value])),
  ...storedOf(settings),
  tunes: [...new Set(settings.map((s) => s.governs))],
});

/** What is stored now under the settings of `listed`. */
const inEffect = (listed: readonly TunableSetting[]) => listed.map((s) => ({
  ...s,
  value: s.owner.kind === 'provider' ? (useProviderStore.getState().entries[s.owner.id].settings as Record<string, number>)[s.key] : (useSettingsStore.getState() as unknown as Record<string, number>)[s.key],
}));

beforeEach(async () => {
  // The frames too: the playhead is moved on them.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.setSystemTime(100_000);
  env.refusal = null; env.holds = null; env.now = null;
  sound.shots = []; sound.playedS = 0; sound.stopPreview.mockReset(); mixes.count = 0;
  sound.stopPreview.mockImplementation(() => { sound.shots[sound.shots.length - 1]?.end(); });
  trial = {
    state: createStore<TrialState>(() => IDLE),
    runner: { state: createStore<RunState>(() => ({ phase: 'idle', participantSpeech: false }) as RunState) },
    again: vi.fn(async () => {}), record: vi.fn(async () => {}), clear: vi.fn(() => trial.state.setState(IDLE, true)),
    hintApplied: vi.fn(),
  };
  env.sides = ['speaker'];
  env.trial = { attempt: () => null, recordingSoFar: () => null, ...trial };
  resetTrialView();
  useTurnModeStore.setState({ turnMode: 'auto', pushKey: 'Space' });
  useSettingsStore.setState({ settingsNavigationTarget: null, autoMaxSpeed: 1.5 });
  await useProviderStore.getState().load(sonioxProvider);
  useProviderStore.getState().updateSettings(sonioxProvider, { endpointMaxDelayMs: 2000, speechWaitMs: 1600, endpointSensitivity: 0 });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const set = (next: Partial<TrialState>) => act(() => { trial.state.setState(next); });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const next = () => screen.getByRole('region', { name: /^Next step/ });
const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole('button', { name });
const row = (n: number) => within(screen.getByRole('table')).getAllByRole('row').find((r) => within(r).queryByRole('button', { name: new RegExp(`^Try ${n}\\b`) }))!;
/** The row of a try as its column names say it. */
const cells = (n: number) => {
  const names = within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent!);
  const values = [...row(n).children].map((c) => c.textContent!);
  return Object.fromEntries(names.map((name, i) => [name, values[i]]));
};

/** Two clips of the other side's sound, as the silent playback keeps them. */
const played = (t: Try) => [500, 4000].map((ms) => ({ feed: 'speaker', atMs: t.startedAt + ms, pcm: new Int16Array(24_000).fill(3000) })) as unknown as Try['played'];

interface Made { name?: FixtureName; settings?: readonly TunableSetting[]; change?: (t: Try) => Partial<Try>; plan?: Partial<TryPlan> }
function make(id: number, { name = 'soniox-cut', settings = [of({}), WAIT, SPEED], change = () => ({}), plan = {} }: Made = {}): { t: Try; recording: Recording } {
  const f = fixture(name);
  return { t: { ...f.try, id, plan: { ...f.try.plan, ...ranWith(settings), ...plan }, ...change(f.try) }, recording: f.recording };
}
/** The tab with tries over one recording. The settings in effect are those of the last of them, and follow the stores. */
function shown(...tries: Made[]) {
  const made = (tries.length > 0 ? tries : [{}]).map((m, i) => make(i + 1, m));
  const last = made[made.length - 1].t;
  const listed = tries[tries.length - 1]?.settings ?? [of({}), WAIT, SPEED];
  env.now = () => ({ stages: last.plan.stages, turnMode: last.plan.turnMode, speaks: last.plan.speaks, settings: inEffect(listed), ...storedOf(inEffect(listed)), billed: 'no' });
  const recordings = [...new Map(made.map(({ t, recording }) => [t.recordingId, { ...recording, id: t.recordingId }])).values()];
  trial.state.setState({ recording: recordings[recordings.length - 1], recordings, tries: made.map(({ t }) => t) });
  return { ...render(<TrialTab />), made };
}
const stored = () => useProviderStore.getState().entries.soniox.settings as unknown as Record<string, number>;

describe('what to change next', () => {
  it("the hint's button writes the setting and offers undo", () => {
    shown();
    expect(next()).toHaveTextContent(/cut in the middle/);
    expect(next()).toHaveTextContent(/the delay may grow/);
    const change = button('Change to 2.5 s', next());
    change.focus();
    fireEvent.click(change);
    expect(stored().endpointMaxDelayMs).toBe(2500);
    expect(next()).toHaveTextContent(/Max Pause Before Finalizing.*Changed to 2\.5 s/);
    // The button that had the focus is gone.
    expect(button('Try again, same recording', next())).toHaveFocus();
    fireEvent.click(button('Undo', next()));
    expect(stored().endpointMaxDelayMs).toBe(2000);
    expect(button('Change to 2.5 s', next())).toHaveFocus();
  });

  it('try again is offered after applying', () => {
    shown();
    expect(within(next()).queryByRole('button', { name: /^Try again/ })).toBeNull();
    fireEvent.click(button('Change to 2.5 s', next()));
    fireEvent.click(button('Try again, same recording', next()));
    expect(trial.again).toHaveBeenCalledTimes(1);
    // A hint is about the newest try: while the next one runs there is none.
    set({ phase: 'connecting' });
    expect(screen.queryByRole('region', { name: /^Next step/ })).toBeNull();
  });

  it('the setting can be opened', () => {
    shown();
    fireEvent.click(button('Open the setting', next()));
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('turn-detection-tuning');
  });

  it('tells the trial which setting was applied, and whether it still stands', () => {
    shown();
    expect(trial.hintApplied).not.toHaveBeenCalled();
    fireEvent.click(button('Change to 2.5 s', next()));
    expect(trial.hintApplied).toHaveBeenCalledTimes(1);
    const [setting, stands] = trial.hintApplied.mock.calls[0];
    expect(setting).toMatchObject({ key: 'endpointMaxDelayMs' });
    expect(stands()).toBe(true);
    fireEvent.click(button('Undo', next()));
    expect(stands()).toBe(false);
  });

  it('what was applied is still there after a visit to another tab, and gone once the user changed it on', () => {
    shown();
    fireEvent.click(button('Change to 2.5 s', next()));
    cleanup();
    render(<TrialTab />);
    expect(button('Undo', next())).toBeTruthy();
    act(() => { useProviderStore.getState().updateSettings(sonioxProvider, { endpointMaxDelayMs: 900 }); });
    expect(within(next()).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(next()).toHaveTextContent(/settings have changed since this try/);
    expect(button('Try again, same recording', next())).toBeEnabled();
  });

  it('a hint that did not help is not given again', () => {
    shown();
    fireEvent.click(button('Change to 2.5 s', next()));
    const second = make(2, { settings: [of({ value: 2500 }), WAIT, SPEED] }).t;
    set({ tries: [...trial.state.getState().tries, second] });
    // The sentence was cut inside again: whole sentences by this setting are spent, and what is left is another wait.
    expect(next()).toHaveTextContent(/Wait before speaking/);
    expect(next()).toHaveTextContent(/choppier/);
  });

  it('other services in effect, or another speech mode: no hint from the try, but to try again', () => {
    shown();
    const now = env.now!('speaker') as { stages: TryPlan['stages'] };
    env.now = () => ({ ...now, stages: { ...now.stages, speech: 'edge:speech' } });
    act(() => { useSettingsStore.setState({ textOnly: true }); });
    expect(next()).toHaveTextContent(/settings have changed since this try/);
    env.now = () => ({ ...now, turnMode: 'push-to-talk' });
    act(() => { useSettingsStore.setState({ textOnly: false }); });
    expect(next()).toHaveTextContent(/settings have changed since this try/);
    env.now = () => now;
    act(() => { useSettingsStore.setState({ textOnly: true }); });
    expect(next()).not.toHaveTextContent(/settings have changed since this try/);
    env.now = () => ({ ...now, speaks: false });
    act(() => { useSettingsStore.setState({ textOnly: false }); });
    expect(next()).toHaveTextContent(/settings have changed since this try/);
  });

  it('another voice or language in the same service: no hint from the try, but to try again', () => {
    shown();
    const now = env.now!('speaker') as Pick<TryPlan, 'stored'>;
    env.now = () => ({ ...now, stored: { ...now.stored, soniox: { ...now.stored!.soniox, voice: 'other' } } });
    const { t } = make(1, { plan: { stored: { ...now.stored, soniox: { ...now.stored!.soniox, voice: 'one' } } } });
    set({ tries: [t] });
    expect(next()).toHaveTextContent(/settings have changed since this try/);
  });

  it('once the next try shows what the change did, it can still be taken back', () => {
    shown();
    fireEvent.click(button('Change to 2.5 s', next()));
    set({ tries: [...trial.state.getState().tries, make(2, { settings: [of({ value: 2500 }), WAIT, SPEED] }).t] });
    expect(next()).toHaveTextContent(/Wait before speaking/);
    expect(next()).toHaveTextContent(/Max Pause Before Finalizing Changed to 2\.5 s before this try/);
    fireEvent.click(button('Undo', next()));
    expect(stored().endpointMaxDelayMs).toBe(2000);
    expect(next()).toHaveTextContent(/settings have changed since this try/);
    expect(within(next()).queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('also after a try that tells nothing, until the user changed it on', () => {
    shown();
    fireEvent.click(button('Change to 2.5 s', next()));
    set({ tries: [...trial.state.getState().tries, make(2, { settings: [of({ value: 2500 }), WAIT, SPEED], change: () => ({ disturbed: 'late' }) }).t] });
    expect(button('Undo', next())).toBeEnabled();
    act(() => { useProviderStore.getState().updateSettings(sonioxProvider, { endpointMaxDelayMs: 900 }); });
    expect(screen.queryByRole('region', { name: /^Next step/ })).toBeNull();
  });

  it('another model or service: opens the stage that took longest', () => {
    shown({ name: 'separate-stages', settings: [] });
    expect(next()).toHaveTextContent(/Another model or service may be faster/);
    fireEvent.click(button('Open the setting', next()));
    expect(useSettingsStore.getState().settingsNavigationTarget).toMatch(/^lineup-(transcription|translation|speech)-part$/);
  });

  it('with no setting left, a new recording in shorter sentences', () => {
    shown({ name: 'stream', settings: [] });
    expect(next()).toHaveTextContent(/shorter sentences/);
    fireEvent.click(button('Record again', next()));
    expect(trial.record).toHaveBeenCalledWith('speaker');
    fireEvent.click(button('Open the line-up', next()));
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('lineup');
  });

  it('with the other side picked there is no next step for this one: its buttons would run this one', () => {
    env.sides = ['speaker', 'participant'];
    shown();
    expect(next()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'What the other side says' }));
    expect(screen.queryByRole('region', { name: /^Next step/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again, same recording' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'What I say' }));
    expect(next()).toBeTruthy();
  });

  it('of the other side it never says that I speak', () => {
    env.sides = ['participant'];
    for (const name of ['soniox-cut', 'separate-stages', 'stream', 'service-speaks'] as const) {
      shown({ name, settings: name === 'soniox-cut' ? undefined : [], change: (t) => ({
        side: 'participant', trace: t.trace.map((e) => ({ ...e, leg: 'participant' })), heard: t.heard.map((h) => ({ ...h, leg: 'participant', voice: 'participant' })),
      }) });
      expect(next().textContent).not.toMatch(/\b(you|your|say it)\b/i);
      cleanup();
    }
  });

  it.each([{ disturbed: 'late' }, { end: 'failed' }] as Array<Partial<Try>>)('a doubtful try gives no hint: %o', (change) => {
    shown({ change: () => change });
    expect(screen.queryByRole('region', { name: /^Next step/ })).toBeNull();
  });

  it('nothing is changed while a session runs', () => {
    env.holds = 'session';
    env.refusal = { code: 'session' };
    shown();
    expect(button('Change to 2.5 s', next())).toBeDisabled();
  });

  it('a cut decided by a held key is not called cut by stopping', () => {
    shown({ name: 'push-to-talk', settings: [of({ whileHeld: 'inside' }), WAIT] });
    expect(next().textContent).not.toMatch(/undefined|trial\./);
  });
});

describe('the tries beside each other', () => {
  it('tries list what changed', () => {
    shown(
      {},
      { settings: [of({ value: 2500 }), WAIT, SPEED] },
      { settings: [of({ value: 2500 }), WAIT, { ...SPEED, value: 1.8 }], plan: { turnMode: 'push-to-talk' } },
      { settings: [], plan: { stages: { transcription: 'gemini:whole', translation: 'gemini:whole', speech: 'gemini:whole' } } },
      { settings: [], plan: { stages: { transcription: 'gemini:whole', translation: 'gemini:whole', speech: 'gemini:whole' } } },
    );
    expect(cells(1)['What changed']).toBe('–');
    expect(cells(2)['What changed']).toBe('Max Pause Before Finalizing: 2.5 s');
    expect(cells(3)['What changed']).toBe('Push-to-Talk, Maximum speed: 1.8×');
    expect(cells(4)['What changed']).toBe('Service: Google Gemini, Auto');
    expect(cells(5)['What changed']).toBe('Nothing');
    expect(cells(2)).toMatchObject({ Recording: 'A', Cuts: expect.stringMatching(/^\d+$/), 'First translation': expect.stringMatching(/^\d+\.\d s$/), Average: expect.stringMatching(/\d s$/), 'After you stop': expect.stringMatching(/\d s$/) });
    // Newest first.
    expect(within(screen.getByRole('table')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Try 5', 'Try 4', 'Try 3', 'Try 2', 'Try 1']);
  });

  it('another speech mode, or text only, is all that changed: the settings that stop or start to count were not', () => {
    const both = storedOf([of({}), WAIT, SPEED]);
    shown(
      { plan: both }, { settings: [WAIT, SPEED], plan: { ...both, turnMode: 'push-to-talk' } }, { plan: both },
      { settings: [of({})], plan: { ...both, speaks: false } }, { plan: { ...both, speaks: true } },
    );
    expect([2, 3, 4, 5].map((n) => cells(n)['What changed'])).toEqual(['Push-to-Talk', 'Auto', 'Text only', 'Spoken']);
  });

  it('a change in settings that are not listed is not called nothing', () => {
    shown({ plan: { stored: { soniox: { voice: 'a' } } } }, { plan: { stored: { soniox: { voice: 'b' } } } });
    expect(cells(2)['What changed']).toBe('Other settings');
  });

  it('polish turned off, and the side', () => {
    const POLISH = of({ key: 'optimizeSpeechProvider', owner: { kind: 'polish' }, governs: 'polish', value: 'openai_text', stage: 'translation', labelKey: 'settingsPage.lineup.stages.optimize', values: { kind: 'choice', slowToFast: ['openai_text', ''] } });
    const OFF = { ...POLISH, value: '' };
    shown({ settings: [OFF] }, { settings: [POLISH], plan: { polish: true } }, { settings: [OFF] }, { settings: [OFF], change: () => ({ side: 'participant' }) });
    expect(cells(2)['What changed']).toBe('Polish: OpenAI Text Model');
    expect(cells(3)['What changed']).toBe('Polish: Off');
    expect(cells(4)['What changed']).toBe('What the other side says');
  });

  it('each recording has its letter, and keeps it when an older one goes', () => {
    shown({}, { change: () => ({ recordingId: 7 }) });
    expect([cells(1).Recording, cells(2).Recording]).toEqual(['A', 'B']);
    const { tries, recordings } = trial.state.getState();
    set({ tries: tries.slice(1), recordings: recordings.slice(1) });
    expect(cells(2).Recording).toBe('B');
  });

  /** The line under a try that was cut short: the one before it, as far as both ran. */
  const beside = () => screen.queryAllByText(/over the same first/).map((cell) => [...cell.parentElement!.children].map((c) => c.textContent));
  const short: Made = { change: () => ({ end: 'stopped', ranMs: 2500 }) };

  it('tries cut short are compared over the shared stretch', () => {
    shown({}, {}, short);
    // Those that finished have all their numbers, whatever came after them.
    expect(cells(1)).toMatchObject({ Cuts: '2', 'After you stop': expect.stringMatching(/\d s$/) });
    expect(cells(2)).toMatchObject({ ...cells(1), Try: 'Try 2', 'What changed': 'Nothing' });
    expect(cells(3)).toMatchObject({ Cuts: '1', 'After you stop': '–' });
    expect(beside()).toEqual([['Try 2 over the same first 2.1 s', '', '1', cells(3)['First translation'], cells(3).Average, '–']]);
  });

  it('a try that finished after one cut short keeps its full numbers', () => {
    shown(short, {});
    expect(cells(2)).toMatchObject({ Cuts: '2', 'After you stop': expect.stringMatching(/\d s$/) });
    expect(beside()).toEqual([]);
  });

  it('two cut short: as far as both ran; a failed one is neither compared nor compared with', () => {
    shown(short, { change: () => ({ end: 'limit', ranMs: 5900 }) });
    expect(cells(2)).toMatchObject({ Try: 'Try 2Not finishedfirst 2.1 s', Cuts: '1' });
    expect(beside()).toHaveLength(1);
    cleanup();
    shown({}, { change: () => ({ end: 'failed', ranMs: 2500 }) }, short);
    expect(cells(1).Cuts).toBe('2');
    expect(beside().map(([name]) => name)).toEqual(['Try 1 over the same first 2.1 s']);
  });

  it('a finished try does not shorten a slower one', () => {
    shown({}, { change: (t) => ({ ranMs: t.ranMs - 1000 }) });
    expect(beside()).toEqual([]);
  });

  it('push modes add the time after the release, and a stream its longest silence', () => {
    shown({ name: 'push-to-talk', settings: [] });
    expect(cells(1)['After you let go']).toMatch(/\d s$/);
    cleanup();
    shown({ name: 'stream', settings: [] });
    expect(cells(1)).not.toHaveProperty('Average');
    expect(cells(1)).not.toHaveProperty('Cuts');
    expect(cells(1)['Longest silence']).toMatch(/\d s$/);
  });

  it('a click on a try shows it', () => {
    shown({}, { name: 'text-only', settings: [] });
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/^Try 2/);
    fireEvent.click(button(/^Try 1/));
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/^Try 1/);
    expect(button(/^Try 1/)).toHaveAttribute('aria-pressed', 'true');
    // The next step is still about the newest, and says so.
    expect(screen.getByRole('region', { name: 'Next step after try 2' })).toBeTruthy();
    // A new try takes its place.
    const third = make(3).t;
    set({ tries: [...trial.state.getState().tries, third] });
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/^Try 3/);
  });

  it('after Delete the tries count from 1 again, and the recordings from A', () => {
    shown({}, {});
    fireEvent.click(button('Delete'));
    // The ids go on, and one is used up by a start that failed.
    const [third, fifth] = [make(3), make(5)];
    set({ recording: third.recording, recordings: [third.recording], tries: [third.t, { ...fifth.t, recordingId: third.recording.id }] });
    const names = within(screen.getByRole('table')).getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['Try 2', 'Try 1']);
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/^Try 2/);
    fireEvent.click(button(/^Try 1/));
    expect(screen.getByRole('region', { name: 'Next step after try 2' })).toBeTruthy();
  });

  it('a try keeps its number when an older one goes', () => {
    shown({}, {});
    set({ tries: trial.state.getState().tries.slice(1) });
    expect(button(/^Try 2/)).toBeTruthy();
  });

  it('Delete clears everything', () => {
    shown({}, {});
    act(() => { useTrialView.setState({ side: 'participant' }); });
    fireEvent.click(button('Delete'));
    expect(trial.clear).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('table')).toBeNull();
    expect(button('Record')).toBeTruthy();
    // What was chosen to try is no try.
    expect(useTrialView.getState().side).toBe('participant');
  });

  it('nothing is deleted under a running try', () => {
    shown();
    set({ phase: 'connecting' });
    expect(button('Delete')).toBeDisabled();
  });

  it('says which tries are doubtful', () => {
    shown({ change: () => ({ disturbed: 'late' }) }, { change: () => ({ end: 'limit' }) });
    expect(row(1)).toHaveTextContent('Disturbed');
    expect(row(2)).toHaveTextContent('Not finished');
  });
});

describe('hearing a try', () => {
  const head = () => document.querySelector<HTMLElement>('.trial-playhead');
  /** The next frame: with a system time of its own the fake clock draws one within 32 ms. */
  const frame = () => act(() => { vi.advanceTimersByTime(32); });
  const withSound: Made = { change: (t) => ({ played: played(t) }) };
  /** What the fixture is silent before its first word: neither drawn nor played. */
  const SILENT_MS = 500;
  const hear = async () => { fireEvent.click(button('Hear this try')); await flush(); };

  it('listening plays on my device and moves the playhead', async () => {
    shown(withSound);
    expect(head()).toBeNull();
    await hear();
    expect(sound.shots).toHaveLength(1);
    expect(sound.shots[0].outlet).toBe('me');
    // The mix is as long as the recording, or what was heard after it, without the half second before the first word.
    expect(sound.shots[0].clip.audio.length).toBe(24 * 5500);
    sound.playedS = 1.25;
    frame();
    expect(head()!.style.getPropertyValue('--at')).toBe('1250');
    // Where the sound is, not how long it has been.
    act(() => { vi.advanceTimersByTime(3000); });
    expect(head()!.style.getPropertyValue('--at')).toBe('1250');
    await act(async () => { sound.shots[0].end(); });
    expect(head()).toBeNull();
    expect(button('Hear this try')).toBeTruthy();
  });

  it('a clip is heard where the timeline has it: a chunk after the time since the first was sent', async () => {
    const { made } = shown(withSound);
    const { recording } = made[0];
    set({ recordings: [{ ...recording, id: made[0].t.recordingId, pcm: new Int16Array(recording.pcm.length) }] });
    await hear();
    // A recording without speech is played, and drawn, from its first sample.
    const { chunkMs } = made[0].t;
    expect(chunkMs).toBeGreaterThan(0);
    expect(sound.shots[0].clip.audio.findIndex((x) => x !== 0)).toBe(24 * (500 + chunkMs));
  });

  it('a second press stops it', async () => {
    shown(withSound);
    await hear();
    fireEvent.click(button('Stop listening'));
    expect(sound.stopPreview).toHaveBeenCalledTimes(1);
    expect(head()).toBeNull();
    expect(button('Hear this try')).toBeTruthy();
  });

  it('from a block, and from a place clicked while it plays, over one mix', async () => {
    const { made } = shown(withSound);
    fireEvent.click(screen.getAllByRole('button', { name: /^Waiting for more words/ })[0]);
    fireEvent.click(button('Hear from here'));
    await flush();
    const whole = 24 * (6000 - SILENT_MS);
    const fromMs = (whole - sound.shots[0].clip.audio.length) / 24;
    expect(fromMs).toBeGreaterThan(0);
    frame();
    expect(Number(head()!.style.getPropertyValue('--at'))).toBeCloseTo(fromMs, 0);
    const track = document.querySelector<HTMLElement>('.trial-lane--speech .trial-lane__track')!;
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 800 } as DOMRect);
    fireEvent.click(track, { clientX: 300 });
    await flush();
    expect(sound.shots).toHaveLength(2);
    const at = (whole - sound.shots[1].clip.audio.length) / 24;
    expect(at).toBeGreaterThan(0);
    expect(mixes.count).toBe(1);
    expect(made[0].t.played).toHaveLength(2);
    expect(button('Stop listening')).toBeTruthy();
  });

  it('a click on the lanes plays nothing by itself', async () => {
    shown(withSound);
    fireEvent.click(document.querySelector('.trial-lane--speech .trial-lane__track')!, { clientX: 300 });
    await flush();
    expect(sound.shots).toHaveLength(0);
  });

  it.each([
    ['another try is shown', () => { fireEvent.click(button(/^Try 1/)); }],
    ['the tab is left', () => { cleanup(); }],
    ['a try starts', () => { act(() => { env.holds = 'trial'; for (const l of env.occupancy) l(); }); }],
    ['a session starts', () => { act(() => { env.holds = 'session'; for (const l of env.occupancy) l(); }); }],
  ])('it stops when %s', async (_when, happens) => {
    shown(withSound, withSound);
    await hear();
    expect(head()).not.toBeNull();
    happens();
    await flush();
    expect(sound.stopPreview).toHaveBeenCalledTimes(1);
    expect(head()).toBeNull();
  });

  it('left before the sound was there, it does not begin', async () => {
    shown(withSound);
    fireEvent.click(button('Hear this try'));
    cleanup();
    await flush();
    expect(sound.shots).toHaveLength(0);
    expect(sound.stopPreview).not.toHaveBeenCalled();
  });

  it('not during a session, and it says why', () => {
    env.holds = 'session';
    shown(withSound);
    expect(button('Hear this try')).toBeDisabled();
    expect(screen.getByText(/End the session to hear this try/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /^Waiting for more words/ })[0]);
    expect(button('Hear from here')).toBeDisabled();
  });

  it('a try with no sound left cannot be played and says why', () => {
    shown({ change: () => ({ played: null }) });
    expect(screen.queryByRole('button', { name: 'Hear this try' })).toBeNull();
    expect(screen.getByText(/The sound of this try was let go/)).toBeTruthy();
    // What was measured stays.
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/first sound after/);
    expect(screen.getByRole('group', { name: 'Timeline' })).toBeTruthy();
  });

  it('a sound that does not play says so', async () => {
    shown(withSound);
    await hear();
    await act(async () => { sound.shots[0].fail(new Error('no output')); });
    expect(screen.getByText(/could not be played/)).toBeTruthy();
    expect(button('Hear this try')).toBeEnabled();
  });

  it('the timeline follows the sound', async () => {
    const long = { ...recordingWith([[500, 2500], [50_000, 58_000]], 60_000), id: 1 };
    const { t } = make(1, withSound);
    trial.state.setState({ recording: long, recordings: [long], tries: [{ ...t, ranMs: 62_000 }] });
    render(<TrialTab />);
    await hear();
    const scroller = screen.getByTestId('trial-scroll');
    sound.playedS = 45;
    frame();
    const there = scroller.scrollLeft;
    expect(there).toBeGreaterThan(0);
    // The user looks at another place: it is not taken away from them.
    scroller.scrollLeft = 0;
    fireEvent.scroll(scroller);
    sound.playedS = 46;
    frame();
    expect(scroller.scrollLeft).toBe(0);
  });
});

describe('what a try costs', () => {
  it('the cost line shows for a cloud line-up and not for a local one', () => {
    const now = (billed: string) => () => ({ stages: {}, turnMode: 'auto', settings: [], billed });
    env.now = now('once');
    const { unmount } = render(<TrialTab />);
    expect(screen.getByText(/^Each try is billed/)).toBeTruthy();
    unmount();
    env.now = now('twice');
    const both = render(<TrialTab />);
    expect(screen.getByText(/^Each try is billed.*each side/)).toBeTruthy();
    both.unmount();
    env.now = now('no');
    render(<TrialTab />);
    expect(screen.queryByText(/is billed/)).toBeNull();
  });
});
