import { describe, it, expect } from 'vitest';
import { stubProvider, transcribingPlan } from '../../lib/plan/testing';
import type { PlannedUnit } from '../../lib/plan/types';
import { wholePlan } from '../../lib/plan/wholeUnit';
import { kizunaSonioxMinimumBalance, sonioxRolesFloorMicroUsd } from './kizunaBudget';
import { leaseRequest, requestedRoles } from './leaseRequest';

const unitOf = (id: string, stages: PlannedUnit['stages']): PlannedUnit => ({ ...wholePlan(stubProvider(id)).units[0], stages });
const full = wholePlan(stubProvider('kizunaai_soniox'));
const alone = transcribingPlan(unitOf('kizunaai_soniox', ['transcription']));
const split = { region: 'us' as const, bothModeSharedSession: true };

const both = (speaker: boolean, participant: boolean, extra: Record<string, unknown> = {}) => ({
  legs: ['speaker', 'participant'] as const,
  textOnly: false,
  participantSpeech: true,
  plan: speaker || participant ? full : alone,
  legPlans: { speaker: speaker ? full : alone, participant: participant ? full : alone },
  translateSides: { speaker, participant },
  ...extra,
});

describe('hosted session-key request per side (spec 2026-12-12 per-side Translate)', () => {
  it('always splits a mixed run, even with shared Both on, and speaks only the translating sides', () => {
    const speakerOff = leaseRequest(both(false, true), split, true);
    expect(speakerOff).toMatchObject({ mode: 'both', bothSplit: true, textOnly: true, participantSpeaks: true });
    expect(requestedRoles(speakerOff)).toEqual(['spk_stt', 'par_stt', 'par_tts']);

    const participantOff = leaseRequest(both(true, false), split, true);
    expect(participantOff).toMatchObject({ mode: 'both', bothSplit: true, textOnly: false, participantSpeaks: false });
    expect(requestedRoles(participantOff)).toEqual(['spk_stt', 'spk_tts', 'par_stt']);
  });

  // Spec §9: each side off, shared Both on and off, the participant-speech flag on and off.
  it.each([
    [false, true, true, ['spk_stt', 'par_stt', 'par_tts']],
    [false, true, false, ['spk_stt', 'par_stt']],
    [true, false, true, ['spk_stt', 'spk_tts', 'par_stt']],
    [true, false, false, ['spk_stt', 'spk_tts', 'par_stt']],
  ] as const)('speaker %s, participant %s, participant speech %s: the roles are %j, whatever shared Both says', (speaker, participant, participantSpeech, roles) => {
    for (const bothModeSharedSession of [true, false]) {
      const r = leaseRequest(both(speaker, participant, { participantSpeech }), { region: 'us', bothModeSharedSession }, participantSpeech);
      expect(r).toMatchObject({ mode: 'both', bothSplit: true, textOnly: !speaker });
      expect(requestedRoles(r)).toEqual([...roles]);
      expect(kizunaSonioxMinimumBalance({ ...both(speaker, participant, { participantSpeech }), faceToFace: false } as never, { region: 'us', bothModeSharedSession }, participantSpeech))
        .toBe(sonioxRolesFloorMicroUsd(requestedRoles(r)));
    }
  });

  it('leaves both-on unchanged: shared Both stays shared', () => {
    const r = leaseRequest(both(true, true), split, false);
    expect(r).toMatchObject({ mode: 'both', bothSplit: false, textOnly: false });
    expect(requestedRoles(r)).toEqual(['mix_stt', 'mix_tts']);
  });

  it('prices the floor of the same per-side roles', () => {
    const r = leaseRequest(both(false, true), split, true);
    expect(kizunaSonioxMinimumBalance({ ...both(false, true), faceToFace: false } as never, split, true))
      .toBe(sonioxRolesFloorMicroUsd(requestedRoles(r)));
    expect(kizunaSonioxMinimumBalance({ ...both(false, true), faceToFace: false } as never, split, true)).toBe(16667);
  });
});
