/**
 * Gemini's readiness (spec: "Readiness is one check"): the Live models this
 * key reaches, listed as the old client listed them
 * (`GeminiClient.ts:204-233`). The listing itself is shared
 * (`../geminiModels`); this keeps the Live filter and the sort.
 */
import type { CheckContext, CheckResult } from '../../lib/provider/types';
import { listGeminiModels, type GeminiCheckDeps } from '../geminiModels';
import { isGeminiLiveModel, sortGeminiModels, type GeminiCredentials, type GeminiSettings } from './settings';

export { CHECK_TIMEOUT_MS, GEMINI_MODELS_URL, MAX_MODEL_PAGES, type GeminiCheckDeps } from '../geminiModels';

export function createGeminiCheck(deps: GeminiCheckDeps = {}) {
  return async (k: GeminiCredentials, _s: GeminiSettings, ctx: CheckContext): Promise<CheckResult> => {
    const listing = await listGeminiModels(k.apiKey, ctx.signal, deps);
    if (!listing.ok) return listing;
    const live = sortGeminiModels(listing.ids.filter(isGeminiLiveModel));
    if (live.length === 0) return { ok: false, code: 'no_realtime_model', reason: 'This key lists no Gemini Live model.' };
    return { ok: true, models: live.map((id) => ({ id })) };
  };
}

export const checkGemini = createGeminiCheck();
