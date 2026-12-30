/**
 * The sites a provider needs the browser's permission for (`Provider.sites`). In the extension they are
 * `optional_host_permissions`, asked for when the user sets the provider up: required ones would make Chrome turn the
 * extension off on update until the user accepts them. Anywhere else there is nothing to ask.
 */
import { isExtension } from '../../utils/environment';

interface Permissions {
  contains(p: { origins: string[] }): Promise<boolean>;
  request(p: { origins: string[] }): Promise<boolean>;
}

function permissions(): Permissions | null {
  if (!isExtension()) return null;
  return (globalThis as unknown as { chrome?: { permissions?: Permissions } }).chrome?.permissions ?? null;
}

export async function hasSiteAccess(sites: readonly string[]): Promise<boolean> {
  const api = permissions();
  return api === null || sites.length === 0 ? true : api.contains({ origins: [...sites] });
}

/**
 * Asks the user for the sites; true when they are allowed, at once when they already were. Call it first thing in a
 * click or key handler: Chrome only asks on a user's gesture, and an `await` before it may use the gesture up.
 */
export async function requestSiteAccess(sites: readonly string[]): Promise<boolean> {
  const api = permissions();
  return api === null || sites.length === 0 ? true : api.request({ origins: [...sites] });
}
