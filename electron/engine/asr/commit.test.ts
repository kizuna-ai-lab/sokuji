// @vitest-environment node
/** The commit rule for re-run hypotheses: which prefix of a growing hypothesis is settled and never changes. */
import '../test/env';
import { describe, expect, it } from 'vitest';
import { Commit, tokenize } from './commit';

describe('tokenize', () => {
  it('splits CJK into characters and other scripts into words, ignoring punctuation', () => {
    expect(tokenize('今日はＧＰＵが3.5倍, Don’t stop.').map((t) => t.norm))
      .toEqual(['今', '日', 'は', 'gpu', 'が', '3', '5', '倍', 'don’t', 'stop']);
  });
  it('indexes the original text', () => {
    const [a, b] = tokenize('Hi, there');
    expect([a.start, a.end, b.start, b.end]).toEqual([0, 2, 4, 9]);
  });
  it('treats the prolonged sound mark as Japanese', () => {
    expect(tokenize('コーヒー').map((t) => t.cjk)).toEqual([true, true, true, true]);
  });
});

describe('Commit', () => {
  it('settles nothing before three runs, then the common prefix less one held-back word', () => {
    const c = new Commit();
    expect(c.push('the cat', 0.5)).toEqual({ settled: '', tentative: 'the cat' });
    c.push('the cat sat', 1.0);
    expect(c.push('the cat sat on', 1.5)).toEqual({ settled: 'the cat', tentative: ' sat on' });
  });
  it('holds back two characters of CJK text', () => {
    const c = new Commit();
    c.push('今天天气', 0.5); c.push('今天天气很', 0.7);
    expect(c.push('今天天气很好', 0.9).settled).toBe('今天天气');
  });
  it('lifts the hold-back after 0.6 s of unchanged tokens and takes the trailing mark', () => {
    const c = new Commit();
    c.push('Hello there.', 0.5); c.push('Hello there.', 0.8);
    expect(c.push('Hello there.', 1.1)).toEqual({ settled: 'Hello there.', tentative: '' });
  });
  it('appends punctuation with the following word', () => {
    const c = new Commit();
    c.push('Hello there', 0.5); c.push('Hello there', 1.0); c.push('Hello there', 1.5); // settled at the pause
    c.push('Hello there. How are you', 2.0); c.push('Hello there. How are you', 2.2);
    expect(c.push('Hello there. How are you', 2.4)).toEqual({ settled: 'Hello there. How are', tentative: ' you' });
  });
  it('re-anchors a rewrite inside the window and never duplicates', () => {
    const c = new Commit();
    for (const [h, at] of [['we went to the', 0.5], ['we went to the park', 1.0], ['we went to the park today', 1.5]] as const) c.push(h, at);
    expect(c.settled).toBe('we went to the');
    expect(c.push('We went to the park to day and', 2.0)).toEqual({ settled: 'we went to the park', tentative: ' to day and' });
  });
  it('with no acceptable anchor, assumes growth instead of restarting', () => {
    const c = new Commit();
    for (const [h, at] of [['one two three', 0.5], ['one two three four', 1.0], ['one two three four five', 1.5]] as const) c.push(h, at);
    expect(c.push('completely different words here now', 2.0)).toEqual({ settled: 'one two three', tentative: ' here now' });
  });
  it('re-anchors across a number the model starts writing as digits', () => {
    const c = new Commit();
    c.push('they said eleven hundred people came', 0.5);
    c.push('they said eleven hundred people came to', 0.9);
    c.push('they said eleven hundred people came to the', 1.3);
    expect(c.settled).toBe('they said eleven hundred people came');
    c.push('they said 1100 people came to the show', 1.7);
    expect(c.settled).toBe('they said eleven hundred people came to');
    expect(c.final('they said 1100 people came to the show.')).toBe('they said eleven hundred people came to the show.');
  });
  it('never settles a cap-cut fragment that later runs drop', () => {
    const c = new Commit();
    c.push('ing the cat', 0.5); c.push('the cat sat', 1.0); c.push('the cat sat on', 1.5);
    expect(c.settled).toBe('');
    expect(c.push('the cat sat on the', 2.0).settled).toBe('the cat sat');
  });
  it('makes the final start with the settled text exactly', () => {
    const c = new Commit();
    for (const [h, at] of [['Guten Morgen', 0.5], ['Guten Morgen, wie', 0.9], ['Guten Morgen, wie geht', 1.3]] as const) c.push(h, at);
    expect(c.settled).toBe('Guten Morgen');
    expect(c.final('guten morgen wie geht es dir?')).toBe('Guten Morgen wie geht es dir?');
  });
  it('an empty final hypothesis returns the settled text', () => {
    const c = new Commit();
    for (const [h, at] of [['a b c d', 0.5], ['a b c d', 0.7], ['a b c d e', 0.9]] as const) c.push(h, at);
    expect(c.final('')).toBe(c.settled);
  });
  it('settled + tentative never repeats a settled word', () => {
    const c = new Commit();
    const hyps = ['so I think', 'so I think we', 'so I think we should', 'so i think we should go', 'So I think we should go home'];
    hyps.forEach((h, i) => {
      const { settled, tentative } = c.push(h, 0.5 + 0.4 * i);
      const words = (settled + tentative).toLowerCase().match(/\p{L}+/gu) ?? [];
      expect(words.filter((w) => w === 'think')).toHaveLength(1);
    });
  });
  it('does not repeat a trailing mark taken at a pause when the text continues', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('Hello there.', at);
    expect(c.settled).toBe('Hello there.');
    c.push('Hello there. How are you', 2.0); c.push('Hello there. How are you', 2.2);
    const { settled, tentative } = c.push('Hello there. How are you', 2.4);
    expect(settled).toBe('Hello there. How are');
    expect(settled + tentative).toBe('Hello there. How are you');
  });
  it('only ever grows the settled text, never doubles a mark, and keeps it as the start of the final', () => {
    const runs: [string, number][] = [
      ['Hello there.', 0.5], ['Hello there.', 0.8], ['Hello there.', 1.1],
      ['Hello there. How are you', 2.0], ['Hello there. How are you', 2.2], ['Hello there. How are you', 2.4],
      ['Hello there, how are you doing', 2.8], ['hello there. How are you doing today?', 3.2],
      ['Hello there. How are you doing today?', 3.6], ['Hello there. How are you doing today?', 4.4],
    ];
    const c = new Commit();
    let prev = '';
    for (const [h, at] of runs) {
      const { settled, tentative } = c.push(h, at);
      expect(settled.startsWith(prev)).toBe(true);
      expect(settled + tentative).not.toMatch(/[.,!?]{2}/);
      expect(c.final(h).startsWith(settled)).toBe(true);
      prev = settled;
    }
  });
});
