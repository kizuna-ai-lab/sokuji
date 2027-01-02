// src/lib/plan/read.ts
//
// Reading a run plan: its providers, the unit that serves a stage, whether a
// provider is the one that speaks, the one
// provider that stands for the run where a single id is asked for and its
// account, a provider's account as the run froze it, and what a stage's unit
// can do.
// Pure; nothing here reads a store or the registry.
import { RUN_STAGES } from '../lineup/types';
import type { RunStage } from '../lineup/types';
import type { LegName } from '../conversation/types';
import type { AnyProvider } from '../provider/types';
import type { RunShape } from '../session/types';
import type { ModelOption, PlanAccount, UnitCapabilities } from '../run/types';
import type { PlannedUnit, RunPlan } from './types';

/**
 * A leg's own plan (spec 2026-12-12 per-side Translate §7.1): the side's plan when the shape carries per-leg plans,
 * else the one `plan` both legs share.
 */
export function planForLeg(shape: Pick<RunShape, 'plan' | 'legPlans'>, leg: LegName): RunPlan {
  return shape.legPlans?.[leg] ?? shape.plan;
}

/** Whether the side behind this leg translates in the run (spec 2026-12-12 per-side Translate): its own plan's say, else `translateSides`. */
export function legTranslates(shape: Pick<RunShape, 'plan' | 'legPlans' | 'translateSides'>, leg: LegName): boolean {
  if (shape.translateSides && shape.translateSides[leg] !== undefined) return shape.translateSides[leg] !== false;
  return !transcribesOnly(planForLeg(shape, leg));
}

/** The providers of a plan, each once, in the order of their units. */
export function providersIn(plan: RunPlan): readonly AnyProvider[] {
  const providers: AnyProvider[] = [];
  for (const { provider } of plan.units) if (!providers.some((p) => p.id === provider.id)) providers.push(provider);
  return providers;
}

/** The unit that serves this stage of the run; none for a stage a plan that only transcribes leaves out. */
export function unitFor(plan: RunPlan, stage: 'transcription'): PlannedUnit;
export function unitFor(plan: RunPlan, stage: RunStage): PlannedUnit | undefined;
export function unitFor(plan: RunPlan, stage: RunStage): PlannedUnit | undefined {
  return plan.byStage[stage];
}

/**
 * Whether the plan only transcribes: no unit translates, so none speaks (owner, 2026-12-08). Its one unit is the
 * transcription unit; a reader of the other stages finds them absent, which means "not running".
 */
export function transcribesOnly(plan: RunPlan): boolean {
  return plan.byStage.translation === undefined;
}

/**
 * Whether the plan asks this provider for speech: a unit of it serves the speech stage. A managed provider's lease,
 * floor and voice claim read this, not whether the run speaks: with another provider's voice it is asked for text.
 */
export function servesSpeech(plan: RunPlan, provider: Pick<AnyProvider, 'id'>): boolean {
  return plan.byStage.speech?.provider.id === provider.id;
}

/**
 * Whether the plan asks this provider to transcribe: a unit of it serves the transcription stage. With
 * `servesSpeech` it tells a provider that only speaks in a plan (another provider's text, read by its voice) from
 * one that runs the whole session.
 */
export function servesTranscription(plan: RunPlan, provider: Pick<AnyProvider, 'id'>): boolean {
  return plan.byStage.transcription.provider.id === provider.id;
}

/** The stages a provider serves in a plan, in stage order; none for a provider that is not in it. */
export function stagesOf(plan: RunPlan, provider: Pick<AnyProvider, 'id'>): readonly RunStage[] {
  return RUN_STAGES.filter((stage) => plan.byStage[stage]?.provider.id === provider.id);
}

/**
 * What a provider's readiness check is told it serves (`CheckContext.stages`): its stages in the plan while
 * another provider serves the rest. Undefined when it serves every stage, or none: its check then reads all it
 * can serve.
 */
export function checkStagesOf(plan: RunPlan, provider: Pick<AnyProvider, 'id'>): readonly RunStage[] | undefined {
  const stages = stagesOf(plan, provider);
  return stages.length === 0 || stages.length === RUN_STAGES.length ? undefined : stages;
}

/**
 * What a provider's readiness check is told it serves in each running leg (`CheckContext.legStages`), when the legs
 * run different plans: a Both run where one side only transcribes (spec 2026-12-12 per-side Translate §7.3). Its
 * stages in each leg's own plan, none where it serves nothing there. Undefined when there are no per-leg plans or
 * every leg runs the same one: `checkStagesOf` says it all then.
 */
export function checkLegStagesOf(
  legPlans: Readonly<Partial<Record<LegName, RunPlan>>> | undefined,
  provider: Pick<AnyProvider, 'id'>,
): Partial<Record<LegName, readonly RunStage[]>> | undefined {
  if (!legPlans) return undefined;
  const legs = (Object.keys(legPlans) as LegName[]).filter((leg) => legPlans[leg] !== undefined);
  if (legs.every((leg) => legPlans[leg] === legPlans[legs[0]])) return undefined;
  const found: Partial<Record<LegName, readonly RunStage[]>> = {};
  for (const leg of legs) found[leg] = stagesOf(legPlans[leg]!, provider);
  return found;
}

/** The provider that transcribes: the run's identity where one provider id is asked for. */
export function transcriptionProvider(plan: RunPlan): AnyProvider {
  return plan.byStage.transcription.provider;
}

/**
 * The transcription provider's entry in a plan's accounts: the run's pair and settings where one provider's are asked
 * for. Throws when the accounts hold none for it.
 */
export function transcriptionAccount<A>(found: { plan: RunPlan; accounts: Readonly<Record<string, A>> }): A {
  const { id } = transcriptionProvider(found.plan);
  const account: A | undefined = found.accounts[id];
  if (account === undefined) throw new Error(`No account was found for ${id}, the plan's transcription provider.`);
  return account;
}

/** A provider's settings and saved credential values at start. Throws for a provider that is not in the plan. */
export function accountOf(shape: Pick<RunShape, 'accounts'>, p: Pick<AnyProvider, 'id'>): PlanAccount {
  const account: PlanAccount | undefined = shape.accounts[p.id];
  if (!account) throw new Error(`No account was frozen for ${p.id}: it is not a provider of this run's plan.`);
  return account;
}

/**
 * What a stage can do where no unit serves it, because the plan only transcribes: it never speaks, and has no
 * voice, speed or pair of its own. Turns, boundaries, text input and face-to-face are the transcriber's, read
 * through when asked, since a unit may compute them from what it is asked.
 */
export function noSpeechCapabilities(of: UnitCapabilities): UnitCapabilities {
  return {
    speech: 'never',
    participantSpeech: false,
    get turns() { return of.turns; },
    get boundaries() { return of.boundaries; },
    get textInput() { return of.textInput; },
    get faceToFace() { return of.faceToFace; },
  };
}

/**
 * What the unit that serves `stage` can do, under its provider's settings in `accounts`. A stage the plan lacks
 * serves nothing: what a transcriber without translation or speech can do (`noSpeechCapabilities`). `models`: what each
 * provider's check listed, for a capability that depends on the model that runs rather than the saved one.
 */
export function capabilitiesOf(shape: Pick<RunShape, 'plan' | 'accounts'> & Partial<Pick<RunShape, 'legPlans'>>, stage: RunStage, leg?: LegName, models: Readonly<Record<string, readonly ModelOption[] | undefined>> = {}): UnitCapabilities {
  const plan = leg === undefined ? shape.plan : planForLeg({ plan: shape.plan, ...(shape.legPlans ? { legPlans: shape.legPlans } : {}) }, leg);
  const planned = unitFor(plan, stage);
  if (!planned) return noSpeechCapabilities(capabilitiesOf(shape, 'transcription', leg, models));
  return planned.unit.capabilities(accountOf(shape, planned.provider).settings, models[planned.provider.id]);
}
