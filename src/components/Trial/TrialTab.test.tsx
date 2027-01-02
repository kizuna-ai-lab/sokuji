// The Trial tab: recording, running again, and the timeline with what each part of it says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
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
  legs: ['speaker', 'participant'] as string[] | null,
}));
vi.mock('../../app/trial', () => ({
  getAppTrial: () => env.trial,
  trialRefusal: (side: string) => env.refusal[side] ?? null,
  trialSides: () => env.sides,
  trialNow: (side: string) => (env.legs?.includes(side) ? { stages: {}, turnMode: 'auto', settings: env.settings, billed: 'no' } : null),
}));
vi.mock('../../app/session', () => ({
  getAppSession: () => ({
    occupancy: { get: () => null, sessionHolds: () => false, subscribe: () => () => {} },
    subtitle: { get: () => ({}), subscribe: () => () => {} },
  }),
}));
const track = vi.hoisted(() => vi.fn());
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: track }) }));
vi.mock('../../lib/auth/openSitePage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/auth/openSitePage')>()),
  openSitePage: vi.fn(async () => 'opened'),
}));

import { fixture, recordingWith, type FixtureName } from '../../lib/trial/fixtures/load';
import useAudioStore from '../../stores/audioStore';
import useSettingsStore from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { realClock } from '../../lib/contract/clock';
import { TrialTab } from './TrialTab';
import { openSitePage } from '../../lib/auth/openSitePage';
import { resetTrialView, useTrialView } from './useTrial';

const IDLE: TrialState = { phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null };

interface FakeTrial {
  state: StoreApi<TrialState>;
  runner: { state: StoreApi<RunState> };
  soFar: Recording | null;
  tried: { side: LegName; replay: boolean } | null;
  [method: string]: unknown;
}
let trial: FakeTrial;
const refuse = (side: LegName, why: TrialRefusal | null) => { env.refusal[side] = why ?? undefined; };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  env.legs = ['speaker', 'participant'];
  env.refusal = {}; env.sides = ['speaker']; env.settings = [];
  trial = {
    state: createStore<TrialState>(() => IDLE),
    runner: { state: createStore<RunState>(() => ({ phase: 'idle', participantSpeech: false }) as RunState) },
    soFar: null,
    tried: null,
    attempt: () => trial.tried,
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
/** The button of this name; at the top of the tab, where the next step has one of the same. */
const button = (name: string | RegExp) => {
  const all = screen.getAllByRole('button', { name });
  return all.length === 1 ? all[0] : within(document.querySelector<HTMLElement>('.trial-controls')!).getByRole('button', { name });
};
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

describe('the words for each side, and for a replay', () => {
  const MINE = /\b(you|your)\b/i;
  /** The same try with the other side speaking. */
  const theirs = (t: Try): Partial<Try> => ({
    side: 'participant',
    trace: t.trace.map((e) => ({ ...e, leg: 'participant' })),
    heard: t.heard.map((h) => ({ ...h, leg: 'participant', voice: 'participant' })),
  });
  const inTab = () => document.getElementById('trial-section')!.textContent!;

  it('recording the other side never says that I speak', () => {
    env.sides = ['participant'];
    render(<TrialTab />);
    expect(screen.getByText(/Up to 5 minutes/)).toHaveTextContent(/a call, or a video in that language/);
    expect(screen.getByText(/Up to 5 minutes/)).not.toHaveTextContent(/Say it/);
    trial.tried = { side: 'participant', replay: false };
    set({ phase: 'connecting' });
    expect(screen.getByText(/^Connecting\. Get a call, or a video in that language/)).toBeTruthy();
    set({ phase: 'recording' });
    expect(screen.getByText(/^Recording the other side\. Something has to be playing/)).toBeTruthy();
    fireEvent.click(button('Stop recording'));
    expect(trial.finishRecording).toHaveBeenCalled();
    // The last line is about the app the meeting is in.
    expect(inTab().replace(/Nobody in a meeting.*$/, '')).not.toMatch(MINE);
    for (const problem of ['nothing-heard', 'too-short'] as const) {
      set({ phase: 'idle', problem });
      expect(screen.getByText(problem === 'too-short' ? /Let the other side say/ : /did not hear the other side/)).toBeTruthy();
    }
  });

  it('a replay that connects does not ask anyone to speak', () => {
    shown('soniox-cut');
    trial.tried = { side: 'speaker', replay: true };
    set({ phase: 'connecting' });
    expect(screen.getByText('Connecting, to run the recording again.')).toBeTruthy();
  });

  it('with a key to hold, recording says to hold it', () => {
    useTurnModeStore.setState({ turnMode: 'push-to-talk' });
    trial.tried = { side: 'speaker', replay: false };
    render(<TrialTab />);
    set({ phase: 'recording' });
    expect(screen.getByText(/Hold the button or the key while you speak/)).toBeTruthy();
  });

  it.each(['soniox-cut', 'separate-stages', 'service-speaks', 'stream', 'text-only'] as const)('%s of the other side: no block, cut or answer speaks of me', (name) => {
    shown(name, (t) => theirs(t));
    for (const b of within(screen.getByRole('group', { name: 'Timeline' })).getAllByRole('button')) {
      fireEvent.click(b);
      expect(b.getAttribute('aria-label')).not.toMatch(MINE);
      expect(screen.getByTestId('trial-detail').textContent).not.toMatch(MINE);
    }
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

  it.each([
    ['in view', () => {}, () => {}],
    ['behind another tab', () => cleanup(), () => { render(<TrialTab />); }],
    ['seen as a whole', () => fireEvent.click(button('Zoom out')), () => fireEvent.click(button('Zoom in'))],
  ])('when the first word comes after a long silence, the view goes back with it to the new start: %s', (_, leave, comeBack) => {
    const f = fixture('soniox-cut');
    trial.soFar = { ...recordingWith([[60_000, 70_000]], 180_000), id: f.recording.id };
    const startedAt = realClock.now() - 59_500;
    const after = (ranMs: number) => ({ phase: 'finishing' as const, live: { ...f.try, startedAt, ranMs, trace: [], heard: [] } });
    render(<TrialTab />);
    set(after(59_500));
    expect(screen.getByTestId('trial-scroll').scrollLeft).toBeGreaterThan(0);
    leave();
    set(after(61_000));
    act(() => { vi.advanceTimersByTime(1500); });
    comeBack();
    expect(screen.getByTestId('trial-scroll').scrollLeft).toBe(0);
    expect(useTrialView.getState().place.fromMs).toBe(0);
  });

  it('a running try is followed until the user looks at an earlier place, and another width changes nothing of that', () => {
    let resized = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { resized = f; } observe() {} unobserve() {} disconnect() {} });
    try {
      render(<TrialTab />);
      const f = live('soniox-cut', 'recording');
      trial.soFar = { ...recordingWith([[500, 2500]], 101_000), id: f.recording.id };
      act(() => { vi.advanceTimersByTime(100_000); });
      const scroller = screen.getByTestId('trial-scroll');
      expect(scroller.scrollLeft).toBeGreaterThan(0);
      scroller.scrollLeft = 0;
      fireEvent.scroll(scroller);
      Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 1200 });
      act(() => resized());
      act(() => { vi.advanceTimersByTime(1000); });
      expect(scroller.scrollLeft).toBe(0);
    } finally { vi.unstubAllGlobals(); }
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
    expect(button('Stop here')).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([['nothing-heard', /did not hear anything/], ['too-short', /shorter than 2 seconds/], ['no-press', /did not hold/]] as const)('%s has its own sentence', (problem, words) => {
    render(<TrialTab />);
    set({ problem });
    expect(screen.getByText(words)).toBeTruthy();
  });

  it("a start that failed shows the run's own notice, and one with a try shows it once", () => {
    const notice = { code: 'x-unknown', message: 'The key was refused.', severity: 'error' };
    trial.state.setState({ failure: notice as never });
    const { unmount } = render(<TrialTab />);
    expect(screen.getByText('The key was refused.')).toBeTruthy();
    unmount();
    trial.state.setState({ failure: undefined });
    shown('soniox-cut', () => ({ end: 'failed', notice: notice as never }));
    expect(screen.getAllByText('The key was refused.')).toHaveLength(1);
  });

  it("a failed try's notice is gone from a better one, and with the tries", () => {
    const notice = { code: 'x-unknown', message: 'The key was refused.', severity: 'error' };
    trial.runner.state.setState({ phase: 'idle', lastEnd: { reason: 'leg-failed', notice } } as never);
    const f = fixture('soniox-cut');
    trial.state.setState({ recording: f.recording, recordings: [f.recording], tries: [f.try, { ...f.try, id: f.try.id + 1, end: 'failed', notice: notice as never }] });
    render(<TrialTab />);
    expect(screen.getAllByText('The key was refused.')).toHaveLength(1);
    act(() => { useTrialView.setState({ shown: { tryId: f.try.id, newest: f.try.id + 1 } }); });
    expect(screen.queryByText('The key was refused.')).toBeNull();
    set({ recording: null, recordings: [], tries: [] });
    expect(screen.queryByText('The key was refused.')).toBeNull();
  });

  it.each([['quiet', true], ['stopped', false], ['limit', false], ['failed', false]] as const)('what came after the end is said of a try that ended by %s: %s', (end, said) => {
    shown('soniox-cut', () => ({ end }));
    expect(/more after you stop/.test(screen.getByTestId('trial-numbers').textContent!)).toBe(said);
  });

  it.each([['late', /computer was busy/], ['reconnect', /connection dropped/]] as const)('a try disturbed by %s says its times are doubtful', (disturbed, words) => {
    shown('soniox-cut', () => ({ disturbed }));
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('the focus goes with the buttons: to the one that ends the recording, and back', () => {
    shown('soniox-cut');
    const again = button('Try again, same recording');
    again.focus();
    set({ phase: 'connecting' });
    expect(button('Cancel')).toHaveFocus();
    set({ phase: 'idle' });
    expect(button('Try again, same recording')).toHaveFocus();
  });

  it('the focus stays on Stop while the connection closes, and then goes to the way to try again', () => {
    const f = fixture('soniox-cut');
    trial.state.setState({ recording: f.recording, recordings: [f.recording], tries: [f.try] });
    // As the app renders it, which runs the cleanups of what came once.
    render(<StrictMode><TrialTab /></StrictMode>);
    button('Try again, same recording').focus();
    set({ phase: 'replaying' });
    const stop = button('Stop here');
    expect(stop).toHaveFocus();
    act(() => { trial.runner.state.setState({ phase: 'stopping' } as never); });
    // A disabled button would lose the focus in a browser, which jsdom does not do.
    expect(stop).toBeEnabled();
    expect(stop).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(stop);
    expect(trial.stop).not.toHaveBeenCalled();
    // The run is still letting go when the try is over.
    refuse('speaker', { code: 'session' });
    set({ phase: 'idle' });
    expect(button('Try again, same recording')).toBeDisabled();
    refuse('speaker', null);
    act(() => { trial.runner.state.setState({ phase: 'idle' } as never); useAudioStore.setState({ isMicMuted: false }); });
    expect(button('Try again, same recording')).toHaveFocus();
  });

  it('the focus somewhere else stays there', () => {
    shown('soniox-cut');
    const block = screen.getAllByRole('button', { name: /^The service cut here/ })[0];
    block.focus();
    set({ phase: 'connecting' });
    expect(block).toHaveFocus();
  });

  it.each(['button', 'key'] as const)('opening another tab lets go of a hold on the %s', (by) => {
    useTurnModeStore.setState({ turnMode: 'push-to-talk' });
    const { unmount } = render(<TrialTab />);
    live('push-to-talk', 'recording');
    if (by === 'button') fireEvent.pointerDown(button(/^Hold to speak/), { button: 0 });
    else act(() => { fireEvent.keyDown(window, { code: 'Space' }); });
    expect(trial.press).toHaveBeenCalledTimes(1);
    unmount();
    expect(trial.release).toHaveBeenCalledTimes(1);
  });

  it("a notice's Top up opens the billing page and is counted, as on the conversation page", () => {
    trial.state.setState({ failure: { code: 'insufficient_balance', message: 'm' } as never });
    render(<TrialTab />);
    fireEvent.click(button('Top up'));
    expect(track).toHaveBeenCalledWith('top_up_clicked', { source: 'notice' });
    expect(openSitePage).toHaveBeenCalledTimes(1);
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

  it('a finished try fills the width up to its last sound, without the quiet it waited for', () => {
    shown('soniox-cut', (t) => ({ ranMs: t.ranMs + 7000 }));
    const last = Math.max(...fixture('soniox-cut').try.heard.map((h) => h.endAt)) - fixture('soniox-cut').try.startedAt;
    const numbers = [...document.querySelectorAll('.trial-axis .trial-lane__track span')].map((s) => parseInt(s.textContent!, 10));
    expect(Math.max(...numbers) * 1000).toBeLessThan(last + 1500);
    expect(Math.max(...numbers) * 1000).toBeGreaterThan(last - 2000);
  });

  it('the silence before the first word is left out, and 0 is where the speech begins', () => {
    const numbersAndBlocks = () => [screen.getByTestId('trial-numbers').textContent,
      ...within(screen.getByRole('group', { name: 'Timeline' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'))];
    shown('soniox-cut');
    const quick = numbersAndBlocks();
    cleanup();
    // The same try, had the user thought for seven more seconds first: the recording began that much earlier.
    const f = fixture('soniox-cut');
    const late = { ...f.recording, pcm: new Int16Array([...new Int16Array(24 * 7000), ...f.recording.pcm]) };
    shown('soniox-cut', (t) => ({
      startedAt: t.startedAt - 7000, ranMs: t.ranMs + 7000,
    }), late);
    expect(numbersAndBlocks()).toEqual(quick);
  });

  it('each try opens at the view that fits it, whatever was picked on another', () => {
    const long = { ...recordingWith([[500, 2500], [50_000, 58_000]], 60_000), id: 1 };
    const { t } = shown('soniox-cut', () => ({ ranMs: 62_000, recordingId: long.id }), long);
    fireEvent.click(button('Zoom out'));
    fireEvent.click(button('Zoom in'));
    expect(button('Zoom out')).toBeTruthy();
    const mid = { ...recordingWith([[500, 2500], [16_000, 19_000]], 20_000), id: 2 };
    set({ recording: mid, recordings: [mid], tries: [{ ...t, id: t.id + 1, recordingId: mid.id, ranMs: 20_000 }] });
    expect(button('Zoom in')).toBeTruthy();
    expect(screen.queryByRole('slider', { name: 'Place in the recording' })).toBeNull();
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
    fireEvent.change(screen.getByRole('slider', { name: 'Place in the recording' }), { target: { value: '50000' } });
    const { fromMs } = useTrialView.getState().place;
    expect(fromMs).toBeGreaterThan(0);
    fireEvent.click(button('Zoom out'));
    expect(screen.queryByRole('slider', { name: 'Place in the recording' })).toBeNull();
    // The closer look comes back to where it was.
    expect(useTrialView.getState().place.fromMs).toBe(fromMs);
    fireEvent.click(button('Zoom in'));
    expect(scroller.scrollLeft).toBeGreaterThan(0);
  });

  it('what was picked is still picked after a visit to another tab', () => {
    shown('soniox-cut');
    fireEvent.click(screen.getAllByRole('button', { name: /^Waiting for more words/ })[0]);
    cleanup();
    render(<TrialTab />);
    expect(screen.getAllByRole('button', { name: /^Waiting for more words/ })[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('trial-detail')).toHaveTextContent(/^Waiting for more words/);
  });

  it('the answer comes into a live region that was there before', () => {
    shown('soniox-cut');
    const region = screen.getByTestId('trial-detail');
    expect(region).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(screen.getAllByRole('button', { name: /^The service cut here/ })[0]);
    expect(screen.getByTestId('trial-detail')).toBe(region);
  });

  it('says of a setting only what is known, and follows the stores', () => {
    shown('soniox-cut');
    fireEvent.click(screen.getAllByRole('button', { name: /^The service cut here/ })[0]);
    const detail = screen.getByTestId('trial-detail');
    expect(detail).toHaveTextContent(/It is not in use with the settings as they are now/);
    env.legs = null;
    act(() => { useAudioStore.setState({ isMicMuted: false }); });
    expect(detail).toHaveTextContent(/A setting changed this in that try\.$/);
    env.legs = ['participant'];
    act(() => { useAudioStore.setState({ isMicMuted: false }); });
    expect(detail).not.toHaveTextContent(/not in use/);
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
