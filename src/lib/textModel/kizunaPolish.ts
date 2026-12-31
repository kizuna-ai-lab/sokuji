// src/lib/textModel/kizunaPolish.ts
//
// Polishing by Kizuna AI: one sentence to our server (`POST <backend>/api/polish`), with the user's sign-in instead of
// a key and paid from their balance. The sentence goes as data; the server puts its own lines around the user's
// instruction, as `optimizeSystemPrompt` does here, and chooses the model.
import type { OptimizeRequest } from './optimizeTypes';

/** The polish service's id, the one the hosted notes have on the line-up. */
export const KIZUNA_POLISH = 'kizunaai_openai';
/** What the server takes of the user's instruction (`POLISH_LIMITS` there), in characters. */
export const KIZUNA_INSTRUCTION_CHARS = 2000;
const VERSION = 1;
/** The longest single word or translation the server takes: a longer one is left out, not the sentence. */
const WORD_CHARS = 200;

export interface KizunaPolishOptions {
  /** The backend's address, without `/api`. */
  baseUrl: string;
  /** The user's sign-in token, or null when signed out; read at each sentence. */
  token(): Promise<string | null>;
  /** One run's own id: its charges are one line of the ledger. */
  sessionRef: string;
  payer: 'personal' | 'organization' | undefined;
  /** A refusal's code, for the log: the translation is used as it is. */
  refused?(code: string): void;
  fetch?: typeof fetch;
}

/** Answers the polished text, or '' for any refusal. */
export function kizunaPolish(o: KizunaPolishOptions): (r: OptimizeRequest, signal: AbortSignal) => Promise<string> {
  const send = o.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const url = `${o.baseUrl.replace(/\/+$/, '')}/api/polish`;
  const fits = (word: string) => word.length <= WORD_CHARS;
  return async (r, signal) => {
    const token = await o.token();
    if (!token) {
      o.refused?.('not_signed_in');
      return '';
    }
    if (signal.aborted) return '';
    let response: Response;
    let raw: string;
    try {
      response = await send(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Sokuji-Session': o.sessionRef,
          ...(o.payer ? { 'X-Sokuji-Payer': o.payer } : {}),
        },
        body: JSON.stringify({
          ...r,
          version: VERSION,
          terms: r.terms.filter(fits),
          translations: r.translations.filter((pair) => pair.every(fits)),
        }),
        signal,
      });
      raw = await response.text();
    } catch {
      // A sentence dropped by Stop or Clear is no failure; one that was late is.
      if (!signal.aborted) o.refused?.('network');
      else if ((signal.reason as { name?: unknown } | null)?.name === 'TimeoutError') o.refused?.('timeout');
      return '';
    }
    type Answer = { text?: unknown; error?: { code?: unknown } } | null;
    let body = null as Answer;
    try {
      body = JSON.parse(raw) as Answer;
    } catch { /* Not our server's answer: named by its status below. */ }
    if (response.ok && typeof body?.text === 'string') return body.text;
    o.refused?.(typeof body?.error?.code === 'string' ? body.error.code : `http_${response.status}`);
    return '';
  };
}
