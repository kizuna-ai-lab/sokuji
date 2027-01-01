/** The presses of a recording, repeated while it is replayed: each at its time, and each between the same two chunks as when it was made. */
import type { Clock } from '../contract/clock';
import type { Press } from './types';

export interface PressReplay {
  /** Before the next chunk is handed on: what was pressed or let go up to it happens now, however late the chunk. */
  beforeChunk(): void;
  /** The recording is over, its last chunk handed on: a key that was still down then goes up. */
  finish(): void;
  stop(): void;
}

/** Starts with the replay. `act`: the key goes down (true) or up. */
export function replayPresses(presses: readonly Press[], clock: Clock, chunkMs: number, act: (down: boolean) => void): PressReplay {
  // One held to the end goes up at `finish()`: by its time alone it could come before the last chunk, which was held.
  const edges = presses.flatMap(({ downMs, upMs, toEnd }) => [{ atMs: downMs, down: true }, { atMs: toEnd ? Infinity : upMs, down: false }]);
  const startedAt = clock.now();
  /** Where in the recording the next chunk begins. */
  let chunkAtMs = 0;
  let stopped = false;
  let cancel = () => {};

  const actUntil = (ms: number) => {
    while (!stopped && edges.length > 0 && edges[0].atMs <= ms) act(edges.shift()!.down);
  };
  const arm = () => {
    cancel();
    // One that lies beyond the next chunk waits for that chunk: its sound belongs before the press, even when both are late.
    if (stopped || edges.length === 0 || edges[0].atMs > chunkAtMs) return;
    cancel = clock.setTimeout(() => {
      actUntil(Math.min(clock.now() - startedAt, chunkAtMs));
      arm();
    }, Math.max(0, startedAt + edges[0].atMs - clock.now()));
  };
  arm();

  return {
    beforeChunk() {
      actUntil(chunkAtMs);
      chunkAtMs += chunkMs;
      arm();
    },
    finish() {
      if (edges.some(({ atMs }) => atMs === Infinity)) actUntil(Infinity);
    },
    stop() {
      stopped = true;
      cancel();
    },
  };
}
