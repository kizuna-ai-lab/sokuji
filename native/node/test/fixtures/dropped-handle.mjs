// Child process of lifetime.test.mjs, run with --expose-gc: drops handles and collects them.
//
//   node --expose-gc dropped-handle.mjs <asr|translate|tts|asr-unloaded|stream>
//
// asr, translate, tts   load a model, never unload it, drop it, collect it
// asr-unloaded          the same after unload(): the finalizer has nothing to warn about
// stream                drop an open AsrStream without close(): the model's stream slot frees
// Prints one JSON line: the warnings the log sink got, the longest gap between two ticks of a
// 5 ms timer (the JS thread's stall) over the collection, and the process's thread counts.
import { writeSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { jfk, loadAddon, nativeDir, threadCount, cpuDevice } from '../helpers.mjs';

const kind = process.argv[2];
const env = process.env;
const sk = loadAddon();
const log = [];
sk.init({ moduleDir: nativeDir(), threads: 2, onLog: (level, message) => log.push({ level, message }) });
const warnings = () => log.filter((l) => l.level === 2 && /collected without unload/.test(l.message));
const cpu = sk.devices().find((d) => d.kind === 'cpu')?.index;

// Starts the process-wide worker that loads run on, so it is not counted as the handle's thread.
await sk.asrLoad('/nonexistent.gguf', null).catch(() => {});
// One load and unload of the same kind first: the first load on a GPU lane starts the backend's own
// threads (the Vulkan driver's, which llama.cpp 1.x brings up even for a model placed on the CPU), and
// they stay for the life of the process. The baseline is taken after them, so what is counted is the
// dropped handle's own thread, which must end.
if (kind === 'asr' || kind === 'translate' || kind === 'tts') await (await load()).unload();
const baseline = threadCount();

let stall = 0, last = performance.now();
const ticker = setInterval(() => {
  const now = performance.now();
  stall = Math.max(stall, now - last);
  last = now;
}, 5);

// The handle lives only in this function's frame: once it returns, nothing refers to it.
function load() {
  if (kind === 'translate') return sk.translateLoad(env.SK_TEST_TRANSLATE_GGUF, cpuDevice(), { nCtx: 2048 });
  if (kind === 'tts') return sk.ttsLoad(env.SK_TEST_TTS_SUPERTONIC_DIR, cpu, { family: 'supertonic' });
  return sk.asrLoad(env.SK_TEST_ASR_GGUF, cpuDevice());
}

async function loadAndDrop() {
  const m = await load();
  if (kind === 'asr-unloaded') await m.unload();
}

async function collectUntil(done, ms = 20000) {
  for (const t0 = performance.now(); performance.now() - t0 < ms; ) {
    gc();
    await sleep(20);
    if (await done()) return true;
  }
  return false;
}

const result = { kind, baseline };
if (kind === 'stream') {
  const m = await sk.asrLoad(env.SK_TEST_ASR_STREAM_GGUF, cpuDevice());
  await (async () => {
    const s = m.openStream('en');
    await s.feed(jfk().slice(0, 8000));
  })();   // `s` is unreachable now, still open
  // Another stream opens at once (1.9.0): what proves the dropped one closed is a batch run,
  // which the model refuses while that stream still holds its own session.
  const other = m.openStream('en');
  await other.feed(jfk().slice(0, 8000));
  other.close();
  result.freed = await collectUntil(async () => {
    try {
      result.text = (await m.run(jfk(), 'en')).toLowerCase();
      return true;
    } catch (e) {
      if (!/a stream is open on this model/.test(e.message)) throw e;   // only the held session is expected
      return false;
    }
  });
  await m.unload();
} else {
  await loadAndDrop();
  stall = 0; last = performance.now();
  if (kind === 'asr-unloaded') {
    await collectUntil(() => false, 1000);   // nothing to wait for: give the finalizer time to (not) warn
  } else {
    result.collected = await collectUntil(() => warnings().length > 0);
    await collectUntil(() => threadCount() === baseline, 10000);
  }
  result.threadsAfter = threadCount();
}
clearInterval(ticker);
result.maxStallMs = Math.round(stall);
result.warnings = warnings();
writeSync(1, JSON.stringify(result) + '\n');
