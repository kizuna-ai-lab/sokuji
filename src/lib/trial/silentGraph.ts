/**
 * The playback of a trial: an `AudioGraph` without any Web Audio, for the
 * app's own `createPlayback`. Its timelines run on the run's clock and call
 * back as the real ones do, so queueing, speed and trimming behave as in a
 * session; what would have been heard is kept instead of sent to an output.
 */
import type { AudioGraph } from '../audio/graph';
import { createPcmTap } from '../audio/pcmTap';
import { SAMPLE_RATE } from '../contract/adapter';
import type { Clock } from '../contract/clock';

/** A clip, or the part of it, that would have been heard. */
export interface PlayedClip {
  feed: 'speaker' | 'participant' | 'passthrough';
  /** When it began, run clock ms. */
  atMs: number;
  /** 24 kHz mono, cut short when the clip was stopped. */
  pcm: Int16Array;
}

export interface SilentGraph {
  graph: AudioGraph;
  /** What has been heard so far, in the order it was scheduled: of a clip still playing the part up to now, of one still to begin nothing. */
  played(): readonly PlayedClip[];
  /** Forgets every clip, also those still to play. */
  clear(): void;
}

interface Scheduled {
  /** On the timeline, seconds. */
  start: number;
  pcm: Int16Array;
  done: boolean;
}

export function createSilentGraph(clock: Clock): SilentGraph {
  /** In the order they were scheduled. Keyed by the clip, since a cleared queue takes its clips out one by one. */
  const kept = new Map<Scheduled, PlayedClip['feed']>();

  const now = () => clock.now() / 1000;
  /** How many of a running clip's samples have played. */
  const heard = ({ start, pcm }: Scheduled) =>
    Math.max(0, Math.min(pcm.length, Math.round((now() - start) * SAMPLE_RATE)));

  const graph: AudioGraph = {
    timeline: (feed) => ({
      now,
      play(pcm, at, onEnded) {
        // As Web Audio does: a start that has passed means now, and the clip still plays whole.
        const start = Math.max(at, now());
        // A copy, as the real graph makes: the caller may transfer the chunk's buffer to a worker.
        const clip: Scheduled = { start, pcm: pcm.slice(), done: false };
        // A replay is not part of what was said.
        if (feed !== 'replay') kept.set(clip, feed);
        const cancel = clock.setTimeout(() => {
          clip.done = true;
          onEnded();
        }, (start + pcm.length / SAMPLE_RATE - now()) * 1000);
        return () => {
          if (clip.done) return;
          cancel();
          clip.done = true;
          const length = heard(clip);
          // Copied, so that the rest is let go. What never began was never heard.
          if (length < clip.pcm.length) clip.pcm = clip.pcm.slice(0, length);
          if (length === 0) kept.delete(clip);
          onEnded();
        };
      },
    }),
    playOnce: () => ({ ended: Promise.resolve(), playedS: () => 0, stop: () => {} }),
    route: () => {},
    setSinks: async () => {},
    ttsTap: createPcmTap(),
    meter: () => null,
    resume: async () => {},
    suspend: async () => {},
    // There is no context to lose.
    onReset: () => () => {},
    close: async () => {},
  };

  return {
    graph,
    played() {
      const clips: PlayedClip[] = [];
      for (const [clip, feed] of kept) {
        const length = clip.done ? clip.pcm.length : heard(clip);
        if (length > 0) clips.push({ feed, atMs: clip.start * 1000, pcm: clip.pcm.subarray(0, length) });
      }
      return clips;
    },
    clear: () => kept.clear(),
  };
}
