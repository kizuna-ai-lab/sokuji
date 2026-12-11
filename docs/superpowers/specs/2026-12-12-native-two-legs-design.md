# Local Native runs both sides ("Both" and "Face to face")

Date: 2026-12-12. Status: approved by the owner on 2026-12-12; implemented on branch feat/native-two-legs. The owner chose approach B (shared models), the default voice for the participant leg, and allowed a native engine release.

## Why

Local Native refuses a session with two legs. With the audio mode on "Both" (or "Face to face"), pressing Start shows "The provider can't run this combination: Local Native translates one side at a time: choose Me or Other." A user hit this right after installing and wrote to support. The settings let them pick "Both"; only Start refuses, and the reason is English only.

The refusal was kept on purpose when Local Native moved onto the provider structure (#578, ruling 4, carried from the #587 design): the engine process holds one engine per stage, so a second leg's init would evict the first leg's model, and the first leg to close would unload both. Local Inference (WASM/WebGPU) has no such limit because each leg gets its own workers.

The owner chose to make Local Native really run both sides, not to hide "Both" in the UI.

## Goals

- A Local Native line-up (whole unit, or any of its transcription, translation and speech units combined with other providers) runs with both legs in "Both". Local Native's units declare `faceToFace: false`, so "Face to face" keeps falling back to ordinary "Both" (the participant leg listens to the participant source), as for every provider without face-to-face support; making it real face-to-face is out of scope.
- With the default models, both legs together use about the same memory as one leg today.
- Each leg's results are exactly what that leg would produce alone (no crossed languages, directions or voices).
- A leg that ends, or whose call fails, does not disturb the other leg. (An engine crash, including a missed deadline, still restarts the engine and ends both legs, as it ends one leg today.)

## Non-goals

- No native change beyond streaming recognition (design point 3). Translation and speech output keep the native library as it is.
- No second copy of a shared model to cut queueing when both sides talk at once (see "Measured" below; revisit only if users report it).
- No change to Local Inference, cloud providers, or how the app splits a session into legs.
- No new settings. Each direction already has its own model picks (`selections`, keyed `src→tgt`) and its own prompt (`participantSystemPrompt`). The voice setting stays one value; it belongs to the user's own leg (design point 2).

## Anti-goals

- One leg's text, translation or voice ever showing up in the other leg.
- One leg closing (or a window reload) unloading a model the other leg still uses.
- Two legs silently doubling memory for speech recognition or translation when the same model would serve both. (Speech output is exempt: see design point 2.)

## What exists today

- The engine process (`electron/engine`, TypeScript) answers each client socket. Each client (`NativeAsrClient`, `NativeTranslateClient`, `NativeTtsClient`) opens its own socket, and each leg makes its own clients, so legs are already separate on the wire.
- Process-wide singletons: `state.asr_engine`, `state.translate_engine`, `state.tts_engine` (`asr/handlers.ts`, `translate/handlers.ts`, `tts/handlers.ts`). Each engine class holds both the loaded model (backend) and the session state. `init` closes the previous model first. A `generation` counter keeps a late teardown from freeing a newer session's model.
- `exclusive(state, stage)` (`server.ts`) runs one init per stage at a time.
- The memory ledger (`accel/ledger.ts`) keeps one claim per stage; `ledgerEffectiveReserve` reserves estimates for stages not loaded yet. `loadMeasured` claims the measured footprint.
- The native library is handle-based: each loaded model has its own worker thread and lock, so calls on one handle queue and calls on different handles run in parallel. Language and direction are per call: `AsrModel.run(pcm, language)`, `AsrModel.openStream(language)`, the translate backend's `translate(text, prompt, src, tgt)`, `Tts.synth(text, language, ...)`.
- One exception: `sk_asr_stream_open` refuses a second open stream on the same model (`native/src/sk_asr.cpp`: one `transcribe_session` per loaded model, created at load). transcribe.cpp itself supports several sessions per model (`transcribe_session_init` borrows the model); our wrapper opens one. The engine reopens a stream for every utterance (`asr/engine.ts`, after each finalize).
- The TTS backend keeps the voice (clip or preset) and the language on the handle (`setVoice`, `setPreset`, `setLanguage`).
- The translate backend's `cancel()` aborts "the most recent call", whoever made it.
- Client side: the four refusals are `admitLocalNative` (`config.ts`), `admitNativeTranscription`, `admitNativeTranslation`, `admitNativeSpeech` (each unit file), all through `oneSideAtATime`. Readiness (`checkLocalNative`) already checks both directions' models for the legs in play.
- Automatic model picks (`selection/resolveStage.ts`): for ja↔en and zh↔en both directions resolve to the same models, `cohere-transcribe-2.0` (offline ASR) and `hy-mt2-1.8b` (translation), once they are downloaded.

## Measured (spike, 2026-12-11, GB10, Vulkan, addon 1.8.0)

Both sides fed 20 sentences each, back to back, with no pause: the worst case.

| Stage, one loaded model | Outputs vs each side alone | Per-call time, median, alone → both at once |
|---|---|---|
| ASR Cohere Transcribe 2 Q4_K_M, en + ja | identical, languages right | 0.13 → 0.28 s (en), 0.15 → 0.30 s (ja) |
| Translation Hy-MT2 1.8B Q4_K_M, ja→en + en→ja | identical, directions right | 0.27 → 0.64 s (ja→en), 0.42 → 0.68 s (en→ja) |
| Streaming ASR Voxtral Realtime Q4_K_M | second stream refused on one model; on two loads identical | per 0.48 s chunk, p90 0.30 → 0.57 s (two loads share the GPU) |

Throughput is unchanged (total wall time the same); a call waits behind the other side's call. In turn-taking conversation the overlap is small.

### Measured with native 1.9.0 and this branch (2026-12-12, GB10, Vulkan)

Streaming ASR on one load (Voxtral Realtime Q4_K_M, en + ja streams on one model, 480 ms chunks): both texts identical to each stream alone; p90 per chunk 0.32 → 0.62 s (en), 0.32 → 0.32 s (ja); the second stream's own session takes about 1.6 GB of device memory (the 256 MB line the plan set is exceeded; a second load would take about 4.4 GB).

The engine run the app's way (one socket per stage per leg, real models, ja↔en, speech on for both legs):

| | Cohere Transcribe 2 + Hy-MT2 1.8B + MOSS-TTS-Nano | Voxtral Realtime + Hy-MT2 1.8B + MOSS-TTS-Nano |
|---|---|---|
| First leg ready | 4.0 s, 4.6 GB device | 2.8 s, 8.4 GB device |
| Second leg ready | 0.96 s (recognition and translation reused, 0 ms load); +0.47 GB (its own speech model) | 1.07 s; +2.07 GB (its speech model and its stream's session) |
| Both people talking at once | every result in the right language on both legs; recognition text identical to one leg alone; wall 11.3 s vs 6.3 s for one leg | same checks pass; wall 15.9 s vs 9.0 s |
| Switch to "Me" mid-session | the other leg's speech model freed; the user's leg goes on | same; the closed stream's session stays as the model's spare (+0.87 GB) until the model unloads |
| Window reload (new sockets init before old ones close) | ready in 1.35 s, one recognition and one translation load in the whole run | ready in 2.2 s; one idle session more (+0.87 GB) until the model unloads |
| Session end | device memory back to idle | back to idle |

## Approaches

- **A. Each leg loads its own models.** Simplest, but the default pair costs about 2.5 GB more (ASR 1.4 + translation 1.1 GB at Q4).
- **B. Each leg has its own session; loaded models are shared by key (chosen by the owner).** Same model, one copy. Costs: calls on a shared model queue when both sides talk at once (measured above).
- **C. A second engine process for the second leg.** Most memory, two GPU initialisations, and the ledger cannot see the other process. Rejected.

## Design (B)

### Engine process

1. **Model pool**, one per stage (ASR, translation, TTS), keyed by what is actually loaded: the first resolved plan's artifact (the GGUF file) and device. The key is computed after `resolve` and before loading, so a direction with a pinned quant and one on automatic that resolve to the same file share it. An entry holds the backend, the resolved plan facts (`resolved`: backend, device, compute type, rtf or tokens/s, memory, fallback notice, warm-up), and a reference count.
   - **Match by request first.** An init first looks for an entry that the same request (model id, device setting, pinned quant) already maps to, and shares it without resolving again: resolving after the first leg's load sees less free memory and could pick another quant or the CPU. Only a request not seen yet resolves, and then shares any entry with the same first-plan artifact and device.
   - `acquire`: an existing entry gets one more reference; otherwise the stage's load runs (`loadMeasured`, measure, and for ASR the warm-up), and the entry is stored with one reference.
   - `release(entry)`: one reference less. At zero, the unload is queued on the process-wide load queue (below); when it runs, an entry that was acquired again meanwhile stays, otherwise it leaves the pool, its backend unloads and its ledger claim is released. A re-init on the same connection does not wait for the old entry's unload (it runs inside the load queue itself); a closing connection does.
   - **All loads in the process run one at a time** (one process-wide queue instead of `exclusive` per stage), because `loadMeasured` measures a load by the free-memory delta, and the first speed measurement is cached for later planning; two loads at once would corrupt both. A second leg's init for the same key therefore finds the first leg's entry.
   - **Calls on an entry queue in JavaScript**, one at a time in arrival order, before they reach the native handle (which would queue them anyway). Each call's timing and its deadline (`guarded`) start when the call actually starts, not while it waits behind the other leg. This keeps the live-text re-run rule (a re-run over 0.5 s ends that utterance's live text; three slow first re-runs turn live text off) and the engine deadlines measuring the model, not the other leg's speech.
2. **Sessions per connection.** `asr_init`, `translate_init` and `tts_init` make a session object stored in the connection's context, not in `state`. Every later message on that connection (`asr_flush`, `vad_mark`, binary frames, `translate`, `set_voice`, `tts_generate`, `tts_cancel`) uses that connection's session. A second init on the same connection closes that connection's previous session first (as `init` does today). Connection close closes its session, which releases its pool entry.
   - **ASR session**: everything in `AsrEngine` except the backend: buffers, ring, re-run state, live-text state, stream state, queue, language, `transcriptStyle`, `partials`. It calls the shared backend with its own language per call.
   - **Translation session**: source and target language, and its own set of in-flight calls with their AbortControllers. Teardown aborts only its own calls (replaces `cancelActive()` → `backend.cancel()`).
   - **TTS session**: TTS is **not shared**. Each TTS session has its own pool entry. Reason: the voice and the language live on the handle, so sharing would mean re-applying a voice clip before every sentence. The cost is a second copy when both legs speak with the same model (the recommended `moss-tts-nano` covers en, ja and zh: 0.19 GB at Q8_0; `supertonic-3`: 0.31 GB).
   - **The participant leg speaks with the default voice** (owner's choice). The stored `ttsVoice` belongs to the user's own leg (`speaker`) only; the participant leg never applies it, and never falls back to a stored clip (the R35 fallback in `reconcileTtsVoice` that picks the first eligible clip). The participant leg applies the language's default built-in voice when the model has named voices (`defaultTtsVoice`), else sets no voice and speaks with the model's own voice (MOSS-TTS-Nano, VoxCPM, Irodori). A model that cannot speak without a clip (`voice.required`: Qwen3-TTS, OmniVoice, IndexTTS2) leaves the participant leg text only, said once at the start with its own notice (new code `participant_tts_needs_clip`, worded like `participant_tts_missing`); the user's own leg and its clip gate are unchanged. The speech unit knows the leg from `shared.reversed(direction)`, as it does for `participant_tts_missing`. This rule holds only while the user's own leg runs in the same session (Both, `shared.bothLegs`): a participant leg running alone (Other) keeps the stored voice and clip as one leg always did, and its engine leg stays `participant`.
3. **Streaming ASR models are shared too; the native library opens one transcribe session per stream** (the one native change, released as native 1.9.0).
   - `native/src/sk_asr.cpp`: a stream owns its own `transcribe_session` and its own text buffers (committed, tentative, final). The model keeps finished sessions for reuse: `sk_asr_stream_finalize` and `sk_asr_stream_close` reset the session and return it to the model's idle list, and `sk_asr_stream_open` takes an idle one or makes a new one, so the per-utterance reopen does not allocate. `sk_asr_run` keeps the session made at load. `sk_asr_unload` frees every session. All compute still holds the model's lock, so calls on one model never overlap, as today. `sk_stream_text` pointers belong to the stream, valid until the next call on that stream.
   - The header contract changes from "a model has at most one open stream" to "any number of open streams, each with its own state". No signature changes; the ABI number stays 4. The app pins the native version (`nativeVersion`, `scripts/native-archives.json`), so the app that admits two legs always runs a library that allows two streams; no compatibility path for older libraries.
   - Native test (`native/tests/test_asr.cpp`, with the streaming test model): two streams on one model, fed alternately, each produce exactly the text they produce alone; an open stream on one model does not stop `sk_asr_run` on another; unload with idle sessions frees them.
   - Memory: each extra session holds its own compute buffers and stream state. Measured for Voxtral Realtime in the real runs (point 4).
   - The Node binding (`native/node/src/asr.cpp`) and the Python test harness (`native/python/sokuji_native`) also hold "the model's one stream"; both keep a set of open streams instead, and unload closes them all.
   - Release: the native change goes in first on the feature branch; the `native-v1.9.0` tag (the owner's OK at that time) builds the prerelease; then the pin commit updates `nativeVersion` and the archive hashes, as for 1.5.0–1.8.0.
   - **TTS engines belong to a leg.** `tts_init` carries the leg it is for (`leg: 'speaker' | 'participant' | 'preview'`, a new optional wire field; absent = `speaker`). A new `tts_init` for a leg closes any other connection's TTS engine for that leg first, whatever model it holds, as `init` evicts today. This keeps a window reload from loading a second copy before the old socket's cleanup runs. The voice preview's connection uses its own leg value (`preview`), so a preview during a session loads a separate copy instead of evicting the session's voice.
4. **Ledger per pool entry.** Claims and releases are keyed by the entry, not the stage. The memory of a second stream's session on a shared streaming model is measured in the real runs and left out of the ledger (expected: compute buffers and stream state, tens of MB); over 256 MB, stop and report. "Is stage X loaded" (used by `ledgerEffectiveReserve`) means any entry of stage X. Loaded entries are already out of every free-memory reading, so a later load (either leg) is planned against what is left. There is no reservation across legs: when the second leg needs a model the first leg did not load, it fits into what is left, choosing a smaller quant or the CPU exactly as a single leg does today when memory is short.
5. **`generation` goes away** where per-connection sessions make it unnecessary: a reloaded window's new socket gets its own session and shares (or, for TTS, takes over) the pool entry, and the old socket's close only releases its own reference.
6. **Places that read the old singletons**: `list_tts_voices` (on the model-management connection) looks the model up among the loaded TTS entries by model id, else answers as it does when nothing is loaded. The `not_owner` checks for TTS become per-connection sessions; the preview's recovery path for them can go.

### Client

7. Remove the four refusals and `oneSideAtATime` / `ONE_SIDE_AT_A_TIME`, with their tests. Two legs are admitted.
8. Readiness stays as it is (it already gates both directions' models).
9. Each leg sends its `leg` in every init (point 3); the participant leg's speech config carries the default-voice rule (point 2). Each leg reports its stage plans to the host as now (`host.plan`). With a shared model both legs report the same plan. When the legs use different models, the per-stage badge shows the last one loaded: accepted for now.

### Tests

10. Engine unit tests (with the existing fakes/seams):
   - two connections, same ASR key: one load, both sessions get results in their own language, one close keeps the model, the second close unloads it;
   - two connections, same translation key: one load, each translates in its own direction, one connection's close aborts only its own call in flight;
   - different keys: two loads, one after the other, two ledger claims;
   - calls on one entry run one at a time, and a call's measured time and deadline exclude its wait;
   - streaming ASR: two legs share one load and each has its own stream; one leg finalizing or closing does not touch the other's stream;
   - TTS: two legs get two loads; the user's leg applies the stored voice, the participant leg the default voice and never a clip; a clip-only model leaves the participant leg silent with `participant_tts_needs_clip`; a reload of one leg takes its entry over without a second load; a preview loads its own;
   - a reload of a shared model: a new connection inits before the old one closes; the model stays loaded throughout.
11. Client tests: each unit's `admit` admits both legs; the speech unit builds the participant leg with the default-voice rule.
12. Native tests as in point 3.
13. Real runs: a two-leg session on LittleBlack (Linux, GB10) with the default models, then with Voxtral Realtime (shared streaming), live text on, and both sides talking at once, checking text, live text, translation and voice per leg, and memory; then the same on the owner's Windows machine that reproduced the refusal.

## Decided by the owner

- Approach B, shared models (card 240a3a28).
- The participant leg speaks with the default voice, not the stored one (card 9c205bb7, option a). A voice per direction, like Local Inference (#619), waits until someone asks.
- A native engine release is fine (2026-12-11 17:07Z), so streaming recognition models are shared too instead of loading a second copy.

## Left to the builder

- The pool's exact module layout and names, and whether `AsrEngine` is split into a model part and a session part or keeps its class with the backend injected from the pool.
- How to order the work so each step keeps the suite green.
- The wording of logs.
