# Gemini Transcribe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new own-key provider, Gemini Transcribe (`gemini_transcribe`), whose one unit runs Gemini's live transcription models as the Transcription stage alone, on the user's existing Gemini key.

**Architecture:** A provider folder of its own, `src/providers/gemini_transcribe/`, shaped like Gemini's text models (a second provider on `GEMINI_KEY_STORED_AT`) and like Soniox's transcription-only unit (`occupies` exactly `TR`). The adapter reuses Gemini Live's pure wire helpers (`liveUrl`, `audioFrame`, `ACTIVITY_START/END`, `decodeServerMessage`, `closeFailureCode`) and its socket seam, copies the connection's setup-and-timeout logic into a small module of its own, drops and reconnects through the shared reconnector (`src/lib/session/reconnect.ts`, as Qwen does), and hands a session over to a fresh one before Gemini's 10-minute cap without telling the run. Nothing Gemini Live runs is changed; one pure helper (the model listing) moves to a shared module.

**Tech Stack:** TypeScript, React, Vitest, the Gemini Live WebSocket API (`BidiGenerateContent`, `v1beta`), `@google/genai` 2.16.0 as the oracle in tests only.

**Spec:** `docs/superpowers/specs/2026-12-20-gemini-transcribe-design.md` (approved 2026-12-20). Where this plan departs from the spec, the departure is measured and listed under "Corrections from the live probe" below; the plan wins there.

## Corrections from the live probe (2026-12-20)

Eight runs against the real API with a test key, two recordings (one sentence said twice; a five-turn dialogue). The probe's script and notes are kept outside the repo.

1. **24 kHz is accepted** by `gemini-transcribe-live-1` and transcribes the same as 16 kHz. So the adapter sends the contract's 24 kHz with Gemini Live's own `audioFrame` (`audio/pcm;rate=24000`), as Gemini Live does. No resampler (spec 5.2's `createResampler` step is dropped).
2. **Interim text is per activity, not per segment.** `interimInputTranscription.text` grows over one stretch of speech (between the server's `voiceActivity` `ACTIVITY_START` and `ACTIVITY_END`). After a pause with no final, the next stretch's interims start again, repeating a word or so of the last one (`" signing. How long…"`). One final may then cover several stretches (observed: 13 s of speech, final 7 s after the first stretch ended). So a segment's shown text is the stretches' last interims joined, the overlap dropped, until its final replaces it (Task 6). (Changed after the final review: a second probe found that `gemini-3.5-transcribe-live`'s final can hold only the first sentence of a stretch while its interims hold all of it, so a final now replaces only the part of the shown text it covers; see `segments.ts`.)
3. **A final can go missing.** Once in about ten utterances no final ever came, even after `audioStreamEnd` 7 s later; a rerun of the same audio got it. So a segment whose speech ended and that gets no final and no new speech within 3 s closes with its shown text, and a later final that begins with that text has it removed (Task 6). Spec 5.3's "translation waits for the final" otherwise holds.
4. **`gemini-3.5-transcribe-live` takes the same setup** (`languageCodes`, `customVocabulary`, 16 kHz, automatic and manual detection): both models are listed (spec 8.6 answered).
5. **Interims are not sent with `heard`.** Gemini Live and Qwen send none on source text; only a press taken back sends `heard: { pieces: [], stableLen: 0 }` with `text: ''` (the contract's take-back). Spec 5.3's per-interim `heard` is dropped; nothing changes for the translator (no `heard` means nothing is stable until the close).
6. **`goAway` hands over** (the same make-before-break as the cap) instead of a visible reconnect: it says the session is ending, which is what the handover is for.
7. Observed wire facts the code relies on: `voiceActivity` messages come in both turn modes; a final's `languageCode` is bare (`"en"`) and present only when `languageCodes` is `[]`; later interims and finals may start with a space (trim); manual `activityEnd` gets its final in about 0.4 s.

## Global Constraints

- Provider id `gemini_transcribe`; settings key `geminiTranscribe`; English name "Gemini Transcribe", Chinese "Gemini 转写".
- `kind: 'own-key'`, `platforms: ['electron', 'extension', 'web']`, icon `GeminiIcon`, `guideUrl: 'https://sokuji.kizuna.ai/docs/tutorials/gemini-setup'`.
- Credentials: Gemini's (`apiKey`) with `storedAt: GEMINI_KEY_STORED_AT`. One Gemini row in Accounts and keys.
- `settingsStages: [TR]`; settings `{ model: string }`, `''` = the default.
- Models: ids containing `transcribe-live`; default `gemini-transcribe-live-1`.
- Never sent: `mode`, `sourceText`, `diarization`, word timestamps, ephemeral tokens.
- Word list: `customVocabulary`, written forms, at most 1,000 (`WORD_LIMITS.gemini_transcribe = { columns: ['terms'], entries: 1000 }`).
- Gemini Live's files are not edited, except `src/providers/gemini/check.ts` calling the moved listing (Task 1) with its tests unchanged.
- The adapter contract and conformance rules hold (`src/lib/contract/adapter.ts`, `conformance.ts`): whole-text snapshots, `stop()` closes every socket before its first `await`, no key or URL in any frame or error.
- Every timer reads `request.clock` (session side: no store, no reporter, no global timer).
- No knobs: no turn-detection controls, no tester flag; released to everyone with a Gemini key.
- Strings in all 30 `src/locales/*/translation.json`.
- PR text, commits and code comments carry no internal page links, task numbers or agent names.

## Review Focus

1. **A final that never comes** (probe finding 3): the source row must still close and be translated, once. Test in Task 6 (`stall`).
2. **A final covering several stretches** (finding 2): the shown text keeps every stretch's words while waiting, and the final replaces what it covers (whole, as first planned, when it covers everything; see correction 2). Test in Task 6 (`activities`).
3. **A stalled row whose text a later final repeats**: no duplicate row. Test in Task 6 (`stalled prefix`).
4. **A key revoked or a quota spent mid-session**: the leg fails as `auth` / `rate_limit`, not 30 s of reconnect attempts. Test in Task 9.
5. **`stop()` while a handover's spare connection is opening, or while a reconnect attempt is in flight**: every socket closed synchronously, no event after `stop()`, no live timer. Tests in Tasks 9 and 10.

---

### Task 1: The Gemini model listing, shared

**Files:**
- Create: `src/providers/geminiModels.ts`
- Modify: `src/providers/gemini/check.ts`
- Test: `src/providers/gemini/check.test.ts` (unchanged; must pass as is)

**Interfaces:**
- Produces: `GEMINI_MODELS_URL`, `CHECK_TIMEOUT_MS` (15_000), `MAX_MODEL_PAGES` (10), `interface GeminiCheckDeps { fetch?: typeof fetch; clock?: Pick<Clock, 'setTimeout'> }`, and
  `listGeminiModels(apiKey: string, signal: AbortSignal, deps?: GeminiCheckDeps): Promise<{ ok: true; ids: string[] } | { ok: false; code: 'auth'; reason: string }>` — every page up to `MAX_MODEL_PAGES`, `models/` stripped, each id once, in listing order; bounded by `boundedFetch` with the same late words; throws on any other HTTP status or a network failure, exactly as the loop in `createGeminiCheck` does today.

- [ ] **Step 1:** Move the paging loop, its constants and `GeminiCheckDeps` from `gemini/check.ts` into `listGeminiModels`. `gemini/check.ts` re-exports the three constants and `GeminiCheckDeps` (its test imports them from `./check`), and keeps only: call `listGeminiModels`, return a refusal as is, filter `isGeminiLiveModel`, sort, `no_realtime_model` when empty.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini/` — expected: all pass, no test file edited.
- [ ] **Step 3:** Commit: `refactor(gemini): share the model listing`.

### Task 2: Settings, models and languages

**Files:**
- Create: `src/providers/gemini_transcribe/settings.ts`, `src/providers/gemini_transcribe/languages.ts`
- Test: `src/providers/gemini_transcribe/settings.test.ts`, `src/providers/gemini_transcribe/languages.test.ts`

**Interfaces:**
- Produces (settings.ts): `interface GeminiTranscribeSettings { model: string }`; `GEMINI_TRANSCRIBE_DEFAULTS = { model: '' }`; `migrateGeminiTranscribeSettings(stored): GeminiTranscribeSettings` (a string `model` kept, else `''`); `GEMINI_TRANSCRIBE_DEFAULT_MODEL = 'gemini-transcribe-live-1'`; `isTranscribeLiveModel(id: string): boolean` (lower-cased id includes `transcribe-live`); `sortTranscribeModels(ids: readonly string[]): string[]`; `effectiveTranscribeModel(s: Pick<GeminiTranscribeSettings, 'model'>, models: readonly ModelOption[]): string`. Credentials are Gemini Live's `geminiCredentials` and `GeminiCredentials` (`../gemini/settings`), imported, not copied.
- Produces (languages.ts, pure, no settings import): `GEMINI_TRANSCRIBE_LOCALES` (rows below), `geminiTranscribeLanguages: Provider<GeminiTranscribeSettings, never, never>['languages']`, `languageCodesFor(source: string): string[]`, `appLanguageOf(raw: string | undefined): string | null`.

Sort rule (the old family/date sort reads `gemini-transcribe-live-1` as version 0 and would put the older model first): ids matching `/^gemini-transcribe-live-(\d+)$/` first, higher number first; then the rest by `compareGeminiModels` (`../gemini/settings`). Effective model: the saved one when listed; else `GEMINI_TRANSCRIBE_DEFAULT_MODEL` when listed; else the first sorted; else the saved one.

Locale rows, `[app code, locale sent, …locales also read back]` — Google's table of 2026-12-20 (83 locales):

```
['af','af-ZA'] ['am','am-ET'] ['ar','ar-EG'] ['as','as-IN'] ['az','az-AZ'] ['be','be-BY'] ['bg','bg-BG'] ['bn','bn-BD','bn-IN']
['bs','bs-BA'] ['ca','ca-ES'] ['ceb','ceb'] ['zh','cmn-Hans-CN'] ['cs','cs-CZ'] ['da','da-DK'] ['de','de-DE'] ['el','el-GR']
['en','en-US','en-GB','en-IN'] ['es','es-419','es-US'] ['et','et-EE'] ['fa','fa-IR'] ['fi','fi-FI'] ['fil','fil-PH'] ['fr','fr-FR']
['gl','gl-ES'] ['gu','gu-IN'] ['ha','ha-NG'] ['he','he-IL'] ['hi','hi-IN'] ['hr','hr-HR'] ['hu','hu-HU'] ['hy','hy-AM'] ['id','id-ID']
['is','is-IS'] ['it','it-IT'] ['ja','ja-JP'] ['jv','jv-ID'] ['ka','ka-GE'] ['kea','kea-CV'] ['kk','kk-KZ'] ['km','km-KH'] ['kn','kn-IN']
['ko','ko-KR'] ['ky','ky-KG'] ['ln','ln-CD'] ['lt','lt-LT'] ['lv','lv-LV'] ['mk','mk-MK'] ['ml','ml-IN'] ['mn','mn-MN'] ['mr','mr-IN']
['ms','ms-MY'] ['mt','mt-MT'] ['my','my-MM'] ['no','nb-NO'] ['ne','ne-NP'] ['nl','nl-NL'] ['or','or-IN'] ['pa','pa-IN','pa-Guru-IN']
['pl','pl-PL'] ['pt','pt-BR','pt-PT'] ['ro','ro-RO'] ['ru','ru-RU'] ['rup','rup-BG'] ['sd','sd-Arab-IN'] ['sk','sk-SK'] ['sl','sl-SI']
['sr','sr-RS'] ['sv','sv-SE'] ['sw','sw-KE'] ['te','te-IN'] ['tg','tg-TJ'] ['th','th-TH'] ['tr','tr-TR'] ['uk','uk-UA'] ['uz','uz-UZ']
['vi','vi-VN'] ['yue','yue-Hant-HK']
```

Languages object:
- `sources`: `[{ value: AUTO }, ...sortLanguageOptions([...the 77 app codes, 'zh-Hant'].map((value) => ({ value })))]` (79 entries).
- `targets`: `(source) => TEXT_MODEL_LANGUAGES.filter((o) => o.value !== source)`, as `textModelLanguages.targets`: the transcriber does not narrow what the translator may translate into.
- `initial`: `{ source: 'en', target: 'ja' }`.
- `wire`: `wireTable` of `[AUTO]`, each row's `[app, locale sent]`, `['zh-Hant']`, and `['ur'], ['ta'], ['xh'], ['zu']` (text-model targets Gemini does not hear: never sent, present so every offered code has a row).
- `languageCodesFor(source)`: `[]` for `auto` and `zh-Hant` (no Gemini locale: detection); else `[wire.toWire(source)]`.
- `appLanguageOf(raw)`: a row's locale (any of its locales, case-insensitive) → its app code; else the raw's primary subtag mapped through the rows' primary subtags (`en` → `en`, `cmn` → `zh`, `nb` → `no`, `yue` → `yue`); else null.

- [ ] **Step 1: Write the failing tests.**
  `settings.test.ts`: `sortTranscribeModels(['gemini-3.5-transcribe-live', 'gemini-transcribe-live-1', 'gemini-transcribe-live-2'])` → `['gemini-transcribe-live-2', 'gemini-transcribe-live-1', 'gemini-3.5-transcribe-live']`; `effectiveTranscribeModel({ model: '' }, [{ id: 'gemini-3.5-transcribe-live' }, { id: 'gemini-transcribe-live-1' }])` → `'gemini-transcribe-live-1'`; a saved listed model is kept; a saved unlisted one falls to the default; with no list, the saved one; `isTranscribeLiveModel('gemini-transcribe-1')` false; migrate keeps a string, drops a number.
  `languages.test.ts`: `languageCodesFor('ja')` → `['ja-JP']`, `('zh')` → `['cmn-Hans-CN']`, `('no')` → `['nb-NO']`, `('auto')` and `('zh-Hant')` → `[]`; `appLanguageOf('en')` → `'en'`, `('en-GB')` → `'en'`, `('cmn-Hans-CN')` → `'zh'`, `('pt-PT')` → `'pt'`, `('xx')` → `null`, `(undefined)` → `null`; sources start with `auto`, include `zh-Hant` and `yue`, and have 79 entries; targets never include `auto`, `yue` or `zh-Hant`, and for `en` equal `TEXT_MODEL_LANGUAGES` without `en`; `reverseSupported(…, { source: 'en', target: 'ja' })` true and `{ source: 'yue', target: 'en' }` false.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/` — expected: FAIL, modules missing.
- [ ] **Step 3:** Implement both files.
- [ ] **Step 4:** Run the same command — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): settings, models and languages`.

### Task 3: Readiness check

**Files:**
- Create: `src/providers/gemini_transcribe/check.ts`
- Test: `src/providers/gemini_transcribe/check.test.ts`

**Interfaces:**
- Consumes: `listGeminiModels` (Task 1); `isTranscribeLiveModel`, `sortTranscribeModels` (Task 2).
- Produces: `createGeminiTranscribeCheck(deps?: GeminiCheckDeps): (k: GeminiCredentials, s: GeminiTranscribeSettings, ctx: CheckContext) => Promise<CheckResult>`; `checkGeminiTranscribe = createGeminiTranscribeCheck()`. None listed → `{ ok: false, code: 'no_transcription_model', reason: 'This key lists no Gemini live transcription model.' }`.

- [ ] **Step 1: Write the failing tests** (copy the fetch-stub style of `gemini/check.test.ts`): a page listing `models/gemini-3.8-live`, `models/gemini-transcribe-live-1`, `models/gemini-3.5-transcribe-live`, `models/gemini-transcribe-1` → `{ ok: true, models: [{ id: 'gemini-transcribe-live-1' }, { id: 'gemini-3.5-transcribe-live' }] }`; a key with only Live models → `no_transcription_model`; a 400 → `{ ok: false, code: 'auth' }` with Google's words; the key in the `x-goog-api-key` header, never in the URL.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/check.test.ts` — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): readiness check`.

### Task 4: Config, build and the word list

**Files:**
- Create: `src/providers/gemini_transcribe/config.ts`
- Modify: `src/lib/words/forService.ts` (one `WORD_LIMITS` entry, after `gemini`)
- Test: `src/providers/gemini_transcribe/config.test.ts`

**Interfaces:**
- Consumes: Task 2's `effectiveTranscribeModel`, `languageCodesFor`.
- Produces:
  ```ts
  export interface GeminiTranscribeConfig {
    model: string;
    /** Manual turns: the client marks activity; auto: the server detects it. */
    manual: boolean;
    /** `[]`: Gemini detects the language. */
    languageCodes: string[];
    /** The source is detected (`auto`, or a language with no Gemini locale): a final's languageCode is passed on. */
    detected: boolean;
    vocabulary?: string[];
  }
  export function buildGeminiTranscribe(context: SessionContext, s: GeminiTranscribeSettings, shared: SharedSettings): GeminiTranscribeConfig | ProviderRefusal;
  export function describeGeminiTranscribe(c: GeminiTranscribeConfig): { asrModel: string };
  ```
  No model → `{ refused: 'No Gemini live transcription model is available to this key.', code: 'models_required' }`. `vocabulary` = `wordsFor('gemini_transcribe', shared.words?.entries ?? [], '').terms`, omitted when absent.

- [ ] **Step 1: Write the failing tests:** auto turns, `en → ja`, models `[{ id: 'gemini-transcribe-live-1' }]` → `{ model: 'gemini-transcribe-live-1', manual: false, languageCodes: ['en-US'], detected: false }`; manual → `manual: true`; source `auto` and `zh-Hant` → `languageCodes: []`, `detected: true`; 1,200 word entries → `vocabulary` of the first 1,000 written forms; no entries → no `vocabulary` key; no models listed and none saved → refusal `models_required`; `describe` → `{ asrModel }`.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/config.test.ts src/lib/words/` — expected: FAIL.
- [ ] **Step 3:** Implement; add `gemini_transcribe: { columns: ['terms'], entries: 1000 }` to `WORD_LIMITS` with a one-line comment (custom vocabulary, both models).
- [ ] **Step 4:** Run — expected: PASS (fix any `forService` test that enumerates `WORD_LIMITS` keys by adding the id).
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): config and word list`.

### Task 5: Wire frames, pinned against the SDK

**Files:**
- Create: `src/providers/gemini_transcribe/wire.ts`
- Test: `src/providers/gemini_transcribe/wire.test.ts`, `src/providers/gemini_transcribe/wire.oracle.test.ts`

**Interfaces:**
- Consumes: `GeminiTranscribeConfig` (Task 4).
- Produces: `setupFrame(c: GeminiTranscribeConfig): string` (JSON); `AUDIO_STREAM_END = JSON.stringify({ realtimeInput: { audioStreamEnd: true } })`; re-exports from `../gemini/wire`: `liveUrl`, `audioFrame`, `ACTIVITY_START`, `ACTIVITY_END`, `decodeServerMessage`, `closeFailureCode`, `type GeminiServerMessage`.

The setup, field for field (probe-confirmed):
```json
{ "setup": { "model": "models/<model>",
  "generationConfig": { "responseModalities": ["TEXT"] },
  "inputAudioTranscription": { "languageCodes": [], "customVocabulary": ["…"] },
  "realtimeInputConfig": { "automaticActivityDetection": { "disabled": false } } } }
```
`customVocabulary` only when `vocabulary` is set; `languageCodes` always (an empty array asks for detection); `disabled: c.manual`.

- [ ] **Step 1: Write the failing tests.** `wire.test.ts`: the four shapes (auto/manual × with/without words) equal the JSON above exactly, and no `mode`, `outputAudioTranscription`, `speechConfig`, `sessionResumption` key appears. `wire.oracle.test.ts`: as `gemini/wire.oracle.test.ts` does, open `GoogleGenAI.live.connect` over a stubbed `FakeSocket` with `{ responseModalities: [Modality.TEXT], inputAudioTranscription: { languageCodes, customVocabulary }, realtimeInputConfig: { automaticActivityDetection: { disabled } } }` and assert its setup frame equals `JSON.parse(setupFrame(c))` for the same four shapes; `session.sendRealtimeInput({ audioStreamEnd: true })` sends exactly `AUDIO_STREAM_END`.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/wire` — expected: FAIL.
- [ ] **Step 3:** Implement. If the SDK drops `languageCodes` or `customVocabulary` (2.16.0 passes `inputAudioTranscription` through unchecked), the oracle compares the fields it passes and the remaining ones are pinned by `wire.test.ts` alone; say so in the test's comment.
- [ ] **Step 4:** Run — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): wire frames`.

### Task 6: From interims and finals to segments

**Files:**
- Create: `src/providers/gemini_transcribe/segments.ts`
- Test: `src/providers/gemini_transcribe/segments.test.ts`

**Interfaces:**
- Consumes: `appLanguageOf` (Task 2).
- Produces:
  ```ts
  export const FINAL_STALL_MS = 3_000;
  export interface RefCounter { next: number }
  export function joinText(a: string, b: string): string;
  export function dropOverlap(shown: string, next: string): string;
  export class TranscriptSegments {
    constructor(o: { sink: Pick<AdapterEvents, 'segmentOpened' | 'segmentText' | 'segmentClosed'>; refs: RefCounter; clock: Clock; detected: boolean });
    readonly open: boolean;
    interim(text: string): void;
    final(text: string, languageCode?: string): void;
    activityStarted(): void;
    activityEnded(): void;
    takeBack(): void;
    abandon(): void;
    stop(): void;
  }
  ```

Rules (each one a test):
- Texts are trimmed; an empty interim is ignored.
- `interim` opens a source segment (ref = `refs.next++`) when none is open, then sends `segmentText { ref, text: shown }` where `shown = joinText(committed, dropOverlap(committed, interim))`. Repeated identical `shown` is not re-sent.
- `activityEnded()` marks the stretch over and starts the stall timer; the first `interim` after it moves the last interim into `committed` (`committed = shown`) before taking the new one. `activityStarted()` and any `interim` cancel the stall timer.
- `final(text, code)`: removes a stalled prefix (below); then with a segment open sends its whole text (plus `language: appLanguageOf(code)` when `detected` and that is not null) and closes it; with none open and text non-empty, opens, sends and closes at once; empty text with a segment open takes it back (as `takeBack`); clears `committed`.
- Stall: the timer fires `FINAL_STALL_MS` after `activityEnded()` with no interim, final or `activityStarted()` since: the open segment closes with its `shown` text, which is remembered as `stalled`. The next `final` whose text, compared with punctuation, symbols and spacing removed and case folded, starts with `stalled` compared the same way, has that prefix cut off (on the raw text, at the matching position); nothing left → no segment. `stalled` is forgotten at that final either way.
- `takeBack()`: with a segment open, `segmentText { text: '', heard: { pieces: [], stableLen: 0 } }` then `segmentClosed`; then interims and the next final are dropped until `activityStarted()` or that final.
- `abandon()`: closes an open segment as it stands (no new text), cancels the timer; later calls for that segment are ignored.
- `stop()`: cancels the timer, emits nothing more.
- Never a `translation` side.
- `joinText`: one space between, none when `a` ends or `b` starts with a Han, Hiragana or Katakana character or CJK punctuation (`\u3000-\u303F`, `\uFF00-\uFFEF`); an empty side gives the other.
- `dropOverlap(shown, next)`: removes from the start of `next` the longest run that repeats the end of `shown` — whole words (up to 3) when both contain spaces, else characters (2 to 6) — compared case-folded with punctuation removed; nothing removed when nothing matches.

- [ ] **Step 1: Write the failing tests.** Exact cases:
  - `activities` (finding 2): interims `"Sure. The desktop"`, `"Sure. The desktop build needs signing."`, `activityEnded()`, `activityStarted()`, interims `" signing. How long"`, `" signing. How long will it take?"` → texts sent: `"Sure. The desktop"`, `"Sure. The desktop build needs signing."`, `"Sure. The desktop build needs signing. How long"`, `"Sure. The desktop build needs signing. How long will it take?"`; then `final("Sure, the desktop build needs signing. How long will it take?")` → that text, then closed; one segment in all.
  - `dropOverlap("…still needs signing.", " signing. How long")` → `"How long"`; `("Ask not.", "Ask what")` → `"Ask what"`; `("我们明天发布。", "发布。还有")` → `"还有"`; `("Hello.", "World")` → `"World"`.
  - `joinText("你好。", "我们")` → `"你好。我们"`; `("Hello.", "World")` → `"Hello. World"`.
  - `stall` (finding 3): interim `"Ask what you can do."`, `activityEnded()`, advance 2_999 ms → still open; advance 1 ms → closed with that text; `final("Ask what you can do.")` → nothing emitted; a second final `"Next."` → its own segment.
  - `stalled prefix`: after a stall on `"Ask what you can do."`, interims `"Thanks."` then `final("Ask what you can do, thanks.")` → the open segment gets `"thanks."` and closes; no second segment with the stalled words.
  - language: `detected: true`, `final("Bonjour.", "fr")` → `language: 'fr'`; `detected: false` → no `language`; unknown code → no `language`.
  - take-back: interim `"Hel"`, `takeBack()` → `text: ''` with `heard: { pieces: [], stableLen: 0 }`, closed; a late interim and `final("Hello")` → nothing; after `activityStarted()`, `final("Again")` → a new segment.
  - refs: two instances sharing one `RefCounter` number their segments 0, 1, 2 across both.
  - `abandon()`: interim `"Hello"`, `abandon()` → closed with `"Hello"`, no new text event; a later interim `"Next"` opens a new segment.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/segments.test.ts` — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): segments from interims and finals`.

### Task 7: One Live connection

**Files:**
- Create: `src/providers/gemini_transcribe/connection.ts`
- Test: `src/providers/gemini_transcribe/connection.test.ts`

**Interfaces:**
- Consumes: Task 5's `liveUrl`, `decodeServerMessage`, `closeFailureCode`; `OpenSocket`, `WS_OPEN` from `../gemini/socket`.
- Produces:
  ```ts
  export const SETUP_TIMEOUT_MS = 15_000;
  export interface LiveConnection {
    /** Sends while the socket is open; false otherwise. */
    send(frame: string): boolean;
    /** Detaches and closes with 1000; idempotent; synchronous. */
    close(): void;
    readonly live: boolean;
  }
  export interface ConnectionHandlers {
    message(m: GeminiServerMessage): void;
    /** An unasked close after the setup was answered. */
    closed(code: number, reason: string): void;
  }
  export function openLiveConnection(o: {
    openSocket: OpenSocket; apiKey: string; setup: string; clock: Clock; signal: AbortSignal;
    frame(direction: 'in' | 'out', type: string, payload?: unknown): void;
    handlers: ConnectionHandlers;
  }): Promise<LiveConnection>;
  ```

Copy of Gemini Live's `connect` (`gemini/adapter.ts:202-252`) with these differences: the setup is the given string; the signal is the one cancel path (the session aborts its own controller on stop); an unreadable frame is a `server.unreadable` frame on the ok → failing transition only. Order kept: the socket is opened before the timer starts, so a browser refusing it rejects with no timer (`nativeSocket`'s fixed words). `binaryType = 'arraybuffer'`. Rejections: `AdapterStartError(words, closeFailureCode(code, reason), { detail: words })` on a close before `setupComplete`, words `[Gemini <code>] <reason or "the connection closed before the setup was answered">`; on the timeout `AdapterStartError("Gemini did not answer the setup within 15 s.", opened ? 'server' : 'network', { detail })`; on abort, `signal.reason`. Frames: `server.setup_complete` (in) and `server.unreadable` (in); the adapter frames `session.opened` itself (Task 8).

- [ ] **Step 1: Write the failing tests** over `fakeSockets()` and `trackedClock()`: resolves on `setupComplete` and has sent exactly the setup string; a message before `setupComplete` is ignored; after it, messages go to `handlers.message`; a server close before setup → `AdapterStartError` code `auth` for reason `"API key not valid…"`, `client` for 1007; no answer in 15 s → `network` before open, `server` after; abort → rejects with the reason, socket closed, `timers() === 0`; `close()` sends close 1000 and no handler runs after it; an unasked close after setup → `handlers.closed(1011, 'x')`; no frame carries the key or the URL.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/connection.test.ts` — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): one Live connection`.

### Task 8: The adapter: start, audio, turns, content, stop

**Files:**
- Create: `src/providers/gemini_transcribe/adapter.ts`, `src/providers/gemini_transcribe/testing.ts`
- Test: `src/providers/gemini_transcribe/adapter.test.ts`

**Interfaces:**
- Consumes: Tasks 4–7.
- Produces: `interface GeminiTranscribeAdapterDeps { openSocket: OpenSocket }`; `createGeminiTranscribeAdapter(deps?: Partial<GeminiTranscribeAdapterDeps>): Adapter<GeminiTranscribeConfig, GeminiCredentials>`. `testing.ts` (test kit, as `gemini/testing.ts`): `KEY`, `MODELS`, `SHARED`, `configFor(context?, patch?)`, `SERVER` frames (`setupComplete`, `interim(text)`, `final(text, languageCode?)`, `activity('ACTIVITY_START' | 'ACTIVITY_END')`, `goAway(timeLeft)`), `startTranscribe(o?)`, `liveTranscribe(o?)`.

Behaviour in this task (reconnects come in Task 9; until then an unasked close fails the leg):
- `start`: rejects at once on an aborted signal; opens one connection (Task 7) with `setupFrame(config)`; resolves once set up; frames `session.opened` with `{ model, manual, languages: config.languageCodes, vocabulary: config.vocabulary?.length ?? 0 }`.
- `info: { transport: 'websocket' }`. No `appendText` effect (it is not offered: `textInput: false`), no `setSpeech`, no `agentText`.
- `appendAudio(pcm)`: `audioFrame(pcm)` on the live connection; no frame per chunk.
- Server messages: `interimInputTranscription.text` → `segments.interim`; `inputTranscription.text` → `segments.final(text, languageCode)`, framed as `server_content.input_transcription` with `{ text, languageCode? }`; `voiceActivity` → `activityStarted` / `activityEnded`, framed; `usageMetadata` framed; interims not framed (hot path).
- Manual turns only (`config.manual`): `beginTurn` → `ACTIVITY_START`, `segments.activityStarted()`; `endTurn` → `ACTIVITY_END`; `cancelTurn` → `ACTIVITY_END` and `segments.takeBack()`; each framed `realtime_input.activity_start` / `…_end` (`{ cancelled: true }` on a cancel). Under auto turns all three are ignored.
- An unasked close after setup → `failed({ code: closeFailureCode(code, reason) === 'auth' or 'rate_limit' ? that : 'connection_lost', message })`, the open segment abandoned first.
- `stop()`: synchronous shutdown — abort the session controller, close the connection, `segments.stop()`; idempotent; resolves.

- [ ] **Step 1: Write the failing tests.** Conformance with `runScenario` (harness as `gemini/adapter.test.ts:29-63`, `exchange` = `[reply(SERVER.interim('Hello')), reply(SERVER.final('Hello.'))]`, no `answerText`, no `reconnect` yet; `serverClose` = a 1008 close), expecting `scenarioNames(harness)` = `['open-stop', 'speech-off', 'abort-while-opening', 'refused-while-opening', 'manual-end', 'manual-cancel', 'server-close']`, every report empty. Then: the setup sent equals `setupFrame(config)`; audio goes as `audioFrame`; a final with `languageCode: 'fr'` on a detected source gives `language: 'fr'`; manual press/release/cancel frames and events; a press under auto turns sends nothing; `stop()` closes the socket before returning and leaves `timers() === 0`; the RefusingWebSocket case of `gemini/adapter.test.ts:185-201` rejects in fixed words with no key in them.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/adapter.test.ts` — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): adapter`.

### Task 9: Reconnects through the shared reconnector

**Files:**
- Modify: `src/providers/gemini_transcribe/adapter.ts`, `src/providers/gemini_transcribe/adapter.test.ts` (harness gains `reconnect`)
- Test: `src/providers/gemini_transcribe/adapter.reconnect.test.ts`

**Interfaces:**
- Produces: `BACKLOG_SAMPLES = 240_000` (10 s at 24 kHz); `dropAction(code: number, reason: string): 'reconnect' | 'auth' | 'rate_limit' | 'end'` — `closeFailureCode`'s `auth` / `rate_limit` first, then `closeCodeAction(code)` (`'reconnect'` or `'end'`). `networkRestored()` on the session → `reconnector.wake()`.

Behaviour (as Qwen's `dropped` / `attempt` / `gaveUp`, `qwen_livetranslate/adapter.ts:940-1080`, own key only, no lease):
- An unasked close: `'reconnect'` → abandon the open segment, close the socket, then `reconnector.dropped({ cause: 'close', closeCode, retryable: true, managed: false })` (break before make: the reconnector may start attempt 1 inside that call). `'auth'` / `'rate_limit'` → `failed` with that code and Google's words. `'end'` → `failed` `connection_lost`.
- `attempt({ signal })`: opens a connection with the same setup on the reconnector's signal. Success → it becomes current; a held press gets `ACTIVITY_START`; the backlog is sent first, in order; `{ ok: true, reissued: false, reissueMs: 0 }`. An `AdapterStartError` with code `auth` / `rate_limit` → `{ ok: false, final: true, reason: 'refused', code, message }`; any other failure → `{ ok: false, final: false, code, message }`; aborted or ended → the abandoned answer (Qwen's).
- While no connection is live and the session has not ended, `appendAudio` keeps the chunks, oldest dropped past `BACKLOG_SAMPLES`.
- `gaveUp(e)` → `failed({ code: e.code, message: lastFailure ?? 'The Gemini connection was lost and could not be restored.', drop, giveUp })`.
- `reconnecting` / `reconnected` events come from the reconnector's callbacks only.

- [ ] **Step 1: Write the failing tests:** the conformance harness's `reconnect` steps (`serverClose(1011)`, flush, open, `setupComplete`, flush) and `scenarioNames` now ending `'server-close', 'reconnect'`, all clean; a 1011 drop mid-segment closes that segment with its shown text before `reconnecting`; audio during the gap is sent on the new connection before new audio, and 12 s of it keeps only the last 10 s; a press held across the drop sends `ACTIVITY_START` on the new socket before the backlog; **(Review Focus 4)** a close with reason `"API key not valid"` after setup fails at once with `auth` and opens no second socket; an attempt refused as `auth` gives up with `auth`; **(Review Focus 5)** `stop()` while an attempt's socket is still connecting closes it synchronously, emits nothing after, and leaves `timers() === 0`; `networkRestored()` during a backoff starts the next attempt at once.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/adapter` — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): reconnect through the shared policy`.

### Task 10: Handing over before the 10-minute cap

**Files:**
- Modify: `src/providers/gemini_transcribe/adapter.ts`
- Test: `src/providers/gemini_transcribe/adapter.handover.test.ts`

**Interfaces:**
- Produces: `HANDOVER_AT_MS = 540_000`, `FORCE_AT_MS = 585_000`, `RETIRE_MS = 5_000`, `GO_AWAY_MARGIN_MS = 5_000`.

Behaviour (spec 5.4, with probe finding 6):
- Each connection that becomes current gets its own `TranscriptSegments` (one shared `RefCounter`) and two timers from the moment its setup is answered: at `HANDOVER_AT_MS` the handover begins; at `FORCE_AT_MS` it is forced.
- **Begin:** open a spare connection (same setup, the session's controller signal) alongside. Its failure is a `session.handover_failed` frame and nothing else (the cap's close then goes through Task 9).
- **Switch** when the spare is ready and the current connection has no open segment and no press is held — checked when the spare becomes ready, when the current segment closes, and on release. Audio from then on goes to the spare, which becomes current; a press held at a forced switch gets `ACTIVITY_START` on it.
- **Forced:** at `FORCE_AT_MS`, the switch happens as soon as the spare is ready, whatever is open.
- **Retire** the old connection at the switch: `ACTIVITY_END` if a press is held, else `AUDIO_STREAM_END`; its open segment keeps receiving its interims and final; the old socket closes when that segment closes or after `RETIRE_MS` (the segment then abandoned), or at once when nothing is open. A close of the retiring or the spare socket is never a drop.
- **`goAway`** on the current connection: begin now, force at `max(0, timeLeft − GO_AWAY_MARGIN_MS)` (`timeLeft` as `"50s"`; unparseable → force at once).
- An unexpected drop of the current connection while a spare is ready adopts the spare at once: no `reconnecting`. With no ready spare, the spare is closed and Task 9 takes over.
- Frames: `session.handover` with `{ phase: 'begin' | 'switch' | 'retired', cause: 'cap' | 'go_away', forced? }`. No `reconnecting`, `reconnected`, `degraded` or notice for any of it.
- `stop()` closes current, spare and retiring sockets synchronously.

- [ ] **Step 1: Write the failing tests** (virtual clock): at 9:00 with nothing open, a spare opens; once set up, the switch is immediate; new audio goes to the new socket, the old gets `audioStreamEnd` and closes; at 9:00 mid-segment, the switch waits for that segment's final, then happens; the old session's late final still closes its own segment while the new one's first segment is open (two open at once, refs 0 and 1); with no final by 9:45, the switch is forced and the old segment closes on its final or at `RETIRE_MS` with its shown text; a press held across a forced switch: `activityEnd` on the old, `activityStart` on the new; `goAway` `"20s"` begins at once and forces at 15 s; the spare failing to set up leaves the current session running and frames `session.handover_failed`; the current dropping while the spare is ready → no `reconnecting` event, audio continues on the spare; no `reconnecting` event in any of these; **(Review Focus 5)** `stop()` with a spare connecting and a retiring socket open closes all three synchronously and leaves `timers() === 0`.
- [ ] **Step 2:** Run `npx vitest run src/providers/gemini_transcribe/adapter.handover.test.ts` — expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run src/providers/gemini_transcribe/` — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): hand over before the session cap`.

### Task 11: The provider in the app

**Files:**
- Create: `src/providers/gemini_transcribe/provider.ts`, `src/providers/gemini_transcribe/GeminiTranscribeSettings.tsx`
- Modify: `src/providers/registry.ts` (after `geminiProvider` in `RELEASED`), `src/locales/en/translation.json`, `src/lib/view/noticeText.ts`, `src/lib/view/noticeTargets.ts`
- Test: `src/providers/gemini_transcribe/provider.test.ts`, `src/providers/gemini_transcribe/GeminiTranscribeSettings.test.tsx`; update the hand lists: `src/providers/registry.test.ts` (release order, `NEVER_SPEAKS`, `checkReads: []`), `src/lib/lineup/catalog.testing.ts` (`{ id: 'gemini_transcribe', stages: ['transcription'], host: 'gemini_transcribe', account: 'key', voiceAlone: false, takesVoice: true }` after `gemini`), `src/lib/plan/transcribesAlone.test.ts` (transcribes alone), `src/lib/presets/classified.test.ts` (`gemini_transcribe: ['model']`), `src/providers/settingsStages.consistency.test.ts` (a `CASES` row), `src/providers/sessionSide.consistency.test.ts` (its session files: `adapter.ts`, `connection.ts`, `segments.ts`, `wire.ts`, `languages.ts`, `config.ts` type-only as the walk finds it), `src/lib/plan/compose.test.ts`.

**Interfaces:**
- Consumes: everything above.
- Produces: `geminiTranscribeProvider: Provider<GeminiTranscribeSettings, GeminiCredentials, GeminiTranscribeConfig> & { id: 'gemini_transcribe' }` with one unit:
  ```ts
  { id: 'transcription',
    occupies: (_s, want) => (sameStages(TR, want) ? TR : null),
    capabilities: () => ({ speech: 'never', turns: ['auto', 'manual'], boundaries: 'provider', textInput: false, faceToFace: false, participantSpeech: true }),
    build: buildGeminiTranscribe, describe: describeGeminiTranscribe, start: adapter.start }
  ```
  `GeminiTranscribeSettingsView`: `<StagePart stages={TR}><ModelField value={effectiveTranscribeModel(settings, models)} models={models} onChange={(model) => update({ model })} disabled={disabled} /></StagePart>`.
- English strings: `providers.gemini_transcribe.name` "Gemini Transcribe", `.description` "Live transcription with your Gemini key; any service translates"; `settings.transcriptionModelNotAvailable` "Live transcription model is not available". `noticeText` alias `no_transcription_model: 'settings.transcriptionModelNotAvailable'`; `noticeTargets` `no_transcription_model: 'provider'`.

- [ ] **Step 1: Write the failing tests:** `provider.test.ts` — the unit occupies `['transcription']` for `TR` and null for `TR_TL` and `ALL_STAGES`; capabilities as above; credentials `storedAt` is `GEMINI_KEY_STORED_AT`; no `endToEnd`. Settings view — renders one model select with the effective model and calls `update({ model })`. `compose.test.ts` — with the real providers `geminiTranscribeProvider`, `geminiTextProvider`, `edgeProvider`: `{ transcription: 'gemini_transcribe', translation: 'gemini_text', speech: 'edge' }` composes three units with stages `['transcription']`, `['translation']`, `['speech']`; the same with `transcriptionOnly: true` composes one unit. The hand-list tests updated as listed under Files.
- [ ] **Step 2:** Run `npx vitest run src/providers src/lib/plan src/lib/lineup src/lib/presets src/lib/view` — expected: FAIL.
- [ ] **Step 3:** Implement and register.
- [ ] **Step 4:** Run the same — expected: PASS.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): the provider`.

### Task 12: Accounts, words page, translations

**Files:**
- Modify: `src/components/SettingsPage/accountRows.ts` (`GEMINI_IDS` gains `'gemini_transcribe'`), `src/components/SettingsPage/WordsCategory.tsx` (the row's name), the other 29 `src/locales/*/translation.json`
- Test: `src/components/SettingsPage/AccountsCategory.test.tsx`, `src/components/SettingsPage/WordsCategory.test.tsx`, `src/components/SettingsPage/LineUpCategory.words.test.tsx`

Words page: the usage row for `gemini_transcribe` is named `t('providers.gemini_transcribe.name', 'Gemini Transcribe')` (not added to the English-only `SERVICE_NAMES`). Line-up note: `wordServiceOf('gemini_transcribe')` is its own id, so the existing "over the limit" note applies and the Gemini Live "this model cannot use it" branch does not (no code change in `LineUpCategory.tsx`).

Chinese (zh_CN): name "Gemini 转写", description "用你的 Gemini 密钥实时转写，可配任意翻译", `settings.transcriptionModelNotAvailable` "没有可用的实时转写模型"; zh_TW "Gemini 轉寫" and the same in Traditional; ja "Gemini 文字起こし". Every other language: the name stays "Gemini Transcribe" unless the language's existing `gemini_text` name translates "Text Model" (then translate "Transcribe" alike), and the two sentences translated.

- [ ] **Step 1: Write the failing tests:** Accounts and keys with a Gemini key shows one Google Gemini row whose chips include "Transcription" (and no second row); the Words usage table has a "Gemini Transcribe" row with terms ✓ and the others —; on the line-up with Gemini Transcribe transcribing and 1,005 word entries, the note says 5 entries are left out, and the "this model cannot use it" note is absent.
- [ ] **Step 2:** Run `npx vitest run src/components/SettingsPage src/locales` — expected: FAIL.
- [ ] **Step 3:** Implement and translate.
- [ ] **Step 4:** Run the same, then `npm run typecheck` and `npm run lint` — expected: PASS, no new warnings.
- [ ] **Step 5:** Commit: `feat(gemini-transcribe): accounts row, word list and translations`.

### Task 13: Live checks and the full suite

**Files:** none in the repo; results go to the report for the owner.

- [ ] **Step 1:** `npx vitest run` — expected: the whole suite passes.
- [ ] **Step 2:** Desktop app on this machine with a test Gemini key (never written into the repo, a commit or a message): line-up Gemini Transcribe → Gemini Text Model → Edge; automatic turns, push-to-talk, push-to-translate, Both; transcription only. Expected: source rows grow while speaking, close at pauses, translations follow, the Logs show no key.
- [ ] **Step 3:** Extension and web build: one automatic session each.
- [ ] **Step 4:** Measurements (spec section 8): the delay from the end of speech to the final, on the five-turn dialogue and on 2 minutes of speech without pauses; how often a stall closes a row; Taiwanese Mandarin with source Traditional Chinese (characters as written); accuracy and delay next to Soniox on the same recording.
- [ ] **Step 5:** A session past 10 minutes: no words lost or repeated at the handover, no reconnecting status shown.
- [ ] **Step 6:** Whole-branch review (`superpowers:requesting-code-review`), fixes, then report to the owner with the numbers. Opening a PR is asked for separately.
