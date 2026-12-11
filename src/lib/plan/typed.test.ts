import { describe, expect, it } from 'vitest';
import { RELEASED } from '../../providers/registry';
import { allStagesBy, hostDefaults } from '../lineup/catalog';
import type { LineUp, RunStage } from '../lineup/types';
import { choiceInput } from './choice';
import { compose } from './compose';
import { planOf, separatePlan, stubProvider, stubSpeechUnit, stubTextUnit, stubTranslationUnit, textAndSpeechPlan, transcribingPlan } from './testing';
import { typedRoute, type TypedRoute } from './typed';
import { isRefusal } from './types';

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

describe('typedRoute over the released providers, each on its own line-up (spec §5)', () => {
  // The released providers under their default settings, as the line-up page and the store compose before an entry
  // loads; each line-up is the one its host runs when nothing finer is chosen.
  const input = choiceInput(RELEASED, {});
  const said = (route: TypedRoute | null): string => {
    if (route === null) return 'none';
    if (route.via !== 'own') return route.via;
    const speech = route.speech === null ? 'unspoken' : route.speech === 'leg' ? 'leg' : route.speech.provider.id;
    return `own: ${route.translation.provider.id} + ${speech}`;
  };
  const routeOf = (stages: Pick<LineUp, RunStage>): string => {
    const plan = compose(stages, input);
    if (isRefusal(plan)) throw new Error(`${JSON.stringify(stages)} is refused: ${JSON.stringify(plan)}`);
    return said(typedRoute(plan, (provider) => input.settings(provider.id)));
  };

  const BY_ITS_LINE_UP: Record<string, string> = {
    // Soniox's own voice reads the typed translation (case 3).
    kizunaai_soniox: 'own: bing + leg',
    soniox: 'own: bing + leg',
    // A whole unit without text and without a voice to lend: Bing and Edge (case 5).
    kizunaai_qwen: 'own: bing + edge',
    qwen_livetranslate: 'own: bing + edge',
    volcengine_ast2: 'own: bing + edge',
    palabraai: 'own: bing + edge',
    openai_translate: 'own: bing + edge',
    openai_live: 'own: bing + edge',
    gemini: 'own: bing + edge',
    // Its unit takes the text (case 2).
    openai: 'unit',
    local_native: 'unit',
    // A line-up of separate stages: this device's free one (recognition, Bing, Edge), and a text model's (case 1).
    local_inference: 'translation',
    bing: 'translation',
    edge: 'translation',
    openai_text: 'translation',
    gemini_text: 'translation',
    openai_compatible: 'translation',
  };

  it('names every released provider', () => {
    expect(Object.keys(BY_ITS_LINE_UP).sort()).toEqual(RELEASED.map((p) => p.id).sort());
  });

  it.each(Object.entries(BY_ITS_LINE_UP))('%s, on its own line-up: %s', (id, route) => {
    expect(routeOf(hostDefaults(id))).toBe(route);
  });

  it('local, on every stage: its unit takes the text', () => {
    expect(routeOf(allStagesBy('local_inference'))).toBe('unit');
  });
});
