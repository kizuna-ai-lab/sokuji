import { describe, expect, it } from 'vitest';
import { legTranslates, planForLeg } from './read';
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
