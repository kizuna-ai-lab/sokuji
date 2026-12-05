import { describe, expect, it, vi } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import type { TextRange } from '../../lib/contract/adapter';
import type { NativeTtsLike } from './engines';
import { locateSentence, speakNative, type NativeSpeechEmit } from './speech';

// Records what speakNative hands its SpeechPacer, which is otherwise private.
const pacerOptions = vi.hoisted(() => [] as Array<{ family?: string; speed?: number }>);
vi.mock('./preBuffer', async (orig) => {
  const m = await orig<typeof import('./preBuffer')>();
  return { ...m, SpeechPacer: class extends m.SpeechPacer { constructor(o: ConstructorParameters<typeof m.SpeechPacer>[0]) { super(o); pacerOptions.push(o); } } };
});

type Chunked = (text: string, speed: number, onChunk?: (pcm: Float32Array) => void) => Promise<{ samples: Float32Array; sampleRate: number; generationTimeMs: number }>;
function engine(generate: Chunked): NativeTtsLike {
  return { init: vi.fn(), setVoice: vi.fn(), setReferenceVoice: vi.fn(), generate: vi.fn(generate), dispose: vi.fn(), onError: null, onClosed: null };
}
function recorder(first = 0) {
  const audio: Array<{ samples: number; range?: TextRange }> = [];
  const ranges: Array<ReadonlyArray<{ index: number; range: TextRange }>> = [];
  const degraded: string[] = [];
  const frames: string[] = [];
  const prebuffer: Array<Record<string, unknown>> = [];
  const emit: NativeSpeechEmit = {
    // The index each entry got among its row's audio: the emitter's own numbering, here from `first`.
    audio: (pcm, range) => { audio.push(range ? { samples: pcm.length, range } : { samples: pcm.length }); return first + audio.length - 1; },
    ranges: (entries) => ranges.push(entries),
    degraded: (message) => degraded.push(message),
    frame: (_d, type, payload) => { frames.push(type); if (type === 'local.native.tts.prebuffer') prebuffer.push(payload); },
  };
  return { emit, audio, ranges, degraded, frames, prebuffer };
}
const opts = (streaming: boolean, rtf = 0.1) => ({ modelId: 'tts-a', voice: 'builtin:Bella', speed: 1, streaming, rtf });
/** `seconds` of 24 kHz audio. */
const pcm = (seconds: number) => new Float32Array(Math.round(seconds * 24000)).fill(0.1);
const TEXT = 'Hello there. How are you?';

describe('speakNative', () => {
  it('one-shot: one ranged clip per sentence, resampled to 24 kHz', async () => {
    const r = recorder();
    const tts = engine(async () => ({ samples: new Float32Array(1600), sampleRate: 16000, generationTimeMs: 4 }));
    await speakNative(tts, TEXT, 'en', opts(false), r.emit, () => false, createVirtualClock());
    expect(r.audio).toEqual([{ samples: 2400, range: [0, 12] }, { samples: 2400, range: [13, 25] }]);
    expect(r.ranges).toEqual([]);
    expect(r.frames[0]).toBe('local.native.tts.start');
    expect(r.frames[r.frames.length - 1]).toBe('local.native.tts.end');
  });

  it("streaming: each chunk unranged as it arrives, then the sentence's range divided among them (#578 ruling 9)", async () => {
    const r = recorder();
    const tts = engine(async (_t, _s, onChunk) => {
      onChunk?.(new Float32Array(1000));
      onChunk?.(new Float32Array(3000));
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 6 };
    });
    await speakNative(tts, TEXT, 'en', opts(true), r.emit, () => false, createVirtualClock());
    expect(r.audio).toEqual([{ samples: 1000 }, { samples: 3000 }, { samples: 1000 }, { samples: 3000 }]);
    expect(r.ranges).toEqual([
      [{ index: 0, range: [0, 3] }, { index: 1, range: [3, 12] }],
      [{ index: 2, range: [13, 16] }, { index: 3, range: [16, 25] }],
    ]);
  });

  it('streaming: the ranges name the indices `audio` returned (#578 ruling 24)', async () => {
    const r = recorder(5);
    const tts = engine(async (_t, _s, onChunk) => {
      onChunk?.(new Float32Array(1000));
      onChunk?.(new Float32Array(1000));
      onChunk?.(new Float32Array(1000));
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 6 };
    });
    await speakNative(tts, 'Hello there.', 'en', opts(true), r.emit, () => false, createVirtualClock());
    expect(r.ranges).toHaveLength(1);
    expect(r.ranges[0].map((e) => e.index)).toEqual([5, 6, 7]);
  });

  it('a sentence that fails is skipped and said; the next still runs', async () => {
    const r = recorder();
    let n = 0;
    const tts = engine(async () => {
      if (n++ === 0) throw new Error('synth crashed');
      return { samples: new Float32Array(2400), sampleRate: 24000, generationTimeMs: 1 };
    });
    await speakNative(tts, TEXT, 'en', opts(false), r.emit, () => false, createVirtualClock());
    expect(r.degraded).toEqual(['a sentence could not be spoken: synth crashed']);
    expect(r.audio).toEqual([{ samples: 2400, range: [13, 25] }]);
  });

  it('ended while synthesizing: the late answer says nothing', async () => {
    const r = recorder();
    let ended = false;
    const tts = engine(async () => { ended = true; return { samples: new Float32Array(2400), sampleRate: 24000, generationTimeMs: 1 }; });
    await speakNative(tts, TEXT, 'en', opts(false), r.emit, () => ended, createVirtualClock());
    expect(r.audio).toEqual([]);
    expect(r.frames).not.toContain('local.native.tts.end');
  });

  it('a fast card plays its first chunk on arrival', async () => {
    const r = recorder();
    const clock = createVirtualClock();
    let beforeSecond = -1;
    const tts = engine(async (_t, _s, onChunk) => {
      onChunk?.(pcm(0.08));
      beforeSecond = r.audio.length;
      clock.advance(80);
      onChunk?.(pcm(0.08));
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 80 };
    });
    await speakNative(tts, 'The train to the airport leaves in ten minutes.', 'en', opts(true, 0.1), r.emit, () => false, clock);
    expect(beforeSecond).toBe(1);
  });

  it('a slow card holds its chunks and plays them in order', async () => {
    const r = recorder();
    const clock = createVirtualClock();
    const seen: number[] = [];
    const tts = engine(async (_t, _s, onChunk) => {
      for (const d of [0.08, 0.16, 0.32]) { onChunk?.(pcm(d)); seen.push(r.audio.length); clock.advance(300); }
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 900 };
    });
    await speakNative(tts, 'The train to the airport leaves in ten minutes.', 'en', opts(true, 3), r.emit, () => false, clock);
    expect(seen).toEqual([0, 0, 0]);                                   // held while generation runs this far behind
    expect(r.audio.map((a) => a.samples)).toEqual([1920, 3840, 7680]); // then played in order at the sentence's end
    expect(r.ranges).toHaveLength(1);
    expect(r.ranges[0].map((e) => e.index)).toEqual([0, 1, 2]);
  });

  it('a session that ends while chunks are held emits none of them (Review Focus 1)', async () => {
    const r = recorder();
    let ended = false;
    const tts = engine(async (_t, _s, onChunk) => {
      onChunk?.(pcm(0.08));
      ended = true;
      onChunk?.(pcm(0.08));
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 1 };
    });
    await speakNative(tts, 'The train to the airport leaves in ten minutes.', 'en', opts(true, 3), r.emit, () => ended, createVirtualClock());
    expect(r.audio).toEqual([]);
  });

  it('the second sentence follows the first without waiting (Review Focus 2)', async () => {
    const r = recorder();
    const clock = createVirtualClock();
    let call = 0;
    let secondOnArrival = -1;
    const tts = engine(async (_t, _s, onChunk) => {
      if (call++ === 0) {
        onChunk?.(pcm(1.0));                                           // sentence 1: one second, held to its end
      } else {
        const before = r.audio.length;
        onChunk?.(pcm(0.08));
        secondOnArrival = r.audio.length - before;
      }
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 1 };
    });
    await speakNative(tts, TEXT, 'en', opts(true, 0.97), r.emit, () => false, clock);
    expect(secondOnArrival).toBe(1);
  });

  it('one prebuffer frame per sentence, with its wait, chunks and stalls', async () => {
    const r = recorder();
    const tts = engine(async (_t, _s, onChunk) => {
      onChunk?.(pcm(0.08));
      onChunk?.(pcm(0.08));
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 1 };
    });
    await speakNative(tts, TEXT, 'en', opts(true, 0.1), r.emit, () => false, createVirtualClock());
    expect(r.prebuffer).toHaveLength(2);
    expect(r.prebuffer.map((p) => p.sentenceIndex)).toEqual([0, 1]);
    for (const p of r.prebuffer) expect(p).toMatchObject({ waitMs: 0, chunks: 2, stalls: 0 });
  });

  it('locates a sentence from where the last one ended, and steps over a miss', () => {
    expect(locateSentence('ab. ab.', 'ab.', 3)).toEqual({ range: [4, 7], nextSearchFrom: 7 });
    expect(locateSentence('ab.', 'zz', 0)).toEqual({ range: undefined, nextSearchFrom: 2 });
  });
});

describe('speakNative hands the pacer the speed and family', () => {
  it('passes opts.speed and opts.family to the SpeechPacer', async () => {
    pacerOptions.length = 0;
    const tts = engine(async (_t, _s, onChunk) => {
      onChunk?.(new Float32Array(1000));
      return { samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 6 };
    });
    await speakNative(tts, TEXT, 'en', { ...opts(true), speed: 0.5, family: 'supertonic' }, recorder().emit, () => false, createVirtualClock());
    expect(pacerOptions).toHaveLength(1);
    expect(pacerOptions[0]).toMatchObject({ speed: 0.5, family: 'supertonic' });
  });
});
