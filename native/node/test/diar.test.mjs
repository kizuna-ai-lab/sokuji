// Speaker labels on the per-handle worker thread.
//   SK_TEST_DIAR_GGUF   Nemotron-3-Diarization Q8_0
//   SK_TEST_SAMPLE_WAV  jfk.wav
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunks, cpuDevice, jfk, loadAddon, nativeDir } from './helpers.mjs';

const sk = loadAddon();
sk.init({ moduleDir: nativeDir(), threads: 4 });
const gguf = process.env.SK_TEST_DIAR_GGUF;
const skip = gguf && process.env.SK_TEST_SAMPLE_WAV ? false : 'SK_TEST_DIAR_GGUF or SK_TEST_SAMPLE_WAV is not set';

test('a missing model rejects with its status', async () => {
  await assert.rejects(sk.diarLoad('/nonexistent.gguf', cpuDevice()), (e) => /sk_diar_load/.test(e.message) && e.status !== 0);
  assert.throws(() => sk.diarLoad(), TypeError);
});

test('two streams on one model, each numbering from 1', { skip }, async () => {
  const m = await sk.diarLoad(gguf, cpuDevice());
  assert.equal(m.maxSpeakers, 8);
  const [a, b] = await Promise.all([m.openStream(), m.openStream()]);
  const pcm = jfk();
  let last;
  for (const c of chunks(pcm, 4000)) [last] = await Promise.all([a.feed(c), b.feed(c)]);
  assert.ok(pcm.length / 16 - last.processedMs < 2000);
  assert.ok(last.turns.length > 0 && last.turns.every((t) => t.speaker === 1 && t.t1Ms > t.t0Ms));
  assert.deepEqual((await a.feed(new Float32Array(0), 1e9)).turns, []);   // sinceMs
  await assert.rejects(async () => a.feed([0]), TypeError);
  a.close();
  a.close();
  await assert.rejects(a.feed(pcm), /stream is closed/);
  await m.unload();                                                       // closes b
  await assert.rejects(b.feed(pcm), /model is unloaded/);
  b.close();
  await assert.rejects(m.openStream(), /model is unloaded/);
});
