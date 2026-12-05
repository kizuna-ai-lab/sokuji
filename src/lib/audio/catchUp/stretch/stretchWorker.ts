import { realClock, type Clock } from '../../../contract/clock';
import type { LegName } from '../../../conversation/types';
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
 * failure is a rejection, never a warning (the stage gives the one warning when
 * speed-up turns off): `unavailable` when the worker cannot start or its module
 * cannot load (then every later call rejects too; its `cause` says why),
 * `timeout` for a reply that took too long, `disposed` after `dispose()`.
 */
export function createStretchWorker(
  create: () => Worker = newModuleWorker,
  timeoutMs: number = STRETCH_TIMEOUT_MS,
  clock: Pick<Clock, 'setTimeout'> = realClock,
): StretchPort {
  let worker: Worker | null = null;
  let state: 'idle' | 'running' | 'unavailable' | 'disposed' = 'idle';
  let nextId = 1;
  /** The `unavailable` rejection, carrying why the worker could not start, once it could not. */
  let failure: Error | null = null;
  const unavailable = () => failure ?? new Error('unavailable');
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
    failure = Object.assign(new Error('unavailable'), { cause: cause ?? why });
    worker?.terminate();
    worker = null;
    rejectAll(failure);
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
      p.resolve(out.reply);
    } else if (out.unavailable) {
      becomeUnavailable(out.error);
      p.reject(unavailable());
    } else {
      p.reject(new Error(out.error));
    }
  }

  function send(msg: DistributiveOmit<ToWorker, 'id'>, transfer: ArrayBuffer[] = []): Promise<StretchReply> {
    if (state === 'disposed') return Promise.reject(new Error('disposed'));
    if (!start()) return Promise.reject(unavailable());
    const id = nextId++;
    return new Promise<StretchReply>((resolve, reject) => {
      const cancel = clock.setTimeout(() => {
        if (!pending.delete(id)) return;
        reject(new Error('timeout'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, cancel });
      try {
        worker!.postMessage({ ...msg, id }, transfer);
      } catch (e) {
        pending.delete(id);
        cancel();
        becomeUnavailable('the worker could not be sent a message', e);
        reject(unavailable());
      }
    });
  }

  return {
    push(voice: LegName, clips, aheadS, atS) {
      const transfer = [...new Set(clips.map((c) => c.samples.buffer as ArrayBuffer))];
      return send({ voice, type: 'push', clips, aheadS, atS }, transfer);
    },
    flush(voice: LegName, atS) {
      // Nothing to release in a worker that was never started.
      if (state === 'idle') return Promise.resolve({ ...EMPTY_REPLY });
      return send({ voice, type: 'flush', atS });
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
