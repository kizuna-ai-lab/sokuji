// src/lib/plan/read.test.ts
import { describe, expect, it } from 'vitest';
import { RUN_STAGES } from '../lineup/types';
import { accountOf, capabilitiesOf, checkStagesOf, providersIn, servesSpeech, stagesOf, transcribesOnly, transcriptionAccount, transcriptionProvider, typedStagesOf, unitFor } from './read';
import { planOf, stubProvider, transcribingPlan } from './testing';
import type { PlannedUnit, RunPlan } from './types';

describe('reading a plan', () => {
  it('names each provider once, in unit order, the unit of each stage, and the transcribing provider', () => {
    const local = stubProvider('local_inference');
    const soniox = stubProvider('soniox');
    const text: PlannedUnit = { ...planOf(soniox).units[0], stages: ['transcription', 'translation'] };
    const voice: PlannedUnit = { ...planOf(local).units[0], stages: ['speech'] };
    const plan: RunPlan = { units: [text, voice], byStage: { transcription: text, translation: text, speech: voice } };
    expect(providersIn(plan)).toEqual([soniox, local]);
    expect(providersIn(planOf(soniox))).toEqual([soniox]);
    expect(RUN_STAGES.map((stage) => unitFor(plan, stage))).toEqual([text, text, voice]);
    expect(transcriptionProvider(plan)).toBe(soniox);
  });

  it("answers a provider's account as the run froze it, and throws for a provider not in the plan", () => {
    const account = { settings: { region: 'eu' }, credentials: { apiKey: 'k' } };
    const shape = { accounts: { soniox: account } };
    expect(accountOf(shape, stubProvider('soniox'))).toBe(account);
    expect(() => accountOf(shape, stubProvider('openai'))).toThrow(/openai/);
  });

  it("answers the transcribing provider's account, whatever else the accounts hold", () => {
    const local = stubProvider('local_inference');
    const soniox = stubProvider('soniox');
    const text: PlannedUnit = { ...planOf(soniox).units[0], stages: ['transcription', 'translation'] };
    const voice: PlannedUnit = { ...planOf(local).units[0], stages: ['speech'] };
    const plan: RunPlan = { units: [voice, text], byStage: { transcription: text, translation: text, speech: voice } };
    const heard = { pair: { source: 'ja', target: 'en' } };
    const spoken = { pair: { source: 'en', target: 'ja' } };
    expect(transcriptionAccount({ plan, accounts: { local_inference: spoken, soniox: heard } })).toBe(heard);
    expect(transcriptionAccount({ plan: planOf(local), accounts: { local_inference: spoken, soniox: heard } })).toBe(spoken);
  });

  it('throws when the transcribing provider has no account', () => {
    const accounts = { openai: { pair: { source: 'ja', target: 'en' } } };
    expect(() => transcriptionAccount({ plan: planOf(stubProvider('soniox')), accounts })).toThrow(/soniox/);
  });

  it("asks a stage's unit for its capabilities under its own provider's settings", () => {
    const local = stubProvider('local_inference', { speech: 'always', turns: (s: { manual: boolean }) => (s.manual ? ['manual'] : ['auto']) });
    const soniox = stubProvider('soniox', { turns: (s: { manual: boolean }) => (s.manual ? ['auto', 'manual'] : ['auto']) });
    const text: PlannedUnit = { ...planOf(soniox).units[0], stages: ['transcription', 'translation'] };
    const voice: PlannedUnit = { ...planOf(local).units[0], stages: ['speech'] };
    const shape = {
      plan: { units: [text, voice], byStage: { transcription: text, translation: text, speech: voice } },
      accounts: { soniox: { settings: { manual: true }, credentials: {} }, local_inference: { settings: { manual: false }, credentials: {} } },
    };
    expect(capabilitiesOf(shape, 'transcription').turns).toEqual(['auto', 'manual']);
    expect(capabilitiesOf(shape, 'speech').speech).toBe('always');
    expect(capabilitiesOf(shape, 'speech').turns).toEqual(['auto']);
  });
});

// A provider of typed text alone is checked for its typed stages; a provider of the plan's stages, as ever.
describe("the stages a typed unit's provider is checked for", () => {
  const unitOf = (id: string, stages: PlannedUnit['stages']): PlannedUnit => ({ ...planOf(stubProvider(id)).units[0], stages });
  const whole = unitOf('soniox', RUN_STAGES);
  const base: RunPlan = { units: [whole], byStage: { transcription: whole, translation: whole, speech: whole } };

  it('a typed translator alone is told translation, a typed voice alone speech, and one that is both, both', () => {
    const bing = unitOf('bing', ['translation']);
    const edge = unitOf('edge', ['speech']);
    const apart: RunPlan = { ...base, typed: { translation: bing, speech: edge } };
    expect(checkStagesOf(apart, bing.provider)).toEqual(['translation']);
    expect(checkStagesOf(apart, edge.provider)).toEqual(['speech']);
    expect(typedStagesOf(apart, edge.provider)).toEqual(['speech']);
    const local = stubProvider('local_inference');
    const one: RunPlan = { ...base, typed: { translation: { ...unitOf('x', ['translation']), provider: local }, speech: { ...unitOf('y', ['speech']), provider: local } } };
    expect(checkStagesOf(one, local)).toEqual(['translation', 'speech']);
    // A provider of neither is told nothing, as before: its check reads all it can serve.
    expect(checkStagesOf(apart, stubProvider('openai'))).toBeUndefined();
    expect(typedStagesOf(apart, stubProvider('openai'))).toEqual([]);
  });

  it("leaves a provider of the plan's stages as it was, though a typed unit is its too", () => {
    const voice = unitOf('soniox', ['speech']);
    const whole: RunPlan = { ...base, typed: { translation: unitOf('bing', ['translation']), speech: { ...voice, provider: base.units[0].provider } } };
    expect(checkStagesOf(whole, base.units[0].provider)).toBeUndefined();
    expect(typedStagesOf(whole, base.units[0].provider)).toEqual([]);
    const text = unitOf('local_inference', ['transcription', 'translation']);
    const split: RunPlan = { units: [text], byStage: { transcription: text, translation: text }, typed: { translation: unitOf('bing', ['translation']), speech: { ...unitOf('z', ['speech']), provider: text.provider } } };
    expect(checkStagesOf(split, text.provider)).toEqual(['transcription', 'translation']);
    expect(typedStagesOf(split, text.provider)).toEqual([]);
  });
});

describe('whether a plan asks a provider for speech', () => {
  it('is true of the provider whose unit serves the speech stage, and of no other', async () => {
    const { servesSpeech } = await import('./read');
    const { stubProvider, stubTextUnit, stubSpeechUnit, textAndSpeechPlan } = await import('./testing');
    const { wholePlan } = await import('./wholeUnit');
    const plan = textAndSpeechPlan(stubTextUnit().planned, stubSpeechUnit().planned);
    expect(servesSpeech(plan, { id: 'stub_voice' })).toBe(true);
    expect(servesSpeech(plan, { id: 'stub_text' })).toBe(false);
    const alone = stubProvider('alone');
    expect(servesSpeech(wholePlan(alone), alone)).toBe(true);
    expect(servesSpeech(wholePlan(alone), { id: 'elsewhere' })).toBe(false);
  });
});

describe('whether a plan asks a provider to transcribe', () => {
  it('is true of the provider whose unit serves the transcription stage, and of no other', async () => {
    const { servesTranscription } = await import('./read');
    const { stubProvider, stubTextUnit, stubSpeechUnit, textAndSpeechPlan } = await import('./testing');
    const { wholePlan } = await import('./wholeUnit');
    const plan = textAndSpeechPlan(stubTextUnit().planned, stubSpeechUnit().planned);
    expect(servesTranscription(plan, { id: 'stub_text' })).toBe(true);
    expect(servesTranscription(plan, { id: 'stub_voice' })).toBe(false);
    const alone = stubProvider('alone');
    expect(servesTranscription(wholePlan(alone), alone)).toBe(true);
    expect(servesTranscription(wholePlan(alone), { id: 'elsewhere' })).toBe(false);
  });
});

describe('a plan that only transcribes', () => {
  const trOnly: PlannedUnit = { ...planOf(stubProvider('soniox')).units[0], stages: ['transcription'] };
  const accounts = { soniox: { settings: {}, credentials: {} } };

  it('has no translation or speech unit, and says so', () => {
    const plan = transcribingPlan(trOnly);
    expect(transcribesOnly(plan)).toBe(true);
    expect(transcribesOnly(planOf(stubProvider('soniox')))).toBe(false);
    expect(unitFor(plan, 'translation')).toBeUndefined();
    expect(unitFor(plan, 'speech')).toBeUndefined();
    expect(stagesOf(plan, trOnly.provider)).toEqual(['transcription']);
    expect(servesSpeech(plan, trOnly.provider)).toBe(false);
    expect(checkStagesOf(plan, trOnly.provider)).toEqual(['transcription']);
  });

  it("never speaks: its speech capabilities are none, the rest the transcriber's", () => {
    const caps = capabilitiesOf({ plan: transcribingPlan(trOnly), accounts }, 'speech');
    expect(caps.speech).toBe('never');
    expect(caps.participantSpeech).toBe(false);
    expect(caps.turns).toEqual(capabilitiesOf({ plan: transcribingPlan(trOnly), accounts }, 'transcription').turns);
  });

  it("reads boundaries, text input and face-to-face from the transcriber, and has no voice or speed limit", () => {
    // Values that differ from the stub's defaults, so a getter returning a constant is caught.
    const provider = stubProvider('soniox', { speech: 'always', turns: () => ['manual'], boundaries: () => 'provider', textInput: () => true, faceToFace: true, speedLimit: 2 });
    const unit: PlannedUnit = { ...planOf(provider).units[0], stages: ['transcription'] };
    const plan = transcribingPlan(unit);
    const caps = capabilitiesOf({ plan, accounts }, 'speech');
    expect(caps.boundaries).toBe('provider');
    expect(caps.textInput).toBe(true);
    expect(caps.faceToFace).toBe(true);
    expect(caps.turns).toEqual(['manual']);
    expect(caps.speech).toBe('never');
    expect(caps).not.toHaveProperty('speaks');
    expect(caps).not.toHaveProperty('speedLimit');
  });
});
