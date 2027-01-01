/**
 * The two sources of a trial: the microphone (or the other side's source)
 * teed into a recording, and that recording replayed at real speed. Both go
 * on with silence once the recording is over, so every try ends alike and a
 * service that needs silence to close its last sentence gets it.
 *
 * Both begin with their first `onPcm` listener: the run adds it when its leg
 * goes live, so nothing said, or replayed, while it connects is lost to it.
 */
import { createSourceCore, type SourceCore } from '../audio/capture/core';
import { SAMPLE_RATE } from '../contract/adapter';
import type { Clock } from '../contract/clock';
import { describeCause, reportError } from '../diagnostics/report';
import type { Source } from '../session/source';

export const MAX_RECORDING_MS = 300_000;

const DEFAULT_CHUNK_MS = 100;

const samplesIn = (ms: number) => Math.round((ms * SAMPLE_RATE) / 1000);

export interface TrialSource extends Source {
  /**
   * Run clock ms of the recording's first sample; null until it came. Both
   * sources count from the moment their first chunk is handed on, so the
   * times of a first try and of a replay compare.
   */
  startedAt(): number | null;
  /** Ends the recording: the source goes on with silence. Live source only; a replay ends itself. */
  finish(): void;
  /** The recording is over and silence follows; called at most once, at once when it already is. */
  onFinished(listener: () => void): () => void;
  /** Largest lateness of a chunk, ms; 0 for a live source. */
  lateMs(): number;
}

/** The end of the recording, said once. */
function createFinish() {
  const listeners = new Set<() => void>();
  let done = false;
  /** A listener that throws must not stop the silence that follows. */
  const call = (listener: () => void) => {
    try {
      listener();
    } catch (error) {
      reportError('TrialSource', `A finished listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'trial-source:finished' });
    }
  };
  return {
    get done() {
      return done;
    },
    finish() {
      if (done) return;
      done = true;
      for (const listener of [...listeners]) call(listener);
    },
    onFinished(listener: () => void) {
      listeners.add(listener);
      if (done) call(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** The core's listeners and stop, with `begin` run once, at the first `onPcm` listener. */
function sourceOf(core: SourceCore, begin: () => void): Source {
  let begun = false;
  return {
    onPcm(listener) {
      const off = core.onPcm(listener);
      if (!begun && !core.stopped) {
        begun = true;
        begin();
      }
      return off;
    },
    onEnded: core.onEnded,
    onDegraded: core.onDegraded,
    stop: () => core.stop(),
  };
}

/** `inner`, teed into a recording of at most `maxMs`. `take()` gives what was recorded so far, also after a stop or an end. */
export function liveSource(inner: Source, clock: Clock, o: { maxMs?: number } = {}): TrialSource & { take(): Int16Array } {
  const max = samplesIn(o.maxMs ?? MAX_RECORDING_MS);
  const finish = createFinish();
  /** Joined only by `take()`: growing one buffer per chunk would copy five minutes thousands of times. */
  const kept: Int16Array[] = [];
  let length = 0;
  let startedAt: number | null = null;
  const unsubscribe: (() => void)[] = [];

  const core = createSourceCore({
    // The inner source applies its own mute.
    muted: () => false,
    release: () => {
      for (const off of unsubscribe.splice(0)) off();
      return inner.stop();
    },
  });
  // Before the run listens: what the inner source says while the leg opens is held by the core.
  unsubscribe.push(inner.onEnded((reason) => core.end(reason)), inner.onDegraded((notice) => core.degrade(notice)));

  const hear = (pcm: Int16Array) => {
    if (finish.done) {
      core.deliver(new Int16Array(pcm.length));
      return;
    }
    startedAt ??= clock.now();
    // A copy: an adapter may transfer the chunk's buffer to a worker.
    const part = pcm.slice(0, max - length);
    kept.push(part);
    length += part.length;
    if (part.length === pcm.length) {
      core.deliver(pcm);
    } else {
      // The limit falls inside this chunk: the service hears what the recording holds, then silence.
      const cut = new Int16Array(pcm.length);
      cut.set(part);
      core.deliver(cut);
    }
    if (length >= max) finish.finish();
  };

  return {
    ...sourceOf(core, () => unsubscribe.push(inner.onPcm(hear))),
    startedAt: () => startedAt,
    finish: finish.finish,
    onFinished: finish.onFinished,
    lateMs: () => 0,
    take() {
      const pcm = new Int16Array(length);
      let at = 0;
      for (const part of kept) {
        pcm.set(part, at);
        at += part.length;
      }
      return pcm;
    },
  };
}

/**
 * `pcm` at real speed. Chunk `n` is due at `start + n * chunkMs` and each tick
 * sends every chunk that is due, so a late timer catches up instead of
 * stretching the recording. The last chunk is filled up with silence.
 */
export function replaySource(pcm: Int16Array, clock: Clock, o: { chunkMs?: number } = {}): TrialSource {
  const chunkMs = o.chunkMs ?? DEFAULT_CHUNK_MS;
  // Zero would send for ever in one tick.
  if (!(chunkMs > 0)) throw new RangeError(`replaySource() needs a positive chunkMs, not ${chunkMs}`);
  const size = samplesIn(chunkMs);
  const finish = createFinish();
  let start = 0;
  let startedAt: number | null = null;
  let next = 0;
  let late = 0;
  let lastTick = 0;
  let cancel = () => {};

  const core = createSourceCore({
    muted: () => false,
    release: () => {
      cancel();
      return Promise.resolve();
    },
  });

  const tick = () => {
    const now = clock.now();
    // The system set its clock back: go on from here, not after the size of the jump.
    if (now < lastTick) start -= lastTick - now;
    lastTick = now;
    startedAt ??= start;
    while (!core.stopped && start + next * chunkMs <= now) {
      late = Math.max(late, now - (start + next * chunkMs));
      // A new buffer per chunk: an adapter may transfer it to a worker.
      const chunk = new Int16Array(size);
      chunk.set(pcm.subarray(next * size, (next + 1) * size));
      next += 1;
      core.deliver(chunk);
      if (!core.stopped && next * size >= pcm.length) finish.finish();
    }
    if (!core.stopped) cancel = clock.setTimeout(tick, start + next * chunkMs - clock.now());
  };

  return {
    ...sourceOf(core, () => {
      start = clock.now();
      lastTick = start;
      // Not inside `onPcm`: the run has not finished connecting its leg yet.
      cancel = clock.setTimeout(tick, 0);
    }),
    startedAt: () => startedAt,
    finish: () => {},
    onFinished: finish.onFinished,
    lateMs: () => late,
  };
}
