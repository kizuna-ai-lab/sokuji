/**
 * Gemini Transcribe's `C`, `build` and `describe`: the session the adapter receives.
 */
import type { SessionContext } from '../../lib/contract/adapter';
import { AUTO } from '../../lib/language/code';
import type { ProviderRefusal, SharedSettings } from '../../lib/run/types';
import { wordsFor } from '../../lib/words/forService';
import { languageCodesFor } from './languages';
import { effectiveTranscribeModel, type GeminiTranscribeSettings } from './settings';

export interface GeminiTranscribeConfig {
  model: string;
  /** Manual turns: the client marks activity; auto: the server detects it. */
  manual: boolean;
  /** `[]`: Gemini detects the language. */
  languageCodes: string[];
  /**
   * The source is `auto`: a final's languageCode is passed on. A fixed source Gemini hears through detection
   * (Traditional Chinese, which has no locale of its own) keeps the leg's language on its rows.
   */
  detected: boolean;
  vocabulary?: string[];
}

export function buildGeminiTranscribe(context: SessionContext, s: GeminiTranscribeSettings, shared: SharedSettings): GeminiTranscribeConfig | ProviderRefusal {
  const model = effectiveTranscribeModel(s, shared.models);
  // A guard: the runner builds only after a ready answer, whose list is never empty.
  if (!model) return { refused: 'No Gemini live transcription model is available to this key.', code: 'models_required' };
  const languageCodes = languageCodesFor(context.direction.source);
  const vocabulary = wordsFor('gemini_transcribe', shared.words?.entries ?? [], '').terms;
  return {
    model,
    manual: context.turns === 'manual',
    languageCodes,
    detected: context.direction.source === AUTO,
    ...(vocabulary ? { vocabulary } : {}),
  };
}

export function describeGeminiTranscribe(c: GeminiTranscribeConfig): { asrModel: string } {
  return { asrModel: c.model };
}
