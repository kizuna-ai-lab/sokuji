import { describe, expect, it } from 'vitest';
import { planOf, separatePlan, stubProvider, stubSpeechUnit, stubTextUnit, stubTranslationUnit, textAndSpeechPlan, transcribingPlan } from './testing';
import { typedRoute } from './typed';

describe('typedRoute', () => {
  it('a plan that only transcribes takes typed text as a source row', () => {
    expect(typedRoute(transcribingPlan(stubTextUnit().planned), () => undefined)).toEqual({ via: 'source' });
  });
  it('a separate translation takes typed text (case 1)', () => {
    const plan = separatePlan(stubTextUnit().planned, stubTranslationUnit().planned, stubSpeechUnit().planned);
    expect(typedRoute(plan, () => undefined)).toEqual({ via: 'translation' });
  });
  it('a unit that takes text keeps it (case 2)', () => {
    const plan = planOf(stubProvider('whole_text', { textInput: () => true }));
    expect(typedRoute(plan, () => undefined)).toEqual({ via: 'unit' });
  });
  it('a text unit without text beside a voice: own translation, the leg speaks (case 3)', () => {
    const text = stubTextUnit().planned;
    const tl = stubTranslationUnit().planned;
    const plan = { ...textAndSpeechPlan(text, stubSpeechUnit().planned), typed: { translation: tl } };
    expect(typedRoute(plan, () => undefined)).toEqual({ via: 'own', translation: tl, speech: 'leg' });
  });
  it('a whole unit without text: own translation and own voice (case 5)', () => {
    const tl = stubTranslationUnit().planned;
    const sp = stubSpeechUnit().planned;
    const plan = { ...planOf(stubProvider('whole')), typed: { translation: tl, speech: sp } };
    expect(typedRoute(plan, () => undefined)).toEqual({ via: 'own', translation: tl, speech: sp });
  });
  it('a whole unit without text and without a typed voice: own translation, no voice', () => {
    const tl = stubTranslationUnit().planned;
    const plan = { ...planOf(stubProvider('whole')), typed: { translation: tl } };
    expect(typedRoute(plan, () => undefined)).toEqual({ via: 'own', translation: tl, speech: null });
  });
  it('no typed units where they are needed: no route', () => {
    expect(typedRoute(planOf(stubProvider('whole')), () => undefined)).toBeNull();
  });
});
