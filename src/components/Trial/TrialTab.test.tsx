// The Trial tab: recording, running again, and the timeline with what each part of it says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { RunState } from '../../lib/session/types';
import type { Recording, Try, TrialState } from '../../lib/trial/types';
import type { TrialRefusal } from '../../app/trial';
import type { LegName } from '../../lib/conversation/types';

const env = vi.hoisted(() => ({
  refusal: {} as Partial<Record<string, unknown>>,
  sides: ['speaker'] as string[],
  settings: [] as unknown[],
  trial: null as unknown,
}));
vi.mock('../../app/trial', () => ({
  getAppTrial: () => env.trial,
  trialRefusal: (side: string) => env.refusal[side] ?? null,
  trialSides: () => env.sides,
}));
vi.mock('../../app/session', () => ({
  getAppSession: () => ({
    occupancy: { subscribe: () => () => {} },
    subtitle: { get: () => ({}), subscribe: () => () => {} },
  }),
}));
vi.mock('../../lib/session/appShape', () => ({ readShapeFromStores: () => ({ legs: ['speaker', 'participant'] }) }));
vi.mock('../../lib/trial/sharedSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/trial/sharedSettings')>()),
  tunableSettings: () => env.settings,
}));

import { fixture, recordingWith, type FixtureName } from '../../lib/trial/fixtures/load';
import useAudioStore from '../../stores/audioStore';
import useSettingsStore from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { TrialTab } from './TrialTab';
import { resetTrialView } from './useTrial';

const IDLE: TrialState = { phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null };

interface FakeTrial {
  state: StoreApi<TrialState>;
  runner: { state: StoreApi<RunState> };
  soFar: Recording | null;
  [method: string]: unknown;
}
let trial: FakeTrial;
const refuse = (side: LegName, why: TrialRefusal | null) => { env.refusal[side] = why ?? undefined; };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  env.refusal = {}; env.sides = ['speaker']; env.settings = [];
  trial = {
    state: createStore<TrialState>(() => IDLE),
    runner: { state: createStore<RunState>(() => ({ phase: 'idle', participantSpeech: false }) as RunState) },
    soFar: null,
    recordingSoFar: () => trial.soFar,
    record: vi.fn(async () => {}), again: vi.fn(async () => {}), stop: vi.fn(async () => {}),
    finishRecording: vi.fn(), press: vi.fn(), release: vi.fn(), abandon: vi.fn(), clear: vi.fn(),
  };
  env.trial = trial;
  resetTrialView();
  useTurnModeStore.setState({ turnMode: 'auto', pushKey: 'Space' });
  useSettingsStore.setState({ settingsNavigationTarget: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const set = (next: Partial<TrialState>) => act(() => { trial.state.setState(next); });
/** The tab with one finished try of a fixture. */
function shown(name: FixtureName, change: (t: Try) => Partial<Try> = () => ({}), recording?: Recording) {
  const f = fixture(name);
  const rec = recording ?? f.recording;
  const t = { ...f.try, ...change(f.try) };
  trial.state.setState({ recording: rec, recordings: [rec], tries: [t] });
  return { ...render(<TrialTab />), t, rec };
}
const lanes = () => within(screen.getByRole('group', { name: 'Timeline' })).getAllByRole('group').map((g) => g.getAttribute('aria-label'));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const SETTING = { key: 'maxDelay', owner: { kind: 'provider', id: 'x' }, value: 2000, governs: 'cut', faster: 'lower', suggest: true, target: 'turn-detection-tuning', labelKey: 'settings.silenceDuration', stage: 'transcription', values: { kind: 'range', min: 0, max: 1, step: 1, unit: 'ms' } };

describe('whether a side can be tried', () => {
  it('a refusal disables Record and says why', () => {
    refuse('speaker', { code: 'muted' });
    render(<TrialTab />);
    expect(button('Record')).toBeDisabled();
    expect(screen.getByText(/microphone is muted/)).toBeTruthy();
  });

  it.each<[TrialRefusal, RegExp]>([
    [{ code: 'session' }, /session is running/],
    [{ code: 'transcribes-only' }, /only transcribed/],
    [{ code: 'face-to-face' }, /face to face/],
    [{ code: 'start', notice: { code: 'not-a-known-code', message: 'Start says no.' } }, /Start says no\./],
  ])('%o has its own sentence', (why, words) => {
    refuse('speaker', why);
    render(<TrialTab />);
    expect(button('Record')).toBeDisabled();
    expect(screen.getByText(words)).toBeTruthy();
  });

  it.each<[TrialRefusal, RegExp]>([
    [{ code: 'needs-presses' }, /without holding a key/],
    [{ code: 'stale-recording', changed: 'source' }, /You chose another microphone/],
    [{ code: 'stale-recording', changed: 'noise-suppression' }, /noise suppression/],
  ])('%o blocks trying again, not a new recording', (why, words) => {
    refuse('speaker', why);
    shown('soniox-cut');
    expect(button('Record again')).toBeEnabled();
    expect(button('Try again, same recording')).toBeDisabled();
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('a reason that goes away is gone with the change that took it away', () => {
    refuse('speaker', { code: 'muted' });
    render(<TrialTab />);
    refuse('speaker', null);
    act(() => { useAudioStore.setState({ isMicMuted: false }); });
    expect(button('Record')).toBeEnabled();
  });

  it('past tries can be looked at during a session', () => {
    refuse('speaker', { code: 'session' });
    env.settings = [];
    shown('soniox-cut');
    expect(button('Record again')).toBeDisabled();
    expect(lanes()).toContain('You say');
    fireEvent.click(screen.getAllByRole('button', { name: /^The service cut here/ })[0]);
    expect(screen.getByTestId('trial-detail')).toHaveTextContent(/decided that a sentence ended here/);
  });
});

describe('which side', () => {
  it('is asked only when both sides translate, mine first', () => {
    const { unmount } = render(<TrialTab />);
    expect(screen.queryByRole('group', { name: 'What to record' })).toBeNull();
    unmount();
    env.sides = ['speaker', 'participant'];
    render(<TrialTab />);
    expect(button('What I say')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button('What the other side says'));
    expect(screen.getByText(/Something has to be playing/)).toBeTruthy();
    fireEvent.click(button('Record'));
    expect(trial.record).toHaveBeenCalledWith('participant');
  });

  it('with one side translated it is that one', () => {
    env.sides = ['participant'];
    render(<TrialTab />);
    fireEvent.click(button('Record'));
    expect(trial.record).toHaveBeenCalledWith('participant');
  });

  it('a try of the other side names its lanes from my place', () => {
    shown('soniox-cut', () => ({ side: 'participant' }));
    expect(lanes()[0]).toBe('The other side says');
    expect(lanes().pop()).toBe('I hear');
  });
});

describe('recording and running', () => {
  /** The fixture as it stands while it runs. */
  const live = (name: FixtureName, phase: TrialState['phase']) => {
    const f = fixture(name);
    trial.soFar = f.recording;
    set({ phase, live: { ...f.try, startedAt: 100_000 } });
    return f;
  };

  it('records, then shows lanes in order', () => {
    render(<TrialTab />);
    expect(screen.getByText(/Up to 5 minutes/)).toBeTruthy();
    fireEvent.click(button('Record'));
    expect(trial.record).toHaveBeenCalledWith('speaker');
    set({ phase: 'connecting' });
    expect(screen.getByText(/Connecting/)).toBeTruthy();
    const f = live('soniox-cut', 'recording');
    fireEvent.click(button('I have finished speaking'));
    expect(trial.finishRecording).toHaveBeenCalled();
    expect(lanes()[0]).toBe('You say');
    set({ phase: 'idle', live: null, tries: [f.try], recording: f.recording, recordings: [f.recording] });
    expect(lanes()).toEqual(['You say', 'Recognise and translate', 'Wait for more words', 'Make the voice', 'Queue', 'The other side hears']);
  });

  it('follows a running try twice a second, not on every event', () => {
    render(<TrialTab />);
    const f = fixture('soniox-cut');
    trial.soFar = f.recording;
    const early = { ...f.try, trace: [], heard: [] };
    set({ phase: 'recording', live: early });
    const count = () => screen.queryAllByRole('button', { name: /^The service cut here/ }).length;
    expect(count()).toBe(0);
    set({ live: f.try });
    expect(count()).toBe(0);
    act(() => { vi.advanceTimersByTime(500); });
    expect(count()).toBeGreaterThan(0);
  });

  it('counts down over the last 15 s of a recording', () => {
    render(<TrialTab />);
    live('soniox-cut', 'recording');
    expect(screen.queryByText(/stops in/)).toBeNull();
    act(() => { vi.advanceTimersByTime(288_000); });
    expect(screen.getByText(/stops in 1[12] s/)).toBeTruthy();
  });

  it('says before a replay how long it takes, and then what is left', () => {
    shown('soniox-cut');
    expect(screen.getByText(/takes about 6 s/)).toBeTruthy();
    fireEvent.click(button('Try again, same recording'));
    expect(trial.again).toHaveBeenCalled();
    live('soniox-cut', 'replaying');
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText(/About 4 s left/)).toBeTruthy();
    fireEvent.click(button('Stop here'));
    expect(trial.stop).toHaveBeenCalled();
  });

  it('once the recording is over it waits for the translation, and can be stopped until the run closes', () => {
    render(<TrialTab />);
    live('soniox-cut', 'finishing');
    expect(screen.getByText(/Waiting for the rest of the translation/)).toBeTruthy();
    expect(button('Stop here')).toBeEnabled();
    act(() => { trial.runner.state.setState({ phase: 'stopping' } as never); });
    expect(button('Stop here')).toBeDisabled();
  });

  it.each([['nothing-heard', /did not hear anything/], ['too-short', /shorter than 2 seconds/], ['no-press', /did not hold/]] as const)('%s has its own sentence', (problem, words) => {
    render(<TrialTab />);
    set({ problem });
    expect(screen.getByText(words)).toBeTruthy();
  });

  it("a start that failed shows the run's own notice, and one with a try shows it once", () => {
    const notice = { code: 'x-unknown', message: 'The key was refused.', severity: 'error' };
    trial.runner.state.setState({ phase: 'idle', lastEnd: { reason: 'start_failed', notice } } as never);
    const { unmount } = render(<TrialTab />);
    expect(screen.getByText('The key was refused.')).toBeTruthy();
    unmount();
    shown('soniox-cut', () => ({ end: 'failed', notice: notice as never }));
    expect(screen.getAllByText('The key was refused.')).toHaveLength(1);
  });

  it.each([['late', /computer was busy/], ['reconnect', /connection dropped/]] as const)('a try disturbed by %s says its times are doubtful', (disturbed, words) => {
    shown('soniox-cut', () => ({ disturbed }));
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('hold button and push key drive press and release', () => {
    useTurnModeStore.setState({ turnMode: 'push-to-talk' });
    render(<TrialTab />);
    act(() => { fireEvent.keyDown(window, { code: 'Space' }); });
    expect(trial.press).not.toHaveBeenCalled();
    live('push-to-talk', 'recording');
    const hold = button(/^Hold to speak/);
    fireEvent.pointerDown(hold, { button: 0 });
    expect(trial.press).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(hold);
    expect(trial.release).toHaveBeenCalledTimes(1);
    act(() => { fireEvent.keyDown(window, { code: 'Space' }); });
    expect(trial.press).toHaveBeenCalledTimes(2);
    act(() => { fireEvent.keyUp(window, { code: 'Space' }); });
    expect(trial.release).toHaveBeenCalledTimes(2);
    set({ phase: 'finishing' });
    act(() => { fireEvent.keyDown(window, { code: 'Space' }); });
    expect(trial.press).toHaveBeenCalledTimes(2);
  });
});

describe('the timeline', () => {
  it('lanes the line-up lacks are absent', () => {
    shown('text-only');
    expect(lanes()).toEqual(['You say', 'Recognise and translate', 'Translation shown']);
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/shown/);
  });

  it('a stream shows its four lanes and no cuts', () => {
    shown('stream');
    expect(lanes()).toEqual(['You say', 'Original arrives', 'Translation arrives', 'The other side hears']);
    expect(screen.queryByRole('button', { name: /cut here/ })).toBeNull();
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/longest silence/i);
    expect(screen.getByTestId('trial-detail')).toHaveTextContent(/never cuts/);
  });

  it('says so when there is nothing to count', () => {
    shown('soniox-cut', () => ({ trace: [], heard: [] }));
    expect(screen.getByTestId('trial-numbers')).toHaveTextContent(/No translation was heard/);
  });

  it('a cut opens its explanation and its setting', () => {
    env.settings = [SETTING];
    const { t } = shown('soniox-cut', () => ({}));
    act(() => { trial.state.setState({ tries: [{ ...t, plan: { ...t.plan, settings: { 'x.maxDelay': 2000 } } }] }); });
    fireEvent.click(screen.getAllByRole('button', { name: /^The service cut here/ })[0]);
    expect(screen.getByTestId('trial-detail')).toHaveTextContent(/decided that a sentence ended here/);
    fireEvent.click(button(/^Open the setting/));
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('turn-detection-tuning');
  });

  it('a setting the try did not run with is not offered', () => {
    env.settings = [SETTING];
    shown('soniox-cut');
    fireEvent.click(screen.getAllByRole('button', { name: /^The service cut here/ })[0]);
    expect(screen.queryByRole('button', { name: /^Open the setting/ })).toBeNull();
  });

  it('a block says what it is, how long it took and its two texts', () => {
    const { t } = shown('soniox-cut');
    const block = screen.getAllByRole('button', { name: /^Waiting for more words/ })[0];
    fireEvent.click(block);
    expect(block).toHaveAttribute('aria-pressed', 'true');
    const detail = screen.getByTestId('trial-detail');
    expect(detail).toHaveTextContent(/Waiting for more words, \d+\.\d s/);
    const source = t.trace.flatMap((e) => (e.kind === 'segmentText' ? [e.payload.text] : []))[0];
    expect(detail.textContent).toContain(source.slice(0, 4));
  });

  it('an estimated cut is dashed and says about here', () => {
    shown('service-speaks');
    const cuts = screen.getAllByRole('button', { name: /cut about here/ });
    for (const cut of cuts) expect(cut).toHaveClass('trial-cut--about');
  });

  it('a release says you let go, and the held parts are shaded', () => {
    const { container } = shown('push-to-talk');
    expect(screen.getAllByRole('button', { name: /^You let go here/ }).length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.trial-held').length).toBeGreaterThan(0);
  });

  it('the legend says in words which waits a setting changes', () => {
    shown('soniox-cut');
    expect(screen.getByText('A setting changes this wait')).toBeTruthy();
    cleanup();
    shown('separate-stages');
    expect(screen.queryByText('A setting changes this wait')).toBeNull();
  });

  it('the try before it on the same recording is the last lane', () => {
    const f = fixture('soniox-cut');
    const second = { ...f.try, id: f.try.id + 1 };
    trial.state.setState({ recording: f.recording, recordings: [f.recording], tries: [f.try, second] });
    render(<TrialTab />);
    expect(lanes().pop()).toBe('Last try');
    cleanup();
    trial.state.setState({ tries: [{ ...f.try, recordingId: 99 }, second] });
    render(<TrialTab />);
    expect(lanes()).not.toContain('Last try');
  });

  it('over 30 s the overview scrolls the timeline', () => {
    const long = { ...recordingWith([[500, 2500], [3200, 5000], [50_000, 58_000]], 60_000), id: 1 };
    shown('soniox-cut', (t) => ({ ranMs: 62_000, recordingId: long.id, id: t.id }), long);
    const scroller = screen.getByTestId('trial-scroll');
    expect(scroller.scrollLeft).toBe(0);
    fireEvent.change(screen.getByRole('slider', { name: 'Place in the recording' }), { target: { value: '50000' } });
    expect(scroller.scrollLeft).toBeGreaterThan(0);
    const marks = screen.getAllByRole('button', { name: /^Go to one of the longest waits/ });
    expect(marks).toHaveLength(3);
    fireEvent.click(marks[0]);
    expect(screen.getByTestId('trial-detail')).toHaveTextContent(/ s/);
    fireEvent.click(button('Zoom out'));
    expect(screen.queryByRole('slider', { name: 'Place in the recording' })).toBeNull();
    expect(button('Zoom in')).toBeTruthy();
  });

  it('a short recording needs no overview', () => {
    shown('soniox-cut');
    expect(screen.queryByRole('slider', { name: 'Place in the recording' })).toBeNull();
  });

  it.each(['soniox-cut', 'separate-stages', 'service-speaks', 'stream', 'polish', 'push-to-talk', 'text-only', 'voice-fails'] as const)('%s: every block has a name for a screen reader', (name) => {
    shown(name);
    const all = within(screen.getByRole('group', { name: 'Timeline' })).getAllByRole('button');
    expect(all.length).toBeGreaterThan(2);
    for (const b of all) {
      const label = b.getAttribute('aria-label') ?? '';
      expect(label).toMatch(/\d/);
      expect(label).not.toMatch(/trial\.|\{\{|undefined|NaN/);
    }
  });
});
