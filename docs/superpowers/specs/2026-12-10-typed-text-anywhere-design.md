# Typed text with every provider — design

Status: design, for review. No code yet.

## 1. Goals and principles

- **Typed text works with every line-up.** Typed text → translation → speech to the other side, and it lands in the transcript, history and notes like speech does.
- **Typed text is one general entry on the flow diagram**, not something each provider builds on its own. One rule decides where typed text goes, for every provider.
- **Never through our backend.** The client calls the provider directly (the user's own key, or a hosted short-lived token), or the work happens on the device or in the OS.
- **Keep the voice the same as in speech.** Reuse the leg's own speech when it can take text; otherwise default to the same company's same voice; only when neither exists does the user pick a voice, and the UI says it sounds different.
- **Architecture first**: clear boundaries and long-term maintainability matter more than a small diff.

## 2. The rule: where typed text goes

Judged on my side's line-up, top to bottom; the first that holds applies:

| # | Line-up shape | Where typed text goes | Examples |
|---|---|---|---|
| 1 | Translation is its own service | Straight into that translation; the rest as for speech | local transcription + Bing + Edge; Soniox transcription-only + an OpenAI text model |
| 2 | Transcription and translation are one service, and it takes text | Into that service's translation part (today's `appendText`) | OpenAI Realtime, Gemini dialogue models |
| 3 | Transcription and translation tied, no text; speech is separate | A separate typed-text translation; its output goes to the leg's own speech | KizunaAI (Soniox); Qwen or Doubao with their voice swapped for another service |
| 4 | All three tied, no text; the typed-text translation also speaks | One extra box that translates and speaks | Qwen LiveTranslate → Qwen Omni |
| 5 | All three tied, no text; typed-text translation and speech chosen separately | Typed-text translation and typed-text speech | Palabra, Doubao, OpenAI Translate, Gemini translate models |

4 and 5 differ only in what the typed-text translation is: a service that also speaks (Qwen Omni) is one box; otherwise two.

**Switches keep working:**
- Translate off (transcription only): typed text only becomes a source row; no translation, no speech; the typed-text row's lines go grey.
- "The other side hears" off: typed text is still translated and shown, not spoken.
- "I hear it too" on: typed-text speech is heard too (it joins before that branch).

## 3. Interface

### 3.1 The flow diagram (settings)

One new row, "Typed text", on my side only, below "My microphone". Positions follow today's `SoundFlow`: inputs left; Transcribe, Translate, Speech columns; outputs right; my row on top, notes between, the other side's row at the bottom. `[X]` marks where a provider's small icon goes; blue marks what is new.

#### Today, for reference (no typed text): KizunaAI (Soniox) transcribes + translates, Soniox speaks

```mermaid
block-beta
  columns 7
  space space PT(["Passthrough (switch on the line)"]):2 space space space
  MIC["🎤 My microphone"]
  block:mbox0:2
    mT["Transcribe [KizunaAI]"]
    mL["Translate [KizunaAI]"]
  end
  mS["Speech [Soniox]"]
  J((" ")) space VM["Virtual mic → the other side"]
  space:7
  space space space space space space space
  space:7
  space NOTES["Notes (live / after) [notes service]"]:2 space space space space
  space:7
  TV["🔊 The other side's voice"]
  block:tbox0:2
    tT["Transcribe [KizunaAI]"]
    tL["Translate [KizunaAI]"]
  end
  tS["Speech [Soniox]"]
  space space PB["My playback device"]
  MIC --> mT
  mT --> mL
  mL --> mS
  mS --> J
  J -- "Translation the other side hears" --> VM
  J -- "I hear it too" --> PB
  MIC --> PT
  PT --> VM
  mT --> NOTES
  tT --> NOTES
  TV --> tT
  tT --> tL
  tL --> tS
  tS -- "Translation I hear" --> PB
  classDef new fill:#dcecff,stroke:#2f6fb0,stroke-width:2px
  classDef pt fill:#f4f4f4,stroke:#999,stroke-dasharray:4 3
  class PT pt
```

#### Case 1: three separate services (e.g. local transcription + Bing + Edge)

```mermaid
block-beta
  columns 7
  space space PT(["Passthrough (switch on the line)"]):2 space space space
  MIC["🎤 My microphone"]
  mT["Transcribe [Local]"]
  mL["Translate [Bing]"]
  mS["Speech [Edge]"]
  J((" ")) space VM["Virtual mic → the other side"]
  space:7
  TYPE["⌨️ Typed text"] space space space space space space
  space:7
  space NOTES["Notes (live / after) [notes service]"]:2 space space space space
  space:7
  TV["🔊 The other side's voice"]
  tT["Transcribe [Local]"]
  tL["Translate [Bing]"]
  tS["Speech [Edge]"]
  space space PB["My playback device"]
  MIC --> mT
  mT --> mL
  mL --> mS
  mS --> J
  J -- "Translation the other side hears" --> VM
  J -- "I hear it too" --> PB
  MIC --> PT
  PT --> VM
  mT --> NOTES
  tT --> NOTES
  TV --> tT
  tT --> tL
  tL --> tS
  tS -- "Translation I hear" --> PB
  TYPE --> mL
  TYPE -- "also into notes" --> NOTES
  classDef new fill:#dcecff,stroke:#2f6fb0,stroke-width:2px
  classDef pt fill:#f4f4f4,stroke:#999,stroke-dasharray:4 3
  class PT pt
  class TYPE new
```

#### Case 2: one service does all three and takes text (OpenAI Realtime, Gemini dialogue models)

```mermaid
block-beta
  columns 7
  space space PT(["Passthrough (switch on the line)"]):2 space space space
  MIC["🎤 My microphone"]
  block:mbox0:3
    mT["Transcribe [OpenAI]"]
    mL["Translate [OpenAI]"]
    mS["Speech [OpenAI]"]
  end
  J((" ")) space VM["Virtual mic → the other side"]
  space:7
  TYPE["⌨️ Typed text"] space space space space space space
  space:7
  space NOTES["Notes (live / after) [notes service]"]:2 space space space space
  space:7
  TV["🔊 The other side's voice"]
  block:tbox0:3
    tT["Transcribe [OpenAI]"]
    tL["Translate [OpenAI]"]
    tS["Speech [OpenAI]"]
  end
  space space PB["My playback device"]
  MIC --> mT
  mT --> mL
  mL --> mS
  mS --> J
  J -- "Translation the other side hears" --> VM
  J -- "I hear it too" --> PB
  MIC --> PT
  PT --> VM
  mT --> NOTES
  tT --> NOTES
  TV --> tT
  tT --> tL
  tL --> tS
  tS -- "Translation I hear" --> PB
  TYPE --> mL
  TYPE -- "also into notes" --> NOTES
  classDef new fill:#dcecff,stroke:#2f6fb0,stroke-width:2px
  classDef pt fill:#f4f4f4,stroke:#999,stroke-dasharray:4 3
  class PT pt
  class TYPE new
```

#### Case 3: transcription and translation tied, no text; speech separate (KizunaAI (Soniox); Qwen or Doubao with another voice)

```mermaid
block-beta
  columns 7
  space space PT(["Passthrough (switch on the line)"]):2 space space space
  MIC["🎤 My microphone"]
  block:mbox0:2
    mT["Transcribe [KizunaAI]"]
    mL["Translate [KizunaAI]"]
  end
  mS["Speech [Soniox]"]
  J((" ")) space VM["Virtual mic → the other side"]
  space:7
  TYPE["⌨️ Typed text"] space XL["Typed-text translation [user picks]"] space space space space
  space:7
  space NOTES["Notes (live / after) [notes service]"]:2 space space space space
  space:7
  TV["🔊 The other side's voice"]
  block:tbox0:2
    tT["Transcribe [KizunaAI]"]
    tL["Translate [KizunaAI]"]
  end
  tS["Speech [Soniox]"]
  space space PB["My playback device"]
  MIC --> mT
  mT --> mL
  mL --> mS
  mS --> J
  J -- "Translation the other side hears" --> VM
  J -- "I hear it too" --> PB
  MIC --> PT
  PT --> VM
  mT --> NOTES
  tT --> NOTES
  TV --> tT
  tT --> tL
  tL --> tS
  tS -- "Translation I hear" --> PB
  TYPE --> XL
  XL --> mS
  TYPE -- "also into notes" --> NOTES
  classDef new fill:#dcecff,stroke:#2f6fb0,stroke-width:2px
  classDef pt fill:#f4f4f4,stroke:#999,stroke-dasharray:4 3
  class PT pt
  class TYPE,XL new
```

#### Case 4: all three tied, no text; one service translates and speaks typed text (own-key Qwen LiveTranslate → Qwen Omni)

```mermaid
block-beta
  columns 7
  space space PT(["Passthrough (switch on the line)"]):2 space space space
  MIC["🎤 My microphone"]
  block:mbox0:3
    mT["Transcribe [KizunaAI]"]
    mL["Translate [KizunaAI]"]
    mS["Speech [KizunaAI]"]
  end
  J((" ")) space VM["Virtual mic → the other side"]
  space:7
  TYPE["⌨️ Typed text"] space block:xbox:2   XL["Typed-text translation [Qwen Omni]"]   XS["Typed-text speech [Qwen Omni]"] end space space space
  space:7
  space NOTES["Notes (live / after) [notes service]"]:2 space space space space
  space:7
  TV["🔊 The other side's voice"]
  block:tbox0:3
    tT["Transcribe [KizunaAI]"]
    tL["Translate [KizunaAI]"]
    tS["Speech [KizunaAI]"]
  end
  space space PB["My playback device"]
  MIC --> mT
  mT --> mL
  mL --> mS
  mS --> J
  J -- "Translation the other side hears" --> VM
  J -- "I hear it too" --> PB
  MIC --> PT
  PT --> VM
  mT --> NOTES
  tT --> NOTES
  TV --> tT
  tT --> tL
  tL --> tS
  tS -- "Translation I hear" --> PB
  TYPE --> XL
  XL --> XS
  XS --> J
  TYPE -- "also into notes" --> NOTES
  classDef new fill:#dcecff,stroke:#2f6fb0,stroke-width:2px
  classDef pt fill:#f4f4f4,stroke:#999,stroke-dasharray:4 3
  class PT pt
  class TYPE,XL,XS new
```

#### Case 5: all three tied, no text; typed-text translation and speech chosen separately (Palabra, Doubao, OpenAI Translate, Gemini translate models)

```mermaid
block-beta
  columns 7
  space space PT(["Passthrough (switch on the line)"]):2 space space space
  MIC["🎤 My microphone"]
  block:mbox0:3
    mT["Transcribe [Palabra]"]
    mL["Translate [Palabra]"]
    mS["Speech [Palabra]"]
  end
  J((" ")) space VM["Virtual mic → the other side"]
  space:7
  TYPE["⌨️ Typed text"] space XL["Typed-text translation [Palabra]"] XS["Typed-text speech [Palabra]"] space space space
  space:7
  space NOTES["Notes (live / after) [notes service]"]:2 space space space space
  space:7
  TV["🔊 The other side's voice"]
  block:tbox0:3
    tT["Transcribe [Palabra]"]
    tL["Translate [Palabra]"]
    tS["Speech [Palabra]"]
  end
  space space PB["My playback device"]
  MIC --> mT
  mT --> mL
  mL --> mS
  mS --> J
  J -- "Translation the other side hears" --> VM
  J -- "I hear it too" --> PB
  MIC --> PT
  PT --> VM
  mT --> NOTES
  tT --> NOTES
  TV --> tT
  tT --> tL
  tL --> tS
  tS -- "Translation I hear" --> PB
  TYPE --> XL
  XL --> XS
  XS --> J
  TYPE -- "also into notes" --> NOTES
  classDef new fill:#dcecff,stroke:#2f6fb0,stroke-width:2px
  classDef pt fill:#f4f4f4,stroke:#999,stroke-dasharray:4 3
  class PT pt
  class TYPE,XL,XS new
```

- **Line crossings**: mainly the typed-text line crossing the transcription → notes line.
  1. Draw a small bridge (line hop) at the crossing, so two lines never look joined.
  2. Hovering a line or box lights its whole path and dims the rest (the Translate switch already lights both rows together; same mechanism).
  3. Avoid crossings where possible: a typed-text box sits right under the column it feeds; lines stay orthogonal with few bends.
- **Provider icons**: one beside each stage name, the same icon set as the line-up and accounts pages; in a merged box each part gets its own. Hovering an icon names the service and model (e.g. "Qwen Omni · qwen3.5-omni-flash-realtime"). The notes box shows the notes service's icon.
- **Narrow windows / extension**: when the diagram collapses to the switch list, one more line: "Typed text: translation [icon] · speech [icon]".

### 3.2 The line-up page

- Cases 1 and 2: nothing new; the Translation card says "typed text goes here too".
- Cases 3–5: a **Typed text** card after Speech and before Notes:
  - **Translation**: a choice. Phase 1 defaults to Bing (and Edge for the voice) everywhere; the order below becomes the default once phase 3 can tell what is available on the device:
    1. the same company, same voice (Qwen Omni, own-key Qwen only; Palabra text translation; Volcengine machine translation)
    2. macOS system translation (macOS 26+, language pack installed)
    3. a downloaded native translation model
    4. a text model with a key (OpenAI, Gemini, compatible)
    5. Bing (fallback, always available)
  - Only services the user can already use are listed (downloaded, keyed, or always-available Bing). **Typed text never adds a hosted service**: hosted Qwen does not use Omni and, like hosted Soniox, picks from the list above.
  - **Speech**: only in case 5. Default the same company's same voice (Palabra TTS, Doubao TTS); otherwise Edge, changeable to a native voice model or Soniox TTS (with a Soniox account), and system voices later. A line says "sounds different from speech". In case 4 with Qwen Omni the row reads "Qwen Omni speaks it, same voice as LiveTranslate" and cannot be changed separately.
  - Case 3 shows no speech row; it says "spoken by Soniox from Speech above".
- Stored like the rest of the line-up; locked during a session.

### 3.3 The typed-text box (main panel)

- Today: hidden, with no explanation, when the transcribing service takes no text.
- After: **shown whenever a typed-text route exists** (Bing is the fallback, so nearly always); hidden only when my side is not in use.
- Typed rows keep being my side's source rows, with a small keyboard mark (also in history and exports).
- Below 768 px wide the box stays hidden, as today.

## 4. Architecture

### 4.1 Today

- A session has two legs, speaker and participant. A leg is built from the plan: a whole unit runs as one session; split services are joined by `CompositeLeg` (two units) or `StagedLeg` (three) (`lib/plan/composite.ts`, `compositeLeg.ts`, `compositeStages.ts`). Outside, a leg is one `AdapterSession`; typed text is its `appendText`.
- The entry is the **transcribing unit**: `Run.sendText` checks that unit's `textInput` and calls `appendText` (`lib/session/run.ts`); the main panel uses the same test (`MainPanel.tsx`, `canSendText`).
- The translation contract (`lib/contract/translation.ts`) takes source snapshots (`origin`, `text`, `stableLen`, `closed`) and does not care where they come from; `StagedLeg.hand` already hands sources to it. Its header says typed text is deliberately not part of the contract. **This design reverses that stance**: typed text enters as a source snapshot from a keyboard source. No field of the contract changes.
- A leg has one speech session; its audio queues per leg in playback (`lib/audio/playback.ts`), so two utterances of one leg never overlap.

### 4.2 One place decides the route

A pure function `typedRoute(plan)` (`lib/plan/typed.ts`) applies the rule of §2:

- `unit`: the transcribing unit takes it (case 2)
- `translation`: the leg's translation session takes it (case 1)
- `own`: a path of its own, with its translation unit and speech: `leg` (the leg's speech, case 3), `with-translation` (the translation unit speaks, case 4), or its own speech unit (case 5)
- `null`: my side is not in use

Everything asks only this: whether the main panel shows the box, whether `Run.sendText` accepts, how the diagram draws the typed-text row, whether the line-up page shows the Typed text card. Today four places each read the transcriber's `textInput`.

### 4.3 The second path inside a leg

- **The entry stays**: `Run.sendText` → the leg's `appendText`. The leg dispatches on `typedRoute`: `unit` as today; `translation` to its translation session; `own` to a new `TypedPath`.
- **`TypedPath`** (`lib/plan/typedPath.ts`) is part of the leg, not a third leg:
  - It opens its own translation session lazily on the first typed text and closes with the leg.
  - Speech: `leg` calls the leg's existing speech entry (`CompositeLeg.speak` / `endUtterance`, exposed as a port); a speech unit of its own opens its own speech session.
  - Its events (source row, translation row, audio) go out as the leg's events, so transcript, history, notes and playback treat them as speech; its audio queues behind the leg's.
- **Refs**: units number their rows with positive integers (a contract rule the conformance suite checks; every unit already counts from 1). Rows a leg makes for typed text take negative refs, one counter per leg, so they never meet a unit's refs, also on a connection both legs share. `StagedLeg` (case 1) numbers its typed rows with its own positive counter, as it numbers every row. Typed sources get origin `typed-N`.
- **Typed mark**: a `typed` flag on the source row (`Conversation`), shown in the transcript, history and exports.
- **Failure isolation**: a typed-path failure must not end the leg (today a failing translation ends it). `TypedPath` reports it as `degraded` (`typed_text_failed`), a notice in the transcript, and tries again on the next typed text; speech goes on. A typed unit the run cannot prepare (no key, a pair it does not translate, a target it does not speak) turns typing off, or its voice off, with a notice; the run still starts.
- **The speech path is unchanged**: `compose` and one-unit-per-stage stay. The typed path's units live in a new `plan.typed`, not in `units` / `byStage`, so `separateStages` and `textAndSpeech` keep their checks; the run prepares `plan.typed`'s units apart (credentials, readiness, build for the speaker leg only), softly: they can never refuse the run.

### 4.4 Line-up storage

- `LineUp` gains optional `typedTranslation` and `typedSpeech` (provider ids). Absent = automatic: the first available in §3.2's order. No migration.
- Validated against the catalog like the other stages; a removed or unavailable service falls back to automatic.
- The catalog gains "can be typed-text translation / speech" per option, derived from units (translation-only, speech-only, translation + speech without transcription), never a hard-coded list.
- The run record notes which services served typed text.

### 4.5 New units (by phase)

Added as units, so the line-up can use them for ordinary translation and speech too, not only for typed text:

- **Qwen Omni** (phase 2): a unit on translation + speech that does not transcribe; it takes source text and returns translation and audio. The translation contract gains an optional audio event for such units; that also allows line-ups like "Soniox transcription + Qwen Omni translation and speech". The source is wrapped in tags (unwrapped, it answers questions); voices are Qwen's 47.
- **System translation and voices** (phase 3): a new "System" provider backed by a new native helper `sokuji-system-speech`. macOS (Swift): the Translation framework (callable without a window from macOS 26) and system voices; Windows: system speech synthesis only (no translation API). JSON lines over stdio, request/answer; on start it reports its language pairs and voices. Separate from Audio Host, which stays capture-only.
- **Palabra text translation + TTS; Volcengine machine translation + Doubao TTS** (phase 4): own-key units; the speech units can use the same voice ids as the live interpretation.

### 4.6 No hosted Omni (decided)

- Hosted Qwen does **not** use Omni for typed text; the backend does not change (no new token, no reconciliation prices).
- Hosted Qwen works like hosted Soniox: the typed-text translation is picked from services the user can already use (items 2–5 in 3.2); speech follows case 3 or 5, Edge by default in case 5.
- Own-key Qwen may pick Omni: the client calls Qwen with the user's own key, never through our backend.

## 5. Tests

- `typedRoute`: table tests over every provider and combination, including transcription-only and one side unused.
- `TypedPath` with the fake providers: typed → marked source row → translation row → audio queued after speech; a failing typed translation leaves speech running; it closes with the leg.
- Line-up: storing the new fields, falling back to automatic, reading old line-ups.
- UI: screenshots of the five typed-text rows; the Typed text card; when the box shows.
- Real services after each phase: a few sentences each in Japanese, Chinese, English, Korean; check translation, voice, transcript and notes.

## 6. Phases

| Phase | Content | Result |
|---|---|---|
| 1 | The route (rule, line-up choices, the second path in a leg); typed-text row, crossings and icons on the diagram; the Typed text card; the box always shown, the keyboard mark. Translation from what exists (native models, in-browser, text models, Bing); speech from what exists (the leg's own, Edge, native, Soniox TTS) | Typed text with every provider (cases 1, 2, 3, 5) |
| 2 | Qwen Omni, own key only (no hosted Omni, no backend change) | Own-key Qwen typed text in the same voice (case 4) |
| 3 | `sokuji-system-speech`: macOS 26 system translation; system voices (macOS, Windows) | Offline, free system translation and voices; default typed-text voice becomes the system voice |
| 4 | Palabra text translation + TTS, Volcengine MT + Doubao TTS (same voices); OpenAI Live text input after a real test | Same voice for those providers too |

## 7. Decisions (2026-12-10)

1. Typed text in transcription-only mode: a source row only (no translation, no speech); the box stays shown.
2. Default typed-text voice in case 5: Edge; system voices replace it from phase 3.
3. Typed rows carry a keyboard mark, also in history and exports.
4. Hosted Qwen: no Omni, no backend change; it picks from the already-usable translators like Soniox (see 4.6).
