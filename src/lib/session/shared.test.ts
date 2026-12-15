import { describe, it, expect } from 'vitest';
import { SPEED_OFF } from '../audio/speed/setting';
import { buildSharedSettings } from './shared';
import { TURN_DETECTION_DEFAULTS } from '../turn/turnDetectionSettings';

/** The participant's direction for the pair en → ja, as `reversedPair` gives it by the plain swap. */
const participant = { source: 'ja', target: 'en' };
const pauses = { sourceSeconds: 1.2, translationSeconds: 0.8 };
const segmentation = { mode: 'off' as const, sentencesPerRow: 0 };

describe('buildSharedSettings', () => {
  it('passes the pauses through', () => {
    expect(buildSharedSettings(participant, pauses, segmentation).pauses).toEqual(pauses);
  });

  it("says which direction is the participant's, and carries the display segmentation", () => {
    const shared = buildSharedSettings(participant, pauses, { mode: 'sentences', sentencesPerRow: 0 });
    expect(shared.reversed({ source: 'en', target: 'ja' })).toBe(false);
    expect(shared.reversed({ source: 'ja', target: 'en' })).toBe(true);
    expect(shared.segmentation).toEqual({ mode: 'sentences', sentencesPerRow: 0 });
  });

  it("names the provider's own reverse, and none when the pair has none (Stage 2 Palabra, ruling 9)", () => {
    // Palabra's `ja → en-us` runs its participant `en → ja`: the target's source code, not a plain swap.
    const palabra = buildSharedSettings({ source: 'en', target: 'ja' }, pauses, segmentation);
    expect(palabra.reversed({ source: 'en', target: 'ja' })).toBe(true);
    expect(palabra.reversed({ source: 'en-us', target: 'ja' })).toBe(false);
    const none = buildSharedSettings(null, pauses, segmentation);
    expect(none.reversed({ source: 'en', target: 'ja' })).toBe(false);
  });

  it("carries no instructions: they are each provider's own setting (Stage 2 Gemini, ruling 4)", () => {
    expect(buildSharedSettings(participant, pauses, segmentation)).not.toHaveProperty('instructions');
  });

  it('carries the word list and the session background, read once at start, and nothing for an empty list', () => {
    const words = { entries: [{ written: 'Soniox' }], background: 'Weekly sync.' };
    expect(buildSharedSettings(participant, pauses, segmentation, false, words).words).toEqual(words);
    expect(buildSharedSettings(participant, pauses, segmentation, false, { entries: [], background: ' ' })).not.toHaveProperty('words');
    expect(buildSharedSettings(participant, pauses, segmentation)).not.toHaveProperty('words');
  });

  it('carries the speed setting as it stood at start, off when not given', () => {
    const fixed = { mode: 'fixed' as const, max: 1.8, fixed: 1.2 };
    expect(buildSharedSettings(participant, pauses, segmentation, false, undefined, undefined, fixed).speed).toEqual(fixed);
    expect(buildSharedSettings(participant, pauses, segmentation).speed).toEqual(SPEED_OFF);
  });

  it('copies turn detection when given, and leaves it out otherwise', () => {
    const td = { ...TURN_DETECTION_DEFAULTS, threshold: 0.45 };
    expect(buildSharedSettings(participant, pauses, segmentation, false, undefined, td).turnDetection).toEqual(td);
    expect(buildSharedSettings(participant, pauses, segmentation)).not.toHaveProperty('turnDetection');
  });

  it('carries webgpuHallucinationFilter only when explicitly off', () => {
    expect(buildSharedSettings(participant, pauses, segmentation, false, undefined, undefined, undefined, false).webgpuHallucinationFilter).toBe(false);
    expect(buildSharedSettings(participant, pauses, segmentation)).not.toHaveProperty('webgpuHallucinationFilter');
  });
});
