// src/lib/textModel/optimizeTarget.ts
//
// Which text model polishes speech before review: the provider the user chose for it (`optimizeSpeechProvider`), with
// its own model and reasoning for this (`optimizeModel`, `optimizeReasoning`) and the provider's key or address. Null
// when it cannot be used: the run then speaks and reviews the translation as it is, and no other service is asked.

import { presentProviders } from '../../providers/registry';
import type { ProviderEntry } from '../../stores/providerStore';
import { isMissing, readCredentials } from '../provider/credentials';
import type { AuthContext } from '../run/types';
import { fingerprint } from './fingerprint';
import { maxTokensFor, modelToUse, optimizeTemperature, reasoningAskOf } from './choice';
import { textModelIds } from './models';
import { OPTIMIZE_ANSWER_TOKENS } from './optimizeDefaults';
import type { TextModelService } from './service';
import { migrateTextModelSettings } from './unit';
import type { TextModelOptimizeTarget } from './optimizeTypes';

/** Model ids fetched from a service's model list, by provider and key: another key's list says nothing of this one's. */
const preparedModelIds = new Map<string, readonly string[]>();
const listKey = (providerId: string, apiKey: string | undefined) => `${providerId}:${fingerprint([apiKey?.trim() ?? ''])}`;
const modelListeners = new Set<() => void>();
let modelCacheVersion = 0;

/** Subscribes a UI (the recipient hint) to model-list cache updates so it recomputes from the same resolver as Start. */
export function subscribeOptimizeModelIds(listener: () => void): () => void {
  modelListeners.add(listener);
  return () => { modelListeners.delete(listener); };
}

/** Snapshot version of the fetched-model-id cache, for `useSyncExternalStore`. */
export function optimizeModelIdsVersion(): number {
  return modelCacheVersion;
}

/** Remembers a service's text-model ids, fetched with `apiKey`, so `optimizeTargetFromStore` resolves Automatic from them too. */
export function rememberOptimizeModelIds(providerId: string, apiKey: string | undefined, ids: readonly string[]): void {
  preparedModelIds.set(listKey(providerId, apiKey), ids);
  modelCacheVersion += 1;
  for (const listener of [...modelListeners]) listener();
}

/** Forgets remembered model lists: a test starts from none. */
export function forgetOptimizeModelIds(): void {
  preparedModelIds.clear();
  modelCacheVersion += 1;
  for (const listener of [...modelListeners]) listener();
}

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
  const ids = preparedModelIds.get(listKey(providerId, apiKey)) ?? [];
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
