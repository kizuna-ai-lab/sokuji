import { describe, it, expect, vi } from 'vitest';
import { createSourceCore } from '../audio/capture/core';
import { SAMPLE_RATE } from '../contract/adapter';
import { createVirtualClock, type Clock } from '../contract/clock';
import { MAX_RECORDING_MS, liveSource, replaySource } from './recording';

const CHUNK = SAMPLE_RATE / 10;

/** Never zero, so that silence stands out. */
const ramp = (samples: number, from = 0) => Int16Array.from({ length: samples }, (_, i) => ((from + i) % 30_000) + 1);

const join = (chunks: readonly Int16Array[]) => {
  const out = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

const isSilent = (pcm: Int16Array) => pcm.every((s) => s === 0);

/** A virtual clock whose time can jump without its timers firing: a blocked main thread, or a clock set by the system. */
function jumpyClock(): Clock & { advance(ms: number): void; jump(ms: number): void; pending(): number } {
  const inner = createVirtualClock(1000);
  let skew = 0;
  return {
    now: () => inner.now() + skew,
    setTimeout: (fn, ms) => inner.setTimeout(fn, ms),
    advance: (ms) => inner.advance(ms),
    jump: (ms) => { skew += ms; },
    pending: () => inner.pending(),
  };
}

describe('replaySource', () => {
  it('chunks carry the whole recording in order, paced by the clock', () => {
    const clock = createVirtualClock(1000);
    const pcm = ramp(CHUNK * 2 + 700);
    const source = replaySource(pcm, clock);
    const got: { at: number; pcm: Int16Array }[] = [];
    // Nothing is lost while the run is still connecting: the replay waits for its listener.
    clock.advance(5000);
    expect(source.startedAt()).toBeNull();
    source.onPcm((chunk) => got.push({ at: clock.now(), pcm: chunk }));
    expect(got).toEqual([]);
    clock.advance(250);
    expect(got.map((g) => g.at)).toEqual([6000, 6100, 6200]);
    expect(source.startedAt()).toBe(6000);
    expect(got.every((g) => g.pcm.length === CHUNK)).toBe(true);
    const all = join(got.map((g) => g.pcm));
    expect(all.slice(0, pcm.length)).toEqual(pcm);
    expect(isSilent(all.slice(pcm.length))).toBe(true);
    expect(source.lateMs()).toBe(0);
  });

  it('a late timer catches up and reports lateness', () => {
    const clock = jumpyClock();
    const pcm = ramp(CHUNK * 20);
    const source = replaySource(pcm, clock);
    const got: Int16Array[] = [];
    source.onPcm((chunk) => got.push(chunk));
    clock.advance(0);
    expect(got).toHaveLength(1);
    clock.jump(900);
    clock.advance(100);
    expect(got).toHaveLength(11);
    expect(source.lateMs()).toBe(900);
    // Back on the grid, and the largest lateness stays.
    clock.advance(100);
    expect(got).toHaveLength(12);
    expect(source.lateMs()).toBe(900);
    clock.advance(800);
    expect(join(got)).toEqual(pcm);
  });

  it('goes on at the same pace when the clock is set back', () => {
    const clock = jumpyClock();
    const source = replaySource(ramp(CHUNK * 10), clock);
    const pcm = vi.fn();
    source.onPcm(pcm);
    clock.advance(100);
    clock.jump(-60_000);
    clock.advance(400);
    // Only the interval the jump fell in may be lost.
    expect(pcm.mock.calls.length).toBeGreaterThanOrEqual(5);
  });

  it('after the end it sends silence and says finished once', () => {
    const clock = createVirtualClock();
    const source = replaySource(ramp(CHUNK * 2), clock);
    const got: Int16Array[] = [];
    const finished = vi.fn(() => got.length);
    source.onFinished(finished);
    source.onPcm((chunk) => got.push(chunk));
    clock.advance(99);
    expect(finished).not.toHaveBeenCalled();
    clock.advance(401);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished).toHaveReturnedWith(2);
    expect(got).toHaveLength(6);
    expect(got.slice(2).every((c) => c.length === CHUNK && isSilent(c))).toBe(true);
    const late = vi.fn();
    source.onFinished(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('finish() does nothing: a replay ends itself', () => {
    const clock = createVirtualClock();
    const source = replaySource(ramp(CHUNK * 3), clock);
    const finished = vi.fn();
    const got: Int16Array[] = [];
    source.onFinished(finished);
    source.onPcm((chunk) => got.push(chunk));
    clock.advance(0);
    source.finish();
    expect(finished).not.toHaveBeenCalled();
    clock.advance(200);
    expect(join(got)).toEqual(ramp(CHUNK * 3));
  });

  it('hands out copies, so a listener that changes a chunk leaves the recording alone', () => {
    const clock = createVirtualClock();
    const pcm = ramp(CHUNK);
    replaySource(pcm, clock).onPcm((chunk) => chunk.fill(0));
    clock.advance(0);
    expect(pcm).toEqual(ramp(CHUNK));
  });

  it('stop() ends the timers', async () => {
    const clock = createVirtualClock();
    const source = replaySource(ramp(CHUNK * 5), clock);
    const pcm = vi.fn();
    source.onPcm(pcm);
    clock.advance(100);
    const stopping = source.stop();
    expect(clock.pending()).toBe(0);
    await stopping;
    clock.advance(1000);
    expect(pcm).toHaveBeenCalledTimes(2);
  });

  it('stop() from inside a chunk ends the timers, and a stopped replay never starts', async () => {
    const clock = createVirtualClock();
    const source = replaySource(ramp(CHUNK * 5), clock);
    const pcm = vi.fn(() => { void source.stop(); });
    source.onPcm(pcm);
    clock.advance(1000);
    expect(pcm).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
    source.onPcm(pcm);
    expect(clock.pending()).toBe(0);
  });
});

describe('liveSource', () => {
  function live(maxMs?: number) {
    const clock = createVirtualClock(1000);
    const release = vi.fn(async () => {});
    const mic = createSourceCore({ muted: () => false, release });
    const source = liveSource(mic, clock, maxMs === undefined ? undefined : { maxMs });
    return { clock, release, mic, source };
  }

  it('tees what the microphone gives', () => {
    const { clock, mic, source } = live();
    const got: Int16Array[] = [];
    // Before the run listens nothing is recorded.
    mic.deliver(ramp(CHUNK));
    expect(source.startedAt()).toBeNull();
    source.onPcm((chunk) => got.push(chunk.slice()));
    // A listener may change or hand away its chunk; the recording keeps its own.
    source.onPcm((chunk) => chunk.fill(0));
    clock.advance(40);
    mic.deliver(ramp(CHUNK));
    clock.advance(100);
    mic.deliver(ramp(300, CHUNK));
    expect(join(got)).toEqual(ramp(CHUNK + 300));
    expect(source.take()).toEqual(ramp(CHUNK + 300));
    expect(source.startedAt()).toBe(1040);
    expect(source.lateMs()).toBe(0);
  });

  it('finish() drops later sound and sends silence at the same pace', () => {
    const { clock, mic, source } = live();
    const got: { at: number; pcm: Int16Array }[] = [];
    const finished = vi.fn();
    source.onPcm((pcm) => got.push({ at: clock.now(), pcm }));
    source.onFinished(finished);
    // 50 ms chunks: the silence takes the source's own size, not the default.
    mic.deliver(ramp(1200));
    clock.advance(20);
    source.finish();
    source.finish();
    expect(finished).toHaveBeenCalledTimes(1);
    // What the source still gives is ignored, and does not add to the silence.
    mic.deliver(ramp(1200));
    clock.advance(130);
    mic.deliver(ramp(1200));
    expect(got.map((g) => g.at)).toEqual([1000, 1050, 1100, 1150]);
    expect(got.every((g) => g.pcm.length === 1200)).toBe(true);
    expect(got.slice(1).every((g) => isSilent(g.pcm))).toBe(true);
    expect(source.take()).toEqual(ramp(1200));
  });

  it('silence goes on when the inner source falls quiet, without making up for a quiet before finish()', () => {
    const { clock, mic, source } = live();
    const got: Int16Array[] = [];
    source.onPcm((chunk) => got.push(chunk));
    mic.deliver(ramp(CHUNK));
    clock.advance(60_000);
    source.finish();
    clock.advance(0);
    expect(got).toHaveLength(2);
    clock.advance(1000);
    expect(got).toHaveLength(12);
    expect(got.slice(1).every((c) => c.length === CHUNK && isSilent(c))).toBe(true);
  });

  it('sends silence in 100 ms chunks when no chunk ever came', () => {
    const { clock, source } = live();
    const got: Int16Array[] = [];
    source.onPcm((chunk) => got.push(chunk));
    source.finish();
    clock.advance(1000);
    expect(got).toHaveLength(11);
    expect(got.every((c) => c.length === CHUNK && isSilent(c))).toBe(true);
    expect(source.startedAt()).toBeNull();
  });

  it('silence starts within a chunk when the clock was set back before finish()', () => {
    const clock = jumpyClock();
    const mic = createSourceCore({ muted: () => false, release: async () => {} });
    const source = liveSource(mic, clock);
    const pcm = vi.fn();
    source.onPcm(pcm);
    mic.deliver(ramp(CHUNK));
    clock.jump(-60_000);
    source.finish();
    clock.advance(100);
    expect(pcm).toHaveBeenCalledTimes(2);
  });

  it('silence catches up after a late timer', () => {
    const clock = jumpyClock();
    const mic = createSourceCore({ muted: () => false, release: async () => {} });
    const source = liveSource(mic, clock);
    const pcm = vi.fn();
    source.onPcm(pcm);
    mic.deliver(ramp(CHUNK));
    source.finish();
    clock.jump(900);
    clock.advance(100);
    expect(pcm).toHaveBeenCalledTimes(11);
    expect(source.lateMs()).toBe(0);
  });

  it("no timer is left after stop() or the inner source's end, or started by a finish() after them", async () => {
    for (const over of ['stop', 'end'] as const) {
      for (const finishFirst of [true, false]) {
        const { clock, mic, source } = live();
        const pcm = vi.fn();
        source.onPcm(pcm);
        mic.deliver(ramp(CHUNK));
        if (finishFirst) {
          source.finish();
          expect(clock.pending()).toBe(1);
        }
        if (over === 'stop') await source.stop();
        else mic.end('unplugged');
        if (!finishFirst) source.finish();
        expect(clock.pending()).toBe(0);
        clock.advance(1000);
        expect(pcm).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('stops by itself at 300 s', () => {
    expect(MAX_RECORDING_MS).toBe(300_000);
    const { clock, mic, source } = live();
    const finished = vi.fn();
    let last: Int16Array = new Int16Array(0);
    source.onPcm((chunk) => { last = chunk; });
    source.onFinished(finished);
    // 70 ms chunks: the limit falls inside one.
    const size = 1680;
    const chunk = new Int16Array(size).fill(7);
    const limit = SAMPLE_RATE * 300;
    const whole = Math.floor(limit / size);
    for (let i = 0; i < whole; i++) mic.deliver(chunk);
    expect(finished).not.toHaveBeenCalled();
    mic.deliver(chunk);
    expect(finished).toHaveBeenCalledTimes(1);
    // The service hears exactly what the recording holds.
    const kept = limit - whole * size;
    expect(last).toHaveLength(size);
    expect(last.slice(0, kept).every((s) => s === 7)).toBe(true);
    expect(isSilent(last.slice(kept))).toBe(true);
    // No chunk of the source follows: the silence comes by itself, 70 ms on.
    clock.advance(70);
    expect(last).toHaveLength(size);
    expect(isSilent(last)).toBe(true);
    const pcm = source.take();
    expect(pcm).toHaveLength(limit);
    expect(pcm.every((s) => s === 7)).toBe(true);
  });

  it('finishes with the chunk that fills the limit exactly', () => {
    const { mic, source } = live(200);
    const finished = vi.fn();
    source.onPcm(() => {});
    source.onFinished(finished);
    mic.deliver(ramp(CHUNK));
    mic.deliver(ramp(CHUNK, CHUNK));
    expect(finished).toHaveBeenCalledTimes(1);
    expect(source.take()).toEqual(ramp(CHUNK * 2));
  });

  it("the inner source's end and degradation pass through", () => {
    const { mic, source } = live();
    const notice = { code: 'mic_fallback', message: 'Using another microphone.' };
    // Raised before anyone listened: held, as every source does.
    mic.degrade(notice);
    const degraded = vi.fn();
    const ended = vi.fn();
    source.onDegraded(degraded);
    source.onEnded(ended);
    expect(degraded).toHaveBeenCalledExactlyOnceWith(notice);
    source.onPcm(() => {});
    mic.deliver(ramp(CHUNK));
    mic.end('unplugged');
    expect(ended).toHaveBeenCalledExactlyOnceWith('unplugged');
    const late = vi.fn();
    source.onEnded(late);
    expect(late).toHaveBeenCalledExactlyOnceWith('unplugged');
    expect(source.take()).toEqual(ramp(CHUNK));
  });

  it('stop() stops the microphone at once and keeps what was recorded', async () => {
    const { mic, source, release } = live();
    const pcm = vi.fn();
    source.onPcm(pcm);
    mic.deliver(ramp(CHUNK));
    const stopping = source.stop();
    expect(release).toHaveBeenCalledTimes(1);
    await stopping;
    await source.stop();
    expect(release).toHaveBeenCalledTimes(1);
    mic.deliver(ramp(CHUNK));
    expect(pcm).toHaveBeenCalledTimes(1);
    expect(source.take()).toEqual(ramp(CHUNK));
  });
});
