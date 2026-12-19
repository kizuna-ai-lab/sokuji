# Gemini Transcribe: Gemini's live transcription as a transcription service of its own

Date: 2026-12-20. Status: approach chosen by the owner 2026-12-20; design awaiting the owner's review. Task: #375 in the team tracker. Issue: kizuna-ai-lab/sokuji#983.

## 1. Why

Issue #983 asks for Gemini's dedicated live speech-to-text model, `gemini-transcribe-live-1`, as the Transcription
stage of a line-up, with translation and speech from other services. The user runs Soniox + Gemini's text model + a
local voice today. Gemini Live, our only Gemini option that listens, is end-to-end: in long stretches of continuous
speech it summarises or leaves things out, and the user wants transcription and translation apart so each can be
checked and chosen on its own.

Today only Soniox (own key or Kizuna AI) and the local models can transcribe alone (`src/lib/plan/transcribesAlone.ts`).
Gemini is end-to-end (`endToEnd: true`), so its three stages go together; OpenAI Realtime ties transcription to its
own translation. A survey of what both vendors offer was done first (owner's pages, 2026-12-20). The owner decided:

- Add Gemini only. OpenAI's transcription models are left for later (no server-side turn detection on the live model
  in a transcription-only session; the cheap one has no live text).
- Offer both of Gemini's live transcription models: `gemini-transcribe-live-1` (stable 2026-12-10, about $0.38 an
  hour, free tier free of charge) and the previous `gemini-3.5-transcribe-live` (stable August 2026, about $0.54 an
  hour, no shutdown date). Google calls the new one a drop-in replacement.

## 2. Goals, non-goals, anti-goals

Goals

- A new own-key service, **Gemini Transcribe** (`gemini_transcribe`), whose one unit serves the Transcription stage
  and nothing else. It can be followed by any translator (the text models, Bing, …) and any voice, and it can run
  in "transcription only" mode.
- It uses the Gemini key the user already entered. Accounts and keys keeps one Gemini row.
- While a person speaks, their words show as the source line (Gemini's interim text); when they pause, the final
  text closes the segment and the translator translates it.
- The word list reaches the model as its custom vocabulary (up to 1,000 terms).
- Automatic turns and push-to-talk ("hold to talk", "hold to translate").
- "Both" mode: each side has its own connection, as with Soniox's transcription-only unit.
- The same platforms as Gemini Live: desktop, extension, web.
- A session longer than Gemini's 10-minute cap carries on: the service reconnects without losing the audio spoken
  meanwhile.

Non-goals

- OpenAI transcription (deferred by the owner).
- File transcription in History (`gemini-transcribe-1`). Possible later; not this change.
- Gemini's SMART mode and voice editing, speaker labels, word timestamps.
- Any change to the Gemini Live service: its `endToEnd` flag, its settings, its session code.
- Ephemeral tokens. The user's own key goes in the WebSocket URL, as Gemini Live does today.

Anti-goals (a failure even if it works)

- Gemini Live behaves differently after this change.
- The transcript rewrites what was said (SMART mode cleans up and restructures speech; a translator must get the
  words as spoken).
- Domain words built into the app (the owner's standing rule: generality first; the word list is the user's).

## 3. Approaches considered

1. **A new provider in its own folder (chosen).** `src/providers/gemini_transcribe/`, one unit that occupies only
   the Transcription stage, its own small adapter. It reuses Gemini Live's low-level pieces (URL with the key,
   audio frames, activity start/end frames, decoding server messages, mapping close codes) and copies the
   connection and setup-timeout logic it needs; reconnects go through the shared reconnector (5.4). Nothing Gemini
   Live runs is edited.
2. **A transcription-only unit inside the `gemini` provider.** Rejected: `endToEnd: true` makes the catalog bind all
   three stages (`src/lib/plan/capsOf.ts:33`), so the flag would have to go, changing what line-ups Gemini Live may
   join; and Gemini Live's settings card (voices, instructions, model config) has nothing to do with transcription.
3. **Reuse Gemini Live's session class with a transcription switch.** Rejected: `GeminiSession`
   (`src/providers/gemini/adapter.ts`) interleaves the connection with dialogue-only logic (hold, tail, turns);
   a switch through it risks breaking Gemini Live, which is anti-goal 1.

The owner chose approach 1 (2026-12-20: "同意 这样单独一个").

## 4. What the user sees

- **Session and audio → Session line-up → Transcription:** a new entry, "Gemini Transcribe" (zh: "Gemini 转写"),
  after "Google Gemini". It is listed once a Gemini key is entered, like every own-key service. Chosen, the
  Translation and Speech rows stay free to pick.
- **Its options card** ("Gemini Transcribe options"): one field, **Model**, listing the account's live
  transcription models, newest first, default `gemini-transcribe-live-1`. No turn-detection knobs: the model's
  documentation lists only on/off for automatic detection, and the app's own turn modes cover push-to-talk.
- **Accounts and keys:** the Google Gemini row gains a "Transcription" chip next to "End-to-end" and "Translation".
  Still one key field.
- **Word list:** the usage table names the service "Gemini Transcribe" and its limit, 1,000 terms.
- Gemini Live stays in the Transcription list as before; picking it still makes it end-to-end.

## 5. How it works

### 5.1 Provider definition

- `id: 'gemini_transcribe'`, `kind: 'own-key'`, `platforms: ['electron', 'extension', 'web']`, the Gemini icon.
- Credentials: Gemini's (`apiKey`) with `storedAt: GEMINI_KEY_STORED_AT` (`src/providers/geminiKey.ts`), so a key
  entered anywhere is the same key.
- `settingsStages: [TR]`. Settings: `{ model: string }` (empty means the newest listed). Own settings key, e.g.
  `settings.gemini_transcribe`.
- `check`: lists the key's models with the existing paging loop of `src/providers/gemini/check.ts` (header
  `x-goog-api-key`), keeps the ids containing `transcribe-live`, sorts newest first; none left → a refusal that says
  the key has no live transcription model. `checkReads: []` (the list reads the key alone).
- `languages`:
  - `sources`: `auto` plus the app languages that have a Gemini locale (the model's 88 BCP-47 locales), written in
    the text models' codes (`textModelLanguages`: `zh`, `pt`, `no`, …) so that "Both" finds the reversed pair
    (`reverseSupported`, `src/lib/provider/languages.ts:39-43`, gated at `shape.ts:301`). Examples:
    `ja → ja-JP`, `ko → ko-KR`, `zh → cmn-Hans-CN` (as Soniox writes it).
  - Traditional Chinese (`zh-Hant`) and Cantonese (`yue`) are added as sources only. They are not text-model
    targets today, so they cannot be the other side in "Both"; that is how text-model translation already works
    (builder check 4; my call).
  - `targets`: the text models' wide list (`textModelLanguages`), so the transcriber does not narrow what the
    translator may translate into (a run's targets are the transcriber's, filtered by the translator,
    `src/lib/session/shape.ts:121-160`).
  - `wire`: app code → locale. `auto` sends `languageCodes: []` (Gemini detects, including code-switching).
  - `yue → yue-Hant-HK`. Traditional Chinese Mandarin has no Gemini locale: sent as `[]` (auto-detect). Whether
    the text comes out in Traditional characters must be checked live (section 8).
- No `endToEnd`. One unit:

  ```ts
  {
    id: 'transcription',
    occupies: (_s, want) => (sameStages(TR, want) ? TR : null),
    capabilities: () => ({ speech: 'never', turns: ['auto', 'manual'], boundaries: 'provider',
      textInput: false, faceToFace: false, participantSpeech: true }),
    build, describe, start,
  }
  ```

  The same shape as Soniox's transcription unit (`src/providers/soniox/units.ts:62-78`).

### 5.2 The connection

- URL: `liveUrl(apiKey)` from `src/providers/gemini/wire.ts` (key in `?key=`; a browser WebSocket sends no headers).
- Setup frame, sent on open (own builder; Gemini Live's `setupFrame` is typed to dialogue and always asks for audio):

  ```json
  { "setup": {
      "model": "models/<model>",
      "generationConfig": { "responseModalities": ["TEXT"] },
      "inputAudioTranscription": { "languageCodes": ["ja-JP"], "customVocabulary": ["…"] },
      "realtimeInputConfig": { "automaticActivityDetection": { "disabled": false } } } }
  ```

  Push-to-talk sends `disabled: true` and brackets each press with `activityStart` / `activityEnd`
  (`ACTIVITY_START` / `ACTIVITY_END` in `wire.ts`). Field names to be pinned against the `@google/genai` converter
  as `src/providers/gemini/wire.oracle.test.ts` does for Gemini Live, as far as the SDK knows them (2.16.0 has no
  `mode` and passes `inputAudioTranscription` through unchecked).
- `mode` is not sent: VERBATIM is the default, and leaving the field out means the older model cannot refuse it.
  Google documents only `gemini-transcribe-live-1`; that `gemini-3.5-transcribe-live` takes `languageCodes` and
  `customVocabulary` the same way, at 16 kHz, is a live check (section 8). If it refuses a field, the older model
  is left out of the list rather than given a second setup (my call).
- Audio: the contract delivers 24 kHz mono Int16. The model's documentation lists 16 kHz or 8 kHz only, so the
  adapter resamples to 16 kHz with the streaming resampler already in the project
  (`createResampler`, `src/lib/history/file/resample.ts`) and sends `audio/pcm;rate=16000` in 100 ms chunks.
- Setup must complete within a bound (as Gemini Live's 15 s); a close before setup maps to a start error with the
  same codes (`closeFailureCode`).

### 5.3 From Gemini's messages to segments

Gemini sends `serverContent.interimInputTranscription.text` (a speculative hypothesis, replaced as speech goes on) and
`serverContent.inputTranscription.text` (final, when the speaker pauses or the press ends; with `languageCode` when
detected). In VERBATIM mode each final is one segment's text, to be appended.

- The first interim after the last final opens a source segment (`segmentOpened`, side `source`).
- Each interim: `segmentText` with the interim as the whole text and `heard: { pieces: [], stableLen: 0 }`
  (nothing in it is settled, so a translator waits for the final).
- So speech without pauses is translated only when Gemini finalises. How long that takes is measured first
  (section 8, check 2); any remedy is a follow-up, not this change (my call). Two remedies are already known to be
  costly: hybrid detection (`audioStreamEnd` on local silence) puts our VAD on a cloud recognizer, which the
  turn-detection ruling rules out (`2026-11-23-shared-turn-detection-design.md` §1, rule 1); forcing a final after N
  seconds cuts sentences. A stable prefix computed from successive interims (as pseudo-streaming does for local
  models, `2026-12-09-pseudo-streaming-design.md`) would be the one to try.
- The final: `segmentText` with the final text (and `language` when Gemini named one and the source is `auto`), then
  `segmentClosed`. A final with no interim before it opens and closes a segment at once.
- A press released with no speech: the open segment, if any, gets empty text and closes (the contract's cancelled
  press, `src/lib/contract/adapter.ts:142`).
- Never a `translation` segment (the composite throws on one in development, `compositeStages.ts:260-265`).

### 5.4 The 10-minute cap and reconnects

A live transcription session lasts at most 10 minutes. Session resumption is not documented for this model, and
VERBATIM finals carry no state forward, so a new session simply repeats the setup. Two cases, handled differently:

**The cap: a planned handover inside the adapter, not announced.** (Builder check 1, option b; my call.)

- From about 9 minutes into a session, at the next final, the adapter opens the next session alongside the
  current one (make before break). If no final comes by about 9:45 (continuous speech), it sends `audioStreamEnd`
  on the current session to force one.
- Once the new session's setup completes, audio goes to the new session only; the old session receives
  `audioStreamEnd`, its last final closes its last segment, and the old socket closes.
- Audio that arrives between the switch decision and the new setup goes to the old session (it is still open), so
  nothing needs buffering. Segment refs keep counting across sessions; two segments may be open for a moment
  (the old session's last, the new session's first).
- The run hears nothing of it: no `reconnecting`, no status line, no notice, no reconnect analytics. No contract or
  runner change is needed: segments are the adapter's own.
- A press held across the handover sends `activityStart` on the new session; the handover never happens during a
  press if it can wait for the release (manual turns end with a final anyway).

**An unexpected drop (network, server close, `goAway` before the cap): the shared reconnector.**

- Use `src/lib/session/reconnect.ts`, as Soniox and Qwen do (the owner's reconnect ruling, #692: one mechanism
  for every provider, `2026-11-05-session-reconnect-design.md`). Not a copy of Gemini Live's own ladder.
- The run says `reconnecting` / `reconnected` as for every provider. On `reconnecting` the composite hands every
  open source segment to the translator as closed, with its current text, which is the interim
  (`compositeStages.ts:334-341`); a final arriving after that never reaches the translator. So the adapter closes
  its open segment with its interim text when it drops, and ignores a late final for it.
- Audio that arrives while no session is ready is kept, up to 10 seconds (oldest dropped beyond that; my call),
  and sent first once setup completes. Gemini Live drops such audio today (`src/providers/gemini/adapter.ts:160-164`).
- An auth or rate-limit refusal ends the leg with that cause, as the reconnector does for every provider.

### 5.5 Word list

`customVocabulary` takes the word list's written forms, up to 1,000 (`src/lib/words/forService.ts`: a
`WORD_LIMITS` entry for `gemini_transcribe`; no `WORD_LIST_MODELS` gate, both models take vocabulary). The Words
page names the service (`SERVICE_NAMES` in `WordsCategory.tsx`; an unknown id is labelled "This device" today).

### 5.6 Places that list Gemini's key holders by hand

- `src/components/SettingsPage/accountRows.ts:14` (`GEMINI_IDS`): add the id, or Accounts and keys draws a second
  row writing the same key.
- `src/components/SettingsPage/LineUpCategory.tsx:115-118, :682`: the "word list not used" note checks
  `service === 'gemini'`; give the new service its own branch (it always uses the word list).
- `src/lib/notes/notesService.ts:72` (`GEMINI_KEY_HOLDERS`): left as is; it only steers the notes default.

### 5.7 Text and translations

`providers.gemini_transcribe.name` and `.description` in all 30 `src/locales/*/translation.json` (English is
enforced by `registry.test.ts`), plus the new model-check refusal and the Words page name.

## 6. Constraints

- Gemini Live's files are read, not edited, except for exporting a helper that is already pure (if one must move to
  a shared module, the move keeps Gemini Live's behaviour and its tests unchanged).
- The adapter contract (`src/lib/contract/adapter.ts`) and its conformance rules (`src/lib/contract/conformance.ts`)
  hold: whole-text snapshots, `stop()` closes the socket before its first `await`, no secrets or URLs in frames.
- The free tier lets Google use the data for training. That is already so for Gemini Live and is not repeated in the
  UI.

## 7. Tests

- Unit: the setup frame (auto and push-to-talk, with and without words, `auto` and a fixed language) against the
  SDK converter; interim/final → segments; cancelled press; resampling to 16 kHz; reconnect on `goAway` and on close,
  with the buffered audio sent first and a held press re-opened; stop during setup and during a reconnect.
- The handover at the cap: at a final after 9 minutes; forced by `audioStreamEnd` at 9:45 without one; two
  segments open at once; no `reconnecting` event; a press held across it; stop in the middle of it.
- The contract's shared scenarios (`src/lib/contract/testing/scenarios.ts`, `lifecycle.ts`).
- Lists that name providers by hand: `transcribesAlone.test.ts`, `registry.test.ts` (never-speaks, `checkReads`,
  release and dev order), `lineup/catalog.testing.ts` (`RELEASED_CAPS`), `presets/classified.test.ts` (`INCLUDED`),
  `settingsStages.consistency.test.ts` (`CASES`), `sessionSide.consistency.test.ts` (session-side files).
- Composition: a line-up Gemini Transcribe → Gemini text model → Edge, and transcription only, compose; "beside me"
  with transcription only is refused as for Soniox.

## 8. To check live (needs a Gemini key)

1. A session runs end to end on desktop, extension and web, auto and push-to-talk, and in "Both".
2. How long Gemini waits before a final during continuous speech without pauses (the issue's case). The numbers go
   to the owner with the candidate remedies of 5.3; `END_SENSITIVITY_HIGH` and a shorter silence in
   `automaticActivityDetection` (not documented for this model) can be tried in the same measurement.
3. Whether Taiwanese Mandarin comes out in Traditional characters.
4. The handover at the cap loses and repeats no words, and shows nothing to the user.
5. Accuracy and delay next to Soniox on the same recordings.
6. `gemini-3.5-transcribe-live` accepts the same setup (language codes, vocabulary, 16 kHz, 10-minute cap).

## 9. Left to the builder

- File layout inside `src/providers/gemini_transcribe/`, and whether the copied connection logic is a small shared
  helper or stays private to the new adapter (Gemini Live's code is not changed either way).
- The exact wording of the new strings, in each language.

## 10. Calls made without the owner (from the builder check)

- The cap is handed over inside the adapter, unannounced (5.4); unexpected drops use the shared reconnector.
- Audio kept across an unexpected drop: up to 10 seconds.
- Remedies for speech without pauses are a follow-up, decided after check 2 measures the delay.
- Language codes as the text models write them; Traditional Chinese and Cantonese as sources only.
- `mode` is never sent; the older model is listed only if it takes the same setup.
- The service is offered to everyone with a Gemini key, with no tester switch: it adds an option and changes
  nothing else.
