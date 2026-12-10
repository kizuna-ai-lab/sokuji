// electron/browser-user-agent.test.js
import { describe, it, expect } from 'vitest';
import { chromeUserAgent, FALLBACK_CHROME_MAJOR } from './browser-user-agent.js';

const tail = (major) => `AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

describe('chromeUserAgent', () => {
  it.each([
    ['win32', 'Windows NT 10.0; Win64; x64'],
    ['darwin', 'Macintosh; Intel Mac OS X 10_15_7'],
    ['linux', 'X11; Linux x86_64'],
  ])('reads like stock Chrome on %s, keeping only the major version', (platform, os) => {
    expect(chromeUserAgent({ platform, chromeVersion: '152.0.7977.169' }))
      .toBe(`Mozilla/5.0 (${os}) ${tail(152)}`);
  });

  it('follows the Chromium version it runs on', () => {
    expect(chromeUserAgent({ platform: 'win32', chromeVersion: '160.0.8100.2' })).toContain('Chrome/160.0.0.0 ');
  });

  it('reads as Linux on any other platform', () => {
    expect(chromeUserAgent({ platform: 'freebsd', chromeVersion: '152.0.1.2' }))
      .toBe(`Mozilla/5.0 (X11; Linux x86_64) ${tail(152)}`);
  });

  it.each([undefined, '', 'abc', '.1.2'])('stays well formed when the version is %j', (chromeVersion) => {
    expect(chromeUserAgent({ platform: 'darwin', chromeVersion }))
      .toBe(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${tail(FALLBACK_CHROME_MAJOR)}`);
  });

  it('defaults to this process', () => {
    const expected = chromeUserAgent({ platform: process.platform, chromeVersion: process.versions.chrome });
    expect(chromeUserAgent()).toBe(expected);
  });
});
