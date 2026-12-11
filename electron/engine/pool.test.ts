import { describe, expect, it, vi } from 'vitest';
import { ledgerClaim, ledgerOther, ledgerReset } from './accel/ledger';
import { ModelPool, entryKey, requestKey, type Loaded } from './pool';
import type { Plan } from './planner';

const plan = (artifact: string, device = 'cpu') => ({ artifact, device }) as unknown as Plan;

/** A promise chain of the same shape as server.ts `exclusive`. */
function chain() {
  let tail: Promise<void> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.then(() => {}, () => {});
    return run;
  };
}

function fake() {
  const backend = { unload: vi.fn(async () => {}) };
  return { backend, resolved: {} } as Loaded<typeof backend>;
}

describe('ModelPool', () => {
  it('acquire twice with the same first plan loads once and counts two refs', async () => {
    const pool = new ModelPool('asr', chain());
    const load = vi.fn(async () => fake());
    const a = await pool.acquire('m|cpu|', [plan('a')], load);
    const b = await pool.acquire('m2|cpu|', [plan('a')], load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(a.refs).toBe(2);
    expect(load).toHaveBeenCalledWith(entryKey('asr', plan('a')));
  });

  it('reuse by request key returns the entry without calling load', async () => {
    const pool = new ModelPool('asr', chain());
    const load = vi.fn(async () => fake());
    const a = await pool.acquire(requestKey('m', 'cpu', null), [plan('a')], load);
    const b = pool.reuse(requestKey('m', 'cpu', null));
    expect(b).toBe(a);
    expect(a.refs).toBe(2);
    expect(load).toHaveBeenCalledTimes(1);
    expect(pool.reuse('unknown')).toBeNull();
  });

  it('a different first-plan artifact loads a second entry', async () => {
    const pool = new ModelPool('asr', chain());
    const load = vi.fn(async () => fake());
    const a = await pool.acquire('r1', [plan('a')], load);
    const b = await pool.acquire('r2', [plan('b')], load);
    expect(a).not.toBe(b);
    expect(load).toHaveBeenCalledTimes(2);
    expect(pool.entries()).toHaveLength(2);
  });

  it('release to zero unloads once and releases the ledger key', async () => {
    ledgerReset();
    const pool = new ModelPool('asr', chain());
    const e = await pool.acquire('r1', [plan('a')], async (key) => {
      ledgerClaim(key, 100);
      return fake();
    });
    expect(ledgerOther('tts')).toBe(100);
    await pool.release(e);
    expect(e.backend.unload).toHaveBeenCalledTimes(1);
    expect(ledgerOther('tts')).toBe(0);
    expect(pool.entries()).toHaveLength(0);
    expect(pool.reuse('r1')).toBeNull();
  });

  it('a throwing unload still releases the ledger key and rejects release', async () => {
    ledgerReset();
    const pool = new ModelPool('asr', chain());
    const e = await pool.acquire('r1', [plan('a')], async (key) => {
      ledgerClaim(key, 100);
      const l = fake();
      l.backend.unload.mockRejectedValueOnce(new Error('unload failed'));
      return l;
    });
    await expect(pool.release(e)).rejects.toThrow('unload failed');
    expect(ledgerOther('tts')).toBe(0);
    expect(pool.entries()).toHaveLength(0);
  });

  it('a second release of an entry already at zero refs is ignored: the queued unload still runs', async () => {
    const pool = new ModelPool('asr', chain());
    const e = await pool.acquire('r1', [plan('a')], async () => fake());
    const first = pool.release(e);
    const second = pool.release(e);                                // a double release, before the queued unload runs
    await Promise.all([first, second]);
    expect(e.refs).toBe(0);
    expect(e.backend.unload).toHaveBeenCalledTimes(1);
    expect(pool.entries()).toHaveLength(0);
    await pool.release(e);                                         // and once it is gone
    expect(e.refs).toBe(0);
    expect(e.backend.unload).toHaveBeenCalledTimes(1);
  });

  it('release with refs remaining does not unload', async () => {
    const pool = new ModelPool('asr', chain());
    const load = async () => fake();
    const e = await pool.acquire('r1', [plan('a')], load);
    await pool.acquire('r2', [plan('a')], load);
    await pool.release(e);
    expect(e.refs).toBe(1);
    expect(e.backend.unload).not.toHaveBeenCalled();
  });

  it('an acquire between release-to-zero and its queued unload keeps the entry', async () => {
    const pool = new ModelPool('asr', chain());
    const load = vi.fn(async () => fake());
    const e = await pool.acquire('r1', [plan('a')], load);
    const released = pool.release(e);
    const again = await pool.acquire('r1', [plan('a')], load);
    await released;
    expect(again).toBe(e);
    expect(e.backend.unload).not.toHaveBeenCalled();
    expect(e.refs).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(pool.entries()).toEqual([e]);
  });

  it('a failed load leaves no entry and the next acquire loads again', async () => {
    const pool = new ModelPool('asr', chain());
    const load = vi.fn<(key: string) => Promise<Loaded<{ unload(): Promise<void> }>>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockImplementation(async () => fake());
    await expect(pool.acquire('r1', [plan('a')], load)).rejects.toThrow('boom');
    expect(pool.entries()).toHaveLength(0);
    const e = await pool.acquire('r1', [plan('a')], load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(e.refs).toBe(1);
  });

  it('lane runs calls one at a time in arrival order, and a rejected call does not stop the next', async () => {
    const pool = new ModelPool('asr', chain());
    const e = await pool.acquire('r1', [plan('a')], async () => fake());
    const order: string[] = [];
    let release1!: () => void;
    const first = e.lane(async () => {
      order.push('1 start');
      await new Promise<void>((r) => (release1 = r));
      order.push('1 end');
    });
    const second = e.lane(async () => {
      order.push('2');
      throw new Error('bad');
    });
    const third = e.lane(async () => {
      order.push('3');
      return 'ok';
    });
    await Promise.resolve();
    expect(order).toEqual(['1 start']);
    release1();
    await first;
    await expect(second).rejects.toThrow('bad');
    await expect(third).resolves.toBe('ok');
    expect(order).toEqual(['1 start', '1 end', '2', '3']);
  });
});
