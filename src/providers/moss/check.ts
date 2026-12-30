/**
 * MOSS's readiness: whether the key is accepted, asked with the smallest answer that needs one (the account's own
 * voices, one of them), so checking costs nothing. In the extension MOSS can only be reached with the user's leave to
 * its site: without it nothing is asked, and the answer says so.
 */
import { realClock, type Clock } from '../../lib/contract/clock';
import { boundedFetch } from '../../lib/provider/boundedFetch';
import { hasSiteAccess } from '../../lib/provider/siteAccess';
import type { CheckContext, CheckResult } from '../../lib/provider/types';
import type { MossCredentials, MossSettings } from './settings';
import { MOSS_SITES, MossError, mossFetch } from './wire';

export const CHECK_TIMEOUT_MS = 15_000;

export interface MossCheckDeps {
  fetch?: typeof fetch;
  clock?: Pick<Clock, 'setTimeout'>;
  siteAccess?(sites: readonly string[]): Promise<boolean>;
}

export function createMossCheck({ fetch, clock = realClock, siteAccess = hasSiteAccess }: MossCheckDeps = {}) {
  return async (k: MossCredentials, _s: MossSettings, ctx: CheckContext): Promise<CheckResult> => {
    if (!(await siteAccess(MOSS_SITES))) {
      return { ok: false, code: 'site_access', params: { provider: 'MOSS' }, reason: 'The browser has not allowed Sokuji to connect to MOSS.' };
    }
    const late = `MOSS did not answer the key check within ${CHECK_TIMEOUT_MS / 1000} s.`;
    return boundedFetch({ clock, ms: CHECK_TIMEOUT_MS, signal: ctx.signal, late }, async (signal): Promise<CheckResult> => {
      try {
        const response = await mossFetch('/v1/audio/voices/private?limit=1', { key: k.apiKey, signal, fetch });
        void response.body?.cancel().catch(() => undefined);
        return { ok: true };
      } catch (error) {
        if (error instanceof MossError && error.failure === 'auth') return { ok: false, code: 'auth', reason: error.message };
        throw error;
      }
    });
  };
}

export const checkMoss = createMossCheck();
