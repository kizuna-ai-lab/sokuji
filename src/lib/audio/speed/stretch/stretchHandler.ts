/**
 * The worker's handler: a plain function, so it runs without a Worker. Kept out
 * of `stretchWorker.ts` so the worker bundle does not pull in the main
 * thread's diagnostics.
 */
import type { LegName } from '../../../conversation/types';
import type { StretchClip, StretchReply } from '../stage';
import type { Stretch } from './stretch';
import { VoiceStretcher } from './voiceStretcher';

export type ToWorker = { id: number; voice: LegName } & (
  | { type: 'push'; clips: StretchClip[]; aheadS: number; atS: number }
  | { type: 'flush'; atS: number }
  | { type: 'reset' }
);
export type FromWorker = { id: number } & ({ reply: StretchReply } | { error: string; unavailable?: true });

type Counts = Pick<StretchReply, 'entries' | 'exits' | 'starved'>;
const ZERO: Counts = { entries: 0, exits: 0, starved: 0 };

export const EMPTY_REPLY: StretchReply = { clips: [], holding: false, stretching: false, entering: false, entries: 0, exits: 0, starved: 0 };

/**
 * One VoiceStretcher per voice, made on first use with `make` (the desktop's worker passes the WASM's
 * `StreamingStretch.create`). Messages are handled one at a time, in arrival order.
 */
export function createStretchHandler(
  make: () => Promise<Stretch>,
): ((msg: ToWorker) => Promise<FromWorker>) & { dispose(): Promise<void> } {
  const stretchers = new Map<LegName, { voiceStretcher: VoiceStretcher; stretch: Stretch }>();
  /** Counts the voice's dropped stretchers had reached, and the counts last sent: a replacement goes on from there, so the totals never go back. */
  const offsets = new Map<LegName, Counts>();
  const shown = new Map<LegName, Counts>();
  let unavailable: string | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  async function handle(msg: ToWorker): Promise<FromWorker> {
    if (unavailable !== null) return { id: msg.id, error: unavailable, unavailable: true };
    let entry = stretchers.get(msg.voice);
    if (!entry) {
      if (msg.type === 'reset') return { id: msg.id, reply: { ...EMPTY_REPLY } };
      try {
        const stretch = await make();
        entry = { voiceStretcher: new VoiceStretcher(stretch), stretch };
      } catch (e) {
        unavailable = e instanceof Error ? e.message : String(e);
        return { id: msg.id, error: unavailable, unavailable: true };
      }
      stretchers.set(msg.voice, entry);
    }
    const stretcher = entry.voiceStretcher;
    try {
      switch (msg.type) {
        case 'push': return { id: msg.id, reply: counted(msg.voice, stretcher.push(msg.clips, msg.aheadS, msg.atS)) };
        case 'flush': return { id: msg.id, reply: counted(msg.voice, stretcher.flush(msg.atS)) };
        case 'reset':
          stretcher.reset();
          return { id: msg.id, reply: { ...EMPTY_REPLY } };
      }
    } catch (e) {
      // Its state is unknown: the voice starts afresh on its next message. Its stretcher instance is released, its counts kept.
      stretchers.delete(msg.voice);
      offsets.set(msg.voice, shown.get(msg.voice) ?? ZERO);
      try {
        entry.stretch.dispose();
      } catch {
        // Nothing more to release; the request's own error is the one to answer.
      }
      return { id: msg.id, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** The reply with the voice's counts continued across dropped stretchers. */
  function counted(voice: LegName, reply: StretchReply): StretchReply {
    const o = offsets.get(voice) ?? ZERO;
    const out = { ...reply, entries: reply.entries + o.entries, exits: reply.exits + o.exits, starved: reply.starved + o.starved };
    shown.set(voice, { entries: out.entries, exits: out.exits, starved: out.starved });
    return out;
  }

  const handler = (msg: ToWorker) => {
    const run = tail.then(() => handle(msg));
    tail = run.catch(() => undefined);
    return run;
  };
  /** Releases every retained stretcher instance, once the calls already queued are done, so those that make one are covered. */
  const dispose = async () => {
    await tail;
    for (const { stretch } of stretchers.values()) {
      try {
        stretch.dispose();
      } catch {
        // Nothing more to release.
      }
    }
    stretchers.clear();
  };
  return Object.assign(handler, { dispose });
}

/** The buffers of a reply, for the transfer list. */
export function replyBuffers(reply: FromWorker): ArrayBuffer[] {
  if (!('reply' in reply)) return [];
  return [...new Set(reply.reply.clips.map((c) => c.samples.buffer as ArrayBuffer))];
}

/**
 * Runs `handler` for a message and posts its answer; whatever goes wrong (the handler rejecting, a reply that cannot be
 * posted) is answered with an error reply for that message, so the main thread's call fails at once instead of timing out.
 */
export function serveStretch(
  handler: (msg: ToWorker) => Promise<FromWorker>,
  post: (out: FromWorker, transfer: ArrayBuffer[]) => void,
): (msg: ToWorker) => Promise<void> {
  return async (msg) => {
    try {
      const out = await handler(msg);
      post(out, replyBuffers(out));
    } catch (e) {
      try {
        post({ id: msg.id, error: e instanceof Error ? e.message : String(e) }, []);
      } catch {
        // The worker's port is gone: nobody is left to tell.
      }
    }
  };
}
