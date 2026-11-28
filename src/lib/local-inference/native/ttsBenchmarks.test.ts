import { describe, expect, it } from 'vitest';
import { catalog } from '@handy-computer/models';
import { ttsBench } from './ttsBenchmarks';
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
    entry('same', 'q8_0', ['en']), entry('same', 'bf16', ['en']), entry('worse', 'q8_0', ['en']), entry('worse', 'bf16', ['en'])],
  results: {
    'fast@q8_0': { accuracy: { en: { error: 3.0 } }, performance: { accelerated: 30, cpu: 10 } },   // 1 s / 3 s for 30 s
    'slow@q8_0': { accuracy: { en: { error: 2.0 } }, performance: { accelerated: 3, cpu: 1 } },     // 10 s / 30 s
    'same@q8_0': { accuracy: { en: { error: 3.1 } }, performance: { accelerated: 30 } },
    'same@bf16': { accuracy: { en: { error: 3.0 } }, performance: {} },
    'worse@q8_0': { accuracy: { en: { error: 12.0 } }, performance: {} },
    'worse@bf16': { accuracy: { en: { error: 3.0 } }, performance: { accelerated: 30 } },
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

  it('an empty measurement file breaks nothing', () => {
    const empty = ttsBench({ ...DATA, models: [detector], results: {} });
    const cards = [card('b', 1), card('a', 0)];
    expect(empty.rank(cards, 'en').map((c) => c.id)).toEqual(['b', 'a']);   // the order it was given
    expect(empty.roles('en', cards).size).toBe(0);
    expect(empty.facts(cards[0], 'en')).toBeUndefined();
  });
});
