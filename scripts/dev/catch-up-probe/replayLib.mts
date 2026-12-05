/** The pure parts of replay.mts: chunking a recording, the lag and rate measures, the junction metric, wav i/o. */

/** One chunk the provider sent: arrival `at` in seconds from the first source sample. */
export interface RecordedClip { at: number; pcm: Int16Array }
export interface WireRecord { t: number; type: string; bytes?: number; rms?: number }
export interface Span { arrival: number; end: number }
export interface RateSpan { at: number; end: number; rate: number }

/** The adapters' noise-floor rule (`analyze.py`): chunks below this RMS are not played. */
export const SKIP_RMS = 0.002;

/** The recording's audio records cut from its wav by their byte counts, quiet chunks dropped, in arrival order. */
export function chunkRecording(records: readonly WireRecord[], pcm: Int16Array): RecordedClip[] {
  const clips: RecordedClip[] = [];
  let offset = 0;
  for (const r of records) {
    if (r.type !== 'audio') continue;
    const n = (r.bytes ?? 0) / 2;
    const seg = pcm.subarray(offset, offset + n);
    offset += n;
    if ((r.rms ?? 0) >= SKIP_RMS && seg.length > 0) clips.push({ at: r.t / 1000, pcm: seg });
  }
  return clips.sort((a, b) => a.at - b.at);
}

/** End lag (last playback end minus the source's last speech end) and peak backlog (max of end minus arrival). */
export function lagStats(spans: readonly Span[], srcEnd: number): { endLag: number; peakBacklog: number } {
  if (spans.length === 0) return { endLag: 0, peakBacklog: 0 };
  let last = -Infinity;
  let peak = 0;
  for (const s of spans) {
    last = Math.max(last, s.end);
    peak = Math.max(peak, s.end - s.arrival);
  }
  return { endLag: last - srcEnd, peakBacklog: peak };
}

/** Sum of the absolute changes between successive rates. */
export function rateVariation(rates: readonly number[]): number {
  let sum = 0;
  for (let i = 1; i < rates.length; i++) sum += Math.abs(rates[i] - rates[i - 1]);
  return sum;
}

function maxStep(x: Float32Array, centre: number, w: number): number {
  const lo = Math.max(0, centre - w);
  const hi = Math.min(x.length - 1, centre + w);
  let m = 0;
  for (let i = lo + 1; i <= hi; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

/** The largest sample step within w samples of `outAt` in the output, minus the largest within w of `srcAt` in the source. */
export function junctionExcess(out: Float32Array, outAt: number, src: Float32Array, srcAt: number, w: number): number {
  return maxStep(out, outAt, w) - maxStep(src, srcAt, w);
}

/** The window of `win` seconds, start on a `step` grid, with the highest mean rate weighted by the audio time inside it (at least 80 % covered). */
export function bestWindow(spans: readonly RateSpan[], win: number, step: number): { start: number; meanRate: number } {
  const last = spans.reduce((m, s) => Math.max(m, s.end), 0);
  let best = { start: 0, meanRate: 0 };
  for (let start = 0; start + win <= last + 1e-9; start += step) {
    let covered = 0;
    let weighted = 0;
    for (const s of spans) {
      const o = Math.min(s.end, start + win) - Math.max(s.at, start);
      if (o > 0) { covered += o; weighted += o * s.rate; }
    }
    if (covered >= 0.8 * win && weighted / covered > best.meanRate) best = { start, meanRate: weighted / covered };
  }
  return best;
}

export function wavBytes(pcm: Int16Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const tag = (o: number, s: string) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i], true);
  return out;
}

/** 16-bit mono (or the first channel of) pcm wav. */
export function readWav(bytes: Uint8Array): { pcm: Int16Array; rate: number } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let rate = 24000;
  let channels = 1;
  let o = 12;
  while (o + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    const size = v.getUint32(o + 4, true);
    if (id === 'fmt ') { channels = v.getUint16(o + 10, true); rate = v.getUint32(o + 12, true); }
    if (id === 'data') {
      const n = Math.floor(Math.min(size, bytes.length - o - 8) / 2 / channels);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = v.getInt16(o + 8 + i * 2 * channels, true);
      return { pcm, rate };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('no data chunk');
}

/**
 * Conservation of audio in an on-run: per clip, output seconds times its mean rate against its trimmed input seconds
 * (worst absolute difference); over the run, the same sum against what the off-run played (`offPlayedS`) minus the
 * silence the stage trimmed.
 */
export function conservation(
  rows: ReadonlyArray<{ inS: number; trimmedS: number; outS: number; rateMean: number }>,
  offPlayedS: number,
): { worstClip: number; total: number } {
  let worstClip = 0;
  let played = 0;
  let trimmed = 0;
  for (const r of rows) {
    worstClip = Math.max(worstClip, Math.abs(r.outS * r.rateMean - r.trimmedS));
    played += r.outS * r.rateMean;
    trimmed += r.inS - r.trimmedS;
  }
  return { worstClip, total: Math.abs(played - (offPlayedS - trimmed)) };
}
