import { describe, it, expect } from 'vitest';
import { GEMINI_TEXT_BASE_URL, OPENAI_TEXT_BASE_URL } from '../src/lib/textModel/client';
import { MOSS_API, MOSS_SAMPLES, MOSS_SITES } from '../src/providers/moss/wire';
import manifest from './manifest.json';
import { deriveContentScripts, deriveSubtitleWebAccessibleMatches } from './platforms';

describe('manifest stays consistent with the platform registry', () => {
  it('content_scripts match the registry (grouped by content profile)', () => {
    // Compare as sets-of-(matches,js,run_at,all_frames) so ordering is irrelevant.
    const norm = (arr: any[]) => arr
      .map(e => JSON.stringify({ matches: [...e.matches].sort(), js: e.js, run_at: e.run_at ?? null, all_frames: e.all_frames ?? false }))
      .sort();
    expect(norm(manifest.content_scripts)).toEqual(norm(deriveContentScripts()));
  });

  it('subtitle web-accessible matches = every platform host', () => {
    const war = manifest.web_accessible_resources.find((w: any) =>
      w.resources.includes('subtitle-overlay.js'));
    expect([...war!.matches].sort()).toEqual(deriveSubtitleWebAccessibleMatches().sort());
  });

  it('CSP connect-src allows the Soniox TTS REST host', () => {
    // Without this the preview call is blocked in the extension while working
    // fine in Electron — a silent, platform-specific failure that local
    // development never surfaces.
    const csp = (manifest as any).content_security_policy.extension_pages;
    expect(csp).toContain('https://tts-rt.soniox.com');
  });

  it("CSP connect-src allows Doubao's voice-sample CDN (the AST 2.0 voice preview)", () => {
    const origins = manifest.content_security_policy.extension_pages.split(/[ ;]+/);
    expect(origins).toContain('https://lf3-static.bytednsdoc.com');
  });

  it("CSP connect-src allows Palabra's pre-signed voice-sample upload (the Palabra voice library)", () => {
    // Samples and the API sit under https://*.palabra.ai already; the upload goes to Palabra's own S3 bucket.
    const origins = manifest.content_security_policy.extension_pages.split(/[ ;]+/);
    expect(origins).toContain('https://palabra-prod-web-cdn.s3.amazonaws.com');
    expect(origins).toContain('https://*.palabra.ai');
  });

  it('asks for MOSS only when the user sets it up: required hosts would turn the extension off on update', () => {
    expect(manifest.optional_host_permissions).toEqual([...MOSS_SITES]);
    for (const site of MOSS_SITES) expect(manifest.host_permissions).not.toContain(site);
    const origins = manifest.content_security_policy.extension_pages.split(/[ ;]+/);
    expect(origins).toEqual(expect.arrayContaining([MOSS_API, MOSS_SAMPLES]));
  });

  it("CSP connect-src allows OpenAI's voice-sample CDN (the Realtime and Live voice preview)", () => {
    const origins = manifest.content_security_policy.extension_pages.split(/[ ;]+/);
    expect(origins).toContain('https://cdn.openai.com');
  });

  // The OpenAI Compatible presets were never reached from the extension (that
  // provider is Electron only) and the relay's sockets went with the relay
  // twins (Stage 2 deletion, rulings 2 and 5). The https origins of the
  // backend stay: the account and wallet calls use them.
  it('allows no origin only a deleted provider connected to', () => {
    const origins = manifest.content_security_policy.extension_pages.split(/[ ;]+/);
    for (const origin of [
      'https://api.cometapi.com', 'wss://api.cometapi.com',
      'https://new.yunai.link', 'wss://new.yunai.link',
      'wss://sokuji.kizuna.ai', 'wss://sokuji-api.kizuna.ai', 'wss://sokuji-api-dev.kizuna.ai',
    ]) {
      expect(origins, origin).not.toContain(origin);
    }
    expect(origins).toContain('https://sokuji-api.kizuna.ai');
  });

  it('allows every Soniox regional origin', () => {
    const csp = manifest.content_security_policy.extension_pages;
    for (const origin of [
      'https://api.eu.soniox.com', 'https://api.jp.soniox.com',
      'wss://stt-rt.eu.soniox.com', 'wss://stt-rt.jp.soniox.com',
      'wss://tts-rt.eu.soniox.com', 'wss://tts-rt.jp.soniox.com',
      // tts-rt needs BOTH schemes: the one-shot voice preview is HTTPS while
      // the session stream is WSS, and a wss:// entry does not cover https://.
      // The US host already carries the pair for exactly this reason.
      'https://tts-rt.eu.soniox.com', 'https://tts-rt.jp.soniox.com',
      'https://api.in.soniox.com', 'wss://stt-rt.in.soniox.com', 'wss://tts-rt.in.soniox.com', 'https://tts-rt.in.soniox.com',
    ]) {
      expect(csp).toContain(origin);
    }
  });

  // Qwen LiveTranslate (spec 2026-10-13 §10): the socket on both storefronts, which
  // the header rule only reaches on a declared host, and the key check's token
  // endpoint over HTTPS — a wss:// entry does not cover https://.
  it("lets Qwen LiveTranslate reach both storefronts: the socket, its header rule and the key check", () => {
    const origins = manifest.content_security_policy.extension_pages.split(/[ ;]+/);
    for (const origin of ['wss://maas.qwencloudapi.com', 'wss://maas.qianwenaiapi.com', 'https://maas.qwencloudapi.com', 'https://maas.qianwenaiapi.com']) {
      expect(origins, origin).toContain(origin);
    }
    expect(manifest.host_permissions).toEqual(expect.arrayContaining(['wss://maas.qwencloudapi.com/*', 'wss://maas.qianwenaiapi.com/*']));
  });

  // OpenAI and Gemini text-model translation run directly from the extension page via fetch()
  // without broadening connect-src beyond the existing allow-list.
  it('CSP connect-src allows OpenAI and Gemini text-model origins', () => {
    const connectSrc = manifest.content_security_policy.extension_pages
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .find(([name]) => name === 'connect-src');
    expect(connectSrc, 'connect-src directive').toBeDefined();
    const origins = connectSrc!.slice(1);
    expect(origins).toContain(new URL(OPENAI_TEXT_BASE_URL).origin);
    expect(origins).toContain(new URL(GEMINI_TEXT_BASE_URL).origin);
  });
});
