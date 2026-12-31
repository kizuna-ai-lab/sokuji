// electron/moss-proxy.test.js
//
// MOSS is asked through the sokuji-moss: scheme: which requests are passed on, to where, and with what.
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);
const { mossResponse, REQUEST_HEADER, UNREACHABLE_HEADER } = nodeRequire('./moss-proxy.js');
const { registerAppSchemes } = nodeRequire('./app-schemes.js');

const KEY = 'Bearer moss-test-key';
const ask = (url, init = {}, { fetch = vi.fn(async () => new Response('ok')), origin = 'null' } = {}) => {
  const request = new Request(url, init);
  // `Origin` is a forbidden header for a page, not for Node's Request; Electron hands it on.
  if (origin !== null) request.headers.set('Origin', origin);
  return mossResponse(request, { fetch, pageOrigins: ['null', 'file://'] }).then((response) => ({ response, fetch }));
};
const speech = { method: 'POST', headers: { Authorization: KEY, 'Content-Type': 'application/json', 'X-Other': 'x' }, body: '{"input":"hi"}' };

describe('the MOSS scheme', () => {
  it('is registered beside the recordings scheme in one call', () => {
    const calls = [];
    registerAppSchemes({ registerSchemesAsPrivileged: (list) => calls.push(list) });
    expect(calls).toHaveLength(1);
    expect(calls[0].map((s) => s.scheme)).toEqual(['sokuji-history', 'sokuji-moss']);
    expect(calls[0][1].privileges).toMatchObject({ supportFetchAPI: true, stream: true, corsEnabled: true });
  });

  it('passes a speech request on, with the key, the body and nothing else', async () => {
    const { response, fetch } = await ask('sokuji-moss://api/v1/audio/speech', speech);
    expect(response.status).toBe(200);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.moss.cn/v1/audio/speech');
    expect(init).toMatchObject({ method: 'POST', body: '{"input":"hi"}', redirect: 'manual', credentials: 'omit' });
    expect(init.headers).toEqual({ Authorization: KEY, 'Content-Type': 'application/json' });
  });

  it('passes the voice lists on with their query', async () => {
    const { fetch } = await ask('sokuji-moss://api/v1/audio/voices/public?limit=100&language=ja-JP', { headers: { Authorization: KEY } });
    expect(fetch.mock.calls[0][0]).toBe('https://api.moss.cn/v1/audio/voices/public?limit=100&language=ja-JP');
    expect((await ask('sokuji-moss://api/v1/audio/voices/private')).fetch).toHaveBeenCalledOnce();
  });

  it('fetches a sample from its own host, never with the key', async () => {
    const { fetch } = await ask('sokuji-moss://sample/matrix/a/4/b?Expires=1&Signature=x%2Fy%3D', { headers: { Authorization: KEY } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://img.mosi.cn/matrix/a/4/b?Expires=1&Signature=x%2Fy%3D');
    expect(init.headers).toEqual({});
  });

  it.each([
    ['sokuji-moss://api/v1/files', {}],
    ['sokuji-moss://api/v1/audio/speech', {}],
    ['sokuji-moss://api/v1/audio/voices/public', { method: 'POST', body: '{}' }],
    ['sokuji-moss://api/v1/audio/voices/public/../../../files', {}],
    ['sokuji-moss://api/toString', {}],
    ['sokuji-moss://sample/x', { method: 'POST', body: '{}' }],
    ['sokuji-moss://example.com/v1/audio/speech', speech],
  ])('does not pass on %s', async (url, init) => {
    const { response, fetch } = await ask(url, init);
    expect(response.status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers only the app's own page", async () => {
    for (const origin of ['https://example.com', 'http://localhost:5173']) {
      const { response, fetch } = await ask('sokuji-moss://api/v1/audio/speech', speech, { origin });
      expect(response.status, String(origin)).toBe(403);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it('answers a preflight itself', async () => {
    const { response, fetch } = await ask('sokuji-moss://api/v1/audio/speech', { method: 'OPTIONS' });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('null');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('authorization');
    expect(fetch).not.toHaveBeenCalled();
  });

  it("streams MOSS's answer with its status and the shape of its audio", async () => {
    let push;
    const body = new ReadableStream({ start: (c) => { push = c; } });
    const fetch = vi.fn(async () => new Response(body, { status: 200, headers: { 'x-sample-rate': '48000', 'x-channels': '2', 'set-cookie': 'a=b' } }));
    const { response } = await ask('sokuji-moss://api/v1/audio/speech', speech, { fetch });
    expect(response.headers.get('x-sample-rate')).toBe('48000');
    expect(response.headers.get('x-channels')).toBe('2');
    expect(response.headers.get('Access-Control-Expose-Headers')).toContain('x-channels');
    expect(response.headers.get('set-cookie')).toBeNull();
    const reader = response.body.getReader();
    push.enqueue(new Uint8Array([1, 2]));
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    const refused = await ask('sokuji-moss://api/v1/audio/speech', speech, { fetch: async () => new Response('{"error":{}}', { status: 402 }) });
    expect(refused.response.status).toBe(402);
    expect(await refused.response.text()).toBe('{"error":{}}');
  });

  it('ends the request at MOSS when the page says so by its name, before and after an answer came', async () => {
    const cancel = (name) => ask(`sokuji-moss://cancel/${name}`, { method: 'POST' });
    const named = (name) => ({ ...speech, headers: { ...speech.headers, [REQUEST_HEADER]: name } });
    let signal;
    const silent = vi.fn((_url, init) => new Promise((_, reject) => { signal = init.signal; signal.addEventListener('abort', () => reject(new Error('aborted'))); }));
    const waiting = ask('sokuji-moss://api/v1/audio/speech', named('one'), { fetch: silent });
    await vi.waitFor(() => expect(silent).toHaveBeenCalled());
    expect((await cancel('another')).response.status).toBe(204);
    expect(signal.aborted).toBe(false);
    await cancel('one');
    expect(signal.aborted).toBe(true);
    expect((await waiting).response.status).toBe(502);

    const talking = vi.fn(async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([1])) })));
    await ask('sokuji-moss://api/v1/audio/speech', named('two'), { fetch: talking });
    expect(talking.mock.calls[0][1].headers).not.toHaveProperty(REQUEST_HEADER);
    await cancel('two');
    expect(talking.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('ends the request at MOSS when the page lets the answer go, and keeps nothing of one that is over', async () => {
    const talking = vi.fn(async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([1])) })));
    const { response } = await ask('sokuji-moss://api/v1/audio/speech', speech, { fetch: talking });
    await response.body.cancel();
    expect(talking.mock.calls[0][1].signal.aborted).toBe(true);

    const { response: whole, fetch } = await ask('sokuji-moss://api/v1/audio/speech', { ...speech, headers: { ...speech.headers, [REQUEST_HEADER]: 'three' } });
    expect(await whole.text()).toBe('ok');
    await ask('sokuji-moss://cancel/three', { method: 'POST' });
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
  });

  it('says so when MOSS could not be reached, and follows no redirect', async () => {
    const failed = await ask('sokuji-moss://api/v1/audio/speech', speech, { fetch: async () => { throw new Error(`net::ERR ${KEY}`); } });
    expect(failed.response.status).toBe(502);
    expect(failed.response.headers.get(UNREACHABLE_HEADER)).toBe('1');
    expect(await failed.response.text()).toBe('');
    const moved = await ask('sokuji-moss://api/v1/audio/speech', speech, { fetch: async () => new Response(null, { status: 302, headers: { Location: 'https://example.com' } }) });
    expect(moved.response.status).toBe(502);
    expect(moved.response.headers.get('Location')).toBeNull();
  });

  it('refuses a body no sentence needs', async () => {
    const { response, fetch } = await ask('sokuji-moss://api/v1/audio/speech', { ...speech, body: 'x'.repeat(64 * 1024 + 1) });
    expect(response.status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers the app's own page, which names no origin", async () => {
    const { response, fetch } = await ask('sokuji-moss://api/v1/audio/voices/private?limit=1', {}, { origin: null });
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
