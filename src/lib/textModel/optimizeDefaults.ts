// src/lib/textModel/optimizeDefaults.ts
//
// What polishing a translation before it is spoken asks of a model where the user does not choose: its own values, so
// tuning the translation's (`choice.ts`, `models.ts`) never changes polishing, nor the other way round (owner,
// 2026-12-28). They start equal to the translation's.

import type { ReasoningChoice } from './choice';
import type { TextModelService } from './service';

/** How steady polishing is asked to be, sent only to a model known to take a temperature. */
export const OPTIMIZE_TEMPERATURE = 0.2;

/** The tokens one polished sentence may take before any reasoning. */
export const OPTIMIZE_ANSWER_TOKENS = 1024;

/** The models "Automatic" stands for, in order of preference: fast, since the sentence waits for it. */
export const OPTIMIZE_MODEL_PREFERENCES: Readonly<Record<Exclude<TextModelService, 'compatible'>, readonly string[]>> = {
  openai: ['gpt-6-luna', 'gpt-4.1-mini', 'gpt-6.1-terra'],
  gemini: ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.8-flash'],
};

/** The least reasoning the model takes. */
export const DEFAULT_OPTIMIZE_REASONING_CHOICE: ReasoningChoice = { level: 'lowest', typed: '' };
