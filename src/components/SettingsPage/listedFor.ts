// src/components/SettingsPage/listedFor.ts
//
// What a provider list offers (owner, 2026-12-08): a service that can be used, not one still to be set up.
import { useProviderStore } from '../../stores/providerStore';
import type { AnyProvider } from '../../lib/provider/types';

/**
 * Whether a provider's key or sign-in is in place, as far as this page can tell without a check. A field that may
 * be left empty (a compatible service's key) is not missing; a compatible service's address is said as such.
 */
export function credentialsMissing(p: AnyProvider | undefined, signedIn: boolean): 'key' | 'sign-in' | 'address' | null {
  if (!p) return null;
  if (p.kind === 'managed') return signedIn ? null : 'sign-in';
  if (p.kind !== 'own-key') return null;
  const entry = useProviderStore.getState().entries[p.id];
  // Nothing stored yet: the fields of the provider's defaults, so a compatible service not yet set up needs an address.
  const fields = p.credentials.fields((entry?.settings ?? p.settings.defaults) as never);
  const missing = fields.find((f) => !f.optional && String(entry?.credentials[f.key] ?? '').trim() === '');
  if (!missing) return null;
  return missing.key === 'baseUrl' ? 'address' : 'key';
}

/**
 * Whether a provider's list offers it. KizunaAI is always offered (it says "needs a sign-in" itself); so is the current
 * choice, which can be left; an own-key service only once its entry has loaded (never shown, then withdrawn) and has
 * the key, or for a compatible service the address, it needs. This device, Bing and Edge need none.
 */
export function listedFor(p: AnyProvider, opts: { signedIn: boolean; loaded: boolean; current: boolean }): boolean {
  if (p.kind === 'managed') return true;
  if (opts.current) return true;
  if (p.kind === 'own-key' && !opts.loaded) return false;
  const missing = credentialsMissing(p, opts.signedIn);
  return missing !== 'key' && missing !== 'address';
}
