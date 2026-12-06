/**
 * Replays recorded provider audio through the speed stage on a virtual timeline, once at fixed 1.0 (no change) and once in auto speed.
 *   CU_SAMPLES_DIR=<out dir> npx tsx scripts/dev/speed-probe/replay.mts <recording dir>...
 * A recording dir holds `<provider>-<run>.jsonl` + `.wav` (Doubao: `ast2-<run>-s<N>.ogg`), `source-<lang>.vad.json`
 * (the probes' output); `CU_DIR` (path-delimited) is read when no argument is given. `CU_ONLY` (a substring of the run
 * name) limits the runs. `--max <n>` sets auto speed's maximum (default 1.5). Prints a markdown table. With `CU_SAMPLES_DIR`, writes 30 s before/after excerpts as Ogg Opus
 * (needs python3 with `soundfile`) for the runs in SAMPLES.
 * The recordings were made at fixed engine speeds, so the engine factor is not replayed. Palabra is stretched here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createVirtualClock } from '../../../src/lib/contract/clock';
import { SAMPLE_RATE } from '../../../src/lib/contract/adapter';
import { DEFAULT_MAX_SPEED } from '../../../src/lib/audio/speed/constants';
import { SPEED_OFF } from '../../../src/lib/audio/speed/setting';
import { ClipQueue, type AudioTimeline } from '../../../src/lib/audio/clipQueue';
import type { ClipKey } from '../../../src/lib/audio/clipKey';
import { SpeedStage, type ClipReport, type StretchPort, type StretchReply } from '../../../src/lib/audio/speed/stage';
import { createInlineStretch } from '../../../src/lib/audio/speed/stretch/inlineStretch';
import { StreamingStretch } from '../../../src/lib/audio/speed/stretch/streamingStretch';
import { VoiceStretcher } from '../../../src/lib/audio/speed/stretch/voiceStretcher';
import {
  bestWindow, chunkRecording, conservation, junctionExcess, lagStats, rateVariation, readWav, wavBytes,
  type RateSpan, type RecordedClip, type WireRecord,
} from './replayLib.mts';

const argv = process.argv.slice(2);
const maxAt = argv.indexOf('--max');
const maxSpeed = maxAt >= 0 ? Number(argv.splice(maxAt, 2)[1]) : DEFAULT_MAX_SPEED;
if (!Number.isFinite(maxSpeed) || maxSpeed < 1.1 || maxSpeed > 2) { console.error('--max takes a number from 1.1 to 2.0'); process.exit(2); }

const STEP_MS = 10;
const CAP_S = 900;
/** Samples either side of a junction compared with the source's own step: the seam itself, and a wider window that also takes in the first stretched audio. */
const SEAM_W = 8;
const JUNCTION_W = 48;
const EXCERPT_S = 30;
/**
 * Conservation tolerances. Per clip: 20 ms (the latency mapping's rounding while the rate glides). Over the run: a
 * session that ends at rate r owes (r - 1) x the stretcher's output latency (1440 samples, pinned by
 * voiceStretcher.test.ts) of input it accounts for in its pipeline, so at most (maxSpeed - 1) x 60 ms per session.
 */
const CLIP_TOL_S = 0.02;
const SESSION_TOL_S = (maxSpeed - 1) * (1440 / SAMPLE_RATE);
/** Runs whose excerpts are written: run name -> sample name. */
const SAMPLES: Record<string, string> = {
  'qwen-en': 'qwen-en2ja', 'ast2-en': 'doubao-en2ja', 'palabra-en': 'palabra-en2ja', 'qwen-ja': 'qwen-ja2en',
};

// --- instrumentation of the stretcher (private members read on purpose; this is a measuring tool) -------------------
interface Trace {
  input: Float32Array[]; output: Float32Array[]; outLen: number; inLen: number;
  rates: number[]; junctions: Array<{ kind: 'entry' | 'exit'; out: number; src: number }>;
}
let trace: Trace = freshTrace();
function freshTrace(): Trace { return { input: [], output: [], outLen: 0, inLen: 0, rates: [], junctions: [] }; }
type Internals = { state: string; pNext: number };
{
  const proto = VoiceStretcher.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ['push', 'emitTo', 'step', 'flush']) {
    if (typeof proto[name] !== 'function') throw new Error(`VoiceStretcher.${name} is gone: the junction instrumentation needs updating`);
  }
  const { push, emitTo, step, flush } = proto;
  proto.push = function (this: unknown, ...args: unknown[]) {
    for (const c of args[0] as Array<{ samples: Float32Array }>) { trace.input.push(c.samples.slice()); trace.inLen += c.samples.length; }
    return push.apply(this, args);
  };
  proto.emitTo = function (this: unknown, out: unknown, pTo: unknown, rate: unknown) {
    const o = out as Float32Array;
    trace.output.push(o.slice()); trace.outLen += o.length; trace.rates.push(rate as number);
    return emitTo.call(this, out, pTo, rate);
  };
  const track = (fn: (...a: unknown[]) => unknown) => function (this: Internals, ...a: unknown[]) {
    if (typeof this.state !== 'string' || typeof this.pNext !== 'number') throw new Error('VoiceStretcher.state or pNext is gone: the junction instrumentation needs updating');
    const before = this.state;
    const r = fn.apply(this, a);
    if (before === 'entering' && this.state === 'stretch') trace.junctions.push({ kind: 'entry', out: trace.outLen, src: this.pNext });
    if (before === 'stretch' && this.state === 'pass') trace.junctions.push({ kind: 'exit', out: trace.outLen, src: this.pNext });
    return r;
  };
  proto.step = track(step);
  proto.flush = track(flush);
}
const joined = (parts: Float32Array[], n: number) => {
  const x = new Float32Array(n);
  let o = 0;
  for (const p of parts) { x.set(p, o); o += p.length; }
  return x;
};

// --- one replay -------------------------------------------------------------------------------------------------
interface Played { at: number; end: number; pcm: Int16Array }
interface Run {
  reports: ClipReport[]; played: Map<number, Played>; spans: Array<{ arrival: number; end: number }>;
  excess: number[]; rateChangePerMin: number; excessWorst: number; excessSeam: number; junctions: number;
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
/** The in-process stretcher, counting the calls it has not answered yet: the first one waits for the WASM to start. */
function trackedStretch(): { port: StretchPort; outstanding: () => number } {
  const inner = createInlineStretch(() => StreamingStretch.create());
  let n = 0;
  const track = (p: Promise<StretchReply>): Promise<StretchReply> => {
    n++;
    const done = () => { n--; };
    p.then(done, done);
    return p;
  };
  return {
    port: { push: (...a) => track(inner.push(...a)), flush: (...a) => track(inner.flush(...a)), reset: (v) => inner.reset(v), dispose: () => inner.dispose() },
    outstanding: () => n,
  };
}
const indexOf = (key: string) => Number(key.slice(key.lastIndexOf(':') + 1));

async function replay(clips: RecordedClip[], on: boolean): Promise<Run> {
  trace = freshTrace();
  const clock = createVirtualClock(0);
  const plays: Array<Played & { onEnded: () => void; done: boolean }> = [];
  const timeline: AudioTimeline = {
    now: () => clock.now() / 1000,
    play(pcm, at, onEnded) {
      const p = { at, end: at + pcm.length / SAMPLE_RATE, pcm, onEnded, done: false };
      plays.push(p);
      return () => { p.done = true; };
    },
  };
  const queues = { speaker: new ClipQueue<ClipKey>(timeline), participant: new ClipQueue<ClipKey>(timeline) };
  const stretch = on ? trackedStretch() : undefined;
  /** Lets every continuation run, and waits for the stretcher's replies: the clock does not move while one is outstanding. */
  const settle = async () => { do await tick(); while ((stretch?.outstanding() ?? 0) > 0); };
  const stage = new SpeedStage(queues, { speed: () => (on ? { mode: 'auto', max: maxSpeed, fixed: 1 } : SPEED_OFF), stretcher: stretch?.port }, clock);
  const reports: ClipReport[] = [];
  const played = new Map<number, Played>();
  let seen = 0;
  stage.onReport((r) => {
    reports.push(r);
    if (plays.length > seen) played.set(indexOf(r.key), plays[plays.length - 1]);
    seen = plays.length;
  });

  const arrivalMs = clips.map((c) => Math.round(c.at * 1000));
  let next = 0;
  for (;;) {
    while (next < clips.length && arrivalMs[next] <= clock.now()) {
      stage.push('speaker', `speaker:1:${next}` as ClipKey, clips[next].pcm);
      next++;
    }
    await settle();
    if (next >= clips.length && stage.holding('speaker') === 0 && queues.speaker.ahead() === 0) break;
    if (clock.now() / 1000 > CAP_S) throw new Error('replay did not finish');
    const target = next < clips.length ? Math.min(clock.now() + STEP_MS, arrivalMs[next]) : clock.now() + STEP_MS;
    clock.advance(Math.max(target - clock.now(), 1));
    for (const p of plays) if (!p.done && p.end <= clock.now() / 1000 + 1e-9) { p.done = true; p.onEnded(); }
  }
  await settle();
  stage.dispose();

  const spans = [...played.entries()].map(([i, p]) => ({ arrival: clips[i].at, end: p.end }));
  const out = joined(trace.output, trace.outLen);
  const src = joined(trace.input, trace.inLen);
  const excess = trace.junctions.map((j) => junctionExcess(out, j.out, src, j.src, JUNCTION_W));
  const seam = trace.junctions.map((j) => junctionExcess(out, j.out, src, j.src, SEAM_W));
  const first = Math.min(...[...played.values()].map((p) => p.at));
  const last = Math.max(...spans.map((s) => s.end));
  return {
    reports, played, spans, excess, junctions: excess.length,
    excessWorst: excess.length ? Math.max(...excess) : 0,
    excessSeam: seam.length ? Math.max(...seam) : 0,
    rateChangePerMin: on && last > first ? rateVariation(trace.rates) / ((last - first) / 60) : 0,
  };
}

// --- recordings --------------------------------------------------------------------------------------------------
function decodeOgg(file: string): Int16Array {
  const code = 'import sys,soundfile as sf\nx,sr=sf.read(sys.argv[1],dtype="int16")\nif sr!=24000: sys.exit(3)\nif x.ndim>1: x=x[:,0]\nsys.stdout.buffer.write(x.tobytes())';
  const r = spawnSync('python3', ['-c', code, file], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`cannot decode ${file}: ${r.stderr}`);
  const b = r.stdout;
  return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

function loadClips(dir: string, name: string): RecordedClip[] {
  const records = fs.readFileSync(path.join(dir, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as WireRecord);
  if (name.startsWith('ast2')) {
    // One clip per TTS sentence, as the app emits them.
    const clips: RecordedClip[] = [];
    let k = 0;
    for (const r of records) {
      if (r.type !== 'audio') continue;
      k++;
      const pcm = decodeOgg(path.join(dir, `${name}-s${k}.ogg`));
      if (pcm.length >= 24) clips.push({ at: r.t / 1000, pcm });
    }
    return clips.sort((a, b) => a.at - b.at);
  }
  return chunkRecording(records, readWav(fs.readFileSync(path.join(dir, `${name}.wav`))).pcm);
}

const sourceLang = (name: string) => { const s = name.slice(name.lastIndexOf('-') + 1); return s === 'en' || s === 'ja' ? s : 'ja'; };

// --- samples -------------------------------------------------------------------------------------------------------
function render(plays: Played[], from: number, to: number): Int16Array {
  const out = new Int16Array(Math.round((to - from) * SAMPLE_RATE));
  for (const p of plays) {
    if (p.end <= from || p.at >= to) continue;
    const o = Math.round((p.at - from) * SAMPLE_RATE);
    for (let i = 0; i < p.pcm.length; i++) { const j = o + i; if (j >= 0 && j < out.length) out[j] = p.pcm[i]; }
  }
  return out;
}

interface SampleJob { wav: string; ogg: string }
function excerpts(name: string, off: Run, on: Run, dir: string, jobs: SampleJob[], tmp: string): string {
  const spans: RateSpan[] = on.reports.filter((r) => on.played.has(indexOf(r.key))).map((r) => {
    const p = on.played.get(indexOf(r.key))!;
    return { at: p.at, end: p.end, rate: r.stretchedS > 0 ? r.rateMean : 1 };
  });
  const w = bestWindow(spans, EXCERPT_S, 1);
  const inWindow = [...on.played.entries()].filter(([, p]) => p.end > w.start && p.at < w.start + EXCERPT_S).map(([i]) => i);
  const [lo, hi] = [Math.min(...inWindow), Math.max(...inWindow)];
  // The same whole clips lo..hi on both sides: no cut inside a clip.
  const range = <T extends Played>(m: Map<number, T>) => [...m.entries()].filter(([i]) => i >= lo && i <= hi).map(([, p]) => p);
  const before = range(off.played);
  const after = range(on.played);
  const b0 = Math.min(...before.map((p) => p.at));
  const b1 = Math.max(...before.map((p) => p.end));
  const a0 = Math.min(...after.map((p) => p.at));
  const a1 = Math.max(...after.map((p) => p.end));
  const rows = on.reports.filter((r) => indexOf(r.key) >= lo && indexOf(r.key) <= hi);
  const meanRate = rows.reduce((s, r) => s + r.outS * r.rateMean, 0) / rows.reduce((s, r) => s + r.outS, 0);
  const sample = SAMPLES[name];
  const parts: Array<[string, Int16Array]> = [
    ['before', render(before, b0, b1)],
    ['after', render(after, a0, a1)],
  ];
  for (const [which, pcm] of parts) {
    const wav = path.join(tmp, `${sample}-${which}.wav`);
    fs.writeFileSync(wav, wavBytes(pcm, SAMPLE_RATE));
    jobs.push({ wav, ogg: `${sample}-${which}.ogg` });
  }
  void dir;
  return `${sample}: ${name}, clips ${lo}-${hi} in both files (window chosen at ${w.start.toFixed(0)}-${(w.start + EXCERPT_S).toFixed(0)} s, mean rate ${w.meanRate.toFixed(2)}); after = playback ${a0.toFixed(1)}-${a1.toFixed(1)} s (${(a1 - a0).toFixed(1)} s, mean rate ${meanRate.toFixed(2)}); before = ${(b1 - b0).toFixed(1)} s at 1x`;
}

// --- main ----------------------------------------------------------------------------------------------------------
const dirs = argv.length > 0 ? argv : (process.env.CU_DIR ?? '').split(path.delimiter).filter(Boolean);
if (dirs.length === 0) { console.error('usage: replay.mts <recording dir>...  (or CU_DIR)'); process.exit(2); }
const samplesDir = process.env.CU_SAMPLES_DIR;
const only = process.env.CU_ONLY;
const jobs: SampleJob[] = [];
const notes: string[] = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));

console.log('| run | dir | clips | off end lag s | on end lag s | off peak s | on peak s | trimmed s | stretched s | max rate | entries | exits | starved | rate change /min | worst seam excess (+-8 samples) FS | worst excess (+-48) FS | junctions | conservation worst clip / run total s |');
console.log('|' + '---|'.repeat(18));
for (const dir of dirs) {
  const runs = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6)).sort();
  for (const name of runs) {
    if (only && !name.includes(only)) continue;
    const lang = sourceLang(name);
    const vadFile = path.join(dir, `source-${lang}.vad.json`);
    const srcEnd = (JSON.parse(fs.readFileSync(vadFile, 'utf8')) as { vad: number[][] }).vad.at(-1)![1];
    const clips = loadClips(dir, name);
    if (clips.length === 0) { console.log(`| ${name} | | no audio |`); continue; }
    const off = await replay(clips, false);
    const on = await replay(clips, true);
    const a = lagStats(off.spans, srcEnd);
    const b = lagStats(on.spans, srcEnd);
    // Each report counts what happened since the previous one: the run's totals are their sums.
    const last = on.reports.reduce((t, r) => ({ entries: t.entries + r.entries, exits: t.exits + r.exits, starved: t.starved + r.starved }), { entries: 0, exits: 0, starved: 0 });
    if (on.junctions !== last.entries + last.exits) throw new Error(`${name}: ${on.junctions} junctions seen but the stage reports ${last.entries} entries + ${last.exits} exits`);
    // No audio lost: every clip played once, each clip's output x rate is its trimmed input, the run adds up to the off-run.
    const keys = on.reports.map((r) => indexOf(r.key));
    if (new Set(keys).size !== keys.length || keys.length !== clips.length) throw new Error(`${name}: ${keys.length} reports for ${clips.length} clips (duplicates or missing)`);
    const sounding = on.reports.filter((r) => r.outS > 0).length;
    if (on.played.size !== sounding || off.played.size !== clips.length) throw new Error(`${name}: ${on.played.size} clips played on (${sounding} non-empty), ${off.played.size} off of ${clips.length}`);
    const offPlayedS = [...off.played.values()].reduce((s, p) => s + (p.end - p.at), 0);
    const cons = conservation(on.reports, offPlayedS);
    if (cons.worstClip > CLIP_TOL_S || cons.total > SESSION_TOL_S * Math.max(1, last.entries) + 0.005) throw new Error(`${name}: audio not conserved (worst clip ${cons.worstClip.toFixed(4)} s, run total ${cons.total.toFixed(4)} s)`);
    const trimmed = on.reports.reduce((s, r) => s + (r.inS - r.trimmedS), 0);
    const stretched = on.reports.reduce((s, r) => s + r.stretchedS, 0);
    const maxRate = on.reports.reduce((m, r) => Math.max(m, r.rateMax), 1);
    console.log(`| ${name} | ${lang === 'en' ? 'en→ja' : 'ja→en'} | ${clips.length} | ${a.endLag.toFixed(1)} | ${b.endLag.toFixed(1)} | ${a.peakBacklog.toFixed(1)} | ${b.peakBacklog.toFixed(1)} | ${trimmed.toFixed(1)} | ${stretched.toFixed(1)} | ${maxRate.toFixed(2)} | ${last.entries} | ${last.exits} | ${last.starved} | ${on.rateChangePerMin.toFixed(2)} | ${on.excessSeam.toFixed(5)} | ${on.excessWorst.toFixed(5)} | ${on.junctions} | ${cons.worstClip.toFixed(4)} / ${cons.total.toFixed(4)} |`);
    if (samplesDir && SAMPLES[name]) notes.push(excerpts(name, off, on, dir, jobs, tmp));
  }
}

if (samplesDir && jobs.length > 0) {
  fs.mkdirSync(samplesDir, { recursive: true });
  const code = 'import sys,soundfile as sf\nfor w,o in zip(sys.argv[1::2],sys.argv[2::2]):\n    x,sr=sf.read(w)\n    sf.write(o,x,sr,format="OGG",subtype="OPUS")';
  const r = spawnSync('python3', ['-c', code, ...jobs.flatMap((j) => [j.wav, path.join(samplesDir, j.ogg)])]);
  if (r.status !== 0) throw new Error(`encoding failed: ${r.stderr}`);
  console.log('\nSamples:\n' + notes.map((n) => `- ${n}`).join('\n'));
}
fs.rmSync(tmp, { recursive: true, force: true });
