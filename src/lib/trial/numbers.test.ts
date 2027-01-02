import { describe, expect, it } from 'vitest';
import { fixture, recordingWith, type FixtureName } from './fixtures/load';
import { numbersOf } from './numbers';
import { buildTimeline } from './timeline';
import type { HeardClip, TraceEntry, Try } from './types';

const of = (name: FixtureName, change: (t: Try) => Partial<Try> = () => ({})) => {
  const f = fixture(name);
  return buildTimeline({ ...f.try, ...change(f.try) }, f.recording);
};

describe('numbersOf', () => {
  it('a service that cuts', () => {
    expect(numbersOf(of('soniox-cut'))).toEqual({
      firstMs: 3350, averageMs: 3375, about: false, longestGapMs: null, afterReleaseMs: null, afterStopMs: 3100, cuts: 2,
    });
  });

  it('estimated cuts make the average about', () => {
    expect(numbersOf(of('separate-stages'))).toMatchObject({ averageMs: 3620, about: true });
  });

  it('a row without sound is left out of the average', () => {
    expect(numbersOf(of('voice-fails'))).toMatchObject({ firstMs: 3350, averageMs: 3350, cuts: 2 });
  });

  it('no heard sound gives null numbers', () => {
    expect(numbersOf(of('voice-fails', () => ({ heard: [] })))).toEqual({
      firstMs: null, averageMs: null, about: false, longestGapMs: null, afterReleaseMs: null, afterStopMs: null, cuts: 2,
    });
    expect(numbersOf(of('stream', () => ({ heard: [] })))).toMatchObject({ firstMs: null, longestGapMs: null, afterStopMs: null });
  });

  it('a recording without speech gives null numbers', () => {
    expect(numbersOf(buildTimeline(fixture('stream').try, recordingWith([], 3000)))).toMatchObject({ firstMs: null, longestGapMs: null, afterStopMs: null });
  });

  it('the longest gap leaves out the speaker’s own pauses', () => {
    // No sound from 3100 to 5100, of which the user spoke from 3600 on.
    expect(numbersOf(of('stream'))).toMatchObject({ longestGapMs: 1500, averageMs: null, cuts: 0 });
  });

  it('speech on both sides of a pause adds up within one gap, and not across two', () => {
    const t = of('stream');
    const span = (startMs: number, endMs: number) => ({ startMs, endMs });
    const sound = (fromMs: number, toMs: number) => ({ lane: 'heard' as const, fromMs, toMs });
    const gaps = (blocks: ReturnType<typeof sound>[]) => numbersOf({ ...t, blocks, speech: [span(0, 1500), span(2000, 6000)] }).longestGapMs;
    expect(gaps([sound(500, 1000), sound(3000, 3100)])).toBe(1500);
    expect(gaps([sound(500, 1000), sound(1400, 2100), sound(3000, 3100)])).toBe(900);
  });

  it('numbers up to a shared stretch', () => {
    expect(numbersOf(of('soniox-cut'), 4500)).toEqual({
      firstMs: 3350, averageMs: 3350, about: false, longestGapMs: null, afterReleaseMs: null, afterStopMs: 0, cuts: 1,
    });
    expect(numbersOf(of('soniox-cut'), 3000)).toMatchObject({ firstMs: null, averageMs: null });
  });

  it('a row without a place counts in the stretch it began in', () => {
    const t = of('soniox-cut');
    const rows = t.rows.map((r) => ({ ...r, spokenToMs: null }));
    expect(rows.map((r) => r.openedMs)).toEqual([1100, 3900]);
    expect([3000, 3900, Infinity].map((ms) => numbersOf({ ...t, rows }, ms).cuts)).toEqual([1, 2, 2]);
  });

  it('a sound without a row counts for first and after-you-stop, not the average', () => {
    const alone = of('service-speaks', (t) => ({ heard: [{ ...t.heard[0], ref: undefined }, t.heard[2], { ...t.heard[2], ref: undefined, startAt: 17_000, endAt: 18_000 }] }));
    expect(numbersOf(alone)).toMatchObject({ firstMs: 2600, averageMs: 2900, afterStopMs: 3500 });
  });

  it('push modes: a hold whose translation was heard before the release was not waited for', () => {
    const f = fixture('push-to-talk');
    const t = of('push-to-talk');
    const second = t.rows[1].heardFromMs!;
    // The first hold's translation begins 100 ms before its release, and the next sound is the second's.
    const early = { ...t, rows: t.rows.map((r, i) => (i === 0 ? { ...r, heardFromMs: t.cuts[0].atMs - 100 } : r)), blocks: t.blocks.map((b) => (b.lane === 'heard' && b.row === t.rows[0].ref ? { ...b, fromMs: t.cuts[0].atMs - 100 } : b)) };
    expect(f.recording.presses.length).toBeGreaterThan(1);
    expect(numbersOf(early).afterReleaseMs).toBe((second - t.cuts[1].atMs) / 2);
    // One that was never heard has no wait to count.
    expect(numbersOf({ ...early, rows: t.rows.map((r, i) => (i === 0 ? { ...r, heardFromMs: null } : r)), blocks: early.blocks.filter((b) => b.row !== t.rows[0].ref) }).afterReleaseMs).toBe(second - t.cuts[1].atMs);
  });

  it('push modes: a sound past the stretch does not hide the one of the same hold within it', () => {
    const t = of('push-to-talk');
    const [first] = t.rows;
    const { atMs } = t.cuts.find((c) => c.kind === 'release' && c.row === first.ref)!;
    const from = first.heardFromMs!;
    // The hold ended with a second row, which is heard after the stretch.
    const late = { ...first, ref: 99, heardFromMs: from + 3000, heardToMs: from + 4000 };
    const rows = [first, late, ...t.rows.slice(1)];
    const cuts = t.cuts.map((c) => (c.row === first.ref && c.kind === 'release' ? { ...c, row: 99 } : c));
    expect(numbersOf({ ...t, rows, cuts }, from + 1000).afterReleaseMs).toBe(from - atMs);
  });

  it('push modes: from each release to the sound of what was said last', () => {
    expect(numbersOf(of('push-to-talk'))).toMatchObject({ afterReleaseMs: 800, averageMs: 3150, afterStopMs: 2400 });
  });

  describe('push modes: a hold that ends with words nobody translated', () => {
    /** Each hold: pressed, released, and its segments: where one ends, and when its translation is heard. */
    const holds = (all: { from: number; to: number; said: { to: number; heard?: number }[] }[]) => {
      const f = fixture('push-to-talk');
      const at = (ms: number) => f.try.startedAt - f.try.chunkMs + ms;
      const trace: TraceEntry[] = [];
      const heard: HeardClip[] = [];
      const sound: [number, number][] = [];
      let ref = 0;
      for (const { from, said } of all) {
        let startMs = from;
        for (const { to, heard: fromMs } of said) {
          const [source, translation, origin] = [++ref, ++ref, `o${ref}`];
          const text = fromMs === undefined ? 'um' : 'One.';
          const end = [{ at: 0, len: text.length, startAt: at(startMs), endAt: at(to) }];
          const add = (ms: number, kind: string, payload: object) => trace.push({ at: at(ms), leg: 'speaker', kind, payload } as TraceEntry);
          add(to, 'segmentOpened', { ref: source, side: 'source', origin });
          add(to, 'segmentText', { ref: source, text, heard: { pieces: end, stableLen: text.length } });
          add(to + 50, 'segmentClosed', { ref: source, origin });
          if (fromMs !== undefined) {
            add(to + 60, 'segmentOpened', { ref: translation, side: 'translation', origin });
            add(to + 60, 'segmentText', { ref: translation, text: '一。' });
            heard.push({ leg: 'speaker', voice: 'speaker', ref: translation, index: 0, arrivedAt: at(fromMs), startAt: at(fromMs), endAt: at(fromMs + 300) });
          }
          sound.push([startMs, to]);
          startMs = to + 300;
        }
      }
      const presses = all.map(({ from, to }) => ({ downMs: from - f.try.chunkMs, upMs: to - f.try.chunkMs }));
      return numbersOf(buildTimeline({ ...f.try, trace, heard, ranMs: 12_000 }, recordingWith(sound, 12_000, presses))).afterReleaseMs;
    };

    it('waited for the last one that was heard', () => {
      expect(holds([{ from: 500, to: 2600, said: [{ to: 1800, heard: 3100 }, { to: 2500 }] }])).toBe(500);
    });

    it('each of several holds for its own', () => {
      const first = { from: 500, to: 2600, said: [{ to: 1800, heard: 3100 }, { to: 2500 }] };
      expect(holds([first, { from: 4000, to: 6000, said: [{ to: 5000, heard: 6500 }, { to: 5900, heard: 6900 }] }])).toBe((500 + 900) / 2);
      // A hold of which nothing was heard takes nothing from the one before.
      expect(holds([first, { from: 4000, to: 6000, said: [{ to: 5900 }] }])).toBe(500);
    });
  });

  it('the user’s own voice is no translated sound', () => {
    const t = of('push-to-talk', (own) => ({ played: [{ feed: 'passthrough', atMs: own.startedAt + 100, pcm: new Int16Array(7200) }] }));
    expect(numbersOf(t)).toEqual(numbersOf(of('push-to-talk')));
  });

  it('text only: shown in place of heard', () => {
    expect(numbersOf(of('text-only'))).toMatchObject({ firstMs: 1400, averageMs: 1850, afterStopMs: 700 });
  });
});
