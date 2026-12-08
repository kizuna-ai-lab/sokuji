import { describe, it, expect, beforeEach } from 'vitest';
import { listedFor } from './listedFor';
import { RELEASED } from '../../providers/registry';
import { useProviderStore } from '../../stores/providerStore';

const get = (id: string) => RELEASED.find((p) => p.id === id)!;
const on = { signedIn: false, loaded: true, current: false };

// Owner, 2026-12-08: a list offers what can be used.
describe('listedFor', () => {
  beforeEach(() => useProviderStore.setState({ entries: {}, readiness: {} }));

  it('always offers KizunaAI, signed in or not, loaded or not', () => {
    expect(listedFor(get('kizunaai_soniox'), { signedIn: false, loaded: false, current: false })).toBe(true);
  });

  it('offers what needs no key', () => {
    for (const id of ['local_inference', 'bing', 'edge']) expect([id, listedFor(get(id), { ...on, loaded: false })]).toEqual([id, true]);
  });

  it('leaves out an own-key service with no key, and one whose entry has not loaded, unless it is the current choice', () => {
    expect(listedFor(get('soniox'), on)).toBe(false);
    expect(listedFor(get('soniox'), { ...on, loaded: false })).toBe(false);
    expect(listedFor(get('soniox'), { ...on, current: true })).toBe(true);
  });

  it('offers an own-key service once its key is stored, a compatible one once it has an address', () => {
    const entry = (id: string, credentials: Record<string, string>) => ({ settings: get(id).settings.defaults, credentials, pair: { source: 'en', target: 'ja' } });
    useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_compatible: entry('openai_compatible', { baseUrl: '', apiKey: '' }) } as never });
    expect(listedFor(get('soniox'), on)).toBe(true);
    expect(listedFor(get('openai_compatible'), on)).toBe(false);
    useProviderStore.setState({ entries: { openai_compatible: entry('openai_compatible', { baseUrl: 'http://localhost:11434/v1', apiKey: '' }) } as never });
    expect(listedFor(get('openai_compatible'), on)).toBe(true);
  });
});
