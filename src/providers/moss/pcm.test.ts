import { describe, it, expect } from 'vitest';
import { PcmTo24k } from './pcm';

/** `seconds` of a tone at 48 kHz, interleaved; `gains` one per channel. */
function tone(hz: number, seconds: number, gains: number[] = [1, 1]): Uint8Array {
  const frames = Math.round(48000 * seconds);
  const view = new DataView(new ArrayBuffer(frames * 2 * gains.length));
  for (let i = 0; i < frames; i++) gains.forEach((g, c) => view.setInt16((i * gains.length + c) * 2, Math.round(g * 10000 * Math.sin((2 * Math.PI * hz * i) / 48000)), true));
  return new Uint8Array(view.buffer);
}
const join = (parts: Int16Array[]) => Int16Array.from(parts.flatMap((p) => [...p]));
function run(bytes: Uint8Array, cut: number, channels = 2): Int16Array {
  const pcm = new PcmTo24k(48000, channels);
  const out: Int16Array[] = [];
  for (let at = 0; at < bytes.length; at += cut) out.push(pcm.push(bytes.subarray(at, at + cut)));
  out.push(pcm.end());
  return join(out);
}
const rms = (x: Int16Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

describe("MOSS's audio at 24 kHz mono", () => {
  it('is half as many samples, one channel, at the same level', () => {
    const out = run(tone(440, 0.5), 4800);
    expect(Math.abs(out.length - 12000)).toBeLessThanOrEqual(1);
    expect(rms(out)).toBeGreaterThan(6900);
    expect(rms(out)).toBeLessThan(7200);
  });

  it('is the same whatever the chunks are cut at: inside a sample, inside a frame, or not at all', () => {
    const bytes = tone(440, 0.05, [1, 0.5]);
    const whole = run(bytes, bytes.length);
    for (const cut of [1, 3, 7, 1001]) expect(run(bytes, cut), String(cut)).toEqual(whole);
  });

  it('mixes the channels', () => {
    expect(rms(run(tone(440, 0.2, [1, -1]), 999))).toBeLessThan(1);
  });

  it('folds nothing back from above what 24 kHz can hold', () => {
    expect(rms(run(tone(16000, 0.2), 4096))).toBeLessThan(40);
  });

  it('passes 24 kHz mono through and refuses a rate it cannot bring there', () => {
    const pcm = new PcmTo24k(24000, 1);
    expect([...pcm.push(new Uint8Array([1, 0, 255, 255, 2]))]).toEqual([1, -1]);
    expect([...pcm.push(new Uint8Array([0]))]).toEqual([2]);
    expect(pcm.end()).toHaveLength(0);
    expect(() => new PcmTo24k(44100, 2)).toThrow(RangeError);
    expect(() => new PcmTo24k(NaN, 2)).toThrow(RangeError);
  });

  it('is nothing when nothing came', () => {
    expect(new PcmTo24k(48000, 2).end()).toHaveLength(0);
  });
});
