/**
 * MOSS's own settings: the model that reads, and a voice for each language it reads in. A voice is kept by language,
 * not by direction: whichever way a pair runs, Japanese is read in the voice chosen for Japanese.
 */
import type { MigrationInputs } from '../../lib/provider/types';
import { mossBase } from './languages';

/** The models on offer, the default first. Older ones cost ten times as much and are left out. */
export const MOSS_MODELS = [
  { id: 'moss-tts-2.0-flash-preview', name: 'MOSS TTS 2.0 Flash' },
  { id: 'moss-tts-2.0-pro-preview', name: 'MOSS TTS 2.0 Pro' },
] as const;
export type MossModel = (typeof MOSS_MODELS)[number]['id'];

/** A voice as it is kept: its name with it, so it can be named before MOSS's list has come, or when it left the list. */
export interface MossVoiceChoice { id: string; name: string }
export type MossVoices = Readonly<Record<string, MossVoiceChoice>>;

export interface MossSettings {
  model: MossModel;
  /** The voice chosen for a language, by the language it reads (`mossBase`). */
  voices: MossVoices;
}

export const MOSS_DEFAULTS: MossSettings = { model: MOSS_MODELS[0].id, voices: {} };

/** What `credentials.read` answers. */
export interface MossCredentials { apiKey: string }

/** The language whose voices read the languages MOSS keeps no voices for. */
export const STAND_IN_LANGUAGE = 'en';

/** The voice a language starts with, from MOSS's public library, by the languages it has voices for. */
export const DEFAULT_VOICES: MossVoices = {
  zh: { id: '6c3152b1-1d4f-4e49-ade3-09f447712fec', name: '暖暖' },
  ja: { id: '2d89f1c7-2570-4a03-84c0-514693690742', name: '明るくさわやかな声' },
  en: { id: '50289a1c-7abb-49a8-b14a-cfc0218e3fba', name: 'Judson - Warm, Grounded and Conversational' },
  es: { id: '839a1542-27fe-463c-a0ce-9bf977406257', name: 'Diana-suave, amable, tranquila' },
};

/** The voice that reads `language`: the chosen one, else the one the language starts with, else the stand-in's. */
export function mossVoiceFor(voices: MossVoices, language: string): MossVoiceChoice {
  const base = mossBase(language) ?? STAND_IN_LANGUAGE;
  return voices[base] ?? DEFAULT_VOICES[base] ?? DEFAULT_VOICES[STAND_IN_LANGUAGE];
}

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What was stored, kept to what this version knows: a model no longer offered is the default, a voice has an id. */
export function migrateMossSettings(stored: Readonly<Record<string, unknown>>, _inputs?: MigrationInputs): MossSettings {
  const model = MOSS_MODELS.find((m) => m.id === stored.model)?.id ?? MOSS_DEFAULTS.model;
  const voices: Record<string, MossVoiceChoice> = {};
  for (const [language, voice] of Object.entries(isTable(stored.voices) ? stored.voices : {})) {
    if (!isTable(voice) || typeof voice.id !== 'string' || voice.id === '') continue;
    voices[language] = { id: voice.id, name: typeof voice.name === 'string' && voice.name !== '' ? voice.name : voice.id };
  }
  return { model, voices };
}
