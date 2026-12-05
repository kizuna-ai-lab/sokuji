# Playback catch-up — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Translated speech from every provider loses over-long silence and, while a voice has more than 2 s queued, plays continuously faster (up to 1.5× in total, pitch kept) until it is back near the target, with nothing dropped; Soniox streams open faster when the leg lags, within the same cap; Palabra's server tempo follows the same switch, or Palabra is stretched like the others if its server drops speech; per-voice backlog and lag are logged and sent once per session; two small Local Native speed fixes land alongside.

**Architecture:** A `CatchUpStage` inside `createPlayback` sits between `audio()` and each voice's `ClipQueue`. It trims silence per voice (stateful, causal). A clip of a voice that is not behind goes straight to the queue. Otherwise it goes to that voice's streaming Signalsmith stretcher in a module worker (WASM built from the pinned upstream C++), which works in 10 ms output blocks with a target rate from the backlog and a slew limit, enters and leaves the stream without gaps or clicks, and returns whole clips that the stage enqueues under their own keys. The runner supplies per-clip facts (hint, Soniox engine factor) from L1, answers Soniox's per-stream speed question, and turns the stage's clip reports into log frames and one PostHog event per voice.

**Tech Stack:** TypeScript (React renderer, Zustand, vitest, Playwright Electron e2e), a module Web Worker, C++ (Signalsmith Stretch, header-only) compiled to WASM by a pinned emscripten Docker image, i18next (30 catalogs).

**Spec:** `docs/superpowers/specs/2026-12-05-playback-catch-up-design.md` ("design §n"). Research inputs (report, code survey, external research, provider speed details, measurements, round-3 speed capabilities): `/home/jiangzhuo/.raft/agents/559dd317-4ac9-4dfe-b263-6c5cb413d39a/work/playback-speed/`.

## Global Constraints

- Work in `/home/jiangzhuo/Desktop/kizunaai/sokuji/.claude/worktrees/catch-up` on `feat/playback-catch-up`. Never `git stash`; never check out a branch in the main checkout. `scripts/dev/catch-up-probe/` holds the measurement work's files, some uncommitted: stage only paths this plan names (`git add <path>`), never `git add -A`.
- TDD every step: write the failing test, watch it fail, implement, watch it pass. One commit per task, conventional message, ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Ledger: `/home/jiangzhuo/.raft/agents/559dd317-4ac9-4dfe-b263-6c5cb413d39a/work/playback-speed/ledger/progress.md`. Rulings as `Task N: Ruling: <what> — <why> — cost if wrong: <…>`; a finished task as `Task N: complete (commits a..b, tests: <command> → <result line>)`; every measurement result too.
- Commands: `VT <paths>` = `npx vitest run <paths>`; `TC` = `npx tsc --noEmit -p tsconfig.json`, judged against the baseline Task 1 records (no new error in a touched file). Anything heavy (builds, the WASM build, replays, e2e) runs under `nice -n 19`.
- Constants, named and exported from `src/lib/audio/catchUp/constants.ts`, the one place every path reads them (design §6.1). The trim and control values are those the measurement rounds simulated (the control law re-simulated at the 1.5 cap); the rest are design values. Task 11 may tune the client values, Task 14 the engine ones:

  | Name | Value | Why |
  |---|---|---|
  | `TARGET_BACKLOG_S` | 2 | owner |
  | `MAX_CATCH_UP` | 1.5 | owner (msg 5e9dde46): total catch-up speed of every path — client stretch, hint, Soniox engine factor, Palabra `max_tempo` |
  | `GAIN_PER_S` | 0.5 | rounds 1-2 simulation; 1.5× from 3 s |
  | `RATE_SLEW_PER_S` / `BLOCK_MS` | 0.03 / 10 | owner (smoothing comparison, msg 1dde39ea) / design §6.1 |
  | `ENTER_MIN_AHEAD_S` / `STARVE_MARGIN_S` | 0.5 / 0.3 | design §6.2 |
  | `STRETCH_TIMEOUT_MS` / `STRETCH_FAILURES_OFF` | 1000 / 3 | design §6.3 |
  | `HINT_SLACK` / `HINT_MIN_SOURCE_S` / `HINT_MIN_REFS` / `KAPPA_ALPHA` | 1.2 / 1.0 / 3 / 0.3 | design §6.4 |
  | `ENGINE_TARGET_LAG_S` / `ENGINE_GAIN_PER_S` | 3 / 0.1 | design §6.5 |
  | `FRAME_MS` / `SILENCE_RMS` | 10 / 0.01 | round-1 silence rule (−40 dBFS) |
  | `EDGE_KEEP_MS` / `PAUSE_KEEP_MS` / `FADE_MS` | 150 / 350 / 5 | design §5 |

- Off means today: with `playbackCatchUp` off, or with no `CatchUpOptions` passed to `createPlayback`, clips reach the queue unchanged, Soniox opens every stream at the user's speed, and Palabra's `auto_tempo` is off. Every existing playback test keeps passing untouched.
- The stage never drops audio except silence beyond the caps, never reorders a voice's clips, and enqueues every clip whole, once, under its own key.
- Failures are recorded with `reportWarning` / `reportError` (never `console.*`), on the failing transition only, with a `dedupeKey`.
- i18n: every new string through `t()` with its English default, in all 30 catalogs in the same commit; `en` and `zh_CN` exactly as the Copy table, the other 28 translated with the same meaning; Chinese uses 你. `VT src/locales` passes after any task that adds or removes a key.
- Analytics: numbers, booleans and ids only; no text.
- No internal machine or agent names in repository text.
- Outward acts, each named: pushing `feat/playback-catch-up` to `kizuna-ai-lab/sokuji`, and a PR from it to `main` on `kizuna-ai-lab/sokuji`, each need the owner's go at the time; those steps say **ask the owner** and stop.

### Copy

| Key | English | 简体中文 |
|---|---|---|
| `audioPanel.captionCatchUp` | Keeping up | 跟上进度 |
| `audioPanel.catchUp` | Catch up when the translation falls behind | 译音落后时自动追赶 |
| `audioPanel.catchUpTip` | Shortens long pauses in the translated speech and, while it is more than 2 seconds behind, speeds it up to at most 1.5× (same pitch). Nothing is skipped. | 缩短译音中过长的停顿；译音落后超过 2 秒时加快播放，最高 1.5 倍，音调不变。不会跳过任何内容。 |
| `audioPanel.catchUpNothingSpoken` | Nothing is spoken, so there is nothing to catch up. Your setting is kept. | 没有朗读，所以无需追赶。你的设置会保留。 |

## Review Focus

1. **Stop, Clear or "Translation I hear" off while a voice's clips wait or are in the worker.** Nothing of them plays afterwards (a reply from before the clear is discarded by generation, and the voice's stretcher is reset), the voice goes idle exactly once, and the next run starts with fresh trimmer and stretcher state. Pinned in Tasks 3 and 8.
2. **A voice crossing the 2 s line and back** (OpenAI Realtime deltas, Soniox chunks, whole Doubao sentences). Entry and exit add no gap and no click, the applied rate never moves faster than the slew or above the cap, exits happen at silence or by a starvation flush only, each clip comes out whole under its key, and karaoke stays per clip. Pinned in Tasks 5, 6 and 8, measured on recordings in Task 11.
3. **Off is today.** Setting off, or no options (every existing test): the queue receives the very same pcm objects as on main, and no engine speed or server tempo is asked for. Pinned in Tasks 3, 10 and 12.
4. **The packaged app and the extension.** The stretch worker and its inlined WASM load from `file://` and under the extension CSP (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`); if they cannot, playback goes on at 1× with trimming, one warning and one log frame. Pinned in Tasks 7 and 14.
5. **Two voices and face-to-face.** Backlog, trimmer, stretcher and slew state are per voice (the queue that plays); a clip another leg's voice reads counts in that voice's backlog and takes its hint and engine factor from its own row's source. Pinned in Tasks 8, 9 and 10.
6. **The 1.5 cap holds on every path.** Engine factor × client rate ≤ `MAX_CATCH_UP` for Soniox; the user's own speed stays the base; Palabra's `max_tempo` reads the same constant. Pinned in Tasks 5, 10 and 12.

## File Structure

New:
- `src/lib/audio/catchUp/constants.ts` — the constants above.
- `src/lib/audio/catchUp/silence.ts` — `SilenceTrimmer`.
- `src/lib/audio/catchUp/control.ts` — control law, slew, entry rule, engine factor (pure).
- `src/lib/audio/catchUp/stage.ts` — `CatchUpStage`.
- `src/lib/audio/catchUp/stretch/{signalsmithStretch.mjs,signalsmithStretch.d.ts}` — generated WASM module (committed).
- `src/lib/audio/catchUp/stretch/streamingStretch.ts` — `StreamingStretch`, the wrapper over the module.
- `src/lib/audio/catchUp/stretch/voiceStretcher.ts` — one voice's stream (pass, entry, stretch, exit, flush, clip mapping).
- `src/lib/audio/catchUp/stretch/stretch.worker.ts`, `src/lib/audio/catchUp/stretch/stretchWorker.ts` (the main thread's `StretchPort`), `src/lib/audio/catchUp/stretch/inlineStretch.ts` (the same port in-process, for Node).
- `scripts/stretch-wasm/{build.sh,main.cpp}` — regenerates the module from pinned upstream sources.
- `scripts/check-stretch-assets.mjs` — the build-output check.
- `src/lib/session/catchUpFacts.ts` — runner side: clip facts, Soniox pacing, per-ref reports, summaries.
- `scripts/dev/catch-up-probe/replay.mts` — before/after replay of recorded provider audio through the real stage.
- `e2e/specs/catch-up.spec.ts`, `e2e/specs/real-catch-up.spec.ts`.

Modified files are named per task.

---

## Phase 1 — Silence trimming

### Task 1: The catch-up setting

**Files:** `src/stores/settingsStore.ts` (field, default `true`, `setPlaybackCatchUp`, load, hooks `usePlaybackCatchUp`/`useSetPlaybackCatchUp`, mirroring `keepReplayAudio` at `:72,179,246,299,477-484,755,804,864,937,957`); `src/components/Settings/sections/SpeechOutputSection.tsx` (caption and row above "Replay", `:325-332`); `src/locales/*/translation.json`. Tests: `src/stores/settingsStore.test.ts`, `src/components/Settings/sections/SpeechOutputSection.test.tsx`.

**Interfaces:** stored key `settings.common.playbackCatchUp: boolean`, default `true`; the setter persists with `persistSetting` and restores the old value when the write fails, as `setKeepReplayAudio` does.

- [ ] **Step 1:** Baseline: `VT src` and `TC`; ledger the result lines (the `TC` error list is the baseline for every later task).
- [ ] **Step 2: Failing tests.** Store: default `true`; a stored `false` loads as `false`; a failed persist restores the previous value. Section: the row renders with the Copy strings, toggles the store, and is greyed with `catchUpNothingSpoken` under the same condition as the replay row.
- [ ] **Step 3:** Implement; add the four keys to all 30 catalogs. Run `VT src/stores src/components/Settings src/locales` → pass.
- [ ] **Step 4:** Commit `feat(playback): catch-up setting, on by default`.

### Task 2: `SilenceTrimmer`

**Files:** create `src/lib/audio/catchUp/constants.ts`, `src/lib/audio/catchUp/silence.ts`, `src/lib/audio/catchUp/silence.test.ts`.

**Interfaces:**
```ts
export interface TrimOutcome { pcm: Int16Array; removedS: number }
/** One voice's trimmer: the stream of its clips, in play order, is one signal (design §5). */
export class SilenceTrimmer {
  /** `idle`: nothing of this voice is queued, waiting or in the worker — no run is carried in and the leading run keeps EDGE_KEEP_MS. */
  trim(pcm: Int16Array, idle: boolean): TrimOutcome;
  /** Forget the carried run (a clear). */
  reset(): void;
}
```
Rules (design §5): 10 ms frames, silent when RMS < `SILENCE_RMS` × 32768 (the last partial frame judged on its own samples); `carried` is what was kept of the stream's final silent run (0 after a voiced frame and when idle); a clip's leading run keeps `EDGE_KEEP_MS` when idle, else `PAUSE_KEEP_MS − carried`; its trailing run keeps ≤ `EDGE_KEEP_MS` (an all-silent clip obeys both); an inner run keeps ≤ `PAUSE_KEEP_MS`; removed frames come from the middle of a run; each cut is joined by a `FADE_MS` linear crossfade, a cut at sample 0 gets a `FADE_MS` fade-in; an all-silent clip may come out empty. Returns the input object itself when nothing is removed.

- [ ] **Step 1: Failing tests** on synthetic fixtures (a 200 Hz tone at 0.2 FS, digital silence, and silence with −50 dBFS noise):
  - 600 ms lead: idle → 150 ms; not idle, carried 0 → 350 ms; carried 300 ms → 50 ms;
  - 900 ms inner pause → 350 ms; 300 ms inner pause untouched; 400 ms trailing → 150 ms, carried 150;
  - a pause split over five 100 ms all-silent chunks plus 150 ms carried → 350 ms in total;
  - voiced samples outside the crossfades are bit-identical to the input; no sample-to-sample jump at a cut above the fixture's own maximum step;
  - a clip with no long silence returns the same `Int16Array` object and `removedS` 0; `reset()` clears the carry.
- [ ] **Step 2:** Implement. `VT src/lib/audio/catchUp` → pass.
- [ ] **Step 3:** Commit `feat(playback): silence trimmer for translated speech`.

### Task 3: The stage, direct path, in `createPlayback`

**Files:** create `src/lib/audio/catchUp/stage.ts`, `stage.test.ts`; modify `src/lib/audio/clipQueue.ts` (`ahead()`, `enqueue` returns `{ at, end } | null`), `src/lib/audio/playback.ts` (options, routing clips through the stage, idle/quiet/clear), `src/lib/audio/appAudio.ts:185` (pass the store-backed option). Tests: `clipQueue.test.ts`, `playback.test.ts`.

**Interfaces:**
```ts
// clipQueue.ts
/** Seconds of scheduled audio beyond the clock (0 when nothing is scheduled). */
ahead(): number;
enqueue(key: K, pcm: Int16Array): { at: number; end: number } | null;   // null: empty pcm or ended inside play()

// stage.ts
export interface ClipFacts { hint?: number; engine?: number }
/** The main thread's view of the stretch worker; implemented in Task 7, declared here so the options are whole from the start. */
export interface StretchClip { id: number; samples: Float32Array; hint: number; engine: number }
export interface StretchedClip { id: number; samples: Float32Array; rateMean: number; rateMax: number }
export interface StretchReply {
  /** Clips whose output is complete, in input order. */
  clips: StretchedClip[];
  /** Input is held in the worker (pre-roll or the stretcher's tail). */ holding: boolean;
  /** The voice's stream is entered. */ stretching: boolean;
  /** Cumulative per voice. */ entries: number; exits: number; starved: number;
}
export interface StretchPort {
  /** `aheadS`: the voice's queued seconds when sent. Rejects on any failure, a timeout included; `'unavailable'` when the worker or its WASM cannot start. */
  push(voice: LegName, clips: StretchClip[], aheadS: number): Promise<StretchReply>;
  /** Release what the voice's stream holds and return it to pass. */
  flush(voice: LegName): Promise<StretchReply>;
  reset(voice: LegName): void;
  dispose(): void;
}
export interface CatchUpOptions {
  /** Read at each clip. */
  enabled(): boolean;
  /** Absent: trimming only (phase 1, and a page whose worker cannot start). */
  stretcher?: StretchPort;
}
export class CatchUpStage {
  constructor(queues: Readonly<Record<LegName, ClipQueue<ClipKey>>>, options: CatchUpOptions, clock: Pick<Clock, 'now' | 'setTimeout'>);
  push(voice: LegName, key: ClipKey, pcm: Int16Array, facts?: ClipFacts): void;
  /** Clips of this voice waiting or in the worker. */
  holding(voice: LegName): number;
  clear(voice?: LegName): void;
  dispose(): void;
}

// playback.ts
export function createPlayback(graph: AudioGraph, routing: RoutingSource,
  clock?: Pick<Clock, 'setTimeout' | 'now'>, catchUp?: CatchUpOptions): Playback;
```
In this task `push` trims (when enabled) and enqueues at once. The voice is idle for the trimmer when `queue.pending === 0 && holding(voice) === 0`. `clear` resets the trimmers. Playback's voice-idle signal and `quiet()` count `holding(voice)`; every existing clear path (`playback.ts:114,169-175,216-224`, dispose) clears the stage too.

- [ ] **Step 1: Failing tests.**
  - `ClipQueue`: `ahead()` is 0 idle, `tail − now` while scheduled, 0 after `clear()`; `enqueue` returns the scheduled span.
  - `playback.test.ts` (new block, fake graph): with `catchUp` enabled, a clip with 600 ms of leading silence plays 150 ms of it; with `enabled()` false, or with no options, `timeline.play` receives the same pcm object as passed to `audio()`; toggling `enabled()` takes effect at the next clip; `clear()` resets the carried run; outlets returned by `audio()` are unchanged.
- [ ] **Step 2:** Implement; wire `appAudio.ts` with `{ enabled: () => useSettingsStore.getState().playbackCatchUp }`.
- [ ] **Step 3:** `VT src/lib/audio src/lib/session src/lib/view` → pass (existing tests unchanged); `TC`.
- [ ] **Step 4:** Commit `feat(playback): trim translated speech before it is queued`.

---

## Phase 2 — Continuous speed-up

### Task 4: The WASM module with Signalsmith's streaming calls

**Files:** create `scripts/stretch-wasm/build.sh`, `scripts/stretch-wasm/main.cpp`, generated `src/lib/audio/catchUp/stretch/signalsmithStretch.mjs` and hand-written `signalsmithStretch.d.ts`, `src/lib/audio/catchUp/stretch/streamingStretch.ts`, `streamingStretch.test.ts`; modify `THIRD_PARTY_NOTICES.md` (new "Audio processing" section).

**Pins:** `Signalsmith-Audio/signalsmith-stretch` `88061fd4eda56a2353c5d65c74aa3f4ccf76f9da` (MIT); `Signalsmith-Audio/linear` tag `0.6.6` = `7bb1c8f36794d6980080ce817c91f8da8fe56a66` (MIT); emscripten: the current `emscripten/emsdk` release at build time, pinned by tag and digest in `build.sh`'s header.

**Interfaces:**
```cpp
// main.cpp — one instance per voice: SignalsmithStretch<float>(seed 1), presetDefault(1, sampleRate)
extern "C" {
  void *sk_new(int sampleRate);
  void sk_delete(void *s);
  void sk_reset(void *s);
  int sk_input_latency(void *s);
  int sk_output_latency(void *s);
  int sk_output_seek_length(void *s, float rate);
  float *sk_in(void *s, int n);                  // the instance's input buffer, grown to at least n
  float *sk_out(void *s, int n);                 // its output buffer, grown to at least n
  void sk_output_seek(void *s, int inLen);       // pre-roll from sk_in
  void sk_process(void *s, int inLen, int outLen);  // sk_in → sk_out at rate inLen / outLen
  void sk_flush(void *s, int outLen, float rate);   // → sk_out
}
```
```ts
// streamingStretch.ts
export const STRETCH_SAMPLE_RATE = 24000;
export class StreamingStretch {
  /** Loads the module once per realm; one instance per voice. */
  static create(): Promise<StreamingStretch>;
  readonly inputLatency: number;
  readonly outputLatency: number;
  outputSeekLength(rate: number): number;
  reset(): void;
  outputSeek(input: Float32Array): void;
  /** Consumes all of `input`, returns exactly `outputLength` samples. */
  process(input: Float32Array, outputLength: number): Float32Array;
  flush(outputLength: number, rate: number): Float32Array;
  dispose(): void;
}
```
`build.sh` clones both repos at the pins into a temp dir, runs `em++` in Docker with upstream's flags (`-O3 -ffast-math -fno-exceptions -fno-rtti -sSTRICT=1 -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 -sDYNAMIC_EXECUTION=0`) plus `-sSINGLE_FILE=1 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node`, writes the module with a header comment naming the pins and the MIT notices, and prints its size. The wrapper reads the heap views afresh after every call (memory may grow).

- [ ] **Step 1: Failing tests** (`// @vitest-environment node`, the real module): at 24 kHz `inputLatency` and `outputLatency` are 1440, `outputSeekLength` 2880 at 1.0 and 3600 at 1.5; a 3 s 200 Hz tone through `outputSeek` + 10 ms `process` blocks at a constant 1.25 + `flush` keeps the dominant frequency within 2 % (autocorrelation peak) and RMS within 1.5 dB; two instances give identical output; a 300 s input (about 29 MB, past the initial heap) in one `process` call still reads correctly; 10 s at 1.5 in 10 ms blocks takes < 500 ms (catches a debug build; the median of 5 runs goes in the ledger with the machine, against the 50 ms budget of design §7).
- [ ] **Step 2:** Write `main.cpp` and `build.sh`, run it (`nice -n 19`), commit the generated module; implement `streamingStretch.ts`. Tests pass.
- [ ] **Step 3:** `THIRD_PARTY_NOTICES.md`: both libraries, licence, copyright lines, commits. Ledger: module size, emsdk tag and digest, timing; a median above design §7's 50 ms per 10 s needs a ledger ruling before Task 6.
- [ ] **Step 4:** Commit `feat(playback): Signalsmith Stretch WASM module with its streaming calls`.

### Task 5: Control law, slew, entry rule, engine factor

**Files:** create `src/lib/audio/catchUp/control.ts`, `control.test.ts`.

**Interfaces:**
```ts
/** c(B) = clamp(1 + GAIN_PER_S·(B − TARGET_BACKLOG_S), 1, MAX_CATCH_UP). */
export function catchUpFactor(backlogS: number): number;
/** A block's target: clamp(max(c(B), hint ÷ engine), 1, MAX_CATCH_UP ÷ engine); NaN or missing inputs count as none. */
export function blockTarget(o: { backlogS: number; hint?: number; engine?: number }): number;
/** `applied` moved toward `target` by at most RATE_SLEW_PER_S × `seconds` of output. */
export function slew(applied: number, target: number, seconds: number): number;
/** Enter the stretcher? target > 1 and (aheadS ≥ ENTER_MIN_AHEAD_S or clipS ≥ ENTER_MIN_AHEAD_S). */
export function mayEnter(o: { target: number; aheadS: number; clipS: number }): boolean;
/** e = clamp(1 + ENGINE_GAIN_PER_S·(lagS − ENGINE_TARGET_LAG_S), 1, MAX_CATCH_UP). */
export function engineFactor(lagS: number): number;
/** The stream speed clamp(userSpeed × e, min, max) and the factor it applies beyond the user's speed. */
export function engineSpeed(o: { userSpeed: number; lagS: number; min: number; max: number }): { speed: number; applied: number };
```

- [ ] **Step 1: Failing tests** (tables): `catchUpFactor` at 0, 2, 2.2, 3, 10 s → 1, 1, 1.1, 1.5, 1.5; `blockTarget` with engine 1.3 and B 10 → 1.5/1.3, with hint 1.4 and engine 1.2 at B 0 → 1.4/1.2, hint below 1 → 1; `slew` over 0.01 s moves at most 0.0003 either way and stops at the target, and takes about 16.7 s from 1.0 to 1.5; `mayEnter` per rule; `engineFactor` at 0, 3, 4, 6, 50 s → 1, 1, 1.1, 1.3, 1.5; `engineSpeed` with range 0.7-1.3: u 1 lag 50 → 1.3 / 1.3, u 1.2 → 1.3 / 1.0833, u 1.3 → 1.3 / 1, u 0.8 lag 6 → 1.04 / 1.3; for any inputs, engine applied × `blockTarget` ≤ `MAX_CATCH_UP`.
- [ ] **Step 2:** Implement. `VT src/lib/audio/catchUp` → pass. Commit `feat(playback): catch-up control law, slew and engine factor`.

### Task 6: One voice's stream (`VoiceStretcher`)

**Files:** create `src/lib/audio/catchUp/stretch/voiceStretcher.ts`, `voiceStretcher.test.ts` (`// @vitest-environment node`, real WASM). Fixture: `benchmark/test-speech-silence-speech.wav` (24 kHz mono speech, a pause, speech), read in the test.

**Interfaces:**
```ts
export class VoiceStretcher {
  /** `slewPerS`: the applied rate's slew limit, default `RATE_SLEW_PER_S`; a test may raise it to fit a short fixture. */
  constructor(engine: StreamingStretch, opts?: { slewPerS?: number });
  /** Feeds clips in order; `aheadS`: the voice's queued seconds when they were sent. Returns the clips completed so far. */
  push(clips: readonly StretchClip[], aheadS: number): StretchReply;
  /** Releases what is held and returns to pass at rate 1 (design §6.2, starvation flush). */
  flush(): StretchReply;
  reset(): void;
}
```
Behaviour (design §6.2): states pass / entering / stretch; 240-sample output blocks; per block B = `aheadS` + output held for incomplete clips + output earlier in this call, target from `blockTarget` with the hint and engine of the clip at the input position, applied rate by `slew`; entry by `mayEnter` with `outputSeek(outputSeekLength(1))` at rate 1, input short of the pre-roll held; exit when applied = 1, target = 1 and the block's input is silent: `flush(inputLatency + outputLatency, 1)`, then pass; `flush()` processes the held input at the applied rate and flushes `round(inputLatency / r + outputLatency)` samples; output position o maps to input position `consumed − inputLatency − r·outputLatency` (pass 1:1, flush tails linear), and a clip is complete once the mapped position passes its end; per clip mean and max applied rate.

- [ ] **Step 1: Failing tests:**
  - pass: `aheadS` 0 → output is the input, sample for sample, no latency;
  - counts: over any sequence of pushes and flushes, the returned clips' lengths sum to the output produced, each clip comes back once, in order; in the stretch state a clip pushed alone is absent from the reply, and appears once the next clip (at least 120 ms) is pushed or a flush is asked;
  - entry inside speech (the fixture split into 40 ms clips, `aheadS` 3): in the first 10 ms after entry the output differs from the input by an error ≥ 30 dB below the signal, and the largest step across the entry junction is no larger than the fixture's largest step within ±10 ms of it;
  - stretch: the applied rate never changes by more than 0.0003 between blocks and never exceeds `MAX_CATCH_UP ÷ engine`, run with engine 1.3 over the whole 9.7 s fixture so the cap (1.154, reached after about 5.1 s) binds, and the maximum applied rate equals it at the end; at a constant `aheadS` 10 the total output is within one block of the input ÷ the mean rate; pitch (dominant frequency of a tone fixture) within 2 %;
  - exit (the stream's `slewPerS` option: this case passes a test-local `FAST_SLEW_FOR_SHORT_FIXTURE = 0.5` so the glide fits the 9.7 s fixture; a second case, the primary rate check, uses the default `RATE_SLEW_PER_S` on a synthetic input of at least 40 s, a tone with silent gaps, `aheadS` 10 for 17 s then 1, and checks that 1.5 → 1 takes about 16.7 s of output): with `aheadS` falling to 1, the rate glides to 1 and the stream exits in the fixture's pause, the junction step no larger than the fixture's there plus 0.01 FS, and later input passes 1:1;
  - flush: held pre-roll comes back 1:1; a flush while stretching returns everything held and counts `starved`; `entries`/`exits` count;
  - hint 1.4 at `aheadS` 1 with a 1 s clip enters; at `aheadS` 0.1 with a 40 ms clip it does not;
  - `reset()` forgets held input and returns to pass; two runs give identical output.
- [ ] **Step 2:** Implement. `VT src/lib/audio/catchUp` → pass. Ledger the measured entry and exit steps next to design §6.2's numbers.
- [ ] **Step 3:** Commit `feat(playback): streaming speed-up of one voice, with gapless entry and exit`.

### Task 7: The stretch worker and its port

**Files:** create `stretch.worker.ts`, `stretchWorker.ts`, `stretchWorker.test.ts`, `inlineStretch.ts`, `scripts/check-stretch-assets.mjs` (+ test); modify `package.json` (`check:stretch-wasm`, beside `check:lindera-wasm`), `src/lib/audio/appAudio.ts` (pass the port).

**Interfaces:**
```ts
/** The worker's handler, a plain function so it is testable without a Worker: one VoiceStretcher per voice, made on first use. */
export function createStretchHandler(make?: () => Promise<StreamingStretch>): (msg: ToWorker) => Promise<FromWorker>;
type ToWorker = { id: number; voice: LegName } & ({ type: 'push'; clips: StretchClip[]; aheadS: number } | { type: 'flush' } | { type: 'reset' });
type FromWorker = { id: number } & ({ reply: StretchReply } | { error: string; unavailable?: true });
/** Task 3's StretchPort over a module worker, created on the first push; buffers transferred both ways. */
export function createStretchWorker(create?: () => Worker, timeoutMs?: number, clock?: Pick<Clock, 'setTimeout'>): StretchPort;   // clock default realClock, timeoutMs default STRETCH_TIMEOUT_MS
/** The same port in-process (Node, the replay script). */
export function createInlineStretch(): StretchPort;
```
A worker that fails to construct, or whose module fails to load, rejects every pending and later call with `unavailable`.

- [ ] **Step 1: Failing tests:** the handler keeps voices apart and `reset` touches one voice only; `createStretchWorker` with a fake worker resolves by id, rejects on `error`, on the worker's `error` event (`unavailable`), and after `timeoutMs` (a virtual clock passed as `clock`), and ignores a late reply after a timeout; `createInlineStretch` gives the same replies as the handler.
- [ ] **Step 2:** Implement. The check script fails unless `build/` and `extension/dist` each contain a worker chunk holding the base64 WASM magic `AGFzbQ`; its test covers a fixture tree.
- [ ] **Step 3:** `nice -n 19 npm run build && nice -n 19 npm run extension:build && npm run check:stretch-wasm` → passes; ledger the chunk names and sizes.
- [ ] **Step 4:** Commit `feat(playback): stretch worker, with a fallback to normal speed`.

### Task 8: The stage's worker path

**Files:** modify `src/lib/audio/catchUp/stage.ts`, `stage.test.ts`, `src/lib/audio/playback.ts` (reports, backlog), `src/lib/session/ports.ts` (port additions below; the guard covers them), `src/app/session.ts:207-209` (passes them through).

**Interfaces:**
```ts
export interface ClipReport {
  voice: LegName; key: ClipKey;
  /** Run clock ms. */ arrivedAt: number;
  /** Seconds received (before trimming); `outS`: seconds enqueued; `stretchedS`: trimmed seconds that went through the worker. */ inS: number; trimmedS: number; outS: number; stretchedS: number; rateMean: number; rateMax: number; engine: number;
  /** Backlog when the clip arrived (design §6.1). */ backlogS: number;
  /** Scheduled end on the run clock: clock.now() + queue.ahead() · 1000, read right after the enqueue (the tail is then the clip's end). */ endAt: number;
  /** The voice's cumulative stream counts. */ entries: number; exits: number; starved: number;
  fallback?: true;
}
// CatchUpStage
onReport(listener: (r: ClipReport) => void): () => void;
/** Queued seconds plus what the worker will still return, for the engine factor's lag (design §6.5). */
backlogS(voice: LegName): number;
// PlaybackPort (ports.ts) — all optional, existing callers unchanged
audio(leg: LegName, ref: number | undefined, pcm: Int16Array, voice?: LegName, facts?: ClipFacts): readonly OutletName[];
onClipReport?(listener: (r: ClipReport) => void): () => void;
backlogS?(voice: LegName): number;
```
The stage owns the Int16 ↔ Float32 conversion (`toFloat32`: ÷ 32768; `toInt16`: × 32768, rounded, clamped; both exported from `stage.ts`): it sends `StretchClip.samples` as Float32 and enqueues the replies' samples as Int16.
Behaviour (design §6.2-6.3): per voice, a clip goes direct when enabled, nothing of the voice waits or is in the worker, the last reply said neither `holding` nor `stretching`, and `mayEnter` is false for its target at arrival (or stretching is off, or there is no port); otherwise it waits for the voice's single in-flight message and goes in the next `push` with the queue's `ahead()` at sending. Replies are enqueued in order, each clip whole under its key. While the worker holds input and nothing is in flight, a timer at `ahead() − STARVE_MARGIN_S` asks for `flush`. `clear(voice)` bumps the voice's generation, drops waiting and in-flight clips, calls `reset`; replies of an older generation are ignored. A rejected or timed-out call enqueues the voice's in-flight and waiting clips trimmed at 1×, reports `fallback`, resets the voice; `unavailable`, or `STRETCH_FAILURES_OFF` failures in a row, turns stretching off for the page with one `reportWarning` (`dedupeKey: 'catchUp:stretch'`).

- [ ] **Step 1: Failing tests** (fake timeline, fake clock, `createInlineStretch` and a scripted fake port):
  - backlog 0: clips go direct, the port is never called; backlog 3 s: a clip goes to the worker and comes back under its key;
  - one message in flight per voice: clips arriving meanwhile go together in the next push, in order; voices are independent;
  - holding with the queue draining: `flush` is asked at `ahead() − 0.3 s`, and the queue never empties while the worker holds input;
  - disabled, or no port → never stretched; `unavailable` → one warning, trimming only from then on;
  - port rejection → the clips play trimmed at 1× in order, `fallback` reported; three in a row → no more calls, one warning;
  - `clear()` with a message in flight → its late reply is dropped, the voice's stretcher reset; voice-idle fires once, and not while a clip waits or is in the worker with the queue empty;
  - reports carry `backlogS`, `rateMean`, `outS`, `stretchedS`, `endAt`, the counts; `backlogS(voice)` counts what is in the worker;
  - `toFloat32` then `toInt16` returns every Int16 value unchanged, including −32768 and 32767.
- [ ] **Step 2:** Implement; `createPlayback` exposes `onClipReport` and `backlogS`.
- [ ] **Step 3:** `VT src/lib/audio src/lib/session src/app` → pass; `TC`. Commit `feat(playback): speed up a lagging voice continuously`.

### Task 9: Clip facts from the runner — the per-sentence hint and Local Native timing

**Files:** create `src/lib/session/catchUpFacts.ts`, `catchUpFacts.test.ts`; modify `src/lib/session/run.ts` (`:757-759` passes facts; one `CatchUpFacts` per run; a run dep `catchUp: { enabled(): boolean }` is its `enabled`, live, read at each clip and each new Soniox stream), `src/app/session.ts` (wires that dep to `() => useSettingsStore.getState().playbackCatchUp`), `src/providers/local_native/adapter.ts` (`:515` one heard piece per final; the cut path, `cut.final` / `seal`, states heard pieces too, as Local Inference does with `heardIn`; tests in `src/providers/local_native/*.test.ts`), `src/providers/localInference/adapter.ts` (only if `HeardSpan`/`heardIn`/`weightOfText` are file-private: move them, unchanged, to a module both adapters import, so they are not copied); `src/lib/local-inference/native/speechTiming.ts` is only read.

**Interfaces:**
```ts
export class CatchUpFacts {
  constructor(o: { conversation(leg: LegName): Conversation | undefined; enabled(): boolean; backlogS(voice: LegName): number; clock: Pick<Clock, 'now'>;
    /** True when the voice's provider paces its own speech and the run started with the switch on (Task 12, branch A); absent: never. */ serverPaced?(voice: LegName): boolean });
  /** Facts for one clip: at a ref's first clip on a leg, its hint (design §6.4), kept for the ref; `engine` from Task 10. */
  facts(leg: LegName, ref: number | undefined, pcm: Int16Array, voice: LegName): ClipFacts;
  /** The latest heard `endAt` of the source segment the ref translates; shared by the hint, the lag and the engine factor. */
  sourceEndAt(leg: LegName, ref: number): number | undefined;
}
```
Hint: the source segment on `leg` whose `origin` equals the translation ref's; S = last heard `endAt` − first `startAt` (seconds); none when S < `HINT_MIN_SOURCE_S`, no heard pieces, or fewer than `HINT_MIN_REFS` finished refs; `T̂ = estimateSpeechSeconds(text) × κ`; `hint = clamp(T̂ / (HINT_SLACK · S), 1, MAX_CATCH_UP)`. κ: per leg, EMA (`KAPPA_ALPHA`) of (the ref's pcm seconds × its engine factor ÷ its text's estimate), updated when a later ref's first clip arrives. The lookup runs once per ref, never per clip.

Local Native heard piece: `{ pieces: [{ at: 0, len: text.length, startAt: endAt − durationMs, endAt: now − recognitionTimeMs }], stableLen: text.length }` when `durationMs > 0`, else today's value (design §6.4, Local Inference's rule at `localInference/adapter.ts:676-679`). On the cut path (`jobSentences` 1-5 with punctuation: `adapter.ts:126,504-507`) the final's span is kept the same way (`startAt = endAt − durationMs`, `endAt = now − recognitionTimeMs`) and each sealed chunk states `heardIn(chunk, span)` with the span's `taken` advanced by the chunks before it, as `localInference/adapter.ts:696-697,766` does; a pending tail states none.

- [ ] **Step 1: Failing tests:** no hint before three finished refs; a 6 s-estimate translation of a 3 s source with κ 1 → `clamp(6/3.6)` = 1.67 → the cap 1.5, of a 5 s source → 1; a source without heard pieces or a ref without origin → no hint; the lookup runs once per ref (spy); κ moves by the EMA and divides out the engine factor; `run.ts` hands the facts to `playback.audio`; a Local Native final states the piece with those times, and its History sentence times come out given (`src/lib/history/capture/cut.ts:25`); on the cut path (two sentences in one final, `jobSentences` 2) each sealed chunk states pieces whose times lie inside the final's span and follow the chunk order, the second chunk starting where the first ended, and a pending tail states none; `durationMs` 0 states none.
- [ ] **Step 2:** Implement. `VT src/lib/session src/providers/local_native src/lib/history` → pass; `TC`.
- [ ] **Step 3:** Commit `feat(session): per-sentence catch-up hint; Local Native states when it heard a sentence`.

### Task 10: Soniox feed-forward

**Files:** `src/lib/contract/adapter.ts` (`EnginePacing`, `StartRequest.pacing`), `src/lib/contract/speech.ts` (`SpeechStartRequest.pacing`), `src/lib/session/run.ts:437-446` (the run's `CatchUpFacts` is the pacing), `src/lib/plan/compositeLeg.ts:136-144` (passes it to the voice), `src/providers/soniox/ttsUnit.ts:91-104`, `src/providers/soniox/speech.ts` (`LegSpeechOptions.pacing`; the home leg per ref), `src/providers/soniox/ttsStream.ts:62,421-446` (`speedFor` asked in `openSegment`), `src/lib/session/catchUpFacts.ts`. Tests beside each, plus `compositeLeg.test.ts`.

**Interfaces:**
```ts
// contract/adapter.ts
/** Engine-side catch-up, asked when a voice opens a stream whose speed is fixed for its life (Soniox, design §6.5). */
export interface EnginePacing {
  /** The speed to open with: `speed` (the user's) × the engine factor for this ref, within [min, max]; the applied factor is recorded for the ref's clips. */
  speedFor(o: { voice: LegName; leg: LegName; ref: Ref; speed: number; min: number; max: number }): number;
}
// StartRequest and SpeechStartRequest
pacing?: EnginePacing;
// ttsStream.ts — SonioxTtsOptions
/** Asked at each new segment; absent: `speed`. */
speedFor?: (ref: number | undefined) => number;
```
`CatchUpFacts.speedFor`: off, or no heard source → `speed`; else lag = `(now + backlogS(voice)·1000 − sourceEndAt(leg, ref)) / 1000` s (where the voice's queued audio ends, or now when it is empty, minus the source's end), then `engineSpeed` (Task 5); it records the applied factor for (voice, leg, ref), and `facts()` puts it on that ref's later clips as `engine`. Soniox passes `min 0.7, max 1.3` (its API's range) and the voice's own speed.

- [ ] **Step 1: Failing tests:** switch off → every stream opens at the user's speed, as today; lag 2 s → user's speed; lag 50 s with u 1.0 → 1.3, the ref's next clips carry `engine` 1.3 and the stage caps their client rate at 1.5/1.3; u 1.2 → 1.3, `engine` 1.0833; a later segment of the same ref with a lower lag records the new factor; no heard source → user's speed; face-to-face: a row read in the other leg's voice resolves its source on its home leg and its backlog on the reading voice; `openSegment` sends what `speedFor` returned (1.0 omitted, as today); the composite passes `pacing` to the voice; a recycled socket keeps asking.
- [ ] **Step 2:** Implement. `VT src/lib/contract src/lib/plan src/lib/session src/providers/soniox` → pass; `TC`.
- [ ] **Step 3:** Commit `feat(soniox): open each speech stream faster when the leg lags, within the shared cap`.

### Task 11: Before/after on recorded provider audio, tuning, and 1.5× samples

**Files:** create `scripts/dev/catch-up-probe/replay.mts` and, for its pure parts, `scripts/dev/catch-up-probe/replayLib.mts` + `replayLib.test.ts` (the script runs on import, so nothing testable lives in it). Paths come from arguments or environment (`CU_DIR`, `CU_SAMPLES_DIR`), never written into the files. Data (not committed): round 1 in `.superpowers/wire-probes/catch-up/`, round 2 in `.superpowers/wire-probes/catch-up2/` (`<provider>-<run>.jsonl` + `.wav`, Doubao `ast2-*-s<N>.ogg`, `source-*.wav` + `.vad.json`).

The script feeds each recording's chunks at their arrival times through `CatchUpStage` with a virtual timeline and clock and `createInlineStretch` (real WASM), once off and once on, and prints per provider: end lag (last playback end − last source speech end), peak backlog, seconds trimmed and stretched, max rate, entries, exits and starvation flushes, and the largest step at each entry and exit junction against the source's step there. Chunks below RMS 0.002 are skipped, as the adapters skip them (`analyze.py`'s rule); Doubao sentences are read as the app emits them (one clip per sentence). Palabra is stretched here (no server tempo in a replay). The recordings were made at fixed engine speeds, so the Soniox engine factor is not replayed (Task 14 covers it).

- [ ] **Step 1:** A small test for `replayLib` (chunking a recording from its jsonl durations; lag and backlog from a schedule) — `VT scripts/dev/catch-up-probe`.
- [ ] **Step 2:** Run it over both rounds (`nice -n 19`). Ledger the table. Expected: "off" reproduces `measurements.md`'s 1× end lag and peak backlog within 0.5 s; "on" is never worse than "off" and within max(10 %, 1.5 s) of the 1.5-cap, 0.03/s-slew simulation (en→ja Qwen 20.0 s, Palabra 9.3 s, Doubao 6.3 s; ja→en Qwen 6.3 s, Palabra 7.1 s; design §1's 18.7 / 8.9 / 6.0 / 5.9 / 7.2 are the same runs before the slew was slowed, so the ledger reconciles the two), and its summed rate change per minute within 25 % of that simulation's (Doubao en→ja 1.6, ja→en 1.4); no junction step above the source's own step there plus 0.01 FS. A larger difference gets a ruling naming the rule that causes it (entry rule, slew, starvation flush).
- [ ] **Step 3: Samples for the owner.** For Qwen, Doubao and Palabra en→ja and Qwen ja→en, a 30 s excerpt where the stage runs at or near 1.5×, before and after, mono Ogg Opus, written to `$CU_SAMPLES_DIR`, set to `/home/jiangzhuo/.raft/agents/559dd317-4ac9-4dfe-b263-6c5cb413d39a/work/playback-speed/samples-catchup/` in the shell (not committed); ledger the file list. The controller publishes them; tuning goes on unless the owner objects.
- [ ] **Step 4:** Tuning ruling: keep or change `GAIN_PER_S`, `RATE_SLEW_PER_S`, `PAUSE_KEEP_MS`, `EDGE_KEEP_MS`, `SILENCE_RMS`, as a ledger ruling with the replay numbers. `RATE_SLEW_PER_S` (the owner's 0.03) moves only toward equal-or-smoother (not above 0.03), with the replay numbers and a listening check, and the controller reports any change to the owner; listen to five entries and five exits per provider and to Doubao's trimmed sentence edges before any change. A changed constant is its own commit with the replay table in the message body.
- [ ] **Step 5:** Commit `chore(dev): replay recorded provider audio through the catch-up stage`.

---

## Phase 3 — Palabra

### Task 12: Palabra's tempo under the global switch, measured first

**Files:** `src/providers/palabraai/settings.ts:39,57,111` (drop `autoTempo`), `src/providers/palabraai/PalabraSettings.tsx:43,102` (drop the row), `src/providers/palabraai/config.ts:23,39`, `src/providers/palabraai/wire.ts:127`, `src/lib/run/types.ts:42` (`SharedSettings.catchUp`), `src/lib/session/shared.ts` (`buildSharedSettings`, called at `appShape.ts:226`; `catchUp` set from the run's `catchUp.enabled()` at start only), `src/locales/*/translation.json` (drop `settings.autoTempo`); tests beside them. Branch A also: `src/lib/provider/types.ts` (`pacesItsSpeech?: true`), `src/providers/palabraai/provider.ts`, `ClipFacts.serverPaced` in the stage and `CatchUpFacts` (its `serverPaced(voice)` option, built in `run.ts` from `pacesItsSpeech` and the start-time switch), `stage.test.ts`.

- [ ] **Step 0: Measure first** (design §8). First edit `scripts/dev/catch-up-probe/probe.mts` (add it to this task's files; stage only that path): its auto-tempo case hard-codes `max_tempo: 1.35` (line 197) and fixes the desired level at `PALABRA_DEFAULTS`; make it `max_tempo: MAX_CATCH_UP` and read `desired_queue_level_ms` from `CU_DESIRED_MS`. Unless the measurement work has already done it, run the probe's Palabra auto-tempo case (the app's `set_task` plus `auto_tempo: true, min_tempo: 1.0, max_tempo: 1.5`) with `CU_DIR=catch-up2` on round 2's sources, en→ja (`CU_SRC=en CU_DST=ja`) and ja→en, at `desired_queue_level_ms` 8000 and 5000; key from `~/.config/eval-keys/palabra-key`, never written anywhere. Transcribe the received audio back (Soniox STT) and align it with Palabra's `translated_transcription` text: a translated sentence with no matching speech is a drop. Ledger, per run: translated audio seconds, sentences dropped, end lag, against the auto-tempo-off rows of `measurements.md` (227.6 s / 81.2 s en→ja; 156.2 s / 28.0 s ja→en). Ruling: **A** (no drops at the chosen level) or **B** (drops at both).
- [ ] **Step 1: Failing tests, both branches:** Palabra's settings no longer carry `autoTempo` and its view shows no "Adaptive Speech Speed" row (a stored value is ignored); `SharedSettings.catchUp` follows the switch at start. **A:** with the switch on, `set_task` carries `auto_tempo: true, min_tempo: 1.0, max_tempo: MAX_CATCH_UP` and the measured desired level; off, `auto_tempo: false` and no bounds; Palabra's clips are `serverPaced` (only in a run that started with the switch on, so the server was asked to pace), trimmed and never stretched. **B:** `auto_tempo: false` always, no bounds; Palabra's clips go through the stretcher.
- [ ] **Step 2:** Implement the ruled branch; update the `settings.ts:46` comment. `VT src/providers/palabraai src/lib/run src/lib/session src/lib/audio src/locales` → pass; `TC`.
- [ ] **Step 3:** Commit `feat(palabra): speech tempo follows the catch-up switch` (A) or `feat(palabra): catch up on the client; server tempo stays off` (B).

---

## Phase 4 — Telemetry

### Task 13: Session-log frames and the `playback_catch_up` event

**Files:** `src/lib/session/catchUpFacts.ts` (reports, per-ref records, summaries), `src/lib/session/run.ts` (subscribe to `onClipReport` for the run, frames through `deps.frames`), `src/lib/session/runner.ts:150` (send the summaries before `translation_session_end`), `src/lib/analytics.ts` (event type), `docs/ANALYTICS_EVENTS.md` (new section). Tests: `catchUpFacts.test.ts`, `runner.test.ts`.

**Interfaces:**
```ts
// CatchUpFacts, added
report(r: ClipReport): void;                       // groups by voice and ref; a ref is finished when a later ref's report arrives, or at run end
summaries(enabled: boolean): PlaybackCatchUpSummary[];   // one per voice that played; pure
emitSummaryFrames(): void;                         // the `playback.catch_up.summary` frames, called once at run end
// analytics.ts
'playback_catch_up': {
  session_id: string; provider: string; stages?: SessionStages; channel: LegName;
  enabled: boolean; server_paced: boolean; clips: number;
  received_s: number; played_s: number; trimmed_s: number; stretched_s: number;
  rate_mean: number; rate_max: number; engine_rate_mean?: number; engine_rate_max?: number; hinted_refs: number;
  stretch_entries: number; stretch_exits: number; starved_flushes: number;
  backlog_p50_ms: number; backlog_p95_ms: number; backlog_max_ms: number;
  lag_p50_ms?: number; lag_p95_ms?: number; lag_max_ms?: number; lag_refs: number;
  arrival_rate: number; arrival_rate_max_5s: number; stretch_fallbacks: number;
};
```
Frames (`direction: 'in'`): `playback.catch_up` per finished ref `{ voice, ref, clips, in_s, out_s, trimmed_s, rate_mean, rate_max, engine?, backlog_s, hint?, lag_s? }`; `playback.catch_up.summary` per voice at run end; `playback.catch_up.unavailable` once when stretching turns off. Lag of a ref: its last clip's `endAt` − `sourceEndAt` (design §9), looked up once when the ref finishes. Arrival rate: received seconds ÷ (last − first `arrivedAt`); the 5 s maximum over a sliding window. Engine rates only for voices that carried an engine factor. Seconds rounded to 0.01, ms to integers. `server_paced` is false in branch B.

- [ ] **Step 1: Failing tests:** per-ref frames with the right fields; lag only where the source has heard pieces; percentiles on a known backlog series; arrival rates on a known arrival series; engine mean/max on a known series and absent without one; entry/exit/flush counts from the last report; one event per voice that played, none for a voice that played nothing; the event is sent before `translation_session_end` and passes the guard's redaction unchanged (numbers, booleans, ids).
- [ ] **Step 2:** Implement; document the event, each property, and the local-provider lag caveat (design §6.4) in `docs/ANALYTICS_EVENTS.md`, noting that `translation_completed.latency_ms` is a different quantity.
- [ ] **Step 3:** `VT src/lib/session src/lib/analytics src/app` → pass; `TC`. Commit `feat(session): log and report playback catch-up per voice`.

### Task 14: The built app, then real sessions

**Files:** `src/providers/fake/scripts.ts` (+ `generate.ts`): a `flood` script — for 120 s, an exchange every 2 s whose translated audio is 2.6 s (tone, a 600 ms silence inside it), so it arrives at 1.3× real time: within reach of trimming plus 1.5×, beyond reach of 1×; stated origins and heard source timing; `e2e/specs/catch-up.spec.ts`; `e2e/specs/real-catch-up.spec.ts` (`@real`).

- [ ] **Step 1:** Fake script test (`src/providers/fake/scripts.test.ts`): `flood` is listed and outpaces real time. Runner integration test `src/lib/session/run.catchUp.test.ts`: the runner with the fake provider's `flood`, `createPlayback` on a fake graph and `createInlineStretch`, on a virtual clock: with catch-up on, the backlog's p95 stays under a bound set from the virtual-clock run's measured peak plus 1 s (about 4 s: at the 0.03/s slew the backlog at arrival peaks near 3 s before the rate catches up) and the reports show rate > 1 and trimmed seconds; with it off, the backlog ends above 10 s; the summary frames and one `playback_catch_up` event per voice come out.
- [ ] **Step 2:** `catch-up.spec.ts` on the e2e build with the fake provider and diagnostic logs seeded on: after 40 s the Logs panel lists `playback.catch_up` lines with `rate_max` > 1 and trimmed seconds > 0, and no `playback.catch_up.unavailable`; the same run with the setting off shows no stretch. `nice -n 19 npm run e2e:build && npm run e2e -- catch-up` → pass.
- [ ] **Step 3:** `real-catch-up.spec.ts`: Soniox (key from `E2E_SONIOX_KEY`, the repo convention of `real-soniox.spec.ts`; the shell fills it from the key file; never written to a file or log), en→ja on round 2's continuous English source (path from `E2E_CATCHUP_SOURCE`, skipped when unset; the file is `source-en.wav`, made by `scripts/dev/catch-up-probe/make-source2.py`) through the fake microphone, once with catch-up on and once off; it records the two `playback.catch_up.summary` frames and the per-ref `engine` values. Run it; ledger both summaries (lag p50/p95/max, backlog p95/max, arrival rate, engine mean/max). Expected: end lag well under round 3's client-only 49.4 s and near its fixed-1.3 estimate of about 21 s, and the engine factor rising without flipping between neighbouring segments; otherwise a ruling that tunes `ENGINE_TARGET_LAG_S` / `ENGINE_GAIN_PER_S` and a rerun.
- [ ] **Step 4:** One Local Native session with a streaming card on CPU (Qwen3-TTS 0.6B), catch-up on: ledger the `local.native.tts.prebuffer` frames' `stalls` against an off run (design §14 risk 1).
- [ ] **Step 5:** Commit `test(e2e): playback catch-up in the built app, and a real Soniox check`.

---

## Phase 5 — Small fixes

### Task 15: Hide the Local Native speed slider for families that ignore speed

**Files:** `src/lib/local-inference/native/speechTiming.ts` (`SPEED_FAMILIES`, `appliedSpeed`: shared by the engine and the renderer, as `estimateSpeechSeconds` already is, `electron/engine/tts/backend.ts:25`), `electron/engine/catalog/types.ts` + `tts.ts` (`TtsModel.speed` derived from it, beside `STREAMING_FAMILIES` at `tts.ts:527`), `electron/engine/accel/handlers.ts:184-188` (`entry.speed`), `src/lib/local-inference/native/nativeProtocol.ts:26` (`speed?: boolean`), `src/providers/local_native/LocalNativeSettings.tsx:35-39`. Tests: `electron/engine/catalog/catalog.test.ts`, `src/providers/local_native/LocalNativeSettings.test.tsx`.

**Interfaces:** `SPEED_FAMILIES: ReadonlySet<string> = new Set(['supertonic','kokoro_tts','kitten_tts','inflect_v2','piper_tts','sanotts','tiny_voca','zipvoice'])`; `appliedSpeed(family: string | undefined, speed: number): number` (the speed for a family in the set, else 1; used in Task 16); the slider shows when the leg's resolved speech card has `speed !== false` (absent from an older engine: shown, as today).

- [ ] **Step 1: Failing tests:** `SPEED_FAMILIES` equals the families `native/src/sk_tts_request.cpp` passes `speed`/`speaking_rate` to (the test reads the C++ block and extracts them, so the lists cannot drift; the extractor reads `is(f, "name")` literals, including the `speaking_rate` supertonic line, and maps the `is_sanotts(f)` helper to `sanotts`); every TTS card's `speed` follows its family; the model info carries it; the settings view hides the slider for a Qwen3-TTS card and shows it for Supertonic and for a card with no `speed` field.
- [ ] **Step 2:** Implement. `VT electron/engine/catalog src/providers/local_native src/lib/local-inference` → pass; `npm run -s typecheck:engine`.
- [ ] **Step 3:** Commit `fix(local-native): show the speed slider only for voices that honour it`.

### Task 16: `estimateSpeechSeconds` with a speed

**Files:** `src/lib/local-inference/native/speechTiming.ts:33`, its callers `src/lib/local-inference/native/NativeTtsClient.ts:145`, `src/providers/local_native/preBuffer.ts:156` (+ `speech.ts` passes the speed), `electron/engine/tts/backend.ts:51,65,266`. Tests beside each.

**Interfaces:** `estimateSpeechSeconds(text: string, speed = 1): number` = the per-script sum ÷ `speed` (a non-finite or non-positive speed counts as 1); `streamedAudioCapSeconds(text, speed = 1)` and `oneShotMs(text, rtf, speed = 1)` in `backend.ts` gain the same trailing parameter. Callers pass `appliedSpeed(family, speed)` (Task 15): `NativeTtsClient` from the family its `ready` reported, `SpeechPacer` from `speakNative`'s `opts.family`/`opts.speed`, the engine from the loaded card's family.

- [ ] **Step 1: Failing tests:** speed 2 halves and 0.5 doubles the estimate; 0 and NaN count as 1; the native client's budget, the pacer's estimate and the engine's cap and deadline scale for Supertonic at 0.5 and do not for Qwen3-TTS.
- [ ] **Step 2:** Implement. `VT src/lib/local-inference src/providers/local_native electron/engine/tts` → pass; `npm run -s typecheck:engine`.
- [ ] **Step 3:** Commit `fix(local-native): speech length estimates follow the applied speed`.

---

### Task 17: Final verification

- [ ] **Step 1:** `VT src electron scripts` → pass; `TC` (no new error against the baseline); `npm run -s typecheck:engine`; `nice -n 19 npm run build && nice -n 19 npm run extension:build && npm run check:stretch-wasm && npm run check:lindera-wasm`.
- [ ] **Step 2:** Ledger: the replay table and the samples list (Task 11), the Palabra ruling and its numbers (Task 12), the real-session summaries (Task 14), the module size and timing (Task 4), the junction measurements (Task 6), every ruling, and what is left for further measurement.
- [ ] **Step 3: Sanitize** `docs/superpowers/specs` and `docs/superpowers/plans` for this feature: remove chat message ids, card ids, thread ids, agent/workspace paths and machine names, before asking the owner to push. Files the tasks add (code, scripts, e2e) already carry none of them: paths come from environment variables or arguments.
- [ ] **Step 4: Ask the owner** for the push of `feat/playback-catch-up` to `kizuna-ai-lab/sokuji`, and separately for a PR from it to `main` on `kizuna-ai-lab/sokuji`, with the ledger summary. Stop until each is answered.
