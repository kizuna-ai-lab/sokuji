// src/lib/share/viewerEntry.test.ts
import { describe, it, expect } from 'vitest';
import type { Entry } from '../projection/types';
import { toViewerEntry } from './viewerEntry';

const row = (key: string, text: string, final: boolean) => ({
  key, segmentId: key.slice(0, key.lastIndexOf(':')), side: 'source' as const, start: 0, end: text.length, text, final, language: 'ja',
});

describe('toViewerEntry', () => {
  it('keeps what a viewer reads and nothing else', () => {
    const entry: Entry = {
      kind: 'exchange', id: 'speaker:s:r1:speaker:1', leg: 'speaker', languages: { source: 'ja', target: 'zh-CN' },
      pairing: 'stated', t: 1000,
      source: [row('r1:speaker:1:0', 'こんにちは', true)],
      translation: [{ ...row('r1:speaker:2:0', '你好', false), side: 'translation' }],
    };
    expect(toViewerEntry(entry)).toEqual({
      id: 'speaker:s:r1:speaker:1', leg: 'speaker', t: 1000, languages: { source: 'ja', target: 'zh-CN' },
      source: [{ key: 'r1:speaker:1:0', text: 'こんにちは', final: true }],
      translation: [{ key: 'r1:speaker:2:0', text: '你好', final: false }],
    });
  });

  it("sends a row's stable length only when it has one", () => {
    const entry: Entry = {
      kind: 'exchange', id: 'speaker:s:r1:speaker:1', leg: 'speaker', languages: { source: 'en', target: 'ja' },
      pairing: 'stated', t: 1,
      source: [
        { ...row('r1:speaker:1:0', 'hello world', false), start: 10, end: 21, stableEnd: 15 },
        { ...row('r1:speaker:1:1', 'abc', false), start: 21, end: 24, stableEnd: 99 },
        { ...row('r1:speaker:1:2', 'abc', false), start: 30, end: 33, stableEnd: 5 },
        row('r1:speaker:1:3', 'tail', false),
      ],
      translation: [],
    };
    const out = toViewerEntry(entry)!.source;
    expect(out.map((r) => r.stable)).toEqual([5, 3, 0, undefined]);
    expect(out[3]).not.toHaveProperty('stable');
  });

  it('leaves notices with the host', () => {
    const notice: Entry = { kind: 'notice', id: 'speaker:n:1', leg: 'speaker', severity: 'error', message: 'x', at: 1 };
    expect(toViewerEntry(notice)).toBeNull();
  });
  it("carries the person's display number when there is one", () => {
    const entry: Entry = {
      kind: 'exchange', id: 'participant:s:r1:participant:1', leg: 'participant', languages: { source: 'en', target: 'ja' },
      pairing: 'stated', t: 1000, source: [row('r1:participant:1:0', 'Hi', true)], translation: [],
    };
    expect(toViewerEntry(entry, 2)).toMatchObject({ person: 2 });
    expect(toViewerEntry(entry)).not.toHaveProperty('person');
  });
});
