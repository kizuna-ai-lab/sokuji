/** Seam check for streamed speech: reads the captures the latency cells wrote (native/tests/bench/tts_bench.py,
 *  ~/.cache/sokuji-native-tests/bench/seams/<card>@<quant>.<tier>.{f32,json}) and rates the joins between chunks as
 *  the engine would play them: native rate, each chunk resampled alone, and one stateful Resampler. Writes
 *  native/tests/bench/seams.json. Needs SOKUJI_NATIVE_NODE (the built .node addon).
 *    SOKUJI_NATIVE_NODE=native/build/cpu/stage/<addon>.node npx tsx scripts/tts-bench/seams.ts [captures dir] */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { seamRatios, summarize } from './seamMetric';

const OUT_RATE = 48000;   // what the player runs at

interface Addon {
  resample(pcm: Float32Array, channels: number, fromRate: number, toRate: number): Float32Array;
  Resampler: new (channels: number, fromRate: number, toRate: number) => { process(pcm: Float32Array): Float32Array; flush(): Float32Array };
}

const addonPath = process.env.SOKUJI_NATIVE_NODE;
if (!addonPath) throw new Error('SOKUJI_NATIVE_NODE must name the built .node addon');
const addon = createRequire(__filename)(resolve(addonPath)) as Addon;

const dir = process.argv[2] ?? join(homedir(), '.cache', 'sokuji-native-tests', 'bench', 'seams');
const outFile = join(__dirname, '..', '..', 'native', 'tests', 'bench', 'seams.json');

function downmix(pcm: Float32Array, channels: number): Float32Array {
  if (channels === 1) return pcm;
  const out = new Float32Array(pcm.length / channels);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += pcm[i * channels + c];
    out[i] = sum / channels;
  }
  return out;
}

const cumulative = (lengths: readonly number[]): number[] => {
  const joins: number[] = [];
  let at = 0;
  for (const n of lengths.slice(0, -1)) joins.push((at += n));
  return joins;
};

const concat = (parts: readonly Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

const results: Record<string, unknown> = {};
mkdirSync(dir, { recursive: true });
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const name = file.slice(0, -'.json'.length);
  const raw = join(dir, `${name}.f32`);
  if (!existsSync(raw)) continue;
  const { rate, channels, frames } = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { rate: number; channels: number; frames: number[] };
  const buf = readFileSync(raw);
  const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const chunks: Float32Array[] = [];
  let at = 0;
  for (const n of frames) { chunks.push(all.slice(at * channels, (at + n) * channels)); at += n; }

  const native = downmix(all.slice(), channels);
  const perChunk = chunks.map((c) => addon.resample(c, channels, rate, OUT_RATE));
  const resampler = new addon.Resampler(channels, rate, OUT_RATE);
  const stateful = [...chunks.map((c) => resampler.process(c)), resampler.flush()];
  const ratio = OUT_RATE / rate;
  let inFrames = 0;
  const statefulJoins = frames.slice(0, -1).map((n) => Math.round((inFrames += n) * ratio));

  const rated = (signal: Float32Array, joins: readonly number[], sr: number) => summarize(seamRatios(downmix(signal, channels), joins, sr));
  // Resampler output is interleaved like its input; `rated` downmixes it the same way.
  const key = name.replace(/\.([^.]+)$/, '/$1');   // "<card>@<quant>.<tier>" -> "<card>@<quant>/<tier>"
  results[key] = {
    native: summarize(seamRatios(native, cumulative(frames), rate)),
    perChunk: rated(concat(perChunk), cumulative(perChunk.map((c) => c.length / channels)), OUT_RATE),
    stateful: rated(concat(stateful), statefulJoins, OUT_RATE),
  };
}
writeFileSync(outFile, `${JSON.stringify(results, null, 1)}\n`);
console.log(`${Object.keys(results).length} captures -> ${outFile}`);
