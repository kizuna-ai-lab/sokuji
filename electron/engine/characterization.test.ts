// @vitest-environment node
/**
 * The planner held to the Python planner's own answers (characterization.json): every catalog card on each of the
 * characterisation machines, under each override, through resolve / resolveTranslate / resolveTts, and the three quant
 * pickers with each machine's budget, a tiny budget, and the card's first two quants as pins. As the Python suite
 * pins it: nothing downloaded, an empty bench cache, and no op coverage (the machines carry no device profiles).
 */
import './test/env';
import { describe, expect, it } from 'vitest';
import golden from './test/golden/characterization.json';
import { asrModel, translateModel, ttsModel, type Deployment, type ModelBase } from './catalog';
import { machine, type Machine } from './accel/machine';
import { llamacppVariantRow, resolve, resolveTranslate, resolveTts, selectVariant, tcPickQuant } from './planner';

type GoldenMachine = { os: string; arch: string; cpu_cores: number; apple_silicon: boolean; installed: string[]; fingerprint: string; tc_kinds: string[]; gpus: Array<[string, string, number]>; devices: unknown[]; generation: string };

const MACHINES: Record<string, { machine: Machine; platform: string; quantBudget: number | null }> = Object.fromEntries(
  Object.entries(golden.machines as unknown as Record<string, { machine: GoldenMachine; platform: string; quant_budget: number | null }>).map(([name, g]) => [name, {
    machine: machine({
      os: g.machine.os, arch: g.machine.arch, cpuCores: g.machine.cpu_cores, appleSilicon: g.machine.apple_silicon,
      installed: new Set(g.machine.installed), fingerprint: g.machine.fingerprint, tcKinds: g.machine.tc_kinds,
      gpus: g.machine.gpus, devices: [], generation: g.machine.generation,
    }),
    platform: g.platform,
    quantBudget: g.quant_budget,
  }]),
);

function snake(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snake);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), snake(v)]));
  }
  return value;
}

// The Python planner predates pinned revisions and per-rung extra files on a deployment, the revision on a plan's config,
// and the speech load mode (task #199): a deployment or plan that has none of them and a plan whose mode is the family's
// default (every card the golden covers) are compared without those keys.
function withoutNewDefaults(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNewDefaults);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([k, v]) => !((k === 'revision' && (v === null || v === '')) || (k === 'extra_files' && Array.isArray(v) && v.length === 0)
        || (k === 'tts_revision' && v === '') || (k === 'tts_mode' && v === 0)))
      .map(([k, v]) => [k, withoutNewDefaults(v)]));
  }
  return value;
}

const answer = (run: () => unknown): unknown => {
  try {
    return withoutNewDefaults(snake(run()));
  } catch (e) {
    return { error: (e as Error).name, message: (e as Error).message };
  }
};

const card = (id: string): ModelBase => (asrModel(id) ?? translateModel(id) ?? ttsModel(id))!;

// A deliberate change since the port (owner, card 7e164bd7; task #199): these golden cards load offline although their
// families stream, so each of their plans carries the speech load mode 1, which the Python planner predates.
const OFFLINE_SINCE_PORT = new Set(['supertonic-3', 'index-tts2.5']);
const loadsOffline = (result: unknown): unknown => (Array.isArray(result)
  ? result.map((p: { config: Record<string, unknown> }) => ({ ...p, config: { ...p.config, tts_mode: 1 } }))
  : result);
// Task #213 (after the port): these golden cards load offline on a CPU deployment and stream on a GPU, so each of their
// CPU plans carries the speech load mode 1.
const CPU_OFFLINE_SINCE_PORT = new Set(['qwen3-tts-0.6b', 'qwen3-tts-1.7b', 'voxcpm1-0.5b', 'voxcpm2', 'irodori-tts-v4-small']);
const loadsOfflineOnCpu = (result: unknown): unknown => (Array.isArray(result)
  ? result.map((p: { tier: string; config: Record<string, unknown> }) => (p.tier === 'cpu' ? { ...p, config: { ...p.config, tts_mode: 1 } } : p))
  : result);
const expectedTts = (c: Case): unknown => {
  if (OFFLINE_SINCE_PORT.has(c.model)) return loadsOffline(c.result);
  if (CPU_OFFLINE_SINCE_PORT.has(c.model)) return loadsOfflineOnCpu(c.result);
  return c.result;
};
// After the port (2026-12-09): the 1.8B Hunyuan cards moved to the 'hunyuan-1.8b' prompt family, which renders their
// chat template itself because llama.cpp's formatter drops its assistant turn. Each of their plans carries that family.
const HUNYUAN_18B_SINCE_PORT = new Set(['hy-mt2-1.8b', 'hy-mt15-1.8b']);
const expectedTranslate = (c: Case): unknown => (HUNYUAN_18B_SINCE_PORT.has(c.model) && Array.isArray(c.result)
  ? c.result.map((p: { config: Record<string, unknown> }) => ({ ...p, config: { ...p.config, prompt_family: 'hunyuan-1.8b' } }))
  : c.result);
const estBytes = (d: Deployment) => d.estBytes;
const formatReady = () => true;

type Case = { fn: string; machine: string; model: string; override?: string; pin?: string | null; budget?: number | null; result: unknown };

describe('the planner equals the Python planner', () => {
  it('has the machines and the cases', () => {
    expect(Object.keys(MACHINES).sort()).toEqual(['APPLE_SILICON', 'CPU_ONLY', 'CUDA_12GB', 'CUDA_24GB']);
    expect(golden.cases.length).toBeGreaterThan(3000);
  });

  it.each((golden.cases as Case[]).map((c, i) => [`${i} ${c.fn} ${c.machine} ${c.model} ${c.override ?? ''}${c.pin !== undefined ? ` pin=${c.pin}` : ''}${c.budget !== undefined ? ` budget=${c.budget}` : ''}`, c] as const))('%s', (_label, c) => {
    const { machine: m, platform } = MACHINES[c.machine];
    const opts = { machine: m, platform, cache: {}, downloaded: new Set<string>() };
    const pin = c.pin ?? null;
    const budget = c.budget ?? null;
    let got: unknown;
    switch (c.fn) {
      case 'resolve': got = answer(() => resolve(c.model, c.override, opts)); break;
      case 'resolve_translate': got = answer(() => resolveTranslate(c.model, c.override, { ...opts, estBytes, formatReady })); break;
      case 'resolve_tts': got = answer(() => resolveTts(c.model, c.override, { ...opts, estBytes })); break;
      case '_tc_pick_quant': got = answer(() => tcPickQuant(card(c.model), m, pin, budget, new Set())); break;
      case 'select_variant': got = answer(() => selectVariant(card(c.model), m, 0, pin, budget, new Set(), { estBytes, formatReady })); break;
      case '_llamacpp_variant_row': got = answer(() => llamacppVariantRow(card(c.model), m, pin, 0, budget, new Set(), { estBytes })); break;
      default: throw new Error(`unknown fn ${c.fn}`);
    }
    const expected = c.fn === 'resolve_tts' ? expectedTts(c) : c.fn === 'resolve_translate' ? expectedTranslate(c) : c.result;
    expect(got).toEqual(expected);
  });
});
