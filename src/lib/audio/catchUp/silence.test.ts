import { describe, it, expect } from 'vitest';
import { SilenceTrimmer } from './silence';

const RATE = 24000;
const ms = (n: number) => Math.round((n * RATE) / 1000);
const FADE = ms(5);

function tone(durMs: number): Int16Array {
  const out = new Int16Array(ms(durMs));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(0.2 * 32767 * Math.sin((2 * Math.PI * 200 * i) / RATE));
  return out;
}
function silence(durMs: number): Int16Array {
  return new Int16Array(ms(durMs));
}
/** Silence with -50 dBFS noise (amplitude 0.00316 FS peak-to-RMS ~ -50 dBFS). */
function noise(durMs: number): Int16Array {
  const out = new Int16Array(ms(durMs));
  let s = 12345;
  const amp = Math.pow(10, -50 / 20) * 32767 * Math.SQRT2;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    out[i] = Math.round(Math.sin(s) * amp);
  }
  return out;
}
function cat(...parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const lenMs = (p: Int16Array) => Math.round((p.length * 1000) / RATE);
function maxStep(p: Int16Array): number {
  let m = 0;
  for (let i = 1; i < p.length; i++) m = Math.max(m, Math.abs(p[i] - p[i - 1]));
  return m;
}

describe('SilenceTrimmer', () => {
  it.each([['digital silence', silence], ['-50 dBFS noise', noise]])('leading run, %s', (_n, quiet) => {
    const voiced = tone(200);
    const clip = cat(quiet(600), voiced);
    expect(lenMs(new SilenceTrimmer().trim(clip, true).pcm)).toBe(150 + 200);
    expect(lenMs(new SilenceTrimmer().trim(clip, false).pcm)).toBe(350 + 200);
  });

  it('leading run keeps PAUSE_KEEP_MS minus what the previous clip carried', () => {
    const t = new SilenceTrimmer();
    for (let i = 0; i < 3; i++) t.trim(silence(100), i === 0); // 300 ms kept in total
    const out = t.trim(cat(silence(600), tone(200)), false);
    expect(lenMs(out.pcm)).toBe(50 + 200);
  });

  it('leading run is empty when the carry already fills the pause', () => {
    const t = new SilenceTrimmer();
    t.trim(cat(tone(100), silence(400)), true); // carried 150
    t.trim(silence(100), false); // carried 250
    t.trim(silence(100), false); // carried 350
    const voiced = tone(200);
    const out = t.trim(cat(silence(600), voiced), false);
    expect(out.pcm.length).toBe(voiced.length);
    expect(Array.from(out.pcm.subarray(FADE))).toEqual(Array.from(voiced.subarray(FADE)));
    expect(out.pcm[0]).toBe(0); // fade-in from sample 0
  });

  it('caps an inner pause at 350 ms and leaves a 300 ms pause alone', () => {
    const a = tone(200);
    const long = cat(a, silence(900), a);
    expect(lenMs(new SilenceTrimmer().trim(long, true).pcm)).toBe(200 + 350 + 200);
    const short = cat(a, silence(300), a);
    const out = new SilenceTrimmer().trim(short, true);
    expect(out.pcm).toBe(short);
    expect(out.removedS).toBe(0);
  });

  it('caps a trailing run at 150 ms and carries it into the next clip', () => {
    const t = new SilenceTrimmer();
    const out = t.trim(cat(tone(200), silence(400)), true);
    expect(lenMs(out.pcm)).toBe(200 + 150);
    expect(out.removedS).toBeCloseTo(0.25, 5);
    const next = t.trim(cat(silence(600), tone(200)), false);
    expect(lenMs(next.pcm)).toBe(200 + 200); // 350 - 150 carried
  });

  it('caps a pause split over five all-silent chunks plus a carried tail at 350 ms', () => {
    const t = new SilenceTrimmer();
    let total = lenMs(t.trim(cat(tone(200), silence(400)), true).pcm) - 200; // 150 carried
    for (let i = 0; i < 5; i++) total += lenMs(t.trim(silence(100), false).pcm);
    expect(total).toBe(350);
  });

  it('an idle voice ignores the carry', () => {
    const t = new SilenceTrimmer();
    t.trim(cat(tone(200), silence(400)), true);
    expect(lenMs(t.trim(cat(silence(600), tone(200)), true).pcm)).toBe(150 + 200);
  });

  it('reset clears the carry', () => {
    const t = new SilenceTrimmer();
    t.trim(cat(tone(200), silence(400)), true);
    t.reset();
    expect(lenMs(t.trim(cat(silence(600), tone(200)), false).pcm)).toBe(350 + 200);
  });

  it('keeps voiced samples bit-identical and adds no jump at a cut', () => {
    const a = tone(300);
    const clip = cat(silence(600), a, noise(900), a, noise(400));
    const out = new SilenceTrimmer().trim(clip, true).pcm;
    expect(out.length).toBeLessThan(clip.length);
    expect(maxStep(out)).toBeLessThanOrEqual(maxStep(clip));
    // First voiced block starts after 150 ms of kept lead, second 350 ms of pause later.
    const first = ms(150);
    expect(Array.from(out.subarray(first + FADE, first + a.length))).toEqual(Array.from(a.subarray(FADE)));
    const second = first + a.length + ms(350);
    expect(Array.from(out.subarray(second, second + a.length))).toEqual(Array.from(a));
  });

  it('returns the same object and 0 removed when nothing is cut', () => {
    const clip = cat(tone(200), silence(100), tone(200));
    const out = new SilenceTrimmer().trim(clip, true);
    expect(out.pcm).toBe(clip);
    expect(out.removedS).toBe(0);
  });

  it('judges a last partial frame on its own samples', () => {
    const clip = cat(silence(600), tone(200), new Int16Array(3).fill(20000));
    const out = new SilenceTrimmer().trim(clip, true).pcm;
    expect(out.subarray(out.length - 3)).toEqual(new Int16Array(3).fill(20000));
  });
});
