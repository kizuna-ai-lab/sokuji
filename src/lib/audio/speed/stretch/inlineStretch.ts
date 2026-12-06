import type { StretchPort } from '../stage';
import { createStretchHandler, type ToWorker } from './stretchHandler';

/** The stretch port in this realm (Node, the replay script, a platform without workers): the worker's handler, awaited directly, over the stretchers `make` builds. */
export function createInlineStretch(make: Parameters<typeof createStretchHandler>[0]): StretchPort {
  const handler = createStretchHandler(make);
  let id = 0;
  let disposed = false;
  async function call(msg: DistributiveOmit<ToWorker, 'id'>) {
    if (disposed) throw new Error('disposed');
    const out = await handler({ ...msg, id: id++ } as ToWorker);
    if ('reply' in out) return out.reply;
    throw new Error(out.unavailable ? 'unavailable' : out.error);
  }
  return {
    push: (voice, clips, aheadS, atS) => call({ voice, type: 'push', clips, aheadS, atS }),
    flush: (voice, atS) => call({ voice, type: 'flush', atS }),
    reset(voice) {
      if (!disposed) void handler({ id: id++, voice, type: 'reset' });
    },
    dispose() {
      disposed = true;
      void handler.dispose();
    },
  };
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
