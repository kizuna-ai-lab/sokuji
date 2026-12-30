/**
 * MOSS's audio as the app plays it: s16le at a multiple of 24 kHz, one or more channels interleaved, in network chunks
 * cut anywhere, brought to 24 kHz mono. The half sample and the filter's past are kept from one chunk to the next, so a
 * cut is not heard.
 */
import { SAMPLE_RATE } from '../../lib/contract/adapter';

/** Filter taps on each side of the centre, per step of decimation. */
const REACH = 12;

/** A windowed-sinc low-pass that leaves what 1/`factor` of the rate can hold, its gain 1. */
function lowPass(factor: number): Float64Array {
  const half = REACH * factor;
  const taps = new Float64Array(2 * half + 1);
  const cutoff = 0.92 / factor;
  let sum = 0;
  for (let i = 0; i < taps.length; i++) {
    const x = i - half;
    const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
    const window = 0.42 + 0.5 * Math.cos((Math.PI * x) / (half + 1)) + 0.08 * Math.cos((2 * Math.PI * x) / (half + 1));
    taps[i] = sinc * window;
    sum += taps[i];
  }
  return taps.map((t) => t / sum);
}

export class PcmTo24k {
  private readonly factor: number;
  private readonly taps: Float64Array;
  /** Bytes of a frame whose rest is in the next chunk. */
  private rest = new Uint8Array(0);
  /** Mono samples the filter still needs, the oldest first. */
  private past: Float64Array;
  /** Whether anything was heard: `end()` of nothing is nothing. */
  private heard = false;

  constructor(rate: number, private readonly channels: number) {
    const factor = rate / SAMPLE_RATE;
    if (!Number.isInteger(factor) || factor < 1 || factor > 8 || !Number.isInteger(channels) || channels < 1 || channels > 8) {
      throw new RangeError(`Audio at ${rate} Hz with ${channels} channels cannot be played`);
    }
    this.factor = factor;
    this.taps = lowPass(factor);
    // Silence before the first sample, so the filter's centre starts on it.
    this.past = new Float64Array(factor === 1 ? 0 : REACH * factor);
  }

  push(bytes: Uint8Array): Int16Array {
    const frame = 2 * this.channels;
    const all = new Uint8Array(this.rest.length + bytes.length);
    all.set(this.rest);
    all.set(bytes, this.rest.length);
    const frames = Math.floor(all.length / frame);
    this.rest = all.slice(frames * frame);
    if (frames === 0) return new Int16Array(0);
    this.heard = true;
    const view = new DataView(all.buffer, all.byteOffset, all.byteLength);
    const mono = new Float64Array(frames);
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < this.channels; c++) sum += view.getInt16(i * frame + 2 * c, true);
      mono[i] = sum / this.channels;
    }
    return this.filter(mono);
  }

  /** What the filter still holds: the last few hundredths of a millisecond. */
  end(): Int16Array {
    this.rest = new Uint8Array(0);
    if (!this.heard || this.factor === 1) return new Int16Array(0);
    return this.filter(new Float64Array(REACH * this.factor));
  }

  private filter(mono: Float64Array): Int16Array {
    if (this.factor === 1) return Int16Array.from(mono, Math.round);
    const { taps, factor } = this;
    const input = new Float64Array(this.past.length + mono.length);
    input.set(this.past);
    input.set(mono, this.past.length);
    const count = Math.max(0, Math.floor((input.length - taps.length) / factor) + 1);
    const out = new Int16Array(count);
    for (let k = 0; k < count; k++) {
      let sum = 0;
      for (let i = 0; i < taps.length; i++) sum += taps[i] * input[k * factor + i];
      out[k] = Math.max(-32768, Math.min(32767, Math.round(sum)));
    }
    this.past = input.slice(count * factor);
    return out;
  }
}
