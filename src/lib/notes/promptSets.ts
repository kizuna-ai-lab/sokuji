// src/lib/notes/promptSets.ts
//
// The notes prompts themselves: the copy the app carries (`prompts.json`, at the built-in versions), what makes an
// answer of the backend usable, and the set in use now. Where a newer set comes from (the stored answer, then
// `GET /api/notes/prompts`) is `promptSource`'s, which carries the settings storage and the backend's address. This
// module imports neither: the mobile app shares the notes through vendor/sokuji, and a hosted call names only a prompt
// and its version, so it uses the built-in copy and never asks.
import texts from './prompts.json';

export type NotesPromptName = 'whole-meeting' | 'meeting-part' | 'combine-parts' | 'check-names';
export interface NotesPrompts { version: number; prompts: Record<NotesPromptName, string> }
export interface LivePrompts { version: number; prompts: { 'live-update': string } }
export interface PromptSets { notes: NotesPrompts; live: LivePrompts }

/** The copy the app carries. A change to any text is a new version of its family. */
export const BUILT_IN_PROMPTS: PromptSets = {
  notes: {
    version: 2,
    prompts: { 'whole-meeting': texts.part_single, 'meeting-part': texts.part_multi, 'combine-parts': texts.finish, 'check-names': texts.names },
  },
  live: { version: 2, prompts: { 'live-update': texts.live } },
};

const FAMILIES: Readonly<Record<keyof PromptSets, Readonly<Record<string, boolean>>>> = {
  // Each prompt's name, and whether it is written in a language (and so carries the mark).
  notes: { 'whole-meeting': true, 'meeting-part': true, 'combine-parts': true, 'check-names': false },
  live: { 'live-update': true },
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function readFamily(raw: unknown, names: Readonly<Record<string, boolean>>): { version: number; prompts: Record<string, string> } | null {
  if (!isObject(raw) || !Number.isInteger(raw.version) || (raw.version as number) < 1 || !isObject(raw.prompts)) return null;
  const prompts: Record<string, string> = {};
  for (const [name, inLanguage] of Object.entries(names)) {
    const text = raw.prompts[name];
    if (typeof text !== 'string' || !text.trim() || (inLanguage && !text.includes('__LANGUAGE__'))) return null;
    prompts[name] = text;
  }
  return { version: raw.version as number, prompts };
}

/** The families of `raw` that are whole and well-formed; the others are left out. */
export function readPromptSets(raw: unknown): Partial<PromptSets> {
  if (!isObject(raw)) return {};
  const notes = readFamily(raw.notes, FAMILIES.notes) as NotesPrompts | null;
  const live = readFamily(raw.live, FAMILIES.live) as LivePrompts | null;
  return { ...(notes ? { notes } : {}), ...(live ? { live } : {}) };
}

let stored: Partial<PromptSets> = {};

/** The backend's answers as kept now, family by family (`promptSource` reads, merges and stores them). */
export const storedPrompts = (): Partial<PromptSets> => stored;

/** Keeps `next` as the backend's answers. */
export function keepPrompts(next: Partial<PromptSets>): void {
  stored = next;
}

const newest = <T extends { version: number }>(a: T | undefined, b: T): T => (a && a.version > b.version ? a : b);

/** The prompts an own key uses now: per family, the newer of the stored answer and the built-in copy. */
export function activePrompts(): PromptSets {
  return { notes: newest(stored.notes, BUILT_IN_PROMPTS.notes), live: newest(stored.live, BUILT_IN_PROMPTS.live) };
}

/** Back to the built-in copy (tests). */
export function resetPromptSource(): void {
  stored = {};
}
