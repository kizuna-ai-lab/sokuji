// electron/browser-user-agent.js
//
// The User-Agent a stock desktop Chrome of this Electron's Chromium version
// sends on this operating system. Used where a site only answers browsers
// (Bing Translator's unofficial web endpoints).
//
// Built from the running Chromium instead of written out as one fixed string:
// on 2026-12-09 Bing began refusing (HTTP 401) every translation request that
// carried the one we had hard-coded, a Linux Chrome 131 identity, while the
// same request with any other version went through. A fixed string only ages
// and stays easy to single out; this one moves with every Electron upgrade and
// agrees with the version and platform Chromium reports in its own headers.
//
// Chrome's reduced User-Agent freezes everything but the major version: minor,
// build and patch are always 0.0.0, Windows always reads "Windows NT 10.0;
// Win64; x64", macOS always "Intel Mac OS X 10_15_7" and Linux always
// "X11; Linux x86_64", whatever the real OS version or CPU.

// Used only when the Chromium version can't be read, which Electron always
// provides; it keeps the string well formed rather than "Chrome/undefined".
const FALLBACK_CHROME_MAJOR = '152';

const PLATFORM_TOKENS = {
  win32: 'Windows NT 10.0; Win64; x64',
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  linux: 'X11; Linux x86_64',
};

function chromeMajor(chromeVersion) {
  const major = typeof chromeVersion === 'string' ? chromeVersion.split('.')[0] : '';
  return /^\d+$/.test(major) ? major : FALLBACK_CHROME_MAJOR;
}

/**
 * @param {{ platform?: string, chromeVersion?: string }} [options]
 * @returns {string}
 */
function chromeUserAgent({ platform = process.platform, chromeVersion = process.versions.chrome } = {}) {
  const os = PLATFORM_TOKENS[platform] ?? PLATFORM_TOKENS.linux;
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor(chromeVersion)}.0.0.0 Safari/537.36`;
}

module.exports = { chromeUserAgent, FALLBACK_CHROME_MAJOR };
