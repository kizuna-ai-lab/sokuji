import { SAMPLE_RATE } from '../../lib/contract/adapter';

/**
 * A 440 Hz tone, `ms` long, at the contract's sample rate.
 * `from`: the samples of this tone already played, so consecutive chunks of
 * one stream join without a click (G3).
 * `silence`: a stretch of exact zeros, `[fromMs, toMs)` into the tone (a pause inside speech).
 */
export function synthPcm(ms: number, hz = 440, amplitude = 8000, from = 0, silence?: readonly [number, number]): Int16Array {
  const n = Math.round((SAMPLE_RATE * ms) / 1000);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * hz * (from + i)) / SAMPLE_RATE) * amplitude);
  }
  if (silence) out.fill(0, Math.round((SAMPLE_RATE * silence[0]) / 1000), Math.round((SAMPLE_RATE * silence[1]) / 1000));
  return out;
}

/** How long the fake "speaks" a text: 60 ms per character, at least 200 ms. */
export function msForText(text: string, msPerChar = 60): number {
  return Math.max(200, text.length * msPerChar);
}
