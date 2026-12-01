// The website's mobile version file: which platforms are open for testing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { getBackendUrl } from '../../utils/environment';
import { fetchMobileBeta, forgetMobileBeta, MOBILE_VERSION_TIMEOUT_MS, mobileBetaOnce, openPlatforms } from './mobileBeta';

const ios = { ios: { testflight: { join: 'https://testflight.apple.com/join/AbC' } } };
const android = { android: { playTest: { group: 'https://groups.google.com/g/sokuji-testers', join: 'https://play.google.com/apps/testing/ai.kizunaai.sokuji' } } };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); forgetMobileBeta(); });

describe('the mobile version file', () => {
  it('reads open platforms, sorted', () => {
    expect(openPlatforms({ schema: 1 })).toEqual([]);
    expect(openPlatforms({ ...ios, ...android })).toEqual(['android', 'ios']);
    expect(openPlatforms(ios)).toEqual(['ios']);
  });

  it('treats a wrong host, http, a look-alike or half of Android as closed', () => {
    expect(openPlatforms({ ios: { testflight: { join: 'http://testflight.apple.com/join/x' } } })).toEqual([]);
    expect(openPlatforms({ ios: { testflight: { join: 'https://testflight.apple.com.evil.example/x' } } })).toEqual([]);
    expect(openPlatforms({ android: { playTest: { group: android.android.playTest.group } } })).toEqual([]);
    expect(openPlatforms({ android: { playTest: { group: 'https://play.google.com/x', join: android.android.playTest.join } } })).toEqual([]);
    expect(openPlatforms('nonsense')).toEqual([]);
    expect(openPlatforms(null)).toEqual([]);
  });

  it('fetches the file at the backend, and any failure is none open', async () => {
    const send = vi.fn(async (..._a: Parameters<typeof fetch>) => new Response(JSON.stringify(ios)));
    expect(await fetchMobileBeta(send)).toEqual(['ios']);
    expect(send.mock.calls[0][0]).toBe(`${getBackendUrl()}/mobile/version.json`);
    expect(await fetchMobileBeta(async () => new Response('', { status: 500 }))).toEqual([]);
    expect(await fetchMobileBeta(async () => { throw new TypeError('offline'); })).toEqual([]);
    expect(await fetchMobileBeta(async () => new Response('not json'))).toEqual([]);
  });

  it('gives up after 5 s', async () => {
    vi.useFakeTimers();
    const send = (_i: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const result = fetchMobileBeta(send as typeof fetch);
    await vi.advanceTimersByTimeAsync(MOBILE_VERSION_TIMEOUT_MS);
    expect(await result).toEqual([]);
  });

  it('asks once per launch', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(ios)));
    vi.stubGlobal('fetch', fetchMock);
    expect(await mobileBetaOnce()).toEqual(['ios']);
    expect(await mobileBetaOnce()).toEqual(['ios']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
