// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { seamRatios, seamsJson } from './seamMetric';

const RATE = 24000;
const sine = (n: number, from = 0): Float32Array =>
  Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * (i + from)) / RATE));

describe('seamRatios', () => {
  it('a sine split at three joins is as smooth at the joins as anywhere', () => {
    const x = sine(RATE);
    const ratios = seamRatios(x, [4000, 9000, 15000], RATE);
    expect(ratios).toHaveLength(3);
    for (const r of ratios) expect(r).toBeLessThan(1.5);
  });

  it('a 0.5 step at one join stands out', () => {
    const x = sine(RATE);
    for (let i = 9000; i < x.length; i++) x[i] += 0.5;
    const [a, b, c] = seamRatios(x, [4000, 9000, 15000], RATE);
    expect(b).toBeGreaterThan(10);
    expect(a).toBeLessThan(1.5);
    expect(c).toBeLessThan(1.5);
  });

  it('skips joins outside the signal and handles a flat window', () => {
    const x = new Float32Array(100);
    expect(seamRatios(x, [0, 100, 150, -3], RATE)).toEqual([]);
    x.fill(0.1, 50);
    expect(seamRatios(x, [50], RATE)).toEqual([Infinity]);
    expect(seamRatios(x, [70], RATE)).toEqual([0]);
  });
});

describe('seamsJson', () => {
  it('keeps an unbounded ratio apart from missing data, and finite figures as numbers', () => {
    const text = seamsJson({ 'card@q8_0/cpu': { native: { max: Infinity, median: 0 }, perChunk: { max: 2.5, median: 1 }, stateful: { max: -Infinity, median: NaN } } });
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({
      'card@q8_0/cpu': { native: { max: 'Infinity', median: 0 }, perChunk: { max: 2.5, median: 1 }, stateful: { max: '-Infinity', median: 'NaN' } },
    });
  });
});
