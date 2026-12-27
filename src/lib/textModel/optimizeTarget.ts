// src/lib/textModel/optimizeTarget.ts
//
// Which text model polishes speech before review (`optimizeSpeech`): reuses the user's configured text-model
// provider (its translation model, reasoning, key/address and listed models), preferring one already in the run's
// plan, else the first configured among OpenAI, Gemini and a compatible service. Null when none is usable: the run
// then bypasses optimization and speaks and reviews exactly as before.

import { presentProviders } from '../../providers/registry';
import type { ProviderEntry } from '../../stores/providerStore';
import { isMissing, readCredentials } from '../provider/credentials';
import type { AnyProvider } from '../provider/types';
import type { AuthContext } from '../run/types';
import { maxTokensFor, modelToUse, reasoningAskOf, translationTemperature } from './choice';
import type { TextModelCredentials } from './translation';
import { textModelIds } from './models';
import type { TextModelService } from './service';
import { migrateTextModelSettings, type TextModelSettings } from './unit';
import type { TextModelOptimizeTarget } from './optimize';

interface Candidate {
  service: TextModelService;
  settings: TextModelSettings;
  credentials: TextModelCredentials;
  modelIds: readonly string[];
}

/** The first candidate with a usable model and credentials; null when none has one. */
export function resolveOptimizeTarget(candidates: readonly Candidate[]): TextModelOptimizeTarget | null {
  for (const c of candidates) {
    const model = modelToUse(c.service, c.settings.translationModel, textModelIds(c.service, c.modelIds));
    if (model === null) continue;
    if (c.service !== 'compatible' && !c.credentials.apiKey?.trim()) continue;
    if (c.service === 'compatible' && !c.credentials.baseUrl?.trim()) continue;
    const reasoning = reasoningAskOf(c.settings.translationReasoning);
    const temperature = translationTemperature(c.service, model);
    const apiKey = c.credentials.apiKey?.trim();
    return {
      service: c.service,
      model,
      reasoning,
      maxTokens: maxTokensFor(c.service, model, reasoning),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(c.credentials.baseUrl !== undefined ? { baseUrl: c.credentials.baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
    };
  }
  return null;
}

const TEXT_MODEL_IDS: Readonly<Record<string, TextModelService>> = {
  openai_text: 'openai',
  gemini_text: 'gemini',
  openai_compatible: 'compatible',
};

/**
 * Resolves from `providerStore`'s loaded entries and listed models. `preferredIds` (e.g. the run's translation
 * provider ids) come first. Pure over its inputs besides reading the passed store snapshot — no loads, no writes.
 */
export function optimizeTargetFromStore(
  auth: AuthContext,
  entries: Readonly<Record<string, ProviderEntry>>,
  models: Readonly<Record<string, readonly { id: string }[]>>,
  preferredIds: readonly string[] = [],
): TextModelOptimizeTarget | null {
  const offered = new Map<string, AnyProvider>(presentProviders().filter((p) => TEXT_MODEL_IDS[p.id] !== undefined).map((p) => [p.id, p]));
  const ordered = [...new Set([...preferredIds, ...Object.keys(TEXT_MODEL_IDS)])]
    .map((id) => offered.get(id))
    .filter((p): p is AnyProvider => p !== undefined);
  const candidates: Candidate[] = [];
  for (const p of ordered) {
    const entry = entries[p.id];
    if (!entry) continue;
    const settings = migrateTextModelSettings(entry.settings as Record<string, unknown>);
    const read = readCredentials(p, settings, entry.credentials, auth);
    if (isMissing(read)) continue;
    candidates.push({
      service: TEXT_MODEL_IDS[p.id]!,
      settings,
      credentials: read,
      modelIds: (models[p.id] ?? []).map((m) => m.id),
    });
  }
  return resolveOptimizeTarget(candidates);
}
