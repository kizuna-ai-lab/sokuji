/**
 * Tells the observer that `job` is stuck, after the deadline has rejected. A handler that throws (the host's port gone)
 * must not escape the timer callback; its failure has nowhere else to go, and the caller already has the rejection.
 */
function tellStuck(onStuck: (job: string) => void, job: string): void {
  try {
    onStuck(job);
  } catch {
    // Deliberately dropped: see above.
  }
}

/**
 * A deadline on one native call (spec §6.5). The addon runs each call on its own worker thread, so a call that never
 * returns (a driver that hangs) leaves a promise that never settles; this rejects it and tells the host once, which
 * kills the engine process and lets the next connect() start a fresh one.
 *
 * Budgets: model load 600 s; ASR run 30 s + 5 s per audio second; stream feed 30 s; translation 30 s + 0.25 s per
 * token; TTS synth 30 s + 0.5 s per character. A streaming TTS synth gets that budget between chunks instead (see
 * withProgressDeadline), within the load budget overall.
 */
export function withDeadline<T>(p: Promise<T>, ms: number, job: string, onStuck: (job: string) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`${job} did not finish within ${ms / 1000} s`));
      tellStuck(onStuck, job);
    }, ms);
    p.then(
      (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } },
      (e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } },
    );
  });
}

/** A deadline that progress pushes back: `touch()` on each sign of life. */
export interface ProgressDeadline<T> {
  readonly promise: Promise<T>;
  touch(): void;
}

/**
 * A deadline on a call that reports progress (a streaming synth delivering chunks): it is stuck when `idleMs` pass with
 * no touch(), or when `capMs` pass in all, whatever the progress, so a call that never ends still ends. A call that
 * keeps delivering is not a hung driver however long it runs. Same once-only reporting as withDeadline.
 */
export function withProgressDeadline<T>(p: Promise<T>, idleMs: number, capMs: number, job: string, onStuck: (job: string) => void): ProgressDeadline<T> {
  let done = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  let fail!: (why: string) => void;
  const promise = new Promise<T>((resolve, reject) => {
    const settle = () => { done = true; clearTimeout(idle); clearTimeout(cap); };
    fail = (why) => {
      if (done) return;
      settle();
      reject(new Error(`${job} ${why}`));
      tellStuck(onStuck, job);
    };
    p.then(
      (v) => { if (!done) { settle(); resolve(v); } },
      (e) => { if (!done) { settle(); reject(e); } },
    );
  });
  const touch = () => {
    if (done) return;
    clearTimeout(idle);
    idle = setTimeout(() => fail(`delivered nothing for ${idleMs / 1000} s`), idleMs);
  };
  cap = setTimeout(() => fail(`did not finish within ${capMs / 1000} s`), capMs);
  touch();                                                              // the idle clock starts now
  return { promise, touch };
}

let stuckHandler: (job: string) => void = () => {};

/** Where a missed deadline is reported (the entry sets it to post `stuck` to the host). */
export function setStuckHandler(fn: (job: string) => void): void {
  stuckHandler = fn;
}

/** withDeadline reporting to the process-wide handler. */
export function guarded<T>(p: Promise<T>, ms: number, job: string): Promise<T> {
  return withDeadline(p, ms, job, (j) => stuckHandler(j));
}

/** withProgressDeadline reporting to the process-wide handler. */
export function guardedProgress<T>(p: Promise<T>, idleMs: number, capMs: number, job: string): ProgressDeadline<T> {
  return withProgressDeadline(p, idleMs, capMs, job, (j) => stuckHandler(j));
}

export const LOAD_MS = 600_000;
export const asrRunMs = (audioSeconds: number) => 30_000 + 5_000 * audioSeconds;
export const FEED_MS = 30_000;
export const translateMs = (maxTokens: number) => 30_000 + 250 * maxTokens;
export const ttsMs = (chars: number) => 30_000 + 500 * chars;
