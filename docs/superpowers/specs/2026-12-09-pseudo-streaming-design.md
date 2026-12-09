# Live text from offline recognizers on Local Native (pseudo-streaming)

## Why

Most Local Native recognizers are offline: they transcribe an utterance only after the speaker stops (the VAD's
end mark, 1.4 s of silence by default, or the 19 s cap). On a fast device they run many times faster than real
time, yet the user waits for the whole utterance before seeing a word, and the translation starts later still.

The owner asked (2026-12-09) to re-run these recognizers on the speech heard so far while the speaker is still
talking, so they behave like a streaming recognizer, and to find out whether that works, what it costs and which
settings suit which hardware. Phase 1 answered that with an offline harness that drives the real native engine on
FLEURS speech (en/zh/ja, two 3-minute streams per language, app VAD settings) on LittleBlack (GB10, Vulkan) and
BigBlack (RTX 4070 SUPER, Vulkan; i7-14700F CPU, 12 threads):

| Pooled over models and languages | Today | Re-run every 0.5 s (GPU) |
| --- | --- | --- |
| A sentence is settled, after it is spoken | 3.7–4.1 s mean, p90 10–11 s | 0.8–1.3 s mean, p90 1.2–1.7 s |
| First tentative text, after speech starts | when the utterance ends | 0.6–0.8 s (Parakeet ~1 s) |
| First settled text, after speech starts | when the utterance ends | 1.6–1.9 s (Parakeet ~2.6 s) |
| Error rate | — | +0 to +0.8 points (1 s interval: −0.9 to +0.7) |
| Final result, after the end mark | — | +0 to 0.2 s later on GPU |
| Device busy | — | small models 7–13 %; Qwen3-ASR / Whisper turbo 35–48 % on GB10, 18–24 % on 4070S |

On CPU only Cohere Transcribe 2 Nano and SenseVoice keep up comfortably (1 s interval: busy 23 % / 30 %).
Whisper on CPU is already 55 % busy today and is not a candidate. Full results: the phase-1 report
(owner thread, 2026-12-09); harness on local branch `spike/pseudo-streaming` (`spike/`).

## Decisions already made

- Build it in the app (owner, 2026-12-09, task #291).
- Approach B: settled text shows as it settles, and each finished settled sentence is translated at once, in the
  same bubble; the last sentence of an utterance still waits for the end mark (owner's pick on 2026-12-09, over
  A "source text only" and C "also show unsettled words and translate half sentences").
- The hidden sentence segmentation setting stays hidden and Off (owner, 2026-10-01). This design does not use it.
- Not part of the current promotion; a new promotion follows when this ships (owner, 2026-12-09).

## Goals, non-goals, anti-goals

- Goal: with Local Native on the desktop app and an offline native recognizer, the source text settles while the
  speaker talks and each finished sentence's translation (and speech) starts before the utterance ends.
- Goal: no per-machine tuning by the user; the re-run interval follows what one run costs on this device.
- Non-goal: the browser engine (WASM/WebGPU local inference). It is a separate engine; later if wanted.
- Non-goal: streaming recognizers (Voxtral realtime, Nemotron streaming, Moonshine streaming). They already stream.
- Non-goal: VAD defaults, Smart Turn, the 19 s cap.
- Anti-goal: the end-of-utterance result arriving noticeably later than today. Re-runs must never queue in front
  of it.
- Anti-goal: text shown as settled changing, disappearing or appearing twice afterwards, or a sentence translated
  twice.
- Anti-goal: a failed re-run ending, degrading or visibly disturbing the session.

## Approaches considered

| | What the user sees | Cost | Verdict |
| --- | --- | --- | --- |
| A | Source text settles during speech; translation still at the end of the utterance | Smallest | Subtitles no faster |
| **B** | A + each finished sentence translated at once, same bubble | Engine + adapter | **Picked** |
| C | B + unsettled words shown, half sentences translated | Re-translation, flicker, several times the translation load | Later, if ever |

B reuses the rule the app already applies when a streaming cloud recognizer feeds a local translator: translate
only what the recognizer says is stable, one sentence at a time (`src/lib/translation/cutter.ts`).

## Scope

1. Engine: re-runs during speech, their schedule and interval, warm-up (`electron/engine/asr/`).
2. Commit rule: which words of the re-run hypotheses are settled (new pure module in the engine).
3. Wire: one `asr_init` flag; partials marked as settled text.
4. Adapter: settled partials state their stable length; finished sentences become translation jobs
   (`src/providers/local_native/adapter.ts`).
5. Settings: one switch, default On.
6. Logs.

## 1. Engine

All of it lives in the offline path of `AsrEngine` (`electron/engine/asr/engine.ts`), which already holds the open
segment between the start and end marks (`seg`, the 0.7 s pre-roll included). Streaming backends are untouched.

**Schedule.** The model has one lane: the engine's serial `transcriptions` chain, the addon's one worker thread per
model and transcribe.cpp's one call in flight. A re-run starts from `feed()` only when all of these hold:

- re-runs are enabled for this session (section 3) and the segment is open (`inSpeech`);
- nothing is running or queued on the chain (a final, or the previous re-run);
- at least Δ of audio has arrived since the end of the previous re-run's window (Δ0 for the first, see below).

The window is the whole open segment so far: pre-roll + segment start → now. The re-run goes on the same
`transcriptions` chain as finals, so an end mark's final waits for at most the one re-run already running.

**Abort.** The running re-run gets an AbortSignal. An end mark (or a cancel, or `close()`) aborts it before
queueing the final. `NativeAsrBackend.transcribe` gains an optional `{ signal }` that it passes to `model.run`; the
binding already accepts it and stops at the next decode step (an encoder pass cannot be interrupted). Phase 1
measured the final's delay without abort (+0–0.2 s on GPU); abort mostly helps decode-heavy models (Qwen3-ASR).

**Stale and failed re-runs.** A re-run's result is used only if its segment is still open and is the current one;
otherwise it is dropped unsent. A re-run that throws is logged and dropped: no `error` message, no degraded state,
and the session carries on; the final runs as today. (Phase 1 saw Qwen3-ASR fail with a repetition error, status −6,
on 2 of ~400 re-run windows.) A re-run that misses its deadline (`asrRunMs`) is handled as today: the engine is
declared stuck.

**Interval.** Δ = clamp(4 × r, 0.5 s, 2 s), where r is the wall time of the latest re-run of this utterance. One
run then takes about a quarter of the device, which leaves room for the translation and speech models that share it.
Run time grows with the window for every family except Whisper, which always encodes 30 s, so Δ grows with the
utterance by itself.

- Δ0 (first re-run of an utterance) = 0.5 s after the start mark.
- If r > 0.5 s, no more re-runs for this utterance (at Δ = 2 s it would cost more than a quarter); the final runs as
  today. The next utterance starts short again and tries again.
- `measureRtf` is not used for this: it is one cached cold run on a 3 s tone.

**Warm-up.** On GPU backends the native library compiles pipelines the first time it sees an input size bucket:
phase 1 saw one-off stalls of 0.5–1.6 s in the middle of utterances, and 8 s for the first ~20 s input on the RTX
4070 SUPER. Today's finals pay this too, on the first long utterance. At init, after `measureRtf`, a GPU-backed
model runs once on 2, 5, 10 and 19 s of quiet tone. CPU backends skip it.

## 2. Commit rule

A pure module (`electron/engine/asr/commit.ts`, no I/O, no clock), one instance per segment, created at the start
mark and dropped at the cut. Input: each re-run's hypothesis text and the audio time its window ended. Output: the
settled text so far. This is the rule phase 1 measured (LocalAgreement-3 with hold-back, settle and re-anchoring):

- **Tokens.** Text is NFKC-normalised and lower-cased for comparison; punctuation is ignored. Han, kana and Hangul
  characters are one token each; any other run of letters, digits and apostrophes is one word token. Tokenising by
  script, not by session language, keeps auto-detect and mixed-language speech working.
- **Re-anchor.** The settled text's last ≤ 6 tokens are matched against each new hypothesis (semi-global edit
  distance, at most ⌊n/3⌋ edits, ties to the position nearest to where the settled text would end if the hypothesis
  had only grown). The part of the hypothesis after the match is its "rest". With no acceptable match, the rest
  starts at min(settled token count, hypothesis token count). Never from 0: restarting duplicated text (33 % errors in
  phase 1).
- **Agreement.** Once there are 3 hypotheses, the longest common token prefix of the last 3 rests is settled,
  except the last token of the newest rest is held back: 1 word, or 2 characters when it is CJK.
- **Settle.** If the hypothesis has not changed (same tokens) over ≥ 0.6 s of audio, all of it is settled, hold-back
  included. This is what makes the end of a sentence settle during a pause (sentence settled 2.76 → 0.74 s for
  Cohere Transcribe 2 Nano in phase 1).
- **Text, not tokens.** Settled text is a string that only grows. Each time tokens are settled, the engine appends
  the newest hypothesis's original text from just after the previous settled token to the end of the last newly
  settled token, with the punctuation and spaces in between. So a sentence mark becomes part of the settled text
  when the next word settles (or at settle), and casing and punctuation are the model's. A settled string is never
  rewritten, even if a later hypothesis spells that part differently.
- **Final.** The final run is unchanged. Its text, sent as the `result`, is the settled text followed by the final
  hypothesis's rest after re-anchoring (joined with a space when both sides are space-delimited words). It therefore
  starts with the settled text character for character, which section 4 relies on. Phase 1 measured exactly this
  output: +0–0.8 error points against today.

## 3. Wire

- `asr_init` gains `partials: boolean`. The renderer sends the switch (section 5) for offline models; the engine
  ignores it for streaming backends. Absent = false (an older renderer).
- The engine sends `{ type: 'partial', text, settled: true }` whenever the settled text grows; `text` is the whole
  settled text of the utterance (the existing partial convention: cumulative, never a delta). Nothing is sent when it
  did not grow. Streaming models keep sending `partial` without `settled`.
- `NativeAsrClient` → `NativeAsrLike.onPartialResult(text, settled?)`.

## 4. Adapter

In `NativeSession` (`src/providers/local_native/adapter.ts`), for a partial with `settled`:

- **Shown with its stable length.** `show(text, { pieces: [], stableLen: text.length })`. This is also all a
  translation unit beside Local Native needs when Local Native only transcribes (`transcribesAlone`): that unit's
  `jobTranslator` cuts stable sentences with the shared cutter already, so free combinations get early translation
  with no change there.
- **Translated a sentence at a time.** When this session translates (`config.translation`) and no `SentenceCut` is
  active, the open utterance keeps a shared cutter (`createSourceCutter()`). Each settled partial is fed to it as
  `{ text, stableLen: text.length, closed: false }`; each stretch it yields is enqueued as a job
  `{ text, origin: utterance.origin, fill: false }`. The cutter yields a sentence only once a settled letter follows
  its end, so the last sentence waits for the final.
- **The final.** It is fed as `{ text, stableLen: text.length, closed: true }` and only the stretch it yields (the
  rest) is enqueued, instead of the whole text as today. If the cutter yielded nothing before, this is exactly
  today's single job. The final's `heard` timing is unchanged.
- **Same bubble.** Every job carries the utterance's origin; the projection groups segments by stated origin
  (`src/lib/projection/project.ts`), so the utterance's translations stack in one bubble, in order. Jobs stay
  serial; each is translated and spoken as today.
- **`SentenceCut` wins.** If sentence segmentation is ever on again (`jobSentences`), partials go to `SentenceCut`
  as today and no cutter is made.
- **Errors.** An ASR `onError` (a failed final) abandons the utterance as today and drops its cutter. Jobs already
  enqueued for its earlier sentences still run.

What changes for the user's ears: with translation and speech on, a long utterance is spoken sentence by sentence
while the speaker continues, instead of all at once after they stop.

## 5. Settings

- `LocalNativeSettings` gains `liveText: boolean`, default `true`, normalised like the other fields
  (`src/providers/local_native/settings.ts`).
- One switch in the recognition stage of `NativeModelManagementSection`, beside the compute-device control,
  disabled while a session runs (like the device control). Label (en): "Show text while speaking"; help: "Re-runs
  the recognizer during speech so text and translations appear sooner. Uses more GPU or CPU." All UI locales.
- Shown only for offline models; streaming models stream anyway.
- No interval setting: the interval is automatic (section 1).

## 6. Logs

Per utterance, the engine adds a `rerun` object to the `result` message (re-runs, interval range used, re-run
p50/max ms, aborted and failed re-runs, and whether re-runs stopped because a run took over 0.5 s), and the adapter
copies it into the existing `local.native.asr.end` frame. A user's log then shows whether it was on and what it cost.

## Testing

- `commit.ts` unit tests, cases taken from phase-1 logs: growth; rewrite inside the window (re-anchor); no anchor
  (growth assumption, no duplication); CJK 2-character hold-back; settle on a pause; number format flipping
  mid-sentence ("eleven hundred" → "1100"); a cap-cut fragment at the start; punctuation appended with the following
  word; the final starts with the settled text exactly.
- Engine tests with a fake backend and `engineSeams.now`: no re-run while a final is queued; an end mark aborts the
  running re-run and the final follows; a stale re-run result is not sent; Δ follows run time and stops above 0.5 s;
  a throwing re-run sends nothing and the final still runs; `partials: false` behaves exactly as today; warm-up runs
  on GPU plans only.
- Adapter tests: settled partials state `stableLen`; finished sentences become jobs with the utterance's origin;
  the final enqueues only the rest; nothing is translated twice; `SentenceCut` precedence; `transcribesAlone` emits
  stable lengths and enqueues nothing.
- Manual: the phase-1 harness can replay its streams through the real engine path; and one live session per
  machine class (GB10 Vulkan, 4070S CUDA/Vulkan, CPU only, Mac M4 via Sophie) reading the log numbers in section 6.

## Calls made in this design (not yet confirmed by the owner)

- Default On, one switch, no interval control.
- Δ = clamp(4 × r, 0.5, 2 s); re-runs stop for the utterance above r = 0.5 s.
- Commit rule parameters as measured: 3 agreeing runs, hold-back 1 word / 2 CJK characters, settle 0.6 s, anchor 6
  tokens.
- Warm-up at 2/5/10/19 s on GPU backends only.
- Each sentence is translated on its own, with no previous sentences as context: the local translator takes no
  context today, here or in free combinations.
- Early sentences carry no timing (`heard.pieces` stays empty until the final), so auto speed takes its lag samples
  from finals only.
- Whisper turbo gives zh with no punctuation (phase 1): there B finds no sentence end and behaves like A
  (translation at the end of the utterance). No punctuation model is added.

## Open questions

- For the owner: B shows only settled text, so the first words appear 1.6–1.9 s after speech starts (0.5 s
  interval), not the 0.6–0.8 s phase 1 reported for tentative text. Showing the unsettled tail greyed in the source
  (never translated) would bring that back, at the cost of words that change.
