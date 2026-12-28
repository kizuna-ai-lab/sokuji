// src/lib/textModel/optimizeScope.ts
//
// Whether a plan's translation may be optimized before it is spoken (`optimizeSpeech`): one answer for the settings, the
// preparation before a start and the run's shape. Dedicated translators and this device's models are (owner, 2026-12-28).

import type { RunPlan } from '../plan/types';
import { speaksApart } from '../plan/wholeUnit';
import { isTextModelProvider } from './ids';

/** `one_service`: one unit translates and speaks, gives no text in between, and its provider has no voice apart from it. `text_model`: a text model already wrote it. */
export type OptimizeBlock = 'one_service' | 'text_model';

/** The settings that ask for it: a service chosen, and my speech made. Review before speaking or not: without it, each sentence is spoken once polished. */
export function optimizeAsked(s: { optimizeSpeechProvider: string; textOnly: boolean }): boolean {
  return s.optimizeSpeechProvider !== '' && !s.textOnly;
}

/** Whether a run on this plan optimizes: nothing blocks it, and the text passes from one unit to another. */
export function optimizesOn(plan: Pick<RunPlan, 'byStage'>): boolean {
  const { translation, speech } = plan.byStage;
  return optimizeBlockedBy(plan) === null && !(translation && speech === translation);
}

/** Why a plan's translation is never optimized; null when it can be, also by a plan whose one unit would be two once it is asked for. */
export function optimizeBlockedBy(plan: Pick<RunPlan, 'byStage'>): OptimizeBlock | null {
  const { translation, speech } = plan.byStage;
  if (translation && speech === translation && !speaksApart(translation.provider)) return 'one_service';
  return isTextModelProvider(translation?.provider.id) ? 'text_model' : null;
}
