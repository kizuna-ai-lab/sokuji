/**
 * What occupies the app: a session, or a latency trial's try. The two never run together: one microphone, one set of
 * local models, one hosted lease. Whatever means "the settings are locked" or "the app is busy" reads this; whatever
 * is about the session on screen reads the session's own phase (`runPhase.ts`).
 *
 * `occupied` is for code that must not import the session's module graph, as `runPhase.ts` is: `getAppSession()`
 * registers the page's occupancy when it builds the session, and until then nothing can run.
 */
import { describeCause, reportError } from '../lib/diagnostics/report';
import type { Runner } from '../lib/session/runner';
import type { RunState } from '../lib/session/types';
import type { TrialSession } from '../lib/trial/session';

export type Occupied = 'session' | 'trial' | null;

/** What the session's side needs of a trial: its phase, its run, and the two ways to end it. */
export type OccupyingTrial = Pick<TrialSession, 'state' | 'stop' | 'abandon'> & { readonly runner: Pick<Runner, 'state' | 'settled' | 'lingers' | 'releasing'> };

/** Resolves once `runner` holds nothing: no ending is left, and what an abandoned run held is released or given up on. */
export async function closed(runner: Pick<Runner, 'settled' | 'releasing'>): Promise<void> {
  await runner.settled();
  for (let left = runner.releasing(); left; left = runner.releasing()) await left;
}

export interface Occupancy {
  /** A trial occupies the app until its run has closed, also past the runner's bound, and an abandoned one until it released what it held. */
  get(): Occupied;
  /** Called on every change of either run, so a reader of `run()` follows it too. */
  subscribe(listener: () => void): () => void;
  /** The state of the run that occupies the app; the session's while none does. */
  run(): RunState;
  /** The trial occupies the app, and only closes: there is nothing left to stop. */
  trialCloses(): boolean;
  /** Why no try may begin: the session runs, starts, or still closes past its bound with the microphone in hand. */
  sessionHolds(): boolean;
  /** Resolves once neither run has anything left to close. */
  settled(): Promise<void>;
  /** The page's trial, once it was built. */
  trial(): OccupyingTrial | null;
  join(trial: OccupyingTrial): void;
  /** What occupies the app changed, and no run's state says so: an ending past its bound was abandoned, or a session start began or gave up before its runner. */
  recheck(): void;
}

/** `starting`: a session start that has not reached its runner yet. */
export function createOccupancy(session: Pick<Runner, 'state' | 'settled' | 'lingers'>, starting: () => boolean = () => false): Occupancy {
  let trial: OccupyingTrial | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        reportError('Occupied', `A subscriber threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'occupied:subscriber' });
      }
    }
  };

  // A run past its bound, or abandoned, shows idle while it still holds its devices and its lease: told again once it let go.
  const followSession = () => { if (session.lingers()) void session.settled().then(notify); };
  const trialLetsGo = () => trial !== null && (trial.runner.lingers() || trial.runner.releasing() !== null);
  const followTrial = () => { if (trial && trialLetsGo()) void closed(trial.runner).then(notify); };

  const sessionRuns = () => session.state.getState().phase !== 'idle';
  const trialHolds = () => trial !== null && (trial.state.getState().phase !== 'idle' || trialLetsGo());

  session.state.subscribe((now) => {
    if (now.phase === 'idle') followSession();
    notify();
  });

  return {
    get: () => (sessionRuns() ? 'session' : trialHolds() ? 'trial' : null),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    run: () => {
      const own = session.state.getState();
      const tried = trial?.runner.state.getState();
      return own.phase === 'idle' && tried && tried.phase !== 'idle' ? tried : own;
    },
    trialCloses: () => trialHolds() && (trial!.state.getState().phase === 'idle' || trial!.runner.state.getState().phase === 'stopping'),
    sessionHolds: () => sessionRuns() || starting() || session.lingers(),
    settled: async () => { await Promise.all([session.settled(), trial && closed(trial.runner)]); },
    trial: () => trial,
    join(next) {
      if (trial) throw new Error('A trial has already joined this session.');
      trial = next;
      next.state.subscribe((now, before) => {
        // What a try shows while it runs is nobody's business here.
        if (now.phase === before.phase) return;
        if (now.phase === 'idle') followTrial();
        notify();
      });
      next.runner.state.subscribe(notify);
    },
    recheck() {
      followTrial();
      notify();
    },
  };
}

let source: Pick<Occupancy, 'get' | 'subscribe'> | null = null;
let leave: () => void = () => {};
const readers = new Set<() => void>();
const tell = () => { for (const reader of [...readers]) reader(); };

/** The page's occupancy, from `getAppSession()`. */
export function registerOccupied(occupancy: Pick<Occupancy, 'get' | 'subscribe'>): void {
  const before = occupied.get();
  leave();
  source = occupancy;
  leave = occupancy.subscribe(tell);
  if (occupied.get() !== before) tell();
}

export const occupied: { get(): Occupied; subscribe(l: () => void): () => void } = {
  get: () => source?.get() ?? null,
  subscribe(l) {
    readers.add(l);
    return () => { readers.delete(l); };
  },
};
