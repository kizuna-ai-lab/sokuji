import { useAnalytics } from '../../lib/analytics';
import type { AnyProvider } from '../../lib/provider/types';
import type { AuthContext } from '../../lib/run/types';
import { useProviderStore } from '../../stores/providerStore';

/** Checks the key in use because a person pressed a button for it, and reports what was found (`api_key_validated`). */
export function useKeyCheck(auth: AuthContext): (p: AnyProvider) => Promise<void> {
  const { trackEvent } = useAnalytics();
  return async (p) => {
    const answer = await useProviderStore.getState().refreshReadiness(p, auth);
    // Superseded (an edit meanwhile, or a newer check still running): this press found nothing out.
    if (answer.state === 'unknown' || answer.state === 'checking') return;
    trackEvent('api_key_validated', {
      provider: p.id,
      success: answer.state === 'ready',
      ...(answer.state === 'not-ready' && answer.code ? { error_type: answer.code } : {}),
    });
  };
}
