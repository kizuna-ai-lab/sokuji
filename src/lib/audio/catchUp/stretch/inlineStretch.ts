import type { StretchPort } from '../stage';
import { createStretchHandler, type ToWorker } from './stretchHandler';

/** The stretch port in this realm (Node, the replay script): the worker's handler, awaited directly. */
export function createInlineStretch(): StretchPort {
  const handler = createStretchHandler();
  let id = 0;
  let disposed = false;
  async function call(msg: DistributiveOmit<ToWorker, 'id'>) {
    if (disposed) throw new Error('disposed');
    const out = await handler({ ...msg, id: id++ } as ToWorker);
    if ('reply' in out) return out.reply;
    throw new Error(out.unavailable ? 'unavailable' : out.error);
  }
  return {
    push: (voice, clips, aheadS) => call({ voice, type: 'push', clips, aheadS }),
    flush: (voice) => call({ voice, type: 'flush' }),
    reset(voice) {
      if (!disposed) void handler({ id: id++, voice, type: 'reset' });
    },
    dispose() { disposed = true; },
  };
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
