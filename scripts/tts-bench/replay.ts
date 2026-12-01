/** Replay of recorded streamed-speech traces through the app's own code: the engine's Coalescer, the renderer's
 *  SpeechPacer (pre-buffer) and projectPlayback (the clip queue's schedule). Decides the stutter bar: per entry, how
 *  many sentences play clean and whether the start is never later than the offline wall plus 50 ms.
 *  Reads the traces tts_bench.py wrote (latency-traces.json: "<card>@<quant>/<tier>" -> {family, lang, rtf_load,
 *  sentences: [{text, wall_ms, offline_wall_ms?, chunks: [[t_ms, d_ms], ...]}]}); writes native/tests/bench/stutter.json.
 *    npx tsx scripts/tts-bench/replay.ts [traces.json] */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Coalescer } from '../../electron/engine/tts/coalesce';
import { SAMPLE_RATE } from '../../src/lib/contract/adapter';
import { SpeechPacer, projectPlayback, type Arrival } from '../../src/providers/local_native/preBuffer';

export interface TraceSentence {
  text: string;
  wall_ms: number;
  offline_wall_ms?: number;
  chunks: [number, number][];
}

export interface Replayed { startMs: number | null; stalls: number; stallMs: number }

const SLACK_MS = 50;

/** One sentence through coalescer -> pacer -> projected playback. */
export function replayTrace(sentence: TraceSentence, rtf: number, family?: string): Replayed {
  let nowMs = 0;
  const releases: Arrival[] = [];
  const pacer = new SpeechPacer({
    rtf, family, now: () => nowMs,
    release: (pcm) => releases.push({ atMs: nowMs, durS: pcm.length / SAMPLE_RATE }),
  });
  const push = (bytes: Uint8Array, atMs: number): void => {
    nowMs = atMs;
    pacer.push(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2));
  };
  nowMs = 0;
  pacer.begin(sentence.text);
  const coalescer = new Coalescer();
  for (const [t, d] of sentence.chunks) {
    const samples = Math.round(d * SAMPLE_RATE / 1000);
    for (const block of coalescer.push(new Uint8Array(samples * 2))) push(block, t);
  }
  const rest = coalescer.flush();
  if (rest) push(rest, sentence.wall_ms);
  nowMs = sentence.wall_ms;
  const report = pacer.end();
  const { stalls, stallMs } = projectPlayback(releases);
  return { startMs: report.waitMs, stalls, stallMs };
}

export interface EntryReplay {
  sentences: number;
  clean: number;
  pass: boolean;
  medianStartMs: number;
  medianOfflineMs: number | null;
  worstStartOverOfflineMs: number | null;
}

export interface TraceEntry {
  family?: string;
  lang?: string;
  rtf_load?: number | null;
  sentences: TraceSentence[];
}

const median = (xs: number[]): number => {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function replayEntry(entry: TraceEntry): EntryReplay {
  const rtf = entry.rtf_load ?? 0;
  const got = entry.sentences.map((s) => ({ s, r: replayTrace(s, rtf, entry.family) }));
  const clean = got.filter(({ r }) => r.stalls === 0).length;
  const withOffline = got.filter(({ s }) => s.offline_wall_ms !== undefined);
  const over = withOffline.map(({ s, r }) => (r.startMs ?? s.wall_ms) - s.offline_wall_ms!);
  const startsOk = withOffline.every(({ s, r }) => (r.startMs ?? s.wall_ms) <= s.offline_wall_ms! + SLACK_MS);
  return {
    sentences: got.length,
    clean,
    pass: clean >= got.length - 1 && startsOk,
    medianStartMs: median(got.map(({ s, r }) => r.startMs ?? s.wall_ms)),
    medianOfflineMs: withOffline.length ? median(withOffline.map(({ s }) => s.offline_wall_ms!)) : null,
    worstStartOverOfflineMs: over.length ? Math.max(...over) : null,
  };
}

function main(): void {
  const root = join(__dirname, '..', '..');
  const file = process.argv[2] ?? join(root, 'native', 'tests', 'bench', 'latency-traces.json');
  if (!existsSync(file)) throw new Error(`no traces at ${file}`);
  const traces = JSON.parse(readFileSync(file, 'utf8')) as Record<string, TraceEntry>;
  const out: Record<string, EntryReplay> = {};
  const info: string[] = [];
  const bar: string[] = [];
  for (const key of Object.keys(traces).sort()) {
    const tier = key.split('/').pop() ?? '';
    const r = replayEntry(traces[key]);
    const fmt = (v: number | null): string => (v === null || Number.isNaN(v) ? '-' : v.toFixed(0));
    const line = `${key.padEnd(44)} ${String(r.clean).padStart(3)}/${String(r.sentences).padEnd(3)} start ${fmt(r.medianStartMs).padStart(6)} ms`
      + `  offline ${fmt(r.medianOfflineMs).padStart(6)} ms  worst over ${fmt(r.worstStartOverOfflineMs).padStart(6)} ms`;
    if (tier === 'cpu' || tier === 'accelerated') { out[key] = r; bar.push(`${r.pass ? 'PASS' : 'FAIL'}  ${line}`); }
    else if (tier.startsWith('accuracy-')) info.push(`      ${line}`);
  }
  writeFileSync(join(root, 'native', 'tests', 'bench', 'stutter.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(bar.join('\n') || '(no /cpu or /accelerated entries)');
  if (info.length) console.log('\ninformative (accuracy runs, no pass/fail):\n' + info.join('\n'));
}

if (require.main === module) main();
