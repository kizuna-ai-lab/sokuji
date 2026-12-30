/**
 * MOSS's own settings: the model that reads, and a voice for each language it reads in. A voice is kept by language,
 * not by direction: whichever way a pair runs, Japanese is read in the voice chosen for Japanese.
 */
import type { MigrationInputs } from '../../lib/provider/types';
import { mossBase, mossVoiceKey } from './languages';

/** The models on offer, the default first. Older ones cost ten times as much and are left out. */
export const MOSS_MODELS = [
  { id: 'moss-tts-2.0-flash-preview', name: 'MOSS TTS 2.0 Flash' },
  { id: 'moss-tts-2.0-pro-preview', name: 'MOSS TTS 2.0 Pro' },
] as const;
export type MossModel = (typeof MOSS_MODELS)[number]['id'];

export interface MossSettings {
  model: MossModel;
  /** A voice id by the language it reads (`mossBase`). */
  voices: Record<string, string>;
}

export const MOSS_DEFAULTS: MossSettings = { model: MOSS_MODELS[0].id, voices: {} };

/** What `credentials.read` answers. */
export interface MossCredentials { apiKey: string }

/** The language whose voices read the languages MOSS keeps no voices for. */
export const STAND_IN_LANGUAGE = 'en';

/** The voice a language starts with, from MOSS's public library, by the languages it has voices for. */
export const DEFAULT_VOICES: Readonly<Record<string, { id: string; name: string }>> = {
  zh: { id: '6c3152b1-1d4f-4e49-ade3-09f447712fec', name: '暖暖' },
  ja: { id: '2d89f1c7-2570-4a03-84c0-514693690742', name: '明るくさわやかな声' },
  en: { id: '50289a1c-7abb-49a8-b14a-cfc0218e3fba', name: 'Judson - Warm, Grounded and Conversational' },
  es: { id: '839a1542-27fe-463c-a0ce-9bf977406257', name: 'Diana-suave, amable, tranquila' },
};

/** The voice that reads `language`: the chosen one, else the one the language starts with, else the stand-in's. */
export function mossVoiceFor(voices: Readonly<Record<string, string>>, language: string): string {
  const base = mossBase(language) ?? STAND_IN_LANGUAGE;
  return voices[base] || (DEFAULT_VOICES[base] ?? DEFAULT_VOICES[STAND_IN_LANGUAGE]).id;
}

/** Whether MOSS's list can hold voices of the language's own. */
export const mayHaveVoices = (language: string): boolean => mossVoiceKey(language) !== null;

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What was stored, kept to what this version knows: a model no longer offered is the default, a voice is an id. */
export function migrateMossSettings(stored: Readonly<Record<string, unknown>>, _inputs?: MigrationInputs): MossSettings {
  const model = MOSS_MODELS.find((m) => m.id === stored.model)?.id ?? MOSS_DEFAULTS.model;
  const voices: Record<string, string> = {};
  if (isTable(stored.voices)) for (const [language, voice] of Object.entries(stored.voices)) if (typeof voice === 'string' && voice !== '') voices[language] = voice;
  return { model, voices };
}
