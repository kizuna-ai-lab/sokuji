// src/lib/notes/promptSource.ts
//
// Where the notes prompts come from. The app carries a copy (`promptSets.ts`, from `prompts.json`); the backend
// publishes the newest version of each family at `GET /api/notes/prompts`. At launch the app reads the last good answer
// it stored, then asks again; an own key uses, family by family, the newest of the two, so a prompt fix reaches it
// without a release. With Kizuna AI the relay puts in its own copy of the version named, and the text is not sent.
// An answer is used only when each prompt of a family is a non-empty text, those written in a language keeping its
// `__LANGUAGE__` mark; anything else keeps what was there.
import { ServiceFactory } from '../../services/ServiceFactory';
import { persistSetting } from '../../services/persistSetting';
import { getApiUrl } from '../../utils/environment';
import { keepPrompts, readPromptSets, storedPrompts, type PromptSets } from './promptSets';

export {
  activePrompts, BUILT_IN_PROMPTS, readPromptSets, resetPromptSource,
  type LivePrompts, type NotesPromptName, type NotesPrompts, type PromptSets,
} from './promptSets';

/** The setting the last good answer is kept in. */
export const PROMPTS_SETTING = 'settings.notes.prompts';

const newest = <T extends { version: number }>(a: T | undefined, b: T): T => (a && a.version > b.version ? a : b);

export interface PromptSourceDeps {
  fetch?: typeof fetch;
  read?(key: string): Promise<unknown>;
  save?(key: string, value: unknown): Promise<boolean>;
}

const readSetting = (key: string) => ServiceFactory.getSettingsService().getSetting<unknown>(key, null);

/** The last good answer, as stored at an earlier launch. */
export async function loadStoredPrompts(deps: PromptSourceDeps = {}): Promise<void> {
  try {
    keepPrompts({ ...readPromptSets(await (deps.read ?? readSetting)(PROMPTS_SETTING)), ...storedPrompts() });
  } catch {
    // Nothing stored that can be read: the built-in copy stands.
  }
}

/** Asks the backend; a good answer for a family replaces the stored one and is stored. */
export async function refreshPrompts(deps: PromptSourceDeps = {}): Promise<void> {
  const send = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let answer: Partial<PromptSets>;
  try {
    const response = await send(`${getApiUrl()}/notes/prompts`, { method: 'GET' });
    if (!response.ok) return;
    answer = readPromptSets(await response.json());
  } catch {
    return;
  }
  if (!answer.notes && !answer.live) return;
  // Family by family, the newer: the server takes no version back (a fix is a new version), so an older answer is a
  // cached one, and a newer version stored is kept.
  const stored = storedPrompts();
  const next: Partial<PromptSets> = {
    ...stored,
    ...(answer.notes ? { notes: newest(stored.notes, answer.notes) } : {}),
    ...(answer.live ? { live: newest(stored.live, answer.live) } : {}),
  };
  keepPrompts(next);
  await (deps.save ?? persistSetting)(PROMPTS_SETTING, next);
}

/** At launch: the stored answer first, then the backend's. Never rejects. */
export async function startPromptSource(deps: PromptSourceDeps = {}): Promise<void> {
  await loadStoredPrompts(deps);
  await refreshPrompts(deps);
}
