import { describe, it, expect, vi } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import type { CheckContext } from '../../lib/provider/types';
import { GEMINI_MODELS_URL } from '../geminiModels';
import { createGeminiTranscribeCheck } from './check';
import { GEMINI_TRANSCRIBE_DEFAULTS } from './settings';

const K = { apiKey: 'AIzaTestKey0123456789' };
const ctx = (signal?: AbortSignal): CheckContext => ({ pair: { source: 'en', target: 'ja' }, legs: ['speaker'], signal });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const named = (...names: string[]) => names.map((name) => ({ name: `models/${name}` }));
const run = (fetch: typeof globalThis.fetch) =>
  createGeminiTranscribeCheck({ fetch, clock: createVirtualClock(0) })(K, GEMINI_TRANSCRIBE_DEFAULTS, ctx());

describe("Gemini Transcribe's key check", () => {
  it('answers ready with the live transcription models, the numbered one first', async () => {
    const fetch = vi.fn(async () => json({ models: named('gemini-3.8-live', 'gemini-transcribe-live-1', 'gemini-3.5-transcribe-live', 'gemini-transcribe-1') }));
    await expect(run(fetch)).resolves.toEqual({ ok: true, models: [{ id: 'gemini-transcribe-live-1' }, { id: 'gemini-3.5-transcribe-live' }] });
  });

  it('answers a key that lists only Live models not ready (`no_transcription_model`)', async () => {
    const fetch = vi.fn(async () => json({ models: named('gemini-3.8-live', 'gemini-2.0-flash-live-001') }));
    await expect(run(fetch)).resolves.toEqual({ ok: false, code: 'no_transcription_model', reason: 'This key lists no Gemini live transcription model.' });
  });

  it("answers a refused key not ready with the auth code and Google's own words", async () => {
    const fetch = vi.fn(async () => json({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400));
    await expect(run(fetch)).resolves.toEqual({ ok: false, code: 'auth', reason: 'HTTP 400: API key not valid. Please pass a valid API key.' });
  });

  it('sends the key in the x-goog-api-key header, never in the URL', async () => {
    const fetch = vi.fn(async () => json({ models: named('gemini-transcribe-live-1') }));
    await run(fetch);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(GEMINI_MODELS_URL);
    expect(url).not.toContain(K.apiKey);
    expect(init).toMatchObject({ method: 'GET', headers: { 'x-goog-api-key': K.apiKey } });
  });

  it('throws when it could not find out (HTTP 503)', async () => {
    await expect(run(vi.fn(async () => json({}, 503)))).rejects.toThrow('HTTP 503');
  });
});
