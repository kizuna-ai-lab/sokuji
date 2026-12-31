# MOSS speech Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** MOSS as an own-key service for the Speech stage on desktop and in the extension.

**Architecture:** `src/providers/moss/` holds a wire client (one `fetch`, two base addresses), a streaming speech
session behind the speech contract, a voice list for the settings, and the definition. The desktop reaches MOSS through
a privileged scheme answered by the main process; the extension through host permissions asked for on Verify.

**Tech Stack:** TypeScript, React, Vitest, Electron `protocol.handle`, `chrome.permissions`.

**Spec:** `docs/superpowers/specs/2026-12-31-moss-speech-design.md`

## Global Constraints

- Platforms `['electron', 'extension']`; provider id `moss`, settings key `moss`; `kind: 'own-key'`.
- Models `moss-tts-2.0-flash-preview` (default), `moss-tts-2.0-pro-preview`.
- Hosts: `https://api.moss.cn`, `https://img.mosi.cn`; scheme `sokuji-moss`.
- At most 2 open requests per voice; one retry after 800 ms; first audio 15 s; stall 10 s; every timer on the request's clock.
- The session side imports no store, never calls `report()` or `console`. No key in frames, notices or logs.
- 30 locale catalogs; colours through tokens only (the brand mark is allow-listed).
- Icon: MOSS's own SVG (platform.moss.cn/favicon.svg), verbatim.

## Review Focus

1. A 16-bit sample or a stereo frame split across two network chunks: no click, no channel swap (Task 2).
2. Speech turned off, or the session stopped, while a request is open: aborted, no audio after (Task 3).
3. The stream ends early or stalls after some audio: the next sentence still plays, the row is not left lit (Task 3).
4. The public voice list fails half way: what arrived stays listed, and the refresh button tries again (Task 4).
5. The stored voice is no longer listed: it stays the choice and is not silently replaced (Task 5).

## Tasks

### Task 1: The desktop's way to MOSS
**Files:** create `electron/moss-proxy.js`, `electron/app-schemes.js` and tests; modify `electron/main.js`, `electron/history-audio.js`.
**Produces:** `MOSS_SCHEME`, `mossResponse(request, { fetch, pageOrigin })`; `registerAppSchemes(protocol)`.
- [ ] Tests: only the three endpoints with their methods; `sample/` to `img.mosi.cn` without Authorization; any other path 404; a foreign Origin 403; OPTIONS answered here; a redirect is a 502; the body streams and the request's signal is handed on; network failure is a 502 with `x-sokuji-error: network`.
- [ ] Implement, run, commit.

### Task 2: The wire
**Files:** create `src/providers/moss/{wire,languages,pcm}.ts` and tests; `src/lib/provider/siteAccess.ts` and test; modify `extension/manifest.json` and its test.
**Produces:** `mossUrl(path)`, `mossSampleUrl(url)`, `MossError { code: 'auth'|'credit'|'rate'|'voice'|'blocked'|'network'|'server'|'request' }`, `mossFetch(path, key, init, deps)`; `mossLanguage(code): string | null`, `mossVoiceKey(code): string | null`; `class PcmTo24k { constructor(rate, channels); push(bytes): Int16Array; end(): Int16Array }`; `hasSiteAccess(origins)`, `requestSiteAccess(origins)`.
- [ ] Tests, implement, run, commit.

### Task 3: The voice session and the unit
**Files:** create `src/providers/moss/{settings,sentences,speech,unit}.ts` and tests; modify `clientDiagnostics.ts`, `noticeText.ts`.
**Produces:** `startMossSpeech(request, events, deps)`, `mossSpeechUnit`, `MossSettings { model; voices }`, `mossVoiceFor(settings, language)`; codes `tts_key_refused`, `tts_no_credit`, `tts_rate_limited`, `tts_unreachable`.
- [ ] Tests over `recordSpeech`/`checkSpeech` with a virtual clock and a scripted fetch, implement, run, commit.

### Task 4: Voices and readiness
**Files:** create `src/providers/moss/{voices,check}.ts` and tests.
**Produces:** `loadMossVoices(key, language, { signal, onPage })`, cached 12 h; `checkMoss`.
- [ ] Tests, implement, run, commit.

### Task 5: The definition, the settings and the picker's search
**Files:** create `src/providers/moss/{provider.ts,MossSettings.tsx,MossVoiceSummary.tsx}` and tests; modify `ProviderIcons.tsx`, `registry.ts`, `CredentialForm.tsx`, `VoicePicker.tsx`/`.scss`, `VoiceLibrary.ts`, `provider/types.ts`, 30 catalogs, the tests that pin provider lists.
**Produces:** `mossProvider`; `Provider.sites?: readonly string[]`, asked for by the credential form before it saves.
- [ ] Tests, implement, run, commit.

### Task 6: Real runs
- [ ] Full suite, type check, app and extension builds.
- [ ] Desktop with a real key: verify, list, preview, a session read aloud, stop in mid-sentence.
- [ ] Extension with a real key: permission asked, refused, granted, read aloud.
