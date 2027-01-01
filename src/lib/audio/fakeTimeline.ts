import { SAMPLE_RATE } from '../contract/adapter';
import type { AudioTimeline } from './clipQueue';

/** A timeline the test moves by hand; a clip ends once the clock passes its end, or when stopped. Test support only: nothing in the app imports it. */
export function fakeTimeline() {
  let now = 0;
  const plays: Array<{ pcm: Int16Array; at: number; onEnded: () => void; stopped: boolean; done: boolean }> = [];
  const timeline: AudioTimeline = {
    now: () => now,
    play(pcm, at, onEnded) {
      const play = { pcm, at, onEnded, stopped: false, done: false };
      plays.push(play);
      return () => {
        play.stopped = true;
        if (!play.done) {
          play.done = true;
          play.onEnded();
        }
      };
    },
  };
  const advance = (seconds: number) => {
    now += seconds;
    for (const play of plays) {
      if (!play.done && play.at + play.pcm.length / SAMPLE_RATE <= now) {
        play.done = true;
        play.onEnded();
      }
    }
  };
  return { timeline, plays, advance };
}
