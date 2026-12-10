# Local Native: a speech cap cuts back at the last pause — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When an offline Local Native recognizer's turn reaches its length cap, the segment ends at the last pause before the cap (the rule the other local engines already use), and the audio after that pause opens the next segment.

**Architecture:** The turn detector runs its existing `capAtPause` rule for Local Native's audio-and-marks output. The marks relay, which has already sent the audio, puts the `end` mark where the cap fell and adds `back`: how many 16 kHz samples before it the cut lies. The offline engine splits its buffered segment there, transcribes the head, and opens the next segment with the tail. With live text on, it refuses the split when settled text passes the cut, and then cuts as today.

**Tech Stack:** TypeScript, Vitest, Electron engine process (`electron/engine`), renderer workers.

**Spec:** `docs/superpowers/specs/2026-12-10-native-cap-at-pause-design.md`

## Global Constraints

- `back` counts 16 kHz samples, is an integer, is set only on the `end` mark of a cap cut, and is at most the look-back plus one frame: `CAP_LOOKBACK_MS` (3000 ms = 48000 samples) + 512.
- Cut-back is on only for Local Native when its recognizer runs offline (`config.asr.streaming` is falsy). Streaming Local Native cards and Voxtral send no `back` and cut exactly as today.
- Unchanged: `NATIVE_LIMIT` (`{ maxSpeechSeconds: 19 }`), `CAP_LOOKBACK_MS` (3000), the pause rule in `turn-detector-core.ts`, silence, Smart Turn and release endings.
- A consumer that ignores `back` must see the `end` mark at exactly today's position (where the cap fell).
- With live text on, the split is allowed only when `Commit.settledAt` (seconds) × 16000 ≤ the head's length in samples; with no settled text, or live text off, it is always allowed. A refused split is handled exactly as today.
- The head's result: `startSample` unchanged, `durationMs` the head's, `recognitionTimeMs` = transcription time + `back` / 16 ms.
- No machine names, people, agent names, task numbers or local paths in code, comments, test names, commit messages or docs.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Run test suites and type checks under `nice -n 19`.

## Review Focus

1. A held key (manual turns) that reaches the cap: the cut follows the loudness rule; with a quiet frame the `end` carries `back`, without one the frame is split where the cap fell and no `back` is sent (Task 3 tests).
2. Two caps in one long turn: the second split happens in a segment that began with the first split's tail, and every sample lands in exactly one segment (Task 2 test).
3. A turn that ends (silence, release, drain at stop) right after a split: the tail is transcribed as its own segment, never dropped and never duplicated (Task 2 test).
4. `back` at or past the open segment's length (the engine's segment started later than the detector thinks): cut as today, nothing thrown (Task 2 test).
5. Live text where the settled bound equals the head's end exactly: allowed; one sample past: refused (Task 2 test).

---

### Task 1: `Commit` remembers where its settled text was heard

**Files:**
- Modify: `electron/engine/asr/commit.ts` (`Hyp`, `Commit.push`)
- Test: `electron/engine/asr/commit.test.ts`

**Interfaces:**
- Produces: `Commit.settledAt: number` (getter) — audio seconds from the segment's first sample: the `at` of the oldest of the agreeing hypotheses at the most recent settle; `0` while nothing is settled.

- [ ] **Step 1: Write the failing tests** in a new `describe('settledAt', …)`:

```ts
it('is 0 until something settles', () => {
  const c = new Commit();
  c.push('a b c d', 1.0);
  c.push('a b c d', 1.5);
  expect(c.settledAt).toBe(0);
});
it('is the oldest agreeing run\'s window end at the settle', () => {
  const c = new Commit();
  c.push('a b c d', 1.0);
  c.push('a b c d e', 1.5);
  c.push('a b c d e f', 2.0);           // three agree on a b c d: settles
  expect(c.settled).not.toBe('');
  expect(c.settledAt).toBe(1.0);
});
it('moves with each later settle', () => {
  const c = new Commit();
  for (const [h, at] of [['a b', 1.0], ['a b c', 1.5], ['a b c d', 2.0], ['a b c d e', 2.5]] as const) c.push(h, at);
  expect(c.settledAt).toBe(1.5);
});
it('a pause lift settles the held-back word and records the oldest window', () => {
  const c = new Commit();
  for (const at of [1.0, 1.2, 1.4]) c.push('a b c', at);       // settles 'a b', 'c' held back
  expect(c.settledAt).toBe(1.0);
  c.push('a b c', 1.7);                                          // unchanged 0.7 s ≥ 0.6 s: hold-back lifted
  expect(c.settled).toBe('a b c');
  expect(c.settledAt).toBe(1.2);
});
it('a push that settles nothing keeps the last value', () => {
  const c = new Commit();
  for (const [h, at] of [['a b c', 1.0], ['a b c', 1.5], ['a b c d', 2.0]] as const) c.push(h, at);
  const before = c.settledAt;
  c.push('x y z', 2.5);
  expect(c.settledAt).toBe(before);
});
```

The values above were traced through the current rule (agree 3, hold-back 1, settle 0.6 s); the rule does not change.

- [ ] **Step 2: Run** `nice -n 19 npx vitest run electron/engine/asr/commit.test.ts` — Expected: the new tests FAIL (`settledAt` undefined).
- [ ] **Step 3: Implement.** `Hyp` gains `at: number`; `push` stores it; in the branch where `c > 0` (a settle), set a private `settledAtSec = this.hyps[0].at`; expose it as `get settledAt(): number`.
- [ ] **Step 4: Run** the same command — Expected: all `commit.test.ts` tests PASS.
- [ ] **Step 5: Commit** `feat(asr): the commit rule remembers where its settled text was heard`.

### Task 2: The offline engine splits a segment at a cap's `back`

**Files:**
- Modify: `electron/engine/asr/engine.ts` (`mark`, `cut`), `electron/engine/asr/handlers.ts` (`AsrEngineLike.mark`, `vadMarkHandler`)
- Test: `electron/engine/asr/engine.test.ts`, `electron/engine/asr/handlers.test.ts`

**Interfaces:**
- Consumes: `Commit.settledAt` (Task 1).
- Produces: `AsrEngine.mark(event: string, back?: number): Promise<AsrEvent[]>`; the sidecar message `{ type: 'vad_mark', event, back? }` (`back` a number of 16 kHz samples; anything else is ignored).

Behaviour of `mark('end', back)` (offline only):
1. `back` is used when it is an integer > 0, `back < segLen`, and the split is allowed (Global Constraints). Compare in samples: `Math.round(utt.commit.settledAt * 16000) <= segLen - back`, both counted from the segment's first sample (pre-roll included), as the re-run windows are.
2. Used: the head is `seg[0, segLen − back)`, transcribed through `cut(utt, extraMs)` with `extraMs = round(back / 16)` added to `recognitionTimeMs`. The tail `seg[segLen − back, segLen)` becomes the ring (`ring = [tail]`, `ringLen = back`) instead of the ring being cleared, so the next `start` opens with it and its `segStart` is the cut.
3. Not used: exactly today's `end`.
4. Streaming modes ignore `back`.

- [ ] **Step 1: Write the failing engine tests** in a new `describe('a cap cut back at a pause (end with back)', …)`, using `offlineEngine()` (16 kHz, `EchoBackend`) and `pcm(n, value)` with distinct values for head and tail so each `backend.calls[i]` can be checked sample by sample. Feed nothing before the first `start`, so there is no pre-roll:
  - `splits the segment: the head is transcribed, the next start opens with the tail` — `start`; feed `pcm(16000, 1000)` then `pcm(8000, 2000)`; `mark('end', 8000)`; `mark('start')`; feed `pcm(1600, 3000)`; `mark('end')`. Expect `backend.calls[0]` to be 16000 samples, all `1000/32768`; `backend.calls[1]` to be 9600 samples: 8000 of `2000/32768` then 1600 of `3000/32768`.
  - `the head's startSample is unchanged, its durationMs is the head's, its recognitionTimeMs adds back` — with `engineSeams.now` stubbed to a fixed clock, the head's `recognitionTimeMs` is transcription time + 500 (8000 samples), `durationMs` the head's length; the next segment's `startSample` equals the head's `startSample` + head length.
  - `back at or past the segment length cuts as today` — `mark('end', segLen)` and `mark('end', segLen + 1)`: one call with the whole segment; the next `start` opens with no tail.
  - `back 0, negative, fractional or missing cuts as today`.
  - `two caps in a row: every sample in exactly one segment` — start, feed A, end(back b1), start, feed B, end(back b2), start, feed C, end: three calls whose concatenation (pre-roll aside) is A+B+C in order.
  - `a turn that ends right after a split transcribes the tail alone` — end(back), start, end: the second call is exactly the tail.
  - `a cancel right after a split drops the tail` — end(back), start, cancel: one call only.
  - `a streaming engine ignores back` — in the existing streaming `describe` style: `mark('end', 8000)` behaves as `mark('end')`.
- [ ] **Step 2: Write the failing live-text tests** in the same `describe`, using `liveEngine(true)`, `mark('start')`, `mark('confirm')` and `settleTheCat` as the existing live-text tests do. After `settleTheCat` the open segment is 2.2 s (35200 samples, pre-roll included) and `settledAt` is 1.2 s (19200 samples), so a split is allowed for `back ≤ 16000`:
  - `with live text, a split is allowed when the settled text was heard before the cut` — `mark('end', 8000)`: the final's transcription window is 1.7 s (27200 samples) and its text starts with `the cat`.
  - `with live text, a split is refused when settled text passes the cut, and the end is today's` — `mark('end', 20000)`: the final's window is the whole 2.2 s, and the next `start` opens with no tail (its segment begins with fresh audio only).
  - `the bound is inclusive` — `mark('end', 16000)`: allowed (window 1.2 s); in a fresh engine, `mark('end', 16001)`: refused (window 2.2 s).
  - `the next segment's first re-run covers the tail` — after `mark('end', 8000)` and `mark('start')`, the next re-run's window (`backend.calls[n].seconds`) is 1.0 s: the 0.5 s tail plus `RERUN_FIRST_S`.
- [ ] **Step 3: Write the failing handler test** in `describe('vad_mark and asr_flush')`: `vad_mark carries back to the engine` — `{ type: 'vad_mark', event: 'end', back: 8000 }` reaches `mark('end', 8000)`; a non-number `back` (e.g. `'x'`) reaches `mark('end', undefined)`.
- [ ] **Step 4: Run** `nice -n 19 npx vitest run electron/engine/asr/engine.test.ts electron/engine/asr/handlers.test.ts` — Expected: the new tests FAIL; existing ones pass.
- [ ] **Step 5: Implement** per the behaviour list above. `cut(utt, extraMs = 0)`. Splitting `seg` (an array of chunks) may split one chunk; keep both parts as views or copies, the builder's choice. `vadMarkHandler` passes `typeof msg.back === 'number' ? msg.back : undefined`.
- [ ] **Step 6: Run** the Step 4 command — Expected: PASS. Then `nice -n 19 npm run typecheck:engine` — Expected: exit 0.
- [ ] **Step 7: Commit** `feat(asr): a cap's end mark can cut the open segment back at a pause`.

### Task 3: The turn detector cuts back for a marks consumer that asks

**Files:**
- Modify: `src/lib/local-inference/workers/_shared/marks-relay.ts`, `turn-detector-leg.ts`, `turn-detector-protocol.ts` (`MarksOutput`, `DetectorInitMessage`), `src/lib/local-inference/workers/turn-detector.worker.ts`, `src/lib/local-inference/engine/TurnDetector.ts` (`TurnDetectorInit`)
- Test: `src/lib/local-inference/workers/_shared/marks-relay.test.ts`, `turn-detector-leg.test.ts`, `src/lib/local-inference/engine/TurnDetector.test.ts`

**Interfaces:**
- Produces: `RelayOutput` and `MarksOutput` marks: `{ type: 'mark'; event: 'start' | 'confirm' | 'end' | 'cancel'; back?: number }`; `DetectorLegOptions.cutBack?: boolean`; `DetectorInitMessage.cutBack?: boolean`; `TurnDetectorInit.cutBack?: boolean` (sent in the init message only when true).

Relay rule: the relay tracks `sent`, the 16 kHz position its audio has reached (a flushed frame's `to`, or a split boundary). On a `close` with `endedBy: 'cap'` whose `to` is at or before the held frame's `from` (or, with nothing held, before `sent`): flush the held frame, then post `{ type: 'mark', event: 'end', back: sent − to }`. Every other boundary behaves as now — including a silence close before the held frame, which still marks `end` before that frame with no `back`. `drop` never carries `back`.

- [ ] **Step 1: Write the failing relay tests** in `describe('MarksRelay on hand-written traces')`, with `rig()` (input sample i is the number i; `frames(0, 8)` relays 16 kHz `[0, 4096)` as input `[0, 6144)`):
  - `a cap cut before the held frame: the held frame goes out first, then end with back, then the continuation's start` — `open` at 0, then `frames(0, 8)`; `close` `{ from: 0, to: 7 * 512, endedBy: 'cap' }`; `open` at `7 * 512`. Tokens end with `[5376,6144)`, `end`, `start`; the `end` output has `back: 512`.
  - `with nothing held, back counts what was sent after the cut` — as above, with `await Promise.resolve()` before the close so the microtask has flushed the last frame: same tokens, same `back: 512`.
  - `a silence close before the held frame is as today: end before that frame, no back` — `close` `{ from: 0, to: 7 * 512, endedBy: 'silence' }`: tokens `…, [4608,5376), end, [5376,6144)`; no `back`.
  - `a cap close at or after the sent audio has no back` — `close` at `8 * 512` with `endedBy: 'cap'`: no `back`.
  - `a drop never has back`.
- [ ] **Step 2: Write the failing leg tests** in `describe('DetectorLeg: where a cap cuts')` (its 8-frame press cap and quiet seventh frame):
  - `marks with cutBack: the end sits at the cap and says the cut is a frame back` — `delivery: 'marks', cutBack: true`: the first `end` is after `8 * 768` input samples (as the existing marks test) and carries `back: 512` (the cap at `8 * 512`, the cut after the quiet seventh frame at `7 * 512`); the next mark is `start`.
  - `marks with cutBack and no quiet frame: the cap splits the frame, no back` — all-loud input: `end` where the cap falls, no `back`.
  - The existing test `marks: at the cap itself, since the audio before it has already gone out` stays unchanged (no `cutBack`, no `back`) — it is the Voxtral/streaming case.
- [ ] **Step 3: Write the failing `TurnDetector` test**: `init sends cutBack only when asked` — `init({ …, delivery: 'marks', cutBack: true })` posts an init message with `cutBack: true`; without it the message has no `cutBack` key.
- [ ] **Step 4: Run** `nice -n 19 npx vitest run src/lib/local-inference/workers/_shared/marks-relay.test.ts src/lib/local-inference/workers/_shared/turn-detector-leg.test.ts src/lib/local-inference/engine/TurnDetector.test.ts` — Expected: the new tests FAIL.
- [ ] **Step 5: Implement.** Relay per the rule above. Leg: `capAtPause: !marks || o.cutBack === true`, and update the comment above it (a marks consumer that holds the open segment itself can be told how far back the cut lies). Worker passes `cutBack: msg.cutBack`. `TurnDetector.init` adds `...(o.cutBack ? { cutBack: true } : {})`. Update the relay's header comment for `back`.
- [ ] **Step 6: Run** the Step 4 command — Expected: PASS.
- [ ] **Step 7: Commit** `feat(turns): a marks consumer can ask for a cap cut back at a pause`.

### Task 4: Local Native asks for it and carries `back` to the engine

**Files:**
- Modify: `src/providers/local_native/engines.ts` (`NativeAsrLike.sendVadMark`, `NativeTurnsLike.init`/`onMark`, `nativeAsr`, `nativeTurns`), `src/providers/local_native/adapter.ts` (turn detector init, `turnMark`), `src/providers/local_native/fakeEngines.ts`, `src/lib/local-inference/native/NativeAsrClient.ts` (`sendVadMark`)
- Test: `src/providers/local_native/engines.test.ts`, `src/providers/local_native/adapter.test.ts`, `src/lib/local-inference/native/NativeAsrClient.test.ts`

**Interfaces:**
- Consumes: `TurnDetectorInit.cutBack`, `MarksOutput` mark `back` (Task 3); sidecar `vad_mark` `back` (Task 2).
- Produces: `NativeAsrLike.sendVadMark(event: VadMarkEvent, back?: number): void`; `NativeTurnsLike.init(o: { …; cutBack?: boolean })`; `NativeTurnsLike.onMark: ((event: VadMarkEvent, back?: number) => void) | null`; `NativeAsrClient.sendVadMark(event, back?)` sends `{ type: 'vad_mark', event }` plus `back` only when it is a number > 0.

- [ ] **Step 1: Write the failing tests:**
  - `NativeAsrClient.test.ts`: `sendVadMark with back sends it; without, the message is unchanged` — `sendVadMark('end', 8000)` → `{ type: 'vad_mark', event: 'end', back: 8000 }`; `sendVadMark('end')` → `{ type: 'vad_mark', event: 'end' }`.
  - `engines.test.ts`: `nativeTurns passes cutBack to the detector and back to onMark` — `init({ …, cutBack: true })` → `d.inits[0]` has `cutBack: true`; a port message `{ type: 'mark', event: 'end', back: 512 }` reaches `onMark('end', 512)`.
  - `adapter.test.ts`: `an offline recognizer asks the turn detector to cut back; a streaming one does not` — the fake turns' recorded init has `cutBack: true` for an offline card and no `cutBack` for a streaming card.
  - `adapter.test.ts`: `an end mark's back reaches the sidecar with it` — `t.turns.mark('end', 512)` → the fake ASR records the mark with `back: 512`; a mark without `back` is recorded without it (extend `FakeNativeAsr` to keep `backs` alongside `marks`, and `FakeTurns.mark(event, back?)`).
- [ ] **Step 2: Run** `nice -n 19 npx vitest run src/lib/local-inference/native/NativeAsrClient.test.ts src/providers/local_native/engines.test.ts src/providers/local_native/adapter.test.ts` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The adapter passes `cutBack: true` to `turns.init` when `!config.asr.streaming`; `turns.onMark = (event, back) => this.turnMark(event, back)`; `turnMark` forwards `back` to `this.asr.sendVadMark`. `nativeTurns` forwards `cutBack` and `msg.back`; `nativeAsr` forwards `back`.
- [ ] **Step 4: Run** the Step 2 command — Expected: PASS.
- [ ] **Step 5: Commit** `feat(local-native): a cap cuts back at the last pause on offline recognizers`.

Ruling: no new adapter test for the head's heard span. The adapter already places a final's span from `durationMs` and `recognitionTimeMs` (`adapter.ts`, the offline rule, covered by its existing tests). The head's correct values are asserted in Task 2.

### Task 5: Whole suite, type checks, and the replay check

**Files:** none in the repo (the replay harness lives outside it).

- [ ] **Step 1: Run** `nice -n 19 npx vitest run` — Expected: all files pass (skipped as on main). Then `nice -n 19 npm run typecheck:engine` — Expected: exit 0. Then the renderer type check as on main (`nice -n 19 npx tsc --noEmit -p .`) — Expected: the same error count as main, no new errors in touched files.
- [ ] **Step 2: Replay baseline on main.** Run the replay harness over the six replay recordings (en, zh, ja × 2) with live text on, against a checkout of `main`, models cohere2nano, qwen3asr06, sensevoice, whisperturbo (and parakeet3 on English), GPU, one at a time, on a quiet machine. Score with its scorer.
- [ ] **Step 3: Replay the branch.** The harness composes the detector core and relay itself: set `capAtPause: true` there and pass the `end` mark's `back` to `vad_mark`, as the leg and adapter now do. Same recordings, models and machine.
- [ ] **Step 4: Check the pass bar.** For every model and language, the shown error is not worse than main's by more than 0.5 point. In the Japanese recording, the cap near 104.3 s cuts back about 2.9 s, and the shown text of the following segment starts with the half sentence the old cut lost ("安定な時代がありました" or its model's spelling). Count the caps that were cut back and the ones refused (expect most cut back). One extra run with live text off (cohere2nano, all six recordings) shows the finals alone not worse.
- [ ] **Step 5:** Record the numbers in the final report. No commit.
