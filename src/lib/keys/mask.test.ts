import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../../providers/registry';
import { entryLabel, maskKey } from './mask';
import type { KeyEntry } from './types';

const byId = (id: string) => PROVIDERS.find((p) => p.id === id)!;
const entry = (values: Record<string, string>, bound: Record<string, unknown> = {}): KeyEntry => ({ id: 'e', place: 'x', values, with: bound });

describe('maskKey', () => {
  it.each([
    ['AIzaSyA-1234567x7Kp', 'AIza…x7Kp'],
    ['1234567890123456', '1234…3456'],
    ['123456789012345', '…45'],
    ['12345678', '…78'],
    ['1234567', '•••'],
    ['', ''],
    ['  12345678 \n', '…78'],
  ])('%j reads %j', (value, mask) => expect(maskKey(value)).toBe(mask));
});

describe('entryLabel', () => {
  it('shows the secret the service uses with the settings that go with the key', () => {
    const values = { appId: 'the-app-id-in-full', accessToken: 'token-1234567890-end', apiKey: 'apikey-1234567890-fin' };
    expect(entryLabel(byId('volcengine_ast2'), entry(values, { authMode: 'apiKey' }))).toBe('apik…-fin');
    expect(entryLabel(byId('volcengine_ast2'), entry(values, { authMode: 'app' }))).toBe('toke…-end');
  });
  it('shows the key of another region when the entry holds only that one', () => {
    expect(entryLabel(byId('soniox'), entry({ apiKeyEu: 'eu-1234567890-1234' }, { region: 'us' }))).toBe('eu-1…1234');
  });
  it('shows the address of a compatible service, then its key', () => {
    const p = byId('openai_compatible');
    expect(entryLabel(p, entry({ baseUrl: 'http://localhost:1234/v1', apiKey: '12345678' }))).toBe('http://localhost:1234/v1 …78');
    expect(entryLabel(p, entry({ baseUrl: 'http://localhost:1234/v1' }))).toBe('http://localhost:1234/v1');
  });
  it('never shows a login or a key written into the address', () => {
    const label = entryLabel(byId('openai_compatible'), entry({ baseUrl: 'https://me:secret@host.example/v1?key=hidden' }));
    expect(label).toBe('https://host.example/v1');
  });
});
