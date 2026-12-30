import { beforeEach, describe, it, expect, vi } from 'vitest';
import { clearMossVoices, createMossVoices, forgetMossVoices, readVoice, type MossVoice } from './voices';

const raw = (id: string) => ({ voice_id: id, name: `Voice ${id}` });
const ids = (all: readonly MossVoice[]) => all.map((v) => v.id);
const page = (from: string[], next?: string) => new Response(JSON.stringify({ data: from.map(raw), has_more: !!next, next_cursor: next ?? '' }), { status: 200 });
const live = () => ({ signal: new AbortController().signal });
const quick = { sleep: async () => {} };

beforeEach(clearMossVoices);

describe("MOSS's voices", () => {
  it('reads a voice into the picker\'s own words', () => {
    expect(readVoice({
      voice_id: 'a', name: ' 暖暖 ', gender: 'female', age_range: 'middle', description: 'x', preview_audio_url: 'https://img.mosi.cn/a.wav',
      voice_tags: [{ taxonomy_key: 'scene', tag_key: 'education' }, { taxonomy_key: 'scene', tag_key: 'game' }, { taxonomy_key: 'style', tag_key: 'calm' }, null],
    }, false)).toEqual({
      id: 'a', name: '暖暖', own: false, sample: 'https://img.mosi.cn/a.wav',
      facets: { gender: 'female', age: 'middle_aged', useCase: ['educational', 'game'], style: ['calm'], description: 'x' },
    });
    expect(readVoice({ voice_id: 'b' }, true)).toEqual({ id: 'b', name: 'b', own: true, sample: null, facets: {} });
    expect(readVoice({ name: 'no id' }, false)).toBeNull();
  });

  it('follows the pages, handing on what has come, and keeps the whole', async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL) => (String(url).includes('after=c1') ? page(['b', 'c']) : page(['a', 'b'], 'c1')));
    const { publicVoices } = createMossVoices({ fetch: fetch as typeof globalThis.fetch });
    const seen: string[][] = [];
    expect(ids(await publicVoices('k', 'zh-TW', { ...live(), onPage: (v) => seen.push(ids(v)) }))).toEqual(['a', 'b', 'c']);
    expect(seen).toEqual([['a', 'b'], ['a', 'b', 'c']]);
    expect(String(fetch.mock.calls[0][0])).toMatch(/public\?language=zh-CN&limit=100$/);
    await publicVoices('k', 'zh', live());
    expect(fetch).toHaveBeenCalledTimes(2);
    forgetMossVoices('k');
    await publicVoices('k', 'zh', live());
    expect(fetch).toHaveBeenCalledTimes(4);
    await publicVoices('other', 'zh', live());
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('asks again after half a day', async () => {
    let now = 0;
    const fetch = vi.fn(async () => page(['a']));
    const { ownVoices } = createMossVoices({ fetch: fetch as typeof globalThis.fetch, now: () => now });
    await ownVoices('k', live());
    now = 12 * 3600_000;
    expect((await ownVoices('k', live()))[0].own).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('tries a dropped page again, and what came before a lasting failure was handed on and is not kept', async () => {
    let calls = 0;
    const once = createMossVoices({ ...quick, fetch: (async () => (++calls === 1 ? new Response('', { status: 502 }) : page(['a']))) as typeof fetch });
    expect(ids(await once.publicVoices('k', 'ja', live()))).toEqual(['a']);
    clearMossVoices();
    const seen: string[][] = [];
    const half = createMossVoices({ ...quick, fetch: (async (url: RequestInfo | URL) => (String(url).includes('after') ? new Response('', { status: 502 }) : page(['a'], 'n'))) as typeof fetch });
    await expect(half.publicVoices('k', 'ja', { ...live(), onPage: (v) => seen.push(ids(v)) })).rejects.toMatchObject({ failure: 'server' });
    expect(seen).toEqual([['a']]);
    expect(ids(await once.publicVoices('k', 'ja', live()))).toEqual(['a']);
  });

  it.each([
    ['repeats its cursor', () => 'same'],
    ['gives no cursor', () => ' '],
    ['never ends', (n: number) => `c${n}`],
  ])('does not keep a list that %s', async (_what, cursor) => {
    let calls = 0;
    const fetch = vi.fn(async () => page([`v${++calls}`], cursor(calls)));
    const { publicVoices } = createMossVoices({ ...quick, fetch: fetch as typeof globalThis.fetch });
    let seen: string[] = [];
    await expect(publicVoices('k', 'ja', { ...live(), onPage: (v) => { seen = ids(v); } })).rejects.toThrow(/voices/);
    expect(seen).toHaveLength(calls);
    const before = calls;
    await expect(publicVoices('k', 'ja', live())).rejects.toThrow(/voices/);
    expect(calls).toBeGreaterThan(before);
  });

  it('tries again when the connection is lost while a page comes in', async () => {
    let calls = 0;
    const lost = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('network error')) }));
    const { publicVoices } = createMossVoices({ ...quick, fetch: (async () => (++calls === 1 ? lost() : page(['a']))) as typeof fetch });
    expect(ids(await publicVoices('k', 'ja', live()))).toEqual(['a']);
    expect(calls).toBe(2);
  });

  it.each(['{}', '{"data":{}}', 'null', '{"data":[],"has_more":"yes"}', '<html>'])('takes %s for no list at all, and keeps nothing', async (body) => {
    let broken = true;
    const { publicVoices } = createMossVoices({ ...quick, fetch: (async () => (broken ? new Response(body) : page(['a']))) as typeof fetch });
    await expect(publicVoices('k', 'ja', live())).rejects.toMatchObject({ failure: 'server' });
    broken = false;
    expect(ids(await publicVoices('k', 'ja', live()))).toEqual(['a']);
  });

  it('does not try a refused key again, nor ask for a language without a list', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 403 }));
    const { publicVoices } = createMossVoices({ ...quick, fetch: fetch as typeof globalThis.fetch });
    await expect(publicVoices('k', 'en', live())).rejects.toMatchObject({ failure: 'auth' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await publicVoices('k', 'th', live())).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops when its reader leaves', async () => {
    const gone = new AbortController();
    const fetch = vi.fn(async () => { gone.abort(); return new Response('', { status: 502 }); });
    const { publicVoices } = createMossVoices({ ...quick, fetch: fetch as typeof globalThis.fetch });
    await expect(publicVoices('k', 'en', { signal: gone.signal })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
