> Superseded in part: the on/off switch, `MAX_CATCH_UP` as a fixed cap, and the `catchUp` code names are replaced by the unified-speed design (the code now says `speed`; Task 0 of that plan lists the renames).

# Playback catch-up: design

**Status:** revised after the owner's decisions of 2026-12-05 (01:23-02:14Z)
**Branch:** `feat/playback-catch-up`, from main `aae18dc78` (plus the measurement-probe commits 3309e21a3, fbca9f2ec,
1853560a2)
**Inputs:** the approved research report, the code survey, the external research, the provider speed details, the
round-1 and round-2 measurements, the round-3 speed-capability probe (`api-speed-capabilities.md`) and the owner-facing
review page (kept outside the repository).
Code references below are `file:line` at `aae18dc78`, re-read for this spec.

## 1. Intent

The translated voice must not finish far behind the person it translates, and it must still sound natural. Today
every provider's translated audio is played back to back at 1× with all its silence (`src/lib/audio/clipQueue.ts:76-94`):
nothing trims, nothing speeds up, nothing measures how far behind the voice is. When the translation is wordier than
the source (en→ja, zh→ja, zh→en) or a meeting runs for an hour, the lag only grows.

This work adds one provider-agnostic stage in front of each voice's clip queue that (1) cuts over-long silence and
(2) speeds speech up continuously, pitch preserved, while the voice has more than 2 s queued. Soniox, whose audio
arrives late rather than queued, also gets a faster engine speed per stream. Every path shares one cap, 1.5×.

**Evidence.** Round 1 (short utterances with pauses) built almost no backlog. Round 2 (2.5 min of continuous speech)
does: Qwen, Soniox, Palabra and Doubao queue 19-30 s of unplayed audio on ja→en and 48-101 s on en→ja, where the
Japanese output arrives at 1.24-1.66× real time. Simulating trimming plus the §6.1 law (k 0.5, cap 1.5, slew 0.5/s as simulated then; at the chosen 0.03/s en→ja Qwen is about 20.0 s, Palabra 9.3, Doubao 6.3, ja→en Qwen 6.3, Palabra 7.1) on round 2 cuts
the end lag on en→ja for Qwen 103.7 → 18.7 s, Palabra (client-stretched, auto-tempo off) 81.2 → 8.9 s, Doubao
54.8 → 6.0 s, and on ja→en for Qwen 31.8 → 5.9 s, Palabra 28.0 → 7.2 s (Soniox ja→en 22.7 → 6.3 s at the earlier
1.35 cap). Trimming alone saves 0-17 s.

Soniox en→ja is limited by arrival, not by the queue: its TTS is paced at about 1.25-1.3× real time, so client
catch-up alone stays at 52.4 s (round 2) and 49.4 s (round 3). Round 3's A/B on one 152.7 s source: engine speed 1.3
for the whole run with the client capped so the total stays at most 1.5 gives about 21 s; the dynamic engine factor of
§6.5 starts later, so expect a little more. OpenAI Realtime gains nothing from either lever (146.6 s vs 143.5 s):
on continuous speech its turn never closes and it answers once after the source ends. OpenAI Live, OpenAI Translate
and Gemini deliver at about real time, so they build no playback backlog to act on.

## 2. Owner decisions (binding)

| Decision | Source |
|---|---|
| Target backlog 2 s. One global maximum catch-up speed, 1.5×, defined once and read by every path (client stretch, Soniox engine factor, Palabra `max_tempo`, the hint's upper bound); not per provider. Beyond it keep lagging; never drop a sentence | owner decision; plan brief "Decided" |
| On by default; the user can turn it off. One switch covers trimming, speed-up, the Soniox engine factor and Palabra's server tempo; off is exactly today's playback | plan brief; owner decision; implementation choice |
| The user's own speed u stays the base; the cap applies to the catch-up part, not to u | owner decision on how the user's speed composes with the cap |
| Continuous speed changes: one streaming stretcher per voice, target rate recomputed every 10 ms block; the speed may change anywhere, mid-word included | owner decision (after the step vs glide samples) |
| Smooth speed: the applied rate moves by at most 0.03 per second (1.0 → 1.5 in about 17 s), so it does not swing with each arriving sentence. 0.03 is the owner's choice; replay may fine-tune it, only toward equal-or-smoother and only with replay numbers and a listening check, and any change goes to the owner | owner decision (after the smoothing comparison) |
| No prompt-based pacing for any provider (for example asking a Gemini model to speak faster): prompts are not controllable | owner decision |
| A bounded per-sentence hint for providers with source timing: translation much longer than its source → speed up within [1.0, 1.5], never slower | owner decision |
| Local Native states source timing: one heard piece per final; its History sentence times change from estimated to given | owner decision |
| Soniox feed-forward is in: each new stream's speed carries an engine factor from the leg's lag, and the client stretches only the rest, so engine × client ≤ 1.5 | measured |
| No feed-forward for OpenAI Realtime (no gain; turn detection dominates), Edge, or the local engines (client-side only) | round 3; owner decision |
| Palabra: `auto_tempo` follows the global switch, `min_tempo` 1.0, `max_tempo` 1.5; its own "Adaptive Speech Speed" switch goes. Measure first: if the server drops speech, do not use server tempo and stretch Palabra on the client like the others. Measure `desired_queue_level_ms` 5000 vs 8000 in the same step | owner decision; owner rule "never drop" |
| Per-provider speed settings (Soniox, Edge, local sliders) stay as they are; removing them is a later task | owner decision |
| No user-visible "falling behind" notice in this work. Qwen and Doubao `speech_rate` are not used. OpenAI Realtime's turn detection is a possible follow-up task | implementation choices, told to the owner |
| Phases, in order: trimming → speed-up (with the hint and the Soniox engine factor) → Palabra → telemetry → two small fixes | FINAL scope, as amended |
| Measurements tune the constants; they do not decide whether the feature ships | FINAL scope |

## 3. Goals and non-goals

**Goals**
- Every provider's translated speech loses silence beyond the caps in §5.
- While a voice's backlog exceeds 2 s, its speech plays faster, up to 1.5× in total, pitch preserved, with no audible
  speed steps; it returns to 1× as the backlog falls.
- Soniox streams open faster when the leg lags, within the same total cap.
- Nothing is dropped; replay, karaoke, the echo detector and the agent-text feed keep working.
- Per voice backlog, and lag where the source timing allows it, in the session log and one PostHog event.

**Non-goals**
- Engine-side speed other than Soniox's: Edge `rate`, OpenAI Realtime `audio.output.speed` (round 3: no gain), the
  local engines' speed, Qwen `speech_rate` and Doubao `speech_rate` (both fixed per session, round 3).
- Removing or merging the per-provider speed settings (later task). Making the cap a user setting (later, maybe).
- Dropping or skipping audio; a user-visible "falling behind" notice.
- Prompt-based pacing for any provider, Gemini included (owner decision: not controllable). Gemini, OpenAI Live
  and OpenAI Translate get the playback stage only.
- OpenAI Realtime turn detection on continuous speech (§14; possible follow-up task).
- Shortening translations at the source (isochrony-aware translation).
- Any change to replay: L1 keeps the original pcm (`src/lib/session/run.ts:745` applies the event before
  `:757-759` plays it) and replay plays it at 1× through its own queue (`src/lib/audio/playback.ts:226-241`).

## 4. Where it lives

**Decision: a `CatchUpStage` inside `createPlayback`, between `audio()` and the per-voice `ClipQueue`**
(`src/lib/audio/playback.ts:180-193`). The stage receives each clip with its key, trims it, and either enqueues it at
once or passes it through the voice's streaming stretcher in a worker, then enqueues the result under the clip's own key.

Why there:
- It is the single funnel for every provider's speech (`AdapterEvents.audio`, `src/lib/contract/adapter.ts:148`, via
  `run.ts:757-759`), and it is after L1, so the kept pcm stays original.
- The queue computes end and position from the pcm it is given (`clipQueue.ts:85`, `:110-114`), so karaoke
  (`src/lib/view/karaoke.ts:62` maps `t / ms` proportionally), the voice-idle signal and the queue's timing all see
  the processed clip with no scheduler change.
- The echo reference is the tap after the buffer sources (`src/lib/audio/graph.ts:190-196`), so it hears exactly
  what was played.
- Not inside `ClipQueue`: the queue is a synchronous scheduler with no notion of rate or providers, and a clip is
  whole when it is enqueued (`clipQueue.ts:1-8`). The stage keeps that contract (§6.2). The queue gains only `ahead()`
  (seconds scheduled beyond now) and a return value from `enqueue` (the scheduled end).

The stage is per voice (the queue that plays the clip): in face-to-face a clip can play on the other leg's queue
(`playback.ts:184-190`), and backlog is a property of the queue.

**Facts per clip.** The runner adds optional facts to `PlaybackPort.audio` (`src/lib/session/ports.ts:26`):
`{ hint?: number; engine?: number; serverPaced?: boolean }`. `hint` comes from §6.4, `engine` (the speed factor
Soniox already applied) from §6.5, `serverPaced` from §6.6 (only if Palabra keeps server tempo). The stage itself knows
nothing about providers.

**Off means today.** With the setting off, or with no catch-up options given to `createPlayback` (every existing
test), clips go straight to the queue as now, and no engine factor or server tempo is asked for.

## 5. Silence trimming (phase 1)

Applied to every provider's clips, Palabra included, before any speed-up.

- **Silent frame:** 10 ms frames, RMS below 0.01 of full scale (−40 dBFS). The round-1 analysis used the same rule.
- **Caps** on each silent run of the voice's stream, taken in the order the clips play:
  - leading run of a clip that arrives while the voice is idle (queue empty, stage empty): at most 150 ms;
  - run at the end of a clip: at most 150 ms, so a sentence's tail never delays the next sentence by more;
  - any other run, inside a clip or continuing across a clip boundary: at most 350 ms in total, so a pause split over
    several chunks is capped as one pause (the next clip's leading run keeps 350 ms minus what the previous clip's
    tail kept). Between two whole-sentence clips this leaves at most 350 ms.
- **Cuts** remove whole silent frames from the middle of the run (its edges stay, so onsets and decays are kept) and
  join with a 5 ms linear crossfade; a cut at the very start of a clip gets a 5 ms fade-in. Voiced frames are never
  touched.
- **Chunked audio** (S2S deltas, Soniox chunks, Local Native streamed chunks) needs no special case: the trimmer is
  stateful per voice and causal, so it caps a run that spans many chunks and never waits for "the end of the
  sentence". A chunk that is all silence beyond the cap is dropped (it keeps its index; the queue ignores an empty
  pcm, `clipQueue.ts:77`).
- **Existing server-side trimming** stays and composes: Soniox `reduce_silence` (always sent,
  `src/lib/soniox/ttsCatalog.ts:49-59`), OpenAI Live/Translate floor and heartbeat frames that are never played,
  Doubao's empty clips. Round 1 saw trimming remove 0-2.4 s per 88 s run, and 13.3 s on Doubao AST 2.0, whose
  sentence clips carry silence.

Constants (`EDGE_KEEP_MS = 150`, `PAUSE_KEEP_MS = 350`, `SILENCE_RMS = 0.01`, `FRAME_MS = 10`, `FADE_MS = 5`) are
named and exported; round-2 data and a listening check tune them.

## 6. Speed-up (phase 2)

### 6.1 Control law

- **One place.** `TARGET_BACKLOG_S = 2` and `MAX_CATCH_UP = 1.5` live in `src/lib/audio/catchUp/constants.ts`; the
  client stretch, the hint, the Soniox engine factor and Palabra's `max_tempo` all read them.
- **Backlog B**, per voice: the queue's scheduled audio beyond now (`ClipQueue.ahead()`, from its private `tail`,
  `clipQueue.ts:61`) plus the output the stretcher has produced that the queue has not received yet, plus the output
  earlier in the same batch. It is evaluated for every 10 ms output block, so it is the wait the block will have.
- **Catch-up factor** `c(B) = clamp(1 + k·(B − 2 s), 1, 1.5)` with `k = 0.5 /s`: 1.1× at 2.2 s, 1.5× from 3 s.
- **Target rate of a block** `t = clamp(max(c(B), hint ÷ e), 1, 1.5 ÷ e)`, where `e` is the engine factor the clip
  already carries (1 except Soniox, §6.5) and `hint` the clip's ref hint (§6.4).
- **Applied rate** moves toward the target by at most `RATE_SLEW_PER_S = 0.03` per second of output audio (0.0003
  per block; 1.0 → 1.5 takes about 17 s). Why: whole-sentence providers (Doubao, Qwen, Palabra with server tempo off)
  raise the backlog in steps as each sentence arrives, so a fast slew swings the speed between 1.0 and 1.5 with every
  sentence. On the round-2 recordings (Doubao, Qwen, Soniox, Palabra, both directions) slowing the slew from 0.5/s to
  0.03/s cut the summed speed change per minute 4-11× (for example Doubao en→ja 11.6 → 1.6), changed the end lag by
  at most ±1 s and raised the median backlog by 0-2 s. Basing the target on the recent arrival rate (a 30 s average)
  added no smoothness at the same slew, so it is not used. The owner chose this after hearing Doubao renders of both
  (owner decision); the step vs 0.5/s glide comparison before it showed that rate changes themselves are inaudible.
- **Beyond the cap** nothing else happens: the backlog grows, nothing is dropped.
- **Rate 1 always** while the setting is off, for a clip with `serverPaced`, and when no stretcher is available.

Why a proportional law on backlog: backlog is known for every provider at every clip, needs no timestamps, and is
the control Palabra's own auto-tempo and the literature use (external research §3). The rate cannot outrun arrival;
the Soniox engine factor (§6.5) is the lever for the one provider where that matters and the API allows it.

### 6.2 One streaming stretcher per voice

Each voice has one Signalsmith stretcher in the stretch worker. It is used only while the voice is behind; otherwise
clips skip it and its latency.

- **Direct path.** On the main thread, a clip goes straight to the queue when the voice has nothing in the worker and
  its target at arrival is 1. That is every clip of a voice that is not behind, so normal playback never waits for the
  worker and never depends on it.
- **Worker path.** Otherwise the clip goes to the voice's stretcher. At most one message per voice is in flight; clips
  that arrive meanwhile go in the next one, so B is exact (the queue's `ahead()` at sending already holds every earlier
  reply). The worker works in 10 ms output blocks (240 samples):
  - **pass:** target 1 → the input is copied through unchanged;
  - **entry:** target > 1 and the entry rule holds → `outputSeek` with `outputSeekLength(1)` = 2880 input samples
    (120 ms) at applied rate 1. The next output sample is the next input sample, so the stream goes on with no gap and
    no overlap. With fewer than 2880 samples in hand, they wait;
  - **stretch:** per block the target is recomputed and the applied rate r slewed; `process` consumes `round(r·240)`
    input samples and gives 240 output samples. Input short of a block waits for the next clip or a flush;
  - **exit:** applied rate 1, target 1 and a silent input block (RMS < `SILENCE_RMS`) → `flush` the pipeline's 2880
    samples at rate 1, then pass for the rest. Exits happen at silence by rule;
  - **starvation flush:** while the worker holds input, the main thread asks for a flush when the queue's `ahead()`
    falls to `STARVE_MARGIN_S` (0.3 s). The worker processes what it holds, flushes at the applied rate
    (`inputLatency ÷ r + outputLatency` samples) and returns to pass at rate 1. This only happens when input stopped
    arriving: at 1× the voice would have run dry there too.
- **Entry rule.** Enter only when the target exceeds 1 and either the voice has at least `ENTER_MIN_AHEAD_S` (0.5 s)
  queued or the clip in hand is at least that long. With c(B) > 1 the queue holds more than 2 s anyway; the rule
  stops a hint from pulling a chunked stream at an empty queue into pre-roll waits.
- **Whole clips out, under their own keys.** Output sample o stands for input position
  `p(o) = consumed − inputLatency − r·outputLatency` (the header's own latency model, `inputLatency`/`outputLatency`
  and `outputSeekLength` = `inputLatency + rate·outputLatency`), interpolated across a block; pass-through maps 1:1, a
  flush tail maps linearly. A clip's output is the run of output samples whose p falls in the clip's input range, so
  every output sample belongs to exactly one clip. A clip is returned, and enqueued whole under its key, once p has
  passed its end. ClipQueue's contract and karaoke's proportional sweep stay per clip; speech indices and voice-idle
  are unchanged. The cost: a clip waits for its last 120-150 ms of input to come out, that is for the next clip or a
  flush, which the entry rule and the starvation flush keep inside the queued audio.

  **As built** (`voiceStretcher.ts` is the reference), the entry and the starvation flush do a little more than the
  rule above:
  - a starvation flush keeps the voice's applied rate as a carry, which decays at the slew rate (0.03 per second);
  - the next entry may start from that carried rate, provided no non-silent audio has played at 1× since;
  - that entry uses a short fade joined to the 1× input;
  - a non-silent pass block drops the carry.

**Measured** on the pinned header (presetDefault, 24 kHz: `inputLatency` 1440, `outputLatency` 1440,
`outputSeekLength` 2880 at 1.0 and 3600 at 1.5):
- streaming in 10 ms blocks, real speech through 1.0 → 1.35 → 1.2 → 1.5, step and 0.5/s glide: no discontinuity, the
  largest adjacent-sample difference no larger than the source's (the glide test behind the owner's samples);
- for this revision, entry and exit inside a 1× stream (Soniox ja and en speech, entry at four points each, rate
  1 → 1.5 → 1): in the first 10 ms after entry the output differs from the input by an error at least 38 dB below the
  signal, and the largest step across the junction equals the source's. An exit at a silent block adds at most 0.006 of full scale
  (−44 dBFS) to the step, and the stream after it is aligned within 7 samples. A forced exit mid-speech also keeps the
  step at the source's level, but its last 10 ms differ from the input by −19 to +3 dB relative to the signal, which
  is why exits wait for silence.

Replaced: the earlier phrase design (joining clips into 0.5-3 s phrases for the offline `exact()`, with at most 0.1
change within a ref). The streaming stretcher needs no hold rules, has no minimum input, and changes speed smoothly
anywhere.

### 6.3 The stage's other duties

- `clear()` (stop, Clear, Translation I hear off, context reset, `playback.ts:112-114,169-175,216-224`) also drops the
  voice's clips waiting or in the worker, resets the voice's stretcher in the worker, and bumps a per-voice generation
  number that discards replies sent before it.
- The voice is idle only when its queue is empty and nothing of it waits or is in the worker (the agent-text feed ends
  a segment on idle, `run.ts:334`), and "quiet" (`playback.ts:88-89`) counts the stage too.
- **Failure.** The stage keeps the trimmed pcm of every clip it handed to the worker until that clip comes back. A
  reply later than 1 s, or a worker error, enqueues those clips as they are at 1×, resets the voice's stretcher and
  returns the voice to the direct path. Three failures in a row switch stretching off for the page (one
  `reportWarning`, one log frame). A worker or WASM that cannot start leaves trimming only.

### 6.4 The per-sentence hint (Soniox, Local Inference, Local Native)

For each translation ref, at its first clip, the runner looks up the source segment with the same `origin` on that
leg (Soniox states `u<n>` on both, `src/providers/soniox/utterances.ts:6-7,233`; Local Inference and Local Native
state the job's origin, `localInference/adapter.ts:829`, `local_native/adapter.ts:570`). If that source has `heard`
pieces spanning S ≥ 1 s:

- `T̂ = estimateSpeechSeconds(translation text) × κ`, κ being the leg's measured ratio of real speech to the estimate
  (an EMA, α 0.3, over the leg's finished refs, each measured at engine speed 1: its pcm seconds × its engine factor;
  no hint before three). The estimate alone is calibrated as an upper bound
  (`src/lib/local-inference/native/speechTiming.ts:12-14`), hence κ.
- `hint = clamp(T̂ / (1.2 · S), 1, 1.5)`: a translation up to 1.2× its source gets none; it never slows.

The hint is fixed for the ref and enters the target of every block of its clips (§6.1). Partial text (Soniox speaks
before the sentence is complete) underestimates T̂, so the hint errs towards none.

**Local Native source timing (owner: yes).** Its adapter sends `heard` today only as an empty stability marker when
transcribing alone (`src/providers/local_native/adapter.ts:515`). It will state one heard piece per final, with Local
Inference's offline rule (`localInference/adapter.ts:676-679`: end = now − recognition time, start = end − duration).
History's sentence times for Local Native sessions change from estimated to given (`src/lib/history/capture/cut.ts:25`).

Caveat for both local providers: their source span runs from VAD start (with its pre-pad) to VAD close (after the
silence that ends a turn, `src/lib/turn/turnDetectionSettings.ts:28-38`), so S is longer than the words, the hint
fires less, and lag reads smaller than it is. Soniox's span is word-accurate.

### 6.5 Soniox feed-forward

Soniox TTS takes `speed` 0.7-1.3 per stream and refuses a change inside one (round 3: a second config on an active
stream is error 400). The app opens one stream per segment (`src/providers/soniox/ttsStream.ts:421-446`, `speed` at
`:441`), so each segment can open at its own speed.

- **Lag signal.** When a segment opens for ref R on voice V, the runner computes the projected lag
  `L = max(now, end of V's queued audio) − end of R's source` on the run clock: where V's queue ends (now plus B) and
  the latest heard `endAt` of R's source segment (the §6.4 lookup). The queue end covers playback backlog; when the
  queue is empty, `now − source end` is the arrival delay that only the engine can shorten. No heard source: factor 1.
- **Engine factor** `e = clamp(1 + ENGINE_GAIN_PER_S·(L − ENGINE_TARGET_LAG_S), 1, MAX_CATCH_UP)`, with
  `ENGINE_TARGET_LAG_S = 3` and `ENGINE_GAIN_PER_S = 0.1`: none up to 3 s (in round 1 a Soniox sentence's first audio
  came a median 0.9 s, at most 3.2 s, after its source ended), 1.3 from 6 s. The en→ja runs reach 40-50 s, where the
  gain does not matter; it only shapes the onset. Both are named constants, tuned against the real Soniox session (§12; the recordings cannot
  replay a changed engine speed).
- **Stream speed** `clamp(u × e, 0.7, 1.3)`; the applied factor is `that ÷ u` (a user at 1.3 leaves no room). The
  runner records it for (V, R), and the facts of R's later clips on V carry it as `engine`. Segments of one voice play
  in order (the next waits for the last one's `terminated`, `ttsStream.ts:458-462`), so the latest record is the right
  one.
- **Client part** `1.5 ÷ e` at most (§6.1), so engine × client ≤ 1.5.
- **Seam.** `StartRequest` and `SpeechStartRequest` gain an optional `pacing` (`speedFor`), filled by the run
  (`run.ts:437-446`) and passed to the voice by `compositeLeg.ts:136-144`; Soniox's `LegSpeech` asks it whenever a
  stream opens. Absent, or the switch off: the user's speed, as today.

### 6.6 Palabra

Decided by measurement first (§8). If Palabra keeps server tempo, its speech unit's provider declares
`pacesItsSpeech`, its clips carry `serverPaced` in a run that started with the switch on (so the server was asked to
pace), and the stage trims them and never stretches them: Palabra's queue is
on its server, and stacking our speed on its tempo would double it. If the server drops speech, Palabra sends
`auto_tempo: false` and its clips go through the stretcher like every other provider's.

### 6.7 Composition with the user's speed

The user's speed u is applied by the engine as today (Soniox, Edge, local sliders), so the audio the stage receives
already plays at u. The catch-up part is e × c, at most 1.5: Soniox may carry e > 1 from the engine, every other
provider carries e = 1 and gets all of it from the client stretch.

## 7. Time-stretch engine

**Library: Signalsmith Stretch, MIT** (owner's choice). Verified:
- npm `signalsmith-stretch` 1.3.2 (2025-06-27), `license: MIT` in its package.json; the tarball has four files and
  no LICENSE file; upstream's `LICENSE.txt` is MIT, Copyright (c) 2022 Geraint Luff / Signalsmith Audio Ltd. Its
  dependency `signalsmith-linear` 0.6.6 is MIT, Copyright (c) 2025 Signalsmith Audio.
- The npm module's only export is `SignalsmithStretch(audioContext, options)`, which returns an `AudioWorkletNode`;
  it loads its worklet from a `blob:` URL (`URL.createObjectURL(new Blob(...))` then `audioWorklet.addModule`). Its
  WASM (64,494 bytes) is inlined as base64; the `.mjs` is 113,867 bytes. The emscripten module factory and its C
  exports are not exported.
- The extension's CSP forbids `blob:` and `data:` modules (`src/lib/audio/appAudio.ts:123`; `extension/manifest.json:120`
  is `script-src 'self' 'wasm-unsafe-eval'; ... worker-src 'self'`), so the npm worklet path cannot load there, and it
  needs a live `AudioContext` in any case.
- Upstream C++ (github.com/Signalsmith-Audio/signalsmith-stretch, HEAD `88061fd4eda56a2353c5d65c74aa3f4ccf76f9da`,
  2026-10-22, after tag 1.4.0) is header-only. Its streaming calls are what §6.2 uses: `presetDefault`, `reset`,
  `inputLatency`/`outputLatency`, `outputSeekLength`/`outputSeek` (pre-roll that aligns the next output with the
  given input), `process(in, inLen, out, outLen)` (the rate of a call is `inLen ÷ outLen`, free per call) and
  `flush(out, len, rate)`. Randomised phases are used only above a 2× time factor (`maxCleanStretch`), so speed-ups up
  to 1.5× are deterministic with a fixed seed. The provider-speed and glide samples were made with this commit.
- Cost: the same code built natively stretches a 10 s, 24 kHz mono clip in about 25 ms on GB10 (Cortex-X925); WASM is
  measured in the plan (budget ≤ 50 ms per 10 s of input).

**Decision: build our own small WASM module from the upstream C++ at that commit**, with a C wrapper exposing the
streaming calls on one channel per instance (one instance per voice), compiled by a pinned emscripten (Docker image)
as a single-file ES module (WASM inlined, `-sSINGLE_FILE -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker,node
-sDYNAMIC_EXECUTION=0`, upstream's own flags otherwise). The generated module and its build script are committed; the
npm package is not used. Why: it gives the streaming API the design needs, it runs in a Worker and in Node (so vitest
tests the real DSP), it loads under the extension's CSP (instantiating inline bytes needs only `'wasm-unsafe-eval'`,
which is present), and it does not depend on the internals of a minified release. Cost: regenerating it needs Docker;
the repo already commits prebuilt emscripten output (`public/wasm/piper-plus/`, `public/wasm/sherpa-onnx-*`).

**Worker.** A module worker (`new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' })`, the
pattern of `src/lib/reading/ja/createLinderaWorker.ts:3`, which already ships its WASM in the Electron, web and
extension builds) holds one stretcher per voice and the §6.2 stream logic; messages carry Float32 samples and transfer
their buffers. It is created the first time a voice falls behind. Expected size about 110 KB uncompressed in its own
worker chunk, outside the main bundle. If the worker or the WASM fails, playback continues at 1× with trimming (§6.3).

## 8. Palabra (phase 3)

Palabra's own "Adaptive Speech Speed" switch goes: `autoTempo` leaves `PalabraSettings`
(`src/providers/palabraai/settings.ts:39,57,111`), its row leaves `PalabraSettings.tsx:102`, and its string leaves the
30 catalogs. A stored value is ignored. The run hands the global switch to builders as `SharedSettings.catchUp`
(`src/lib/run/types.ts:42`), read at start; a mid-session toggle reaches Palabra's server at the next session, the
client stretch at once.

**Measure first.** Palabra documents that queued audio beyond `max_queue_level_ms` (the app sends 24000,
`settings.ts:56`) is dropped back to the desired level, and its en→ja audio arrives at 1.52× real time against the
1.5 cap. Before anything changes, a probe run on round 2's continuous sources (en→ja and ja→en) with `auto_tempo` on,
`min_tempo` 1.0, `max_tempo` 1.5, at `desired_queue_level_ms` 8000 (today, `settings.ts:55`) and 5000 (Palabra's
recommendation), checks for drops by transcribing the received audio back and comparing it with Palabra's translated
text, and records end lag.

- **No drops:** `auto_tempo` = the global switch, with `min_tempo: 1.0, max_tempo: MAX_CATCH_UP` when on
  (`src/providers/palabraai/config.ts:39`, `wire.ts:127`); the desired level is the one with the lower end lag;
  Palabra declares `pacesItsSpeech` and its clips are trimmed only (§6.6).
- **Drops at either level:** `auto_tempo: false` always; Palabra's clips are stretched on the client like the others
  (round 2 simulated 81.2 → 8.9 s en→ja at 1.5).

## 9. Telemetry (phase 4)

- **Log frames** (the Logs panel, through the runner's `FramePort`): `playback.catch_up` once per finished translation
  ref (voice, ref, clips, seconds in/out/trimmed, mean and max rate, engine factor, backlog at its first clip, hint,
  lag), a `playback.catch_up.summary` per voice at run end, `playback.catch_up.unavailable` once if stretching is
  switched off.
- **Lag L** of a ref = the scheduled end of its last clip on the run clock − the end of its source's last heard piece.
  Only where the source has heard pieces (Soniox, Local Inference, Local Native), with the local caveat of §6.4. The
  stage reports each clip's end on the run clock (`clock.now() + (end − ctx.currentTime)`).
- **PostHog `playback_catch_up`**, one per voice that played speech, sent by the runner before
  `translation_session_end` (`src/lib/session/runner.ts:150`): `session_id`, `provider`, `stages`, `channel`,
  `enabled`, `server_paced`, `clips`, `received_s`, `played_s`, `trimmed_s`, `stretched_s`, `rate_mean`, `rate_max`,
  `engine_rate_mean`, `engine_rate_max` (voices with an engine factor only), `hinted_refs`, `stretch_entries`,
  `stretch_exits`, `starved_flushes`, `backlog_p50_ms`, `backlog_p95_ms`, `backlog_max_ms`, `lag_p50_ms`,
  `lag_p95_ms`, `lag_max_ms`, `lag_refs`, `arrival_rate`, `arrival_rate_max_5s`, `stretch_fallbacks`. Numbers,
  booleans and ids only; it passes the ports' redaction like every runner event (`ports.ts` `guardPorts`). One event
  per voice per session, not per sentence, to keep volume flat in hour-long sessions.
- **`translation_completed.latency_ms`** (`src/lib/analytics.ts:96-102`) stays declared and unsent: it is documented
  as text translation latency (`docs/ANALYTICS_EVENTS.md:94-101`), a different quantity from playback lag, so it is not
  reused.

## 10. Settings and UI

- One switch, `settings.common.playbackCatchUp`, default **on**, in `settingsStore` beside `keepReplayAudio`
  (`src/stores/settingsStore.ts:72,179,477-484`), shown in Settings → Speech output as its own caption and row above
  "Replay" (`src/components/Settings/sections/SpeechOutputSection.tsx:325-332`), greyed when nothing is spoken as that
  row is. It covers trimming, the client speed-up, the Soniox engine factor and Palabra's server tempo: off is exactly
  today's playback. The client side reads it at each clip, so it applies mid-session; the engine factor at each new
  Soniox stream; Palabra at session start (§8).
- Target, cap, gain, slew and the trim constants are named constants, not settings.
- Four new strings (caption, label, tooltip, greyed reason) in all 30 catalogs (`src/locales/*/translation.json`,
  `locales.consistency.test.ts`); Palabra's `settings.autoTempo` string is removed from all 30.

## 11. Small fixes (phase 5)

- **Local Native speed slider:** shown only when the resolved speech card's family honours speed. The families are
  those `sk_tts_request.cpp:1583-1594` passes speed to (supertonic, kokoro_tts, kitten_tts, inflect_v2, piper_tts,
  sanotts, tiny_voca, zipvoice); a `SPEED_FAMILIES` set in `speechTiming.ts` (already shared by the engine and the
  renderer, `electron/engine/tts/backend.ts:25`) mirrors it, a test holds the two lists equal, the catalog derives a
  per-card `speed` from it (beside `STREAMING_FAMILIES`, `electron/engine/catalog/tts.ts:527`), and the engine's model
  info carries that flag (`electron/engine/accel/handlers.ts:184-188`, `NativeModelInfo` in `nativeProtocol.ts:26`).
  Absent (an older engine) shows the slider, as today.
- **`estimateSpeechSeconds(text, speed = 1)`** divides by speed; the callers that know a speed pass the speed the
  family really applies (1 for a family outside `SPEED_FAMILIES`): `NativeTtsClient` budget (`NativeTtsClient.ts:145`),
  `SpeechPacer` (`preBuffer.ts:156`), the engine's streamed-audio cap and one-shot deadline (`backend.ts:51,65`).

## 12. Tests and the real check

- Unit, deterministic: the trimmer (synthetic tone/silence fixtures: caps, carry across clips, idle reset, fades,
  voiced samples untouched); the control law, slew and entry rule (tables); the hint; the engine factor.
- The stretcher on the real WASM in Node: the wrapper's latencies and seek lengths; the per-voice stream (pass, entry,
  stretch, exit at silence, starvation flush): output counts exact, every output sample in one clip, rate within the
  slew and the cap, the junction steps of §6.2 on speech fixtures, pitch and energy kept, deterministic.
- Stage with a fake timeline and a fake worker: direct path, one message in flight per voice, order, keys, idle,
  clear during processing, starvation flush, fallback, off = today.
- Runner integration with the fake provider: a script that outpaces real time builds backlog; with catch-up on it stays
  near the target, with it off it grows; frames and the event come out. Soniox's stream speed follows the pacing.
- Build checks: the stretch worker chunk, with its inlined WASM, is in `build/` and `extension/dist`.
- Real check: a replay of the round-1 and round-2 provider recordings through the real stage, before and after, per
  provider, with a few 1.5× samples for the owner to hear; an e2e on the built app with the fake provider (the worker
  loads and stretches); one real Soniox en→ja session on continuous speech, catch-up on and off, compared from the log
  frames, which also tunes the engine-factor constants; the Palabra measurement of §8.

## 13. Constraints

- Electron, web and extension builds all run this path; no CSP change.
- Hot paths never log per clip (`reportWarning` on the failing transition only, CLAUDE.md "Error Handling").
- No new runtime dependency; the WASM module is generated from pinned MIT sources, listed in `THIRD_PARTY_NOTICES.md`.
- 24 kHz mono Int16 at the contract (`src/lib/contract/adapter.ts:16`); the worker works in Float32.

## 14. Risks

1. **Local Native streaming pre-buffer.** `SpeechPacer` projects the queue at 1× and untrimmed (`preBuffer.ts:96-111`);
   trimming shortens what it thinks is ahead, so a slow card could stall where it did not. Stretching only enters
   with 0.5 s queued or a 0.5 s clip in hand, so trimming is the main exposure; checked in a real session (prebuffer frames' `stalls`).
2. **Stream entry, exit and slew.** Entry and exit are measured clean on two speech samples (§6.2); a voice or noise
   floor that never gives a silent block keeps the stretcher entered at rate 1 (harmless: its latency is inside the
   queue) until a starvation flush. The replay measures the junction steps on every provider's recordings, and the
   gain is tuned there; the slew is the owner's 0.03/s, fine-tuned there only toward equal-or-smoother, with a listening
   check, and any change is reported to the owner.
3. **Intelligibility at 1.5×.** The cap rose from 1.35. The replay produces 1.5× samples from the real recordings for
   the owner to hear; tuning goes on unless the owner objects.
4. **Two levers on Soniox.** The engine factor and the client stretch both react to a lagging Soniox leg; the cap
   (engine × client ≤ 1.5) bounds the total, and the real session checks that the factor does not oscillate between
   segments.
5. **Quiet voices.** A breathy decay under −40 dBFS longer than 150 ms is shortened at a clip's end; listening check.
6. **Arrival-limited providers** gain little: OpenAI Live, Translate and Gemini build no playback backlog, and OpenAI
   Realtime waits for its turn to end. Expected; telemetry's arrival rate shows it.
7. **Palabra drops under server tempo** (§8): measured before anything changes; the fallback is client stretch.

Found while measuring, outside this work: OpenAI Realtime with the app's `server_vad` (500 ms silence) never closes a
turn on continuous speech with 0.3 s pauses, so it answers once, after the source ends, in an 8× burst (round 2: 139 s
end lag ja→en). A turn-detection issue, not a playback one; a possible follow-up task.

## 15. Open questions

The first round's questions are settled:

1. Local Native source timing: yes, §6.4.
2. Palabra's switch: folded under the global switch, §8.
3. One switch for trimming and speed-up: yes, off = today.
4. A visible "falling behind" notice: not in this work.
5. Palabra's queue target: 5000 vs 8000 measured in the Palabra step, §8.
6. Palabra dropping speech under server tempo: stretch Palabra on the client instead, §8.
7. OpenAI Realtime turn detection: a possible follow-up task, outside this plan.

None is open now.
