import { describe, expect, it } from 'vitest';
import { catalog } from '@handy-computer/models';
import { rankTtsCards, ttsBench, ttsRoles } from './ttsBenchmarks';
import shipped from './ttsBenchmarks.json';
import type { NativeModelInfo } from './nativeProtocol';

// A measurement file in Handy's catalog format, as native/tests/bench/handy_schema.py writes it.
const detector = catalog.data.models.find((m) => m.id === catalog.data.languageDetector)!;
const entry = (card: string, quant: string, languages: string[]) => ({
  id: `${card}@${quant}`, name: card, description: '', repository: '', revision: '', previousRevisions: [], license: '',
  family: '', parameters: '', languages,
  capabilities: { streaming: false, translate: false, languageDetection: true, timestamps: false },
  quant: quant.toUpperCase(), role: 'asr', curated: true, minEngine: '0.0.0', files: {},
});
const DATA = {
  schema: 2, transcribeCpp: catalog.data.transcribeCpp, methodology: catalog.data.methodology,
  benchmarks: catalog.data.benchmarks, languageDetector: catalog.data.languageDetector,
  models: [detector, entry('fast', 'q8_0', ['en']), entry('slow', 'q8_0', ['en']),
    entry('same', 'q8_0', ['en']), entry('same', 'bf16', ['en']), entry('worse', 'q8_0', ['en']), entry('worse', 'bf16', ['en']),
    entry('babble', 'q8_0', ['en']), entry('mumble', 'q8_0', ['en']), entry('noSpeed', 'q8_0', ['en']),
    entry('norsk', 'q8_0', ['nb'])],
  results: {
    'fast@q8_0': { accuracy: { en: { error: 3.0 } }, performance: { accelerated: 30, cpu: 10 } },   // 1 s / 3 s for 30 s
    'slow@q8_0': { accuracy: { en: { error: 2.0 } }, performance: { accelerated: 3, cpu: 1 } },     // 10 s / 30 s
    'same@q8_0': { accuracy: { en: { error: 3.1 } }, performance: { accelerated: 30 } },
    'same@bf16': { accuracy: { en: { error: 3.0 } }, performance: {} },
    'worse@q8_0': { accuracy: { en: { error: 12.0 } }, performance: {} },
    'worse@bf16': { accuracy: { en: { error: 3.0 } }, performance: { accelerated: 30 } },
    'babble@q8_0': { accuracy: { en: { error: 100.0 } }, performance: { accelerated: 300 } },   // graded F, the fastest
    'mumble@q8_0': { accuracy: { en: { error: 60.0 } }, performance: { accelerated: 30 } },     // graded F
    'noSpeed@q8_0': { accuracy: { en: { error: 2.0 } }, performance: {} },                       // graded, never timed
    'norsk@q8_0': { accuracy: { nb: { error: 4.0 } }, performance: { accelerated: 30 } },           // written under Handy's code
  },
};
const card = (id: string, order: number, variants: Array<[string, number]> = [['q8_0', 100]]): NativeModelInfo => ({
  id, name: id, languages: ['en'], recommended: false, tiers: [], order, repo: id, kind: 'tts',
  variants: variants.map(([q, size]) => ({ id: q, sizeBytes: size, supported: true })),
} as unknown as NativeModelInfo);

describe('speech cards graded by Handy\'s code', () => {
  const bench = ttsBench(DATA);

  it('recommends what Handy\'s method picks, then orders by error, unmeasured last', () => {
    const cards = [card('unmeasured', 0), card('slow', 1), card('fast', 2)];
    expect(bench.roles('en', cards).get('fast')).toBe('recommended');
    expect(bench.rank(cards, 'en').map((c) => c.id)).toEqual(['fast', 'slow', 'unmeasured']);
  });

  it('a card without measurements has no facts; one with them has its grade and speed', () => {
    expect(bench.facts(card('unmeasured', 0), 'en')).toBeUndefined();
    const f = bench.facts(card('fast', 0), 'en')!;
    expect(f.grades[0].grade?.startsWith('A')).toBe(true);
    expect(f.speed).toBe(5);   // 30 s of speech within 1.5 s
  });

  it('recommends the smallest quant graded no worse than the 16-bit one', () => {
    expect(bench.measuredQuant(card('same', 0, [['q8_0', 100], ['bf16', 200]]), ['en'])).toBe('q8_0');
    expect(bench.measuredQuant(card('worse', 0, [['q8_0', 100], ['bf16', 200]]), ['en'])).toBe('bf16');
    expect(bench.measuredQuant(card('unmeasured', 0, [['q8_0', 100], ['bf16', 200]]), ['en'])).toBeUndefined();
  });

  it('a card graded F in the language is listed with its F but never Recommended or Faster', () => {
    expect(bench.facts(card('babble', 0), 'en')!.grades[0].grade).toBe('F');
    const withGood = bench.roles('en', [card('babble', 0), card('slow', 1)]);
    expect(withGood.get('babble')).toBeUndefined();
    expect(withGood.get('slow')).toBe('recommended');
    expect(bench.roles('en', [card('babble', 0), card('mumble', 1)]).size).toBe(0);   // only F cards: no pick at all
    expect(bench.rank([card('babble', 0), card('slow', 1)], 'en').map((c) => c.id)).toEqual(['slow', 'babble']);
  });

  it('a language no card is measured in gets no pick, not one chosen by name', () => {
    expect(bench.roles('yue', [card('fast', 0), card('slow', 1), card('babble', 2)]).size).toBe(0);
    expect(bench.measuredIn('yue', [card('fast', 0)])).toBe(false);
  });

  it('a card graded but never timed is not picked by a fallback', () => {
    expect(bench.roles('en', [card('noSpeed', 0)]).size).toBe(0);
    expect(bench.roles('en', [card('noSpeed', 0), card('slow', 1)]).get('slow')).toBe('recommended');
  });

  it('measuredIn: some card on offer has a grade in the language, even an F', () => {
    expect(bench.measuredIn('en', [card('babble', 0)])).toBe(true);
    expect(bench.measuredIn('en', [card('unmeasured', 0)])).toBe(false);
  });

  it("a card's language Handy names differently (no → nb) shows its grade and its error", () => {
    const norsk = { ...card('norsk', 0), languages: ['no'] } as unknown as NativeModelInfo;
    const f = bench.facts(norsk, 'no')!;
    expect(f.grades[0].grade).toBeDefined();
    expect(f.grades[0].error).toBe(4.0);
  });

  it('an empty measurement file breaks nothing', () => {
    const empty = ttsBench({ ...DATA, models: [detector], results: {} });
    const cards = [card('b', 1), card('a', 0)];
    expect(empty.rank(cards, 'en').map((c) => c.id)).toEqual(['b', 'a']);   // the order it was given
    expect(empty.roles('en', cards).size).toBe(0);
    expect(empty.facts(cards[0], 'en')).toBeUndefined();
  });
});

describe('the score is the bundled package\'s, whatever methodology the measurement file carries', () => {
  // The file's methodology block is a snapshot of the package it was written with; 0.5.0's Best score reads fields an
  // older snapshot lacks, and a NaN score made Best simply the first card offered.
  it('the shipped measurements pick the same first card in either order', () => {
    const ids = [...new Set(Object.keys((shipped as { results: Record<string, unknown> }).results).map((k) => k.split('@')[0]))];
    const cards = ids.map((id, i) => ({ ...card(id, i), languages: ['multi'], variants: [] }) as unknown as NativeModelInfo);
    for (const lang of ['en', 'ja', 'zh', 'de', 'ko']) {
      const best = (cs: NativeModelInfo[]) => [...ttsRoles(lang, cs)].find(([, r]) => r === 'recommended')?.[0];
      expect(best([...cards].reverse()), lang).toBe(best(cards));
      expect(rankTtsCards([...cards].reverse(), lang)[0].id, lang).toBe(rankTtsCards(cards, lang)[0].id);
    }
  });
});
