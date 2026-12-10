// src/lib/plan/typed.ts
//
// Where typed text goes in a run: the route (`typedRoute`) and the units a line-up gets for it
// (`typedUnitsFor`). Pure; nothing here connects or reads a store.
import { caps } from '../lineup/catalog';
import type { LineUp, ProviderCaps } from '../lineup/types';
import type { AnyProvider } from '../provider/types';
import { providersIn } from './read';
import { sameStages } from './types';
import type { PlannedUnit, RunPlan, TypedUnits } from './types';
import { unitsOf } from './wholeUnit';

/** What `typedUnitsFor` reads of the composer's input (`ComposeInput` is one): kept here so the plan modules do not import each other. */
export interface TypedInput {
  providers: readonly AnyProvider[];
  settings(providerId: string): unknown;
  catalog?: readonly ProviderCaps[];
}

/** The options typed text uses where the line-up names none: Bing translates it, Edge speaks it. */
export const TYPED_DEFAULTS = { translation: 'bing', speech: 'edge' } as const;

/**
 * Where typed text goes. `unit`: the transcription unit takes it. `translation`: the separate translation unit
 * takes it. `source`: the run only transcribes, so it is a source row. `own`: the typed units translate it, and
 * `speech` says who speaks it: the run's own voice (`'leg'`), the typed voice, or none.
 */
export type TypedRoute =
  | { via: 'unit' }
  | { via: 'translation' }
  | { via: 'source' }
  | { via: 'own'; translation: PlannedUnit; speech: 'leg' | PlannedUnit | null };

/** Whether the run's own voice speaks it: a speech unit that is not the transcription unit. */
const ownVoice = (plan: RunPlan): boolean => plan.byStage.speech !== undefined && plan.byStage.speech !== plan.byStage.transcription;

/** Where typed text goes in this plan, or null where it has nowhere to go (no typed units where they are needed). */
export function typedRoute(plan: RunPlan, settingsOf: (provider: AnyProvider) => unknown): TypedRoute | null {
  const { transcription, translation } = plan.byStage;
  if (!translation) return { via: 'source' };
  if (translation !== transcription) return { via: 'translation' };
  if (transcription.unit.capabilities(settingsOf(transcription.provider)).textInput) return { via: 'unit' };
  if (!plan.typed) return null;
  if (ownVoice(plan)) return { via: 'own', translation: plan.typed.translation, speech: 'leg' };
  return { via: 'own', translation: plan.typed.translation, speech: plan.typed.speech ?? null };
}

/**
 * Whether typed text can make a provider ready on its own, as `prepareTyped` does for one the plan's stages do not
 * use: one that is managed, leases its key, or starts both legs cannot. The choice here and the preparation there
 * ask the same, so a choice the preparation would refuse falls to the default instead of to nothing.
 */
export function readiesAlone(p: AnyProvider): boolean {
  return p.kind !== 'managed' && !p.session?.acquire && !p.session?.startBoth;
}

/**
 * The typed units for a plan whose own stages do not take typed text, or undefined where one does (or no
 * translation unit is found). The line-up's choice wins when its provider is offered, not managed, can be made
 * ready for typed text (`readiesAlone`, unless the plan's stages use it already), and has a unit for exactly that
 * stage; else the automatic one.
 */
export function typedUnitsFor(lineUp: Pick<LineUp, 'typedTranslation' | 'typedSpeech'>, plan: RunPlan, input: TypedInput): TypedUnits | undefined {
  // Without typed units the route is null exactly when rules 1-3 all fail: the run's own stages cannot take it.
  if (typedRoute({ ...plan, typed: undefined }, (provider) => input.settings(provider.id)) !== null) return undefined;
  const own = providersIn(plan);
  const find = (stage: 'translation' | 'speech', chosen: string | undefined): PlannedUnit | undefined => {
    for (const id of [chosen, TYPED_DEFAULTS[stage]]) {
      if (id === undefined) continue;
      const host = caps(id, input.catalog)?.host;
      const provider = host === undefined ? undefined : input.providers.find((p) => p.id === host);
      if (!provider || provider.kind === 'managed') continue;
      if (!own.some((p) => p.id === provider.id) && !readiesAlone(provider)) continue;
      const s = input.settings(provider.id);
      const want = new Set([stage] as const);
      for (const unit of unitsOf(provider)) {
        const got = unit.occupies(s, want);
        if (got !== null && sameStages(got, want)) return { provider, unit, stages: got };
      }
    }
    return undefined;
  };
  const translation = find('translation', lineUp.typedTranslation);
  if (!translation) return undefined;
  const speech = ownVoice(plan) ? undefined : find('speech', lineUp.typedSpeech);
  return { translation, ...(speech ? { speech } : {}) };
}
