import { describe, expect, it } from 'vitest';
import { checkLegStagesOf, legTranslates, planForLeg } from './read';
import type { RunPlan } from './types';

const full = { units: [], byStage: { transcription: {}, translation: {}, speech: {} } } as unknown as RunPlan;
const alone = { units: [], byStage: { transcription: {} } } as unknown as RunPlan;

describe('per-leg plan readers (spec 2026-12-12 per-side Translate)', () => {
  it('gives a leg its own plan when the shape carries per-leg plans, else the shared one', () => {
    expect(planForLeg({ plan: full, legPlans: { speaker: alone, participant: full } }, 'speaker')).toBe(alone);
    expect(planForLeg({ plan: full, legPlans: { speaker: alone, participant: full } }, 'participant')).toBe(full);
    expect(planForLeg({ plan: full }, 'speaker')).toBe(full);
  });

  it('reads a side as not translating when its plan only transcribes, and reads translateSides first', () => {
    const shape = { plan: full, legPlans: { speaker: alone, participant: full } };
    expect(legTranslates(shape, 'speaker')).toBe(false);
    expect(legTranslates(shape, 'participant')).toBe(true);
    expect(legTranslates({ plan: full }, 'participant')).toBe(true);
    expect(legTranslates({ plan: alone }, 'speaker')).toBe(false);
    expect(legTranslates({ plan: alone, translateSides: { speaker: true, participant: false } }, 'speaker')).toBe(true);
  });
});

describe('checkLegStagesOf (readiness per leg)', () => {
  const soniox = { id: 'soniox' };
  const local = { id: 'local_inference' };
  const unit = (provider: { id: string }) => ({ provider });
  const fullLocal = { units: [unit(local)], byStage: { transcription: unit(local), translation: unit(local), speech: unit(local) } } as unknown as RunPlan;
  const aloneLocal = { units: [unit(local)], byStage: { transcription: unit(local) } } as unknown as RunPlan;
  const mixedHosts = { units: [unit(soniox), unit(local)], byStage: { transcription: unit(soniox), translation: unit(local), speech: unit(local) } } as unknown as RunPlan;
  const aloneSoniox = { units: [unit(soniox)], byStage: { transcription: unit(soniox) } } as unknown as RunPlan;

  it('is undefined when every leg runs the same plan, or there are no per-leg plans', () => {
    expect(checkLegStagesOf(undefined, local)).toBeUndefined();
    expect(checkLegStagesOf({ speaker: fullLocal, participant: fullLocal }, local)).toBeUndefined();
    expect(checkLegStagesOf({ speaker: aloneLocal }, local)).toBeUndefined();
  });

  it("names each running leg's stages of this provider when the legs' plans differ", () => {
    expect(checkLegStagesOf({ speaker: aloneLocal, participant: fullLocal }, local)).toEqual({
      speaker: ['transcription'], participant: ['transcription', 'translation', 'speech'],
    });
    // Another provider transcribes: this one serves nothing in the leg that only transcribes.
    expect(checkLegStagesOf({ speaker: aloneSoniox, participant: mixedHosts }, local)).toEqual({
      speaker: [], participant: ['translation', 'speech'],
    });
    expect(checkLegStagesOf({ speaker: mixedHosts, participant: aloneSoniox }, soniox)).toEqual({
      speaker: ['transcription'], participant: ['transcription'],
    });
  });
});
