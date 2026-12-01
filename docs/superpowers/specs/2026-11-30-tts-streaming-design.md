# Local Native speech that plays while it is generated: design

**Status:** draft for the owner's review
**Task:** #sokuji:#199 (thread #sokuji:41aa7afb), repo kizuna-ai-lab/sokuji
**Branch:** `feat/native-tts-streaming`, cut from `feat/native-ggml1` at eaa6a1860 (native 1.4.0)
**Facts:** `~/.raft/agents/559dd317-4ac9-4dfe-b263-6c5cb413d39a/work/native-ggml1/streaming-facts.md` (every
code claim below is cited there with file:line)

## 1. Intent

Sokuji is a speech translator: the sooner the translated sentence starts to sound, the closer the
conversation feels to real time. Today a Local Native speech card produces the whole sentence before
any of it plays, so the wait is the full generation time: on a CPU that is often longer than the
sentence itself (Qwen3-TTS 0.6B at 0.97x real time, Ming3 0.74x, NeuTTS 0.78x). audio.cpp can hand
out audio in pieces for 20 of the 28 integrated families; Sokuji uses that for four old cards, and
for three of those it delivers nothing early. This work makes every capable card play its first
piece as soon as it can, without stutter.

## 2. Owner decisions

| Decision | Source |
|---|---|
| Do it now, as its own task, alongside batch 3 | card 0e79d6df (`now`) |
| Every card whose family streams in audio.cpp streams in Sokuji, with a pre-buffer sized from the card's measured speed so playback does not stutter | card 4291b3d8 (`all_preroll`) |
| audio.cpp stays at v0.9.6 (upgrading it is a separate task) | card 40f56c46 |
| No language or card is dropped silently; a regression is reported to the owner | standing rule (batch reports) |

## 3. Goals, non-goals, anti-goals

**Goals**
- Every family whose `model_specs/<family>.json` lists `streaming` runs in streaming mode, and its
  audio reaches the player chunk by chunk.
- Playback starts as early as it can without running dry: immediately for cards faster than real
  time on this machine, after a pre-buffer for slower ones.
- Cancelling a sentence (barge-in, stop) still stops generation at the next chunk and leaves the
  card ready for the next sentence.
- Measured evidence per family: time to first audio, stall-free start, and streaming accuracy
  against the offline grade.

**Non-goals**
- Changing how the app splits text into sentences (one sentence per synth stays).
- Karaoke/word timing during a streamed sentence (unchanged: ranges arrive at sentence end).
- Voice design, new families, an audio.cpp upgrade.

**Anti-goals** (would make it a failure even if it "streams")
- Choppy playback: a card that plays, pauses, plays.
- Worse audio than today without the owner being told: lower accuracy, clicks at chunk joins,
  a missing fade.
- A cancel that leaves a card broken for the next sentence.

## 4. Approaches considered

1. **By device speed.** Stream only where the card is faster than real time on this machine;
   slower cards stay whole-sentence. Simple, never stutters, but slow CPU cards (where the wait is
   longest) gain nothing.
2. **All on, with a pre-buffer** *(chosen by the owner)*. Every capable card streams; before
   playing, the app holds back enough audio that generation stays ahead of playback. Slow cards
   start sooner than today (by up to one sentence length); fast cards start almost at once. Needs a
   speed estimate per card and machine, which the engine already reports at load.
3. **Only fix OmniVoice.** Status quo otherwise.

## 5. Design

### 5.1 Engine: deliver every chunk (`native/src/sk_tts.cpp`, `synth_streaming`)

- **Push sessions** (audio.cpp `StreamingOutputKind::FinalResult`: the whole generation runs inside
  `start_stream` and calls a sink): install a sink with `set_stream_event_sink` before
  `start_stream`, and do not pull afterwards (voxcpm1 would replay its chunks).
- **Pull sessions** (`PullEvents`): no sink; loop on `next_stream_event`.
- In both, forward `event.audio_output` **and** every `named_audio_outputs` entry to the caller's
  `sk_audio_cb` (lfm2/lfm3 only fill `audio_output`; that is why they deliver nothing today).
- Keep today's fallback: if no chunk arrived, deliver `finish_stream()`'s audio once.
- **Cancel:** when `cb` returns false inside a push sink, throw a private exception from the sink,
  catch it in `synth_streaming`, return `SK_ERR_CANCELLED`, then clear the sink and `reset()`.
  audio.cpp's `StreamingTtsSessionBase::start_stream` already resets and rethrows on a throw.
- The sink runs on the `sk_tts_synth` caller thread under the handle mutex, where `cb` runs today.

### 5.2 Engine: which families stream (`native/src/sk_tts_request.cpp`, `FamilyInfo.streaming`)

`streaming = true` for every family/checkpoint whose spec lists the mode: moss_tts_nano, supertonic,
voxcpm1, voxcpm2, qwen3_tts, pocket_tts, irodori_tts, index_tts2, ming3_tts, m5_tts (both
checkpoints), zonos3, audio8_tts (both), lfm3_audio, kokoro_tts, dots_tts (soar, mf), vibevoice
(1.5b, 7b), plapre, lfm2_audio (en, ja), neutts.

**One exception, OmniVoice → offline** *(Alan's call, told to the owner in msg 56b73573)*: its
streaming path delivers the raw audio and skips OmniVoice's own trim, loudness scaling and fade,
which its offline path applies; and it produces one chunk per sentence, so streaming gains nothing.

Batch 3 (separate branch, `feat/native-tts-batch3`) follows the same rule for its families
(gradium_phonon, pocket_tts_small, soprano_tts, sopro_tts declare streaming): whichever branch lands
second sets their flags.

### 5.3 Engine: choose the mode at load (ABI 2 → 3)

`sk_tts_options` gains a trailing `int32_t mode` (0 = the family's default from 5.2, 1 = offline,
2 = streaming; 2 on a family without streaming is `SK_ERR_INVALID_ARGUMENT`). The struct has no size
field, so this bumps `SK_ABI_VERSION` to 3; the Node addon, the Python test binding and the tests
change in the same commit. The app always passes 0. The measurement harness uses 1 and 2 to compare
the two ways on the same card. *(Alan's call: an explicit option instead of a test-only environment
variable, so a later per-device choice needs no new mechanism.)*

### 5.4 App: pre-buffer (renderer, the TTS playback path)

The pre-buffer decides, while a sentence streams in, when playback may start so that it never runs
dry. Rules *(Alan's calls, after the builder check)*:

- **Never worse than today.** The longest it ever waits is the whole sentence, which is what every
  card does today.
- **Adaptive, not a fixed formula.** Chunks do not arrive at an even rate (Qwen3's grow from 80 ms
  to 960 ms; coalescing adds gaps), so a single `D × (1 − 1/rtf)` threshold either stalls or
  over-buffers. Before each start decision the queue estimates the remaining generation time from
  the chunks seen so far in this sentence (audio produced per second of wall time, falling back to
  the load-time `rtf` before the second chunk) and the remaining audio (estimated length minus
  audio received). Playback starts when the buffered audio covers that remaining generation time
  minus the remaining audio, plus the largest chunk seen (or expected for the family) plus the
  existing 50 ms lead.
- **Length estimate per script.** The sentence-length estimate uses a characters-per-second rate per
  writing system (CJK and kana far fewer characters per second than Latin), not today's single
  12 chars/s, which understates Chinese and Japanese sentences two to three times.
- The exact estimator, constants and safety factor are the builder's, set from the 5.6 traces.
- `rtf` caveat: with streaming on, the load-time `rtf` the app caches is measured on the streaming
  handle; that is the right figure for this purpose.
- If playback still runs dry, the existing queue behaviour applies (it waits and resumes).

### 5.5 App: clean joins

- **Resampling per stream, not per chunk.** Every card not at the output rate is resampled one
  chunk at a time with zero-padded edges today, which can click at each join (already true for
  voxcpm1). The addon gets a stateful resampler kept for the length of one sentence and flushed at
  its end.
- **Fewer, larger messages.** The first chunk goes to the renderer immediately; later chunks are
  coalesced to about 200-300 ms before crossing to the renderer (80 ms chunks would otherwise be
  about 12 messages a second). Exact size is the builder's call.

### 5.6 Measurement (`native/tests/bench/tts_bench.py`)

- New `latency` kind: for K single FLEURS sentences of 60-150 characters, record time to first
  audio, number and length of chunks, the stall-free start (the latest point playback could start
  and never run dry), and the offline wall time for the same text. Stored under `latency` in
  `results.json`, GPU (BigBlack Vulkan) and CPU.
- Streaming accuracy: the existing loopback (Soniox) on the streaming handle, en/zh/ja, n=5 per
  language on GB10 Vulkan, against the offline grade. A family whose streaming error is clearly
  worse (outside the offline result's interval) is reported to the owner with the numbers; it is
  not switched off silently, and not left on silently either.
- Seam check: the jump at each chunk join against the local signal, before and after 5.5.
- Cancel-then-resume test per push family on CPU with a fixed seed: cancel after the first chunk,
  synthesize again, require the same audio as an uncancelled run.
- **Stutter bar** *(Alan's call)*: replaying each recorded chunk trace through the 5.4 rule, a card
  passes when at least 19 of 20 sentences play with no stall, on BigBlack's CPU and GPU. The traces
  come from the `latency` runs, so the rule is tuned offline against real arrival times; one real
  app session on a CPU-slow streaming card (Qwen3-TTS 0.6B on CPU) confirms it with the recognizer
  and the translation model also running.
- Load rule as in batches 1-2 (no per-run approval): one job at a time, lowest priority, a time limit
  per cell, staggered with batch 3, never left running unattended for hours.

### 5.6a What blocks the release, and the switch back

- A family that fails cancel-then-resume is a bug to fix before the release; the fallback (let the
  generation finish, drop its audio) is acceptable if a fix is not possible.
- A family whose streaming accuracy is clearly worse, whose streaming is markedly slower than
  offline, that runs out of GPU memory when streaming, or that fails the stutter bar is listed in
  the release report with its numbers and a recommendation; the native release waits for the
  owner's ruling on those families (the owner decides the tag in any case).
- **Per-card switch:** the app catalog gets an optional per-card `streaming: false` override,
  which the app passes as `mode = 1` (offline) at load. A family the owner rules offline, or one
  found bad after release, is switched in the app catalog. (As built, streaming ledger Task 18: the
  card's GPU check then reads its family's offline-graph recording, `tts-<graph>.offline.ops`,
  which ships in the native library. A family switched after a release whose library lacks that
  recording still loads offline, but its GPU tier goes unchecked until the next native release
  adds it; the catalog test fails until it exists.)

### 5.7 Tests

- `test_tts.cpp`: a push-family streaming case (more than one chunk, cancel then resume), next to
  the existing supertonic pull case; the `moss` caps expectation flips to streaming.
- Python binding: `tts_load(..., mode=...)`; the batch rows check `caps.streaming` per 5.2.
- App: pre-buffer threshold (unit test with a fake clock: plays at once for `rtf` ≤ 1, holds until
  the threshold otherwise, plays a short sentence whole), stateful resampler (no seam on a sine split
  into chunks), coalescing (first chunk immediate).

## 6. Constraints

- audio.cpp v0.9.6, ggml 1.1.1 (the 1.4.0 pins).
- Five platforms (linux x64/arm64 Vulkan, Windows Vulkan, macOS arm64 Metal, macOS x64 CPU); CI
  `native-build` must stay green on all.
- No CPU pinned for hours (owner): measurement as in 5.6.
- Ships in the next native release together with batch 3 *(proposal; the owner decides the tag)*.
- **Branches and release order** (the same pattern as `feat/native-ggml1`): this branch carries both
  the native half and the app half. Before the release it is merged with `feat/native-tts-batch3`;
  CI runs on the merged branch; the owner tags the native release; then `package.json`
  `nativeVersion` and `scripts/native-archives.json` move to it, a real app session runs on the
  released archive, and a PR goes to `main` with the owner's go. The app half needs ABI 3, so it is
  only usable once that pin moves; the two halves land together.

## 7. Left to the builder

The pre-buffer margin and whether `rtf` updates from finished sentences; the coalescing size; test
names; how the harness stores the new fields; the order of families in the measurement.

## 8. Risks to watch (from the facts' NOT VERIFIED list)

1. Throwing from a push sink mid-generation: whether every push family is clean for the next request
   (the cancel-then-resume test covers it; fallback: let generation finish and drop its audio).
2. Streaming may differ numerically from offline (documented for ming3, qwen3, neutts): covered by
   the streaming accuracy check.
3. Streaming may be slower than offline (smaller decode windows): covered by `latency`. The
   pre-buffer measures the rate from the sentence's own chunks (5.4), and the load-time `rtf` is
   itself measured on the streaming handle, so the difference is seen rather than guessed.
4. Memory of streaming sessions on Vulkan/Metal (ming3 keeps several graph sizes): watched in the
   GPU runs.
