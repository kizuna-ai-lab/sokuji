// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withDeadline, withProgressDeadline } from './deadline';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('withDeadline', () => {
  it('resolves untouched before the deadline', async () => {
    const onStuck = vi.fn();
    const p = withDeadline(new Promise<number>((r) => setTimeout(() => r(7), 100)), 1000, 'asr_run', onStuck);
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toBe(7);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onStuck).not.toHaveBeenCalled();
  });

  it('rejects and calls onStuck once after the deadline', async () => {
    const onStuck = vi.fn();
    const p = withDeadline(new Promise<number>(() => {}), 2500, 'asr_run', onStuck);
    const caught = p.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await caught).toBe('asr_run did not finish within 2.5 s');
    expect(onStuck).toHaveBeenCalledTimes(1);
    expect(onStuck).toHaveBeenCalledWith('asr_run');
  });

  it('rejects even when the stuck handler throws, and that throw goes no further', async () => {
    const onStuck = vi.fn(() => { throw new Error('the host port is gone'); });
    const p = withDeadline(new Promise<number>(() => {}), 1000, 'asr_run', onStuck);
    const caught = p.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await caught).toBe('asr_run did not finish within 1 s');
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('a late settle after the deadline is ignored', async () => {
    const onStuck = vi.fn();
    let late!: (n: number) => void;
    const p = withDeadline(new Promise<number>((r) => { late = r; }), 1000, 'job', onStuck);
    const caught = p.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(1000);
    await caught;
    late(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });
});

describe('withProgressDeadline', () => {
  /** Touches every `everyMs` until `untilMs`, advancing the fake clock. */
  const touchEvery = async (touch: () => void, everyMs: number, untilMs: number) => {
    for (let t = everyMs; t <= untilMs; t += everyMs) {
      await vi.advanceTimersByTimeAsync(everyMs);
      touch();
    }
  };

  it('touched within the idle limit, it never fires, however long the call runs', async () => {
    const onStuck = vi.fn();
    let finish!: (n: number) => void;
    const g = withProgressDeadline(new Promise<number>((r) => { finish = r; }), 1000, 60_000, 'tts_synth', onStuck);
    await touchEvery(g.touch, 800, 8000);                     // 8 s: eight times the idle limit
    finish(3);
    await expect(g.promise).resolves.toBe(3);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onStuck).not.toHaveBeenCalled();
  });

  it('idle past the limit, it rejects and reports stuck once', async () => {
    const onStuck = vi.fn();
    const g = withProgressDeadline(new Promise<number>(() => {}), 1000, 60_000, 'tts_synth', onStuck);
    const caught = g.promise.catch((e: Error) => e.message);
    await touchEvery(g.touch, 500, 2000);                     // progress until 2 s, then silence
    await vi.advanceTimersByTimeAsync(999);
    expect(onStuck).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await caught).toBe('tts_synth delivered nothing for 1 s');
    g.touch();                                                // a late chunk changes nothing
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onStuck).toHaveBeenCalledTimes(1);
    expect(onStuck).toHaveBeenCalledWith('tts_synth');
  });

  it('never touched, it fires at the idle limit', async () => {
    const onStuck = vi.fn();
    const g = withProgressDeadline(new Promise<number>(() => {}), 2500, 60_000, 'tts_synth', onStuck);
    const caught = g.promise.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await caught).toBe('tts_synth delivered nothing for 2.5 s');
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('at the overall cap it fires even while still touched, once', async () => {
    const onStuck = vi.fn();
    const g = withProgressDeadline(new Promise<number>(() => {}), 1000, 3000, 'tts_synth', onStuck);
    const caught = g.promise.catch((e: Error) => e.message);
    await touchEvery(g.touch, 500, 2500);
    expect(onStuck).not.toHaveBeenCalled();
    await touchEvery(g.touch, 500, 500);                      // 3 s: the cap
    expect(await caught).toBe('tts_synth did not finish within 3 s');
    await touchEvery(g.touch, 500, 5000);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['idle', 1000, 'tts_synth delivered nothing for 1 s'],
    ['the cap', 3000, 'tts_synth did not finish within 3 s'],
  ] as const)('rejects at %s even when the stuck handler throws, and that throw goes no further', async (_at, ms, message) => {
    const onStuck = vi.fn(() => { throw new Error('the host port is gone'); });
    const g = withProgressDeadline(new Promise<number>(() => {}), 1000, 3000, 'tts_synth', onStuck);
    const caught = g.promise.catch((e: Error) => e.message);
    if (ms === 3000) await touchEvery(g.touch, 500, 2500);    // kept alive until the cap
    await vi.advanceTimersByTimeAsync(ms === 3000 ? 500 : ms);
    expect(await caught).toBe(message);
    expect(onStuck).toHaveBeenCalledTimes(1);
  });

  it('a failure passes through, and nothing fires after it', async () => {
    const onStuck = vi.fn();
    let fail!: (e: Error) => void;
    const g = withProgressDeadline(new Promise<number>((_r, j) => { fail = j; }), 1000, 3000, 'tts_synth', onStuck);
    const caught = g.promise.catch((e: Error) => e.message);
    fail(new Error('decoder blew up'));
    expect(await caught).toBe('decoder blew up');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onStuck).not.toHaveBeenCalled();
  });
});
