// src/lib/plan/fromStores.ts
//
// The run plan as the stores stand: the one place the app reads it, for a
// start, the start gate and every surface. The stored line-up decides it: the
// plan is the one the composer makes of it. Until a line-up is stored, the
// plan is that of the line-up the settings show where this device runs meanwhile,
// else that of the provider that runs meanwhile, alone: its one whole-provider
// unit, or the units it declares for a session on it alone.
// Nothing the provider registry imports may import this file: it imports the
// registry (`fromStores.cycle.test.ts` checks it).
import { useMemo, useSyncExternalStore } from 'react';
import { optionFor } from '../lineup/catalog';
import { translateSidesOf } from '../lineup/translateSides';
import { RUN_STAGES } from '../lineup/types';
import type { LegName } from '../conversation/types';
import useAudioStore from '../../stores/audioStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { optimizeAsked } from '../textModel/optimizeScope';
import type { LineUp, RunStage } from '../lineup/types';
import type { AnyProvider } from '../provider/types';
import type { LanguagePair, PlanAccount, UnitCapabilities, UnitDefinition } from '../run/types';
import { presentProviders } from '../../providers/registry';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore, type ProviderEntry } from '../../stores/providerStore';
import { compose } from './compose';
import { noSpeechCapabilities, providersIn, unitFor } from './read';
import { isRefusal } from './types';
import type { PlanRefusal, RunPlan } from './types';
import { wholePlan } from './wholeUnit';

/** The plan a start would run now, or why there is none yet. */
export type PlanState =
  /** The line-up store has not loaded (or no provider is offered here), or an entry of the plan has not loaded: the surfaces show what they show while loading. */
  | { state: 'loading' }
  /** The stored line-up cannot run here: the composer's reason. The line-up page shows the stored choices, to be changed. */
  | { state: 'refused'; refusal: PlanRefusal }
  /**
   * The plan, and each of its providers' settings, credentials and pair (the provider store's entry itself).
   * `legPlans`: each running leg's own plan (spec 2026-12-12 per-side Translate §7.1): a side with Translate off
   * runs the transcriber alone. `plan` is the full plan when any running side translates, else the alone plan.
   */
  | { state: 'ready'; plan: RunPlan; legPlans: Readonly<Partial<Record<LegName, RunPlan>>>; accounts: Readonly<Record<string, PlanAccount & { pair: LanguagePair }>> };

/** One object for every loading answer, so a hook that reads it does not re-render. */
const LOADING: PlanState = { state: 'loading' };

/**
 * The last answer, kept while what it was made from stands (`from`, compared one by one): one object for every
 * reader of the same stores, so a hook that reads it does not re-render.
 */
let last: { from: readonly unknown[]; found: PlanState } | null = null;

function kept(from: readonly unknown[], find: () => PlanState): PlanState {
  if (!last || last.from.length !== from.length || last.from.some((value, i) => value !== from[i])) last = { from, found: find() };
  return last.found;
}

const SPEAKER_ONLY: readonly LegName[] = ['speaker'];
const PARTICIPANT_ONLY: readonly LegName[] = ['participant'];
const BOTH_LEGS: readonly LegName[] = ['speaker', 'participant'];

/** The legs the current audio mode runs (Me: speaker, Other: participant, Both: both), mirroring `legsFor`. */
function runningLegs(): readonly LegName[] {
  const mode = useAudioStore.getState().mode;
  return mode === 'both' ? BOTH_LEGS : mode === 'participant' ? PARTICIPANT_ONLY : SPEAKER_ONLY;
}

/**
 * Whether my translation is polished before it is spoken, as the settings ask: then a provider that would translate
 * and speak in one unit does them in two, where it can (`ComposeInput.speechApart`).
 */
function speechApartFor(legs: readonly LegName[], mineTranslates: boolean): boolean {
  return mineTranslates && legs.includes('speaker') && optimizeAsked(useSettingsStore.getState());
}

/** The line-up a start runs now, chosen or shown meanwhile on this device; null when one provider runs alone. */
function runningLineUp(): LineUp | null {
  const { lineUp, stored, unstoredProvider } = useLineUpStore.getState();
  return stored || unstoredProvider === 'local_inference' ? lineUp : null;
}

/** `speechApartFor` as the stores stand: a start that polishes nothing of mine has no text model to prepare. */
export function polishAskedFromStores(): boolean {
  const lineUp = runningLineUp();
  // One provider alone has no per-side Translate.
  return speechApartFor(runningLegs(), lineUp ? translateSidesOf(lineUp).speaker : true);
}

/** A plan with the entry of each of its providers; loading while one of them has not loaded. */
function ready(plan: RunPlan, legPlans: Readonly<Partial<Record<LegName, RunPlan>>>, entries: Readonly<Record<string, ProviderEntry>>): PlanState {
  const accounts: Record<string, ProviderEntry> = {};
  for (const p of [plan, ...Object.values(legPlans)]) {
    if (!p) continue;
    for (const { id } of providersIn(p)) {
      const entry: ProviderEntry | undefined = entries[id];
      if (!entry) return LOADING;
      accounts[id] = entry;
    }
  }
  return { state: 'ready', plan, legPlans, accounts };
}

/**
 * The plans of a stored line-up: the composer's full plan for the sides that translate, and the transcriber-alone
 * plan for the sides that do not (spec 2026-12-12 per-side Translate §7.1), each asked once; loading while a
 * provider either names has not loaded.
 */
function storedPlan(lineUp: LineUp, providers: readonly AnyProvider[], entries: Readonly<Record<string, ProviderEntry>>, legs: readonly LegName[] = runningLegs()): PlanState {
  const sides = translateSidesOf(lineUp);
  const needFull = legs.some((leg) => sides[leg]);
  const needAlone = legs.some((leg) => !sides[leg]);
  // The providers the line-up names and this build offers here: the composer reads their settings, so the plan
  // waits for their entries. A line-up that leaves a stage out, or names a provider not offered, is refused
  // before any settings are read. A side that only transcribes needs only the transcription provider, always among them.
  const hosts: AnyProvider[] = [];
  let complete = true;
  for (const stage of needFull ? RUN_STAGES : (['transcription'] as const)) {
    const host = optionFor(lineUp, stage)?.host;
    const provider = host === undefined ? undefined : providers.find((p) => p.id === host);
    if (!provider) complete = false;
    else if (!hosts.includes(provider)) hosts.push(provider);
  }
  const speechApart = speechApartFor(legs, sides.speaker);
  return kept(['stored', lineUp, legs, speechApart, complete, ...hosts.flatMap((p) => [p, entries[p.id]])], () => {
    if (complete && hosts.some((p) => !entries[p.id])) return LOADING;
    const input = { providers, settings: (id: string) => entries[id]?.settings, speechApart };
    const full = needFull ? compose({ ...lineUp, transcriptionOnly: false }, input) : null;
    if (full !== null && isRefusal(full)) return { state: 'refused', refusal: full };
    const alone = needAlone ? compose({ ...lineUp, transcriptionOnly: true }, input) : null;
    if (alone !== null && isRefusal(alone)) return { state: 'refused', refusal: alone };
    const legPlans: Partial<Record<LegName, RunPlan>> = {};
    for (const leg of legs) {
      const plan = sides[leg] ? full : alone;
      if (plan) legPlans[leg] = plan;
    }
    const plan = needFull ? full! : alone!;
    return ready(plan, legPlans, entries);
  });
}

/**
 * The plan as the stores stand. A stored line-up: the plan the composer makes of it, or its refusal. No line-up
 * stored yet: where this device runs meanwhile (`unstoredProvider` is `local_inference`), the plan of the line-up
 * the settings show; else the plan of the provider that runs meanwhile (the first offered when that id is not
 * offered here), alone (`wholePlan`). Loading until the
 * line-up store has loaded and every provider of the plan has its entry. The same object until the line-up, a
 * provider of the plan or its entry changes.
 */
export function planFromStores(): PlanState {
  const { lineUp, stored, unstoredProvider } = useLineUpStore.getState();
  const { entries } = useProviderStore.getState();
  const providers = presentProviders();
  if (stored) return lineUp ? storedPlan(lineUp, providers, entries) : LOADING;
  if (unstoredProvider === null) return LOADING;
  // This device meanwhile: the line-up the settings show (the local host's defaults until the migration writes one),
  // composed as a stored one is: Bing and Edge are providers of their own, never cloud models of the local one.
  if (unstoredProvider === 'local_inference' && lineUp) return storedPlan(lineUp, providers, entries);
  const provider: AnyProvider | undefined = providers.find((p) => p.id === unstoredProvider) ?? providers[0];
  const entry = provider ? entries[provider.id] : undefined;
  if (!provider || !entry) return LOADING;
  const speechApart = speechApartFor(runningLegs(), true);
  return kept(['unstored', provider, entry, speechApart], () => {
    const plan = wholePlan(provider, speechApart);
    // One provider alone has no per-side Translate: every leg runs this plan, whichever legs the audio mode opens.
    return { state: 'ready', plan, legPlans: { speaker: plan, participant: plan }, accounts: { [provider.id]: entry } };
  });
}

/**
 * Hears every change of the stores the plan is read from (line-up, provider, audio, and what asks for polishing), for code
 * outside React that follows `planFromStores()`: the listener reads the plan again and compares. Returns the
 * unsubscribe.
 */
export function subscribePlan(changed: () => void): () => void {
  const offs = [useLineUpStore.subscribe(() => changed()), useProviderStore.subscribe(() => changed()), useAudioStore.subscribe(() => changed()),
    useSettingsStore.subscribe(optimizeAsked, () => changed())];
  return () => { for (const off of offs) off(); };
}

/**
 * `planFromStores` for a component: it re-renders when the plan's line-up, a provider of it or its entry changes.
 * The list of offered providers is read on each store update.
 */
export function usePlan(): PlanState {
  return useSyncExternalStore(subscribePlan, planFromStores);
}

/** The unit that serves a stage, with its provider, its provider's settings and what it can do under them. */
export interface StageUnit { provider: AnyProvider; unit: UnitDefinition; settings: unknown; capabilities: UnitCapabilities }

/**
 * A stage's unit in a plan state, the same object while the state is. A plan that only transcribes has no unit for
 * translation (null), and for speech the transcriber's, which never speaks: a reader of what the run can do asks
 * it and finds nothing to speak with.
 */
function useUnitIn(found: PlanState, stage: RunStage): StageUnit | null {
  return useMemo(() => {
    if (found.state !== 'ready') return null;
    const planned = unitFor(found.plan, stage);
    if (!planned && stage !== 'speech') return null;
    const { provider, unit } = planned ?? unitFor(found.plan, 'transcription');
    const { settings } = found.accounts[provider.id];
    const capabilities = unit.capabilities(settings);
    return { provider, unit, settings, capabilities: planned ? capabilities : noSpeechCapabilities(capabilities) };
  }, [found, stage]);
}

/** The unit that serves `stage` in the plan as the stores stand, with its provider, settings and capabilities; null while the plan is not ready. */
export function useStageUnit(stage: RunStage): StageUnit | null {
  return useUnitIn(usePlan(), stage);
}
