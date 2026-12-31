# MOSS speech: MOSS as a speech service with the user's own key

Date: 2026-12-31. Status: approved 2026-12-31 (mock-ups and approach).

## 1. What and why

MOSS (platform.moss.cn) reads text aloud in 43 languages with over two thousand public voices. This adds it as a
service of its own, `moss`, that serves the Speech stage only: any transcription and translation can be read in a MOSS
voice, with the user's own MOSS key, on the desktop app and the browser extension.

Not in this change: MOSS transcription, MOSS text models, cloning a voice inside Sokuji (voices cloned on MOSS are
listed), the older 1.5 and 1.0 models.

## 2. What the user sees

- **Accounts and keys**: a MOSS row; paste a key, Verify.
- **Speech card**: MOSS among the speech services. Its options:
  - Model: `MOSS TTS 2.0 Flash` (default, faster) or `MOSS TTS 2.0 Pro`. Same price.
  - One voice per language that is spoken, in the shared voice picker: "Translation the other side hears (X)", and
    "Translation I hear (X)" while that is spoken too. The preview plays MOSS's own sample: nothing is synthesized or
    billed.
  - A line that MOSS's servers are in China, so speech comes later the farther away the user is.
- **Voice picker**: the pickers with filters also get a search box that narrows by voice name.
- A language MOSS has no voice of its own for is read by an English voice, and the row says the accent may be off.
- Failures: subtitles go on, the sentence is not read, and the panel says why: key refused, no credit, too many
  requests, MOSS not reachable.

## 3. MOSS's API, as measured on 2026-12-30/31

- `https://api.moss.cn`, `Authorization: Bearer <key>`. No CORS: every `OPTIONS` answers 403.
- `POST /v1/audio/speech` `{ model, input, voice_id, language, stream: true, response_format: 'pcm' }` answers raw
  s16le PCM as it is made; `x-sample-rate` and `x-channels` say its shape (48 000, 2 for the 2.0 models). First audio:
  median 0.95 s (Flash), 1.32 s (Pro) from Tokyo. `language` is an English name from a fixed list
  (`Portuguese (Portugal)`, `Farsi`); any other is a 400.
- `GET /v1/audio/voices/public?limit&language&after` and `/private`; pages by `next_cursor`. A page of 150 English
  voices answers 502, and any page may fail once: small pages, retried. A language is one of MOSS's twelve keys.
- Samples are signed URLs on `https://img.mosi.cn` that expire after about two days, without CORS.
- Errors: `{ error: { code, type, message } }`. 401/403 key, 402 credit, 429 rate or concurrency, 404
  `voice_not_found`, 403 `safety_guardrail_blocked`. Limits per user: 70 requests a minute, 4 at a time.

## 4. Approach

The app talks to MOSS directly; Kizuna's servers never see the key or the text.

- **Desktop**: a privileged scheme, `sokuji-moss:`, answered by the main process. `sokuji-moss://api/…` goes to
  `api.moss.cn` for the three endpoints used, `sokuji-moss://sample/…` to `img.mosi.cn`, and nothing else is reached.
  The page uses plain `fetch`, so audio streams. Electron does not tell the scheme's handler of an abort: the page
  names its request in a header and ends it with `sokuji-moss://cancel/<name>`. An IPC relay (as the compatible text models
  use) would need its own chunk protocol for the same.
- **Extension**: `optional_host_permissions` for the two hosts, asked for when the user presses Verify. Required host
  permissions would make Chrome turn the extension off on update until each user accepts them; optional ones do not.
  Without the permission the readiness check says so.

## 5. The voice session

`speak` hands over stretches of a row's translation, as small as a few characters. The session gathers them into
sentences and sends one request per sentence; `endUtterance` sends what is left. A stretch of another row, language
or place in the text closes the sentence before it. A sentence without a letter or digit is not sent.

Sentences are read in order. The next one is requested while the first is still arriving, so at most two requests are
open per voice, four with both directions: MOSS's limit. A request that fails before any audio with 429, 5xx or no
connection is tried once more after 800 ms. No audio within 15 s, or a stall of 10 s, ends the sentence.

Audio is mixed to mono and brought to 24 kHz by a filter that keeps its state across chunks. Each chunk carries a
provisional range (`SpeechPace`), filled in when the sentence ends (`tileSpan`), as Soniox's voice does. Turning
speech off, or closing, aborts every open request at once.

A failure is said once until audio flows again or the reason changes. A refused key ends speech for the session.

## 6. Privacy

The key goes to MOSS only, in the Authorization header; frames and notices never hold it. The main process forwards
Authorization to `api.moss.cn` alone, follows no redirect, and answers only the app's own page.
