import { describe, expect, it, vi } from 'vitest';
import { kizunaPolish } from './kizunaPolish';

const request = {
  source: 'ja', target: 'zh', instruction: 'Be polite.', background: '', heard: '弊社の田中', text: '我们的田中',
  terms: ['Sokuji', 'x'.repeat(201)], translations: [['田中', '田中部长'], ['a', 'x'.repeat(201)]] as Array<[string, string]>,
};
const setup = (answer: () => Response, o: { token?: string | null; payer?: 'personal' } = {}) => {
  const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => answer());
  const refused = vi.fn();
  const polish = kizunaPolish({ baseUrl: 'https://b.example/', token: async () => (o.token === undefined ? 'tok' : o.token), sessionRef: 'run-1', payer: o.payer, refused, fetch: fetch as never });
  return { fetch, refused, polish: () => polish(request, new AbortController().signal) };
};

describe('kizunaPolish', () => {
  it('sends the sentence as data with the sign-in, leaves out words the server refuses, and answers its text', async () => {
    const s = setup(() => Response.json({ text: 'polished' }), { payer: 'personal' });
    expect(await s.polish()).toBe('polished');
    const [url, init] = s.fetch.mock.calls[0];
    expect(url).toBe('https://b.example/api/polish');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer tok', 'X-Sokuji-Session': 'run-1', 'X-Sokuji-Payer': 'personal' });
    expect(JSON.parse(String(init?.body))).toEqual({ ...request, version: 1, terms: ['Sokuji'], translations: [['田中', '田中部长']] });
    expect(s.refused).not.toHaveBeenCalled();
  });

  it('answers nothing for a refusal and names its code', async () => {
    const s = setup(() => Response.json({ error: { code: 'no_balance' } }, { status: 402 }));
    expect(await s.polish()).toBe('');
    expect(s.refused).toHaveBeenCalledWith('no_balance');
    const html = setup(() => new Response('<html>', { status: 404 }));
    expect(await html.polish()).toBe('');
    expect(html.refused).toHaveBeenCalledWith('http_404');
  });

  it('asks nothing while signed out', async () => {
    const s = setup(() => Response.json({ text: 'x' }), { token: null });
    expect(await s.polish()).toBe('');
    expect(s.fetch).not.toHaveBeenCalled();
    expect(s.refused).toHaveBeenCalledWith('not_signed_in');
  });

  it('names a failed or late request, not one the user dropped', async () => {
    const ask = async (reason?: unknown, inBody = false) => {
      const refused = vi.fn();
      const c = new AbortController();
      const polish = kizunaPolish({
        baseUrl: 'https://b.example', token: async () => 'tok', sessionRef: 'r', payer: undefined, refused,
        fetch: (async () => {
          const fail = async () => { if (reason) c.abort(reason); throw reason ?? new TypeError('Failed to fetch'); };
          return inBody ? { ok: true, status: 200, text: fail } : fail();
        }) as never,
      });
      expect(await polish(request, c.signal)).toBe('');
      return refused.mock.calls.flat();
    };
    // The same while the answer's body is still coming.
    for (const inBody of [false, true]) {
      expect(await ask(undefined, inBody)).toEqual(['network']);
      expect(await ask(new DOMException('late', 'TimeoutError'), inBody)).toEqual(['timeout']);
      expect(await ask(new DOMException('stop', 'AbortError'), inBody)).toEqual([]);
    }
  });
});
