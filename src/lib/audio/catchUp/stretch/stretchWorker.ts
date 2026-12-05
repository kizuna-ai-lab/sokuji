import { realClock, type Clock } from '../../../contract/clock';
import type { LegName } from '../../../conversation/types';
import { reportWarning } from '../../../diagnostics/report';
import { STRETCH_TIMEOUT_MS } from '../constants';
import type { StretchPort, StretchReply } from '../stage';
import { EMPTY_REPLY, type FromWorker, type ToWorker } from './stretchHandler';

export { createStretchHandler, type FromWorker, type ToWorker } from './stretchHandler';

type Pending = { resolve(r: StretchReply): void; reject(e: Error): void; cancel(): void };
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** The bundler-recognized form: emitted as a chunk, loadable from file:// and under the extension's CSP. */
function newModuleWorker(): Worker {
  return new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * Task 3's StretchPort over a module worker, created on the first push. Every
 * failure is a rejection: `unavailable` when the worker cannot start or its
 * module cannot load (then every later call rejects too), `timeout` for a
 * reply that took too long, `disposed` after `dispose()`.
 */
export function createStretchWorker(
  create: () => Worker = newModuleWorker,
  timeoutMs: number = STRETCH_TIMEOUT_MS,
  clock: Pick<Clock, 'setTimeout'> = realClock,
): StretchPort {
  let worker: Worker | null = null;
  let state: 'idle' | 'running' | 'unavailable' | 'disposed' = 'idle';
  let nextId = 1;
  let timedOut = false;
  const pending = new Map<number, Pending>();

  function rejectAll(error: Error): void {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) {
      p.cancel();
      p.reject(error);
    }
  }

  function becomeUnavailable(why: string, cause?: unknown): void {
    if (state !== 'running' && state !== 'idle') return;
    state = 'unavailable';
    reportWarning('StretchWorker', `Catch-up stretching is unavailable (${why}); playback continues at normal speed`, { cause, dedupeKey: 'stretch-worker:unavailable' });
    worker?.terminate();
    worker = null;
    rejectAll(new Error('unavailable'));
  }

  function start(): boolean {
    if (state === 'running') return true;
    if (state !== 'idle') return false;
    try {
      worker = create();
    } catch (e) {
      becomeUnavailable('the worker could not be created', e);
      return false;
    }
    state = 'running';
    worker.addEventListener('message', (e) => onMessage((e as MessageEvent<FromWorker>).data));
    worker.addEventListener('error', (e) => becomeUnavailable('the worker failed', e));
    worker.addEventListener('messageerror', (e) => becomeUnavailable('the worker sent an unreadable message', e));
    return true;
  }

  function onMessage(out: FromWorker): void {
    const p = pending.get(out.id);
    if (!p) return; // a reply that came after its timeout
    pending.delete(out.id);
    p.cancel();
    if ('reply' in out) {
      timedOut = false;
      p.resolve(out.reply);
    } else if (out.unavailable) {
      p.reject(new Error('unavailable'));
      becomeUnavailable(out.error);
    } else {
      p.reject(new Error(out.error));
    }
  }

  function send(msg: DistributiveOmit<ToWorker, 'id'>, transfer: ArrayBuffer[] = []): Promise<StretchReply> {
    if (state === 'disposed') return Promise.reject(new Error('disposed'));
    if (!start()) return Promise.reject(new Error('unavailable'));
    const id = nextId++;
    return new Promise<StretchReply>((resolve, reject) => {
      const cancel = clock.setTimeout(() => {
        if (!pending.delete(id)) return;
        if (!timedOut) {
          timedOut = true;
          reportWarning('StretchWorker', `The stretch worker did not answer within ${timeoutMs} ms`, { dedupeKey: 'stretch-worker:timeout' });
        }
        reject(new Error('timeout'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, cancel });
      try {
        worker!.postMessage({ ...msg, id }, transfer);
      } catch (e) {
        pending.delete(id);
        cancel();
        reject(new Error('unavailable'));
        becomeUnavailable('the worker could not be sent a message', e);
      }
    });
  }

  return {
    push(voice: LegName, clips, aheadS) {
      const transfer = [...new Set(clips.map((c) => c.samples.buffer as ArrayBuffer))];
      return send({ voice, type: 'push', clips, aheadS }, transfer);
    },
    flush(voice: LegName) {
      // Nothing to release in a worker that was never started.
      if (state === 'idle') return Promise.resolve({ ...EMPTY_REPLY });
      return send({ voice, type: 'flush' });
    },
    reset(voice: LegName) {
      if (state !== 'running') return;
      // The reply is not waited for: it finds no pending call and is dropped.
      try {
        worker!.postMessage({ id: nextId++, voice, type: 'reset' } satisfies ToWorker);
      } catch (e) {
        becomeUnavailable('the worker could not be sent a message', e);
      }
    },
    dispose() {
      if (state === 'disposed') return;
      state = 'disposed';
      worker?.terminate();
      worker = null;
      rejectAll(new Error('disposed'));
    },
  };
}
