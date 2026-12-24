/** How a saved key is told apart on screen: by its first and last characters, never in full (spec 2026-12-24 §5). */
import type { AnyProvider } from '../provider/types';
import type { KeyEntry } from './types';

export function maskKey(value: string): string {
  const key = value.trim();
  if (key === '') return '';
  if (key.length >= 16) return `${key.slice(0, 4)}…${key.slice(-4)}`;
  return key.length >= 8 ? `…${key.slice(-2)}` : '•••';
}

/** An address without what may be secret in it: a login, a query, a fragment. */
function plainAddress(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    // Not an address yet: what it is cannot be told, so it is shown as a key would be.
    return maskKey(value);
  }
}

/** What an entry is known by: its main secret masked; the compatible service's address first. */
export function entryLabel(p: AnyProvider, entry: KeyEntry): string {
  const saved = (key: string) => (entry.values[key] ?? '').trim();
  const shown = p.credentials.fields({ ...(p.settings.defaults as Record<string, unknown>), ...entry.with } as never);
  const secret = shown.filter((f) => f.secret).map((f) => saved(f.key)).find((v) => v !== '');
  if (p.id === 'openai_compatible') return [plainAddress(saved('baseUrl')), maskKey(secret ?? '')].filter(Boolean).join(' ');
  // One an older version kept for other settings (another region) is all there is to show.
  return maskKey(secret ?? p.credentials.keys.map(saved).find((v) => v !== '') ?? '');
}
