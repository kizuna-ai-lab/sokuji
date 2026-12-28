import { describe, it, expect } from 'vitest';
import type { Entry, Row } from '../projection/types';
import type { People } from './people';
import { displayItems, nextNoticeExpiry, shownWhenTranscribing, TRANSIENT_NOTICE_MS, visibleEntries, type LegFilters } from './filter';

const row = (segmentId: string, side: 'source' | 'translation', k = 0, text = 'x'): Row =>
  ({ key: `${segmentId}:${k}`, segmentId, side, start: 0, end: text.length, text, final: true });
const exchange = (id: string, leg: 'speaker' | 'participant', source: Row[], translation: Row[], t = 0): Entry =>
  ({ kind: 'exchange', id, leg, languages: { source: 'en', target: 'ja' }, pairing: 'stated', source, translation, t });
const both: LegFilters = { speaker: 'both', participant: 'both' };
const shape = (items: ReturnType<typeof displayItems>) =>
  items.map((i) => (i.kind === 'notice' ? 'notice' : `${i.row.key}${i.header ? '+h' : ''}${i.endsSegment ? '+e' : ''}`));

const said = (r: Row, person: string): Row => ({ ...r, person });
const numbers = (items: ReturnType<typeof displayItems>) => items.map((i) => (i.kind === 'row' ? i.person ?? null : 'notice'));

describe('displayItems', () => {
  it("draws an exchange's source rows before its translation rows, and opens a header where the leg changes", () => {
    const entries = [
      exchange('a', 'speaker', [row('s1', 'source')], [row('s2', 'translation')]),
      exchange('b', 'speaker', [row('s3', 'source')], []),
      exchange('c', 'participant', [row('p1', 'source')], []),
    ];
    expect(shape(displayItems(entries, both))).toEqual(['s1:0+h+e', 's2:0+e', 's3:0+e', 'p1:0+h+e']);
  });

  it("marks only a segment's last drawn row as its end", () => {
    const entries = [exchange('a', 'speaker', [], [row('s2', 'translation', 0), row('s2', 'translation', 1)])];
    expect(shape(displayItems(entries, both))).toEqual(['s2:0+h', 's2:1+e']);
  });

  it('shows the side a filter asks for, and nothing of a leg filtered to none', () => {
    const entries = [exchange('a', 'speaker', [row('s1', 'source')], [row('s2', 'translation')])];
    expect(shape(displayItems(entries, { ...both, speaker: 'translation' }))).toEqual(['s2:0+h+e']);
    expect(shape(displayItems(entries, { ...both, speaker: 'source' }))).toEqual(['s1:0+h+e']);
    expect(displayItems(entries, { ...both, speaker: 'none' })).toEqual([]);
  });

  it('draws a notice under every filter, and a notice neither opens nor breaks a header group', () => {
    const notice: Entry = { kind: 'notice', id: 'n', leg: 'speaker', severity: 'warning', message: 'w', at: 1 };
    const entries = [
      exchange('a', 'speaker', [row('s1', 'source')], []),
      notice,
      exchange('b', 'speaker', [row('s2', 'source')], []),
    ];
    expect(shape(displayItems(entries, both))).toEqual(['s1:0+h+e', 'notice', 's2:0+e']);
    expect(shape(displayItems(entries, { ...both, speaker: 'none' }))).toEqual(['notice']);
  });

  it('opens a header where the person changes inside a labelled leg, and numbers its rows', () => {
    const entries = [
      exchange('a', 'participant', [said(row('p1', 'source'), '1.1')], [said(row('p2', 'translation'), '1.1')]),
      exchange('b', 'participant', [said(row('p3', 'source'), '1.2')], []),
      exchange('c', 'participant', [said(row('p4', 'source'), '1.2')], []),
    ];
    const items = displayItems(entries, both);
    expect(shape(items)).toEqual(['p1:0+h+e', 'p2:0+e', 'p3:0+h+e', 'p4:0+e']);
    expect(numbers(items)).toEqual([1, 1, 2, 2]);
  });

  it('numbers nothing and opens no extra header while a leg has had one person', () => {
    const entries = [
      exchange('a', 'participant', [said(row('p1', 'source'), '1.1')], []),
      exchange('b', 'participant', [said(row('p2', 'source'), '1.1')], []),
    ];
    const items = displayItems(entries, both);
    expect(shape(items)).toEqual(['p1:0+h+e', 'p2:0+e']);
    expect(numbers(items)).toEqual([null, null]);
  });

  it('re-draws rows already drawn once a second person appears', () => {
    const first = [exchange('a', 'participant', [said(row('p1', 'source'), '1.1')], [])];
    const before = displayItems(first, both);
    const after = displayItems([...first, exchange('b', 'participant', [said(row('p2', 'source'), '1.2')], [])], both, before);
    expect(after[0]).not.toBe(before[0]);
    expect(numbers(after)).toEqual([1, 2]);
  });

  it('opens the person header on the translation side alone too', () => {
    const entries = [
      exchange('a', 'participant', [said(row('p1', 'source'), '1.1')], [said(row('p2', 'translation'), '1.1')]),
      exchange('b', 'participant', [said(row('p3', 'source'), '1.2')], [said(row('p4', 'translation'), '1.2')]),
    ];
    expect(shape(displayItems(entries, { ...both, participant: 'translation' }))).toEqual(['p2:0+h+e', 'p4:0+h+e']);
  });

  it('takes a People that turns labels off', () => {
    const entries = [
      exchange('a', 'participant', [said(row('p1', 'source'), '1.1')], []),
      exchange('b', 'participant', [said(row('p2', 'source'), '1.2')], []),
    ];
    const nobody: People = { labelled: () => false, numberOf: () => undefined };
    const items = displayItems(entries, both, [], nobody);
    expect(shape(items)).toEqual(['p1:0+h+e', 'p2:0+e']);
    expect(numbers(items)).toEqual([null, null]);
  });
});

describe('displayItems — one line per run of whole segments', () => {
  const tr = (id: string, text: string, extra: Partial<Row> = {}): Row => ({ ...row(id, 'translation', 0, text), ...extra });
  const src = (id: string, text: string, extra: Partial<Row> = {}): Row => ({ ...row(id, 'source', 0, text), ...extra });
  const rowItem = (items: ReturnType<typeof displayItems>, i: number) => {
    const item = items[i];
    if (item.kind !== 'row') throw new Error('not a row');
    return item;
  };

  it("joins an exchange's translations into one line under its source, keyed by the first, with no space between Japanese sentences", () => {
    const entries = [exchange('a', 'speaker', [src('s1', 'Hi. How are you? Fine.')], [tr('t1', 'こんにちは。'), tr('t2', '元気？'), tr('t3', 'はい。')])];
    const items = displayItems(entries, both);
    expect(shape(items)).toEqual(['s1:0+h+e', 't1:0+e']);
    const line = rowItem(items, 1);
    expect(line.row).toMatchObject({ key: 't1:0', segmentId: 't1', side: 'translation', start: 0, text: 'こんにちは。元気？はい。', final: true });
    expect(line.row.end).toBe(line.row.text.length);
    expect(line.rows?.map((r) => r.segmentId)).toEqual(['t1', 't2', 't3']);
  });

  it('puts a space between sentences of a space-delimited script, and trims each', () => {
    const entries = [exchange('a', 'participant', [], [tr('t1', ' Are you planning to live here?'), tr('t2', 'Get it sorted quickly. ')])];
    expect(rowItem(displayItems(entries, both), 0).row.text).toBe('Are you planning to live here? Get it sorted quickly.');
  });

  it('leaves a single row as it is, with no `rows`', () => {
    const one = tr('t1', 'Hello.');
    const item = rowItem(displayItems([exchange('a', 'speaker', [], [one])], both), 0);
    expect(item.row).toBe(one);
    expect(item.rows).toBeUndefined();
  });

  it('is open while any of its segments is', () => {
    const entries = [exchange('a', 'speaker', [], [tr('t1', 'A.'), tr('t2', 'B', { final: false })])];
    expect(rowItem(displayItems(entries, both), 0).row.final).toBe(false);
  });

  it('keeps the key of its first row as it grows, so the same bubble grows', () => {
    const first = displayItems([exchange('a', 'speaker', [], [tr('t1', 'A.')])], both);
    const second = displayItems([exchange('a', 'speaker', [], [tr('t1', 'A.'), tr('t2', 'B.')])], both, first);
    expect(rowItem(first, 0).row.key).toBe('t1:0');
    expect(rowItem(second, 0).row.key).toBe('t1:0');
    expect(rowItem(second, 0).row.text).toBe('A. B.');
  });

  it('draws a translation in another language as its own line: it is read into the other ear', () => {
    const entries = [exchange('a', 'speaker', [], [tr('t1', 'こんにちは。'), tr('t2', 'Hello.', { language: 'en' }), tr('t3', 'はい。'), tr('t4', 'いいえ。', { language: 'ja' })])];
    const items = displayItems(entries, both);
    expect(shape(items)).toEqual(['t1:0+h+e', 't2:0+e', 't3:0+e']);
    // A detected language equal to the leg's target is the same language as none detected.
    expect(rowItem(items, 2).rows?.map((r) => r.segmentId)).toEqual(['t3', 't4']);
  });

  it('keeps the rows of a segment the cut split, and joins nothing across them', () => {
    const entries = [exchange('a', 'speaker', [], [tr('t0', 'Z.'), row('t1', 'translation', 0, 'A. '), row('t1', 'translation', 1, 'B.'), tr('t2', 'C.')])];
    expect(shape(displayItems(entries, both))).toEqual(['t0:0+h+e', 't1:0', 't1:1+e', 't2:0+e']);
  });

  it('joins source segments too, and greys only the open tail of the last', () => {
    const entries = [exchange('a', 'speaker', [src('s1', 'Hello.'), src('s2', 'How are you', { final: false, stableEnd: 3 })], [])];
    const line = rowItem(displayItems(entries, both), 0).row;
    expect(line.text).toBe('Hello. How are you');
    expect(line.stableEnd).toBe('Hello. '.length + 3);
    expect(line.final).toBe(false);
  });

  it("draws the rows of two people as two lines (the header stays the exchange's)", () => {
    const entries = [exchange('a', 'participant', [said(src('p1', 'A.'), '1.1'), said(src('p2', 'B.'), '1.2')], [])];
    expect(shape(displayItems(entries, both))).toEqual(['p1:0+h+e', 'p2:0+e']);
  });

  it('reuses a joined line while its rows are unchanged, and not once one changes', () => {
    const build = (t2: string) => [exchange('a', 'speaker', [], [tr('t1', 'A.'), tr('t2', t2)])];
    const first = displayItems(build('B.'), both);
    expect(displayItems(build('B.'), both, first)[0]).toBe(first[0]);
    expect(displayItems(build('C.'), both, first)[0]).not.toBe(first[0]);
  });
});

describe('displayItems — reuse (`previous`)', () => {
  it('reuses the previous item object for a row whose value, header, end flag, time, leg and languages are unchanged, even when the entry object is new', () => {
    const first = displayItems([exchange('a', 'speaker', [row('s1', 'source', 0, 'hello')], [])], both);
    // A fresh exchange and row object, built the same way — as if the segment's
    // group was rebuilt while some other segment grew elsewhere.
    const second = displayItems([exchange('a', 'speaker', [row('s1', 'source', 0, 'hello')], [])], both, first);
    expect(second[0]).toBe(first[0]);
  });

  it("returns a new object when a row's text changed", () => {
    const first = displayItems([exchange('a', 'speaker', [row('s1', 'source', 0, 'hello')], [])], both);
    const second = displayItems([exchange('a', 'speaker', [row('s1', 'source', 0, 'bye')], [])], both, first);
    expect(second[0]).not.toBe(first[0]);
  });

  it('returns a new object when a row goes into polish or comes out with its original, its words unchanged', () => {
    const tr: Row = { ...row('t1', 'translation', 0, 'hello'), final: false };
    const first = displayItems([exchange('a', 'speaker', [], [tr])], both);
    const polishing = displayItems([exchange('a', 'speaker', [], [{ ...tr, polishing: true }])], both, first);
    expect(polishing[0]).not.toBe(first[0]);
    expect(polishing[0].kind === 'row' && polishing[0].row.polishing).toBe(true);
    const polished = displayItems([exchange('a', 'speaker', [], [{ ...tr, polishedFrom: 'hullo' }])], both, polishing);
    expect(polished[0]).not.toBe(polishing[0]);
    expect(polished[0].kind === 'row' && polished[0].row.polishedFrom).toBe('hullo');
  });

  it('returns a new object when a header flips (a leg change above changed)', () => {
    const first = displayItems([exchange('a', 'speaker', [row('s1', 'source')], [])], both);
    // Now another exchange of the same leg opens ahead of it, so s1 no longer opens a header.
    const second = displayItems(
      [exchange('z', 'speaker', [row('s0', 'source')], []), exchange('a', 'speaker', [row('s1', 'source')], [])],
      both,
      first,
    );
    expect(second[1]).not.toBe(first[0]);
  });

  it("returns a new object when a row's endsSegment flips", () => {
    const first = displayItems([exchange('a', 'speaker', [], [row('s2', 'translation', 0), row('s2', 'translation', 1)])], both);
    // The segment grew a third row: the previously-last row no longer ends it.
    const second = displayItems(
      [exchange('a', 'speaker', [], [row('s2', 'translation', 0), row('s2', 'translation', 1), row('s2', 'translation', 2)])],
      both,
      first,
    );
    expect(second[1]).not.toBe(first[1]);
    // The row before it is unaffected and is reused.
    expect(second[0]).toBe(first[0]);
  });

  it('reuses a notice item while its entry is the same object', () => {
    const notice: Entry = { kind: 'notice', id: 'n', leg: 'speaker', severity: 'warning', message: 'w', at: 1 };
    const first = displayItems([notice], both);
    const second = displayItems([notice], both, first);
    expect(second[0]).toBe(first[0]);
  });

  it('does not reuse a notice item when a new entry object arrives, even with the same fields', () => {
    const notice1: Entry = { kind: 'notice', id: 'n', leg: 'speaker', severity: 'warning', message: 'w', at: 1 };
    const notice2: Entry = { ...notice1 };
    const first = displayItems([notice1], both);
    const second = displayItems([notice2], both, first);
    expect(second[0]).not.toBe(first[0]);
  });

  it('behaves as today when called without `previous`', () => {
    const entries = [exchange('a', 'speaker', [row('s1', 'source')], [row('s2', 'translation')])];
    expect(shape(displayItems(entries, both))).toEqual(['s1:0+h+e', 's2:0+e']);
  });
});

describe('transient notices (#481: a lifetime per kind, decided here)', () => {
  const notice = (id: string, at: number, lifetime?: 'transient'): Entry =>
    ({ kind: 'notice', id, leg: 'speaker', severity: 'warning', message: id, at, ...(lifetime ? { lifetime } : {}) });

  it('shows a transient notice for eight seconds', () => {
    expect(TRANSIENT_NOTICE_MS).toBe(8000);
  });

  it('hides a transient notice once its time is up, and keeps every other entry', () => {
    const entries = [notice('a', 1000, 'transient'), notice('b', 1000), exchange('e', 'speaker', [row('s', 'source')], [], 1000)];
    expect(visibleEntries(entries, 1000 + TRANSIENT_NOTICE_MS - 1)).toBe(entries);
    expect(visibleEntries(entries, 1000 + TRANSIENT_NOTICE_MS).map((e) => e.id)).toEqual(['b', 'e']);
  });

  it('names the moment the next transient notice hides, or none', () => {
    const entries = [notice('a', 1000, 'transient'), notice('b', 3000, 'transient'), notice('c', 0)];
    expect(nextNoticeExpiry(entries, 2000)).toBe(1000 + TRANSIENT_NOTICE_MS);
    expect(nextNoticeExpiry(entries, 1000 + TRANSIENT_NOTICE_MS)).toBe(3000 + TRANSIENT_NOTICE_MS);
    expect(nextNoticeExpiry(entries, 3000 + TRANSIENT_NOTICE_MS)).toBeNull();
    expect(nextNoticeExpiry([notice('c', 0)], 0)).toBeNull();
  });
});

describe('shownWhenTranscribing', () => {
  it('shows the original where only translations would show, while transcribing only', () => {
    expect(shownWhenTranscribing('translation', true)).toBe('source');
    expect(shownWhenTranscribing('both', true)).toBe('both');
    expect(shownWhenTranscribing('source', true)).toBe('source');
    expect(shownWhenTranscribing('none', true)).toBe('none');
    expect(shownWhenTranscribing('translation', false)).toBe('translation');
  });
});
