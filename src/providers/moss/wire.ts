/**
 * MOSS over HTTP: where a request goes on each platform, and what a refusal means. The desktop page asks the
 * `sokuji-moss:` scheme (electron/moss-proxy.js), since MOSS answers no CORS preflight; the extension asks MOSS itself,
 * with the host permission the user gave it. Reached by the session side: no store, no reporting.
 */
import { isElectron } from '../../utils/environment';

export const MOSS_API = 'https://api.moss.cn';
export const MOSS_SAMPLES = 'https://img.mosi.cn';
/** The hosts the extension asks the user for (`optional_host_permissions`). */
export const MOSS_SITES: readonly string[] = [`${MOSS_API}/*`, `${MOSS_SAMPLES}/*`];
/** electron/moss-proxy.js sets it on the answer it makes when MOSS could not be reached. */
export const UNREACHABLE_HEADER = 'x-sokuji-unreachable';

/** Names a request to electron/moss-proxy.js, which is not told of an abort any other way. */
export const REQUEST_HEADER = 'x-sokuji-request';

/** Where an endpoint is asked. */
export function mossUrl(path: string): string {
  return `${isElectron() ? 'sokuji-moss://api' : MOSS_API}${path}`;
}

/** Where a voice's sample is fetched; null for an address that is not on MOSS's own sample host. */
export function mossSampleUrl(sample: string): string | null {
  let url: URL;
  try {
    url = new URL(sample);
  } catch {
    return null;
  }
  if (url.origin !== MOSS_SAMPLES) return null;
  return isElectron() ? `sokuji-moss://sample${url.pathname}${url.search}` : url.href;
}

/**
 * `auth` the key; `credit` the account has none left; `rate` too many requests; `voice` no such voice; `blocked` MOSS's
 * safety policy; `unreachable` no answer; `server` MOSS's own trouble; `request` anything else it refused.
 */
export type MossFailure = 'auth' | 'credit' | 'rate' | 'voice' | 'blocked' | 'unreachable' | 'server' | 'request';

export class MossError extends Error {
  constructor(readonly failure: MossFailure, message: string) {
    super(message);
    this.name = 'MossError';
  }
}

/** Failures that may pass by themselves in a moment. */
export const isPassing = (error: unknown): boolean =>
  error instanceof MossError && (error.failure === 'rate' || error.failure === 'server' || error.failure === 'unreachable');

function failureOf(status: number, code: string, message: string): MossFailure {
  if (code === 'safety_guardrail_blocked') return 'blocked';
  // An unknown voice is a 404 by the documentation and a 400 in practice.
  if (code === 'voice_not_found' || /voice_id/.test(message)) return 'voice';
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'credit';
  if (status === 429) return 'rate';
  return status >= 500 ? 'server' : 'request';
}

/** What a refusal says: MOSS's `{ error: { code, message } }`, or its status alone. */
async function refusal(response: Response, signal?: AbortSignal): Promise<MossError> {
  if (response.headers.get(UNREACHABLE_HEADER) !== null) return new MossError('unreachable', 'MOSS could not be reached.');
  let code = '';
  let message = '';
  try {
    const { error } = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    code = typeof error?.code === 'string' ? error.code : '';
    message = typeof error?.message === 'string' ? error.message.slice(0, 300) : '';
  } catch {
    // Given up while the body came in: that is no refusal.
    signal?.throwIfAborted();
    // No JSON body (a gateway's page): the status says what is known.
  }
  return new MossError(failureOf(response.status, code, message), `MOSS answered HTTP ${response.status}${message ? `: ${message}` : ''}`);
}

export interface MossRequest {
  key: string;
  signal?: AbortSignal;
  /** A JSON body makes it a POST. */
  body?: unknown;
  fetch?: typeof fetch;
}

/** Asks an endpoint: its good answer, or a `MossError`. An abort throws the abort. */
export async function mossFetch(path: string, { key, signal, body, fetch: given }: MossRequest): Promise<Response> {
  const doFetch = given ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const name = isElectron() && signal ? crypto.randomUUID() : null;
  // For as long as the signal lives: the answer's body may still be coming in. One that is over is not known there.
  if (name !== null) signal!.addEventListener('abort', () => { doFetch(`sokuji-moss://cancel/${name}`, { method: 'POST' }).catch(() => {}); }, { once: true });
  let response: Response;
  try {
    response = await doFetch(mossUrl(path), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(name === null ? {} : { [REQUEST_HEADER]: name }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: 'omit',
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new MossError('unreachable', 'MOSS could not be reached.');
  }
  if (!response.ok) throw await refusal(response, signal);
  return response;
}
