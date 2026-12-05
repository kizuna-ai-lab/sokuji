import { EDGE_KEEP_MS, FADE_MS, FRAME_MS, PAUSE_KEEP_MS, SILENCE_RMS } from './constants';

export interface TrimOutcome { pcm: Int16Array; removedS: number }

interface Cut { headEnd: number; tailStart: number; head: number }

/** One voice's trimmer: the stream of its clips, in play order, is one signal (design §5). */
export class SilenceTrimmer {
  /** Samples kept of the stream's final silent run (0 after a voiced frame). */
  private carried = 0;
  private readonly frame: number;
  private readonly edgeKeep: number;
  private readonly pauseKeep: number;
  private readonly fade: number;

  constructor(private readonly sampleRate = 24000) {
    const samples = (ms: number) => Math.round((ms * sampleRate) / 1000);
    this.frame = samples(FRAME_MS);
    this.edgeKeep = samples(EDGE_KEEP_MS);
    this.pauseKeep = samples(PAUSE_KEEP_MS);
    this.fade = samples(FADE_MS);
  }

  /** `idle`: nothing of this voice is queued, waiting or in the worker — no run is carried in and the leading run keeps EDGE_KEEP_MS. */
  trim(pcm: Int16Array, idle: boolean): TrimOutcome {
    const n = pcm.length;
    if (n === 0) return { pcm, removedS: 0 };
    const carriedIn = idle ? 0 : this.carried;
    const limit = SILENCE_RMS * 32768;
    const limitSq = limit * limit;
    const frames = Math.ceil(n / this.frame);
    const silent = new Array<boolean>(frames);
    for (let f = 0; f < frames; f++) {
      const a = f * this.frame;
      const b = Math.min(n, a + this.frame);
      let sum = 0;
      for (let i = a; i < b; i++) sum += pcm[i] * pcm[i];
      silent[f] = sum / (b - a) < limitSq;
    }

    const cuts: Cut[] = [];
    let trailingKept = 0;
    let f = 0;
    while (f < frames) {
      if (!silent[f]) { f++; continue; }
      let g = f;
      while (g + 1 < frames && silent[g + 1]) g++;
      const a = f * this.frame;
      const b = Math.min(n, (g + 1) * this.frame);
      const leading = f === 0;
      const trailing = g === frames - 1;
      let cap = this.pauseKeep;
      if (leading) cap = idle ? this.edgeKeep : Math.max(0, this.pauseKeep - carriedIn);
      if (trailing) cap = leading ? Math.min(cap, this.edgeKeep) : this.edgeKeep;
      const kept = Math.min(b - a, cap);
      if (b - a > cap) {
        const head = Math.ceil(cap / 2);
        cuts.push({ headEnd: a + head, tailStart: b - (cap - head), head });
      }
      if (trailing) trailingKept = kept;
      f = g + 1;
    }

    const allSilent = silent.every(Boolean);
    this.carried = silent[frames - 1] ? trailingKept + (allSilent ? carriedIn : 0) : 0;
    if (cuts.length === 0) return { pcm, removedS: 0 };

    const removed = cuts.reduce((s, c) => s + c.tailStart - c.headEnd, 0);
    const out = new Int16Array(n - removed);
    let o = 0;
    let from = 0;
    for (const c of cuts) {
      out.set(pcm.subarray(from, c.headEnd), o);
      o += c.headEnd - from;
      const fade = Math.min(this.fade, c.head);
      for (let i = 0; i < fade; i++) {
        const w = (i + 0.5) / fade;
        out[o - fade + i] = Math.round(pcm[c.headEnd - fade + i] * (1 - w) + pcm[c.tailStart - fade + i] * w);
      }
      from = c.tailStart;
    }
    out.set(pcm.subarray(from), o);
    if (cuts[0].headEnd === 0) {
      const fade = Math.min(this.fade, out.length);
      for (let i = 0; i < fade; i++) out[i] = Math.round(out[i] * ((i + 0.5) / fade));
    }
    return { pcm: out, removedS: removed / this.sampleRate };
  }

  /** Forget the carried run (a clear). */
  reset(): void {
    this.carried = 0;
  }
}
