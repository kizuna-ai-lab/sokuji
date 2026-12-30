import { describe, it, expect, vi } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import { CHECK_TIMEOUT_MS, createMossCheck } from './check';
import { MOSS_DEFAULTS } from './settings';

const ctx = { pair: { source: 'ja', target: 'en' }, legs: ['speaker' as const] };
const ask = (deps: Parameters<typeof createMossCheck>[0]) => createMossCheck(deps)({ apiKey: 'k' }, MOSS_DEFAULTS, ctx);
const answering = (status: number, body: object = {}) => vi.fn(async (..._: Parameters<typeof fetch>) => new Response(JSON.stringify(body), { status }));

describe("MOSS's readiness", () => {
  it('asks for one of the account\'s own voices with the key', async () => {
    const fetch = answering(200, { data: [] });
    expect(await ask({ fetch })).toEqual({ ok: true });
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/v1\/audio\/voices\/private\?limit=1$/);
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer k' });
  });

  it('says the key is refused only when MOSS did', async () => {
    expect(await ask({ fetch: answering(403, { error: { code: '102111001', message: 'iam api key auth failed' } }) })).toMatchObject({ ok: false, code: 'auth' });
    await expect(ask({ fetch: answering(502) })).rejects.toThrow(/502/);
    await expect(ask({ fetch: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) })).rejects.toThrow(/could not be reached/);
  });

  it('asks nothing without leave to the site', async () => {
    const fetch = answering(200);
    expect(await ask({ fetch, siteAccess: async () => false })).toMatchObject({ ok: false, code: 'site_access', params: { provider: 'MOSS' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives up after its limit', async () => {
    const clock = createVirtualClock();
    const fetch = ((_u, init) => new Promise((_r, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as typeof globalThis.fetch;
    const answer = ask({ fetch, clock });
    const told = expect(answer).rejects.toThrow(/15 s/);
    await Promise.resolve(); await Promise.resolve();
    clock.advance(CHECK_TIMEOUT_MS);
    await told;
  });
});
