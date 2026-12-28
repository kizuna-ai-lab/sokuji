import { describe, expect, it } from 'vitest';
import type { SegmentId } from '../conversation/types';
import type { Entry, Row } from '../projection/types';
import { bigSide, focusItems, formatClock, playedChars, type FocusBlock } from './focus';
import type { LegFilters } from './filter';

const BOTH: LegFilters = { speaker: 'both', participant: 'both' };

function row(segmentId: string, side: Row['side'], text: string, extra: Partial<Row> = {}): Row {
  return { key: `${segmentId}:0`, segmentId: segmentId as SegmentId, side, start: 0, end: text.length, text, final: true, ...extra };
}

function exchange(id: string, source: Row[], translation: Row[], extra: Partial<Extract<Entry, { kind: 'exchange' }>> = {}): Entry {
  return {
    kind: 'exchange', id, leg: 'speaker', languages: { source: 'zh', target: 'en' }, pairing: 'stated', source, translation, t: 1000, ...extra,
  };
}

const notice: Entry = { kind: 'notice', id: 'n1', leg: 'speaker', severity: 'error', message: 'Oops', at: 5 };

function blocks(items: ReturnType<typeof focusItems>): FocusBlock[] {
  return items.filter((i): i is FocusBlock => i.kind === 'exchange');
}

describe('focusItems', () => {
  it('draws one exchange as one block: its source joined and trimmed, then its translation', () => {
    const e = exchange('e1', [
      row('s1', 'source', 'Hello ', { key: 's1:0', end: 6 }),
      row('s1', 'source', 'there. ', { key: 's1:1', start: 6, end: 13 }),
    ], [row('t1', 'translation', ' 你好。')]);
    const [b] = blocks(focusItems([e], BOTH));
    expect(b).toMatchObject({ kind: 'exchange', key: 'e1', leg: 'speaker', t: 1000, mode: 'both' });
    expect(b.lines.map((l) => [l.side, l.text])).toEqual([['source', 'Hello there.'], ['translation', '你好。']]);
  });

  it('joins the rows of different segments with a space only where the script wants one', () => {
    const latin = exchange('e1', [row('a', 'source', 'Hi.'), row('b', 'source', 'Yes')], []);
    const cjk = exchange('e2', [row('c', 'source', '今日は。'), row('d', 'source', 'いい天気')], []);
    const [l, c] = blocks(focusItems([latin, cjk], BOTH));
    expect(l.lines[0].text).toBe('Hi. Yes');
    expect(c.lines[0].text).toBe('今日は。いい天気');
  });

  it('shows only the sides the leg’s filter shows, and no block for a leg set to none', () => {
    const e = exchange('e1', [row('s', 'source', 'A')], [row('t', 'translation', 'B')]);
    const p = exchange('e2', [row('s2', 'source', 'C')], [row('t2', 'translation', 'D')], { leg: 'participant' });
    const items = focusItems([e, p], { speaker: 'translation', participant: 'none' });
    expect(items).toHaveLength(1);
    const [b] = blocks(items);
    expect(b.mode).toBe('translation');
    expect(b.lines.map((l) => l.side)).toEqual(['translation']);
  });

  it('emits no block while the shown sides have no text yet', () => {
    expect(focusItems([exchange('e1', [], [row('t', 'translation', 'B')])], { speaker: 'source', participant: 'both' })).toEqual([]);
    expect(focusItems([exchange('e1', [row('s', 'source', '  ')], [])], BOTH)).toEqual([]);
  });

  it('passes notices through in place under every filter', () => {
    const e = exchange('e1', [row('s', 'source', 'A')], []);
    for (const f of ['both', 'none', 'source', 'translation'] as const) {
      const items = focusItems([notice, e], { speaker: f, participant: f });
      expect(items[0]).toEqual({ kind: 'notice', notice });
    }
  });

  it('numbers the person on a labelled leg', () => {
    const a = exchange('e1', [row('s1', 'source', 'A', { person: 'x' })], []);
    const b = exchange('e2', [row('s2', 'source', 'B', { person: 'y' })], []);
    const [ba, bb] = blocks(focusItems([a, b], BOTH));
    expect(ba.person).toBe(1);
    expect(bb.person).toBe(2);
    const [solo] = blocks(focusItems([a], BOTH));
    expect(solo.person).toBeUndefined();
  });

  it('keeps an unchanged block’s object, and makes a new one only for the exchange that changed', () => {
    const e1 = exchange('e1', [row('s1', 'source', 'A')], [row('t1', 'translation', 'B')]);
    const e2 = exchange('e2', [row('s2', 'source', 'C')], []);
    const first = focusItems([notice, e1, e2], BOTH);
    const e2b = exchange('e2', [row('s2', 'source', 'C more', { final: false })], []);
    const second = focusItems([notice, e1, e2b], BOTH, first);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).not.toBe(first[2]);
    expect(focusItems([notice, e1, e2b], BOTH, second)[2]).toBe(second[2]);
  });

  it('makes a new block when a translation goes into polish or gets its original, its words unchanged', () => {
    const e = (extra: Partial<Row>) => exchange('e1', [row('s1', 'source', 'A')], [row('t1', 'translation', 'B', { final: false, ...extra })]);
    const first = focusItems([e({})], BOTH);
    const polishing = focusItems([e({ polishing: true })], BOTH, first);
    expect(polishing[0]).not.toBe(first[0]);
    const polished = focusItems([e({ polishedFrom: 'b' })], BOTH, polishing);
    expect(polished[0]).not.toBe(polishing[0]);
    expect(focusItems([e({ polishedFrom: 'b' })], BOTH, polished)[0]).toBe(polished[0]);
  });

  it('takes a line’s language from its first row, else from the leg', () => {
    const e = exchange('e1', [row('s', 'source', 'A', { language: 'ja' })], [row('t', 'translation', 'B')]);
    const [b] = blocks(focusItems([e], BOTH));
    expect(b.lines.map((l) => l.language)).toEqual(['ja', 'en']);
    const [d] = blocks(focusItems([exchange('e2', [row('s2', 'source', 'C')], [])], BOTH));
    expect(d.lines[0].language).toBe('zh');
  });

  it('calls a line final only when every row is', () => {
    const e = exchange('e1', [row('a', 'source', 'A'), row('b', 'source', 'B', { final: false })], [row('t', 'translation', 'C')]);
    const [b] = blocks(focusItems([e], BOTH));
    expect(b.lines.map((l) => l.final)).toEqual([false, true]);
  });
});

describe('bigSide', () => {
  it('follows the emphasis when both sides show, and the side shown otherwise', () => {
    expect(bigSide('both', 'translation')).toBe('translation');
    expect(bigSide('both', 'source')).toBe('source');
    expect(bigSide('source', 'translation')).toBe('source');
    expect(bigSide('translation', 'source')).toBe('translation');
  });
});

describe('playedChars', () => {
  const lit = (o: Record<string, number>) => new Map(Object.entries(o)) as unknown as ReadonlyMap<SegmentId, number>;

  it('counts from the trimmed start', () => {
    expect(playedChars([row('a', 'translation', ' Hi ')], lit({ a: 2 }))).toBe(1);
  });

  it('counts an earlier segment whole once a later one is playing', () => {
    const rows = [row('a', 'translation', '今日は。'), row('b', 'translation', 'いい天気')];
    expect(playedChars(rows, lit({ a: 4, b: 3 }))).toBe(4 + 3);
    // The karaoke state holds only what is playing now: an earlier segment is no longer in it.
    expect(playedChars(rows, lit({ b: 3 }))).toBe(4 + 3);
  });

  it('counts the separator between two segments once the later one is playing', () => {
    expect(playedChars([row('a', 'translation', 'Hi.'), row('b', 'translation', 'Yes')], lit({ b: 2 }))).toBe(3 + 1 + 2);
  });

  it('is 0 when nothing is lit', () => {
    expect(playedChars([row('a', 'translation', 'Hello')], lit({}))).toBe(0);
  });

  it('clamps to the text', () => {
    expect(playedChars([row('a', 'translation', 'Hello')], lit({ a: 99 }))).toBe(5);
  });
});

describe('formatClock', () => {
  it('is HH:MM in local time', () => {
    const d = new Date(2026, 0, 2, 9, 5, 30);
    expect(formatClock(d.getTime())).toBe('09:05');
  });
});

describe('focusItems — the line’s stable point', () => {
  const stableOf = (source: Row[]) => blocks(focusItems([exchange('e', source, [])], BOTH))[0].lines[0].stable;
  const open = (id: string, text: string, stableEnd: number, extra: Partial<Row> = {}) =>
    row(id, 'source', text, { final: false, stableEnd, ...extra });

  it('takes the row the stable point falls in when one open segment spans several rows', () => {
    expect(stableOf([
      open('a', 'Hello there. ', 13, { key: 'a:0' }),
      open('a', 'How are you', 15, { key: 'a:1', start: 13, end: 24 }),
    ])).toBe(15);
  });

  it('counts a closed segment before the open one, and the space joining them', () => {
    expect(stableOf([row('o', 'source', 'Older'), open('n', ' Hello world', 6, { end: 12 })])).toBe(11);
  });

  it('takes the last open run that is not settled whole', () => {
    expect(stableOf([open('o1', 'Hello', 5), open('o2', 'world', 2)])).toBe(8);
  });

  it('joins CJK runs without a space', () => {
    expect(stableOf([row('c', 'source', '今日は。'), open('d', 'いい天気', 2)])).toBe(6);
  });

  it('states no stable point when every open row is settled whole or none is open', () => {
    expect(stableOf([open('a', 'Hello', 5)])).toBeUndefined();
    expect(stableOf([row('a', 'source', 'Hello')])).toBeUndefined();
  });
});
