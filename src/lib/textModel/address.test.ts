import { describe, it, expect } from 'vitest';
import { compatibleAddressProblem, normaliseBaseUrl, onThisComputer, sendsInClear, sendsKeyInClear } from './address';

describe("a compatible service's address", () => {
  it('is read without its trailing slashes, and without an endpoint the user pasted with it', () => {
    expect(normaliseBaseUrl(' https://openrouter.ai/api/v1/ ')).toBe('https://openrouter.ai/api/v1');
    expect(normaliseBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1');
    expect(normaliseBaseUrl('https://api.deepseek.com//')).toBe('https://api.deepseek.com');
    expect(normaliseBaseUrl('https://api.example.com/v1/chat/completions')).toBe('https://api.example.com/v1');
    expect(normaliseBaseUrl('https://api.example.com/v1/models/')).toBe('https://api.example.com/v1');
  });

  it('may be https or plain http, on this computer, another one on the network or anywhere else', () => {
    for (const url of [
      'https://openrouter.ai/api/v1', 'https://api.deepseek.com', 'http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:8080',
      'http://192.168.1.10:11434/v1', 'http://10.0.0.5:1234/v1', 'http://gpu-box:11434/v1', 'http://nas.local:8080/v1', 'http://[fe80::1]:11434',
      'http://100.101.102.103:11434/v1', 'http://example.com/v1',
    ]) {
      expect(compatibleAddressProblem(url), url).toBeNull();
    }
  });

  it('is refused when it is no address, names no web scheme, carries a name and password, a query or a fragment', () => {
    expect(compatibleAddressProblem('')).toBe('not_a_url');
    expect(compatibleAddressProblem('openrouter.ai/api/v1')).toBe('not_a_url');
    expect(compatibleAddressProblem('ftp://example.com/v1')).toBe('not_http');
    expect(compatibleAddressProblem('file:///etc/passwd')).toBe('not_http');
    expect(compatibleAddressProblem('ws://localhost:1234')).toBe('not_http');
    expect(compatibleAddressProblem('http://user:secret@192.168.1.10/v1')).toBe('has_credentials');
    expect(compatibleAddressProblem('https://user:secret@example.com/v1')).toBe('has_credentials');
    expect(compatibleAddressProblem('https://example.com/v1?key=abc')).toBe('has_query');
    expect(compatibleAddressProblem('https://example.com/v1#x')).toBe('has_query');
  });

  it('is judged as it is read: a pasted endpoint and a trailing slash are no problem', () => {
    expect(compatibleAddressProblem('https://api.example.com/v1/chat/completions/')).toBeNull();
  });
});

describe('a key sent in the clear', () => {
  it('is a key given with a plain http address off this computer', () => {
    for (const url of ['http://192.168.1.10:11434/v1', 'http://gpu-box:11434/v1', 'http://example.com/v1', ' HTTP://10.0.0.5/v1/ ']) {
      expect(sendsKeyInClear(url, 'test-key'), url).toBe(true);
    }
  });

  it('is not one at all without a key, on this computer, over https, or with an address that cannot be used', () => {
    expect(sendsKeyInClear('http://192.168.1.10:11434/v1', '')).toBe(false);
    expect(sendsKeyInClear('http://192.168.1.10:11434/v1', '   ')).toBe(false);
    for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:8080']) {
      expect(sendsKeyInClear(url, 'test-key'), url).toBe(false);
    }
    expect(sendsKeyInClear('https://192.168.1.10/v1', 'test-key')).toBe(false);
    expect(sendsKeyInClear('ftp://192.168.1.10/v1', 'test-key')).toBe(false);
    expect(sendsKeyInClear('http://192.168.1.10/v1?x=1', 'test-key')).toBe(false);
    expect(sendsKeyInClear('', 'test-key')).toBe(false);
  });
});

describe('text sent in the clear', () => {
  it('is anything sent to a plain http address off this computer, with or without a key', () => {
    for (const url of ['http://192.168.1.10:11434/v1', 'http://example.com/v1']) expect(sendsInClear(url), url).toBe(true);
    for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:8080', 'https://example.com/v1', 'http://example.com/v1?x=1', '']) {
      expect(sendsInClear(url), url).toBe(false);
    }
  });
});

describe('an address on this computer', () => {
  it('is localhost or a loopback address, over http or https', () => {
    for (const url of ['http://localhost:11434/v1', 'https://127.0.0.1:1234/v1', 'http://[::1]:8080']) expect(onThisComputer(url), url).toBe(true);
    for (const url of ['http://192.168.1.10:11434/v1', 'https://localhost.example.com/v1', '']) expect(onThisComputer(url), url).toBe(false);
  });
});
