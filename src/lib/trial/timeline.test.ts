import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, recordingWith, type FixtureName } from './fixtures/load';
import { numbersOf } from './numbers';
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
    expect(lane(t, 'understand', 'part', 'governs')).toEqual([[2500, 3400, 'cut-wait', 'cut'], [5000, 5700, 'cut-wait', 'cut']]);
    expect(lane(t, 'wait', 'governs')).toEqual([[2100, 3500, 'wait']]);
    expect(lane(t, 'voice')).toEqual([[3500, 3800], [5700, 6100]]);
    expect(lane(t, 'queue', 'part', 'governs')).toEqual([[6100, 6600, 'before-playing', 'speed']]);
    expect(lane(t, 'heard', 'row', 'target')).toEqual([[3850, 6600, 1, '会議を変更して'], [6600, 8100, 3, '金曜の十時にしました。']]);
    expect(t.rows).toMatchObject([
      { ref: 1, spokenFromMs: 500, spokenToMs: 2500, about: false, heardFromMs: 3850, heardToMs: 6600 },
      { ref: 3, spokenFromMs: 3200, spokenToMs: 5000, about: false, heardFromMs: 6600, heardToMs: 8100 },
    ]);
    expect(t.lengthMs).toBe(13_100);
  });

  it('separate-stages: each unit has its lane, and the voice’s queue comes before it', () => {
    const t = build('separate-stages');
    // This voice never waits for words: the lane is absent, not empty.
    expect(t.lanes).toEqual(['speech', 'recognise', 'translate', 'voice', 'queue', 'heard']);
    expect(lane(t, 'recognise', 'part', 'governs')).toEqual([[2300, 3100, 'cut-wait', undefined], [5200, 6000, 'cut-wait', undefined]]);
    expect(lane(t, 'translate')).toEqual([[3100, 3500], [6000, 6250]]);
    expect(lane(t, 'queue', 'part')).toEqual([[6250, 6500, 'before-voice']]);
    expect(lane(t, 'voice')).toEqual([[3500, 4100], [6500, 7000]]);
    expect(lane(t, 'heard')).toEqual([[4120, 5600], [7020, 8100]]);
  });

  it('service-speaks: one lane from the end of the speech to the sound, with a tick at the first text', () => {
    const t = build('service-speaks');
    expect(t.lanes).toEqual(['speech', 'service', 'queue', 'heard']);
    expect(lane(t, 'service', 'part', 'governs', 'tickMs')).toEqual([
      [2000, 2800, 'cut-wait', 'cut', undefined], [2800, 3000, undefined, undefined, 2800],
      [4600, 5350, 'cut-wait', 'cut', undefined], [5350, 5700, undefined, undefined, 5500],
    ]);
    expect(lane(t, 'heard')).toEqual([[3000, 5000], [5700, 6600]]);
  });

  it('stream: what was said, written, translated and heard, without cuts', () => {
    const t = build('stream');
    expect(t).toMatchObject({ kind: 'stream', lanes: ['speech', 'source-text', 'target-text', 'heard'], cuts: [] });
    expect(lane(t, 'source-text', 'source', 'tickMs')).toEqual([[1000, 1000, 'We moved the', 1000], [1600, 1600, ' meeting.', 1600], [4300, 4300, 'It is on Friday.', 4300]]);
    expect(lane(t, 'target-text', 'target')).toEqual([[1800, 1800, '会議を'], [2400, 2400, '変更しました。'], [5500, 5500, '金曜日です。']]);
    expect(lane(t, 'heard', 'row')).toEqual([[1800, 2300, 1], [2400, 3100, 1], [5100, 5500, undefined], [5500, 6100, 3]]);
  });

  it('polish: its own lane, and no part of the translation’s', () => {
    const t = build('polish');
    expect(t.lanes).toEqual(['speech', 'understand', 'polish', 'voice', 'queue', 'heard']);
    expect(lane(t, 'understand')).toEqual([[2500, 3400]]);
    expect(lane(t, 'polish', 'target', 'governs')).toEqual([[3500, 4100, '会議は変更し', undefined]]);
    expect(lane(build('polish', planned({ tunes: ['polish'] })), 'polish', 'governs')).toEqual([[3500, 4100, 'polish']]);
  });

  it('push-to-talk: the release is the cut, and only held sound counts', () => {
    const t = build('push-to-talk');
    expect(t.held).toEqual([{ startMs: 500, endMs: 2900 }, { startMs: 3700, endMs: 6100 }, { startMs: 6600, endMs: 6800 }]);
    expect(t.speech).toEqual([{ startMs: 500, endMs: 2500 }, { startMs: 3800, endMs: 5600 }]);
    // The third hold was cancelled: no row, no line.
    expect(t.cuts).toEqual([
      { atMs: 2900, about: false, kind: 'release', row: 1, midSentence: false },
      { atMs: 6100, about: false, kind: 'release', row: 3, midSentence: false },
    ]);
    // No setting decides when the user lets go.
    expect(lane(t, 'understand', 'governs')).toEqual([[2500, 3250, undefined], [5600, 6450, undefined]]);
  });

  it('text-only: the lanes end where the translation is shown', () => {
    const t = build('text-only');
    expect(t.lanes).toEqual(['speech', 'understand', 'shown']);
    expect(lane(t, 'shown')).toEqual([[1900, 3400], [5500, 5700]]);
    expect(t.rows[0]).toMatchObject({ heardFromMs: 1900, heardToMs: 3400 });
  });

  it('voice-fails: a row without sound is shown, above what was heard', () => {
    const t = build('voice-fails');
    expect(t.lanes).toEqual(['speech', 'understand', 'wait', 'voice', 'queue', 'shown', 'heard']);
    expect(lane(t, 'shown', 'row')).toEqual([[5500, 5700, 3]]);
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
    const t = over([opened(1000, 1, 'source', 't1'), text(2000, 1, 'One.'), opened(2600, 2, 'translation', 't1'), text(2600, 2, '一。'), closed(6000, 1, 't1'), closed(6000, 2, 't1')], [[500, 2000], [3000, 7000]]);
    expect(t.cuts).toMatchObject([{ atMs: 2000, about: true }]);
  });

  it('answers-by-turns: a turn answered after the next sentence began was cut before that sentence', () => {
    const t = build('answers-by-turns');
    // Each row ends with its own last sound, and the third is not drawn into the fourth.
    expect(t.cuts.map((c) => [c.atMs, c.about])).toEqual([[4740, true], [12_420, true], [17_060, true], [21_240, true]]);
    expect(t.rows[3].spokenFromMs).toBe(18_000);
  });

  it('a service that translates while it listens cuts after the last words it wrote, not where its translation began', () => {
    const during = (closedAt: number) => over([
      opened(900, 1, 'source', 'a'), text(900, 1, 'We moved'), opened(1400, 2, 'translation', 'a'), text(1400, 2, '会議を'), text(2400, 1, 'We moved the meeting.'), text(2600, 2, '会議を変更しました。'),
      closed(closedAt, 1, 'a'), closed(closedAt, 2, 'a'),
    ], [[500, 2000], [3000, 7000]]);
    expect(during(2700).cuts).toMatchObject([{ atMs: 2000, about: true }]);
    // However late it closes: nothing said after its last words is in it.
    expect(during(5000).cuts).toMatchObject([{ atMs: 2000, about: true }]);
  });

  describe('an answer that began before the original was settled', () => {
    /** One sentence answered from `answer` on; its original is first there at `words[0]` and as it stays at `words[1]`. */
    const answered = (words: [number, number], answer: number, closedAt: number, said: [number, number][]) => over([
      opened(words[0], 1, 'source', 'a'), text(words[0], 1, 'One'), opened(answer, 2, 'translation', 'a'), text(answer, 2, '一'), text(words[1], 1, 'One of them.'), closed(closedAt, 1, 'a'), closed(closedAt, 2, 'a'),
    ].sort((x, y) => x.at - y.at), said);

    it('a turn whose transcript comes late ends with the sound before the answer, and the wait for it is seen', () => {
      const t = answered([2200, 3300], 2500, 5500, [[500, 2000], [3000, 7000]]);
      expect(t.cuts).toMatchObject([{ atMs: 2000, about: true }]);
      expect(lane(t, 'service', 'part')).toEqual([[2000, 2600, 'cut-wait'], [2600, 5600, undefined]]);
    });

    it('also when the next sentence was under way by then', () => {
      expect(answered([2200, 3700], 3400, 5500, [[500, 2000], [3000, 7000]]).cuts).toMatchObject([{ atMs: 2000, about: true }]);
      // The transcript may come as a whole, after the answer.
      expect(answered([3700, 3700], 3400, 5500, [[500, 2000], [3000, 7000]]).cuts).toMatchObject([{ atMs: 2000, about: true }]);
    });

    it('a service that translates while it listens: no later than its last words, while the user speaks on', () => {
      expect(answered([900, 2300], 1400, 4900, [[500, 7000]]).cuts).toMatchObject([{ atMs: 2400, about: true }]);
      // A word may be written just before its sound is over.
      expect(answered([900, 2300], 1400, 4900, [[500, 2500], [3000, 7000]]).cuts).toMatchObject([{ atMs: 2500, about: true }]);
    });

    it('a short pause inside a sentence is no end of a turn', () => {
      expect(answered([900, 4000], 1900, 4900, [[500, 1500], [1800, 4000], [5000, 7000]]).cuts).toMatchObject([{ atMs: 4000, about: true }]);
    });

    it('the sentence before is no turn of this one', () => {
      const t = over([
        opened(900, 1, 'source', 'a'), text(1900, 1, 'One.'), closed(2100, 1, 'a'),
        opened(3600, 3, 'source', 'b'), text(3600, 3, 'Two'), opened(4000, 4, 'translation', 'b'), text(4000, 4, '二'), text(5900, 3, 'Two more.'), closed(6500, 3, 'b'),
      ], [[500, 2000], [3000, 6000], [7000, 8000]]);
      expect(t.cuts.map((c) => c.atMs)).toEqual([2000, 6000]);
    });
  });

  it('an original that closes long after its last words ends with them, also before any answer', () => {
    const t = over([opened(900, 1, 'source', 'a'), text(2300, 1, 'One.'), closed(4900, 1, 'a')], [[500, 7000]]);
    expect(t.cuts).toMatchObject([{ atMs: 2400, about: true }]);
  });

  it('a sound that only just began when the words came is the next sentence', () => {
    const t = (from: number) => over([opened(2700, 1, 'source', 'a'), text(2700, 1, 'One.'), closed(2700, 1, 'a')], [[500, 2000], [from, 7000]]).cuts;
    expect(t(2600)).toMatchObject([{ atMs: 2000 }]);
    // Nothing else was said: that sound is all there is.
    expect(over([opened(700, 1, 'source', 'a'), text(700, 1, 'One.'), closed(700, 1, 'a')], [[600, 2000]]).cuts).toMatchObject([{ atMs: 800 }]);
  });

  it('stream times alone place nothing', () => {
    const t = over([opened(1000, 1, 'source', 'a'), text(2000, 1, 'One.', { timing: { startMs: 100, endMs: 900 } }), closed(2600, 1, 'a')], [[500, 2000]]);
    expect(t.cuts).toMatchObject([{ atMs: 2000, about: true }]);
  });

  it('two originals over one sound: the second has no place, and its time is not guessed', () => {
    const t = over([opened(1000, 1, 'source', 'a'), text(2000, 1, 'One.'), closed(2600, 1, 'a'), opened(2600, 2, 'source', 'b'), text(2600, 2, 'Two.'), closed(2600, 2, 'b')], [[500, 2000]]);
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

  describe('a recogniser that places a segment as a whole, with the silence around it', () => {
    // Its letters are spread evenly over it.
    const heard = (from: number, to: number, len: number) => ({
      heard: { pieces: Array.from({ length: len }, (_, at) => ({ at, len: 1, startAt: 9900 + from + ((to - from) * at) / len, endAt: 9900 + from + ((to - from) * (at + 1)) / len })), stableLen: len },
    });
    const said: [number, number][] = [[1000, 3000], [3500, 4600], [6100, 7500]];
    const t = over([
      opened(1600, 1, 'source', 'a'), text(6100, 1, 'One.', heard(400, 6150, 4)), closed(6100, 1, 'a'),
      opened(6600, 2, 'source', 'b'), text(9000, 2, 'Two.', heard(6060, 8900, 4)), closed(9000, 2, 'b'),
    ], said);

    it('the cut is where its sound ended, and the wait for it is seen', () => {
      // The segment reaches 50 ms into the next sentence.
      expect(t.cuts).toMatchObject([{ atMs: 4600, about: false, midSentence: false }, { atMs: 7500, about: false }]);
      expect(lane(t, 'service', 'part')).toEqual([[4600, 6200, 'cut-wait'], [7500, 9100, 'cut-wait']]);
    });

    it('the sentence began with its first sound', () => {
      expect(t.rows.map((r) => r.spokenFromMs)).toEqual([1000, 6060]);
    });

    it('a word alone keeps its place, however short, and a place without sound stays as it was given', () => {
      const one = (from: number, to: number) => over([opened(2000, 1, 'source', 'a'), text(2000, 1, 'Yes', heard(from, to, 3)), closed(2000, 1, 'a')], [[1000, 1100], [1500, 1600]]).cuts;
      expect(one(1500, 1620)).toMatchObject([{ atMs: 1620 }]);
      expect(one(300, 700)).toMatchObject([{ atMs: 700 }]);
    });
  });

  describe('a last word under 0.2 s after a pause, with speech running on', () => {
    const at = (spans: [number, number][]) => ({ heard: { pieces: spans.map(([from, to], i) => ({ at: i, len: 1, startAt: 9900 + from, endAt: 9900 + to })), stableLen: spans.length } });
    const said: [number, number][] = [[500, 2500], [2960, 6000]];
    const cutOf = (spans: [number, number][]) => over([opened(1000, 1, 'source', 'a'), text(3200, 1, 'x'.repeat(spans.length), at(spans)), closed(3200, 1, 'a')], said).cuts;

    it('a service that places each word: the cut is after that word', () => {
      expect(cutOf([[500, 1400], [1500, 2500], [2960, 3100]])).toMatchObject([{ atMs: 3100, about: false }]);
      // In two parts.
      expect(cutOf([[500, 2500], [2960, 3030], [3030, 3100]])).toMatchObject([{ atMs: 3100, about: false }]);
    });

    it('letters spread over a whole segment, its pause included: the last of them are no word there', () => {
      const letter = 40;
      expect(cutOf(Array.from({ length: 65 }, (_, i): [number, number] => [500 + i * letter, 500 + (i + 1) * letter]))).toMatchObject([{ atMs: 2500, about: false }]);
    });
  });

  it('a cut inside a hold is the service’s, and the release keeps its own line', () => {
    const t = build('push-to-talk', (own) => ({
      trace: own.trace.map((e) => (e.at === 13_100 ? { ...e, at: 12_700 } : e)),
    }));
    expect(t.cuts.slice(0, 2)).toMatchObject([{ atMs: 2500, kind: 'service', row: 1 }, { atMs: 2900, kind: 'release', row: 1 }]);
  });

  it('a row that opens after the release puts the line at the release', () => {
    const withOpen = (at: number) => build('push-to-talk', () => ({ ranMs: 3200, heard: [], trace: [opened(at, 1, 'source', 'i1')] }));
    expect(build('push-to-talk', () => ({ ranMs: 3200, heard: [], trace: [] })).cuts).toEqual([]);
    expect(withOpen(3000).cuts).toMatchObject([{ atMs: 2900, kind: 'release', row: 1 }]);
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

describe('buildTimeline — time 0 is when the first sample was spoken, a chunk before it was sent', () => {
  /** A try with a key whose chunks are 171 ms: one row, heard from and to (ms of the recording), and the key's hold as the trial notes it. */
  const spoken = (word: [number, number], downMs: number, upMs: number, exact = true) => {
    const f = fixture('push-to-talk');
    const heard = { pieces: [{ at: 0, len: 4, startAt: 10_000 + word[0] - 171, endAt: 10_000 + word[1] - 171 }], stableLen: 4 };
    const trace = [opened(1000, 1, 'source', 'u1'), text(3100, 1, 'Yes.', exact ? { heard } : {}), closed(3100, 1, 'u1'), opened(3200, 2, 'translation', 'u1'), text(3200, 2, 'はい。', { stableLen: 3 })];
    const t: Try = { ...f.try, chunkMs: 171, trace, heard: [clip(2, 3500, 3500, 4000)] };
    return buildTimeline(t, recordingWith([word], 4000, [{ downMs, upMs }]));
  };

  it('a key let go within a chunk of the last word: the line is after the word, and its sound is whole', () => {
    // The user stops at 2860 of the recording, and lets go 61 ms later.
    const t = spoken([500, 2860], 200, 2750);
    expect(t.rows[0]).toMatchObject({ spokenFromMs: 500, spokenToMs: 2860, heardFromMs: 3671, heardToMs: 4171 });
    expect(t.cuts).toEqual([{ atMs: 2921, about: false, kind: 'release', row: 1, midSentence: false }]);
    expect(t.held).toEqual([{ startMs: 371, endMs: 2921 }]);
    expect(t.speech).toEqual([{ startMs: 500, endMs: 2860 }]);
    expect(lane(t, 'understand')).toEqual([[2860, 3271], [3271, 3371]]);
  });

  it('a short word in a short hold keeps its length and its place', () => {
    expect(spoken([560, 720], 300, 580, false)).toMatchObject({ speech: [{ startMs: 560, endMs: 720 }], rows: [{ spokenFromMs: 560, spokenToMs: 720 }], cuts: [{ atMs: 751, kind: 'release' }] });
    expect(spoken([560, 720], 300, 549, false)).toMatchObject({ speech: [{ startMs: 560, endMs: 720 }], rows: [{ spokenFromMs: 560, spokenToMs: 720 }], cuts: [{ atMs: 720 }] });
  });

  it('a key that was down before the first chunk was sent held all of it', () => {
    expect(spoken([20, 900], 0, 1000)).toMatchObject({ held: [{ startMs: 0, endMs: 1171 }], speech: [{ startMs: 20, endMs: 900 }] });
  });

  it('numbers count from the speech, and from the release as it was', () => {
    expect(numbersOf(spoken([500, 2860], 200, 2750))).toMatchObject({ firstMs: 3171, averageMs: 3171, afterReleaseMs: 750, afterStopMs: 1311 });
  });
});

describe('buildTimeline — a knock before the first word', () => {
  const speechOf = (said: [number, number][], trace: TraceEntry[] = []) => over(trace, said).speech.map((s) => [s.startMs, s.endMs]);

  it('a short sound long before the rest is no speech', () => {
    expect(speechOf([[200, 300], [1500, 1620], [6000, 8000]])).toEqual([[6000, 8000]]);
  });

  it('a word, a sound soon before the rest, and one that stands alone are', () => {
    expect(speechOf([[200, 600], [6000, 8000]])).toHaveLength(2);
    expect(speechOf([[5200, 5300], [6000, 8000]])).toHaveLength(2);
    expect(speechOf([[200, 300]])).toHaveLength(1);
  });

  it('a short sound that words came of was said', () => {
    expect(speechOf([[200, 300], [6000, 8000]], [opened(900, 1, 'source'), text(900, 1, 'Yes.')])).toHaveLength(2);
    // Words need a moment: what comes just before the next sound, or as it begins, is not of it.
    for (const ms of [5900, 6100]) expect(speechOf([[200, 300], [6000, 8000]], [opened(ms, 1, 'source'), text(ms, 1, 'Yes.')])).toHaveLength(2);
    expect(speechOf([[200, 300], [6000, 8000]], [opened(7000, 1, 'source'), text(7000, 1, 'Well,')])).toEqual([[6000, 8000]]);
  });
});

describe('buildTimeline — waits', () => {
  it('gaps under 100 ms are not drawn', () => {
    // Its clip came at 3800 and played at 3850.
    expect(lane(build('soniox-cut'), 'queue')).toEqual([[6100, 6600]]);
    const t = over([opened(1000, 1, 'source', 'a'), text(1900, 1, 'One.'), closed(1990, 1, 'a'), opened(1950, 2, 'translation', 'a'), text(1950, 2, '一。'), { at: 11_999, leg: 'speaker', kind: 'audio', ref: 2, samples: 2400, silent: false }], [[500, 2000]]);
    expect(lane(t, 'service')).toEqual([]);
  });

  it('a translation complete before the speech ends draws no block', () => {
    const early = build('soniox-cut', (t) => ({ trace: t.trace.map((e) => (e.at === 13_300 ? { ...e, at: 12_450 } : e)).sort((a, b) => a.at - b.at) }));
    expect(lane(early, 'understand', 'row')).toEqual([[5000, 5700, 3]]);
  });

  it('a voice that gathers the sentence first waits for words, then for the engine', () => {
    const piece = { ref: 4, receivedAt: 15_200, completeAt: 15_600, freeAt: 15_900, firstAudioAt: 16_000 };
    const t = build('soniox-cut', (own) => ({ trace: own.trace.map((e) => (e.kind === 'speechPiece' && e.payload.ref === 4 ? { ...e, payload: piece } : e)) }));
    expect(lane(t, 'wait').slice(1)).toEqual([[5300, 5700]]);
    expect(lane(t, 'queue', 'part')[0]).toEqual([5700, 6000, 'before-voice']);
    expect(lane(t, 'voice').slice(1)).toEqual([[6000, 6100]]);
  });

  it('a voice that speaks before it has every word ends the wait with its first sound', () => {
    const t = build('soniox-cut', (own) => ({ trace: own.trace.map((e) => (e.kind === 'speechPiece' && e.payload.ref === 2 ? { ...e, payload: { ...e.payload, firstAudioAt: 12_800 } } : e)) }));
    expect(lane(t, 'wait')).toEqual([[2100, 2900]]);
    expect(lane(t, 'voice')).toEqual([[5700, 6100]]);
  });

  it('a pause inside a piece is no queue: it waited for nothing but itself', () => {
    const t = build('soniox-cut', (own) => ({ heard: own.heard.slice(0, 2).map((c, i) => (i === 0 ? { ...c, endAt: c.endAt - 150 } : c)) }));
    expect(lane(t, 'heard')).toHaveLength(2);
    expect(lane(t, 'queue')).toEqual([]);
  });

  it('the silence before a voice’s first word is no queue: nothing was being played', () => {
    const later = (own: Try, ms: number) => ({ heard: own.heard.map((c, i) => (i === 0 ? { ...c, startAt: c.startAt + ms } : c)) });
    const t = build('soniox-cut', (own) => later(own, 250));
    expect(lane(t, 'heard')[0]).toEqual([4100, 6600]);
    expect(lane(t, 'queue')).toEqual([[6100, 6600]]);
  });

  it('a sentence waits until the one before it ended, and not for its own silence after that', () => {
    const t = build('soniox-cut', (own) => ({ heard: own.heard.map((c, i) => (i === own.heard.length - 1 ? { ...c, startAt: c.startAt + 250 } : c)) }));
    expect(lane(t, 'queue')).toEqual([[6100, 6600]]);
  });

  it('two pieces of one row are two sounds, each with its own queue', () => {
    const piece = (firstAudioAt: number, range: [number, number]) => entry(firstAudioAt - 10_000, 'speechPiece', { ref: 2, range, receivedAt: 13_400, freeAt: 13_400, completeAt: 13_400, firstAudioAt });
    const t = build('soniox-cut', (own) => ({ trace: [...own.trace.filter((e) => e.kind !== 'speechPiece'), piece(13_700, [0, 3]), piece(13_800, [3, 7])], heard: own.heard.slice(0, 2) }));
    expect(lane(t, 'heard')).toEqual([[3850, 5100], [5100, 6600]]);
    expect(lane(t, 'queue')).toEqual([[3900, 5100]]);
    expect(lane(t, 'voice', 'target')).toEqual([[3500, 3800, '会議を'], [3500, 3900, '変更して']]);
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
    expect(t.blocks).toEqual([{ lane: 'heard', fromMs: 2600, toMs: 3100 }]);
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
    expect(t.blocks.filter((b) => b.original)).toEqual([{ lane: 'heard', fromMs: 3100, toMs: 3300, original: true }]);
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
    expect(lane(build('polish', asOf(3700)), 'polish')).toEqual([[3500, 3800]]);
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
});
