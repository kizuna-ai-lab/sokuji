import { describe, it, expect, vi } from 'vitest';
import { SAMPLE_RATE } from '../contract/adapter';
import { ClipQueue, LEAD_S, type AudioTimeline } from './clipQueue';

const reportErrorSpy = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/report')>();
  return { ...actual, reportError: reportErrorSpy };
});

/** A timeline the test moves by hand; a clip ends once the clock passes its end, or when stopped. */
function fakeTimeline() {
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

/** `ms` milliseconds of pcm. */
const pcm = (ms: number) => new Int16Array((SAMPLE_RATE * ms) / 1000);

describe('ClipQueue', () => {
  it('plays clips back to back in the order they were enqueued, the first one lead ahead of the clock', () => {
    const { timeline, plays } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(200));
    queue.enqueue('b', pcm(100));
    expect(plays.map((p) => p.at)).toEqual([LEAD_S, LEAD_S + 0.2]);
    expect(queue.pending).toBe(2);
  });

  it('says which clip plays and how far into it, and null before it starts and once it has ended', () => {
    const { timeline, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(200));
    expect(queue.position()).toBeNull();
    advance(LEAD_S + 0.05);
    expect(queue.position()?.key).toBe('a');
    expect(queue.position()?.t).toBeCloseTo(50, 6);
    advance(0.2);
    expect(queue.position()).toBeNull();
    expect(queue.pending).toBe(0);
  });

  it("reports the clip's whole duration, on the audio clock, independent of pcm length", () => {
    const { timeline, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(200));
    advance(LEAD_S + 0.05);
    expect(queue.position()?.ms).toBeCloseTo(200, 6);
  });

  it('moves to the next clip at the boundary', () => {
    const { timeline, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(100));
    queue.enqueue('b', pcm(100));
    advance(LEAD_S + 0.15);
    expect(queue.position()?.key).toBe('b');
    expect(queue.position()?.t).toBeCloseTo(50, 6);
  });

  it('is null in a gap: a clip enqueued after the queue drained starts one lead ahead of the clock, not at the old tail', () => {
    const { timeline, plays, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(100));
    advance(1);
    expect(queue.position()).toBeNull();
    queue.enqueue('b', pcm(100));
    expect(plays[1].at).toBeCloseTo(1 + LEAD_S, 9);
  });

  it('tells subscribers when a clip is enqueued and when one ends', () => {
    const { timeline, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    const heard = vi.fn();
    const off = queue.subscribe(heard);
    queue.enqueue('a', pcm(100));
    expect(heard).toHaveBeenCalledTimes(1);
    advance(1);
    expect(heard).toHaveBeenCalledTimes(2);
    off();
    queue.enqueue('b', pcm(100));
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('clear stops every clip, drops them, tells subscribers once, and the next clip starts fresh', () => {
    const { timeline, plays, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(500));
    queue.enqueue('b', pcm(500));
    advance(LEAD_S + 0.1);
    const heard = vi.fn();
    queue.subscribe(heard);
    queue.clear();
    expect(plays.every((p) => p.stopped)).toBe(true);
    expect(queue.pending).toBe(0);
    expect(queue.position()).toBeNull();
    expect(heard).toHaveBeenCalledTimes(1);
    queue.enqueue('c', pcm(100));
    expect(plays[2].at).toBeCloseTo(LEAD_S + 0.1 + LEAD_S, 9);
  });

  it('ignores an empty clip', () => {
    const { timeline, plays } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', new Int16Array(0));
    expect(plays).toHaveLength(0);
    expect(queue.pending).toBe(0);
  });

  it('continues back to back while two render quanta are still buffered, and starts fresh once starved', () => {
    const { timeline, plays, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(100));
    expect(plays[0].at).toBeCloseTo(LEAD_S, 9);
    advance(0.12);
    queue.enqueue('b', pcm(100));
    expect(plays[1].at).toBeCloseTo(LEAD_S + 0.1, 9);
    advance(0.125); // now 0.245; b ends at 0.25 — less than STARVED_S left
    queue.enqueue('c', pcm(100));
    expect(plays[2].at).toBeCloseTo(0.245 + LEAD_S, 9);
  });

  it('a timeline that throws leaves no clip behind', () => {
    let calls = 0;
    const ats: number[] = [];
    const timeline: AudioTimeline = {
      now: () => 0,
      play: (_pcm, at) => {
        calls += 1;
        ats.push(at);
        if (calls === 1) throw new Error('sink gone');
        return () => {};
      },
    };
    const queue = new ClipQueue(timeline);
    expect(() => queue.enqueue('a', pcm(100))).toThrow();
    expect(queue.pending).toBe(0);
    queue.enqueue('b', pcm(100));
    expect(queue.pending).toBe(1);
    expect(ats[1]).toBeCloseTo(LEAD_S, 9);
  });

  it('a clip the timeline ends at once is not kept', () => {
    const timeline: AudioTimeline = {
      now: () => 0,
      play: (_pcm, _at, onEnded) => {
        onEnded();
        return () => {};
      },
    };
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(100));
    expect(queue.pending).toBe(0);
  });

  it('a subscriber that throws is reported and does not keep the next from hearing', () => {
    const { timeline } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    reportErrorSpy.mockClear();
    queue.subscribe(() => { throw new Error('buggy karaoke'); });
    const heard = vi.fn();
    queue.subscribe(heard);
    queue.enqueue('a', pcm(100));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(reportErrorSpy).toHaveBeenCalledTimes(1);
  });

  it("an early onended does not blank the position: the next clip is found from its own end, not the lagging clock", () => {
    const { timeline, plays, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(100));
    queue.enqueue('b', pcm(100));
    advance(LEAD_S + 0.099); // one render quantum short of 'a's scheduled end
    // Chromium can fire a clip's onended while ctx.currentTime is still short
    // of its scheduled end; 'a' is gone from the queue before the clock says so.
    plays[0].onEnded();
    expect(queue.position()?.key).toBe('b');
    expect(queue.position()?.t).toBeCloseTo(0, 1);
  });

  it('clear() resets the clamp: a later clip is judged against the real clock, not a stale ended time', () => {
    const { timeline, plays, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(100));
    advance(LEAD_S + 0.099);
    plays[0].onEnded(); // early onended: the clamp jumps to 'a's scheduled end
    queue.clear();
    // A timeline reset (a rebuilt AudioContext) can read an earlier `now`
    // than the stale clamp; simulate that by winding the clock back.
    advance(-(LEAD_S + 0.099));
    queue.enqueue('b', pcm(200));
    // 'b' has not started yet on the real (reset) clock: a leftover clamp
    // from before the reset must not report it as already playing.
    expect(queue.position()).toBeNull();
  });

  it('a clip stopped by clear() does not move the clamp: only a natural end proves the clock has passed', () => {
    const { timeline, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    queue.enqueue('a', pcm(1000)); // ends far in the future
    advance(LEAD_S + 0.05); // well before 'a' would naturally end
    queue.clear(); // stops 'a' early
    queue.enqueue('b', pcm(100));
    // If clearing had advanced the clamp to 'a's scheduled end, 'b' would be
    // misreported as already playing.
    expect(queue.position()).toBeNull();
  });

  it('counts every clear(), even one on an idle queue, and tells subscribers each time', () => {
    const { timeline } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    expect(queue.clears).toBe(0);
    const heard = vi.fn();
    queue.subscribe(heard);
    queue.clear();
    expect(queue.clears).toBe(1);
    expect(heard).toHaveBeenCalledTimes(1);
    queue.enqueue('a', pcm(100));
    queue.clear();
    expect(queue.clears).toBe(2);
    expect(heard).toHaveBeenCalledTimes(3);
  });

  describe('ahead() and the scheduled span', () => {
    it('is 0 idle, tail minus now while scheduled, and 0 after clear()', () => {
      const { timeline, advance } = fakeTimeline();
      const queue = new ClipQueue(timeline);
      expect(queue.ahead()).toBe(0);
      queue.enqueue('a', pcm(200));
      expect(queue.ahead()).toBeCloseTo(LEAD_S + 0.2, 6);
      advance(0.1);
      expect(queue.ahead()).toBeCloseTo(LEAD_S + 0.1, 6);
      queue.clear();
      expect(queue.ahead()).toBe(0);
    });

    it('is 0 once everything has played out', () => {
      const { timeline, advance } = fakeTimeline();
      const queue = new ClipQueue(timeline);
      queue.enqueue('a', pcm(100));
      advance(1);
      expect(queue.ahead()).toBe(0);
    });

    it('returns the scheduled span from enqueue, and null for empty pcm or a clip that ended inside play()', () => {
      const { timeline } = fakeTimeline();
      const queue = new ClipQueue(timeline);
      const first = queue.enqueue('a', pcm(200));
      expect(first?.at).toBeCloseTo(LEAD_S, 6);
      expect(first?.end).toBeCloseTo(LEAD_S + 0.2, 6);
      expect(queue.enqueue('b', pcm(100))?.at).toBeCloseTo(LEAD_S + 0.2, 6);
      expect(queue.enqueue('c', new Int16Array(0))).toBeNull();
      const instant = new ClipQueue({ now: () => 0, play: (_pcm, _at, onEnded) => { onEnded(); return () => {}; } });
      expect(instant.enqueue('x', pcm(100))).toBeNull();
    });
  });

  it('says how each clip ended, in order: played out, cut partway, or never begun', () => {
    const { timeline, advance } = fakeTimeline();
    const queue = new ClipQueue(timeline);
    const ends: string[] = [];
    queue.onEnd((key, how) => { ends.push(`${key} ${how}`); });
    for (const key of ['a', 'b', 'c']) queue.enqueue(key, pcm(200));
    advance(LEAD_S + 0.3);
    queue.clear();
    expect(ends).toEqual(['a played', 'b cut', 'c dropped']);
    // Judged on the clock they were scheduled on, when that is not the timeline's any more.
    const start = queue.enqueue('d', pcm(200))!.at;
    queue.enqueue('e', pcm(200));
    queue.clear(start + 0.1);
    queue.enqueue('f', pcm(200));
    queue.clear(start - 0.01);
    expect(ends.slice(3)).toEqual(['d cut', 'e dropped', 'f dropped']);
  });
});
