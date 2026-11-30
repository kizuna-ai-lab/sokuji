# Local Native speech that plays while it is generated — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Local Native speech card whose audio.cpp family streams starts playing a sentence as early as it can without running dry, with measured time to first audio, stall-free playback, streaming accuracy and cancel safety per card, ready to ship in the next native release together with batch 3.

**Architecture:** In the engine, `synth_streaming` installs a sink on push sessions and pulls pull sessions, forwards both `audio_output` and `named_audio_outputs`, and cancels a push session by throwing a private exception from the sink. A new `sk_tts_options.mode` (ABI 3) picks offline or streaming at load. `FamilyInfo.streaming` turns on for every family whose spec lists streaming, except OmniVoice. The Electron engine converts each sentence's chunks through one stateful speexdsp resampler and coalesces them (the first at once, then 250 ms blocks). In the renderer, `SpeechPacer` holds a sentence's chunks until the queued audio covers the estimated remaining generation. The bench harness records latency traces, streaming accuracy and cancel-then-resume. A TS replay runs the traces through the app's own coalescer and pacer to score the stutter bar.

**Tech Stack:** C++17 (audio.cpp v0.9.6 on ggml 1.1.1, ctest), Node-API addon (vendored speexdsp, node:test), TypeScript (Electron engine, React renderer, vitest, tsx scripts), Python 3 (ctypes binding, bench harness, pytest).

**Spec:** `docs/superpowers/specs/2026-11-30-tts-streaming-design.md` (approved, card a52f23a2; "design §n" below). Its facts with file:line: `/home/jiangzhuo/.raft/agents/559dd317-4ac9-4dfe-b263-6c5cb413d39a/work/native-ggml1/streaming-facts.md` ("facts §n"). Measurement method and release conventions: `docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md` §8, §11, §12. Shape and conventions: `docs/superpowers/plans/2026-11-30-tts-batch2.md`.

## Global Constraints

- Work in the worktree `/home/jiangzhuo/Desktop/kizunaai/sokuji/.claude/worktrees/native-stream` on branch `feat/native-tts-streaming`. Never `git stash`. Never check out a branch in the main checkout (`/home/jiangzhuo/Desktop/kizunaai/sokuji`); read other branches through worktrees or `git show`.
- TDD every step: write the failing test, run it and watch it fail, implement, run it and watch it pass. Commit once per task; each message ends `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Ledger: `/home/jiangzhuo/.raft/agents/559dd317-4ac9-4dfe-b263-6c5cb413d39a/work/native-ggml1/streaming-ledger/progress.md`, in batch 2's format. Rulings are written as `Ruling: <what> — <why> — cost if wrong: <…>`. A finished task is written as `Task N: complete (commits a..b, tests: <command> → <result line>)`. Every measurement result goes there too.
- audio.cpp stays at `04a37f2e80ff2dbcdd84cc67848a970bd02a73e0` (v0.9.6) and ggml at 1.1.1 (owner, card 40f56c46). Patching audio.cpp needs the owner's go.
- ABI 3: `sk_tts_options` gains a trailing `int32_t mode`. 0 is the family's default, 1 is offline, 2 is streaming. Mode 2 on a family without streaming, or any other value, is `SK_ERR_INVALID_ARGUMENT`. These change in one commit: `SK_ABI_VERSION`, `SK_ABI_VERSION_NUM`, `_ffi.SK_ABI_VERSION`, the Node addon, the Python binding and their tests. The app passes 0. The one exception is a card whose catalog entry says `streaming: false`, which the app passes as 1.
- Streaming families (`FamilyInfo.streaming = true`, design §5.2): `moss_tts_nano supertonic voxcpm1 voxcpm2 qwen3_tts pocket_tts irodori_tts index_tts2 ming3_tts m5_tts_voiceclone m5_tts_customvoice zonos3 audio8_tts lfm3_audio kokoro_tts dots_tts_soar dots_tts_mf vibevoice vibevoice_7b plapre lfm2_audio_en lfm2_audio_ja neutts`. `omnivoice` becomes offline. The ten other rows stay offline.
- Engine delivery (design §5.1):
  - Push sessions (`StreamingOutputKind::FinalResult`) get the sink and are never pulled.
  - Pull sessions (`PullEvents`) get no sink and are pulled.
  - Both forward `audio_output` and every `named_audio_outputs` entry.
  - If no chunk arrived, `finish_stream()`'s audio is delivered once.
  - A cancel throws a private exception from the sink, returns `SK_ERR_CANCELLED`, then clears the sink and calls `reset()`.
- App:
  - The first chunk goes to the renderer at once; later chunks are coalesced to 250 ms (6000 samples at 24 kHz).
  - One stateful resampler serves each sentence and is flushed at its end.
  - The pre-buffer never holds a sentence past its end (design §5.4).
  - The length estimate is per writing system.
- Five platforms: linux x64/arm64 Vulkan, Windows Vulkan, macOS arm64 Metal and macOS x64 CPU. `native-build` must stay green on all of them.
- Load rule (owner): never pin the CPU.
  - Builds run as `nice -n 19 cmake --build … -j 8`.
  - Every measurement job runs at `nice -n 19`, one at a time, each cell under `SK_BENCH_CELL_MINUTES` (default 30), CPU cells on `SK_BENCH_THREADS` (default 8).
  - Stagger with batch 3: never start a job while a batch-3 job is using the same machine.
  - Run jobs in rounds of at most about 2 hours, checked at least every 30 minutes, and never leave them running unattended for hours.
- Machines:
  - BigBlack (`ssh jiangzhuo@192.168.1.13`, dedicated clone `~/sokuji-speed`, i7-14700F + RTX 4070 SUPER): latency and the stutter bar, on CPU and on Vulkan.
  - GB10 (LittleBlack, this machine): streaming accuracy with Soniox on its Vulkan device; cancel-then-resume and the app session on its CPU.
- No card, language or family changes silently. A flagged family (design §5.6a) goes into the release report with its numbers and a recommendation, and the native release waits for the owner's ruling.
- Outward acts:
  - Authorised: pushing `feat/native-tts-streaming` to `kizuna-ai-lab/sokuji` and dispatching `native-build` on it (no tag, no PR).
  - Need the owner's go: a tag and a PR. Those steps say **ask the owner** and stop. Asking Sophie (the Mac agent) for a Metal check is routine teamwork, as in batches 1-2, and needs no go.
  - Nothing is posted to a third-party repository (audio.cpp included).
- Shorthands used in the steps (all from the worktree root):
  - `NB` = `nice -n 19 cmake --build native/build/cpu -j 8 && cmake --install native/build/cpu --prefix native/build/cpu/stage --component sokuji && cmake --install native/build/cpu --prefix native/build/cpu/stage --component sokuji_node`
  - `NT "<re>"` = `bash -c 'cd native && source ci/ops-env.sh >/dev/null 2>&1; nice -n 19 ctest --test-dir build/cpu --output-on-failure -R "<re>"'` (model-backed tests skip without their model)
  - `PY "<expr>"` = `bash -c 'cd native && source ci/ops-env.sh >/dev/null 2>&1; SOKUJI_NATIVE_DIR=$PWD/build/cpu/stage nice -n 19 ~/.cache/sokuji-native-tests/venv/bin/python -m pytest python/tests -q -k "<expr>"'`
  - `BT` = `~/.cache/sokuji-native-tests/bench-venv/bin/python -m pytest native/tests/bench -q`
  - `VT <paths>` = `npx vitest run <paths>`

## Review Focus

1. **Barge-in while a sentence is held or mid-stream** (the user talks over the voice). Nothing of the cancelled sentence plays afterwards: not from the pacer's hold, not from the engine's coalescing buffer, not from the resampler's tail. The next sentence plays from its first word. Pinned in Tasks 7 and 10.
2. **A translation of several sentences.** Sentence 2 generates while sentence 1 still plays. Its hold counts what sentence 1 still has queued, so it follows without a gap whenever generation keeps up, and it never stalls inside itself. Pinned in Tasks 9 and 10.
3. **MOSS-TTS-Nano, the default card**, which streams stereo 48 kHz frames. Each chunk is downmixed, then resampled by one resampler for the whole sentence. The streamed audio equals the one-shot conversion of the joined audio: same length, no clicks at joins. Pinned in Tasks 6 and 7.
4. **A load that reported no `rtf`** (a failed or skipped bench, an older cache). The pacer assumes the slow default (8) and holds the sentence as it would for a slow card. It never treats an unknown card as fast. Pinned in Task 9.
5. **Text the length estimate misjudges** (numbers read out, Thai or Arabic, a runaway that keeps talking). Audio received past the estimate leaves the remaining time at zero, never negative or NaN; the decision stays finite; and the sentence plays at the latest when it ends. Pinned in Task 9.

## File Structure

New:
- `src/lib/local-inference/native/speechTiming.ts`: the sentence-length estimate per writing system and the assumed rtf. Shared by `NativeTtsClient`'s budget and the pacer.
- `src/providers/local_native/preBuffer.ts`: the pre-buffer rule (pure functions) and `SpeechPacer`, the per-translation holder that `speakNative` drives.
- `electron/engine/tts/coalesce.ts`: the engine's chunk coalescer.
- `scripts/tts-bench/{replay,seamMetric,seams}.ts`: offline tools over the harness's recordings. The replay runs the app's own coalescer and pacer; the seam script runs the addon's resamplers.
- `native/tests/bench/{latency-traces,stutter,seams}.json`: measurement outputs, reviewed like code.

Modified files are listed in each task's **Files** block. Existing large files keep their layout. The engine's per-family rules stay in `sk_tts_request.{h,cpp}`, and `sk_tts.cpp` only applies them.

---

## Phase 1 — Engine

### Task 1: Merge `feat/native-ggml1` and set up the worktree

**Files:** the merge brings 122ba2e6f (`package.json` `nativeVersion` 1.4.0, `scripts/native-archives.json`, a comment in `sokuji_native.h`). Create the ledger.

- [ ] **Step 1:** `git merge --no-edit feat/native-ggml1`. Expected: one merge commit; `git log --oneline -4` lists 122ba2e6f; `node -p "require('./package.json').nativeVersion"` prints `1.4.0`.
- [ ] **Step 2:** Create the ledger with a header naming this plan, the spec, the owner's approval (card a52f23a2) and the merge commit.
- [ ] **Step 3:** Run `npm ci`. Configure two trees with `-DCMAKE_BUILD_TYPE=Release`: `native/build/cpu` (`-DSOKUJI_GPU=none`) and `native/build/vk` (`-DSOKUJI_GPU=vulkan`). Build both with the `NB` pattern.
- [ ] **Step 4:** Baseline, which must pass before any change:
  - `NT "test_tts_request|test_tts$|test_node_addon|test_common"`
  - `PY tts`
  - `VT electron/engine src/providers/local_native src/lib scripts/tts-catalog`
  - `npm run -s typecheck:engine`
  - `BT`

  Ledger the result lines. The merge commit is this task's commit.

### Task 2: Choose the mode at load (ABI 2 → 3)

**Files:**
- Modify `native/include/sokuji_native.h`:
  - `SK_ABI_VERSION 3`, the mode enum and `sk_tts_options.mode`.
  - The TTS comment block: "offline or streaming per the family or `opts.mode`".
  - The `caps.streaming` comment: "the handle's mode".
- Modify `native/CMakeLists.txt` (`SK_ABI_VERSION_NUM 3`).
- Modify `native/src/sk_tts_request.{h,cpp}` (`choose_mode`) and `native/src/sk_tts.cpp`.
- Modify `native/python/sokuji_native/{_ffi,__init__}.py`, `native/node/src/tts.cpp` (`LoadJob`, `TtsLoad`) and `native/node/index.d.ts`.
- Test: `native/tests/test_tts_request.cpp`, `native/tests/test_tts.cpp`, `native/node/test/tts.test.mjs`, `native/python/tests/test_sokuji_native.py`.

**Interfaces:**
```c
#define SK_ABI_VERSION 3
enum { SK_TTS_MODE_DEFAULT = 0, SK_TTS_MODE_OFFLINE = 1, SK_TTS_MODE_STREAMING = 2 };
typedef struct sk_tts_options { const char *family; const char *language; int32_t mode; } sk_tts_options;
```
```cpp
namespace sk::tts {
struct ModeChoice { bool streaming = false; std::string error; };   // error non-empty ⇒ SK_ERR_INVALID_ARGUMENT
ModeChoice choose_mode(const FamilyInfo &f, int32_t mode);
}
```
- Errors:
  - `"<family> has no streaming mode"`.
  - `"mode must be 0 (the family's default), 1 (offline) or 2 (streaming), got <n>"`.
  - `sk_tts_load` prefixes both with `sk_tts_load: `.
- `sk_tts::streaming_mode` (bool) is set from `choose_mode` in `sk_tts_load` right after `find_family`, before the library lock and any file access.
- `streaming_mode` replaces every read of `info->streaming` in `sk_tts.cpp`:
  - the session `RunMode`;
  - the offline/streaming interface check;
  - `plan_for`'s `streaming_session` (voxcpm2's `retry_badcase`);
  - `sk_tts_capabilities`;
  - `sk_tts_synth`'s dispatch.
- Python:
  - `_ffi.SK_ABI_VERSION = 3`.
  - `_ffi.sk_tts_options._fields_` gains `("mode", c_int32)`.
  - `sokuji_native.TTS_MODE_DEFAULT, TTS_MODE_OFFLINE, TTS_MODE_STREAMING = 0, 1, 2`.
  - `sokuji_native.tts_load(path, family, device=None, language=None, mode=0)`.
- Addon:
  - `ttsLoad(path, deviceIndex, { family, language?, mode?: 0 | 1 | 2 })`.
  - Read with `Int32Option`. Any other value is a TypeError `ttsLoad: opts.mode must be 0, 1 or 2` (the `flashAttn` pattern).

- [ ] **Step 1: Write the failing tests.**
  - `test_tts_request`:
    - `cosyvoice3`: `choose_mode(…, 0).streaming == false` and `(…, 1).streaming == false`; `(…, 2).error` contains `cosyvoice3 has no streaming mode`.
    - `supertonic`: modes 0, 1 and 2 give `streaming` `true`, `false` and `true`.
    - `supertonic` modes `3` and `-1` give an error containing `mode must be`.
  - `test_tts.cpp`, after the supertonic block:
    - A second supertonic handle with `mode = 1` reports `caps.streaming == false`.
    - On that handle, the existing 330-character paragraph gives exactly 1 callback, rate 44100 and samples > 0.
    - `mode = 3` is refused with `SK_ERR_INVALID_ARGUMENT`.
  - `tts.test.mjs`:
    - `ttsLoad('/nonexistent-tts-dir', null, { family: 'cosyvoice3', mode: 2 })` rejects with status −1, message `/has no streaming mode/`.
    - `{ family: 'supertonic', mode: 3 }` throws a TypeError synchronously.
    - Supertonic with `mode: 1` reports `capabilities.streaming === false` and makes one `onAudio` call for the long text.
  - Python:
    - `test_tts_mode_is_checked_before_the_model_loads`: `tts_load('/nonexistent', 'cosyvoice3', mode=2)` raises `NativeError` with status −1.
    - `test_tts_supertonic_offline_mode`: `mode=1` gives `not caps.streaming` and exactly one `on_chunk` call.
- [ ] **Step 2:** Run `NB`. Expected: the build fails (`choose_mode` and `mode` are unknown).
- [ ] **Step 3:** Implement the interfaces above. Bump all three ABI numbers; the CMake check at `native/CMakeLists.txt:14-20` passes once the header and CMake agree.
- [ ] **Step 4:** Run `NB && NT "test_tts_request|test_common|test_tts$|test_node_addon" && PY "mode or supertonic"`. Expected: all pass, and `native/build/cpu/stage/contract.json` says `"abi": 3`.
- [ ] **Step 5: Commit** `feat(native)!: choose offline or streaming speech at load (ABI 3)`.

### Task 3: Every family whose spec streams opens a streaming session; OmniVoice offline

**Files:**
- Modify `native/src/sk_tts_request.cpp`: the `strm` column of `kFamilies`, and the comment above it (the design §5.2 rule and the OmniVoice reason).
- Modify `native/include/sokuji_native.h` (the `caps.streaming` comment lists the rule, not four names) and `native/README.md` (the TTS paragraph at lines 214-245: which families stream; one event per frame or text chunk; cancel by the sink).
- Test: `native/tests/test_tts_request.cpp`, `native/tests/test_tts.cpp`, `native/node/test/tts.test.mjs`, `native/python/tests/test_sokuji_native.py`.

**Interfaces:**
- Consumes Task 2's `mode` (tests pin offline blocks with `mode = 1`).
- Produces the streaming family list of the Global Constraints.
- Until Task 4, a push family streams through today's loop and gets one buffer from the `finish_stream` fallback.

- [ ] **Step 1: Write the failing tests.**
  - `test_tts_request` `the streaming families are the spec's, OmniVoice aside`: the names in `valid_family_names()` whose `find_family(name)->streaming` is true equal exactly the 23 names of the Global Constraints.
  - `test_tts.cpp`:
    - The existing moss block loads with `moss_opts.mode = 1`, keeping its one-call offline assertions.
    - A default-mode moss handle reports `caps.streaming == true`.
  - `tts.test.mjs`:
    - The moss block loads with `mode: 1`, keeping `chunks.length === 1`.
    - A default load reports `capabilities.streaming === true`.
  - Python:
    - `test_tts_moss_offline_and_clone` loads with `mode=1`.
    - `STREAMING_FAMILIES` is the same 23 names.
    - `test_tts_batch1_family_speaks_on_cpu` asserts `caps.streaming == (family in STREAMING_FAMILIES)`.
- [ ] **Step 2:** `NB && NT test_tts_request`. Expected: fails (moss, qwen3_tts, … still offline; omnivoice still streams).
- [ ] **Step 3:** Set the flags; update the two comments and the README paragraph.
- [ ] **Step 4:** `NB && NT "test_tts_request|test_tts$|test_node_addon" && PY tts`. Expected: passes. CI's kokoro row now reports streaming.
- [ ] **Step 5: Commit** `feat(native): every speech family whose spec streams opens a streaming session; OmniVoice offline`.

### Task 4: Deliver every chunk as it is made

**Files:**
- Modify `native/src/sk_tts.cpp` (`synth_streaming`).
- Test: `native/tests/test_tts.cpp`, `native/node/test/tts.test.mjs`, `native/python/tests/test_sokuji_native.py`.

**Interfaces:**
- `sk_status synth_streaming(sk_tts *, const rt::TaskRequest &, sk_audio_cb, void *)`, plus a file-local `struct StreamCancelled {};`.
- The behaviour is the Global Constraints' engine-delivery line. The facts §4 body is the reference; it is modelled on `AC/app/streaming/streaming.cpp:117-144`.
- `pull` is `t->streaming->streaming_policy().output == rt::StreamingOutputKind::PullEvents`.
- The sink is set after `prepare` and before `start_stream`. A pull session gets an empty `StreamEventCallback{}`.
- Empty buffers are never delivered.
- If the callback returned false, the status is `SK_ERR_CANCELLED` even when a family rewraps the throw (voxcpm2), because the local flag decides.
- `set_stream_event_sink(nullptr)` and `reset()` always run afterwards, in their own try/catch, as today's `reset()` does.
- The sink runs on the `sk_tts_synth` caller thread under `t->mutex`, where `cb` runs today; the non-recursive-lock rule is unchanged.

- [ ] **Step 1: Write the failing tests.**
  - `test_tts.cpp` moss, default mode, text `"Hello from MOSS. This sentence streams in frames."`:
    - `calls >= 2`, `rate == 48000`, `channels == 2`, `rate_consistent`.
    - The streamed seconds are within ±10 % of the same text on the `mode = 1` handle. A push also pulled would double them.
    - `cancel_after_first` returns `SK_ERR_CANCELLED` with exactly 1 call.
    - The same text again gives the same sample count and every sample equal to the first streamed run.
  - `test_tts.cpp` supertonic: the 330-character paragraph through the default handle equals the `mode = 1` handle's output (same count, every sample within 1e-6). This guards the pull path, so it passes before and after.
  - `tts.test.mjs` moss, default mode:
    - At least 2 `onAudio` calls.
    - Aborting from inside the first `onAudio` rejects with −5.
    - The next synth resolves with at least 2 calls.
  - Python:
    - `test_tts_moss_streams_cancels_and_resumes`: at least 2 chunks; an `on_chunk` returning `False` raises `NativeError` status −5; then `np.array_equal` with the first run.
    - `test_tts_streaming_family_delivers_chunks` (local models, parametrised over the streaming rows with a two-sentence text of about 100 characters in the row's language): every family gives at least 1 chunk. Frame families give at least 2: moss, qwen3, pocket, m5 ×2, ming3, zonos3, lfm3, lfm2 ×2, neutts, voxcpm1, voxcpm2, dots ×2, vibevoice. The lfm2 and lfm3 rows pin the pull-with-`audio_output` path that delivers nothing today.
- [ ] **Step 2:** `NB && NT test_tts$`. Expected: fails (moss delivers 1 call through the fallback).
- [ ] **Step 3:** Rewrite `synth_streaming` as above.
- [ ] **Step 4:** `NB && NT "test_tts$|test_node_addon" && PY "moss or streaming or supertonic"`. Expected: passes. Ledger the local streaming rows' chunk counts.
- [ ] **Step 5: Commit** `feat(native): speech families deliver each chunk as it is made; a cancel stops push families`.

### Task 5: Op recordings cover both modes

**Files:**
- Modify `native/tests/record_common.h` (`record_family`).
- Re-record `native/src/ops/tts-*.ops` for every family whose mode changed or now streams. The engine-family files: moss_tts_nano, supertonic, voxcpm1, voxcpm2, qwen3_tts, pocket_tts, irodori_tts, index_tts2, ming3_tts, m5_tts, zonos3, audio8_tts, lfm3_audio, kokoro_tts, dots_tts, vibevoice, plapre, lfm2_audio, neutts, omnivoice.
- Test: `native/tests/test_ops_coverage.cpp` (unchanged; it calls `record_family`).

**Interfaces:**
- For a streaming family, `record_family`'s tts branch runs load + synth + unload twice inside one `sk_record_begin`/`sk_record_end` capture: first with `mode = 1`, then `mode = 2`. The shipped recording is then the union of both graphs, as translate's two flash-attention settings are.
- Offline families record once with `mode = 1`.
- *(Ruling: a card can run either way (its catalog switch, Task 8), so the device op check must cover both graphs.)*

- [ ] **Step 1:** Configure `native/build/record-vk` (`-DSOKUJI_RECORD_OPS=ON -DSOKUJI_GPU=vulkan`) and build it with `nice -n 19 … -j 8`. Run `bash native/ci/ops-env.sh ctest --test-dir native/build/record-vk -R test_ops_coverage`. Expected: DIFF for the families whose recorded mode changed in Task 3. That is the failing test.
- [ ] **Step 2:** Change `record_family` as above. The test still DIFFs; ledger the per-family lines.
- [ ] **Step 3:** Re-record each family listed above on GB10 Vulkan with `build/record-vk/lib/record_ops`, one at a time at `nice -n 19`. Follow `native/README.md` "Bumping a pin" step 5 for checkpoints that share a key (`--merge`).
- [ ] **Step 4:** The coverage test passes. On GB10, check the `deviceSupportsOps` verdict for every TTS family, before download (`RUNG_FALLBACK_DTYPES`) and after (the recordings' `dtypes-in-file`), as batch 2 did. Expected: all supported, except neutts (refused, as before). Ledger any new refusal; it is a flagged family.
- [ ] **Step 5: Commit** `test(native): speech op recordings hold the offline and the streaming graph`.

### Task 6: Addon: a resampler that keeps its state across chunks

**Files:**
- Modify `native/node/src/resample.cpp` (class `Resampler`, registered beside `resample`) and `native/node/index.d.ts`.
- Test: `native/node/test/resample.test.mjs`.

**Interfaces:**
```ts
export class Resampler {
  constructor(channels: number, fromRate: number, toRate: number);   // same argument checks as resample()
  process(pcm: Float32Array): Float32Array;   // interleaved in and out; fewer frames than the ratio early on (filter delay)
  flush(): Float32Array;                      // the tail: total output = round(totalFrames · to / from) per channel
}
```
- speexdsp quality 10 with `skip_zeros`.
- `flush` feeds `input_latency` zeros and cuts to the `resample()` length rule (half up). After `flush`, `process` and `flush` throw `Resampler: flushed`.
- At the same rate, `process` returns a copy and `flush` returns an empty array.

- [ ] **Step 1: Write the failing tests.**
  - `a Resampler fed 80 ms chunks equals resample() of the whole`: `sine(440, 48000, 1.0)` in 3840-frame chunks, then `flush()`. The concatenation has 24000 samples, and its max |difference| from `resample(whole, 1, 48000, 24000)` is below 1e-5.
  - `no seam at the joins`: SNR > 60 dB against `sine(440, 24000, 1.0)` in ±240 samples around every 1920-sample join.
  - `stereo 44.1 kHz in uneven chunks` (1000, 3333, 7 and the rest of 1 s): both channels keep SNR > 60 dB, and the total length is `round(frames · 24000 / 44100)` per channel (Review Focus 3).
  - `flush then process throws`.
  - `same rate copies`.
  - Bad arguments, as for `resample`.
- [ ] **Step 2:** `NB && NT test_node_addon`. Expected: fails (`Resampler` is not a constructor).
- [ ] **Step 3:** Implement it with one `SpeexResamplerState` per instance, freed by the finalizer.
- [ ] **Step 4:** `NB && NT test_node_addon` passes.
- [ ] **Step 5: Commit** `feat(native): a stateful resampler for streamed speech`.

## Phase 2 — App

### Task 7: Engine: one resampler per sentence, coalesced chunks

**Files:**
- Create `electron/engine/tts/coalesce.ts` and `coalesce.test.ts`.
- Modify `electron/engine/tts/dsp.ts`, `electron/engine/tts/engine.ts` (`generateStream`) and `electron/engine/test/fakeNative.ts` (a scripted `Resampler`).
- Test: `electron/engine/tts/dsp.test.ts`, `electron/engine/tts/engine.test.ts`.

**Interfaces:**
```ts
// dsp.ts
export interface StreamResampler { process(pcm: Float32Array): Float32Array; flush(): Float32Array }
// dspSeams.resampler(channels, fromRate, toRate): StreamResampler — default `new (native.module().Resampler)(…)`
export function toInt16Bytes(x: Float32Array): Uint8Array;   // today's clip/scale/truncate step, shared with toInt16_24kMono
export class StreamConverter {            // one sentence: any family's chunks → 24 kHz mono int16 LE
  push(pcm: Float32Array, channels: number, rate: number): Uint8Array;   // downmix, then the stream's resampler
  flush(): Uint8Array;                                                    // the resampler's tail
}
// coalesce.ts
export const COALESCE_S = 0.25;
export class Coalescer {                  // over int16 LE bytes
  constructor(targetSamples = COALESCE_S * TARGET_RATE);
  push(bytes: Uint8Array): Uint8Array[];  // the first non-empty chunk at once; then one block per ≥ targetSamples held
  flush(): Uint8Array | null;             // what is held at the end
}
```
- A chunk at 24 kHz never builds a resampler.
- When a chunk's rate differs from the stream's current rate, `push` flushes the old resampler into its output first, then starts a new one.
- `generateStream` makes one `StreamConverter` and one `Coalescer` per call (one call is one sentence).
- At the stream's end it sends `converter.flush()` through the coalescer and then `flush()`, then `tts_done`.
- On abort it sends nothing more (held audio and the resampler tail are dropped) and still sends `tts_done`.
- On a synthesis failure it sends what is held, then the error (today the renderer has every chunk made before a failure).

- [ ] **Step 1: Write the failing tests.**
  - `coalesce.test.ts`:
    - The first push of 2000 samples is returned at once.
    - Then 2000, 2000 and 2000 return `[]`, `[]` and one 6000-sample block.
    - A 10000-sample push after the first goes whole.
    - An empty push returns `[]` and does not count as the first.
    - `flush` returns the rest, or `null` when nothing is held.
  - `dsp.test.ts`, with a stateful decimator fake for 48000 → 24000 (it keeps every other frame across calls and carries an odd leftover):
    - Five uneven stereo 48 kHz chunks through `StreamConverter` equal `toInt16_24kMono(joined, 2, 48000)` with the one-shot fake (Review Focus 3).
    - 24 kHz mono equals `toInt16_24kMono` bit for bit.
    - A 16 kHz chunk after 48 kHz ones flushes the 48 kHz resampler first.
  - `engine.test.ts`:
    - `ten 80 ms chunks reach the renderer as the first one, then 250 ms blocks`: 10 × 1920 samples at 24 kHz give message sizes [1920, 7680, 7680, 1920] and `totalSamples` 19200.
    - `an abort drops what is held and the resampler tail` (Review Focus 1): three 48 kHz chunks; abort after the first send. Only one `tts_chunk` is sent and `tts_done.totalSamples` counts only it. The next `generateStream`'s first message equals a fresh conversion of its first chunk.
    - `stereo 48 kHz chunks equal the one-shot conversion` (Review Focus 3).
    - `a failure sends what is held, then the error`.
    - Update the existing streaming cases: their `resample` stand-in becomes a stateful `resampler`; `resamples each chunk at its own rate` sums to 12000.
- [ ] **Step 2:** `VT electron/engine/tts`. Expected: the new cases fail.
- [ ] **Step 3:** Implement `coalesce.ts`, `StreamConverter` and the `generateStream` changes.
- [ ] **Step 4:** `VT electron/engine/tts && npm run -s typecheck:engine` passes.
- [ ] **Step 5: Commit** `feat(engine): stream speech through one resampler per sentence, coalesced to 250 ms`.

### Task 8: Catalog: streaming per card, and the per-card switch back to offline

**Files:**
- Modify `electron/engine/catalog/tts.ts`:
  - `STREAMING_FAMILIES`.
  - Each hand-written row's `streaming`: true for moss, supertonic, qwen3 ×2, pocket ×5, voxcpm1, voxcpm2, irodori and index-tts2.5; false for `omnivoice-0.6b`.
  - `generatedCard(row, ov = cardOverride(row.id))`.
- Modify `electron/engine/catalog/ttsOverrides.ts`, `electron/engine/planner.ts`, `electron/engine/tts/backend.ts` and `electron/engine/test/fakeNative.ts` (`ttsLoad` records `o.mode`).
- Test: `electron/engine/catalog/catalog.test.ts`, `electron/engine/planner.test.ts`, `electron/engine/tts/backend.test.ts`.

**Interfaces:**
- `STREAMING_FAMILIES: ReadonlySet<string>`: the 23 names, commented as "the same list as sk_tts_request.cpp's `FamilyInfo.streaming`".
- `TtsCardOverride.streaming?: false`: the owner's per-card switch back to offline (design §5.6a). A hand-written row is switched with its `streaming: false` option.
- `TtsModel.streaming`: `STREAMING_FAMILIES.has(family)` unless the card switches it off. It drives the "Streaming" tag as today.
- `PlanConfig.ttsMode: 0 | 1`: `STREAMING_FAMILIES.has(m.family) && !m.streaming ? 1 : 0`.
- `TtsConfig` gains `ttsMode`; `backend.load` calls `ttsLoad(path, dev.index, { family, language, mode: config?.ttsMode ?? 0 })`.

- [ ] **Step 1: Write the failing tests.**
  - `catalog.test.ts`, the golden comparison:
    - A `STREAMS_SINCE_PORT` overlay (`moss-tts-nano`, `qwen3-tts-0.6b`, `qwen3-tts-1.7b`, `pocket-tts-{en,de,es,it,pt}`, `irodori-tts-v4-small` and `index-tts2.5` become true; `omnivoice-0.6b` becomes false), commented as the second deliberate change since the port (task #199).
  - `catalog.test.ts`, new cases:
    - `every speech card streams exactly when its family does` (all 40 cards).
    - `STREAMING_FAMILIES` equals the literal 23.
    - `generatedCard(row, { ...ov, streaming: false })` gives `.streaming === false`.
    - The existing `m.streaming` expectations (lines 644-839) follow the rule.
  - `planner.test.ts`:
    - `INERT` gains `ttsMode: 0`.
    - `qwen3-tts-0.6b` gives `ttsMode` 0; `cosyvoice3` gives 0.
    - A `ttsGgufRow(…, 'qwen3_tts', …, { streaming: false })` card gives 1.
  - `backend.test.ts`: `load` passes `mode: 1` for `ttsMode: 1`, and `0` when absent.
- [ ] **Step 2:** `VT electron/engine` fails.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** `VT electron/engine scripts/tts-catalog && npm run -s typecheck:engine` passes. `electron/engine/session.test.ts` runs only with `SOKUJI_NATIVE_DIR` and `HF_HOME`. Run it as batch 2 did, against `native/build/cpu/stage`. If its recorded `tts` catalog reply now differs in `streaming`, apply the same `STREAMS_SINCE_PORT` overlay there.
- [ ] **Step 5: Commit** `feat(engine): speech cards stream with their family; a card can be switched back to offline`.

### Task 9: Renderer: the pre-buffer rule

**Files:**
- Create `src/lib/local-inference/native/speechTiming.ts` and `speechTiming.test.ts`, and `src/providers/local_native/preBuffer.ts` and `preBuffer.test.ts`.
- Modify `src/lib/local-inference/native/NativeTtsClient.ts`: `budgetMs` uses `estimateSpeechSeconds`; `TTS_ASSUMED_RTF` moves to `speechTiming.ts`.

**Interfaces:**
```ts
// speechTiming.ts
export const TTS_ASSUMED_RTF = 8;
export const CHARS_PER_SECOND = { han: 4, kana: 7, hangul: 5, other: 12 };   // set from measurements in Task 16
export function estimateSpeechSeconds(text: string): number;   // Σ per code point 1 / rate of its script
// preBuffer.ts
export const DEFAULT_EXPECTED_CHUNK_S = 0.25;   // electron/engine/tts/coalesce.ts COALESCE_S (Task 13 pins the equality)
// The largest block a family's stream reaches after coalescing; Grow families outgrow "the largest seen" (facts §1).
// Seeded from facts §3; Task 15 sets every family from its traces.
export const EXPECTED_CHUNK_BY_FAMILY: Readonly<Record<string, number>> =
  { qwen3_tts: 0.96, zonos3: 1.07, neutts: 0.5, m5_tts_voiceclone: 0.32, m5_tts_customvoice: 0.32 };
export function expectedChunkS(family: string | undefined): number;   // the table, else the default
export const SAFETY = 1;                // multiplies the deficit; Task 15 sets it from the traces
export interface Arrival { atMs: number; durS: number }
export interface HoldInputs { estimateS: number; rtf: number; previousRate: number | null; expectedChunkS: number;
  arrivals: readonly Arrival[]; heldS: number; aheadS: number }
export function generationRate(i: Pick<HoldInputs, 'rtf' | 'previousRate' | 'arrivals'>): number;   // audio s per wall s
export function shouldStart(i: HoldInputs): boolean;
export function projectPlayback(releases: readonly Arrival[], tailMs?: number, leadS?: number):
  { stalls: number; stallMs: number; tailMs: number };
export interface SentenceReport { waitMs: number | null; firstChunkMs: number | null; chunks: number;
  stalls: number; stallMs: number; rate: number }
export class SpeechPacer {              // one per translation (speakNative call)
  constructor(o: { rtf: number; family?: string; now: () => number; release: (pcm: Int16Array) => void });
  begin(sentence: string): void;
  push(pcm: Int16Array): void;          // holds, or releases in order once shouldStart
  end(): SentenceReport;                // releases what is held
  drop(): void;                         // discards what is held (the sentence was cancelled)
}
```
The rule, an algorithm the signatures leave open. Times are in seconds; `LEAD_S` and `STARVED_S` come from `clipQueue.ts`.
```
rate      = two or more arrivals: Σ durS of arrivals 2..k ÷ (atMs_k − atMs_1)/1000 (∞ when that span is 0);
            else previousRate; else 1/rtf when rtf > 0; else 1/TTS_ASSUMED_RTF
remaining = max(0, estimateS − Σ durS)
deficit   = max(0, remaining / rate − remaining)            // generation still to come beyond the audio still to come
gap       = max(largest durS, expectedChunkS) / rate         // how long the next chunk can take to arrive
start  ⇔  heldS + aheadS ≥ SAFETY · deficit + gap + LEAD_S
```
- `aheadS` is `max(0, tail − now)`, where `tail` is the projected end of everything this pacer released.
- `projectPlayback` mirrors `ClipQueue.enqueue`:
  - a release continues at the tail when `tail > atMs + STARVED_S`, else starts at `atMs + LEAD_S`;
  - a restart counts as a stall only after the sentence's first release.
- `previousRate` is the last finished sentence's rate, when it had two arrivals. *(Ruling, design §7: finished sentences inform the next one's first decision, which then reflects the recognizer and translation load. The load-time `rtf` is measured idle.)*
- The design says "the largest chunk", which is counted here as the time it takes to arrive. *(Ruling: in audio seconds it would hold every card, even ten times faster than real time, for a chunk it does not need.)*

- [ ] **Step 1: Write the failing tests.**
  - `speechTiming`:
    - `'Hello world'` → 11/12; `'你好世界'` → 1.0; `'こんにちは'` → 5/7; `'안녕하세요'` → 1.0; `'Hi 世界'` → 3/12 + 2/4.
    - A 30-character Chinese sentence is three times today's 30/12.
    - Thai, Arabic and emoji text uses the `other` rate and stays finite (Review Focus 5).
    - `budgetMs` grows for CJK text, through `NativeTtsClient`'s existing timeout test.
  - `generationRate`:
    - One arrival with `rtf` 0.5 → 2.
    - `rtf` 0 → 1/8 (Review Focus 4).
    - `previousRate` 1.5 beats `rtf`.
    - Arrivals `(0, .08) (100, .16) (300, .32)` → 1.6.
  - `shouldStart`, with an estimate of 4 s and `expectedChunkS` 0.25:
    - `rtf` 0.1 and a first 80 ms chunk → true ("plays at once").
    - `rtf` 0.97 and a first 80 ms chunk → false; true once `heldS ≥ gap + lead`.
    - `rtf` 2 and a first chunk → false; with `aheadS` 4.5 s → true (Review Focus 2).
    - Received 6 s against the 4 s estimate → finite, and true once `heldS ≥ gap + lead` (Review Focus 5).
  - `expectedChunkS('qwen3_tts')` → 0.96; `expectedChunkS(undefined)` → 0.25.
  - `projectPlayback`:
    - Back-to-back releases give 0 stalls.
    - A release 200 ms after the tail gives 1 stall of 250 ms (200 plus the lead).
  - `SpeechPacer`, with a virtual clock:
    - A fast card releases its first push at once.
    - A slow card releases in arrival order on the push where `shouldStart` flips.
    - A short sentence on a slow card releases nothing before `end()`, then everything in order.
    - `drop()` releases nothing.
    - A second sentence counts the first's projected tail as `aheadS`.
    - `rtf` 0 holds a fast-arriving first chunk.
- [ ] **Step 2:** `VT src/lib/local-inference/native src/providers/local_native/preBuffer.test.ts` fails.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** The same command passes.
- [ ] **Step 5: Commit** `feat(app): a pre-buffer that holds streamed speech only as long as generation needs`.

### Task 10: Renderer: speak through the pre-buffer

**Files:**
- Modify `src/providers/local_native/speech.ts`, `speechSession.ts`, `adapter.ts` and `engines.ts` (`NativeTtsReady` gains `family?: string`, which `NativeTtsClient.init` already returns). Both callers pass `rtf` (`ready?.rtf ?? 0` / `ttsReady.rtf ?? 0`) and `family` from the same ready.
- Test: `src/providers/local_native/speech.test.ts`.

**Interfaces:**
- Consumes Task 9's `SpeechPacer`.
- `speakNative`'s `opts` gains `rtf: number` and `family?: string`.
- In streaming mode, one pacer serves the call; it is built from `opts.rtf` and `opts.family`. Its `release` callback calls `emit.audio(pcm)` and records `{ index, samples }` for the ranges.
- Per sentence: `begin(sentence)`; each chunk calls `push`.
- `isEnded()`, whether inside a chunk, after `generate` or in the catch, means `drop()` and return.
- Otherwise `end()` runs before the ranges are tiled, also after a failure: the partial plays, as today.
- Each finished sentence emits `frame('in', 'local.native.tts.prebuffer', { sentenceIndex, ...report })`.
- One-shot mode is unchanged.

- [ ] **Step 1: Write the failing tests.** The `opts` helper gains `rtf` (default 0.1); the fake `generate` advances the virtual clock between chunks.
  - `a fast card plays its first chunk on arrival`: `emit.audio` is called before the second `onChunk`.
  - `a slow card holds its chunks and plays them in order`: with `rtf` 3, nothing is emitted before the threshold; all chunks are emitted by the sentence's end in order, and the ranges tile them.
  - `a session that ends while chunks are held emits none of them` (Review Focus 1).
  - `the second sentence follows the first without waiting` (Review Focus 2): with `rtf` 0.97, sentence 2's first chunk is emitted on arrival while sentence 1's projected audio is still ahead.
  - `one prebuffer frame per sentence`, carrying `waitMs`, `chunks` and `stalls`.
- [ ] **Step 2:** `VT src/providers/local_native` fails.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** `VT src/providers/local_native src/lib && npx tsc --noEmit -p tsconfig.json` passes.
- [ ] **Step 5: Commit** `feat(app): Local Native speech starts while the sentence is still being generated`.

## Phase 3 — Measurement tools

### Task 11: Harness: latency traces and streaming accuracy

**Files:**
- Modify `native/tests/bench/tts_bench.py`, `native/tests/bench/fleurs.py`, `native/tests/bench/README.md` and `scripts/tts-catalog/dump-cards.ts` (adds `streaming: m.streaming` and `cpuTier: <a cpu deployment exists>`).
- Test: `native/tests/bench/test_bench.py`.

**Interfaces:**
- `fleurs.sample_sentences(lang, n, seed=2026, tsv_path=None, max_chars=200, min_chars=0)`.
- `score()` also returns `ciUpper`.
- CLI:
  - `latency --cards <ids|streaming> --device cpu|vulkan [--k 20]`.
  - `accuracy … --mode offline|streaming`, default `offline`, which keeps the shipped grades' meaning. *(Ruling.)*
  - `report-streaming`.
  - `merge --from <side results.json>`.
- Latency cells:
  - One process per (card, default quant, device, mode ∈ {streaming, offline}); CPU only for `cpuTier` cards.
  - The language is `en` when the card speaks it, else its first language.
  - The texts are `sample_sentences(lang, k, min_chars=60, max_chars=150)`.
- The streaming cell loads with `mode=2` and the card's voice (`_voice`), then warms with `'Hello.'`. `rtf_load` is wall ÷ audio of one synth of `'The weather is lovely today, so I will go for a walk in the park.'` (`electron/engine/accel/bench.ts:129`), the way `measureRtfTts` takes it. Per text it records `{text, wall_ms, chunks: [[t_ms, d_ms], …]}`, where `t_ms` is from the synth start and covers non-empty chunks only.
- The offline cell loads with `mode=1` and records per text `{wall_ms, audio_s}`.
- `results[card@quant].latency[cpu|accelerated] = latency_summary(stream, offline)`, which holds:
  - `lang, k, rtf_load`;
  - medians of `ttfa_ms, wall_ms, offline_wall_ms, audio_s, n_chunks, stall_free_start_ms, stall_ms_if_immediate`;
  - `chunk_ms: {min, median, max}`;
  - `slowdown`, the median of wall ÷ offline wall.

  A dead cell is `{missing: …}` and counts as flagged.
- Traces go to `latency-traces.json` beside the results file, keyed `"<card>@<quant>/<tier>"`. Each entry is `{family, lang, rtf_load, sentences: [{text, wall_ms, offline_wall_ms, chunks}]}`.
- `stall_free_start_ms(chunks) = max_i (t_i − Σ_{j<i} d_j)`.
- `stall_ms_if_immediate(chunks, lead_ms=50)` simulates `ClipQueue` (starved below 2 × 128 / 24000 s).
- Streaming accuracy (`--mode streaming`):
  - Loads with `mode=2`, only on streaming cards.
  - Its texts are `sample_sentences(lang, 20)[:n]`, so they are a subset of the graded ones.
  - Under this mode `--langs` is intersected with the card's languages, falling back to its first language.
  - Cells go to `results[key].accuracy_streaming[lang]` with `mode: 'streaming'`. They also store their traces and `(chars, audio_s)` per sentence under `"<card>@<quant>/accuracy-<lang>"` in the traces file.
  - `pending_langs` matches a cell's `mode`; an absent mode counts as `offline`.
- `streaming_verdict(offline_cell, streaming_cell) → {worse, upper, upper_source}`. `upper` is `ciUpper` when the offline cell has it, else the mirrored `2·error − ciLower`.
- `report-streaming` prints the verdict per card and language.
- `merge` copies `latency`, `cancel` and `accuracy_streaming` sections, and the trace entries, from a side run into the main files.
- `render` never reads `latency`, `cancel` or `accuracy_streaming`.

- [ ] **Step 1: Write the failing tests.**
  - `test_stall_free_start_is_the_latest_start_that_never_runs_dry`: `[(100, 80), (150, 160), (400, 320)]` → 160.
  - `test_playing_at_once_stalls_where_a_chunk_comes_late`: the same trace → 60.
  - `test_latency_summary_takes_medians_and_the_slowdown`.
  - `test_latency_speaks_english_or_the_first_language`.
  - `test_sample_sentences_can_skip_short_ones`.
  - `test_streaming_accuracy_uses_graded_sentences_and_its_own_slot`: subset of the n=20 sample, `accuracy_streaming`, `pending_langs` by mode.
  - `test_the_streaming_verdict_uses_the_offline_interval`: `ciUpper` when present, the mirrored bound otherwise.
  - `test_measurements_never_reach_the_rendered_catalog`.
  - `test_a_side_run_merges_its_new_sections_only`.
- [ ] **Step 2:** `BT` fails.
- [ ] **Step 3:** Implement it; document `latency`, `--mode`, `report-streaming` and `merge` in `README.md`.
- [ ] **Step 4:** `BT && VT scripts/tts-catalog` passes.
- [ ] **Step 5: Commit** `test(bench): latency traces and streaming accuracy for speech cards`.

### Task 12: Harness: cancel-then-resume and the seam check

**Files:**
- Modify `native/tests/bench/tts_bench.py`.
- Create `scripts/tts-bench/seamMetric.ts`, `seamMetric.test.ts` and `seams.ts`.
- Test: `native/tests/bench/test_bench.py`, `scripts/tts-bench/seamMetric.test.ts`.

**Interfaces:**
- `cancel --cards <ids|streaming> --device cpu` runs one cell per card.
  - It loads with `mode=2` and the card's voice.
  - The text is `long_text(lang)`: FLEURS sentences of the latency language, joined until ≥ 330 characters, so text-chunk families (kokoro, plapre, index_tts2) produce two chunks.
  - Run A is `synth(text)`. Then a synth whose `on_chunk` returns `False` must raise `NativeError` status −5; it records `cancel_ms` (first chunk to the raise) and `chunks_before`. Run B is `synth(text)` again.
  - `results[key].cancel.cpu = cancel_verdict(A, B) | {cancel_ms, chunks_before}`.
  - It covers every streaming card. The push families are the ones at risk; the pull ones are a control.
- `cancel_verdict(a, b) → {same: bool, max_diff: float, samples: [len(a), len(b)]}`. `same` means equal shape and `max_diff == 0`.
- The streaming latency cell writes its first sentence's raw chunks to `~/.cache/sokuji-native-tests/bench/seams/<card>@<quant>.<tier>.f32` (float32 interleaved, native rate), with a `.json` holding `{rate, channels, frames: [per chunk]}`.
- `seamRatios(mono: Float32Array, joins: readonly number[], rate: number): number[]`: `|x[j] − x[j−1]|` ÷ the median `|Δx|` over the 10 ms on both sides of `j`, excluding `j`.
- `seams.ts` loads the addon from `SOKUJI_NATIVE_NODE` (`createRequire`). For each capture, after downmix, it computes `{max, median}` of `seamRatios` for three signals:
  - `native`: native-rate joins;
  - `perChunk`: each chunk through `resample()` on its own, joins at the cumulative lengths;
  - `stateful`: one `Resampler`, joins at the cumulative input frames × ratio, rounded.

  It writes `native/tests/bench/seams.json`, keyed `"<card>@<quant>/<tier>"`.

- [ ] **Step 1: Write the failing tests.**
  - `test_cancel_verdict_requires_the_same_audio`.
  - `test_a_long_text_is_long_enough_for_two_text_chunks`.
  - `seamMetric.test.ts`:
    - A 440 Hz sine split at three joins gives every ratio < 1.5.
    - A 0.5 step inserted at one join gives that ratio > 10.
- [ ] **Step 2:** `BT && VT scripts/tts-bench` fails.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** The same command passes.
- [ ] **Step 5: Commit** `test(bench): cancel-then-resume and chunk-join seams for streamed speech`.

### Task 13: Replay: the stutter bar from recorded traces

**Files:**
- Create `scripts/tts-bench/replay.ts` and `replay.test.ts`.
- Output: `native/tests/bench/stutter.json`.

**Interfaces:**
- `replayTrace(sentence: { text: string; wall_ms: number; offline_wall_ms?: number; chunks: [number, number][] }, rtf: number, family?: string) → { startMs: number | null; stalls: number; stallMs: number }`.
  - Engine chunks become 24 kHz sample counts (`d_ms · 24`) and pass through `Coalescer`; each emitted block arrives at the time of the chunk that completed it, and the remainder arrives at `wall_ms`.
  - The arrivals feed a `SpeechPacer` (`rtf`, `family`, `now` = the arrival time, `end()` at `wall_ms`).
  - Its releases go through `projectPlayback`.
- `replayEntry(entry) → { sentences, clean, pass, medianStartMs, medianOfflineMs, worstStartOverOfflineMs }`.
  - `pass` means `clean ≥ sentences − 1` (19 of 20, design §5.6) and every `startMs ≤ offline_wall_ms + 50`.
- `npx tsx scripts/tts-bench/replay.ts [traces.json]` replays every `/cpu` and `/accelerated` latency entry, writes `stutter.json` and prints a table. The `accuracy-<lang>` entries print as a separate, informative block.

- [ ] **Step 1: Write the failing tests.**
  The synthetic sentence is 6 s of audio after a 0.3 s first-chunk delay, in Grow chunks (80, 160, 320, 640, 960 ms, then 960 ms), with an estimate of 6 s.
  - At 0.8× real time with `rtf` 1.25: 0 stalls, and a start of about 4.25 s against an offline wall of 7.8 s.
  - The same trace with `rtf` 0.01 (the pacer believes it fast and starts at once) gives stalls > 0, so the replay sees stalls.
  - At 1.03× real time without a family (expected chunk 0.25 s), the replay reports stalls. With family `qwen3_tts` (0.96 s) it plays clean, starting at about 1.5 s against 6.13 s. This pins why the per-family table exists.
  - A one-chunk sentence (supertonic-like) starts at `wall_ms` with 0 stalls.
  - 19 clean of 20 passes; 18 fails.
  - `DEFAULT_EXPECTED_CHUNK_S === COALESCE_S`.
- [ ] **Step 2:** `VT scripts/tts-bench` fails.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** `VT scripts/tts-bench` passes.
- [ ] **Step 5: Commit** `test(bench): replay recorded speech traces through the app's pre-buffer`.

## Phase 4 — CI, measure, release

### Task 14: CI dry run on the pushed branch

- [ ] **Step 1:** Full local suites:
  - `npx vitest run`;
  - `npm run -s typecheck:engine`;
  - `npx tsc --noEmit -p tsconfig.json`;
  - `NT .` on `native/build/cpu`, and the same on `native/build/vk`;
  - `PY tts`;
  - `BT`;
  - `~/.cache/sokuji-native-tests/venv/bin/python -m pytest native/tests/test_make_app_archive.py -q`.

  All pass; ledger the result lines.
- [ ] **Step 2:** Push `feat/native-tts-streaming` to `kizuna-ai-lab/sokuji` (`git push origin feat/native-tts-streaming`). Dispatch `native-build` on `kizuna-ai-lab/sokuji` at that branch (`gh workflow run native-build.yml -R kizuna-ai-lab/sokuji --ref feat/native-tts-streaming`) and watch the run.
- [ ] **Step 3:** All five lanes pass. Download the `sokuji-native-archive-linux-x64` artifact for BigBlack, and ledger the run id and the archive sizes. A red lane is fixed on the branch (TDD), pushed and re-dispatched.

### Task 15: Latency on BigBlack, the stutter bar, tuning

- [ ] **Step 1:** Prepare BigBlack's dedicated `~/sokuji-speed` clone at this branch's head, as batch 2's speed rounds did: unpack the Task 14 archive and point `SOKUJI_NATIVE_DIR` at it; set `SK_BENCH_CARDS` to `dump-cards.ts` output from LittleBlack; add `jfk.wav` and `catalog.json` as `native/tests/bench/README.md` says; use a side results file (`SK_BENCH_RESULTS`).
- [ ] **Step 2:** GPU rounds: `nice -n 19 … tts_bench.py latency --cards <≤10 streaming cards> --device vulkan --k 20`, one round at a time under the load rule.
- [ ] **Step 3:** CPU rounds: the same with `--device cpu`. Cards without a CPU tier (vibevoice-7b) are skipped.
- [ ] **Step 4:** Copy the side files back and run `tts_bench.py merge --from <side>`. Then run `npx tsx scripts/tts-bench/replay.ts` and ledger the table: TTFA, start vs offline, clean of 20, slowdown, missing cells.
- [ ] **Step 5: Tune**, re-running the replay after each change.
  - First set `EXPECTED_CHUNK_BY_FAMILY` from the traces: for every family, the largest coalesced block its cards' traces show on either device, rounded up to 10 ms. A family at or below 0.25 s needs no entry.
  - Then, if a card still fails the bar, raise `SAFETY` in 0.1 steps. Keep the smallest value with which every card passes on both devices without breaking the "start ≤ offline" check.
  - A card still failing at `SAFETY` 1.5 is left failing and flagged. *(Ruling: a larger margin delays every other card for one card's sake.)*
  - Update the Task 9 and 13 expectations that depend on the values; `VT src/providers/local_native scripts/tts-bench` passes.
- [ ] **Step 6:** Flag, in the ledger:
  - every card failing the bar;
  - every `slowdown > 1.2`;
  - every missing GPU cell, an out-of-memory error included.
- [ ] **Step 7: Commit** `tune(app): pre-buffer constants from the BigBlack traces`, carrying `preBuffer.ts`, `results.json`, `latency-traces.json` and `stutter.json`.

### Task 16: Accuracy, seams, cancel-then-resume, the app session, the release report

- [ ] **Step 1:** Run streaming accuracy on GB10 Vulkan, in rounds: `accuracy --mode streaming --cards streaming --precisions default --n 5 --langs en,zh,ja --device vulkan --recognizer soniox`. Then run `report-streaming` and flag every `worse` card and language.
- [ ] **Step 2:** Tune the per-script speech rates from the recorded `(chars, audio_s)`:
  - Set `CHARS_PER_SECOND` so the estimate is at least the real length for at least 80 % of the sentences of each language: zh decides `han`; ja decides `kana` with `han` fixed; en decides `other`; `hangul` keeps its ratio to `han`.
  - Rerun the replay, including the `accuracy-zh/ja` blocks, and ledger the result.
  - Update the Task 9 expectations; `VT src/lib/local-inference/native src/providers/local_native scripts/tts-bench` passes.
  - Commit `tune(app): speech length per writing system from the measured sentences`.
- [ ] **Step 3:** Seams: copy BigBlack's seam captures and run `SOKUJI_NATIVE_NODE=native/build/vk/stage/sokuji_native_node.node npx tsx scripts/tts-bench/seams.ts <dir>`. Ledger `native`, `perChunk` and `stateful` per card. Flag a card whose `stateful` max exceeds 4 and twice its `native` max.
- [ ] **Step 4:** Cancel-then-resume on LittleBlack's CPU, in rounds: `cancel --cards streaming --device cpu`.
  - For each card with `same: false`, a crash or a status other than −5, find the root cause with superpowers:systematic-debugging, then fix it in Sokuji with a failing test first.
  - Only if no fix is possible without patching audio.cpp, add a trailing `bool drain_on_cancel = false;` to `FamilyInfo`. A family with it set stops forwarding after a false callback without throwing, lets the generation finish, and returns `SK_ERR_CANCELLED`. Pin it with that family's Python row (cancel −5, then the next synth equals an uncancelled one), and ledger it with the family's cancel latency.
- [ ] **Step 5:** Ask Sophie (the Mac agent) to run the streaming rows (`PY streaming`) on her M4 for the `gpu-metal` families, with CI's mac-arm64 archive at this commit, as batches 1-2 did for their Metal checks *(Alan's ruling: the design leaves Metal out, but a Metal regression would ship unseen otherwise)*. Continue meanwhile; ledger her per-card result; a family that fails on Metal is flagged like the others.
- [ ] **Step 6:** One real app session with `qwen3-tts-0.6b` on the CPU, the recognizer and the translation model running too (design §5.6).
  - Setup: LittleBlack; `resources/native` replaced by `native/build/vk/stage` (keep the old copy); an E2E build; a scratch spec (never committed) that feeds a WAV of about 3 minutes of English FLEURS speech as the microphone (Chromium's fake audio capture).
  - Route it through a native recognizer, native `qwen2.5-0.5b` translation (en → zh), and the speech card pinned to the CPU. *(Ruling: Chinese, not Japanese — Qwen3-TTS 0.6B is graded B+ in zh and F in ja; Chinese still exercises the per-script length estimate.)*
  - Pass: at least 20 sentences spoken; in the `local.native.tts.prebuffer` frames, at least 19 of 20 sentences have no stall and each `waitMs` is below its sentence's `generateMs`; no `tts_degraded`.
  - Ledger the numbers, delete the scratch spec and restore `resources/native`.
- [ ] **Step 7:** Commit the measurement files (`results.json`, `latency-traces.json`, `seams.json`, and `stutter.json` if it changed) as `test(bench): streaming accuracy, seams and cancel results`, with any Step 4 fix in its own commit.
- [ ] **Step 8:** Release report to the owner. It covers:
  - per streaming card: TTFA on CPU and GPU, start vs offline, stutter result on CPU and GPU, slowdown, streaming vs offline error (en/zh/ja), seams before and after, the cancel verdict;
  - OmniVoice now offline, and why;
  - the flagged families with numbers and a recommendation (keep streaming, or switch the card back with `streaming: false`).

  **Ask the owner** for a ruling on each flagged family, then stop until it arrives.

### Task 17: Batch 3, its streaming flags, and the release

- [ ] **Step 1:** Merge `feat/native-tts-batch3` into `feat/native-tts-streaming` in this worktree (`git merge --no-edit feat/native-tts-batch3`).
  - If batch 3 has already merged this branch and set its flags, only verify Step 2's tests.
  - Resolve conflicts by keeping both sides' rows and tests (`kFamilies`, `AUDIOCPP_MODELS`, `ttsOverrides.ts`, `ttsGenerated.ts`, `results.json`, `ops-env.sh`, `src/ops/`, the Python rows).
- [ ] **Step 2: Set the batch-3 flags, test first.**
  - Extend Task 3's tests: the streaming-family table, `STREAMING_FAMILIES` (Task 8) and the Python `STREAMING_FAMILIES` gain the `kFamilies` names batch 3 uses for `gradium_phonon`, `pocket_tts_small`, `soprano_tts` and `sopro_tts`. All four list `streaming` in their `model_specs`. `kitten_tts`, `inflect_v2`, `piper_tts`, `sanotts`, `tiny_voca` and `chatterbox_turbo` stay offline.
  - Watch the tests fail, set the flags, watch them pass.
  - Check each of the four against its batch-3 facts (`work/native-ggml1/batch3-facts-{a,b}.md`) for an OmniVoice-style loss: a streaming path that skips post-processing its offline path applies. Such a family stays offline and goes in the report (design §5.2's exception).
  - Re-record their op files both ways (Task 5).
  - Commit `feat(native): batch-3 speech families that stream open a streaming session`.
- [ ] **Step 3:** Measure the newly streaming batch-3 cards as Tasks 15-16 did (BigBlack latency CPU and GPU, replay, streaming accuracy on GB10, cancel-then-resume on the CPU), then merge, commit and add them to the release report.
- [ ] **Step 4:** Run the full suites (Task 14 Step 1). Push `feat/native-tts-streaming` to `kizuna-ai-lab/sokuji` and dispatch `native-build` on it. All five lanes must be green.
- [ ] **Step 5:** Apply the owner's rulings from Task 16 Step 8 and this task:
  - a family ruled offline gets `streaming: false` on its cards (app catalog only, with a catalog test);
  - an engine-side change only if the owner asks for one.

  Then **ask the owner** to name the native version (proposal: 1.5.0) and to tag `native-v<version>` on `kizuna-ai-lab/sokuji`, or to give the go for the agent to push that tag. Before the tag, bump the version where `native/README.md` "Bumping a pin" step 4 says: `project(… VERSION)`, `tests/test_common.cpp`'s `sk_version()` assertion, and the `sk_version` comment. Then push and dispatch again. Stop until the owner answers.
- [ ] **Step 6:** After the release is published:
  - set `package.json` `nativeVersion` and `scripts/native-archives.json` (sha256 from the release's `manifest.json`), as 122ba2e6f did;
  - commit `chore(native): use native <version>`;
  - push `feat/native-tts-streaming` to `kizuna-ai-lab/sokuji`.
- [ ] **Step 7:** One real app session on the released archive (`npm run fetch:native`, then the Task 16 Step 6 route with `qwen3-tts-0.6b` on the CPU). Ledger the result.
- [ ] **Step 8:** **Ask the owner** for the go to open the PR `feat/native-tts-streaming` → `main` on `kizuna-ai-lab/sokuji`, with the PR's title and body in the message. The body ends `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Stop.
