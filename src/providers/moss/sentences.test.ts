import { describe, it, expect } from 'vitest';
import { hasWords, SentenceGatherer, type Sentence } from './sentences';

const stretch = (text: string, at: number, o: Partial<Sentence> = {}): Sentence => ({ ref: 1, text, span: [at, at + text.length], language: 'en', receivedAt: 0, ...o });
const brief = (all: Sentence[]) => all.map((s) => [s.text, ...s.span]);

describe('gathering sentences', () => {
  it('waits for the end of a sentence, however small the stretches', () => {
    const g = new SentenceGatherer();
    expect(g.add(stretch('Hel', 0))).toEqual([]);
    expect(g.isOpen()).toBe(true);
    expect(brief(g.add(stretch('lo there. How', 3)))).toEqual([['Hello there.', 0, 12]]);
    expect(brief(g.flush())).toEqual([[' How', 12, 16]]);
    expect(g.isOpen()).toBe(false);
    expect(g.flush()).toEqual([]);
  });

  it('cuts a whole row at once', () => {
    const g = new SentenceGatherer();
    expect(brief(g.add(stretch('やあ。元気？はい。', 0)))).toEqual([['やあ。', 0, 3], ['元気？', 3, 6], ['はい。', 6, 9]]);
    expect(g.isOpen()).toBe(false);
  });

  it('does not end a sentence at a number that may go on', () => {
    const g = new SentenceGatherer();
    expect(g.add(stretch('It costs 3.', 0))).toEqual([]);
    expect(brief(g.add(stretch('5 yen.', 11)))).toEqual([['It costs 3.5 yen.', 0, 17]]);
  });

  it('ends what is open when another row, language or place follows', () => {
    for (const next of [stretch('b', 1, { ref: 2 }), stretch('b', 1, { language: 'ja' }), stretch('b', 5), stretch('b', 1, { home: 'participant' })]) {
      const g = new SentenceGatherer();
      g.add(stretch('a', 0));
      expect(brief(g.add(next))).toEqual([['a', 0, 1]]);
      expect(brief(g.flush())).toEqual([['b', ...next.span]]);
    }
  });

  it('is not open over spaces alone', () => {
    const g = new SentenceGatherer();
    g.add(stretch('Done. ', 0));
    expect(g.isOpen()).toBe(false);
  });

  it('says when the first characters of each sentence came, leading spaces apart', () => {
    const at = (text: string, from: number, receivedAt: number) => stretch(text, from, { receivedAt });
    const when = (all: Sentence[]) => all.map((s) => [s.text, s.receivedAt]);
    const g = new SentenceGatherer();
    g.add(at('Hello', 0, 100));
    expect(when(g.add(at(' there. How', 5, 200)))).toEqual([['Hello there.', 100]]);
    expect(when(g.add(at(' are you? ', 16, 300)))).toEqual([[' How are you?', 200]]);
    expect(when(g.add(at('It costs 3.', 26, 900)))).toEqual([]);
    // The stretch that shows "3." ended the sentence begins the next one.
    expect(when(g.add(at(' Next', 37, 1000)))).toEqual([[' It costs 3.', 900]]);
    expect(when(g.flush())).toEqual([[' Next', 1000]]);
  });

  it('knows what has nothing to read', () => {
    expect(hasWords('…!')).toBe(false);
    expect(hasWords('3')).toBe(true);
  });
});
