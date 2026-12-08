// src/lib/local-inference/native/ttsBenchmarks.ts
//
// What the speech list says about a model: how accurately it speaks the target language, how fast, and whether it is
// the pick (Recommended) or the quick one (Faster). Measured by native/tests/bench (spec
// docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md §8) into ttsBenchmarks.json, in the catalog format
// of `@handy-computer/models`, and graded here by that package's own code — the same letters, speed meter and picks the
// recognition list shows. One measured model per card and precision, id "<card>@<quant>".
import { catalog, createCatalog, languageIdentity, speedMeterLevel } from '@handy-computer/models';
import data from './ttsBenchmarks.json';
import type { AsrFacts, AsrRole } from './asrBenchmarks';
import type { NativeModelInfo } from './nativeProtocol';

/** Handy's letters, best first: a lower index is a better grade. */
const GRADE_ORDER = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'F'];
/** The languages a card listing ['multi'] is measured in (native/tests/bench/tts_bench.py MULTI_LANGS). */
const MULTI_LANGS = ['en', 'zh', 'ja', 'ko', 'es', 'fr', 'de'];
/** The precisions a card's measured pick is compared against, best first (spec §7: "its 16-bit weights"). */
const REFERENCE = ['bf16', 'f16', 'f32', 'orig'];

type Catalog = ReturnType<typeof createCatalog>;
type Model = NonNullable<ReturnType<Catalog['getModel']>>;

export interface TtsBench {
  /** The grade and speed of `info` speaking `language`, at `quant` (default: its measured pick); undefined unmeasured. */
  facts(info: NativeModelInfo, language: string, quant?: string): AsrFacts | undefined;
  /** Handy's Recommended and Faster picks among `cards` for `language`, keyed by card id; never a card graded F there. */
  roles(language: string, cards: readonly NativeModelInfo[]): ReadonlyMap<string, AsrRole>;
  /** The smallest measured precision graded no worse than the 16-bit one in every language; undefined unmeasured. */
  measuredQuant(info: NativeModelInfo, languages?: readonly string[]): string | undefined;
  /** Some card in `cards` has a grade in `language` (an F counts): the list then keeps no catalog-default mark. */
  measuredIn(language: string, cards: readonly NativeModelInfo[]): boolean;
  /** `cards` as the list shows them: Recommended, Faster, the rest by error in `language`, then unmeasured, in order. */
  rank<T extends NativeModelInfo>(cards: readonly T[], language: string): T[];
}

export function ttsBench(source: unknown): TtsBench {
  // Scored with the bundled package's methodology, not the file's: the file carries a snapshot of the package it was
  // written with, and a newer package's Best score reads fields an older snapshot lacks (NaN would make Best simply
  // the first card offered).
  const cat = createCatalog({ ...(source as Parameters<typeof createCatalog>[0]), methodology: catalog.data.methodology });
  const measured = (source as { results?: Record<string, unknown> }).results ?? {};
  const model = (card: string, quant: string): Model | undefined => cat.getModel(`${card}@${quant}`);
  const langsOf = (info: NativeModelInfo) => (info.languages.includes('multi') ? MULTI_LANGS : info.languages);
  const gradeRank = (m: Model, lang: string): number | undefined => {
    const label = cat.languageAccuracyGrade(m, lang)?.label;
    return label === undefined ? undefined : GRADE_ORDER.indexOf(label);
  };
  const quantsOf = (info: NativeModelInfo): string[] =>
    Object.keys(measured).filter((id) => id.startsWith(`${info.id}@`)).map((id) => id.slice(info.id.length + 1));

  function measuredQuant(info: NativeModelInfo, languages: readonly string[] = langsOf(info)): string | undefined {
    const quants = quantsOf(info);
    if (quants.length === 0) return undefined;
    const size = new Map((info.variants ?? []).map((v) => [v.id, v.sizeBytes]));
    const bySize = [...quants].sort((a, b) => (size.get(a) ?? 0) - (size.get(b) ?? 0));
    const ref = REFERENCE.find((q) => quants.includes(q)) ?? bySize[bySize.length - 1];
    const refModel = model(info.id, ref)!;
    for (const q of bySize) {
      const m = model(info.id, q)!;
      const ok = languages.every((lang) => {
        const want = gradeRank(refModel, lang);
        const got = gradeRank(m, lang);
        return want === undefined || (got !== undefined && got <= want);
      });
      if (ok) return q;
    }
    return ref;
  }

  function pickedModel(info: NativeModelInfo): Model | undefined {
    const q = measuredQuant(info);
    return q === undefined ? undefined : model(info.id, q);
  }

  function facts(info: NativeModelInfo, language: string, quant?: string): AsrFacts | undefined {
    const m = quant !== undefined ? model(info.id, quant) : pickedModel(info);
    if (!m) return undefined;
    const wait = cat.modelWaitSeconds(m);
    // Written under Handy's code for the language (no → nb), as the grade reads it.
    const error = (measured[m.id] as { accuracy?: Record<string, { error?: number }> } | undefined)?.accuracy?.[languageIdentity(language)]?.error;
    return {
      grades: [{ language, grade: cat.languageAccuracyGrade(m, language)?.label, error }],
      speed: wait === undefined ? undefined : speedMeterLevel(wait),
      waitSeconds: wait,
      streaming: false,
    };
  }

  function roles(language: string, cards: readonly NativeModelInfo[]): ReadonlyMap<string, AsrRole> {
    const byModel = new Map<string, string>();
    const models: Model[] = [];
    for (const c of cards) {
      const m = pickedModel(c);
      // Only a card graded in the language is a candidate: one unmeasured there would otherwise be named by Handy's
      // "unbenchmarked" fallback (by id). A card graded F stays listed with its F (owner, 2026-11-28) but is never
      // the pick, even when every card is F: Handy's method would still mark the least bad one Recommended.
      const label = m ? cat.languageAccuracyGrade(m, language)?.label : undefined;
      if (m && label !== undefined && label !== 'F') { byModel.set(m.id, c.id); models.push(m); }
    }
    const out = new Map<string, AsrRole>();
    if (models.length === 0) return out;
    for (const r of cat.recommendModels(models, [language])) {
      if ((r as { status?: string }).status === 'unbenchmarked') continue;   // a fallback by id, not a measured pick
      const id = byModel.get(r.model.id);
      if (!id) continue;
      if (r.roles.includes('best')) out.set(id, 'recommended');
      else if (r.roles.includes('fast') && !out.has(id)) out.set(id, 'faster');
    }
    return out;
  }

  function rank<T extends NativeModelInfo>(cards: readonly T[], language: string): T[] {
    const role = roles(language, cards);
    const weight = (c: T) => (role.get(c.id) === 'recommended' ? 0 : role.get(c.id) === 'faster' ? 1 : 2);
    const error = (c: T) => facts(c, language)?.grades[0]?.error ?? Number.POSITIVE_INFINITY;
    return cards
      .map((c, i) => ({ c, i }))
      .sort((a, b) => weight(a.c) - weight(b.c) || error(a.c) - error(b.c) || a.i - b.i)
      .map(({ c }) => c);
  }

  function measuredIn(language: string, cards: readonly NativeModelInfo[]): boolean {
    return cards.some((c) => { const m = pickedModel(c); return !!m && cat.languageAccuracyGrade(m, language)?.label !== undefined; });
  }

  return { facts, roles, measuredQuant, measuredIn, rank };
}

const shipped = ttsBench(data);
/** The computer the speech models were timed on, as the measurement file names it. */
export const ttsSpeedMachine: string = (data as { benchmarks?: { speed?: { accelerated?: { machine?: string } } } }).benchmarks?.speed?.accelerated?.machine ?? '';
export const ttsFacts = shipped.facts;
export const ttsRoles = shipped.roles;
export const ttsMeasuredQuant = shipped.measuredQuant;
export const rankTtsCards = shipped.rank;
export const ttsMeasuredIn = shipped.measuredIn;
