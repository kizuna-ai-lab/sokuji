/**
 * The models a Gemini key lists, shared by every Gemini provider's readiness
 * check: the key rides in the `x-goog-api-key` header, never the URL; the
 * whole listing is bounded by `CHECK_TIMEOUT_MS` and the caller's signal; at
 * most `MAX_MODEL_PAGES` pages are read. The settings side: not reached by
 * the adapter, so it may use the real clock by default.
 */
import { realClock, type Clock } from '../lib/contract/clock';
import { boundedFetch } from '../lib/provider/boundedFetch';

export const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
/** As long as Soniox's check waits. */
export const CHECK_TIMEOUT_MS = 15_000;
/** A listing longer than this is cut there: the models wanted sit well inside it. */
export const MAX_MODEL_PAGES = 10;

interface ModelsPage { models?: Array<{ name?: unknown }>; nextPageToken?: unknown }

export interface GeminiCheckDeps {
  fetch?: typeof fetch;
  clock?: Pick<Clock, 'setTimeout'>;
}

export type GeminiModelListing =
  | { ok: true; ids: string[] }
  | { ok: false; code: 'auth'; reason: string };

/** Every model id the key lists (`models/` stripped, each once, in listing order), or the refusal for a bad key. */
export function listGeminiModels(apiKey: string, signal: AbortSignal | undefined, deps: GeminiCheckDeps = {}): Promise<GeminiModelListing> {
  const clock = deps.clock ?? realClock;
  // Read at call time, so a test's stubbed global is seen.
  const doFetch = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const late = `Gemini did not answer the model list within ${CHECK_TIMEOUT_MS / 1000} s.`;
  return boundedFetch({ clock, ms: CHECK_TIMEOUT_MS, signal, late }, async (bounded): Promise<GeminiModelListing> => {
    const names: string[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_MODEL_PAGES; page++) {
      const url = token ? `${GEMINI_MODELS_URL}?pageToken=${encodeURIComponent(token)}` : GEMINI_MODELS_URL;
      const response = await doFetch(url, { method: 'GET', headers: { 'x-goog-api-key': apiKey }, signal: bounded });
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        // Google answers a bad key with 400 INVALID_ARGUMENT and its own sentence, which `notices.auth` shows as the detail.
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: unknown } };
        const words = typeof body.error?.message === 'string' && body.error.message ? body.error.message : 'Gemini did not accept this key.';
        return { ok: false, code: 'auth', reason: `HTTP ${response.status}: ${words}` };
      }
      if (!response.ok) throw new Error(`Gemini answered the model list with HTTP ${response.status}.`);
      const body = (await response.json()) as ModelsPage;
      for (const m of body.models ?? []) if (typeof m.name === 'string') names.push(m.name.replace(/^models\//, ''));
      token = typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : undefined;
      if (!token) break;
    }
    // Each id once, whatever the pages repeat: the model select keys its options by id.
    return { ok: true, ids: [...new Set(names)] };
  });
}
