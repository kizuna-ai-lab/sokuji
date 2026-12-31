import { createRequire } from 'node:module';
import { afterEach, describe, it, expect, vi } from 'vitest';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (original) => ({ ...(await original<typeof import('../../utils/environment')>()), isElectron: () => env.electron }));

import { MossError, REQUEST_HEADER, UNREACHABLE_HEADER, isPassing, mossFetch, mossSampleUrl, mossUrl } from './wire';

const proxy = createRequire(import.meta.url)('../../../electron/moss-proxy.js') as { UNREACHABLE_HEADER: string; mossTarget(url: string, method: string): { url: string } | null };
afterEach(() => { env.electron = true; });

const answers = (response: Response | (() => never)) => vi.fn(async () => (typeof response === 'function' ? response() : response));
const refused = (status: number, error: object | string, headers?: HeadersInit) =>
  mossFetch('/v1/audio/speech', { key: 'k', body: {}, fetch: answers(new Response(typeof error === 'string' ? error : JSON.stringify({ error }), { status, headers })) as never })
    .then(() => null, (e: unknown) => e as MossError);

describe('where MOSS is asked', () => {
  it('through the main process on the desktop, which passes each on to MOSS', () => {
    expect(mossUrl('/v1/audio/speech')).toBe('sokuji-moss://api/v1/audio/speech');
    expect(proxy.mossTarget(mossUrl('/v1/audio/speech'), 'POST')?.url).toBe('https://api.moss.cn/v1/audio/speech');
    const sample = 'https://img.mosi.cn/matrix/a?Expires=1&Signature=x%2Fy%3D';
    expect(proxy.mossTarget(mossSampleUrl(sample)!, 'GET')?.url).toBe(sample);
    expect(proxy.UNREACHABLE_HEADER).toBe(UNREACHABLE_HEADER);
  });

  it('directly in the extension', () => {
    env.electron = false;
    expect(mossUrl('/v1/audio/speech')).toBe('https://api.moss.cn/v1/audio/speech');
    expect(mossSampleUrl('https://img.mosi.cn/a?b=c')).toBe('https://img.mosi.cn/a?b=c');
  });

  it("takes no sample from another host", () => {
    for (const url of ['https://example.com/a', 'http://img.mosi.cn/a', 'nope']) expect(mossSampleUrl(url), url).toBeNull();
  });
});

describe('asking MOSS', () => {
  it('sends the key as a bearer token and the body as JSON', async () => {
    const fetch = answers(new Response('ok'));
    await mossFetch('/v1/audio/speech', { key: 'secret', body: { input: 'hi' }, fetch: fetch as never });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' }, body: '{"input":"hi"}' });
    await mossFetch('/v1/audio/voices/private', { key: 'secret', fetch: fetch as never });
    expect((fetch.mock.calls[1] as unknown as [string, RequestInit])[1]).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer secret' } });
  });

  it.each([
    [403, { code: '102111001', type: 'permission_error', message: 'iam api key auth failed' }, 'auth'],
    [401, { code: 'x', message: '' }, 'auth'],
    [402, { code: 'insufficient_credits', message: 'no credits' }, 'credit'],
    [429, { code: 'concurrency_limit_exceeded', message: 'slow down' }, 'rate'],
    [404, { code: 'voice_not_found', message: '' }, 'voice'],
    [400, { code: 'invalid_field_value', message: 'voice_id is invalid: nope' }, 'voice'],
    [403, { code: 'safety_guardrail_blocked', message: 'blocked' }, 'blocked'],
    [400, { code: 'invalid_field_value', message: 'invalid request' }, 'request'],
    [502, '<html>', 'server'],
  ] as const)('reads HTTP %i %j as %s', async (status, error, failure) => {
    const e = await refused(status, error);
    expect(e).toBeInstanceOf(MossError);
    expect(e?.failure).toBe(failure);
    expect(e?.message).toContain(`HTTP ${status}`);
  });

  it('tells MOSS out of reach from MOSS in trouble', async () => {
    expect((await refused(502, '', { [UNREACHABLE_HEADER]: '1' }))?.failure).toBe('unreachable');
    const offline = await mossFetch('/v1/audio/speech', { key: 'secret', fetch: answers(() => { throw new TypeError('Failed to fetch'); }) as never }).catch((e: unknown) => e);
    expect(offline).toMatchObject({ failure: 'unreachable' });
    expect(String(offline)).not.toContain('secret');
    expect(isPassing(offline)).toBe(true);
    expect(isPassing(await refused(403, { code: 'x', message: '' }))).toBe(false);
  });

  it('names a request to the desktop route and ends it there on an abort; the extension needs neither', async () => {
    const asked = async () => {
      const stop = new AbortController();
      const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('{}'));
      await mossFetch('/v1/audio/speech', { key: 'k', body: {}, signal: stop.signal, fetch: fetch as never });
      stop.abort();
      return { urls: fetch.mock.calls.map(([url]) => String(url)), name: new Headers(fetch.mock.calls[0][1]?.headers).get(REQUEST_HEADER) };
    };
    env.electron = true;
    const desktop = await asked();
    expect(desktop.name).toBeTruthy();
    expect(desktop.urls).toEqual(['sokuji-moss://api/v1/audio/speech', `sokuji-moss://cancel/${desktop.name}`]);
    env.electron = false;
    expect(await asked()).toEqual({ urls: ['https://api.moss.cn/v1/audio/speech'], name: null });
  });

  it('lets an abort through as an abort', async () => {
    const stop = new AbortController();
    stop.abort();
    const e = await mossFetch('/v1/audio/speech', { key: 'k', signal: stop.signal, fetch: answers(() => { throw new DOMException('gone', 'AbortError'); }) as never }).catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(MossError);
  });

  it.each([403, 502])('lets an abort through while the body of a refusal (HTTP %i) comes in', async (status) => {
    const stop = new AbortController();
    const cut = { ok: false, status, headers: new Headers(), json: async () => { stop.abort(); throw new DOMException('gone', 'AbortError'); } };
    const e = await mossFetch('/v1/audio/speech', { key: 'k', signal: stop.signal, fetch: (async () => cut) as never }).catch((x: unknown) => x);
    expect(e).toMatchObject({ name: 'AbortError' });
  });
});
