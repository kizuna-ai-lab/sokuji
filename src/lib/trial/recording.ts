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

/**
 * Calls `send` for chunk 0, 1, 2… until the returned cancel: chunk `n` is due
 * at `firstAt + n * chunkMs`, and each tick sends every chunk that is due, so
 * a late timer catches up instead of stretching the sound.
 */
function pace(clock: Clock, chunkMs: number, firstAt: number, send: (n: number, lateMs: number) => void): () => void {
  let start = firstAt;
  let next = 0;
  let lastTick = clock.now();
  let stopped = false;
  let cancel = () => {};
  const due = () => start + next * chunkMs;
  const arm = () => { cancel = clock.setTimeout(tick, due() - clock.now()); };
  const tick = () => {
    const now = clock.now();
    // The system set its clock back: go on from here, not after the size of the jump.
    if (now < lastTick) start -= lastTick - now;
    lastTick = now;
    while (!stopped && due() <= now) {
      const late = now - due();
      next += 1;
      send(next - 1, late);
    }
    if (!stopped) arm();
  };
  arm();
  return () => {
    stopped = true;
    cancel();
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

export interface LiveSource extends TrialSource {
  /** What was recorded so far, on its own. */
  take(): Int16Array;
  /** The same without a copy, for a look while it records: a view that later sound does not change. */
  peek(): Int16Array;
}

/** `inner`, teed into a recording of at most `maxMs`. `take()` gives what was recorded so far, also after a stop or an end. */
export function liveSource(inner: Source, clock: Clock, o: { maxMs?: number } = {}): LiveSource {
  const max = samplesIn(o.maxMs ?? MAX_RECORDING_MS);
  const finish = createFinish();
  /** Doubled when full: growing it per chunk would copy five minutes thousands of times. */
  let kept = new Int16Array(0);
  let length = 0;
  let startedAt: number | null = null;
  /** The source's last chunk: the silence takes its size, and goes on from its time. */
  let chunk = samplesIn(DEFAULT_CHUNK_MS);
  let chunkAt: number | null = null;
  let begun = false;
  let stopSilence = () => {};
  const unsubscribe: (() => void)[] = [];

  const core = createSourceCore({
    // The inner source applies its own mute.
    muted: () => false,
    release: () => {
      stopSilence();
      for (const off of unsubscribe.splice(0)) off();
      return inner.stop();
    },
  });
  // Before the run listens: what the inner source says while the leg opens is held by the core.
  unsubscribe.push(inner.onEnded((reason) => {
    stopSilence();
    core.end(reason);
  }), inner.onDegraded((notice) => core.degrade(notice)));

  /** On the clock, not for each chunk of the source: a muted microphone or a device switch gives none. */
  const sendSilence = () => {
    if (core.stopped || core.ended) return;
    const chunkMs = (chunk * 1000) / SAMPLE_RATE;
    const now = clock.now();
    // Never in the past: a source that was quiet before the end is not made up for.
    // Nor more than a chunk away, should the system have set its clock back since.
    const firstAt = chunkAt === null ? now : Math.min(now + chunkMs, Math.max(now, chunkAt + chunkMs));
    stopSilence = pace(clock, chunkMs, firstAt, () => core.deliver(new Int16Array(chunk)));
  };

  const end = () => {
    if (finish.done) return;
    // Before the listeners: one of them may stop the source.
    if (begun) sendSilence();
    finish.finish();
  };

  const hear = (pcm: Int16Array) => {
    if (finish.done || pcm.length === 0) return;
    chunk = pcm.length;
    chunkAt = clock.now();
    startedAt ??= chunkAt;
    // A copy: an adapter may transfer the chunk's buffer to a worker.
    const part = pcm.slice(0, max - length);
    if (length + part.length > kept.length) {
      const larger = new Int16Array(Math.min(max, Math.max(length + part.length, kept.length * 2)));
      larger.set(kept.subarray(0, length));
      kept = larger;
    }
    kept.set(part, length);
    length += part.length;
    if (part.length === pcm.length) {
      core.deliver(pcm);
    } else {
      // The limit falls inside this chunk: the service hears what the recording holds, then silence.
      const cut = new Int16Array(pcm.length);
      cut.set(part);
      core.deliver(cut);
    }
    if (length >= max) end();
  };

  return {
    ...sourceOf(core, () => {
      begun = true;
      // Finished before the run listened: only silence is left to send.
      if (finish.done) sendSilence();
      else unsubscribe.push(inner.onPcm(hear));
    }),
    startedAt: () => startedAt,
    finish: end,
    onFinished: finish.onFinished,
    lateMs: () => 0,
    take: () => kept.slice(0, length),
    peek: () => kept.subarray(0, length),
  };
}

/** `pcm` at real speed, paced by the clock. `first`: the samples of the first chunk, when it is shorter than the rest. The last chunk is filled up with silence. */
export function replaySource(pcm: Int16Array, clock: Clock, o: { chunkMs?: number; first?: number } = {}): TrialSource {
  const chunkMs = o.chunkMs ?? DEFAULT_CHUNK_MS;
  // Zero would send for ever in one tick.
  if (!(chunkMs > 0)) throw new RangeError(`replaySource() needs a positive chunkMs, not ${chunkMs}`);
  const size = samplesIn(chunkMs);
  const first = o.first ?? size;
  /** Where chunk `n` begins. */
  const from = (n: number) => (n === 0 ? 0 : first + (n - 1) * size);
  const finish = createFinish();
  let startedAt: number | null = null;
  let late = 0;
  let stopPacing = () => {};

  const core = createSourceCore({
    muted: () => false,
    release: () => {
      stopPacing();
      return Promise.resolve();
    },
  });

  const send = (n: number, lateMs: number) => {
    // When it was due, not when a late timer sent it: the other chunks are counted from there.
    startedAt ??= clock.now() - lateMs;
    late = Math.max(late, lateMs);
    // A new buffer per chunk: an adapter may transfer it to a worker.
    const chunk = new Int16Array(n === 0 ? first : size);
    chunk.set(pcm.subarray(from(n), from(n + 1)));
    core.deliver(chunk);
    if (!core.stopped && from(n + 1) >= pcm.length) finish.finish();
  };

  return {
    // The first chunk comes from a timer, not inside `onPcm`: the run has not finished connecting its leg yet.
    ...sourceOf(core, () => { stopPacing = pace(clock, chunkMs, clock.now(), send); }),
    startedAt: () => startedAt,
    finish: () => {},
    onFinished: finish.onFinished,
    lateMs: () => late,
  };
}
