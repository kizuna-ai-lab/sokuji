// src/lib/textModel/optimizeTarget.ts
//
// Which text model polishes speech before review: the provider the user chose for it (`optimizeSpeechProvider`), with
// its own model and reasoning for this (`optimizeModel`, `optimizeReasoning`) and the provider's key or address. Null
// when it cannot be used: the run then speaks and reviews the translation as it is, and no other service is asked.

import { presentProviders } from '../../providers/registry';
import type { ProviderEntry } from '../../stores/providerStore';
import { isMissing, readCredentials } from '../provider/credentials';
import type { AuthContext } from '../run/types';
import { maxTokensFor, modelToUse, optimizeTemperature, reasoningAskOf } from './choice';
import { listedModelIds } from './listedModels';
import { textModelIds } from './models';
import { OPTIMIZE_ANSWER_TOKENS } from './optimizeDefaults';
import type { TextModelService } from './service';
import { migrateTextModelSettings } from './unit';
import type { TextModelOptimizeTarget } from './optimizeTypes';

export const TEXT_MODEL_IDS: Readonly<Record<string, TextModelService>> = {
  openai_text: 'openai',
  gemini_text: 'gemini',
  openai_compatible: 'compatible',
};

/** What polishes with `providerId`, from `providerStore`'s loaded entries and the models listed for its key. No loads, no writes. */
export function optimizeTargetFromStore(
  auth: AuthContext,
  entries: Readonly<Record<string, ProviderEntry>>,
  providerId: string,
): TextModelOptimizeTarget | null {
  const service = TEXT_MODEL_IDS[providerId];
  const provider = presentProviders().find((p) => p.id === providerId);
  const entry = entries[providerId];
  if (!service || !provider || !entry) return null;
  const settings = migrateTextModelSettings(entry.settings as Record<string, unknown>);
  const credentials = readCredentials(provider, settings, entry.credentials, auth);
  if (isMissing(credentials)) return null;
  const apiKey = credentials.apiKey?.trim();
  if (service === 'compatible' ? !credentials.baseUrl?.trim() : !apiKey) return null;
  const ids = listedModelIds(service, apiKey);
  const model = modelToUse(service, settings.optimizeModel, textModelIds(service, ids), 'optimize');
  if (model === null) return null;
  const reasoning = reasoningAskOf(settings.optimizeReasoning);
  const temperature = optimizeTemperature(service, model);
  return {
    service,
    model,
    reasoning,
    maxTokens: maxTokensFor(service, model, reasoning, OPTIMIZE_ANSWER_TOKENS),
    providerId,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(credentials.baseUrl !== undefined ? { baseUrl: credentials.baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
  };
}
