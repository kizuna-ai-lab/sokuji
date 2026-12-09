# Live Text From Offline Recognizers (Pseudo-Streaming) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With Local Native on the desktop app and an offline native recognizer, source text appears and settles while the speaker talks, and each finished settled sentence is translated (and spoken) before the utterance ends.

**Architecture:** The engine (`electron/engine/asr/`) re-runs the offline model on the open segment whenever its one serial lane is idle, at an interval that follows the run time, and a pure commit module decides which words are settled. Partials carry the settled length and the run's timing, withheld until the turn detector sends a new `confirm` mark. The adapter shows settled + greyed tentative text, cuts settled sentences into translation jobs with the shared source cutter, and takes back a cancelled press. Every live surface greys text past a new `Row.stableEnd`.

**Tech Stack:** TypeScript, Electron engine process (`electron/engine`, own tsconfig), React 18, Vitest, SCSS, the native addon (`native/node`, `run(pcm, language, { signal })`).

**Spec:** `docs/superpowers/specs/2026-12-09-pseudo-streaming-design.md` (approved by the owner on 2026-12-09). Read it before any task; it is the authority where this plan is silent.

## Global Constraints

- Repository `kizuna-ai-lab/sokuji`. Work on branch `feat/pseudo-streaming` in worktree `.claude/worktrees/pseudo-streaming`, created from `docs/pseudo-streaming-design` after rebasing that local branch onto `origin/main` (the spec and this plan travel with the work). Never push, open a PR, or tag without asking the owner first; name the repository and branch when asking.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No links to artifacts.kizuna.ai in commits or PR text.
- Tests: `npx vitest run <files>`. Engine types: `npm run typecheck:engine`. App types: `npx tsc --noEmit -p tsconfig.json`. Long runs under `nice -n 19`.
- Streaming backends, the streaming engine loop, the browser engine (WASM/WebGPU workers other than the shared turn detector), VAD defaults, Smart Turn and the 19 s cap are not changed.
- Values, verbatim from the spec:
  - first re-run Δ0 = 0.5 s of audio after the start mark; then Δ = clamp(4 × r, 0.5 s, 2 s), r = wall time of the utterance's latest re-run;
  - r > 0.5 s: no more re-runs this utterance; if that was the utterance's first re-run, it counts a strike, and none for the rest of the session once three utterances in a row had one (a fast first re-run resets the count);
  - commit: 3 agreeing runs; hold-back 1 word, or 2 characters when the token is CJK; settle after ≥ 0.6 s of audio with unchanged tokens; re-anchor on the settled text's last ≤ 6 tokens with at most ⌊n/3⌋ edits;
  - warm-up on GPU plans only, at init before `ready`: quiet tone `0.05 × sin(2π · 220 Hz · t)` at 1, 2, 3, 5, 7, 10, 13 and 19 s; Whisper (catalog `graphFamily === 'whisper'`) once, 1 s;
  - setting `liveText`, default `true`; en label "Show text while speaking"; en help "Re-runs the recognizer during speech so text and translations appear sooner. Uses more GPU or CPU."
- Re-runs never queue in front of a final: one job on the chain at a time, an end/cancel mark aborts the running re-run first.
- Settled text never changes, disappears or repeats; a tentative word is never translated or spoken; a failed re-run sends nothing and degrades nothing.

## Review Focus

1. **The session stops, or the socket closes, while a re-run is running** — nothing more is sent, `close()` aborts the run and the model still unloads. (Task 2: `close during a running re-run sends nothing and still unloads`.)
2. **Another connection's init replaces the model while a re-run is running** — the old re-run's result never reaches anyone. (Task 2: `a re-run that outlives a re-init is dropped`.)
3. **Re-runs or the final return empty text** (silence, noise, a model that gives up) — no empty partial; a final whose hypothesis is empty still returns the settled text. (Task 2: `an empty final hypothesis returns the settled text`.)
4. **A session that only transcribes, or has translation off** — partials still show with stable lengths; no cutter and no job. (Task 9: `without translation a live partial makes no job`.)
5. **A stable length outside `[0, text.length]`** (a buggy or older engine, a trimmed lead) — clamped wherever it is read, never a crash or a wrong split. (Task 9: `clamps a stable length past the text`; Task 10: `clamps stableEnd to the row`.)

---

### Task 1: Commit rule module

**Files:**
- Create: `electron/engine/asr/commit.ts`
- Test: `electron/engine/asr/commit.test.ts`

**Interfaces:**
- Produces:
  - `export interface Token { norm: string; start: number; end: number; cjk: boolean }` — `[start, end)` indexes the original text.
  - `export function tokenize(text: string): Token[]`
  - `export function anchorEnd(settled: readonly string[], hyp: readonly string[], m = 6): number` — index in `hyp` just after the match, `-1` for none, `0` when `settled` is empty.
  - `export class Commit { constructor(opts?: Partial<CommitOptions>); push(hypothesis: string, at: number): { settled: string; tentative: string }; final(hypothesis: string): string; get settled(): string }`
  - `export interface CommitOptions { agree: number; anchor: number; settleSec: number }`, `export const COMMIT_DEFAULTS: CommitOptions = { agree: 3, anchor: 6, settleSec: 0.6 }`
- `at` is the audio time in seconds (from the segment's first sample) at which the re-run's window ended.

Reference: the phase-1 harness's rule, `~/Desktop/kizunaai/sokuji/.claude/worktrees/pseudo-stream/spike/eval.mjs` `commitSegment` and `lib.mjs` `anchorEnd` (throwaway, uncommitted, LittleBlack). Differences here: tokens by script, settled kept as original text, one instance per segment fed incrementally.

- [ ] **Step 1: Write the failing tests** (`// @vitest-environment node`, `import '../test/env'` like `engine.test.ts`)

```ts
describe('tokenize', () => {
  it('splits CJK into characters and other scripts into words, ignoring punctuation', () => {
    expect(tokenize('今日はＧＰＵが3.5倍, Don’t stop.').map((t) => t.norm))
      .toEqual(['今', '日', 'は', 'gpu', 'が', '3', '5', '倍', 'don’t', 'stop']);
  });
  it('indexes the original text', () => {
    const [a, b] = tokenize('Hi, there');
    expect([a.start, a.end, b.start, b.end]).toEqual([0, 2, 4, 9]);
  });
  it('treats the prolonged sound mark as Japanese', () => {
    expect(tokenize('コーヒー').map((t) => t.cjk)).toEqual([true, true, true, true]);
  });
});

describe('Commit', () => {
  it('settles nothing before three runs, then the common prefix less one held-back word', () => {
    const c = new Commit();
    expect(c.push('the cat', 0.5)).toEqual({ settled: '', tentative: 'the cat' });
    c.push('the cat sat', 1.0);
    expect(c.push('the cat sat on', 1.5)).toEqual({ settled: 'the cat', tentative: ' sat on' });
  });
  it('holds back two characters of CJK text', () => {
    const c = new Commit();
    c.push('今天天气', 0.5); c.push('今天天气很', 0.7);
    expect(c.push('今天天气很好', 0.9).settled).toBe('今天天气');
  });
  it('lifts the hold-back after 0.6 s of unchanged tokens and takes the trailing mark', () => {
    const c = new Commit();
    c.push('Hello there.', 0.5); c.push('Hello there.', 0.8);
    expect(c.push('Hello there.', 1.1)).toEqual({ settled: 'Hello there.', tentative: '' });
  });
  it('appends punctuation with the following word', () => {
    const c = new Commit();
    c.push('Hello there', 0.5); c.push('Hello there', 1.0); c.push('Hello there', 1.5); // settled at the pause
    c.push('Hello there. How are you', 2.0); c.push('Hello there. How are you', 2.2);
    expect(c.push('Hello there. How are you', 2.4)).toEqual({ settled: 'Hello there. How are', tentative: ' you' });
  });
  it('re-anchors a rewrite inside the window and never duplicates', () => {
    const c = new Commit();
    for (const [h, at] of [['we went to the', 0.5], ['we went to the park', 1.0], ['we went to the park today', 1.5]] as const) c.push(h, at);
    expect(c.settled).toBe('we went to the');
    expect(c.push('We went to the park to day and', 2.0)).toEqual({ settled: 'we went to the park', tentative: ' to day and' });
  });
  it('with no acceptable anchor, assumes growth instead of restarting', () => {
    const c = new Commit();
    for (const [h, at] of [['one two three', 0.5], ['one two three four', 1.0], ['one two three four five', 1.5]] as const) c.push(h, at);
    expect(c.push('completely different words here now', 2.0)).toEqual({ settled: 'one two three', tentative: ' here now' });
  });
  it('re-anchors across a number the model starts writing as digits', () => {
    const c = new Commit();
    c.push('they said eleven hundred people came', 0.5);
    c.push('they said eleven hundred people came to', 0.9);
    c.push('they said eleven hundred people came to the', 1.3);
    expect(c.settled).toBe('they said eleven hundred people came');
    c.push('they said 1100 people came to the show', 1.7);
    expect(c.settled).toBe('they said eleven hundred people came to');
    expect(c.final('they said 1100 people came to the show.')).toBe('they said eleven hundred people came to the show.');
  });
  it('never settles a cap-cut fragment that later runs drop', () => {
    const c = new Commit();
    c.push('ing the cat', 0.5); c.push('the cat sat', 1.0); c.push('the cat sat on', 1.5);
    expect(c.settled).toBe('');
    expect(c.push('the cat sat on the', 2.0).settled).toBe('the cat sat');
  });
  it('makes the final start with the settled text exactly', () => {
    const c = new Commit();
    for (const [h, at] of [['Guten Morgen', 0.5], ['Guten Morgen, wie', 0.9], ['Guten Morgen, wie geht', 1.3]] as const) c.push(h, at);
    expect(c.settled).toBe('Guten Morgen');
    expect(c.final('guten morgen wie geht es dir?')).toBe('Guten Morgen wie geht es dir?');
  });
  it('an empty final hypothesis returns the settled text', () => {
    const c = new Commit();
    for (const [h, at] of [['a b c d', 0.5], ['a b c d', 0.7], ['a b c d e', 0.9]] as const) c.push(h, at);
    expect(c.final('')).toBe(c.settled);
  });
  it('settled + tentative never repeats a settled word', () => {
    const c = new Commit();
    const hyps = ['so I think', 'so I think we', 'so I think we should', 'so i think we should go', 'So I think we should go home'];
    hyps.forEach((h, i) => {
      const { settled, tentative } = c.push(h, 0.5 + 0.4 * i);
      const words = (settled + tentative).toLowerCase().match(/\p{L}+/gu) ?? [];
      expect(words.filter((w) => w === 'think')).toHaveLength(1);
    });
  });
});
```

Every literal above was worked through the algorithm in Step 3 by hand. If one disagrees with your implementation, re-check the implementation against Step 3 before touching the test.

- [ ] **Step 2: Run** `npx vitest run electron/engine/asr/commit.test.ts` — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `commit.ts`**

Tokenizer: walk the original text by code point; classify each code point on its NFKC form: CJK if `/\p{scx=Han}|\p{scx=Hira}|\p{scx=Kana}|\p{scx=Hang}/u`, word if `/[\p{L}\p{N}\p{M}'’]/u`, else separator. Each CJK code point is a token; a run of word code points is a token. `norm` = NFKC + `toLowerCase()` of the token's original substring.

Algorithm (state: `settledText`, `settledNorms: string[]`, last `agree` hypotheses `{ text, toks }`, `prevNorms`, `sameSince`):

```
push(h, at):
  T = tokenize(h)
  if prevNorms is null or norms(T) ≠ prevNorms: sameSince = at
  prevNorms = norms(T); keep the last `agree` hypotheses
  restStart(x) = anchorEnd(settledNorms, norms(x), anchor) ≥ 0 ? that : min(|settledNorms|, |x|)
  newest = last hypothesis; r0 = restStart(newest.toks); rest = newest.toks[r0..]
  if hypotheses < agree: return view(newest, r0)
  c = LCP over the norms of the `agree` rests
  still = at − sameSince ≥ settleSec
  hold = still ? 0 : (rest is empty ? 0 : rest[last].cjk ? 2 : 1)
  c = min(c, |rest| − hold)
  if c > 0:
    from = r0 > 0 ? newest.toks[r0−1].end : 0
    to = (still && c == |rest|) ? |newest.text| : rest[c−1].end
    settledText += newest.text.slice(from, to); settledNorms += norms(rest[0..c])
    return { settled: settledText, tentative: newest.text.slice(to) }
  return view(newest, r0)
view(newest, r0): tentative = newest.text.slice(r0 > 0 ? newest.toks[r0−1].end : 0) when settled is non-empty, else newest.text
final(h): if settled empty → h. F = tokenize(h); r = restStart(F); rest = h.slice(r > 0 ? F[r−1].end : |h|)  (r = 0 with settled non-empty only when F is empty → rest '')
  join: settled + (settled ends with a non-CJK letter/digit and rest starts with one ? ' ' : '') + rest
```

`anchorEnd`: the semi-global edit distance of `lib.mjs` (tail = last `min(m, |C|)` settled norms, free start in `hyp`, accept `best ≤ ⌊n/3⌋`, ties to the end index nearest `|C|`).

- [ ] **Step 4: Run** `npx vitest run electron/engine/asr/commit.test.ts && npm run typecheck:engine` — Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `git add electron/engine/asr/commit.ts electron/engine/asr/commit.test.ts && git commit -m "feat(asr): commit rule for re-run hypotheses (#291)"`

---

### Task 2: Engine re-runs on the serial lane

**Files:**
- Modify: `electron/engine/asr/engine.ts` (offline path: `init`, `resetOffline`, `close`, `feed`, `mark`, `cut`, `AsrBackendLike`)
- Modify: `electron/engine/asr/backend.ts:69-79` (`transcribe` takes `{ signal }`)
- Modify: `electron/engine/asr/handlers.ts` (`AsrEngineLike.init`, `initAsr` reads `msg.partials`)
- Test: `electron/engine/asr/engine.test.ts`, `electron/engine/asr/backend.test.ts`, `electron/engine/asr/handlers.test.ts`

**Interfaces:**
- Consumes: `Commit` (Task 1).
- Produces:
  - `AsrBackendLike.transcribe(samples: Float32Array, language: string | null, opts?: { signal?: AbortSignal }): Promise<AsrResult>`
  - `AsrEngine.init(modelId, language, sampleRate, device, pin, partials = false): Promise<number>`
  - `AsrEngine.mark('confirm')`: returns the withheld latest partial, if any.
  - Partial event: `{ type: 'partial', text, stableLen, durationMs, recognitionTimeMs, seg }` — `text` = settled + tentative, `stableLen` = settled length, `durationMs` = the window's length, `recognitionTimeMs` = the run's wall time, `seg` = the 1-based count of offline `start` marks since init (the adapter counts the same marks; Task 9).
  - Result event: unchanged fields; `text` = `commit.final(hypothesis)` when the segment had a commit.
  - Exported constants: `RERUN_FIRST_S = 0.5`, `RERUN_MIN_S = 0.5`, `RERUN_MAX_S = 2`, `RERUN_STOP_S = 0.5`.

Engine state (offline only): `partials`, `rerunsOff` (both set in `init`), `chainJobs` (jobs on `transcriptions`, finals and re-runs), `segNo`, and the open utterance `utt: { seg, commit, confirmed, nextLen, delta, runs, stopped, controller, pending, lastSent } | null` created at `start`, dropped at `end`/`cancel`/`close`. A re-run starts from `feed()` only when: `partials && !rerunsOff && inSpeech && utt && !utt.stopped && chainJobs === 0 && segLen ≥ utt.nextLen`. Its window is `concat(seg, segLen)` (pre-roll included); `nextLen` = window length + Δ·16000 after it, `segLen at start + 0.5·16000` for the first. `feed()` returns the re-run's promise, so `handlers.ts` delivers its partial as it delivers a backstop cut today. An `end`, `cancel`, the 30 s backstop and `close()` abort `utt.controller` before anything else. A re-run's outcome is used only if `this.utt === utt`, the segment is still open and `this.generation` is unchanged; aborted and thrown runs send nothing (a throw is logged `warn` `[engine] ASR re-run failed: …`). An unchanged `(text, stableLen)` and an empty `text` send nothing. Until `confirm`, the latest partial is kept in `utt.pending` instead of sent. The 30 s backstop ends the utterance like an end mark and opens the next one at once, keeping `seg` and `confirmed`. `measureRtf` is not used for any of this.

- [ ] **Step 1: Write the failing engine tests.** Add a `GateBackend implements AsrBackendLike` to `engine.test.ts` whose `transcribe(samples, language, opts)` records `{ seconds: samples.length / 16000, signal: opts?.signal }` and returns a promise the test settles with `answer(i, text)` / `fail(i, error)`; patch `engineSeams.now` with a manual clock. Tests (names are the assertions):
  - `starts no re-run when partials is off`
  - `starts the first re-run once 0.5 s follows the start mark, over the pre-roll and segment` — 0.4 s after `start`: no call; at 0.5 s: one call of ring + 0.5 s.
  - `never starts a re-run while one runs or a final is queued`
  - `sends nothing before confirm, then the latest partial at once` — `mark('confirm')` resolves `[{ type: 'partial', text: 'hello', stableLen: 0, durationMs, recognitionTimeMs, seg: 1 }]`.
  - `a partial states settled text and its length` — three answered runs `'the cat'`, `'the cat sat'`, `'the cat sat on'` → last event `{ text: 'the cat sat on', stableLen: 7 }`.
  - `follows run time: Δ = clamp(4r, 0.5, 2)` — r = 0.1 s → next run after 0.5 s more audio; r = 0.3 s → after 1.2 s; r = 0.45 s → after 1.8 s.
  - `stops re-running the utterance after a run over 0.5 s, and starts short again next utterance`
  - `three slow first re-runs in a row turn re-runs off for the session` (two leave them on; a fast one resets the count)
  - `an end mark aborts the running re-run and the final follows it` — the running call's `signal.aborted` is true; the final's call comes next; its `result` uses `commit.final`.
  - `a stale re-run result is not sent` — answer the run after the end mark: no partial.
  - `a throwing re-run sends nothing and the final still runs`
  - `a cancelled segment sends nothing` — partials withheld before cancel are dropped; no result.
  - `an empty final hypothesis returns the settled text`
  - `the 30 s backstop keeps live text going for the same segment`
  - `close during a running re-run sends nothing and still unloads`
  - `a re-run that outlives a re-init is dropped`
  - `seg counts start marks` — second utterance's partials carry `seg: 2`.
- [ ] **Step 2: Write the failing backend and handler tests.**
  - `backend.test.ts`: `passes the signal to model.run` (the fake model's `run` receives `{ signal }` as its third argument).
  - `handlers.test.ts`: `asr_init passes partials to the engine` — `msg.partials === true` → `init(…, true)`; absent → `false`. Update existing tests that pin `init`'s argument list.
- [ ] **Step 3: Run** `npx vitest run electron/engine/asr/` — Expected: the new tests FAIL.
- [ ] **Step 4: Implement** per the interfaces above. `NativeAsrBackend.transcribe` passes `opts?.signal ? { signal: opts.signal } : undefined` to `this.model.run`; the deadline (`guarded`, `asrRunMs`) is unchanged. `initAsr`: `const partials = msg.partials === true;` passed as the sixth argument (the streaming path ignores it).
- [ ] **Step 5: Run** `npx vitest run electron/engine/asr/ && npm run typecheck:engine` — Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "feat(asr): re-run offline models during speech (#291)"` (stage the six files).

---

### Task 3: Re-run stats and GPU warm-up

**Files:**
- Modify: `electron/engine/asr/engine.ts`
- Test: `electron/engine/asr/engine.test.ts`

**Interfaces:**
- Consumes: the utterance state of Task 2; `asrModel` from `../catalog`.
- Produces:
  - `export interface RerunStats { runs: number; aborted: number; failed: number; p50Ms: number | null; maxMs: number | null; intervalMs: [number, number] | null; stopped: boolean; off: boolean }` — `runs` counts re-runs that finished, `intervalMs` the smallest and largest Δ used, `stopped` a run over 0.5 s ended this utterance's re-runs, `off` re-runs are off for the session.
  - Result event gains `rerun: RerunStats` whenever the session's `partials` is on (absent otherwise).
  - `export const WARMUP_SECONDS = [1, 2, 3, 5, 7, 10, 13, 19] as const`; `resolved.warmupMs: number` on GPU plans (it rides in `ready`).

- [ ] **Step 1: Write the failing tests:**
  - `the result carries rerun stats when partials are on` — two runs of 100 and 300 ms, then one aborted by the end mark → `{ runs: 2, aborted: 1, failed: 0, p50Ms: 100, maxMs: 300, intervalMs: [500, 1200], stopped: false, off: false }` (p50 = `sorted[Math.floor((n − 1) / 2)]`; `intervalMs` over every Δ computed, Δ0 included; an aborted run's time counts nowhere).
  - `no rerun field when partials are off`
  - `warms a GPU plan before init resolves` — stub resolver with `{ device: 'vulkan' }`; the backend sees eight calls of 1, 2, 3, 5, 7, 10, 13, 19 s, all before `init` resolves; `eng.resolved.warmupMs` is a number.
  - `does not warm a CPU plan`
  - `warms Whisper once` — model id `whisper-large-v3-turbo`, GPU plan → one 1 s call.
  - `a failed warm-up is logged and init still succeeds`
  - `warms whether or not partials are on`
- [ ] **Step 2: Run** `npx vitest run electron/engine/asr/engine.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Stats accumulate on the utterance and are attached in `cut()`. Warm-up in `init()` after `measureRtf`, before the `ready` log: `plan.device !== 'cpu'`; tone `0.05 * Math.sin(2 * Math.PI * 220 * i / 16000)`; each run awaited in order through `this.backend.transcribe(tone, this.language)`; a throw stops the warm-up and logs `warn`; log `info` `[engine] ASR warm-up: <n> runs in <ms> ms`.
- [ ] **Step 4: Run** `npx vitest run electron/engine/asr/ && npm run typecheck:engine` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(asr): re-run stats per utterance and GPU warm-up at init (#291)"`

---

### Task 4: `confirm` mark from the turn detector

**Files:**
- Modify: `src/lib/local-inference/workers/_shared/turn-detector-protocol.ts:14-27` (`TurnTrace` + `{ kind: 'confirm' }`), `:59-63` (`MarksOutput` event + `'confirm'`)
- Modify: `src/lib/local-inference/workers/_shared/turn-detector-core.ts` (`OpenSegment.confirmed`, `openAt`, `frame`)
- Modify: `src/lib/local-inference/workers/_shared/marks-relay.ts` (`RelayOutput`, `mark()`, `trace()`)
- Test: `turn-detector-core.test.ts`, `marks-relay.test.ts`, `segment-assembler.test.ts` (same directory)

**Interfaces:**
- Produces: trace `{ kind: 'confirm' }` and mark `{ type: 'mark', event: 'confirm' }`, once per opened segment, never before its `open`.

Rule: `OpenSegment` gains `confirmed: boolean` (false in `openAt`). `openAt` with a `press` traces `confirm` right after `open` (manual turns, `capPress` included). In `frame()`, a private `confirmIfCounts(processor)` runs after the events loop and the Smart gate, and again after the cap: when `open && !open.confirmed` and (`open.continuation ? open.heard : processor.speaking && processor.speechFrameCount >= processor.minSpeechFrames`), set `confirmed` and trace `confirm`. Use the direct `>=` check, not `Message.SpeechRealStart` (it never fires with `minSpeechFrames` 0). The relay's `case 'confirm'`: `flush()` then `mark('confirm')`, so it follows the frame that made the segment count.

- [ ] **Step 1: Write the failing tests** (use `harness(probs, opts)` and `traceProblems` in `turn-detector-core.test.ts`; `rig()` and the real-core describe in `marks-relay.test.ts`):
  - `confirm comes once per segment when its speech frames reach minSpeech` — the confirm trace follows the frame in which the speech-frame count reaches `minSpeechFrames` (12 for 0.4 s at 32 ms per frame), and no second one comes before the segment's close.
  - `a misfire never confirms`
  - `a continuation confirms only once heard; one never heard drops without a confirm`
  - `a Smart Turn drop never confirms` (reuse the file's Smart gate set-up)
  - `under manual turns confirm follows open at once` (and after a `capPress` reopen)
  - extend `traceProblems`: a `confirm` only while a segment is open, at most one per open.
  - relay: `posts confirm after start and after the frame that made the segment count`; real core: `marks run start, confirm, end for a kept segment and start, cancel for a misfire`.
  - assembler: `ignores confirm traces` (segments unchanged with confirms interleaved).
- [ ] **Step 2: Run** `npx vitest run src/lib/local-inference/workers/_shared/` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** the rule above; widen the unions. `SegmentAssembler.trace` needs no case if its `switch` has no `default` that throws; confirm by the test.
- [ ] **Step 4: Run** `npx vitest run src/lib/local-inference/workers/ && npx tsc --noEmit -p tsconfig.json` — Expected: PASS (`turnDetection.consistency.test.ts` included).
- [ ] **Step 5: Commit** `git commit -m "feat(turns): confirm mark once a segment would count (#291)"`

---

### Task 5: Renderer wire

**Files:**
- Modify: `src/lib/local-inference/native/nativeProtocol.ts:125-126` (`AsrPartialMsg`, `AsrResultMsg`), add `VadMarkEvent` and `AsrRerunStats`
- Modify: `src/lib/local-inference/native/nativeModels.ts:8` (`NativeInitReport.warmupMs?`)
- Modify: `src/lib/local-inference/native/NativeAsrClient.ts`
- Modify: `src/providers/local_native/engines.ts` (`NativeAsrLike`, `NativeTurnsLike`, `nativeAsr`)
- Modify: `src/providers/local_native/fakeEngines.ts` (`FakeNativeAsr.partial/final/sendVadMark`, `FakeNativeTurns.mark`)
- Test: `NativeAsrClient.test.ts`, `src/providers/local_native/engines.test.ts`

**Interfaces:**
- Produces:
  - `export type VadMarkEvent = 'start' | 'end' | 'cancel' | 'confirm'`
  - `AsrPartialMsg { type: 'partial'; text: string; stableLen?: number; durationMs?: number; recognitionTimeMs?: number; seg?: number }`
  - `AsrRerunStats` = the engine's `RerunStats` shape (Task 3); `AsrResultMsg.rerun?: AsrRerunStats`
  - `export interface LivePartial { stableLen: number; durationMs: number; recognitionTimeMs: number; seg?: number }`
  - `NativeAsrLike.onPartialResult: ((text: string, live?: LivePartial) => void) | null` — `live` only when the message has `stableLen`.
  - `NativeAsrLike.onResult` result gains `rerun?: AsrRerunStats`; `NativeAsrLike.init` options gain `partials?: boolean`; `sendVadMark(event: VadMarkEvent)`; `NativeTurnsLike.onMark: ((event: VadMarkEvent) => void) | null`
  - `NativeAsrClient.init(language, modelId, sampleRate, device, variant, partials?)` sends `partials: true` only when true; returns `warmupMs` from `ready`.
  - Fakes: `FakeNativeAsr.partial(text, live?)`, `final(text, extra?: { rerun?: AsrRerunStats; durationMs?: number; recognitionTimeMs?: number })`, `FakeNativeTurns.mark(event: VadMarkEvent)`.

- [ ] **Step 1: Write the failing tests:** `passes a partial's stable length, timing and segment to onPartialResult`; `a partial without stableLen passes no live part` (streaming models unchanged); `asr_init carries partials only when asked`; `sends a confirm mark`; `onResult carries rerun`; `init returns warmupMs`; engines: `nativeAsr forwards the live part and rerun`, `nativeTurns forwards a confirm mark`.
- [ ] **Step 2: Run** `npx vitest run src/lib/local-inference/native/NativeAsrClient.test.ts src/providers/local_native/engines.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** `nativeProtocol.consistency.test.ts` must stay green.
- [ ] **Step 4: Run** the same tests plus `src/lib/local-inference/native/` and `npx tsc --noEmit -p tsconfig.json` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(native): wire live partials, confirm marks and re-run stats (#291)"`

---

### Task 6: `liveText` setting and session config

**Files:**
- Modify: `src/providers/local_native/settings.ts` (`LocalNativeSettings.liveText`, `LOCAL_NATIVE_DEFAULTS`, `migrateLocalNativeSettings`)
- Modify: `src/providers/local_native/config.ts` (`LocalNativeConfig.asr` type, `buildLocalNative`)
- Modify: `src/providers/local_native/adapter.ts:183` (init passes `partials`)
- Test: `settings.test.ts`, `config.test.ts`, `adapter.test.ts`, and any test spreading the defaults (`LocalNativeSettings.test.tsx`, `translationUnit.test.ts`)

**Interfaces:**
- Consumes: `NativeAsrLike.init` options (Task 5).
- Produces: `LocalNativeSettings.liveText: boolean` (default `true`, `migrate` → `s.liveText !== false`); `LocalNativeConfig.asr: NativeStageConfig & { streaming?: true; partials?: true }` — `partials: true` only for a non-streaming model with `liveText` on.

- [ ] **Step 1: Write the failing tests:** settings — `defaults liveText to true`, `keeps a stored false`, `an old store without liveText reads true`, the pinned key list gains `liveText`; config — `an offline model with liveText asks for partials`, `a streaming model never does`, `liveText off asks for none`; adapter — `asr init asks for partials when the config does` (`inits[0]` has `partials: true`; absent otherwise).
- [ ] **Step 2: Run** `npx vitest run src/providers/local_native/` — Expected: new tests FAIL.
- [ ] **Step 3: Implement**; the adapter passes `...(config.asr.partials ? { partials: true } : {})`.
- [ ] **Step 4: Run** `npx vitest run src/providers/local_native/ && npx tsc --noEmit -p tsconfig.json` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(local-native): liveText setting, default on (#291)"`

---

### Task 7: The switch in the recognition stage, all locales

**Files:**
- Modify: `src/components/Settings/sections/NativeModelManagementSection.tsx` (ASR `device:` slot ~l.847 and `aboveList` ~l.899)
- Modify: `src/locales/*/translation.json` (30 locales)
- Test: `src/components/Settings/sections/NativeModelManagementSection.test.tsx`

**Interfaces:**
- Consumes: `LocalNativeSettings.liveText` (Task 6).
- Produces: i18n keys `models.liveText` (en "Show text while speaking") and `models.liveTextHelp` (en "Re-runs the recognizer during speech so text and translations appear sooner. Uses more GPU or CPU.").

`liveTextSwitch` is defined beside `cloneSwitch`: `<ToggleSwitch checked={settings.liveText} onChange={() => update({ liveText: !settings.liveText })} label={t('models.liveText', …)} tooltip={t('models.liveTextHelp', …)} disabled={isSessionActive} />` (`import ToggleSwitch from '../shared/ToggleSwitch'`), rendered only when `!catalog[selectedAsr]?.streaming`, after `NativeDeviceControl` in both ASR slots (`<>…</>` as the TTS slot does).

- [ ] **Step 1: Write the failing tests:** `shows the live-text switch for an offline recognizer`; `hides it for a streaming recognizer`; `toggling it updates liveText`; `it is disabled while a session runs`.
- [ ] **Step 2: Run** `npx vitest run src/components/Settings/sections/NativeModelManagementSection.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** the switch; add both keys to every locale with a real translation (not the English text); keep key sets identical.
- [ ] **Step 4: Run** `npx vitest run src/components/Settings/ src/locales/` — Expected: PASS (`locales.consistency`, `locales.coverage`, `newScreens.translated`).
- [ ] **Step 5: Commit** `git commit -m "feat(settings): show-text-while-speaking switch for offline recognizers (#291)"`

---

### Task 8: History drops what a cancelled press showed

**Files:**
- Modify: `electron/history-store.js` (new `dropSentences`), `electron/history-ipc.js`, `electron/ipc-channels.js`
- Modify: `src/lib/history/port.ts` (method, channel pair, no-op stub)
- Modify: `src/lib/history/capture/writer.ts` (~l.316-336)
- Modify: `src/lib/contract/adapter.ts:141-143` (document the take-back form of `segmentText`)
- Test: `electron/history-store.test.js`, `electron/history-ipc.test.js`, `src/lib/history/port.test.ts`, the writer's test file

**Interfaces:**
- Produces:
  - `dropSentences({ transcriptId, ns }: { transcriptId: number; ns: number[] }): Promise<void>` — open transcript only (`RECORD_CLOSED` otherwise, as `reviseSentences`); deletes those sentence numbers; unknown numbers are ignored. Channel `history:drop-sentences`.
  - The take-back form: an adapter that takes a source segment back sends `segmentText { text: '', heard: { pieces: [], stableLen: 0 } }` and closes it. Clear never states `heard` on an emptied segment (`Conversation.clear` sets it `undefined`), so the writer can tell them apart.
  - Writer rule: a source segment that is `final`, has text `''` and a defined `heard` was taken back: its numbers (`t.numbers`, defined ones) are dropped on the record's write chain after any append of them, `t.numbers` and `t.cut` are reset, its cut is skipped, and the segment is written empty. Clear's emptied segments behave as today.

- [ ] **Step 1: Write the failing tests:** store — `dropSentences deletes the numbers of an open transcript`, `refuses a closed one`; ipc/port — the channel maps to the store method (follow how the files test `reviseSentences`); writer — `a source segment taken back drops its cut sentences and is written empty`, `a segment Clear emptied keeps its sentences`.
- [ ] **Step 2: Run** `npx vitest run electron/history-store.test.js electron/history-ipc.test.js src/lib/history/` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(history): drop the sentences of a segment its adapter took back (#291)"`

---

### Task 9: Adapter — live partials, sentence jobs, take-back, logs

**Files:**
- Modify: `src/providers/local_native/adapter.ts` (`loadTurns` `onMark`, `listenToAsr`, `partial`, `show`, `final`, `abandonUtterance`, `stop`; new `retract`)
- Test: `src/providers/local_native/adapter.test.ts`

**Interfaces:**
- Consumes: `LivePartial`, `VadMarkEvent`, `rerun` (Task 5); `createSourceCutter` (`src/lib/translation/cutter.ts`); `heardIn`, `HeardSpan` (`heardSpan.ts`); the take-back form (Task 8).
- Produces: no new public surface.

State: `starts` (count of `start` marks forwarded), `liveSeg: number | null` (the open segment's number: set at `start`, `null` at `end`/`cancel`), `utterance.seg?: number`, `liveCut: { origin: string; cutter: SourceCutter } | null`.

Rules, for a partial with `live` (without it, today's path):
1. Drop it if `live.seg` is defined and is neither `utterance?.seg` nor `liveSeg` (a late partial of a cancelled or older segment).
2. With `this.cut` (SentenceCut) active: `this.cut.partial(raw)` as today; nothing below.
3. `text = raw.trim()`, `lead = raw.length − raw.trimStart().length`, `stable = clamp(live.stableLen − lead, 0, text.length)`. `span = this.heardSpan(live, text)`; `heard = { pieces: span ? heardIn(text, span)?.pieces ?? [] : [], stableLen: stable }`. `show(raw, heard)`; a newly opened utterance records `seg = live.seg`.
4. If `config.translation`: keep `liveCut` for `utterance.origin` (new cutter when the origin differs); for each stretch of `cutter.feed({ text, stableLen: stable, closed: false })` enqueue `{ text: stretch.text, origin, fill: false }`.
5. `final()`: when `liveCut` belongs to the closing utterance, enqueue only the stretches of `feed({ text, stableLen: text.length, closed: true })`, each with `fill: this.config.jobSentences !== undefined`; then `liveCut = null`. Otherwise today's single job. The `local.native.asr.end` frame adds `rerun` when present; the `local.native.asr.partial` frame adds `stableLen`.
6. `cancel` mark: `if (utterance?.seg === starts) retract()`; `retract()` sends the take-back form, closes the segment, drops waiting jobs of its origin (a running job finishes), clears `liveCut` (and `this.cut?.reset()`), frames `local.native.asr.retract`.
7. `onError`, `stop()`, an empty final: also clear `liveCut`. Jobs already enqueued still run.

- [ ] **Step 1: Write the failing tests** (drive `FakeNativeTurns.mark` and `FakeNativeAsr.partial(text, live)`):
  - `a live partial states its stable length and pieces` — `segmentText.heard.stableLen` and pieces timed from `now − recognitionTimeMs − durationMs` to `now − recognitionTimeMs`.
  - `clamps a stable length past the text`
  - `tentative words never reach a job`
  - `a finished settled sentence becomes a job with the utterance's origin` — `'One. Two'` stable 6 → job `'One.'`.
  - `the final enqueues only the rest` and `nothing is translated twice`
  - `without live partials the final is one job as today`
  - `SentenceCut takes partials when active` (config with `jobSentences: 2` and a punctuator)
  - `without translation a live partial makes no job` (and `transcribesAlone` emits stable lengths)
  - `a cancelled press empties its segment and drops its waiting jobs; a running job finishes`
  - `a cancel of an unshown segment leaves the waiting utterance alone` — utterance of segment 1 awaiting its final, `start` + `cancel` of segment 2 → no take-back.
  - `a late partial of a cancelled segment is dropped`
  - `an ASR error drops the cutter; jobs already enqueued still run`
  - `the end frame carries rerun stats`
- [ ] **Step 2: Run** `npx vitest run src/providers/local_native/adapter.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the rules.
- [ ] **Step 4: Run** `npx vitest run src/providers/local_native/ src/lib/plan/ && npx tsc --noEmit -p tsconfig.json` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(local-native): show live text, translate settled sentences, take back a cancelled press (#291)"`

---

### Task 10: `Row.stableEnd` and the conversation bubble

**Files:**
- Modify: `src/lib/projection/types.ts:5-24` (`Row.stableEnd?`), `src/lib/projection/cut.ts:75-86`, `src/lib/projection/project.ts:148` (`sameRow`)
- Modify: `src/components/Conversation/ConversationList.tsx` (`RowBubble`, `RubyText`)
- Create: `src/styles/tentative.scss` (`.text-tentative { color: color-mix(in srgb, currentColor var(--tentative-strength, 55%), transparent); }`), imported where `karaoke.scss` is; a view whose source text is already light (the subtitle view of #295) can raise `--tentative-strength`
- Test: `src/lib/projection/cut.test.ts`, `src/lib/projection/project.test.ts`, `src/components/Conversation/ConversationList.test.tsx`

**Interfaces:**
- Produces: `Row.stableEnd?: number` — absolute in the segment, `clamp(heard.stableLen, row.start, row.end)`, set only on source rows when `!seg.final && seg.heard` (translation rows never get it). The muted style is `color-mix` on the current colour so it stays readable with the user's chosen source colour in light and dark themes (ruling on the spec's "theme token": a token would fight the user-set colour).

`RowBubble`: `stable = row.stableEnd === undefined ? text.length : clamp(row.stableEnd − row.start − lead, 0, text.length)`; render up to three spans — played, settled, tentative (`className="text-tentative"`); `RubyText` gets `stable` and mutes a reading piece only when it starts at or past `stable`.

- [ ] **Step 1: Write the failing tests:** `sets stableEnd only on open rows with a stable length, clamped per row` (two-row open segment, stableLen inside the first row → first row `stableEnd` = stableLen, second row `stableEnd` = its `start`); `clamps stableEnd to the row`; `a closed segment has no stableEnd` (existing `toEqual` fixtures stay as they are); `sameRow sees a stable-length-only change`; bubble — `greys the text past stableEnd after the lead trim`, `a row without stableEnd renders as today`, `karaoke and the tentative tail compose`.
- [ ] **Step 2: Run** `npx vitest run src/lib/projection/ src/components/Conversation/` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same plus `src/styles/` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(view): grey the unsettled tail of an open source row (#291)"`

---

### Task 11: Subtitle bands

**Files:**
- Modify: `src/lib/subtitle/bands.ts` (`BandPiece.stableEnd?`, `Item`, `buildBands`, `piecesOf`)
- Modify: `src/components/Subtitle/SubtitleBands.tsx` (`Stretch`; import `tentative.scss`)
- Test: `src/lib/subtitle/bands.test.ts`, `src/components/Subtitle/SubtitleBands.test.tsx`

**Interfaces:**
- Consumes: `Row.stableEnd` (Task 10).
- Produces: `BandPiece.stableEnd?: number`, absolute in the segment like `start`; `piecesOf` carries the run's last defined `stableEnd` unchanged (it is absolute, so trimming shifts only `start`). `Stretch` splits at `clamp(stableEnd − piece.start, 0, len)` as it splits at `played`.

- [ ] **Step 1: Write the failing tests:** `carries stableEnd through a joined and trimmed run` (model: the existing "trims a segment's edges … keeps karaoke's offset" test); `Stretch greys the tail past stableEnd`; `a piece without stableEnd renders as today`.
- [ ] **Step 2: Run** `npx vitest run src/lib/subtitle/ src/components/Subtitle/` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(subtitles): grey the unsettled tail in bands and the overlay (#291)"`

---

### Task 12: LAN caption viewer

**Files:**
- Modify: `src/lib/share/types.ts:8` (`ViewerRow.stable?`), `src/lib/share/viewerEntry.ts:5`
- Modify: `src/viewer/text.ts:46` (`piecesOf`, `Piece.stable?`), `src/viewer/CaptionList.tsx:28-34`
- Test: `src/lib/share/viewerEntry.test.ts`, `src/viewer/text.test.ts`, `src/viewer/CaptionList.test.tsx`

**Interfaces:**
- Consumes: `Row.stableEnd` (Task 10).
- Produces: `ViewerRow.stable?: number` = `clamp(stableEnd − start, 0, text.length)`, present only when the row has `stableEnd` (rows without it keep their exact shape). `Piece.stable?: number` — chars of the trimmed piece text that are settled: rows of a segment add their `stable` while every earlier row was fully stable, then the lead trim is subtracted. `CaptionList`: with `stable` defined, the text before it renders plain and the rest gets `viewer-partial`; with none, today's whole-piece rule.

- [ ] **Step 1: Write the failing tests:** `sends a row's stable length only when it has one`; `merges row stable lengths into the piece, after the trim`; `greys only the part past stable`; `a non-final piece without stable greys whole as today`.
- [ ] **Step 2: Run** `npx vitest run src/lib/share/ src/viewer/` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same — Expected: PASS (style tests included).
- [ ] **Step 5: Commit** `git commit -m "feat(viewer): grey only the unsettled part of a live caption (#291)"`

---

### Task 13: Whole-suite gate

- [ ] **Step 1: Run** `nice -n 19 npx vitest run > /tmp/pseudo-suite.log 2>&1; tail -n 30 /tmp/pseudo-suite.log` — Expected: all files pass.
- [ ] **Step 2: Run** `npm run typecheck:engine && npx tsc --noEmit -p tsconfig.json` — Expected: no errors.
- [ ] **Step 3: Run** `npm run build` — Expected: success. Fix and commit anything that fails, one commit per cause.

---

### Task 14: Replay against phase 1 (LittleBlack)

**Files:**
- Create (throwaway, uncommitted): `~/Desktop/kizunaai/sokuji/.claude/worktrees/pseudo-stream/spike/replay.ts` and `replay-score.mjs`

**Interfaces:**
- Consumes: the built engine path — `AsrEngine` with `partials: true` (Tasks 1–3), its real scheduler, interval and warm-up.

`replay.ts` (run with `npx tsx` from the feature worktree): load the model as `run.mjs` does (`snap()` paths, `resources/native`), patch `engineSeams.resolve/loadMeasured` to return that backend and plan, then for each `spike/streams/fleurs-{en,zh,ja}-s{1,2}` feed 20 ms frames at real-time pace; send `start`, `confirm`, `end`, `cancel` from the stored Silero probabilities with the app's rule (`run.mjs`'s segmentation, minSpeech 0.4 s, min silence 1.4 s, cap 19 s; `confirm` when 0.4 s of speech frames is reached); record every partial and result with its wall time. `replay-score.mjs` scores like `gen-results.mjs`: error rate of the results against the references, sentence-settled delay (a reference sentence's last token settled, after its spoken end), final delay after the end mark, first tentative and first settled text after speech starts.

- [ ] **Step 1:** Write both scripts; run one stream with `cohere2nano` on Vulkan to check the log shape.
- [ ] **Step 2: Run** `nice -n 19` the six streams for cohere2nano, qwen3asr06, parakeet3, sensevoice and whisperturbo on Vulkan (~18 min per model).
- [ ] **Step 3: Compare** with the phase-1 Δ0.5 and Δ1 rows. Expected: error within 0.3 points of them; sentence-settled and final delay no worse. A miss is a finding: stop and report it to the owner with the numbers before Task 15.
- [ ] **Step 4:** Write the comparison into `work/pseudo-streaming/replay.md` in the agent workspace (not the repo).

---

### Task 15: Manual checks

- [ ] One live session each on LittleBlack (GB10, Vulkan), BigBlack (RTX 4070 SUPER), BigBlack CPU only, and the Mac M4 (via Sophie): English and Japanese speech, translation and speech on. Read `local.native.asr.end` `rerun` numbers and the `ready` `warmupMs` in Logs.
- [ ] One first-ever start with an empty driver shader cache (Vulkan: move `~/.cache/mesa_shader_cache*` / NVIDIA `~/.nv/GLCache` aside) to see the warm-up wait.
- [ ] Push-to-talk: a press released with under 0.5 s of voice takes back what it showed, in the conversation and in History.
- [ ] Record the results in `work/pseudo-streaming/manual.md`; then ask the owner before pushing `feat/pseudo-streaming` to `kizuna-ai-lab/sokuji` or opening a PR.
