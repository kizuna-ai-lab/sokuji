import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { RunState } from '../lib/session/types';
import type { TrialState } from '../lib/trial/types';
import { createOccupancy, occupied, registerOccupied, type OccupyingTrial } from './occupied';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const IDLE: TrialState = { phase: 'idle', recording: null, recordings: [], tries: [], live: null, problem: null };

/** A runner driven by hand; from `hold()` until the returned function is called, its ending has outlived its bound. */
function fakeRunner() {
  const state = createStore<RunState>(() => ({ phase: 'idle' }));
  let held: Promise<void> | null = null;
  return {
    state,
    settled: async () => { await held; },
    lingers: () => held !== null,
    hold: () => {
      let release!: () => void;
      held = new Promise((resolve) => { release = resolve; });
      return () => { held = null; release(); };
    },
  };
}

function setup() {
  const session = fakeRunner();
  const runner = fakeRunner();
  const state = createStore<TrialState>(() => IDLE);
  const trial = { state, runner, stop: async () => {}, abandon: () => {} } as unknown as OccupyingTrial;
  let starting = false;
  const occupancy = createOccupancy(session, () => starting);
  return { session, runner, state, trial, occupancy, choose: (on: boolean) => { starting = on; } };
}

describe('createOccupancy', () => {
  it('follows the session while it is not idle', () => {
    const { session, occupancy } = setup();
    const seen: unknown[] = [];
    occupancy.subscribe(() => seen.push(occupancy.get()));
    expect(occupancy.get()).toBeNull();
    session.state.setState({ phase: 'starting', participantSpeech: false, step: 'checking' });
    session.state.setState({ phase: 'stopping', participantSpeech: false });
    session.state.setState({ phase: 'idle' });
    expect(seen).toEqual(['session', 'session', null]);
  });

  it('is the trial from its first phase until its run has settled, past the phase', async () => {
    const { runner, state, trial, occupancy } = setup();
    occupancy.join(trial);
    await flush();
    state.setState({ phase: 'connecting' });
    expect(occupancy.get()).toBe('trial');
    const release = runner.hold();
    state.setState({ phase: 'idle' });
    await flush();
    expect(occupancy.get()).toBe('trial');
    const told = vi.fn();
    occupancy.subscribe(told);
    release();
    await flush();
    expect(occupancy.get()).toBeNull();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('says nothing when only what a try shows has changed', async () => {
    const { state, trial, occupancy } = setup();
    occupancy.join(trial);
    await flush();
    const told = vi.fn();
    occupancy.subscribe(told);
    state.setState({ problem: 'too-short' });
    expect(told).not.toHaveBeenCalled();
    expect(occupancy.get()).toBeNull();
  });

  it("gives the occupying run: the session's, else the trial's", async () => {
    const { session, runner, trial, occupancy } = setup();
    occupancy.join(trial);
    expect(occupancy.run()).toBe(session.state.getState());
    runner.state.setState({ phase: 'running', participantSpeech: true, since: 0, legs: {}, payer: 'personal' });
    expect(occupancy.run()).toBe(runner.state.getState());
  });

  it('holds a try back while the session starts, or still closes past its bound, and tells when that is over', async () => {
    const { session, trial, occupancy, choose } = setup();
    choose(true);
    expect(occupancy.sessionHolds()).toBe(true);
    choose(false);
    expect(occupancy.sessionHolds()).toBe(false);
    occupancy.join(trial);
    session.state.setState({ phase: 'stopping', participantSpeech: false });
    const release = session.hold();
    session.state.setState({ phase: 'idle' });
    expect([occupancy.get(), occupancy.sessionHolds()]).toEqual([null, true]);
    const told = vi.fn();
    occupancy.subscribe(told);
    release();
    await flush();
    expect(occupancy.sessionHolds()).toBe(false);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('settles once both runs have', async () => {
    const { session, runner, trial, occupancy } = setup();
    occupancy.join(trial);
    const [releaseSession, releaseTrial] = [session.hold(), runner.hold()];
    const done = vi.fn();
    void occupancy.settled().then(done);
    releaseSession();
    await flush();
    expect(done).not.toHaveBeenCalled();
    releaseTrial();
    await flush();
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe('occupied', () => {
  it('is null until the page registers its occupancy, then follows it, also for who subscribed before', () => {
    const told = vi.fn();
    const off = occupied.subscribe(told);
    expect(occupied.get()).toBeNull();
    const { session, occupancy } = setup();
    registerOccupied(occupancy);
    // Registered while React renders: nothing changed, so nobody is told.
    expect(told).not.toHaveBeenCalled();
    session.state.setState({ phase: 'starting', participantSpeech: false, step: 'checking' });
    expect(occupied.get()).toBe('session');
    expect(told).toHaveBeenCalledTimes(1);
    off();
    session.state.setState({ phase: 'idle' });
    expect(told).toHaveBeenCalledTimes(1);
  });
});
