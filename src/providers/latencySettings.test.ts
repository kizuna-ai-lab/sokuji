import { describe, expect, it } from 'vitest';
import { targetToCategory } from '../components/SettingsPage/categories';
import type { LocalModels } from '../lib/local-inference/selection/types';
import type { LatencySetting } from '../lib/run/types';
import en from '../locales/en/translation.json';
import { PROVIDERS, getProvider } from './registry';

type Values = Record<string, unknown>;

const defaultsOf = (id: string) => getProvider(id)!.settings.defaults as Values;
/** What the units of a provider list under its defaults and `over`. */
const listed = (id: string, over: Values = {}): LatencySetting[] =>
  getProvider(id)!.units.flatMap((unit) => unit.capabilities({ ...defaultsOf(id), ...over }).latencySettings ?? []);
const keys = (id: string, over?: Values) => [...new Set(listed(id, over).map((s) => s.key))];
const one = (id: string, key: string, over?: Values) => listed(id, over).find((s) => s.key === key)!;

/** The settings under which a provider lists another of its own. */
const VARIANTS: Record<string, Values[]> = {
  openai: [{ turnDetectionMode: 'Semantic' }, { turnDetectionMode: 'Normal' }, { model: 'gpt-realtime-2' }],
};
const all = PROVIDERS.flatMap((p) => [{}, ...(VARIANTS[p.id] ?? [])].flatMap((over) => listed(p.id, over).map((s) => [`${p.id}.${s.key}`, p.id, s, over] as const)));

describe('the latency settings of every provider', () => {
  it('are there to check', () => {
    expect(new Set(all.map(([, id]) => id)).size).toBeGreaterThan(6);
  });

  it.each(all)('%s: a real setting, whose range holds its default, that Settings can show', (_name, id, s, over) => {
    const defaults = { ...defaultsOf(id), ...over };
    expect(defaults).toHaveProperty(s.key);
    const value = s.member ? (defaults[s.key] as Values)[s.member] : defaults[s.key];
    if (s.values.kind === 'range') {
      const { min, max, step } = s.values;
      expect(value).toBeTypeOf('number');
      expect(value).toBeGreaterThanOrEqual(min);
      expect(value).toBeLessThanOrEqual(max);
      expect(step).toBeGreaterThan(0);
    } else {
      expect(s.values.slowToFast).toContain(value);
      expect(new Set(s.values.slowToFast).size).toBe(s.values.slowToFast.length);
    }
    // A target the page does not know opens General, without an anchor.
    expect(targetToCategory(s.target)).toMatchObject({ category: 'lineup', anchor: expect.any(String) });
    expect(s.labelKey.split('.').reduce<unknown>((at, part) => (at as Values)?.[part], en)).toBeTypeOf('string');
  });

  it.each([
    ['soniox', {}, ['endpointSensitivity', 'endpointMaxDelayMs', 'endpointLatencyAdjustmentLevel', 'speechWaitMs']],
    ['kizunaai_soniox', {}, ['endpointSensitivity', 'endpointMaxDelayMs', 'endpointLatencyAdjustmentLevel', 'speechWaitMs']],
    ['qwen_livetranslate', {}, ['pauseMs']],
    ['palabraai', {}, ['segmentConfirmationSilenceThreshold', 'desiredQueueLevelMs', 'maxQueueLevelMs']],
    ['openai', { turnDetectionMode: 'Normal', model: 'gpt-realtime-mini' }, ['silenceDuration']],
    ['openai', { turnDetectionMode: 'Semantic', model: 'gpt-realtime-mini' }, ['semanticEagerness']],
    ['openai', { turnDetectionMode: 'Normal', model: 'gpt-realtime-2' }, ['silenceDuration', 'reasoningEffort']],
    ['openai_text', {}, ['translationReasoning']],
    ['bing', {}, []], ['edge', {}, []], ['moss', {}, []], ['openai_translate', {}, []], ['openai_live', {}, []], ['volcengine_ast2', {}, []], ['gemini_transcribe', {}, []],
  ] as const)('%s with %j lists %j, in the order to try them', (id, over, expected) => {
    expect(keys(id, over)).toEqual(expected);
  });

  it('Gemini: two for a dialogue model, none for Live Translate', () => {
    const unit = getProvider('gemini')!.units[0];
    const models = [defaultsOf('gemini').model, 'gemini-2.5-flash-native-audio-preview-12-2025', 'gemini-3.5-live-translate-preview'];
    for (const model of models) {
      const caps = unit.capabilities({ ...defaultsOf('gemini'), model });
      expect((caps.latencySettings ?? []).map((s) => s.key)).toEqual(caps.streams ? [] : ['vadSilenceDurationMs', 'vadEndSensitivity']);
    }
    expect(new Set(models.map((model) => unit.capabilities({ ...defaultsOf('gemini'), model }).streams)).size).toBe(2);
  });

  it('never hinted: what was not measured', () => {
    expect([...new Set(all.filter(([, , s]) => !s.suggest).map(([, , s]) => s.key))].sort())
      .toEqual(['desiredQueueLevelMs', 'endpointLatencyAdjustmentLevel', 'maxQueueLevelMs', 'reasoningEffort', 'translationReasoning']);
    expect(all.filter(([, , s]) => s.governs === 'translate' && s.suggest)).toEqual([]);
  });

  it('whileHeld: only what still cuts under a held key', () => {
    expect(listed('soniox').some((s) => s.whileHeld)).toBe(false);
    expect(listed('soniox', { endpointsWhileHeld: true }).filter((s) => s.whileHeld).map((s) => s.governs)).toEqual(expect.arrayContaining(['cut']));
    expect(listed('soniox', { endpointsWhileHeld: true }).filter((s) => s.governs === 'cut').every((s) => s.whileHeld === 'inside')).toBe(true);
    expect(one('palabraai', 'segmentConfirmationSilenceThreshold').whileHeld).toBe('release');
    for (const id of ['qwen_livetranslate', 'openai', 'gemini']) expect(listed(id).some((s) => s.whileHeld)).toBe(false);
  });

  it('OpenAI: a step of the eagerness is always a change, and auto is medium', () => {
    const steps = (semanticEagerness: string) => one('openai', 'semanticEagerness', { turnDetectionMode: 'Semantic', semanticEagerness }).values;
    expect(steps('Auto')).toEqual({ kind: 'choice', slowToFast: ['Low', 'Auto', 'High'] });
    expect(steps('Low')).toEqual({ kind: 'choice', slowToFast: ['Low', 'Medium', 'High'] });
  });

  it('OpenAI: the reasoning of the model that runs, not of one that is no longer listed', () => {
    const unit = getProvider('openai')!.units[0];
    const reasons = (model: string, models?: string[]) =>
      (unit.capabilities({ ...defaultsOf('openai'), model }, models?.map((id) => ({ id })) as never).latencySettings ?? []).some((s) => s.key === 'reasoningEffort');
    expect(reasons('gpt-realtime-mini')).toBe(false);
    expect(reasons('gpt-realtime-mini', ['gpt-realtime-mini', 'gpt-realtime-2'])).toBe(false);
    expect(reasons('gpt-realtime-mini', ['gpt-realtime-2'])).toBe(true);
    expect(reasons('gpt-realtime-2', ['gpt-realtime-mini'])).toBe(false);
  });

  it('Palabra: the top of the buffer never goes under what the target asks', () => {
    const min = (desiredQueueLevelMs: number) => (one('palabraai', 'maxQueueLevelMs', { desiredQueueLevelMs }).values as { min: number }).min;
    expect(min(3000)).toBe(12_000);
    expect(min(15_000)).toBeGreaterThan(15_000);
  });

  it('a text model whose reasoning was typed by hand lists none', () => {
    expect(keys('openai_text', { translationReasoning: { level: 'low', typed: 'none' } })).toEqual([]);
  });
});

describe('whether the app’s own turn detection cuts', () => {
  const pair = { source: 'en', target: 'ja' };
  const models = (modelId: string | null) => ({ resolve: () => ({ asr: modelId ? { modelId } : null, translation: null, tts: null }) }) as unknown as LocalModels;
  const cuts = (id: string, localModels?: LocalModels) =>
    getProvider(id)!.units.filter((u) => u.occupies(defaultsOf(id), new Set(['transcription'])) !== null || u.id === 'whole')
      .map((u) => u.capabilities(defaultsOf(id)).appCuts?.(pair, { localModels }) ?? false);

  it('this device: for a model it feeds, never for one that ends its own turns, nor without a model', () => {
    expect(cuts('local_inference', models('sensevoice-int8'))).not.toContain(false);
    expect(cuts('local_inference', models('stream-en-kroko')).every((c) => !c)).toBe(true);
    expect(cuts('local_inference', models(null)).every((c) => !c)).toBe(true);
    expect(cuts('local_inference').every((c) => !c)).toBe(true);
    expect(cuts('local_native')).not.toContain(false);
  });

  it('no other service', () => {
    for (const p of PROVIDERS.filter((x) => !x.id.startsWith('local_'))) {
      for (const u of p.units) expect(u.capabilities(p.settings.defaults).appCuts).toBeUndefined();
    }
  });
});
