// resample(): speexdsp at quality 10, synchronous, interleaved in and out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAddon, sine, snrDb } from './helpers.mjs';

const sk = loadAddon();

/** Channel `c` of `n` interleaved channels. */
function channel(pcm, n, c) {
  const out = new Float32Array(pcm.length / n);
  for (let i = 0; i < out.length; i++) out[i] = pcm[i * n + c];
  return out;
}

function interleave(...chans) {
  const out = new Float32Array(chans[0].length * chans.length);
  chans.forEach((ch, c) => ch.forEach((v, i) => { out[i * chans.length + c] = v; }));
  return out;
}

test('48 kHz → 24 kHz keeps a 440 Hz tone (SNR > 60 dB)', () => {
  const out = sk.resample(sine(440, 48000, 1.0), 1, 48000, 24000);
  assert.ok(out instanceof Float32Array);
  assert.equal(out.length, 24000);
  assert.ok(snrDb(out.subarray(1000, 23000), sine(440, 24000, 1.0).subarray(1000, 23000)) > 60);
});

test('44.1 kHz stereo → 24 kHz keeps both channels', () => {
  const src = interleave(sine(440, 44100, 1.0), sine(660, 44100, 1.0));
  const out = sk.resample(src, 2, 44100, 24000);
  assert.equal(out.length, 24000 * 2);
  assert.ok(snrDb(channel(out, 2, 0).subarray(1000, 23000), sine(440, 24000, 1.0).subarray(1000, 23000)) > 60);
  assert.ok(snrDb(channel(out, 2, 1).subarray(1000, 23000), sine(660, 24000, 1.0).subarray(1000, 23000)) > 60);
});

test('upsampling 16 kHz → 24 kHz keeps the tone and the length rule', () => {
  const out = sk.resample(sine(300, 16000, 1.0), 1, 16000, 24000);
  assert.equal(out.length, 24000);
  assert.ok(snrDb(out.subarray(1000, 23000), sine(300, 24000, 1.0).subarray(1000, 23000)) > 60);
});

test('the output length is round(frames * to / from) per channel', () => {
  // 1001 frames at 44.1 kHz → 24 kHz is 544.76 frames, which rounds to 545.
  assert.equal(sk.resample(new Float32Array(1001), 1, 44100, 24000).length, 545);
  assert.equal(sk.resample(new Float32Array(1001 * 2), 2, 44100, 24000).length, 545 * 2);
  assert.equal(sk.resample(new Float32Array(7), 1, 16000, 24000).length, 11);   // 10.5 rounds up
});

test('empty input gives empty output', () => {
  assert.equal(sk.resample(new Float32Array(0), 1, 48000, 24000).length, 0);
});

test('same rate returns an equal copy', () => {
  const x = sine(100, 24000, 0.1);
  const y = sk.resample(x, 1, 24000, 24000);
  assert.notEqual(x, y);
  assert.notEqual(x.buffer, y.buffer);
  assert.deepEqual([...y], [...x]);
});

test('does not modify its input', () => {
  const x = sine(440, 48000, 0.1);
  const before = [...x];
  sk.resample(x, 1, 48000, 24000);
  assert.deepEqual([...x], before);
});

test('rejects bad arguments', () => {
  assert.throws(() => sk.resample(new Float32Array(3), 2, 48000, 24000), /multiple of channels/);
  assert.throws(() => sk.resample([1, 2], 1, 48000, 24000), { name: 'TypeError', message: /pcm must be a Float32Array/ });
  assert.throws(() => sk.resample(new Float32Array(2), 0, 48000, 24000), { name: 'RangeError', message: /channels/ });
  assert.throws(() => sk.resample(new Float32Array(2), 1.5, 48000, 24000), { name: 'TypeError', message: /channels/ });
  assert.throws(() => sk.resample(new Float32Array(2), 1, 0, 24000), { name: 'RangeError', message: /fromRate/ });
  assert.throws(() => sk.resample(new Float32Array(2), 1, 48000, -1), { name: 'RangeError', message: /toRate/ });
  assert.throws(() => sk.resample(new Float32Array(2), 1, '48000', 24000), { name: 'TypeError', message: /fromRate/ });
});

// Resampler: one speexdsp state kept across a stream's chunks (streaming design §5.5), so a sentence streamed in
// pieces resamples exactly as the whole would, with no seam at the joins.
function concat(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Feeds `pcm` (interleaved, `channels`) to a fresh Resampler in chunks of the given frame counts, then flushes. */
function streamed(pcm, channels, from, to, frameCounts) {
  const r = new sk.Resampler(channels, from, to);
  const parts = [];
  let at = 0;
  for (const n of frameCounts) {
    parts.push(r.process(pcm.subarray(at * channels, (at + n) * channels)));
    at += n;
  }
  parts.push(r.flush());
  return concat(parts);
}

test('a Resampler fed 80 ms chunks equals resample() of the whole', () => {
  const whole = sine(440, 48000, 1.0);
  const out = streamed(whole, 1, 48000, 24000, Array(12).fill(3840).concat([48000 - 12 * 3840]));
  assert.equal(out.length, 24000);
  const ref = sk.resample(whole, 1, 48000, 24000);
  let max = 0;
  for (let i = 0; i < out.length; i++) max = Math.max(max, Math.abs(out[i] - ref[i]));
  assert.ok(max < 1e-5, `max |difference| ${max}`);
});

test('no seam at the joins', () => {
  // 3840-frame (80 ms) chunks at 48 kHz: a join every 1920 output samples.
  const out = streamed(sine(440, 48000, 1.0), 1, 48000, 24000, Array(12).fill(3840).concat([48000 - 12 * 3840]));
  const ref = sine(440, 24000, 1.0);
  for (let join = 1920; join < 24000 - 240; join += 1920) {
    const lo = Math.max(1000, join - 240), hi = join + 240;
    assert.ok(snrDb(out.subarray(lo, hi), ref.subarray(lo, hi)) > 60, `seam at ${join}`);
  }
});

test('stereo 44.1 kHz in uneven chunks keeps both channels and the length rule', () => {
  const frames = 44100;
  const src = interleave(sine(440, 44100, 1.0), sine(660, 44100, 1.0));
  const out = streamed(src, 2, 44100, 24000, [1000, 3333, 7, frames - 1000 - 3333 - 7]);
  assert.equal(out.length, Math.round((frames * 24000) / 44100) * 2);
  assert.ok(snrDb(channel(out, 2, 0).subarray(1000, 23000), sine(440, 24000, 1.0).subarray(1000, 23000)) > 60);
  assert.ok(snrDb(channel(out, 2, 1).subarray(1000, 23000), sine(660, 24000, 1.0).subarray(1000, 23000)) > 60);
});

test('a flushed Resampler refuses more work', () => {
  const r = new sk.Resampler(1, 48000, 24000);
  r.process(sine(440, 48000, 0.1));
  r.flush();
  assert.throws(() => r.process(new Float32Array(10)), /Resampler: flushed/);
  assert.throws(() => r.flush(), /Resampler: flushed/);
});

test('a same-rate Resampler copies and flushes nothing', () => {
  const r = new sk.Resampler(1, 24000, 24000);
  const x = sine(100, 24000, 0.1);
  const y = r.process(x);
  assert.notEqual(x.buffer, y.buffer);
  assert.deepEqual([...y], [...x]);
  assert.equal(r.flush().length, 0);
});

test('a Resampler rejects bad arguments', () => {
  assert.throws(() => new sk.Resampler(0, 48000, 24000), { name: 'RangeError', message: /channels/ });
  assert.throws(() => new sk.Resampler(1.5, 48000, 24000), { name: 'TypeError', message: /channels/ });
  assert.throws(() => new sk.Resampler(1, 0, 24000), { name: 'RangeError', message: /fromRate/ });
  assert.throws(() => new sk.Resampler(1, 48000, -1), { name: 'RangeError', message: /toRate/ });
  const r = new sk.Resampler(2, 48000, 24000);
  assert.throws(() => r.process(new Float32Array(3)), /multiple of channels/);
  assert.throws(() => r.process([1, 2]), { name: 'TypeError', message: /pcm must be a Float32Array/ });
});
