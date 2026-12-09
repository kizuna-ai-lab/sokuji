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
(owner thread, 2026-12-09). The harness is throwaway and uncommitted: `spike/` in the local worktree
`.claude/worktrees/pseudo-stream` on LittleBlack, with its logs (`spike/logs`, `spike/logs-bigblack`).

Phase 1 ran a fixed interval, started the first re-run 0.6 s after speech onset, used a 0.8 s pad, and tokenised by
session language. The app's first re-run time, its 0.7 s pre-roll, the automatic interval and the tokenising by
script (section 2) differ slightly from that; the replay test in Testing checks them against the phase-1 numbers.

## Decisions already made

- Build it in the app (owner, 2026-12-09, task #291).
- Approach B: settled text shows as it settles, and each finished settled sentence is translated at once, in the
  same bubble; the last sentence of an utterance still waits for the end mark (owner's pick on 2026-12-09, over
  A "source text only" and C "also show unsettled words and translate half sentences").
- The hidden sentence segmentation setting stays hidden and Off (owner, 2026-10-01). This design does not use it.
- The words not yet settled are shown too, greyed, after the settled text in the source, and are never translated
  (owner's pick on 2026-12-09, over showing settled text only). This takes C's display half without its translation
  half: the first words come back to 0.6–0.8 s after speech starts, instead of 1.6–1.9 s for settled text alone.
- Not part of the current promotion; a new promotion follows when this ships (owner, 2026-12-09).

## Goals, non-goals, anti-goals

- Goal: with Local Native on the desktop app and an offline native recognizer, the source text appears and settles
  while the speaker talks, and each finished sentence's translation (and speech) starts before the utterance ends.
- Goal: no per-machine tuning by the user; the re-run interval follows what one run costs on this device.
- Non-goal: the browser engine (WASM/WebGPU local inference). It is a separate engine; later if wanted.
- Non-goal: streaming recognizers (Voxtral realtime, Nemotron streaming, Moonshine streaming). They already stream.
- Non-goal: VAD defaults, Smart Turn, the 19 s cap.
- Anti-goal: the end-of-utterance result arriving noticeably later than today. Re-runs must never queue in front
  of it.
- Anti-goal: settled (not greyed) text changing, disappearing or appearing twice afterwards; a sentence translated
  twice; a greyed word ever being translated or spoken.
- Anti-goal: a failed re-run ending, degrading or visibly disturbing the session.

## Approaches considered

| | What the user sees | Cost | Verdict |
| --- | --- | --- | --- |
| A | Source text settles during speech; translation still at the end of the utterance | Smallest | Subtitles no faster |
| **B** | A + each finished sentence translated at once, same bubble; unsettled words shown greyed, untranslated | Engine + adapter + view style | **Picked** |
| C | B + unsettled words shown, half sentences translated | Re-translation, flicker, several times the translation load | Later, if ever |

B reuses the rule the app already applies when a streaming cloud recognizer feeds a local translator: translate
only what the recognizer says is stable, one sentence at a time (`src/lib/translation/cutter.ts`).

## Scope

1. Engine: re-runs during speech, their schedule and interval, warm-up (`electron/engine/asr/`).
2. Commit rule: which words of the re-run hypotheses are settled (new pure module in the engine).
3. Wire and turn detector: one `asr_init` flag; partials marked as settled text, with timing; a new `confirm` mark
   from the shared turn detector (`src/lib/local-inference/workers/_shared/turn-detector-core.ts`, `marks-relay.ts`).
4. Adapter: settled partials state their stable length and time; finished sentences become translation jobs; a
   cancelled press takes back what it showed (`src/providers/local_native/adapter.ts`).
5. View: the greyed tail on every live surface (`src/lib/projection/`, conversation bubbles, subtitle bands, the
   LAN caption viewer).
6. Settings: one switch, default On.
7. Logs.

## 1. Engine

All of it lives in the offline path of `AsrEngine` (`electron/engine/asr/engine.ts`), which already holds the open
segment between the start and end marks (`seg`, the 0.7 s pre-roll included). Streaming backends are untouched.

**Schedule.** The model has one lane: the engine's serial `transcriptions` chain, the addon's one worker thread per
model and transcribe.cpp's one call in flight. A re-run starts from `feed()` only when all of these hold:

- re-runs are enabled for this session (section 3) and the segment is open (`inSpeech`);
- re-runs have not been turned off for this session (see Interval);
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
  today. The next utterance starts short again and tries again. When the first re-run (the shortest window) of three
  utterances in a row took over 0.5 s, re-runs stay off for the rest of the session, so a model that is too slow on
  this device (Whisper on CPU) costs three wasted runs per session, not one per utterance; one slow outlier does not
  turn live text off. A fast first re-run resets the count; an utterance that ends before any re-run finished leaves
  it unchanged.
- `measureRtf` is not used for this: it is one cached cold run on a 3 s tone, and on a GPU's first-ever run it
  includes pipeline compilation (Cohere Transcribe 2 Nano: 5.0 s for the 3 s tone, so a cached RTF of 1.7).

**Warm-up.** On GPU backends the native library compiles pipelines the first time it sees a new input size; the
GPU driver keeps them in its on-disk shader cache, so this is paid once per machine and driver, not per session.
Measured on LittleBlack (GB10, Vulkan) with an empty driver cache: Cohere Transcribe 2 Nano spent ~14 s compiling
spread over its first runs (5.0 s, 2.6 s, 4.4 s, 2.0 s instead of 20–50 ms), Qwen3-ASR 0.6B ~4 s (1.4 s, 2.3 s, and
0.3 s at an odd 1.3 s length). A second process with the same cache, or a reload in the same process, ran at normal
speed from the first call. Phase 1 saw the same as one-off 0.5–1.6 s stalls mid-utterance, and 8 s on the RTX 4070
SUPER's first ~20 s input. Without warm-up, the first sessions on a new machine stall finals and re-runs at random.

So at init, after `measureRtf` and before `ready`, a GPU-backed model runs once on quiet tone at 1, 2, 3, 5, 7, 10, 13
and 19 s (Whisper: once; it always encodes 30 s). Before `ready`, so no final can queue behind it. It runs whether or
not the switch is on, because finals benefit too. Cost with a warm driver cache: the sum of those runs, ~0.2 s for
Cohere Transcribe 2 Nano and ~0.5 s for Qwen3-ASR on GB10, added to each session start. On a first-ever start it
moves the 4–14 s of compiling into the model-loading wait, where the user already expects to wait. CPU backends skip
it. Decode-side shapes still compile lazily the first time (phase 1 saw a stall at a 3.6 s window after a 20 s
warm-up); the driver cache makes those one-off too.

**Timing.** Each partial carries the timing of the run that produced it, as a final does today (`durationMs` of
its window, `recognitionTimeMs`), so the adapter can place its text in time the way it places a final (section 4).

## 2. Commit rule

A pure module (`electron/engine/asr/commit.ts`, no I/O, no clock), one instance per segment, created at the start
mark and dropped at the cut. Input: each re-run's hypothesis text and the audio time its window ended. Output: the
settled text so far, and the tentative text after it. This is the rule phase 1 measured (LocalAgreement-3 with
hold-back, settle and re-anchoring):

- **Tokens.** Text is NFKC-normalised and lower-cased for comparison; punctuation is ignored. Han, kana and Hangul
  characters are one token each; any other run of letters, digits and apostrophes is one word token. This is new:
  phase 1 split by the session language (every letter and digit one token for zh/ja). Splitting by script keeps
  auto-detect and mixed-language speech working; the replay test checks it costs nothing.
- **Re-anchor.** The settled text's last ≤ 6 tokens are matched against each new hypothesis (semi-global edit
  distance, at most ⌊n/3⌋ edits, ties to the position nearest to where the settled text would end if the hypothesis
  had only grown). The part of the hypothesis after the match is its "rest". With no acceptable match, the rest
  starts at min(settled token count, hypothesis token count). Never from 0: restarting duplicated text (33 % errors in
  phase 1).
- **Agreement.** Nothing settles before there are 3 hypotheses. Then the longest common token prefix of the last 3
  rests is settled, except that the newest rest's last token is held back: 1 word, or 2 characters when it is CJK.
- **Settle.** If the hypothesis has not changed (same tokens) over ≥ 0.6 s of audio, the hold-back is lifted: the
  whole common prefix of the last 3 rests settles. Text never settles on fewer than 3 agreeing runs, whatever the
  interval. This is what makes the end of a sentence settle during a pause (sentence settled 2.76 → 0.74 s for
  Cohere Transcribe 2 Nano in phase 1).
- **Text, not tokens.** Settled text is a string that only grows. Each time tokens are settled, the engine appends
  the newest hypothesis's original text from just after the previous settled token to the end of the last newly
  settled token, with the punctuation and spaces in between. So a sentence mark becomes part of the settled text
  when the next word settles (or at settle), and casing and punctuation are the model's. A settled string is never
  rewritten, even if a later hypothesis spells that part differently.
- **Tentative.** The newest hypothesis's original text after the settled part (from just after the newest rest's
  last settled token, or from the re-anchored rest when nothing new settled). It may change completely at the next
  run. Settled + tentative is what the user sees.
- **Final.** The final run is unchanged. Its text, sent as the `result`, is the settled text followed by the final
  hypothesis's rest after re-anchoring (joined with a space when both sides are space-delimited words). It therefore
  starts with the settled text character for character, which section 4 relies on. This is the output phase 1
  scored: +0–0.8 error points against today.
- **Withheld until the segment counts.** The engine sends nothing for a segment, settled or tentative, until the
  client confirms that the segment counts (section 3). Settling goes on meanwhile; the confirmation sends the latest
  state at once. With continuous speech `confirm` comes ~0.4 s after the start mark, before the first re-run (0.5 s),
  so it does not delay the first words.

## 3. Wire

- `asr_init` gains `partials: boolean`. The renderer sends the switch (section 6) for offline models; the engine
  ignores it for streaming backends. Absent = false (an older renderer).
- After each re-run whose output changed, the engine sends `{ type: 'partial', text, stableLen, durationMs,
  recognitionTimeMs }`: `text` is settled + tentative, the whole utterance so far (the existing partial convention:
  cumulative, never a delta); `stableLen` is the settled part's length; the two times are the run's, for timing.
  Streaming models keep sending `partial` without `stableLen`.
- `NativeAsrClient` → `NativeAsrLike.onPartialResult(text, extra?)`, `extra` = `{ stableLen, durationMs,
  recognitionTimeMs }` when present.
- **A new mark, `confirm`.** Today a segment the VAD opens can still be dropped with a `cancel`: a misfire (under
  0.4 s of speech, found out only after the 1.4 s of silence), a Smart Turn drop, a continuation after the cap where
  nothing more is heard, a cancelled push-to-talk press. Today nothing was shown for those, and that must stay so:
  2–3 re-runs fit in such a segment, and a run on noise can produce a hallucination ("Thank you."). The turn
  detector sends `confirm` once per segment, the first moment the segment would count if it ended now: the VAD
  processor's speech frames reach `minSpeech` (0.4 s), or, for a continuation, it has been `heard`. Under manual turns
  `confirm` follows `start` at once. It travels like the other marks (audio and marks in order through the relay,
  `vad_mark` to the engine).

## 4. Adapter

In `NativeSession` (`src/providers/local_native/adapter.ts`), for a partial with `stableLen`:

- **Shown with its stable length and its time.** `show(text, heard)` with `heard.stableLen` from the partial and
  `heard.pieces` placed the way `heardSpan` places a final, over the whole text: the run's window ended when its
  recognition began (`now − recognitionTimeMs`) and started `durationMs` before. The segment's text past `stableLen`
  is the greyed tail (section 5). History cuts each settled sentence when the
  stable length covers it and keeps its times from then on (`src/lib/history/capture/cut.ts`), so without pieces
  every early sentence would be stored as estimated ("~", replayed from too early) where today's finals give real
  times. Auto speed gets its lag samples from these too. This is also all a
  translation unit beside Local Native needs when Local Native only transcribes (`transcribesAlone`): that unit's
  `jobTranslator` cuts stable sentences with the shared cutter already, so free combinations get early translation
  with no change there.
- **Translated a sentence at a time.** When this session translates (`config.translation`) and no `SentenceCut` is
  active, the open utterance keeps a shared cutter (`createSourceCutter()`). Each partial is fed to it as
  `{ text, stableLen, closed: false }`; the cutter reads only the stable part, so tentative words are never
  translated. Each stretch it yields is enqueued as a job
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
- **Errors.** An ASR `onError` (a failed final) for an utterance shown live keeps only what settled: the segment
  closes with the settled prefix (its heard times kept), the live cutter is fed that prefix as closed so its last
  settled sentence is still translated, and the tentative tail is dropped. If nothing settled, the segment is taken
  back as for a cancel. An utterance never shown live is abandoned as today. Jobs already enqueued for its earlier
  sentences still run.
- **Cancel after something was shown.** Because of `confirm`, this can only be a cancelled push-to-talk press (or a
  confirmed segment the detector later drops, if any). The adapter already sees the mark (`turns.onMark`). It then
  takes back what the press showed: the source segment is emptied and closed, the utterance's jobs still waiting are
  dropped, and its cutter goes; a job already translating finishes and stays, as a sentence already spoken cannot be
  unsaid. If an emptied segment still leaves a row in the conversation or History, the builder adds what removes it.

What changes for the user's ears: with translation and speech on, a long utterance is spoken sentence by sentence
while the speaker continues, instead of all at once after they stop.

## 5. View: the greyed tail

Today no live surface tells settled text from changing text: Soniox's non-final words already show in the normal
style, and the LAN caption viewer greys a whole open segment. Every live surface reads the same projected rows
(`createConversationView` → `Entry[]` of `Row`s, `src/lib/view/conversationView.ts`); none reads `Segment.heard`.

- **One new row field.** `cutSegment` (`src/lib/projection/cut.ts`) sets `Row.stableEnd` = the segment's
  `heard.stableLen` clamped to the row's `[start, end]`, only while the segment is open and states a stable length.
  Absent otherwise: a closed segment, and a provider that states no stable length, look exactly as today. `sameRow`
  (`project.ts`) compares it, so a change of the stable length alone re-renders.
- **One style.** Text of an open source row past `stableEnd` gets a muted colour (a theme token, readable in light
  and dark), nothing else: no italics, no cursor, no motion. The settled text before it keeps today's style.
- **Conversation bubbles** (`ConversationList` `RowBubble`; face-to-face, compact and the expanded subtitle mode use
  the same component): split the displayed text at `stableEnd − row.start`, after the lead trim karaoke already
  computes.
- **Subtitle bands** (in-app takeover and the extension overlay): `buildBands` carries the stable end on `BandPiece`,
  shifted with `start` when rows are joined and trimmed; `Stretch` splits at it as it already splits for karaoke. The
  overlay window receives `Entry[]` as plain data (`subtitle:entries`), so the field rides along.
- **LAN caption viewer**: `ViewerRow` gains the row's stable end (clamped per row, as the viewer merges rows by key);
  `CaptionList` greys only the part past it, instead of the whole non-final row. With no stable end the viewer keeps
  today's whole-row grey.
- Translation rows and History are untouched: translation segments are said whole, and History stores only settled
  sentences.

This applies to every provider that states a stable length, so Soniox's changing words turn grey too. That is the same
meaning, shown the same way.

## 6. Settings

- `LocalNativeSettings` gains `liveText: boolean`, default `true`, normalised like the other fields
  (`src/providers/local_native/settings.ts`).
- One switch in the recognition stage of `NativeModelManagementSection`, beside the compute-device control,
  disabled while a session runs (like the device control). Label (en): "Show text while speaking"; help: "Re-runs
  the recognizer during speech so text and translations appear sooner. Uses more GPU or CPU." All UI locales.
- Shown only for offline models; streaming models stream anyway.
- No interval setting: the interval is automatic (section 1).

## 7. Logs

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
  a throwing re-run sends nothing and the final still runs; three too-slow first re-runs in a row turn re-runs off for
  the session; `partials: false` starts no re-runs; warm-up runs on GPU plans only, before `ready`.
- Commit module: the tentative text is the newest hypothesis after the settled part; settled + tentative never
  repeats a settled word.
- Adapter tests: partials state `stableLen`; tentative words never reach a job; finished sentences become jobs with
  the utterance's origin; the final enqueues only the rest; nothing is translated twice; `SentenceCut` precedence; `transcribesAlone` emits
  stable lengths and enqueues nothing.
- View: `cutSegment` sets `stableEnd` only on open rows with a stable length, clamped per row; `sameRow` sees a
  stable-length-only change; bubble, band and viewer split at it; rows without it render exactly as today.
- Turn detector: `confirm` comes once per segment at the `minSpeech` crossing, never for a misfire, a dropped
  continuation or a Smart Turn drop, and right after `start` under manual turns; the relay keeps it in order.
- Engine: nothing (settled or tentative) is sent before `confirm`; a cancelled segment sends nothing.
- Adapter: partials carry pieces (History stores early sentences with given times); a cancelled press empties
  its segment and drops its waiting jobs.
- Replay (before calling it done): port the phase-1 harness's streams to the app's engine path (commit module, real
  scheduler, automatic interval, script tokenising) and compare with phase 1 on LittleBlack: error within 0.3 points
  of the phase-1 Δ0.5/Δ1 rows, sentence-settled and final-delay no worse.
- Manual: one live session per machine class (GB10 Vulkan, 4070S, CPU only, Mac M4 via Sophie), reading the log
  numbers in section 7; and one first-ever start with an empty driver shader cache, to see the warm-up wait.

## Calls made in this design (not yet confirmed by the owner)

- Default On, one switch, no interval control.
- Δ = clamp(4 × r, 0.5, 2 s); re-runs stop for the utterance above r = 0.5 s.
- Commit rule parameters as measured: 3 agreeing runs, hold-back 1 word / 2 CJK characters, settle 0.6 s, anchor 6
  tokens.
- Warm-up on GPU backends at every start, switch on or off, before `ready` (~0.2–0.5 s with a warm driver cache).
- Re-runs off for the session when the first re-runs of three utterances in a row take over 0.5 s.
- Live text waits for a new `confirm` mark from the turn detector; a cancelled push-to-talk press takes back what
  it showed, except a translation already under way.
- Settled sentences carry times estimated like a final's, so History and auto speed keep real times.
- Tokenising by script instead of by session language.
- The grey tail is one muted colour and applies to every provider that states a stable length (Soniox included); the
  LAN viewer greys only the changing part instead of the whole open row.
- Each sentence is translated on its own, with no previous sentences as context: the local translator takes no
  context today, here or in free combinations.
- Whisper turbo gives zh with no punctuation (phase 1): there B finds no sentence end and behaves like A
  (translation at the end of the utterance). No punctuation model is added.

## Open questions

None for the owner.
