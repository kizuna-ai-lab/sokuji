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
import { RUN_STAGES } from '../lineup/types';
import type { LineUp, RunStage } from '../lineup/types';
import type { AnyProvider } from '../provider/types';
import type { LanguagePair, PlanAccount, UnitCapabilities, UnitDefinition } from '../run/types';
import { presentProviders } from '../../providers/registry';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore, type ProviderEntry } from '../../stores/providerStore';
import { compose } from './compose';
import { typedRoute, typedUnitsFor, type TypedRoute } from './typed';
import { noSpeechCapabilities, providersIn, typedProvidersIn, unitFor } from './read';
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
   * The plan, and each of its providers' settings, credentials and pair (the provider store's entry itself), and the
   * entry of each provider of its typed units that has loaded.
   */
  | { state: 'ready'; plan: RunPlan; accounts: Readonly<Record<string, PlanAccount & { pair: LanguagePair }>> };

/** One object for every loading answer, so a hook that reads it does not re-render. */
const LOADING: PlanState = { state: 'loading' };

/**
 * The last answer, kept while what it was made from stands (`from`, compared one by one) and so do the entries of
 * its typed units' providers (`typed`), which its accounts carry: one object for every reader of the same stores, so
 * a hook that reads it does not re-render.
 */
let last: { from: readonly unknown[]; typed: readonly unknown[]; found: PlanState } | null = null;

const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

/** The entries of a ready plan's typed providers as they stand, loaded or not: what its accounts carry of them. */
function typedEntries(found: PlanState, entries: Readonly<Record<string, ProviderEntry>>): readonly unknown[] {
  return found.state === 'ready' ? typedProvidersIn(found.plan).map((p) => entries[p.id]) : [];
}

function kept(from: readonly unknown[], entries: Readonly<Record<string, ProviderEntry>>, find: () => PlanState): PlanState {
  if (!last || !same(last.from, from) || !same(last.typed, typedEntries(last.found, entries))) {
    const found = find();
    last = { from, typed: typedEntries(found, entries), found };
  }
  return last.found;
}

/**
 * A plan with the entry of each of its providers; loading while one of them has not loaded. The entry of each
 * provider of its typed units rides along once it has loaded, and is never waited for: without it the run's typing
 * is off, not the plan.
 */
function ready(plan: RunPlan, entries: Readonly<Record<string, ProviderEntry>>): PlanState {
  const accounts: Record<string, ProviderEntry> = {};
  for (const { id } of providersIn(plan)) {
    const entry: ProviderEntry | undefined = entries[id];
    if (!entry) return LOADING;
    accounts[id] = entry;
  }
  for (const { id } of typedProvidersIn(plan)) {
    const entry: ProviderEntry | undefined = entries[id];
    if (entry) accounts[id] = entry;
  }
  return { state: 'ready', plan, accounts };
}

/** The plan of a stored line-up: the composer's, once every provider it names has loaded. */
function storedPlan(lineUp: LineUp, providers: readonly AnyProvider[], entries: Readonly<Record<string, ProviderEntry>>): PlanState {
  // The providers the line-up names and this build offers here: the composer reads their settings, so the plan
  // waits for their entries. A line-up that leaves a stage out, or names a provider not offered, is refused
  // before any settings are read.
  const hosts: AnyProvider[] = [];
  let complete = true;
  // With Translate off only the transcriber is composed, so only its entry is awaited.
  for (const stage of lineUp.transcriptionOnly ? (['transcription'] as const) : RUN_STAGES) {
    const host = optionFor(lineUp, stage)?.host;
    const provider = host === undefined ? undefined : providers.find((p) => p.id === host);
    if (!provider) complete = false;
    else if (!hosts.includes(provider)) hosts.push(provider);
  }
  return kept(['stored', lineUp, complete, ...hosts.flatMap((p) => [p, entries[p.id]])], entries, () => {
    if (complete && hosts.some((p) => !entries[p.id])) return LOADING;
    const plan = compose(lineUp, { providers, settings: (id) => entries[id]?.settings });
    return isRefusal(plan) ? { state: 'refused', refusal: plan } : ready(plan, entries);
  });
}

/**
 * The plan as the stores stand. A stored line-up: the plan the composer makes of it, or its refusal. No line-up
 * stored yet: where this device runs meanwhile (`unstoredProvider` is `local_inference`), the plan of the line-up
 * the settings show; else the plan of the provider that runs meanwhile (the first offered when that id is not
 * offered here), alone (`wholePlan`), with the typed units it needs. Loading until the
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
  // Typed units as a stored line-up of it gets them (none chosen: the defaults), their entries once loaded.
  return kept(['unstored', provider, entry], entries, () => {
    const plan = wholePlan(provider);
    const typed = typedUnitsFor({}, plan, { providers, settings: (id) => entries[id]?.settings });
    return ready(typed ? { ...plan, typed } : plan, entries);
  });
}

/**
 * Hears every change of the two stores the plan is read from (the line-up store and the provider store), for code
 * outside React that follows `planFromStores()`: the listener reads the plan again and compares. Returns the
 * unsubscribe.
 */
export function subscribePlan(changed: () => void): () => void {
  const offs = [useLineUpStore.subscribe(() => changed()), useProviderStore.subscribe(() => changed())];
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

/**
 * Where typed text would go in the plan as the stores stand, or null while the plan is not ready or the
 * route has nowhere to go. A typed provider that has not loaded is no matter: only the transcriber's settings are read.
 */
export function useTypedRoute(): TypedRoute | null {
  const found = usePlan();
  return useMemo(() => (found.state === 'ready' ? typedRoute(found.plan, (p) => found.accounts[p.id]?.settings) : null), [found]);
}
