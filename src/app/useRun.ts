/**
 * The page's run, read from React (plan 1e-3b-1 ruling 5): its whole state,
 * its phase, and whether the settings a run fixes are locked. Code outside
 * React reads the phase through `runPhase.ts`.
 */
import { useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import type { RunState } from '../lib/session/types';
import { getAppSession } from './session';

export function useRunState(): RunState {
  return useStore(getAppSession().runner.state);
}

export function useRunPhase(): RunState['phase'] {
  return useStore(getAppSession().runner.state, (s) => s.phase);
}

/** The settings "What may change during a run" does not list are locked while the phase is not idle — through starting and stopping too (1e-3 ruling 9), and while a try of the latency trial runs on them. */
export function useSessionLocked(): boolean {
  const { occupancy } = getAppSession();
  return useSyncExternalStore(occupancy.subscribe, () => occupancy.get() !== null);
}

/** The run that occupies the app, a session's or a try's: what is paid, and how it was started. The session's state while neither runs. */
export function useOccupyingRun(): RunState {
  const { occupancy } = getAppSession();
  return useSyncExternalStore(occupancy.subscribe, occupancy.run);
}

/** The run's frozen Translation I hear while a run, or a try, is not idle, else null: what the open participant leg actually does, whatever the live stores say now (the source picker stays live during a run). */
export function useRunParticipantSpeech(): boolean | null {
  const run = useOccupyingRun();
  return run.phase === 'idle' ? null : run.participantSpeech;
}
