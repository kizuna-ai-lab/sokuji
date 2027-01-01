import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, recordingWith, type FixtureName } from './fixtures/load';
import * as speech from './speech';
import { buildTimeline, type Block, type LaneId, type Timeline } from './timeline';
import type { HeardClip, TraceEntry, Try, TryPlan } from './types';

const build = (name: FixtureName, change: (t: Try) => Partial<Try> = () => ({})): Timeline => {
  const f = fixture(name);
  return buildTimeline({ ...f.try, ...change(f.try) }, f.recording);
};
/** The same try as it stood at `ms`. */
const asOf = (ms: number) => (t: Try): Partial<Try> => ({
  ranMs: ms,
  trace: t.trace.filter((e) => e.at <= t.startedAt + ms),
  heard: t.heard.filter((c) => c.arrivedAt <= t.startedAt + ms),
});
const planned = (change: Partial<TryPlan>) => (t: Try): Partial<Try> => ({ plan: { ...t.plan, ...change } });
/** A lane's blocks: from, to, and what else they say. */
const lane = (t: Timeline, id: LaneId, ...also: (keyof Block)[]) => t.blocks.filter((b) => b.lane === id).map((b) => [b.fromMs, b.toMs, ...also.map((k) => b[k])]);
const HERE = { transcription: true, translation: true, speech: true };

const entry = (ms: number, kind: string, payload: object): TraceEntry => ({ at: 10_000 + ms, leg: 'speaker', kind, payload }) as TraceEntry;
const opened = (ms: number, ref: number, side: 'source' | 'translation', origin?: string) => entry(ms, 'segmentOpened', { ref, side, ...(origin ? { origin } : {}) });
const text = (ms: number, ref: number, words: string, more: object = {}) => entry(ms, 'segmentText', { ref, text: words, ...more });
const closed = (ms: number, ref: number, origin?: string) => entry(ms, 'segmentClosed', { ref, ...(origin ? { origin } : {}) });
const clip = (ref: number | undefined, arrived: number, from: number, to: number): HeardClip => ({ leg: 'speaker', voice: 'speaker', ref, index: 0, arrivedAt: 10_000 + arrived, startAt: 10_000 + from, endAt: 10_000 + to });
/** A try of a service that does everything, over this trace. */
const over = (trace: TraceEntry[], said: [number, number][], more: Partial<Try> = {}) => {
  const f = fixture('service-speaks');
  return buildTimeline({ ...f.try, trace, heard: [], ...more }, recordingWith(said, 12_000));
};

describe('buildTimeline — the lanes of each kind of service', () => {
  it('soniox-cut: one unit transcribes and translates, and says where the words were', () => {
    const t = build('soniox-cut');
    expect(t.kind).toBe('cut');
    expect(t.lanes).toEqual(['speech', 'understand', 'wait', 'voice', 'queue', 'heard']);
    expect(t.speech).toEqual([{ startMs: 500, endMs: 2500 }, { startMs: 3200, endMs: 5000 }]);
    expect(t.cuts).toEqual([
      { atMs: 2500, about: false, kind: 'service', row: 1, midSentence: true },
      { atMs: 5000, about: false, kind: 'service', row: 3, midSentence: false },
    ]);
    expect(lane(t, 'understand', 'part', 'governs')).toEqual([[2500, 3300, 'cut-wait', 'cut'], [5000, 5600, 'cut-wait', 'cut']]);
    expect(lane(t, 'wait', 'governs')).toEqual([[2000, 3400, 'wait']]);
    expect(lane(t, 'voice')).toEqual([[3400, 3700], [5600, 6000]]);
    expect(lane(t, 'queue', 'part', 'governs')).toEqual([[6000, 6500, 'before-playing', 'speed']]);
    expect(lane(t, 'heard', 'row', 'target')).toEqual([[3750, 6500, 1, '会議を変更して'], [6500, 8000, 3, '金曜の十時にしました。']]);
    expect(t.rows).toMatchObject([
      { ref: 1, spokenFromMs: 500, spokenToMs: 2500, about: false, heardFromMs: 3750, heardToMs: 6500 },
      { ref: 3, spokenFromMs: 3200, spokenToMs: 5000, about: false, heardFromMs: 6500, heardToMs: 8000 },
    ]);
    expect(t.lengthMs).toBe(13_000);
  });

  it('separate-stages: each unit has its lane, and the voice’s queue comes before it', () => {
    const t = build('separate-stages');
    // This voice never waits for words: the lane is absent, not empty.
    expect(t.lanes).toEqual(['speech', 'recognise', 'translate', 'voice', 'queue', 'heard']);
    expect(lane(t, 'recognise', 'part', 'governs')).toEqual([[2300, 3000, 'cut-wait', undefined], [5200, 5900, 'cut-wait', undefined]]);
    expect(lane(t, 'translate')).toEqual([[3000, 3400], [5900, 6150]]);
    expect(lane(t, 'queue', 'part')).toEqual([[6150, 6400, 'before-voice']]);
    expect(lane(t, 'voice')).toEqual([[3400, 4000], [6400, 6900]]);
    expect(lane(t, 'heard')).toEqual([[4020, 5500], [6920, 8000]]);
  });

  it('service-speaks: one lane from the end of the speech to the sound, with a tick at the first text', () => {
    const t = build('service-speaks');
    expect(t.lanes).toEqual(['speech', 'service', 'queue', 'heard']);
    expect(lane(t, 'service', 'part', 'governs', 'tickMs')).toEqual([
      [2000, 2700, 'cut-wait', 'cut', undefined], [2700, 2900, undefined, undefined, 2700],
      [4600, 5250, 'cut-wait', 'cut', undefined], [5250, 5600, undefined, undefined, 5400],
    ]);
    expect(lane(t, 'heard')).toEqual([[2900, 4900], [5600, 6500]]);
  });

  it('stream: what was said, written, translated and heard, without cuts', () => {
    const t = build('stream');
    expect(t).toMatchObject({ kind: 'stream', lanes: ['speech', 'source-text', 'target-text', 'heard'], cuts: [] });
    expect(lane(t, 'source-text', 'source', 'tickMs')).toEqual([[900, 900, 'We moved the', 900], [1500, 1500, ' meeting.', 1500], [4200, 4200, 'It is on Friday.', 4200]]);
    expect(lane(t, 'target-text', 'target')).toEqual([[1700, 1700, '会議を'], [2300, 2300, '変更しました。'], [5400, 5400, '金曜日です。']]);
    expect(lane(t, 'heard', 'row')).toEqual([[1700, 2200, 1], [2300, 3000, 1], [5000, 5400, undefined], [5400, 6000, 3]]);
  });

  it('polish: its own lane, and no part of the translation’s', () => {
    const t = build('polish');
    expect(t.lanes).toEqual(['speech', 'understand', 'polish', 'voice', 'queue', 'heard']);
    expect(lane(t, 'understand')).toEqual([[2500, 3300]]);
    expect(lane(t, 'polish', 'target')).toEqual([[3400, 4000, '会議は変更し']]);
  });

  it('push-to-talk: the release is the cut, and only held sound counts', () => {
    const t = build('push-to-talk');
    expect(t.held).toEqual([{ startMs: 400, endMs: 2800 }, { startMs: 3600, endMs: 6000 }, { startMs: 6500, endMs: 6700 }]);
    expect(t.speech).toEqual([{ startMs: 500, endMs: 2500 }, { startMs: 3800, endMs: 5600 }]);
    // The third hold was cancelled: no row, no line.
    expect(t.cuts).toEqual([
      { atMs: 2800, about: false, kind: 'release', row: 1, midSentence: false },
      { atMs: 6000, about: false, kind: 'release', row: 3, midSentence: false },
    ]);
    // No setting decides when the user lets go.
    expect(lane(t, 'understand', 'governs')).toEqual([[2500, 3150, undefined], [5600, 6350, undefined]]);
  });

  it('text-only: the lanes end where the translation is shown', () => {
    const t = build('text-only');
    expect(t.lanes).toEqual(['speech', 'understand', 'shown']);
    expect(lane(t, 'shown')).toEqual([[1800, 3300], [5400, 5600]]);
    expect(t.rows[0]).toMatchObject({ heardFromMs: 1800, heardToMs: 3300 });
  });

  it('voice-fails: a row without sound is shown, above what was heard', () => {
    const t = build('voice-fails');
    expect(t.lanes).toEqual(['speech', 'understand', 'wait', 'voice', 'queue', 'shown', 'heard']);
    expect(lane(t, 'shown', 'row')).toEqual([[5400, 5600, 3]]);
    expect(t.rows[1]).toMatchObject({ heardFromMs: null, heardToMs: null });
  });

  it('one unit on this computer is drawn by its stages; a lane shows before it has a block', () => {
    const empty = (plan: Partial<TryPlan>) => build('service-speaks', (t) => ({ ...planned(plan)(t), trace: [], heard: [] })).lanes;
    expect(empty({ here: HERE })).toEqual(['speech', 'service', 'queue', 'heard'].flatMap((l) => (l === 'service' ? ['recognise', 'translate', 'voice'] : [l])));
    expect(empty({ here: HERE, speaks: false })).toEqual(['speech', 'recognise', 'translate', 'shown']);
    expect(empty({ speaks: false })).toEqual(['speech', 'understand', 'shown']);
    expect(empty({ streams: true, speaks: false })).toEqual(['speech', 'source-text', 'shown']);
  });

  it('a wait is tunable only when the line-up had a setting for it', () => {
    expect(build('soniox-cut', planned({ tunes: [] })).blocks.filter((b) => b.governs)).toEqual([]);
  });
});

describe('buildTimeline — cuts', () => {
  it('an estimated cut is about and sits at the last sound before the row closed', () => {
    const t = build('separate-stages');
    expect(t.cuts).toMatchObject([{ atMs: 2300, about: true, row: 1 }, { atMs: 5200, about: true, row: 3 }]);
    expect(t.rows).toMatchObject([{ spokenFromMs: 500, about: true }, { spokenFromMs: 3400, about: true }]);
  });

  it('an original closed with the end of its answer was cut before the answer, not in the next sentence', () => {
    const t = over([opened(1000, 1, 'source', 't1'), text(1000, 1, 'One.'), opened(2600, 2, 'translation', 't1'), text(2600, 2, '一。'), closed(6000, 1, 't1'), closed(6000, 2, 't1')], [[500, 2000], [3000, 7000]]);
    expect(t.cuts).toMatchObject([{ atMs: 2000, about: true }]);
  });

  it('stream times alone place nothing', () => {
    const t = over([opened(1000, 1, 'source', 'a'), text(1000, 1, 'One.', { timing: { startMs: 100, endMs: 900 } }), closed(2600, 1, 'a')], [[500, 2000]]);
    expect(t.cuts).toMatchObject([{ atMs: 2000, about: true }]);
  });

  it('two originals over one sound: the second has no place, and its time is not guessed', () => {
    const t = over([opened(1000, 1, 'source', 'a'), text(1000, 1, 'One.'), closed(2600, 1, 'a'), opened(2600, 2, 'source', 'b'), text(2600, 2, 'Two.'), closed(2600, 2, 'b')], [[500, 2000]]);
    expect(t.cuts).toHaveLength(1);
    expect(t.rows[1]).toMatchObject({ source: 'Two.', spokenFromMs: null, spokenToMs: null });
  });

  it('the end of a word is not speech that goes on', () => {
    const f = fixture('soniox-cut');
    const until = (ms: number) => buildTimeline(f.try, recordingWith([[500, ms]], 6000)).cuts[0].midSentence;
    expect(until(2640)).toBe(false);
    expect(until(3000)).toBe(true);
  });

  it('words are placed by the run’s own chunk', () => {
    expect(build('soniox-cut', () => ({ chunkMs: 40 })).cuts[0].atMs).toBe(2440);
  });

  it('a cut inside a hold is the service’s, and the release keeps its own line', () => {
    const t = build('push-to-talk', (own) => ({
      trace: own.trace.map((e) => (e.at === 13_100 ? { ...e, at: 12_700 } : e)),
    }));
    expect(t.cuts.slice(0, 2)).toMatchObject([{ atMs: 2500, kind: 'service', row: 1 }, { atMs: 2800, kind: 'release', row: 1 }]);
  });

  it('a row that opens after the release puts the line at the release', () => {
    const withOpen = (at: number) => build('push-to-talk', () => ({ ranMs: 3200, heard: [], trace: [opened(at, 1, 'source', 'i1')] }));
    expect(build('push-to-talk', () => ({ ranMs: 3200, heard: [], trace: [] })).cuts).toEqual([]);
    expect(withOpen(3000).cuts).toMatchObject([{ atMs: 2800, kind: 'release', row: 1 }]);
  });

  it('a key still down draws no release', () => {
    expect(build('push-to-talk', asOf(2400)).cuts).toEqual([]);
  });

  it('a recording with presses, tried in automatic mode, was heard whole', () => {
    const t = build('push-to-talk', planned({ turnMode: 'auto' }));
    expect(t.held).toEqual([]);
    expect(t.speech).toHaveLength(3);
    expect(t.cuts.every((c) => c.kind === 'service')).toBe(true);
  });

  it('an original taken back is no row', () => {
    const t = over([opened(1000, 1, 'source', 'a'), text(1000, 1, 'One'), text(1500, 1, '', { heard: { pieces: [], stableLen: 0 } }), closed(1500, 1, 'a')], [[500, 1200]]);
    expect(t).toMatchObject({ rows: [], cuts: [] });
    // Nor does it take the translation of the one after it.
    const after = over([
      opened(1000, 1, 'source'), text(1000, 1, '', { heard: { pieces: [], stableLen: 0 } }), closed(1500, 1),
      opened(2000, 2, 'source'), text(2000, 2, 'Two.'), closed(3000, 2), opened(3100, 3, 'translation'), text(3100, 3, '二。'),
    ], [[500, 1200], [1900, 2900]]);
    expect(after.rows.map((r) => [r.source, r.target])).toEqual([['Two.', '二。']]);
  });
});

describe('buildTimeline — waits', () => {
  it('gaps under 100 ms are not drawn', () => {
    // Its clip came at 3700 and played at 3750.
    expect(lane(build('soniox-cut'), 'queue')).toEqual([[6000, 6500]]);
    const t = over([opened(1000, 1, 'source', 'a'), text(1000, 1, 'One.'), closed(2090, 1, 'a'), opened(2050, 2, 'translation', 'a'), text(2050, 2, '一。'), { at: 12_099, leg: 'speaker', kind: 'audio', ref: 2, samples: 2400, silent: false }], [[500, 2000]]);
    expect(lane(t, 'service')).toEqual([]);
  });

  it('a translation complete before the speech ends draws no block', () => {
    const early = build('soniox-cut', (t) => ({ trace: t.trace.map((e) => (e.at === 13_300 ? { ...e, at: 12_450 } : e)).sort((a, b) => a.at - b.at) }));
    expect(lane(early, 'understand', 'row')).toEqual([[5000, 5600, 3]]);
  });

  it('a voice that gathers the sentence first waits for words, then for the engine', () => {
    const piece = { ref: 4, receivedAt: 15_200, completeAt: 15_600, freeAt: 15_900, firstAudioAt: 16_000 };
    const t = build('soniox-cut', (own) => ({ trace: own.trace.map((e) => (e.kind === 'speechPiece' && e.payload.ref === 4 ? { ...e, payload: piece } : e)) }));
    expect(lane(t, 'wait').slice(1)).toEqual([[5200, 5600]]);
    expect(lane(t, 'queue', 'part')[0]).toEqual([5600, 5900, 'before-voice']);
    expect(lane(t, 'voice').slice(1)).toEqual([[5900, 6000]]);
  });

  it('a voice that speaks before it has every word ends the wait with its first sound', () => {
    const t = build('soniox-cut', (own) => ({ trace: own.trace.map((e) => (e.kind === 'speechPiece' && e.payload.ref === 2 ? { ...e, payload: { ...e.payload, firstAudioAt: 12_800 } } : e)) }));
    expect(lane(t, 'wait')).toEqual([[2000, 2800]]);
    expect(lane(t, 'voice')).toEqual([[5600, 6000]]);
  });

  it('two pieces of one row are two sounds, each with its own queue', () => {
    const piece = (firstAudioAt: number, range: [number, number]) => entry(firstAudioAt - 10_000, 'speechPiece', { ref: 2, range, receivedAt: 13_400, freeAt: 13_400, completeAt: 13_400, firstAudioAt });
    const t = build('soniox-cut', (own) => ({ trace: [...own.trace.filter((e) => e.kind !== 'speechPiece'), piece(13_700, [0, 3]), piece(13_800, [3, 7])], heard: own.heard.slice(0, 2) }));
    expect(lane(t, 'heard')).toEqual([[3750, 5000], [5000, 6500]]);
    expect(lane(t, 'queue')).toEqual([[3800, 5000]]);
    expect(lane(t, 'voice', 'target')).toEqual([[3400, 3700, '会議を'], [3400, 3800, '変更して']]);
  });
});

describe('buildTimeline — rows', () => {
  it('rows without an origin pair in order of opening, and an origin may come with the close', () => {
    const t = over([
      opened(1000, 1, 'source'), text(1000, 1, 'One.'), closed(2100, 1), opened(2200, 2, 'translation'), text(2200, 2, '一。'),
      opened(3000, 3, 'source'), text(3000, 3, 'Two.'), closed(4100, 3), opened(4200, 4, 'translation'), text(4200, 4, '二。'),
      opened(5000, 5, 'source', 'q'), text(5000, 5, 'Three.'), opened(5200, 6, 'translation'), text(5200, 6, '三。'), closed(6000, 6, 'q'),
      opened(6100, 7, 'source'), text(6100, 7, 'Four.'), closed(6200, 7, 'r'), opened(6300, 8, 'translation', 'r'), text(6300, 8, '四。'),
    ], [[500, 2000], [2500, 4000]]);
    expect(t.rows.map((r) => [r.source, r.target])).toEqual([['One.', '一。'], ['Two.', '二。'], ['Three.', '三。'], ['Four.', '四。']]);
  });

  it('sound that belongs to no row is heard all the same', () => {
    const t = over([], [[500, 2000]], { heard: [clip(undefined, 2500, 2500, 3000)] });
    expect(t.blocks).toEqual([{ lane: 'heard', fromMs: 2500, toMs: 3000 }]);
  });

  it('the other side’s rows are not this try’s', () => {
    const t = build('soniox-cut', (own) => ({ trace: own.trace.map((e) => ({ ...e, leg: 'participant' as const })), heard: [] }));
    expect(t.rows).toEqual([]);
  });

  it('the user’s own voice between the holds is heard, and told apart', () => {
    const t = build('push-to-talk', (own) => ({ plan: { ...own.plan, turnMode: 'push-to-translate' }, played: [
      ...[0, 1].map((n) => ({ feed: 'passthrough' as const, atMs: 13_000 + n * 100, pcm: new Int16Array(2400) })),
      { feed: 'speaker' as const, atMs: 13_500, pcm: new Int16Array(2400) },
    ] }));
    expect(t.blocks.filter((b) => b.original)).toEqual([{ lane: 'heard', fromMs: 3000, toMs: 3200, original: true }]);
  });
});

describe('buildTimeline — while a try runs', () => {
  it('shows what came so far, and nothing that is still to come', () => {
    const t = build('soniox-cut', asOf(3000));
    expect(t.cuts).toEqual([]);
    expect(t.blocks).toEqual([]);
    expect(t.speech).toEqual([{ startMs: 500, endMs: 2500 }]);
    expect(t.rows).toMatchObject([{ ref: 1, source: 'We moved the meeting to', spokenFromMs: 500, spokenToMs: null }]);
  });

  it('a polish under way grows', () => {
    expect(lane(build('polish', asOf(3700)), 'polish')).toEqual([[3400, 3700]]);
  });

  it('every moment of every fixture gives blocks that run forwards, in lanes that are there', () => {
    for (const name of ['soniox-cut', 'separate-stages', 'service-speaks', 'stream', 'polish', 'push-to-talk', 'text-only', 'voice-fails'] as const) {
      for (let ms = 0; ms <= 9000; ms += 450) {
        const t = build(name, asOf(ms));
        for (const b of t.blocks) {
          expect(t.lanes, `${name} at ${ms}`).toContain(b.lane);
          expect(b.toMs, `${name} at ${ms}`).toBeGreaterThanOrEqual(b.fromMs);
        }
      }
    }
  });

  describe('the recording is read once', () => {
    beforeEach(() => { vi.restoreAllMocks(); });

    it('while its samples are the same, also through a new view of them', () => {
      const spy = vi.spyOn(speech, 'soundSpans');
      const f = fixture('soniox-cut');
      buildTimeline(f.try, f.recording);
      buildTimeline(f.try, { ...f.recording, pcm: f.recording.pcm.subarray(0) });
      expect(spy).toHaveBeenCalledTimes(1);
      buildTimeline(f.try, { ...f.recording, pcm: f.recording.pcm.subarray(0, 48_000) });
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });

  it('time grows with the trace, not with its square', () => {
    const long = (n: number) => {
      const trace: TraceEntry[] = [];
      const heard: HeardClip[] = [];
      for (let i = 0; i < n; i++) {
        const [at, src, tr] = [i * 20, i * 2 + 1, i * 2 + 2];
        trace.push(opened(at, src, 'source', `u${i}`), text(at, src, 'One'), closed(at + 1, src), opened(at + 2, tr, 'translation', `u${i}`), text(at + 2, tr, '一'), closed(at + 3, tr));
        heard.push(clip(tr, at + 5, at + 5, at + 15));
      }
      const own = fixture('service-speaks').try;
      const recording = recordingWith([[500, 2000]], 2000);
      const t = { ...own, trace, heard };
      buildTimeline(t, recording);
      const times = Array.from({ length: 5 }, () => { const from = performance.now(); buildTimeline(t, recording); return performance.now() - from; });
      return Math.min(...times);
    };
    // Sixteen times the trace: 256 times the time if it were quadratic.
    expect(long(16_000) / long(1_000)).toBeLessThan(80);
  });
});
