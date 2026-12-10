// @vitest-environment node
/** The commit rule for re-run hypotheses: which prefix of a growing hypothesis is settled and never changes. */
import '../test/env';
import { describe, expect, it } from 'vitest';
import { anchorEnd, Commit, tokenize } from './commit';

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
  it('keeps CJK punctuation as tokens (its script extensions are Han and Kana)', () => {
    expect(tokenize('总统。雷、「ア・イ」').map((t) => t.norm)).toEqual(['总', '统', '。', '雷', '、', '「', 'ア', '・', 'イ', '」']);
  });
  it('splits a script written without spaces into characters, each with the marks that follow it', () => {
    const text = 'สวัสดีครับ';
    const toks = tokenize(text);
    expect(toks.map((t) => text.slice(t.start, t.end))).toEqual(['ส', 'วั', 'ส', 'ดี', 'ค', 'รั', 'บ']);
    expect(toks.map((t) => text.slice(t.start, t.end)).join('')).toBe(text);
    expect(toks.some((t) => /^\p{M}/u.test(text.slice(t.start, t.end)))).toBe(false);
    expect(toks.every((t) => t.cjk)).toBe(true);
  });
  it('does the same for Lao, Khmer and Burmese, and keeps Thai and Lao sara am with its base', () => {
    const cases: [string, string[]][] = [
      ['ສະບາຍດີ', ['ສ', 'ະ', 'ບ', 'າ', 'ຍ', 'ດີ']],
      ['សួស្តី', ['សួ', 'ស្', 'តី']],
      ['မင်္ဂလာ', ['မ', 'င်္', 'ဂ', 'လာ']],
      ['ทำงาน', ['ทำ', 'ง', 'า', 'น']],
      ['ກຳ', ['ກຳ']],
    ];
    for (const [text, chars] of cases) {
      const toks = tokenize(text);
      expect(toks.map((t) => text.slice(t.start, t.end))).toEqual(chars);
      expect(toks.every((t) => t.cjk)).toBe(true);
    }
  });
});

describe('anchorEnd', () => {
  it('ends a settled number in words on the digits the hypothesis writes for it, not on the word after them', () => {
    expect(anchorEnd(['we', 'sold', 'twenty', 'five'], ['we', 'sold', '25', 'apples'], 6, true)).toBe(3);
  });
  it('does so with the tail of a longer settled text, without falling back to all of it', () => {
    expect(anchorEnd(['this', 'morning', 'we', 'sold', 'twenty', 'five'], ['this', 'morning', 'we', 'sold', '25', 'apples'])).toBe(5);
  });
  it('does so for a number that starts both texts', () => {
    expect(anchorEnd(['twenty', 'five'], ['25', 'apples'], 6, true)).toBe(1);
  });
  it('still ends on the last settled word when a digit is only inserted before it', () => {
    expect(anchorEnd(['at', 'the', 'station'], ['at', '5', 'the', 'station', 'now'])).toBe(4);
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
  it('lifts the hold-back after 0.6 s of unchanged tokens, but leaves a trailing sentence mark', () => {
    const c = new Commit();
    c.push('Hello there.', 0.5); c.push('Hello there.', 0.8);
    expect(c.push('Hello there.', 1.1)).toEqual({ settled: 'Hello there', tentative: '.' });
    expect(c.final('Hello there.')).toBe('Hello there.');
  });
  it('leaves a trailing sentence mark of other scripts too', () => {
    for (const [text, settled, mark] of [['यह घर है।', 'यह घर है', '।'], ['and then…', 'and then', '…'], ['τι κάνεις\u037E', 'τι κάνεις', '\u037E']]) {
      const c = new Commit();
      c.push(text, 0.5); c.push(text, 0.8);
      expect(c.push(text, 1.1)).toEqual({ settled, tentative: mark });
    }
  });
  it('takes other trailing text at a pause', () => {
    const c = new Commit();
    c.push('he said “yes”', 0.5); c.push('he said “yes”', 0.8);
    expect(c.push('he said “yes”', 1.1)).toEqual({ settled: 'he said “yes”', tentative: '' });
  });
  it('a pause mid-sentence leaves no mark behind when the speaker goes on', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('cannot be predicted with 100%.', at);
    expect(c.settled).toBe('cannot be predicted with 100');
    expect(c.final('cannot be predicted with 100% certainty.')).toBe('cannot be predicted with 100% certainty.');
  });
  it('never ends the settled text on a CJK mark, which is a token, so the next character is never taken for it', () => {
    const c = new Commit();
    c.push('特朗普与土耳其总统。', 2.2); c.push('特朗普与土耳其总统。', 2.7);
    expect(c.push('特朗普与土耳其总统。雷吉。', 3.2).settled).toBe('特朗普与土耳其总统');
    expect(c.push('特朗普与土耳其总统雷杰普', 3.7).tentative).toBe('雷杰普');
    expect(c.final('特朗普与土耳其总统雷杰普·塔伊普·埃尔多安通话后发表了声明。'))
      .toBe('特朗普与土耳其总统雷杰普·塔伊普·埃尔多安通话后发表了声明。');
  });
  it('a CJK mark the runs agree on settles with the character after it', () => {
    const c = new Commit();
    for (const at of [0.5, 0.7, 0.9]) c.push('今天很好。我们走吧', at);
    expect(c.settled).toBe('今天很好。我们');
  });
  it('keeps the words that follow Thai text settled at a pause, with no space put between them', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('สวัสดี', at);
    expect(c.settled).toBe('สวัสดี');
    const { settled, tentative } = c.push('สวัสดีครับทุกคน', 2.0);
    expect(settled + tentative).toBe('สวัสดีครับทุกคน');
    expect(c.final('สวัสดีครับทุกคน')).toBe('สวัสดีครับทุกคน');
  });
  it('holds back two characters of Thai text, never splitting a mark from its character', () => {
    const c = new Commit();
    c.push('สวัสดีครับ', 0.5); c.push('สวัสดีครับ', 0.7);
    expect(c.push('สวัสดีครับ', 0.9)).toEqual({ settled: 'สวัสดีค', tentative: 'รับ' });
  });
  it('puts no space between two Thai letters where the settled text meets the rest of the final', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('สวัสดีครับ', at);
    expect(c.settled).toBe('สวัสดีครับ');
    expect(c.final('สวัสดีครับทุกคน')).toBe('สวัสดีครับทุกคน');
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
  it('with no acceptable anchor for its tail, matches all of the settled text from the start instead of restarting', () => {
    const c = new Commit();
    for (const [h, at] of [['one two three', 0.5], ['one two three four', 1.0], ['one two three four five', 1.5]] as const) c.push(h, at);
    expect(c.push('completely different words here now', 2.0)).toEqual({ settled: 'one two three', tentative: ' here now' });
  });
  it('re-anchors past a word the hypothesis inserts before the last settled word, and never repeats it', () => {
    const c = new Commit();
    for (const [h, at] of [['studies that suggest that Nepalese', 0.5], ['studies that suggest that Nepalese U.', 1.0], ['studies that suggest that Nepalese UN peace.', 1.5]] as const) c.push(h, at);
    expect(c.settled).toBe('studies that suggest that Nepalese');
    expect(c.push('studies that suggest that the Nepalese UN peacekeeping battalion.', 2.0).tentative).toBe(' UN peacekeeping battalion.');
    expect(c.final('studies that suggest that the Nepalese UN peacekeeping battalion.')).toBe('studies that suggest that Nepalese UN peacekeeping battalion.');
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
  it('re-anchors a CJK number the model rewrites as digits, and loses no text after it', () => {
    const c = new Commit();
    for (const [h, at] of [['マチピチュは千九百七十六年の', 0.5], ['マチピチュは千九百七十六年の時点', 1.0], ['マチピチュは千九百七十六年の時点で', 1.5]] as const) c.push(h, at);
    expect(c.settled).toBe('マチピチュは千九百七十六年の');
    expect(c.push('マチピチュは1976年の時点で30%まで修復され', 2.0)).toEqual({ settled: 'マチピチュは千九百七十六年の時点', tentative: 'で30%まで修復され' });
  });
  it('re-anchors a final that writes a settled CJK number as digits, and loses no text after it', () => {
    const c = new Commit();
    for (const [h, at] of [['知られている二十五枚の', 0.5], ['知られている二十五枚のダン', 1.0], ['知られている二十五枚のダンラップ', 1.5]] as const) c.push(h, at);
    expect(c.settled).toBe('知られている二十五枚の');
    expect(c.final('知られている25枚のダンラップブロードサイドは')).toBe('知られている二十五枚のダンラップブロードサイドは');
  });
  it('loses no word after a number settled in words at a pause that a later run writes as digits', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('we sold twenty five', at);
    expect(c.settled).toBe('we sold twenty five');
    expect(c.final('we sold 25 apples')).toBe('we sold twenty five apples');
    expect(c.push('we sold 25 apples', 2.0).tentative).toContain('apples');
  });
  it('loses no word after such a number at the end of a longer settled text either', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('this morning we sold twenty five', at);
    expect(c.settled).toBe('this morning we sold twenty five');
    expect(c.final('this morning we sold 25 apples')).toBe('this morning we sold twenty five apples');
    expect(c.push('this morning we sold 25 apples', 2.0).tentative).toContain('apples');
  });
  it('keeps a settled CJK number in characters, and the text after it, in a final that writes it as digits', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('それは千九百七十六年に', at);
    expect(c.settled).toBe('それは千九百七十六年に');
    expect(c.final('それは1976年に完成した')).toBe('それは千九百七十六年に完成した');
  });
  it('keeps the words before a number in a final that does not have the settled text', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('安定な時代がありました', at);
    expect(c.settled).toBe('安定な時代がありました');
    expect(c.final('これらの時代のうち最もよく知られているのは、カンとシンの時代に挟まれ、60年間に渡って続いた三国時代です。'))
      .toContain('よく知られているのは、カンとシンの時代に挟まれ、60年間に渡って');
  });
  it('never repeats digits settled spelled out that a later run writes as digits one by one', () => {
    const cases: [string, string, string][] = [
      ['one two three four five', '1 2 3 4 5 and then', 'one two three four five and then'],
      ['call me at one two three', 'call me at 1 2 3 now', 'call me at one two three now'],
      ['five five five', '5 5 5', 'five five five'],
    ];
    const got = cases.map(([settled, hyp]) => {
      const c = new Commit();
      for (const at of [0.5, 0.8, 1.1]) c.push(settled, at);
      return [c.settled, c.final(hyp)];
    });
    expect(got).toEqual(cases.map(([settled, , final]) => [settled, final]));
  });
  it('never repeats numbers settled in words that a later run writes as digits between other words', () => {
    const cases: [string, string, string][] = [
      ['we have two or three', 'we have 2 or 3 left', 'we have two or three left'],
      ['between five and ten', 'between 5 and 10 people', 'between five and ten people'],
      ['one two three', '1 two 3 now', 'one two three now'],
    ];
    const got = cases.map(([settled, hyp]) => {
      const c = new Commit();
      for (const at of [0.5, 0.8, 1.1]) c.push(settled, at);
      return [c.settled, c.final(hyp)];
    });
    expect(got).toEqual(cases.map(([settled, , final]) => [settled, final]));
  });
  it('loses no word after a number settled in words that a later run writes as digits in two parts', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('that is one thousand nine hundred', at);
    expect(c.settled).toBe('that is one thousand nine hundred');
    expect(c.final('that is 1000 and 900 apples')).toBe('that is one thousand nine hundred apples');
  });
  it('never shows the last settled word twice when a later run changes it after a settled number', () => {
    const cases: [string, string, string][] = [
      ['he got 3 cats', 'he got 3 cat today', 'he got 3 cats today'],
      ['I have 3 apples', 'I have 3 pears and 5 more', 'I have 3 apples and 5 more'],
      ['she is 30 years', 'she is 30 yeah and 5 more', 'she is 30 years and 5 more'],
    ];
    const got = cases.map(([settled, hyp]) => {
      const c = new Commit();
      for (const at of [0.5, 0.8, 1.1]) c.push(settled, at);
      return [c.settled, c.final(hyp)];
    });
    expect(got).toEqual(cases.map(([settled, , final]) => [settled, final]));
  });
  it('loses no word after a number a later run writes as digits when an earlier number is settled as digits', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('in 2020 we sold twenty five', at);
    expect(c.settled).toBe('in 2020 we sold twenty five');
    expect(c.final('in 2020 we sold 25 apples')).toBe('in 2020 we sold twenty five apples');
  });
  it('keeps a settled unit after a number a later run writes as digits, and the words after it', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('I paid thirty dollars', at);
    expect(c.settled).toBe('I paid thirty dollars');
    expect(c.final('I paid 30 dollars now')).toBe('I paid thirty dollars now');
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
  it('settles a mark left at a pause with the next word, once', () => {
    const c = new Commit();
    for (const at of [0.5, 0.8, 1.1]) c.push('Hello there.', at);
    expect(c.settled).toBe('Hello there');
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

describe('settledAt', () => {
  it('is 0 until something settles', () => {
    const c = new Commit();
    c.push('a b c d', 1.0);
    c.push('a b c d', 1.5);
    expect(c.settledAt).toBe(0);
  });

  it("is the oldest agreeing run's window end at the settle", () => {
    const c = new Commit();
    c.push('a b c d', 1.0);
    c.push('a b c d e', 1.5);
    c.push('a b c d e f', 2.0); // three agree on a b c d: settles
    expect(c.settled).not.toBe('');
    expect(c.settledAt).toBe(1.0);
  });

  it('moves with each later settle', () => {
    const c = new Commit();
    for (const [h, at] of [['a b', 1.0], ['a b c', 1.5], ['a b c d', 2.0], ['a b c d e', 2.5]] as const) c.push(h, at);
    expect(c.settledAt).toBe(1.5);
  });

  it('a pause lift settles the held-back word and records the oldest window', () => {
    const c = new Commit();
    for (const at of [1.0, 1.2, 1.4]) c.push('a b c', at); // settles 'a b', 'c' held back
    expect(c.settledAt).toBe(1.0);
    c.push('a b c', 1.7); // unchanged 0.7 s ≥ 0.6 s: hold-back lifted
    expect(c.settled).toBe('a b c');
    expect(c.settledAt).toBe(1.2);
  });

  it('a push that settles nothing keeps the last value', () => {
    const c = new Commit();
    for (const [h, at] of [['a b c', 1.0], ['a b c', 1.5], ['a b c d', 2.0]] as const) c.push(h, at);
    const before = c.settledAt;
    expect(before).toBe(1.0);
    c.push('x y z', 2.5);
    expect(c.settledAt).toBe(before);
  });
});
