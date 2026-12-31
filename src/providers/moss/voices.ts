/**
 * MOSS's voices for the settings: its public ones by language, and the account's own. The public list comes a hundred at
 * a time (there are over a thousand Chinese ones) and MOSS drops an answer now and then, so a page is tried again, what
 * has come is handed on as it comes, and a whole list is kept for half a day: the samples' addresses expire in about two.
 */
import { realClock } from '../../lib/contract/clock';
import { boundedFetch } from '../../lib/provider/boundedFetch';
import type { VoiceFacets } from '../../types/VoiceLibrary';
import { mossVoiceKey } from './languages';
import { MossError, isPassing, mossFetch } from './wire';

export interface MossVoice {
  id: string;
  name: string;
  /** The account's own (a cloned one). */
  own: boolean;
  /** Where its sample is, or null when it has none. */
  sample: string | null;
  facets: VoiceFacets;
}

/** The largest page MOSS answers reliably. */
const PAGE = 100;
/** Far past the largest list (1,300), so a cursor that never ends does. */
const MAX_PAGES = 60;
/** How long one page may take. */
const PAGE_MS = 20_000;
const KEPT_MS = 12 * 60 * 60_000;
const RETRY_WAITS_MS = [500, 1500, 4000];

export interface MossVoicesDeps {
  fetch?: typeof fetch;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

/** MOSS's ages in the words the picker already has. */
const AGES: Readonly<Record<string, string>> = { child: 'child', juvenile: 'teen', adult: 'adult', middle: 'middle_aged', elder: 'old' };
const USE_CASES: Readonly<Record<string, string>> = { education: 'educational', natural_speech: 'conversational' };

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** One entry of either list; null for one that cannot be chosen. */
export function readVoice(raw: unknown, own: boolean): MossVoice | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  const id = text(v.voice_id);
  if (id === '') return null;
  const tags = (key: string): string[] => (Array.isArray(v.voice_tags) ? v.voice_tags : [])
    .filter((tag): tag is Record<string, unknown> => typeof tag === 'object' && tag !== null && (tag as Record<string, unknown>).taxonomy_key === key)
    .map((tag) => text(tag.tag_key)).filter(Boolean);
  const facets: VoiceFacets = {};
  const gender = text(v.gender);
  const age = text(v.age_range);
  const description = text(v.description);
  const useCase = tags('scene').map((tag) => USE_CASES[tag] ?? tag);
  const style = tags('style');
  if (gender) facets.gender = gender;
  if (age) facets.age = AGES[age] ?? age;
  if (useCase.length > 0) facets.useCase = useCase;
  if (style.length > 0) facets.style = style;
  if (description) facets.description = description;
  return { id, name: text(v.name) || id, own, sample: text(v.preview_audio_url) || null, facets };
}

/** An answer's JSON; a connection lost while it came in is MOSS out of reach, as one lost before it. */
async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new MossError('server', "MOSS's list of voices could not be read.");
    throw new MossError('unreachable', 'The connection to MOSS was lost.');
  }
}

/** One page of a list. Anything else is MOSS's trouble, not an empty list: that would be kept as one. */
function readPage(body: unknown): { voices: unknown[]; next: string | null } {
  const { data, has_more: more = false, next_cursor: cursor } = (body ?? {}) as { data?: unknown; has_more?: unknown; next_cursor?: unknown };
  if (!Array.isArray(data) || typeof more !== 'boolean') throw new MossError('server', "MOSS's list of voices could not be read.");
  return { voices: data, next: more ? text(cursor) : null };
}

export interface LoadOptions {
  signal: AbortSignal;
  /** Everything so far, after each page. */
  onPage?(voices: readonly MossVoice[]): void;
}

const kept = new Map<string, { voices: readonly MossVoice[]; at: number }>();
const keptUnder = (key: string, list: string) => `${key}\u0000${list}`;
const OWN = 'own';

export function clearMossVoices(): void {
  kept.clear();
}

export function createMossVoices({ fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now }: MossVoicesDeps = {}) {
  async function page(path: string, key: string, signal: AbortSignal): Promise<{ voices: unknown[]; next: string | null }> {
    for (let tried = 0; ; tried++) {
      try {
        return await boundedFetch({ clock: realClock, ms: PAGE_MS, signal, late: 'MOSS did not answer with its voices in time.' }, async (bound) =>
          readPage(await bodyOf(await mossFetch(path, { key, signal: bound, fetch }))));
      } catch (error) {
        signal.throwIfAborted();
        if (!isPassing(error) || tried >= RETRY_WAITS_MS.length) throw error;
        await sleep(RETRY_WAITS_MS[tried]);
        signal.throwIfAborted();
      }
    }
  }

  async function whole(list: string, path: string, key: string, own: boolean, { signal, onPage }: LoadOptions): Promise<readonly MossVoice[]> {
    const under = keptUnder(key, list);
    const found = kept.get(under);
    if (found && now() - found.at < KEPT_MS) return found.voices;
    const byId = new Map<string, MossVoice>();
    let after: string | null = null;
    for (let n = 0; ; n++) {
      // More is said to follow, and it cannot be had: what came was handed on, and half a list is not kept as a whole one.
      if (n === MAX_PAGES) throw new Error(`MOSS's voices did not end within ${MAX_PAGES} pages.`);
      const { voices, next } = await page(`${path}limit=${PAGE}${after === null ? '' : `&after=${encodeURIComponent(after)}`}`, key, signal);
      for (const raw of voices) {
        const voice = readVoice(raw, own);
        if (voice && !byId.has(voice.id)) byId.set(voice.id, voice);
      }
      onPage?.([...byId.values()]);
      if (next === null) break;
      if (next === '' || next === after) throw new Error('MOSS said there were more voices, but not where.');
      after = next;
    }
    const voices = [...byId.values()];
    kept.set(under, { voices, at: now() });
    return voices;
  }

  return {
    /** The public voices of a language; none, asking nothing, for one MOSS keeps no list for. */
    async publicVoices(key: string, language: string, options: LoadOptions): Promise<readonly MossVoice[]> {
      const list = mossVoiceKey(language);
      return list === null ? [] : whole(list, `/v1/audio/voices/public?language=${encodeURIComponent(list)}&`, key, false, options);
    },
    /** The account's own voices, whatever language they were made from. */
    ownVoices: (key: string, options: LoadOptions) => whole(OWN, '/v1/audio/voices/private?', key, true, options),
  };
}

/** Lets go of what is kept for the key, so the next load asks again. */
export function forgetMossVoices(key: string): void {
  for (const under of [...kept.keys()]) if (under.startsWith(keptUnder(key, ''))) kept.delete(under);
}
