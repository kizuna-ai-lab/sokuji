/**
 * Gemini Transcribe's readiness: the live transcription models this key
 * reaches. The listing is shared (`../geminiModels`); this keeps the
 * transcription filter and the sort.
 */
import type { CheckContext, CheckResult } from '../../lib/provider/types';
import { listGeminiModels, type GeminiCheckDeps } from '../geminiModels';
import { isTranscribeLiveModel, sortTranscribeModels, type GeminiCredentials, type GeminiTranscribeSettings } from './settings';

export function createGeminiTranscribeCheck(deps: GeminiCheckDeps = {}) {
  return async (k: GeminiCredentials, _s: GeminiTranscribeSettings, ctx: CheckContext): Promise<CheckResult> => {
    const listing = await listGeminiModels(k.apiKey, ctx.signal, deps);
    if (!listing.ok) return listing;
    const found = sortTranscribeModels(listing.ids.filter(isTranscribeLiveModel));
    if (found.length === 0) return { ok: false, code: 'no_transcription_model', reason: 'This key lists no Gemini live transcription model.' };
    return { ok: true, models: found.map((id) => ({ id })) };
  };
}

export const checkGeminiTranscribe = createGeminiTranscribeCheck();
