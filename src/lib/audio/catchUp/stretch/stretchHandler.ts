/**
 * The worker's handler: a plain function, so it runs without a Worker. Kept out
 * of `stretchWorker.ts` so the worker bundle does not pull in the main
 * thread's diagnostics.
 */
import type { LegName } from '../../../conversation/types';
import type { StretchClip, StretchReply } from '../stage';
import { StreamingStretch } from './streamingStretch';
import { VoiceStretcher } from './voiceStretcher';

export type ToWorker = { id: number; voice: LegName } & (
  | { type: 'push'; clips: StretchClip[]; aheadS: number; atS: number }
  | { type: 'flush'; atS: number }
  | { type: 'reset' }
);
export type FromWorker = { id: number } & ({ reply: StretchReply } | { error: string; unavailable?: true });

export const EMPTY_REPLY: StretchReply = { clips: [], holding: false, stretching: false, entries: 0, exits: 0, starved: 0 };

/** One VoiceStretcher per voice, made on first use. Messages are handled one at a time, in arrival order. */
export function createStretchHandler(make: () => Promise<StreamingStretch> = () => StreamingStretch.create()): (msg: ToWorker) => Promise<FromWorker> {
  const stretchers = new Map<LegName, VoiceStretcher>();
  let unavailable: string | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  async function handle(msg: ToWorker): Promise<FromWorker> {
    if (unavailable !== null) return { id: msg.id, error: unavailable, unavailable: true };
    let stretcher = stretchers.get(msg.voice);
    if (!stretcher) {
      if (msg.type === 'reset') return { id: msg.id, reply: { ...EMPTY_REPLY } };
      try {
        stretcher = new VoiceStretcher(await make());
      } catch (e) {
        unavailable = e instanceof Error ? e.message : String(e);
        return { id: msg.id, error: unavailable, unavailable: true };
      }
      stretchers.set(msg.voice, stretcher);
    }
    try {
      switch (msg.type) {
        case 'push': return { id: msg.id, reply: stretcher.push(msg.clips, msg.aheadS, msg.atS) };
        case 'flush': return { id: msg.id, reply: stretcher.flush(msg.atS) };
        case 'reset':
          stretcher.reset();
          return { id: msg.id, reply: { ...EMPTY_REPLY } };
      }
    } catch (e) {
      // Its state is unknown: the voice starts afresh on its next message.
      stretchers.delete(msg.voice);
      return { id: msg.id, error: e instanceof Error ? e.message : String(e) };
    }
  }

  return (msg) => {
    const run = tail.then(() => handle(msg));
    tail = run.catch(() => undefined);
    return run;
  };
}

/** The buffers of a reply, for the transfer list. */
export function replyBuffers(reply: FromWorker): ArrayBuffer[] {
  if (!('reply' in reply)) return [];
  return [...new Set(reply.reply.clips.map((c) => c.samples.buffer as ArrayBuffer))];
}
