// @vitest-environment node
/** The engine's chunk coalescer (streaming design §5.5): the first chunk at once, then blocks of at least 250 ms. */
import { describe, expect, it } from 'vitest';
import { COALESCE_S, Coalescer } from './coalesce';

/** `n` int16 LE samples, as bytes; sample i carries the value `start + i` so joins can be checked. */
const pcm = (n: number, start = 0) => {
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = (start + i) % 30000;
  return new Uint8Array(s.buffer);
};
const samples = (blocks: Uint8Array[]) => blocks.map((b) => b.length / 2);

describe('Coalescer', () => {
  it('holds 250 ms at 24 kHz by default', () => {
    expect(COALESCE_S).toBe(0.25);
    const c = new Coalescer();
    c.push(pcm(1));
    expect(samples(c.push(pcm(5999)))).toEqual([]);
    expect(samples(c.push(pcm(1)))).toEqual([6000]);
  });

  it('sends the first chunk at once, then one block per 6000 samples held', () => {
    const c = new Coalescer(6000);
    expect(samples(c.push(pcm(2000)))).toEqual([2000]);
    expect(samples(c.push(pcm(2000, 2000)))).toEqual([]);
    expect(samples(c.push(pcm(2000, 4000)))).toEqual([]);
    const block = c.push(pcm(2000, 6000));
    expect(samples(block)).toEqual([6000]);
    // The held chunks are joined in order.
    expect(Array.from(new Int16Array(block[0].buffer, block[0].byteOffset, 6000)).slice(1998, 2002)).toEqual([3998, 3999, 4000, 4001]);
  });

  it('a chunk past the first that already fills a block goes whole', () => {
    const c = new Coalescer(6000);
    c.push(pcm(100));
    expect(samples(c.push(pcm(10000)))).toEqual([10000]);
  });

  it('an empty push sends nothing and does not count as the first', () => {
    const c = new Coalescer(6000);
    expect(c.push(new Uint8Array(0))).toEqual([]);
    expect(samples(c.push(pcm(500)))).toEqual([500]);
  });

  it('flush returns what is held, or null when nothing is', () => {
    const c = new Coalescer(6000);
    expect(c.flush()).toBeNull();
    c.push(pcm(100));
    expect(c.flush()).toBeNull();                        // the first went at once
    c.push(pcm(2500));
    c.push(pcm(1500));
    expect(samples([c.flush()!])).toEqual([4000]);
    expect(c.flush()).toBeNull();
  });
});
