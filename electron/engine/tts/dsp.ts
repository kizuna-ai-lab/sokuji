/**
 * The TTS output conversion (tts_engine._to_int16_24k_mono): any family's audio → 24 kHz mono int16 little-endian.
 * Channels are averaged in float32 as numpy's mean does, the rate is converted by the addon's resampler (speexdsp,
 * standing in for soxr), then the samples are clipped to [-1, 1] and scaled by 32767, truncating toward zero as
 * numpy's astype(int16) does.
 */
import * as native from '../native';

export const TARGET_RATE = 24000;

/** A resampler that keeps its state across one stream's chunks (the addon's Resampler). */
export interface StreamResampler { process(pcm: Float32Array): Float32Array; flush(): Float32Array }

/** The resamplers, replaceable in tests (the addon's own are speexdsp). */
const DEFAULTS = {
  resample: (pcm: Float32Array, channels: number, fromRate: number, toRate: number): Float32Array => native.module().resample(pcm, channels, fromRate, toRate),
  resampler: (channels: number, fromRate: number, toRate: number): StreamResampler => new (native.module().Resampler)(channels, fromRate, toRate),
};
export const dspSeams = { ...DEFAULTS };
export function restoreDspSeams(): void {
  Object.assign(dspSeams, DEFAULTS);
}

/** Averages interleaved frames to one channel, each step in float32. */
export function downmix(pcm: Float32Array, channels: number): Float32Array {
  if (channels <= 1) return pcm;
  const frames = Math.floor(pcm.length / channels);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = pcm[f * channels];
    for (let c = 1; c < channels; c++) sum = Math.fround(sum + pcm[f * channels + c]);
    out[f] = Math.fround(sum / channels);
  }
  return out;
}

/** Clips to [-1, 1] and scales by 32767, truncating toward zero as numpy's astype(int16) does: int16 LE bytes. */
export function toInt16Bytes(x: Float32Array): Uint8Array {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.min(1, Math.max(-1, x[i]));
    out[i] = Math.trunc(Math.fround(v * 32767));
  }
  return new Uint8Array(out.buffer);
}

export function toInt16_24kMono(pcm: Float32Array, channels: number, srcRate: number): Uint8Array {
  let x = downmix(pcm, channels);
  if (srcRate !== TARGET_RATE && x.length > 0) x = dspSeams.resample(x, 1, srcRate, TARGET_RATE);
  return toInt16Bytes(x);
}

/** The level every voice clip reaches the library at (RMS, dBFS), and the peak it may not pass on the way (dBFS). */
export const CLIP_RMS_DBFS = -20;
export const CLIP_PEAK_DBFS = -1;

/**
 * A voice clip at a speaking level (task #215): scaled so its RMS is CLIP_RMS_DBFS, or, where that would put its peak above
 * CLIP_PEAK_DBFS, so its peak is CLIP_PEAK_DBFS. Neither the app, the library nor audio.cpp levels a clip otherwise, and
 * Qwen3-TTS cloning from a quiet one (-62 dBFS) wrote silence instead of its end token and then babbled: 24 % of sentences,
 * 1.2 % with the same clip at -20 dBFS. A silent clip (RMS 0), or one whose RMS is not finite (a NaN or infinite sample),
 * is returned as it is. The input is never changed.
 */
export function levelVoiceClip(pcm: Float32Array): Float32Array {
  let sum = 0;
  let max = 0;
  for (const v of pcm) {
    sum += v * v;
    max = Math.max(max, Math.abs(v));
  }
  const rms = Math.sqrt(sum / pcm.length);                            // an empty clip: NaN
  if (!(rms > 0) || !Number.isFinite(rms)) return pcm;
  const gain = Math.min(10 ** (CLIP_RMS_DBFS / 20) / rms, 10 ** (CLIP_PEAK_DBFS / 20) / max);
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * gain;
  return out;
}

function concat(parts: readonly Float32Array[]): Float32Array {
  if (parts.length === 1) return parts[0];
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * One sentence's chunks → 24 kHz mono int16 LE (streaming design §5.5): each chunk is downmixed, then fed to ONE
 * resampler kept for the stream, so the pieces convert as the whole would, with no zero-padded edge at each join.
 * A 24 kHz chunk needs none; a chunk at a new rate flushes the old resampler's tail first and starts a new one.
 */
export class StreamConverter {
  private resampler: StreamResampler | null = null;
  private rate = 0;

  push(pcm: Float32Array, channels: number, rate: number): Uint8Array {
    const parts: Float32Array[] = [];
    if (rate !== this.rate) {
      if (this.resampler) parts.push(this.resampler.flush());
      this.resampler = rate === TARGET_RATE ? null : dspSeams.resampler(1, rate, TARGET_RATE);
      this.rate = rate;
    }
    const mono = downmix(pcm, channels);
    parts.push(this.resampler ? this.resampler.process(mono) : mono);
    return toInt16Bytes(concat(parts));
  }

  /** The resampler's tail; the stream ends here. */
  flush(): Uint8Array {
    const tail = this.resampler ? this.resampler.flush() : new Float32Array(0);
    this.resampler = null;
    this.rate = 0;
    return toInt16Bytes(tail);
  }
}
