# Local Native Runs Both Legs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Local Native runs a session with both legs ("Both"): each leg has its own recognition, translation and speech session in the engine process, models are shared between legs, and the native library lets one streaming recognition model serve two streams (native 1.9.0).

**Architecture:** The engine process (`electron/engine`) replaces its one-engine-per-stage singletons with one engine object per connection. ASR and translation engines take their loaded model from a per-stage `ModelPool` (reference-counted, matched by request then by artifact+device, every native call queued on the entry's `lane`). TTS engines are not pooled; each belongs to a leg. All inits, and pool unloads, run on one process-wide queue. The native library gives each ASR stream its own `transcribe_session`. The client drops its four one-side refusals and gives the participant leg the default voice.

**Tech Stack:** TypeScript (Electron engine process, React client), vitest, C++17 (`native/`), node-addon-api, CTest, node:test.

**Spec:** `docs/superpowers/specs/2026-12-12-native-two-legs-design.md`

## Global Constraints

- The approach is B: shared models (owner, card 240a3a28). The participant leg speaks with the default voice (owner, card 9c205bb7). A native engine release is allowed (owner, 2026-12-11 17:07Z).
- The only native change is ASR streaming: any number of open streams per model, each with its own `transcribe_session`. No signature change; ABI stays 4; native version `1.8.0` → `1.9.0`. Translation and TTS native code do not change.
- Pushing the tag `native-v1.9.0` and opening the PR both need the owner's explicit OK at that time. Pushing the branch is part of opening the PR.
- Local Native's units keep `faceToFace: false`; "Face to face" keeps falling back to "Both".
- No new settings. `ttsVoice` stays one value; it belongs to the user's own leg (`speaker`).
- English source strings live in `src/lib/view/noticeText.ts` and `src/locales/en/translation.json`; every one of the 47 `src/locales/*/translation.json` gets each new key, in its own language.
- Commit messages: conventional (`feat(native): …`, `feat(engine): …`), each ending with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No internal task numbers, agent names or artifacts.kizuna.ai links in commits or PR text.
- Engine tests: `npx vitest run electron/engine/<path>`; client tests: `npx vitest run src/<path>`; engine typecheck: `npm run typecheck:engine`. Install with `npm ci` once in the worktree (no `node_modules` yet).

## Review Focus

1. **Second leg on automatic quant after the first leg loaded:** free memory has dropped, so resolving again could pick a smaller quant or the CPU; the second leg must share the first leg's entry. Test: Task 2 `reuse()` by request key; Task 3 `two connections on auto share one load even when resolve would now pick another plan`.
2. **One leg closes while the other is mid-call** (the user switches "Both" to "Me", or a leg's socket dies): the other leg's translation in flight must finish and its model stay loaded. Test: Task 3 `closing one connection aborts only its own call`; Task 4 `one session closing keeps the shared model and the other session's stream`.
3. **Window reload during a two-leg session:** the new sockets init before the old sockets' cleanups run; shared models must not unload or load twice, and each TTS leg is replaced, not doubled. Test: Task 3/4 `a new connection's init before the old one's close keeps one load`; Task 5 `a new tts_init for a leg closes the other connection's engine for that leg`.
4. **Both people talk at once with live text on:** a re-run that waits behind the other leg's call must not count the wait as its run time (three slow first re-runs switch live text off). Test: Task 4 `a re-run's measured time excludes its wait on the lane`.
5. **Session start time:** all inits now load one at a time; a leg's TTS waits behind the other stages' loads. Not testable in units: Task 8 records start-to-ready time for one leg (before/after) and two legs.

---

### Task 1: Native 1.9.0 — one transcribe session per ASR stream

**Files:**
- Modify: `native/src/sk_asr.cpp`
- Modify: `native/include/sokuji_native.h:196-206` (the ASR contract comment)
- Modify: `native/node/src/asr.cpp` (`AsrHandle`, `StreamOpen`, `AsrModel::open_stream_`, the stream jobs)
- Modify: `native/node/index.d.ts` (the `AsrStream` doc comment, if it says one stream per model)
- Modify: `native/python/sokuji_native/__init__.py:275-380` (`AsrModel._stream` → a set)
- Modify: `native/CMakeLists.txt:8` (`VERSION 1.8.0` → `VERSION 1.9.0`)
- Test: `native/tests/test_asr.cpp:138-175`, `native/node/test/asr-stream.test.mjs:44-50`

**Interfaces:**
- Produces: `sk_asr_stream_open*` succeeds while other streams on the same model are open; each `sk_asr_stream` owns its session and its text buffers; `sk_stream_text` pointers are valid until the next call on that stream. JS: `AsrModel.openStream()` may be called while another stream from the same model is open.

- [ ] **Step 1: Write the failing C test.** In `test_asr.cpp`'s `SK_TEST_ASR_STREAM_GGUF` block, replace the `second … == SK_ERR_INVALID_ARGUMENT` assertion with: open `st` and `second` on `sm`; feed the first half of `jfk` to `st` and to `second` in alternating chunks of the existing `chunk` size; finalize both; assert each final text equals the text one stream alone produced (finalize `st` alone first and keep its text as `solo`); assert `sk_asr_run(sm, …) == SK_ERR_INVALID_ARGUMENT` while `st` is open and `== SK_OK` once every stream is finalized and closed. Keep the existing reopen-on-the-same-model check.
- [ ] **Step 2: Write the failing Node test.** In `asr-stream.test.mjs`, replace `'a second open stream is refused'` with `'two open streams on one model each finalize to their own text'`: open `a` and `b` on one model, feed `a` the JFK sample and `b` the same sample in alternating 0.5 s pieces, `await` both `finalize()`s, `assert.equal` each to the solo transcript the file's first test already computes, then `m.unload()` with a third stream still open resolves and that stream's `feed()` rejects.
- [ ] **Step 3: Run both and see them fail.** `cmake -S native -B native/build/cpu -DSOKUJI_GPU=none && cmake --build native/build/cpu -j` then, with the models from `native/README.md` ("CTest needs real models"), `SK_TEST_ASR_GGUF=… SK_TEST_ASR_STREAM_GGUF=… ctest --test-dir native/build/cpu --output-on-failure -R 'test_asr|test_node_addon'`. Expected: FAIL at the second open (`a stream is already open on this model`).
- [ ] **Step 4: Implement in `sk_asr.cpp`.** `sk_asr_model` keeps the session made at load (`base`, used by `sk_asr_run` and by the first stream), `bool base_streaming`, at most one `spare` session, and the thread count it was loaded with. `struct sk_asr_stream { sk_asr_model *model; transcribe_session *session; bool owns_base; bool open; std::string committed, tentative, final_text; }`. Open (under the model mutex): `base` if not streaming, else `spare` if present, else `transcribe_session_init(model, &sp, …)` with the stored thread count; then `transcribe_stream_begin` on that session. Feed, finalize and snapshot use `s->session` and the stream's buffers. Finalize and close: `transcribe_stream_reset` the session and give it back (`base` → `base_streaming = false`; any other → becomes `spare` if the slot is empty, else `transcribe_session_free`). `sk_asr_run` refuses only while `base_streaming` (same message as today). `sk_asr_unload` frees `base` and `spare` (streams must already be closed, as today's contract says).
- [ ] **Step 5: Update the header comment** to: a model serialises its own compute; any number of streams may be open, each with its own state; `sk_asr_run` is refused while the model's first stream is open; `sk_stream_text` pointers belong to the stream and are valid until the next call on it; every stream must be finalized or closed before `sk_asr_unload`.
- [ ] **Step 6: Implement the Node binding.** `StreamOpen` gains `sk_asr_stream *stream = nullptr` (set by `OpenStreamJob`); `FeedJob`/`FinalizeJob` use `open_->stream`; `CloseStreamJob` takes the `StreamOpen` and closes its stream. `AsrHandle` keeps `std::vector<sk_asr_stream*>` of open native streams (worker thread only) and `Unload()` closes them all before `sk_asr_unload`. `AsrModel::open_stream_` becomes `std::unordered_set<AsrStream *> open_streams_`; `OpenStream` no longer refuses a second stream; `Leave()` erases `this`; `~AsrModel` detaches every one.
- [ ] **Step 7: Update the Python harness.** `AsrModel._stream` → `self._streams: set`; `open_stream` adds, the stream's close/finalize removes, `unload` closes every one first. No refusal of a second stream.
- [ ] **Step 8: Bump the version** in `native/CMakeLists.txt` to `1.9.0`.
- [ ] **Step 9: Run the native suites.** The Step 3 ctest command, plus `SOKUJI_NATIVE_DIR=$PWD/native/build/cpu/stage python -m pytest native/python/tests -q` after `cmake --install native/build/cpu --prefix native/build/cpu/stage --component sokuji`. Expected: all PASS (model-gated tests run, not skip).
- [ ] **Step 10: Commit** `feat(native): native 1.9.0 — one recognizer model serves several streams`.

---

### Task 2: Ledger keyed per loaded model, and the model pool

**Files:**
- Modify: `electron/engine/accel/ledger.ts`, `electron/engine/accel/loader.ts:128-150` (parameter rename `stage` → `ledgerKey`, doc)
- Create: `electron/engine/pool.ts`
- Create: `electron/engine/accel/ledger.test.ts`, `electron/engine/pool.test.ts`

**Interfaces:**
- Produces (ledger): `ledgerClaim(key, bytes)`, `ledgerRelease(key)`, `ledgerOther(key)` keep their signatures; a key is `stage` or `stage|…`. New `stageOfKey(key: string): string` (text before the first `|`). `ledgerEffectiveReserve(stage, plannedEst)` treats a stage as loaded when any key has that stage.
- Produces (pool, `electron/engine/pool.ts`):
  ```ts
  export interface Loaded<B> { backend: B; resolved: Record<string, unknown> }
  export interface PoolEntry<B> {
    readonly key: string;                       // entryKey(stage, plans[0]); also its ledger key
    readonly backend: B;
    readonly resolved: Record<string, unknown>;
    readonly refs: number;
    lane<T>(fn: () => Promise<T>): Promise<T>;  // FIFO, one at a time; a rejection does not block the next
  }
  export function requestKey(modelId: string, device: string, pin: string | null): string; // `${modelId}|${device}|${pin ?? ''}`
  export function entryKey(stage: string, plan: Plan): string;                             // `${stage}|${plan.artifact}|${plan.device}`
  export class ModelPool<B extends { unload?(): Promise<void> | void }> {
    constructor(stage: string, serial?: <T>(fn: () => Promise<T>) => Promise<T>);         // serial defaults to fn => fn()
    reuse(requestKey: string): PoolEntry<B> | null;                                        // +1 ref on the entry this request maps to
    acquire(requestKey: string, plans: readonly Plan[], load: (key: string) => Promise<Loaded<B>>): Promise<PoolEntry<B>>;
    release(entry: PoolEntry<B>): Promise<void>;
    entries(): PoolEntry<B>[];
  }
  ```
  `acquire`: an entry with `entryKey(stage, plans[0])` gets +1 ref and `requestKey` is mapped to it; otherwise `load(key)` runs and the entry is stored with 1 ref. A failed load stores nothing. `release`: −1 ref; at 0 it returns `serial(async () => { if refs still 0: remove the entry and its request mappings, await backend.unload?.(), ledgerRelease(key) })`, else a resolved promise. `acquire` and `reuse` never call `serial` (they run inside it).

- [ ] **Step 1: Write the failing tests.** `ledger.test.ts`: `ledgerEffectiveReserve('translate', { asr: 5, tts: 7 })` is `7` after `ledgerClaim('asr|a.gguf|vulkan', 9)`; `stageOfKey('asr|a|b') === 'asr'`, `stageOfKey('tts') === 'tts'`. `pool.test.ts` (fake backends with an `unload` spy, `serial` = a real `exclusive`-style chain):
  - `acquire twice with the same first plan loads once and counts two refs`;
  - `reuse by request key returns the entry without calling load`;
  - `a different first-plan artifact loads a second entry`;
  - `release to zero unloads once and releases the ledger key`;
  - `an acquire between release-to-zero and its queued unload keeps the entry` (release, then acquire before the serial chain drains: `unload` never called, `refs === 1`);
  - `a failed load leaves no entry and the next acquire loads again`;
  - `lane runs calls one at a time in arrival order, and a rejected call does not stop the next`.
- [ ] **Step 2: Run** `npx vitest run electron/engine/accel/ledger.test.ts electron/engine/pool.test.ts`. Expected: FAIL (`stageOfKey`/`pool` not defined).
- [ ] **Step 3: Implement** `stageOfKey` and the stage check in `ledgerEffectiveReserve`; rename `loadMeasured`'s second parameter to `ledgerKey` (behaviour unchanged); write `pool.ts`.
- [ ] **Step 4: Run** the Step 2 command and `npx vitest run electron/engine/accel`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): a model pool shared by connections, and a ledger keyed per loaded model`.

---

### Task 3: Translation sessions per connection on the pool

**Files:**
- Modify: `electron/engine/translate/engine.ts`, `electron/engine/translate/handlers.ts`, `electron/engine/server.ts:37-48` (`exclusive` doc only)
- Test: `electron/engine/translate/engine.test.ts`, `electron/engine/translate/handlers.test.ts`

**Interfaces:**
- Consumes: `ModelPool`, `requestKey`, `entryKey`, `PoolEntry` (Task 2).
- Produces:
  - `new TranslateEngine(pool?: ModelPool<TranslateBackendLike>)` (default: a private `new ModelPool('translate')`). `init(...)` keeps its signature and returns load ms; it takes the model with `pool.reuse(requestKey(id, device, pin))`, else `resolveTranslate` → `pool.acquire(rk, plans, key => loadMeasured(plans, key) + measureTps)`. `resolved` = the entry's. `close(opts?: { waitUnload?: boolean })` releases the entry (default waits). `cancelActive()` and `generation` are removed. `translate()` runs the backend call inside `entry.lane`, with `t0` taken inside the lane; a call whose signal is aborted when its turn comes returns `['', 0]` without calling the backend.
  - Handlers: `translatePoolOf(state): ModelPool<TranslateBackendLike>` (on `state.translate_pool`, its `serial` = `fn => exclusive(state, 'load', fn)`); `translateEngineFor(state, conn): TranslateEngineLike` (the connection's engine on `conn.ctx.get('translate_engine')`, made by `state.makeTranslateEngine ?? (() => new TranslateEngine(translatePoolOf(state)))`). `translate_init` runs under `exclusive(state, 'load', …)`; a second `translate_init` on the same connection first calls the old engine's `close({ waitUnload: false })`; the connection's close runs `close()` on its engine. `translateTeardown` loses its `generation` parameter and no longer calls `cancelActive`.

- [ ] **Step 1: Write the failing tests** (handlers, with `state.makeTranslateEngine` unset and the engine seams stubbed so `loadMeasured` counts loads):
  - `two connections with the same request share one load and translate in their own directions` (conn A ja→en, conn B en→ja: each result came from a backend call with its own `src`/`tgt`);
  - `two connections on auto share one load even when resolve would now pick another plan` (the resolve stub returns a different artifact on its second call: still one load);
  - `closing one connection aborts only its own call; the other's call finishes and the model stays loaded`;
  - `the last connection to close unloads the model`;
  - `a new connection's init before the old one's close keeps one load`;
  - engine: `a call's inferenceTimeMs excludes its wait on the lane` (two calls, the first's backend promise held open for 300 ms of fake time: the second reports only its own run time).
- [ ] **Step 2: Run** `npx vitest run electron/engine/translate`. Expected: the new tests FAIL; adjust existing tests that relied on `generation`, `cancelActive` or `state.translate_engine` only as far as these interface changes require.
- [ ] **Step 3: Implement** the engine and handlers as in Interfaces; change the `exclusive` doc to say all inits and pool unloads share the key `'load'`.
- [ ] **Step 4: Run** `npx vitest run electron/engine/translate` and `npm run typecheck:engine`. Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `feat(engine): translation sessions per connection, sharing loaded models`.

---

### Task 4: ASR sessions per connection on the pool (offline and streaming)

**Files:**
- Modify: `electron/engine/asr/engine.ts` (`init`, `initStreaming`, `warmUp`, `close`, `cut`, `rerun`, `openStream`, the stream drive/finalize paths, `resolveStreamingBackend`)
- Modify: `electron/engine/asr/handlers.ts`
- Test: `electron/engine/asr/engine.test.ts`, `electron/engine/asr/handlers.test.ts`

**Interfaces:**
- Consumes: Task 2's pool; Task 3's `'load'` queue convention.
- Produces:
  - `new AsrEngine(pool?: ModelPool<AsrBackendLike>)` (default: a private `new ModelPool('asr')`). `init(...)` and `initStreaming(...)` keep their signatures; both take the model from the pool exactly as Task 3 (`reuse` by `requestKey(id, device, pin)`, else resolve → `acquire`). The pool's load for ASR: `loadMeasured(plans, key)`, then `measureRtf`, then (device ≠ cpu, offline only) the warm-up with the initiating session's language and transcript style; it returns the `resolved` record `init` builds today (`backend`, `device`, `computeType`, `rtf`, `warmupMs`, `memoryBytes`, `fallbackReason`). Streaming models are pooled the same way (they are shared since Task 1).
  - Every call that reaches the native handle runs inside `this.entry.lane(...)`: `backend.transcribe` (finals, re-runs, warm-up), and the stream's `feed` and `end`. Times reported or judged (`recognitionTimeMs`, a re-run's `ms`) start inside the lane. A re-run whose controller is aborted when its turn comes does not call the backend and counts as aborted.
  - `close(opts?: { waitUnload?: boolean })`: what it does today for this session (drop the utterance, stop the loop, abort this session's stream, reset buffers), then releases the entry instead of unloading. `generation` is removed from the handlers' view (`AsrEngineLike` loses it); the engine may keep its internal counter.
  - Handlers: `asrPoolOf(state)` (on `state.asr_pool`, `serial` = `fn => exclusive(state, 'load', fn)`), `asrEngineFor(state, conn)` (on `conn.ctx.get('asr_engine')`, made by `state.makeAsrEngine ?? (() => new AsrEngine(asrPoolOf(state)))`). `asr_init` under `exclusive(state, 'load', …)`; a second `asr_init` on the same connection closes the old engine with `{ waitUnload: false }`. `on_binary`, `asr_flush` and `vad_mark` use the connection's own engine; `stale()` and `ownsModel()` go. Teardown: `await eng.close()`, then the stream task.

- [ ] **Step 1: Write the failing tests:**
  - handlers: `two connections with the same offline model share one load, and each result is in its own language` (fake backend records the `language` of each `transcribe`);
  - handlers: `two connections with the same streaming model share one load, each with its own stream` (fake backend counts `openStream` calls and loads);
  - handlers: `one session closing keeps the shared model and the other session's stream`;
  - handlers: `a new connection's init before the old one's close keeps one load`;
  - engine: `a re-run's measured time excludes its wait on the lane` (hold the lane with a 1 s fake call; the re-run's own call takes 0.2 s: no strike, `utt.times` holds ~0.2 s);
  - engine: `a final's recognitionTimeMs excludes its wait on the lane`.
- [ ] **Step 2: Run** `npx vitest run electron/engine/asr`. Expected: new tests FAIL; adapt existing tests that read `generation`, `state.asr_engine` or `loadMeasured(…, 'asr')` to the new interfaces, without changing what they assert about transcription.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run** `npx vitest run electron/engine/asr` and `npm run typecheck:engine`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): recognition sessions per connection, sharing loaded models`.

---

### Task 5: TTS engines per connection, one per leg

**Files:**
- Modify: `electron/engine/tts/engine.ts` (constructor, `init`, `close`), `electron/engine/tts/handlers.ts`
- Test: `electron/engine/tts/handlers.test.ts`, `electron/engine/tts/engine.test.ts`

**Interfaces:**
- Produces:
  - `new TtsEngine(ledgerKey = 'tts')`: `init` loads with `loadMeasured(plans, this.ledgerKey)`; `close` releases `this.ledgerKey`. `generation`, `nextGeneration` and `ownerConn` go.
  - Wire: `tts_init` takes `leg?: 'speaker' | 'participant' | 'preview'` (absent or anything else = `'speaker'`).
  - Handlers: `state.tts_legs: Map<string, { conn: Conn; eng: TtsEngineLike }>`; `ttsEngineFor(conn)` = `conn.ctx.get('tts_engine')`; engines made by `state.makeTtsEngine ?? ((ledgerKey) => new TtsEngine(ledgerKey))` with `ledgerKey = 'tts|' + leg`. `tts_init` (under `exclusive(state, 'load', …)`): if `tts_legs` holds the leg for another connection, abort that connection's active generation and close its engine, and mark that connection's engine as taken over; close this connection's own previous engine; make, init and register the new one. `set_voice`, `tts_generate`, `tts_cancel` use the connection's engine; a connection whose engine was taken over, or that never ran `tts_init`, gets the existing `notOwner(...)` error. Teardown closes the connection's engine and removes its `tts_legs` row if it is still the row's. `list_tts_voices` passes `listBuiltinVoices` the first loaded engine in `tts_legs` whose `modelId` equals `msg.model`, else `null`.

- [ ] **Step 1: Write the failing tests:**
  - `two legs load two engines, each applying its own voice` (conn A `leg: 'speaker'`, conn B `leg: 'participant'`; `set_voice` on each reaches only its engine);
  - `a new tts_init for a leg closes the other connection's engine for that leg` (and that connection's `tts_generate` now gets `not_owner`);
  - `a preview loads its own engine and leaves the session's legs alone`;
  - `list_tts_voices answers from the loaded engine with that model`;
  - `absent leg is speaker`.
- [ ] **Step 2: Run** `npx vitest run electron/engine/tts`. Expected: new tests FAIL; adapt existing ones that used `state.tts_engine`, `ownerConn` or generations.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run electron/engine` and `npm run typecheck:engine`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): speech engines per connection, one per leg`.

---

### Task 6: The client admits both legs and names each TTS leg

**Files:**
- Modify: `src/providers/local_native/config.ts:56-66,170-200` (`tts.leg`; remove `ONE_SIDE_AT_A_TIME`, `oneSideAtATime`, `admitLocalNative`'s refusal), `transcriptionUnit.ts:95-98`, `translationUnit.ts:109-112`, `speechUnit.ts:36-55,73-76`, `provider.ts:60-66` (admits return `true`)
- Modify: `src/providers/local_native/engines.ts:67-68,150-157`, `adapter.ts:285`, `speechSession.ts:165`, `src/lib/local-inference/native/NativeTtsClient.ts:108-116`, `src/lib/local-inference/native/nativePreviewTts.ts:166`
- Test: `config.test.ts`, `transcriptionUnit.test.ts:129-130`, `translationUnit.test.ts`, `speechUnit.test.ts`, `NativeTtsClient.test.ts`

**Interfaces:**
- Produces: `LocalNativeConfig['tts']` gains `leg: 'speaker' | 'participant'` (= `shared.reversed(context.direction) ? 'participant' : 'speaker'`, set in `buildLocalNative` and the speech unit's `build`). `NativeTtsLike.init(o: { modelId; device; language; variant?; leg?: 'speaker' | 'participant' | 'preview' })`. `NativeTtsClient.init(model?, device?, language?, variant?, leg?)` sends `leg` in `tts_init` when given. The adapter and the speech session pass `config.leg`; the preview passes `'preview'`. `admitLocalNative`, `admitNativeTranscription`, `admitNativeTranslation`, `admitNativeSpeech` return `true` for one or two legs (keep the functions: `provider.ts` dispatches on them).

- [ ] **Step 1: Write the failing tests:** each unit's admit test becomes `admits both legs` (`toBe(true)` for `{ speaker, participant }`); `config.test.ts`: `the participant leg's speech config says leg participant`; `speechUnit.test.ts`: same for the speech-only unit; `NativeTtsClient.test.ts`: `init sends the leg it is given`.
- [ ] **Step 2: Run** `npx vitest run src/providers/local_native src/lib/local-inference/native`. Expected: FAIL.
- [ ] **Step 3: Implement**; remove the refusal constants and their old tests.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc --noEmit -p .` (the repo's client typecheck; count errors in changed files only — the baseline has unrelated errors). Expected: PASS; no new type errors in changed files.
- [ ] **Step 5: Commit** `feat(local-native): run both sides`.

---

### Task 7: The participant leg speaks with the default voice

**Files:**
- Modify: `src/providers/local_native/voice.ts` (new `applyParticipantVoice`), `adapter.ts:275-300` (`loadTts`), `speechSession.ts:150-180` (`open`)
- Modify: `src/lib/local-inference/sessions/speech.ts:10,24-29` (`TtsUnavailableCode`, `ttsMissing`), `src/lib/view/noticeText.ts:156-159`, `src/lib/view/noticeActions.ts:37-42`, `src/lib/diagnostics/clientDiagnostics.ts:46-50`, all 47 `src/locales/*/translation.json` (`notices.participant_tts_needs_clip`)
- Test: `voice.test.ts`, `adapter.test.ts`, `speechSession.test.ts`, `src/lib/view/noticeText.test.ts`, `noticeActions.test.ts`

**Interfaces:**
- Consumes: `config.tts.leg` (Task 6), `defaultTtsVoice` (`nativeCatalog.ts:131`), `requiresVoiceClip`.
- Produces:
  - `applyParticipantVoice(tts: NativeTtsLike, config: TtsConfig, language: string, host: NativeHost): Promise<AppliedVoice>`: if the capability's `builtin === 'named'`, `defaultTtsVoice(language, await host.listVoices(config.modelId))`; a non-empty result is applied with `tts.setVoice(name)` and returned as `{ voice: 'builtin:<name>' }`; otherwise nothing is applied and it returns `{ voice: '' }`. It never reads `config.voice` and never applies a clip.
  - `loadTts` / `open`: for `leg === 'participant'`, the voice-clip gate is `requiresVoiceClip(capability)` alone (a stored clip does not count); when it holds, the leg goes text only and says once `{ code: 'participant_tts_needs_clip', message: ttsMissing('participant_tts_needs_clip', target), params: { target } }` instead of `tts_degraded`; else after `init`, `applyParticipantVoice` replaces `applyVoiceOrExplain`. The speaker leg is unchanged.
  - `TtsUnavailableCode` adds `'participant_tts_needs_clip'`; English text (in `ttsMissing`, `noticeText.ts`, `en/translation.json`): `Translation I hear is text only: this speech model needs a voice clip. Choose one with built-in voices for {{target}}.`; zh_CN: `我听到的翻译只显示文字：这个语音模型需要声音片段。请为{{target}}选一个自带声音的语音模型。`; ja: `自分に聞こえる翻訳は文字のみです: この音声モデルには音声クリップが必要です。{{target}}用に内蔵の声を持つ音声モデルを選んでください。` The other 44 locales in their own language. `noticeActions`: maps to the `participant` leg. `clientDiagnostics`: `{ severity: 'warning' }`.

- [ ] **Step 1: Write the failing tests:**
  - `voice.test.ts`: `participant voice is the language's default built-in, whatever is stored` (stored `custom:3`, voices list with an `en` default `Bella`: `setVoice('Bella')`, no clip read); `participant voice on a model without named voices applies nothing`;
  - `adapter.test.ts` and `speechSession.test.ts`: `a participant leg on a clip-only model is text only and says participant_tts_needs_clip once, even with a stored clip`; `a speaker leg still applies the stored voice`;
  - `noticeText.test.ts`: the existing every-locale and every-code checks cover the new key once it is in `noticeText.ts`.
- [ ] **Step 2: Run** `npx vitest run src/providers/local_native src/lib/view src/lib/diagnostics`. Expected: FAIL.
- [ ] **Step 3: Implement**, including the 47 locale entries placed next to `participant_tts_over_budget`.
- [ ] **Step 4: Run** the Step 2 command, then the whole suite `npx vitest run`. Expected: PASS (record the test count).
- [ ] **Step 5: Commit** `feat(local-native): the other side speaks with the default voice`.

---

### Task 8: Real runs on LittleBlack with a local native 1.9.0

**Files:**
- Modify: `docs/superpowers/specs/2026-12-12-native-two-legs-design.md` ("Measured": add the two-leg results)
- Scratch (not committed): `resources/native` staged from the local archive; a temporary `nativeVersion` and hash.

- [ ] **Step 1: Build the Vulkan archive locally.** `native/ci/vulkan-toolchain.sh ~/vk-prefix`, then `VULKAN_SDK=~/vk-prefix CMAKE_PREFIX_PATH=~/vk-prefix SOKUJI_SKU=linux-arm64 native/ci/build.sh vulkan manylinux_2_35_aarch64`. Expected: ctest green and `native/build/archive/sokuji-native-linux-arm64-v1.9.0.tar.zst`. (If CMake cannot find the Vulkan loader, point `Vulkan_LIBRARY` at `/usr/lib/aarch64-linux-gnu/libvulkan.so.1`.)
- [ ] **Step 2: Stage it.** Temporarily set `nativeVersion` to `1.9.0` and the `linux-arm64` hash in `scripts/native-archives.json` to the archive's sha256, `rm -rf resources/native`, `node scripts/fetch-native.mjs --from native/build/archive`. Expected: `resources/native/contract.json` says `1.9.0`. Do not commit these two files.
- [ ] **Step 3: Rerun the spike with one streaming model shared.** The design's spike script (kept outside the repo, with the executor) with `PART=stream` changed to open both streams on ONE load; record: outputs identical to alone, p90 per chunk, and the device free-memory drop when the second stream opens. Stop and report if that drop is over 256 MB.
- [ ] **Step 4: Two-leg sessions in the app** (`npm run electron:dev`), ja↔en, mode "Both", speech on for both legs, live text on: (a) default models (Cohere Transcribe 2, Hunyuan-MT2 1.8B, MOSS-TTS-Nano); (b) Voxtral Realtime as recognizer. Play a two-voice recording with overlapping speech into the two sources. Record per leg: text and translation in the right language, the other side's voice is the default (not the stored clip), live text stays on, memory after both legs are ready vs one leg, and start-to-ready time for one leg and two legs (Review Focus 5). Also: switch to "Me" mid-session (the other leg's model stays only as long as it is used), and reload the window once during a two-leg session (no double load in the engine log).
- [ ] **Step 5: Restore** `package.json` and `scripts/native-archives.json` (`git checkout -- package.json scripts/native-archives.json`), add the results to the design's "Measured" section, commit `docs(native): two-leg measurements`.

---

### Task 9: Release native 1.9.0 and pin it (owner's OK at each outward step)

- [ ] **Step 1: Ask the owner** to push the tag `native-v1.9.0` to `kizuna-ai-lab/sokuji` (from the branch's Task 1 commit, which builds and publishes a prerelease). Wait for the OK.
- [ ] **Step 2: Push the tag; wait for native-build** (all five lanes green, prerelease published with `manifest.json`).
- [ ] **Step 3: Pin it.** `package.json` `nativeVersion` → `1.9.0`; `scripts/native-archives.json` → the five hashes from the release's `manifest.json`. `rm -rf resources/native && node scripts/fetch-native.mjs` (downloads and checks the hash). Run `npx vitest run` and `npm run typecheck:engine`. Commit `feat(native): use native 1.9.0`.
- [ ] **Step 4: Ask the owner** to run one two-leg session on the Windows machine that reproduced the refusal (a build from this branch), and to OK opening the PR `feat/native-two-legs` → `main` on `kizuna-ai-lab/sokuji`.
- [ ] **Step 5: On the OK,** push the branch and open the PR (title `feat: Local Native runs both sides (native 1.9.0)`), body: what changes, the measurements, the test count, a test plan with the Windows check, ending with the Claude Code attribution line.
