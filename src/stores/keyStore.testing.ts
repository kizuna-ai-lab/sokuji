/** For tests: a saved key without the actions' rules (`app/apiKeys`), shown at once as they show it. */
import { placeOf } from '../lib/keys/types';
import type { AnyProvider } from '../lib/provider/types';
import { changeVault, entryOf, setRef } from './keyStore';

/** `p`'s place uses a key with these values, over those of the key in use; none left removes it. Resolves once stored. */
export async function saveTestKey(p: Pick<AnyProvider, 'settings' | 'credentials'>, values: Record<string, string>): Promise<boolean> {
  const place = placeOf(p);
  const before = entryOf(place);
  const next = Object.fromEntries(Object.entries({ ...before?.values, ...values }).filter(([, v]) => v !== ''));
  if (Object.keys(next).length === 0) {
    const id = before?.id;
    const gone = changeVault((d) => ({ ...d, keys: d.keys.filter((k) => k.id !== id) }));
    return (await Promise.all([gone, setRef(place, '')])).every(Boolean);
  }
  const entry = { id: before?.id ?? crypto.randomUUID(), place, values: next, with: before?.with ?? {} };
  const kept = changeVault((d) => ({ ...d, keys: [...d.keys.filter((k) => k.id !== entry.id), entry] }));
  return (await Promise.all([kept, before ? true : setRef(place, entry.id)])).every(Boolean);
}

