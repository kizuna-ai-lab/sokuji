/**
 * Gemini Transcribe's settings and models. It shares Gemini Live's key, so the credentials are Gemini's own.
 */
import type { ModelOption } from '../../lib/run/types';
import { compareGeminiModels } from '../gemini/settings';

export { geminiCredentials, type GeminiCredentials } from '../gemini/settings';

export interface GeminiTranscribeSettings {
  /** The transcribe model; '' until one is chosen, which means the default (`effectiveTranscribeModel`). */
  model: string;
}

export const GEMINI_TRANSCRIBE_DEFAULTS: GeminiTranscribeSettings = { model: '' };

export const GEMINI_TRANSCRIBE_DEFAULT_MODEL = 'gemini-transcribe-live-1';

/** What was stored, made valid: a string model is kept, anything else is the default. */
export function migrateGeminiTranscribeSettings(stored: Readonly<Record<string, unknown>>): GeminiTranscribeSettings {
  return { model: typeof stored.model === 'string' ? stored.model : GEMINI_TRANSCRIBE_DEFAULTS.model };
}

/** A transcription model of the Live API: its id names `transcribe-live`. */
export function isTranscribeLiveModel(id: string): boolean {
  return id.toLowerCase().includes('transcribe-live');
}

const NUMBERED = /^gemini-transcribe-live-(\d+)$/;

/**
 * Numbered ids first, the higher number first (`compareGeminiModels` reads `gemini-transcribe-live-1` as
 * version 0 and would put the older model first); then the rest, newest first.
 */
export function sortTranscribeModels(ids: readonly string[]): string[] {
  const numberOf = (id: string): number | null => {
    const m = NUMBERED.exec(id);
    return m ? Number(m[1]) : null;
  };
  return [...ids].sort((a, b) => {
    const na = numberOf(a);
    const nb = numberOf(b);
    if (na !== null && nb !== null) return nb - na || (a < b ? -1 : a > b ? 1 : 0);
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return compareGeminiModels(a, b);
  });
}

/**
 * The model a session runs: the saved one when listed, else the default when listed, else the first sorted;
 * the saved one while nothing is listed.
 */
export function effectiveTranscribeModel(s: Pick<GeminiTranscribeSettings, 'model'>, models: readonly ModelOption[]): string {
  const ids = models.map((m) => m.id);
  if (ids.includes(s.model)) return s.model;
  if (ids.includes(GEMINI_TRANSCRIBE_DEFAULT_MODEL)) return GEMINI_TRANSCRIBE_DEFAULT_MODEL;
  return sortTranscribeModels(ids)[0] ?? s.model;
}
