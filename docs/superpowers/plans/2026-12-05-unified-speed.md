# Unified Playback Speed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One playback-speed choice in the audio panel: auto speed up to a user maximum, or one fixed speed. It replaces the catch-up switch and the four per-provider speed sliders.

**Architecture:** A `PlaybackSpeed` setting `{ mode, max, fixed }` is read at run start. Builders get it through `SharedSettings.speed` and the stage gets it through `SpeedOptions.speed()`.

- **Auto:** the existing automatic speed-up, with the user's maximum in place of `DEFAULT_MAX_SPEED`; engines speak at speed 1.
- **Fixed:** engines with a speed speak at it. Every audio event states the speed it was spoken at. The run gives each clip a client rate `min(u, speedLimit) ÷ stated speed`, and the stage plays clips at rate ≠ 1 through a new fixed path of the per-voice stretcher.

**Tech Stack:** TypeScript, React, Zustand, Vitest, Playwright (e2e), Signalsmith Stretch (WASM, already on the branch).

**Spec:** `docs/superpowers/specs/2026-12-05-unified-speed-design.md` (and, for everything it does not change, `docs/superpowers/specs/2026-12-05-playback-catch-up-design.md`).

## Global Constraints

- Naming (owner, 2026-12-05): nothing says "catch up", in the interface or in the code. The mode is **Auto speed** / 自动调速; the code says `speed` (Task 0 did the rename). The only exceptions are code that has nothing to do with this feature (`electron/output-form-factor*`, `native/audio-host`, `src/lib/contract/clock*`, `src/lib/contract/testing/lifecycle*`, `src/lib/history`, `.github`) and the historical documents under `docs/superpowers/`.
- Settings keys, types, defaults and ranges are exact:
  - `settings.common.playbackSpeedMode`: `'auto' | 'fixed'`, default `'auto'`.
  - `settings.common.autoMaxSpeed`: 1.1–2.0, step 0.1, default 1.5.
  - `settings.common.fixedSpeed`: 0.5–2.0, step 0.1, default 1.0.
  - Out-of-range values clamp; non-finite values read as the default.
- `settings.common.playbackCatchUp` and the four provider speed fields (Soniox `ttsSpeed`, Edge `speed`, Local Inference `ttsSpeed`, Local Native `ttsSpeed`) are removed. There is no migration, and old stored values are never read.
- The two modes never stack:
  - Auto: every engine speaks at 1 (Soniox's engine factor aside).
  - Fixed: no trimming, no hint, no engine factor, no Soniox pacing.
- Fixed at 1.0× is today's "catch-up off" exactly: each clip goes to the queue as the same PCM object, untrimmed, and no engine speed is requested. Soniox receives 1.0, which `ttsRest` already omits.
- Client rate in fixed mode: `r = min(u, L) ÷ s`.
  - `s` is the audio event's `speed`; absent, not finite or ≤ 0 counts as 1.
  - `L` is the speech unit's `speedLimit`; absent means no limit.
  - `|r − 1| < 0.001` counts as 1.
- `speedLimit` values:
  - 1.0 on the units of `openai_live`, `openai_translate` and `gemini`;
  - 1.6 on every unit that speaks with Soniox TTS (whole, Kizuna-managed, and TTS unit);
  - absent elsewhere.
- Engine speed per unit in fixed mode:
  - Edge and Local Inference: `u`;
  - Soniox: `clamp(u, 0.7, 1.3)`;
  - Local Native: `appliedSpeed(family, u)`.
  - In auto mode every one of them gets 1.
- `FIXED_ENTRY_WAIT_MS = 200` and `FIXED_STARVE_MARGIN_S = 0.04`, in `src/lib/audio/speed/constants.ts`. A fixed stream is flushed when its queue falls to `FIXED_STARVE_MARGIN_S`; at or below it, it waits `FIXED_ENTRY_WAIT_MS` (spec §4.3, after the final review's C1).
- The speed block is disabled while a session is active, with `audioPanel.rowLockedByRun` as its title and note.
- Copy: no internal names, people, machines or links. Every new string goes into all 30 locales (`src/locales/*/translation.json`, checked by `locales.consistency.test.ts` and `locales.coverage.test.ts`). Removed keys are deleted from all locales.
- Never `git stash`. Commit only this task's files. Run heavy commands with `nice -n 19`, one at a time.
- Test commands:
  - one file: `npx vitest run <path>`;
  - whole suite: `nice -n 19 npx vitest run src electron scripts`;
  - types: `npx tsc --noEmit -p tsconfig.json` and `npm run typecheck:engine`. No new errors against the branch base.

## Review Focus

1. **Provider switch between runs.** Fixed 1.5 with Soniox, then a run with OpenAI Live: the second run plays at 1.0. The panel note follows the selected speech unit, never a stale one.
2. **Stretcher failure in fixed mode.** The worker fails mid-run. Clips keep their order and play at 1×, the warning appears once in its fixed-mode wording, and engines keep their speed.
3. **Fixed rate below 1 over a long run.** The queue grows without bound by design. The starvation timer must not fire early when `ahead` is large, and no clip may be lost or repeated.
4. **Stop during a fixed stretch, then an auto run.** No fixed state, rate or entry wait survives `clear()`. The auto run starts from pass at rate 1.
5. **Local Native voice that ignores speed, in fixed mode.** The client stretches at `u`, and the pre-buffer holds long enough that the stretch does not starve mid-sentence.

Each line has its test in the owning task (Tasks 1, 4, 4, 4 and 6).

---

### Task 0: Rename the catch-up code to playback speed (done, `53346748f`)

Done by the controller before Task 1, as one mechanical commit with no behaviour change:

- `src/lib/audio/catchUp/` → `src/lib/audio/speed/`; `CatchUpStage`, `CatchUpOptions`, `CatchUpFacts` (`src/lib/session/catchUpFacts.ts`) → `SpeedStage`, `SpeedOptions`, `SpeedFacts` (`speedFacts.ts`); `run.catchUp.test.ts` → `run.speed.test.ts`.
- `MAX_CATCH_UP` → `DEFAULT_MAX_SPEED`; `catchUpFactor` → `autoFactor`; `PlaybackCatchUpSummary` → `PlaybackSpeedSummary`; `Run.catchUpSummaries()` → `speedSummaries()`.
- The `playback_catch_up` event → `playback_speed`; log frames `playback.catch_up*` → `playback.speed*`; report source `'CatchUp'` → `'PlaybackSpeed'`; dedupe keys `catchUp:*` → `speed:*`.
- `scripts/dev/catch-up-probe/` → `scripts/dev/speed-probe/`; `e2e/specs/catch-up.spec.ts`, `real-catch-up.spec.ts`, `e2e/support/catchUp.ts` → `playback-speed.spec.ts`, `real-playback-speed.spec.ts`, `playbackSpeed.ts`.

Left on purpose for the tasks that replace them: the on/off switch and its names (`playbackCatchUp` and its hooks, `appCatchUp`, the runner's `catchUp` port, `SharedSettings.catchUp`, `Run.catchUpEnabled`, tests' `catchUp` options and "catch-up switch" wording: Task 1), the `enabled` row of `docs/ANALYTICS_EVENTS.md` (Task 7), the row and its `audioPanel.catchUp*` strings (Task 8), and the e2e/probe on/off cases and `e2e/README.md` (Task 9). Each of those tasks leaves no "catch up" behind in what it touches.

### Task 1: The PlaybackSpeed setting, end to end

**Files:**
- Create: `src/lib/audio/speed/setting.ts`, `src/lib/audio/speed/setting.test.ts`
- Modify: `src/stores/settingsStore.ts` (field, defaults, load, setters, hooks), `src/stores/settingsStore.test.ts`
- Modify: `src/lib/run/types.ts` (`SharedSettings.speed` replaces `catchUp`), `src/lib/session/shared.ts`, `src/lib/session/appShape.ts` (`appSpeed` replaces `appCatchUp`), `src/lib/session/ports.ts` (`speed` port replaces `catchUp`), `src/app/session.ts`, `src/lib/session/run.ts` (reads the port), `src/lib/audio/appAudio.ts` (stage options)
- Modify: every test that seeds `playbackCatchUp`, `catchUp` or `appCatchUp` (grep them)

**Interfaces:**
- Produces, in `setting.ts`:
  - `type SpeedMode = 'auto' | 'fixed'`
  - `interface PlaybackSpeed { mode: SpeedMode; max: number; fixed: number }`
  - `SPEED_DEFAULTS: PlaybackSpeed` = `{ mode: 'auto', max: 1.5, fixed: 1 }`: what the store starts with
  - `SPEED_OFF: PlaybackSpeed` = `{ mode: 'fixed', max: 1.5, fixed: 1 }`: today's "catch-up off", for a caller that wires no setting
  - `MAX_SPEED_RANGE` = `{ min: 1.1, max: 2.0, step: 0.1 }`, `FIXED_SPEED_RANGE` = `{ min: 0.5, max: 2.0, step: 0.1 }`
  - `normalizeSpeed(raw: { mode?: unknown; max?: unknown; fixed?: unknown }): PlaybackSpeed`
  - `engineSpeedFor(speed: PlaybackSpeed, range: { min: number; max: number }): number`: fixed → `clamp(fixed, range)`; auto → `clamp(1, range)`
  - `RATE_EPSILON = 0.001`
  - `fixedClientRate(u: number, stated: number | undefined, limit: number | undefined): number`
- Produces, in the store: `playbackSpeedMode`, `autoMaxSpeed`, `fixedSpeed`, and `setPlaybackSpeedMode`, `setAutoMaxSpeed`, `setFixedSpeed` (persist with rollback, as `setPlaybackCatchUp` did). Hooks: `usePlaybackSpeed(): PlaybackSpeed`, plus the three setter hooks.
- Produces elsewhere:
  - `SharedSettings.speed?: PlaybackSpeed` (absent: `SPEED_OFF`, as an absent `catchUp` meant off);
  - the runner port `speed?: { read(): PlaybackSpeed }` in `ports.ts` (absent: `SPEED_OFF`, as an absent `catchUp` port meant off), so tests that wire neither keep today's behaviour;
  - `appSpeed: { read(): PlaybackSpeed }` in `appShape.ts`.
- `SpeedOptions` keeps `enabled()` in this task, wired as `() => speed.read().mode === 'auto'` in `appAudio.ts`. Task 4 replaces it.

- [ ] **Step 1: Write the failing tests**
  - `setting.test.ts`:
    - `normalizeSpeed({})` equals `SPEED_DEFAULTS`.
    - `normalizeSpeed({ mode: 'fixed', max: 9, fixed: 0.1 })` equals `{ mode: 'fixed', max: 2, fixed: 0.5 }`.
    - `normalizeSpeed({ mode: 'x', max: NaN, fixed: 'a' })` equals `SPEED_DEFAULTS`.
    - `engineSpeedFor({ mode: 'fixed', max: 1.5, fixed: 1.8 }, { min: 0.7, max: 1.3 })` is 1.3.
    - `engineSpeedFor({ mode: 'auto', max: 2, fixed: 1.8 }, { min: 0.7, max: 1.3 })` is 1.
    - `fixedClientRate(1.5, undefined, undefined)` is 1.5; `fixedClientRate(1.5, 1.5, undefined)` is 1; `fixedClientRate(2, 1.3, 1.6)` is ≈ 1.2308; `fixedClientRate(1.5, 1, 1)` is 1; `fixedClientRate(0.8, 1, 1)` is 0.8; `fixedClientRate(1.0005, 1, undefined)` is 1; `fixedClientRate(1.5, 0, undefined)` is 1.5.
  - `settingsStore.test.ts`:
    - Defaults load when nothing is stored.
    - Stored `'fixed'`, `1.7`, `0.6` load as stored.
    - Stored `max = 5` loads as 2.
    - A setter whose persist fails rolls back.
    - `settings.common.playbackCatchUp` is never read.
  - A run test (in `run.speed.test.ts`): the runner's `speed` port value reaches `SharedSettings.speed` for the builders. This is Review Focus 1, in part: the run reads the port at its own start, not a value cached from an earlier run.
- [ ] **Step 2: Run them, expect FAIL** (`setting.ts` missing; store fields missing).
- [ ] **Step 3: Implement** `setting.ts`, the store fields and the ports/shared/appShape/session/run/appAudio wiring. Remove `playbackCatchUp`, its setter and its hook. Keep `SpeechOutputSection` compiling by switching it to `usePlaybackSpeed().mode === 'auto'` for the old switch. Task 8 replaces the row. Rename the rest of the switch's names as you replace them (`Run.catchUpEnabled`, the `port:catchUp` dedupe key and its message, tests' `catchUp` options and their "catch-up switch/port" wording, Palabra's `{ ...SHARED, catchUp }`): after this task, `git grep -n -i -E "catch.?up" -- src/lib src/app src/providers src/stores ':!src/lib/contract/clock*' ':!src/lib/contract/testing/lifecycle*' ':!src/lib/history'` finds nothing.
- [ ] **Step 4: Run** `npx vitest run src/lib/audio/speed/setting.test.ts src/stores src/lib/session` **and** `npx tsc --noEmit -p tsconfig.json`. Expect PASS, no new type errors.
- [ ] **Step 5: Commit** `feat(speed): one playback-speed setting, read at run start`

### Task 2: auto speed's cap is the user's maximum

**Files:**
- Modify: `src/lib/audio/speed/control.ts`, `control.test.ts`
- Modify: `src/lib/audio/speed/stage.ts` (each clip carries `cap`), `stage.test.ts`
- Modify: `src/lib/audio/speed/stretch/voiceStretcher.ts` (`capOver` reads each clip's `cap`), `voiceStretcher.test.ts`
- Modify: `src/lib/session/speedFacts.ts` (hint clamp, `speedFor`, `cap_max`), `speedFacts.test.ts`, `src/lib/session/run.ts` (facts-failure fallback)
- Modify: `scripts/dev/speed-probe/replay.mts` (passes `cap: DEFAULT_MAX_SPEED`)

**Interfaces:**
- Consumes: `PlaybackSpeed` (Task 1).
- Produces, in `control.ts`:
  - `autoFactor(backlogS: number, cap: number): number`
  - `blockTarget(o: { backlogS; hint?; engine?; cap: number }): number`
  - `engineFactor(lagS: number, cap: number): number`
  - `engineSpeed(o: { userSpeed; lagS; min; max; cap: number })`
  - Every bound that read `DEFAULT_MAX_SPEED` reads `cap`. `DEFAULT_MAX_SPEED` stays exported as the default.
- Produces in the stretch messages: `StretchClip.cap: number` (`stage.ts`). A missing or non-finite cap reads as `DEFAULT_MAX_SPEED`.
- Produces in the stage: `SpeedOptions` gains `cap(): number`, read at each clip; `appAudio.ts` passes `() => speed.read().max`.
- Produces in `SpeedFacts`: options gain `cap(): number`. The hint clamps to `[1, cap]`. `speedFor` passes `cap` to `engineSpeed`, and the run's facts failure returns `{ engine: cap }`.
- The `cap_max` telemetry comment changes from "≤ DEFAULT_MAX_SPEED" to "≤ the run's maximum".

- [ ] **Step 1: Write the failing tests**
  - `control.test.ts`:
    - `autoFactor(10, 2)` is 2, and `autoFactor(10, 1.2)` is 1.2.
    - `blockTarget({ backlogS: 10, engine: 1.3, cap: 2 })` ≈ 1.538.
    - `engineFactor(100, 1.2)` is 1.2.
  - `voiceStretcher.test.ts` (real WASM): with `cap: 2` and a 20 s backlog, the applied rate passes 1.5 and never exceeds 2. With clips of `engine: 1.3, cap: 1.5`, engine × rate never exceeds 1.5 (the existing cap test, now driven by the clip's cap).
  - `stage.test.ts`: with `cap()` returning 1.8, the clips sent to the port carry `cap: 1.8`.
  - `speedFacts.test.ts`:
    - With `cap()` = 1.2, `speedFor` at a 100 s lag returns `clamp(1 × 1.2, 0.7, 1.3)` = 1.2.
    - A hint never exceeds 1.2.
- [ ] **Step 2: Run them, expect FAIL.**
- [ ] **Step 3: Implement.** Thread `cap` from the stage and the run's facts through to the stretcher. In `capOver`, use `min over the window's clips of (clip.cap ÷ clip.engine)`, never below 1. The cap holds for engine × rate per clip, as before.
- [ ] **Step 4: Run** `npx vitest run src/lib/audio/speed src/lib/session` and `npx tsc --noEmit -p tsconfig.json`. Expect PASS.
- [ ] **Step 5: Commit** `feat(speed): the user's maximum speed bounds every auto-speed path`

### Task 3: The stretcher's fixed path

**Files:**
- Modify: `src/lib/audio/speed/stretch/voiceStretcher.ts`, `voiceStretcher.test.ts`
- Modify: `src/lib/audio/speed/stage.ts` (types only: `StretchClip.rate?`, `StretchReply.entering`)

**Interfaces:**
- Consumes: `StretchClip.cap` (Task 2).
- Produces:
  - `StretchClip.rate?: number`: a fixed client rate. Present: the clip plays at exactly this rate.
  - `StretchReply.entering: boolean`: the stream is gathering its pre-roll.

Behaviour, per the spec §4.3:

- In `pass`, a clip at the input position with `rate` set and `|rate − 1| ≥ RATE_EPSILON` enters at once at `rate`. No `mayEnter` and no carry are involved; the pre-roll is `outputSeekLength(rate)`.
- In `stretch`, when the clip at the input position has `rate`, the block rate is that rate. There is no slew, no `capOver` and no `blockTarget`. `rate` may be below 1.
- No exit at silence while the clip at the input position has `rate`.
- The entry join fades for any entry rate ≠ 1, not only above 1.
- A starvation flush (`flush()`) out of a fixed stretch releases what is held at the applied rate and returns to pass. It sets no carry.
- A clip without `rate` after fixed clips: the stream stays in `stretch`, and the auto rules (target, slew, exit at silence) apply from that clip on.
- `entering` is `state === 'entering'`.

- [ ] **Step 1: Write the failing tests** (real WASM, as the existing tests do; a 24 kHz tone with silent gaps):
  - A 3 s clip with `rate: 1.5`, pushed with `aheadS: 0`, then `flush()`: the total output is within one block of `3 / 1.5` s. No output sample of it plays at rate 1 except the join fade.
  - Same with `rate: 0.5`: the output is within one block of 6 s.
  - A fixed clip containing 1 s of silence in its middle stays in `stretch`: `exits` does not grow until `flush()`.
  - `flush()` from a fixed stretch, then a 1 s tone clip without `rate` pushed with `aheadS: 0`: no carry; the reply has `carrying: false`.
  - A 50 ms clip with `rate: 1.5` (shorter than the pre-roll): the reply has `holding: true`, `entering: true`, `stretching: true`. A second 500 ms fixed clip completes the entry, and both clips come out whole and in order.
  - Every clip comes out exactly once, in order, across a mixed sequence: fixed 1.5, fixed 1.5, auto, fixed 1.5.
- [ ] **Step 2: Run** `npx vitest run src/lib/audio/speed/stretch/voiceStretcher.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the fixed path in `VoiceStretcher`.
- [ ] **Step 4: Run** the stretcher's tests and `npx vitest run src/lib/audio/speed`. Expect PASS. The existing tests pass unchanged.
- [ ] **Step 5: Commit** `feat(stretch): a fixed-rate path for clips that state their rate`

### Task 4: The stage plays fixed mode

**Files:**
- Modify: `src/lib/audio/speed/stage.ts`, `stage.test.ts`, `src/lib/audio/speed/constants.ts` (`FIXED_ENTRY_WAIT_MS = 200`)
- Modify: `src/lib/audio/appAudio.ts`, `src/lib/audio/playback.ts` (options type)
- Modify: `scripts/dev/speed-probe/replay.mts` (`speed()` option)

**Interfaces:**
- Consumes: `PlaybackSpeed` (Task 1); `StretchClip.rate`, `StretchReply.entering` (Task 3).
- Produces:
  - `ClipFacts.rate?: number`.
  - `SpeedOptions.speed(): PlaybackSpeed`, read at each clip, replaces `enabled()` and `cap()`. Auto: `cap = speed.max`.
- Fixed mode, per clip:
  - Its rate is `facts.rate`, or 1 when absent.
  - Rate 1: the clip goes to the queue untrimmed, as the same PCM object (after draining anything the voice holds, in order).
  - Rate ≠ 1: the clip is not trimmed. It is sent with `rate`, and never goes the direct path.
- On a reply with `entering` and the voice's queue empty (`ahead() === 0`), where the first held clip has a rate: the starvation flush waits `FIXED_ENTRY_WAIT_MS` instead of firing at once. Any new push cancels the wait, as any call does.
- The turn-off warning in fixed mode reads `Playback speed is off for this page: ${cause}. Translated speech plays at normal speed`. The auto-mode text is unchanged.
- `ClipReport` is unchanged. A fixed clip's `rateMean`/`rateMax` are its rate.

- [ ] **Step 1: Write the failing tests** (`stage.test.ts`, fake port and fake clock as the existing tests use):
  - Fixed 1.0: with `speed()` = `{ mode: 'fixed', fixed: 1 }` and no facts, the queue receives the exact PCM object passed in (`toBe`), untrimmed, and the port is never called.
  - Fixed, `facts.rate = 1.5`: a clip with 1 s of leading silence is sent to the port untrimmed, with `rate: 1.5`.
  - The entry wait: a 50 ms fixed clip on an idle voice, and the port replies `{ holding: true, entering: true }`. No flush fires before 200 ms; one fires at 200 ms. A second clip pushed at 100 ms cancels the wait, and is sent.
  - Review Focus 2: in fixed mode, three failures in a row turn stretching off. One warning is reported, matching `/^Playback speed is off for this page/`. Every held clip is enqueued once, in order, at 1×.
  - Review Focus 3: fixed `rate: 0.5` with 30 s queued (`ahead()` = 30). The starvation timer is armed for 29.7 s, not 0. No clip is lost or repeated across 50 clips.
  - Review Focus 4: during a fixed stretch, `clear()`; then `speed()` returns auto and a 1 s clip arrives on an idle queue below the entry rule. It goes the direct path, and the port's `reset` was called once.
- [ ] **Step 2: Run** `npx vitest run src/lib/audio/speed/stage.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/lib/audio src/lib/session` and `npx tsc --noEmit -p tsconfig.json`. Expect PASS.
- [ ] **Step 5: Commit** `feat(speed): the stage plays fixed speed through the stretcher`

### Task 5: Audio states its speed; Soniox speaks at the unified speed

**Files:**
- Modify: `src/lib/contract/adapter.ts` (`AdapterEvents.audio` gains `speed?`), `src/lib/contract/speech.ts` (`SpeechEvents.audio` gains `speed?`), and the code that forwards speech events to adapter events (grep `audio(` in `src/lib/contract` and `src/lib/session`)
- Modify: `src/lib/session/run.ts` (the `audio` case passes `speed` into the facts), `src/lib/session/speedFacts.ts` (fixed-mode `rate`)
- Modify: `src/lib/run/types.ts` (`UnitCapabilities.speedLimit?`)
- Modify: `src/providers/soniox/config.ts` (`sonioxTts` speed from `shared.speed`), `src/providers/soniox/speech.ts` and `ttsStream.ts` (audio states the stream's speed), `src/providers/soniox/settings.ts` (remove `ttsSpeed`), and the Soniox units' capabilities (`units.ts`, `kizuna.ts`, `ttsUnit.ts`: `speedLimit: 1.6`)
- Modify: `src/providers/openai_live/`, `src/providers/openai_translate/`, `src/providers/gemini/` unit capabilities (`speedLimit: 1`)
- Tests: `speedFacts.test.ts`, `run.speed.test.ts`, `src/providers/soniox/config.test.ts`, `settings.test.ts`, `ttsUnit.test.ts`, the Soniox speech tests that assert emitted audio, and one capability test per provider family changed.

**Interfaces:**
- Consumes: `engineSpeedFor`, `fixedClientRate` (Task 1); `ClipFacts.rate` (Task 4).
- Produces:
  - `audio(e: { …; speed?: number })` on both event contracts: the speed the engine spoke this audio at; absent, 1.
  - `SpeedFacts` options: `speed(): PlaybackSpeed` replaces `enabled()` and `cap()`, as the stage's did in Task 4 (auto: `cap = max`).
  - `SpeedFacts.facts(leg, ref, pcm, voice, speed?)`:
    - fixed mode, every clip (ref or not): returns `{ rate: fixedClientRate(u, speed, limit) }`;
    - auto mode: unchanged.
    - `limit` is `capabilitiesOf(shape, 'speech').speedLimit`, which the run passes in as an option `speedLimit?: number`.
  - `UnitCapabilities.speedLimit?: number`, with the doc comment from the spec.
- Soniox:
  - The stream speed is `engineSpeedFor(shared.speed ?? SPEED_DEFAULTS, { min: 0.7, max: 1.3 })`.
  - Pacing (`speedFor`) acts in auto mode only. It already returns `o.speed` when auto speed is off; "off" now means fixed mode.
  - Each audio event carries `speed` = the speed its stream was opened at.

- [ ] **Step 1: Write the failing tests**
  - `speedFacts.test.ts`:
    - Fixed 1.5, stated speed 1, no limit: `{ rate: 1.5 }`, also for `ref` undefined.
    - Fixed 2, stated 1.3, limit 1.6: rate ≈ 1.2308.
    - Fixed 1.5, limit 1: `{ rate: 1 }`.
    - Fixed 0.7, limit 1: `{ rate: 0.7 }`.
    - Auto: no `rate` key.
  - Soniox `config.test.ts`:
    - Fixed 1.8 gives stream speed 1.3; fixed 0.5 gives 0.7.
    - Auto with `max` 2 gives 1.
    - `ttsSpeed` in stored settings is ignored.
  - A Soniox speech test: audio emitted from a stream opened at 1.3 carries `speed: 1.3`.
  - `run.speed.test.ts` (Review Focus 1): with a fake speech unit declaring `speedLimit: 1` and fixed 1.5, clips reach `playback.audio` with `rate: 1`. The next run, with a unit without a limit, gets `rate: 1.5`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Remove Soniox `ttsSpeed` from the settings type, its defaults and its parsing (`num('ttsSpeed')`). `SonioxSettings.tsx` keeps compiling: delete the slider line now. Task 8 handles the rest of the UI.
- [ ] **Step 4: Run** `npx vitest run src/lib src/providers/soniox src/providers/openai_live src/providers/openai_translate src/providers/gemini` and tsc. Expect PASS.
- [ ] **Step 5: Commit** `feat(speed): audio states its engine speed; Soniox speaks at the unified speed`

### Task 6: Edge, Local Inference and Local Native speak at the unified speed

**Files:**
- Modify: `src/providers/edge/unit.ts` (speed from `shared.speed`), `src/providers/edge/settings.ts` (remove `speed`, `LOCAL_SPEED_KEY` and the migration of it)
- Modify: `src/providers/localInference/config.ts` (`localTts` takes the speed from `shared.speed`), `src/providers/localInference/settings.ts` (remove `ttsSpeed`)
- Modify: `src/lib/local-inference/sessions/speechSession.ts` (audio states the speed it asked the engine for)
- Modify: `src/providers/local_native/config.ts`, `speechUnit.ts` (speed from `shared.speed`), `settings.ts` (remove `ttsSpeed`), `speechSession.ts` and `speech.ts` (audio states `appliedSpeed(family, speed)`), `preBuffer.ts` (`playbackRate`)
- Tests: `src/providers/edge/unit.test.ts`, `settings.test.ts`, `provider.test.ts`; `src/providers/localInference/config.test.ts`, `speechUnit.test.ts`; `src/providers/local_native/config.test.ts`, `speechUnit.test.ts`, `settings.test.ts`, `preBuffer.test.ts`; `src/app/loadStores.test.ts` where it seeds the removed fields

**Interfaces:**
- Consumes: `engineSpeedFor` (Task 1); `audio … speed?` (Task 5).
- Produces:
  - Edge: `engineSpeedFor(shared.speed, { min: 0.5, max: 2 })`.
  - Local Inference: the same.
  - Local Native: the requested speed is `engineSpeedFor(shared.speed, { min: 0.5, max: 2 })`. Its audio states `appliedSpeed(family, requested)`.
  - `SpeechPacer`'s constructor option `playbackRate?: number` (default 1). Local Native passes `requested ÷ appliedSpeed(family, requested)`: the client rate its clips will play at.
  - In the pacer, `deficit = remaining ÷ rate − remaining ÷ playbackRate`, and the projected tail of released audio advances at `playbackRate`.

- [ ] **Step 1: Write the failing tests**
  - Edge `unit.test.ts`: fixed 1.7 builds `speed: 1.7`; auto builds `speed: 1`; a stored `speed: 0.6` is ignored.
  - Local Inference `config.test.ts`: the same three, through `localTts`.
  - Local Native `speechUnit.test.ts`:
    - Fixed 1.5 builds `speed: 1.5`.
    - For a family that ignores speed, the emitted audio states `speed: 1`; for one that honours it, `speed: 1.5`.
  - `preBuffer.test.ts` (Review Focus 5):
    - Generation at 1.2× real time with `playbackRate: 1.5` holds the sentence longer than with `playbackRate: 1`.
    - A simulated playback at 1.5× of what the pacer releases never runs dry before the sentence's last chunk arrives.
  - Edge `settings.test.ts`: stored legacy `settings.localInference.ttsSpeed` is no longer read.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Delete the three providers' slider lines (`EdgeSettings.tsx`, `LocalInferenceSettings.tsx`, `LocalNativeSettings.tsx`) together with the fields. Task 8 deletes `TtsSpeedControl`.
- [ ] **Step 4: Run** `npx vitest run src/providers src/lib/local-inference src/app` and tsc. Expect PASS.
- [ ] **Step 5: Commit** `feat(speed): Edge, Local Inference and Local Native speak at the unified speed`

### Task 7: Telemetry follows the mode

**Files:**
- Modify: `src/lib/analytics.ts` (`playback_speed`), `src/lib/session/speedFacts.ts` (`summaries`, the summary frame), `src/lib/session/runner.ts` if it reads `enabled`, `docs/ANALYTICS_EVENTS.md`
- Tests: `speedFacts.test.ts`, `runner.test.ts` (whichever asserts the event)

**Interfaces:**
- Consumes: `PlaybackSpeed` (Task 1).
- Produces:
  - `playback_speed` without `enabled`, with `speed_mode: 'auto' | 'fixed'` and `speed_setting: number` (`max` or `fixed`).
  - The `playback.speed.summary` log frame carries the same two fields in place of `enabled`.
  - The per-ref `cap_max` check reads `max`.

- [ ] **Step 1: Write the failing tests:**
  - an auto run's summary has `speed_mode: 'auto', speed_setting: 1.5` and no `enabled`;
  - a fixed 0.8 run's has `speed_mode: 'fixed', speed_setting: 0.8`, with `rate_mean` ≈ 0.8 over stretched clips.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement**, and update `docs/ANALYTICS_EVENTS.md`'s row for the event (numbers and enums only, as the doc requires).
- [ ] **Step 4: Run** `npx vitest run src/lib/session src/lib/analytics*` and tsc. Expect PASS.
- [ ] **Step 5: Commit** `feat(telemetry): the playback-speed event says which speed mode ran`

### Task 8: The Playback speed block, and the old sliders gone

**Files:**
- Modify: `src/components/Settings/sections/SpeechOutputSection.tsx` (the block replaces the catch-up row), `SpeechOutputSection.test.tsx`, its SCSS if needed (reuse `option-button`, `slider`, `setting-description`)
- Modify: `src/components/Settings/sections/LocalSettingsControls.tsx` (delete `TtsSpeedControl`), any test of it
- Modify: `src/components/Settings/sections/SonioxVoiceSection.tsx`, `src/providers/soniox/SonioxVoiceField.tsx` (the preview speed: fixed mode → `clamp(u, 0.7, 1.3)`, auto → 1.0), their tests
- Modify: the provider settings tests that assert a speed slider (`SonioxSettings.test.tsx`, `EdgeSettings.test.tsx`, `LocalInferenceSettings.test.tsx`, the Local Native settings test): they now assert there is none
- Modify: `src/locales/*/translation.json` (30 locales)

**Interfaces:**
- Consumes: the store hooks (Task 1) and `speedLimit` (Task 5), read through `useStageUnit('speech')?.capabilities.speedLimit`.

The block, as the owner approved it in the UI round (2026-12-05):

- Caption `audioPanel.captionSpeed`: "Playback speed".
- A `SettingRow` labelled `audioPanel.speed` ("Speed of the translated speech"). Its tooltip `audioPanel.speedTip`: "Auto speed: always shortens long pauses; when the translation is more than 2 seconds behind, also speeds up, up to your maximum, at the same pitch, skipping nothing. Fixed speed: plays the whole session at one speed, at the same pitch, with pauses kept."
- Two `option-button`s with `aria-pressed`: `audioPanel.speedAuto` ("Auto speed") and `audioPanel.speedFixed` ("Fixed speed").
- One slider for the selected mode:
  - auto: `audioPanel.speedMax` ("Maximum speed"), `MAX_SPEED_RANGE`;
  - fixed: `audioPanel.speedFixedValue` ("Speed"), `FIXED_SPEED_RANGE`.
  - The value is shown as `1.5×`.
- A description:
  - auto: `audioPanel.speedAutoNote` ("Always shortens long pauses; speeds up while the translation is behind, up to this speed.");
  - fixed: `audioPanel.speedFixedNote` ("The whole session plays at this speed; pauses are kept. 1.0× is normal speed.").
- In fixed mode, when `speedLimit` is set and `fixed > speedLimit + RATE_EPSILON`: `audioPanel.speedLimited` with `{{service}}` and `{{max}}` ("{{service}} sends its translated speech only so fast: fixed speed plays at most {{max}}×."). `service` is the speech unit's provider display name.
- `isSessionActive`: buttons and slider disabled, `title` = `audioPanel.rowLockedByRun`, and that text shown as a description line.
- `greyed` as the old row: nothing is spoken.
- No string says "catch up" (Global Constraints, Naming): the mode is "Auto speed" / 自动调速.
- Delete the keys `audioPanel.captionCatchUp`, `catchUp`, `catchUpTip` and `catchUpNothingSpoken`, and `settings.ttsSpeed` if nothing else uses it. Add `audioPanel.speedNothingSpoken` with the old row's meaning.

- [ ] **Step 1: Write the failing tests** (`SpeechOutputSection.test.tsx`):
  - The default renders "Auto speed" pressed and a "Maximum speed" slider at 1.5.
  - Clicking "Fixed speed" calls `setPlaybackSpeedMode('fixed')`.
  - The slider calls the setter of its mode.
  - Fixed 1.5 with a speech unit of `speedLimit: 1` shows the limited note naming the service and `1.0×`; fixed 0.8 does not.
  - With `isSessionActive`, all three controls are disabled and the lock line shows.
  - None of the four provider settings components renders a speed slider.
  - The Soniox preview asks for speed 1.0 in auto mode, and 1.3 at fixed 1.8.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement**, and write every new string in all 30 locales: natural, in each language's own UI register. Reuse the existing Chinese strings from the UI round for `zh_CN`/`zh_TW` where they fit.
- [ ] **Step 4: Run** `npx vitest run src/components src/providers src/locales` and tsc. Expect PASS.
- [ ] **Step 5: Commit** `feat(settings): one Playback speed block replaces the catch-up switch and the speed sliders`

### Task 9: End-to-end, probes, docs; full verification

**Files:**
- Modify: `e2e/specs/playback-speed.spec.ts`:
  - seed `settings.common.playbackSpeedMode` / `autoMaxSpeed` / `fixedSpeed`;
  - keep the auto case;
  - add a fixed 1.5 case: the summary frame has `speed_mode: 'fixed'` and `rate_mean` ≈ 1.5.
- Modify: `e2e/specs/real-playback-speed.spec.ts`: auto vs fixed 1.0, in place of on/off; the cap assertions read the seeded maximum.
- Modify: `scripts/dev/speed-probe/probe.mts`, `replay.mts`: seed or pass the new setting; `replay` takes `--max` (default 1.5).
- Modify: `docs/superpowers/specs/2026-12-05-playback-catch-up-design.md`. Add one line at the top: the switch, `MAX_CATCH_UP` as a fixed cap, and the `catchUp` code names are superseded by the unified-speed design (the code now says `speed`; Task 0 lists the renames).
- Modify: `e2e/README.md`: the two specs' new names and modes.

- [ ] **Step 1:** Update the specs and scripts. Run `npx vitest run scripts`, and build the e2e bundle as the e2e README says. Run `npx playwright test e2e/specs/playback-speed.spec.ts`. Expect 3/3 PASS.
- [ ] **Step 2:** Full verification, one at a time, `nice -n 19`:
  - `npx vitest run src electron scripts`: all pass;
  - `npx tsc --noEmit -p tsconfig.json`: no new errors;
  - `npm run typecheck:engine`;
  - the app build, the extension build, `npm run check:stretch-wasm`;
  - `git grep -n -i -E "catch.?up" -- . ':!docs/superpowers' ':!.github' ':!native' ':!electron/output-form-factor*' ':!src/lib/contract/clock*' ':!src/lib/contract/testing/lifecycle*' ':!src/lib/history'` prints nothing.
- [ ] **Step 3: Commit** `test(e2e): the playback-speed specs cover both modes; docs point to the unified design`
