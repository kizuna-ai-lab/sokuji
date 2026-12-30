import { afterEach, describe, it, expect, vi } from 'vitest';

const env = vi.hoisted(() => ({ extension: true }));
vi.mock('../../utils/environment', async (original) => ({ ...(await original<typeof import('../../utils/environment')>()), isExtension: () => env.extension }));

import { hasSiteAccess, requestSiteAccess } from './siteAccess';

const SITES = ['https://a.example/*'];
afterEach(() => { env.extension = true; vi.unstubAllGlobals(); });

describe('site access', () => {
  it('asks Chrome in the extension', async () => {
    const permissions = { contains: vi.fn(async () => false), request: vi.fn(async () => true) };
    vi.stubGlobal('chrome', { permissions });
    expect(await hasSiteAccess(SITES)).toBe(false);
    const asked = requestSiteAccess(SITES);
    // Before anything is awaited: the user's gesture is still there.
    expect(permissions.request).toHaveBeenCalledWith({ origins: SITES });
    expect(await asked).toBe(true);
  });

  it('needs nothing anywhere else', async () => {
    env.extension = false;
    const request = vi.fn();
    vi.stubGlobal('chrome', { permissions: { contains: request, request } });
    expect(await hasSiteAccess(SITES)).toBe(true);
    expect(await requestSiteAccess(SITES)).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});
