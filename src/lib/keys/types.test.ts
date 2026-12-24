import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../../providers/registry';
import { keyRef, parseVault, placeOf, sameValues } from './types';

const byId = (id: string) => PROVIDERS.find((p) => p.id === id)!;

describe('placeOf', () => {
  it('puts OpenAI and Gemini services at one place each', () => {
    expect(placeOf(byId('openai_live'))).toBe('openai');
    expect(placeOf(byId('gemini_text'))).toBe('gemini');
    expect(placeOf(byId('soniox'))).toBe('soniox');
    expect(keyRef('gemini')).toBe('settings.gemini.keyId');
  });
});

describe('parseVault', () => {
  const key = { id: 'a', place: 'gemini', values: { apiKey: 'k' }, with: {} };
  it('reads back what this version writes', () => {
    const doc = { version: 1, migrated: { gemini: 'a' }, keys: [key] };
    expect(parseVault(doc)).toEqual(doc);
  });
  it('refuses another version and damaged entries', () => {
    expect(parseVault({ version: 2, migrated: {}, keys: [] })).toBeNull();
    expect(parseVault({ version: 1, migrated: {}, keys: [{ id: 'a' }] })).toBeNull();
    expect(parseVault({ version: 1, migrated: { gemini: 3 }, keys: [] })).toBeNull();
    expect(parseVault({ version: 1, migrated: {}, keys: [{ ...key, values: { apiKey: 5 } }] })).toBeNull();
    expect(parseVault(null)).toBeNull();
  });
});

describe('sameValues', () => {
  it('compares by trimmed text, an absent field as empty', () => {
    expect(sameValues({ apiKey: ' k ' }, { apiKey: 'k', baseUrl: '' })).toBe(true);
    expect(sameValues({ apiKey: 'k' }, { apiKey: 'K' })).toBe(false);
    expect(sameValues({ apiKey: 'k' }, { apiKeyEu: 'k' })).toBe(false);
  });
});

describe('boundSettings', () => {
  it('names only real settings, and covers every credential choice', () => {
    for (const p of PROVIDERS) {
      const bound = p.credentials.boundSettings ?? [];
      for (const field of bound) expect(Object.keys(p.settings.defaults as object), `${p.id}.${field}`).toContain(field);
      if (p.credentials.choice) expect(bound, p.id).toContain(p.credentials.choice.setting);
    }
    expect(byId('soniox').credentials.boundSettings).toEqual(['region']);
  });
});
