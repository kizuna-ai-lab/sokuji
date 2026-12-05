# Unified playback speed — design

Builds on the playback catch-up design (`2026-12-05-playback-catch-up-design.md`, called "the catch-up design" below).

## 1. Why

Each speaking service had its own speed setting. Soniox, Edge, Local Inference and Local Native each had a slider, with different ranges, and the speech-to-speech services had none. The catch-up branch adds a third way speech changes speed: it speeds up automatically when the translation falls behind. A user had no single place to say how fast translated speech should play.

This change replaces all of them with one choice in the audio panel. Speech either catches up on its own, up to a maximum speed the user sets, or plays at one fixed speed. The two never combine.

## 2. Goals, non-goals, anti-goals

**Goals**

- One **Playback speed** block in Settings → Audio, in place of the catch-up switch. It offers two modes, one or the other:
  - **Auto speed** (default; 自动调速): the catch-up of the catch-up design. Nothing calls it "catch-up" any more, in the interface or in the code (owner, 2026-12-05): the translation is not always behind. §7 lists the renames. Its highest speed is the user's **maximum speed**: 1.1–2.0×, step 0.1, default 1.5×.
  - **Fixed speed**: every translated clip plays at **one speed**: 0.5–2.0×, step 0.1, default 1.0×. Pauses are not shortened. Fixed 1.0× plays exactly as the catch-up switch's "off" does today.
- In fixed mode, a service whose engine can speak faster or slower does so. The client stretcher makes up the rest, at the same pitch.
- The per-provider speed sliders and their settings are removed: Soniox `ttsSpeed`, Edge `speed`, Local Inference `ttsSpeed`, Local Native `ttsSpeed`.

**Non-goals**

- Migrating old values. The owner ruled no migration: everyone starts at the defaults, and the old stored values are left unread.
- Changing the speed while a session runs (§4.4).
- Server-side tempo for Palabra. It stays off, as in the catch-up design (it dropped sentences, measured).

**Anti-goals**

- Speech that stutters: a clip played faster than its audio arrives, so playback stops and starts inside a sentence (§4.3).
- The two modes stacking: an engine speaking at the fixed speed while catch-up speeds it up on top.
- Fixed 1.0× sounding different from today's playback with catch-up off.

## 3. Approaches considered

**How a clip's client rate is known in fixed mode.**

- *Chosen:* each speaking engine states, on every audio event, the speed it spoke that audio at (`speed`, absent = 1). The client rate is the fixed speed ÷ that speed. The adapter is the only place that knows the speed exactly. For Local Native this depends on the voice family (`appliedSpeed`); for Soniox, on the clamp to its 0.7–1.3 range.
- *Rejected:* derive each unit's engine share from its settings at run start. That duplicates knowledge the adapters already hold, such as the Local Native family table, and the two copies can drift.

**What fixed speed does when a service's audio arrives slower than it would play.**

- *Chosen:* cap the fixed speed at what the service's speech keeps up with. This is a declared, measured unit capability (`speedLimit`, engine × client). Above the cap, speech plays at the cap, and the panel says so.
- *Rejected:* play at the set rate anyway. The queue runs dry inside sentences, and the stretcher flushes and re-enters again and again: audible stutter.
- *Rejected:* delay each utterance until enough audio is buffered. The delay is unbounded, because sentence length is unknown, and it defeats the purpose of playing faster.

**How fixed mode runs through the stretcher.**

- *Chosen:* the catch-up stage and the per-voice `VoiceStretcher` gain a fixed path. A clip carrying a fixed rate enters at that rate without the backlog rule. It holds that rate (including rates below 1) and never leaves at silence. Its starvation flush releases what is held, as now.
- *Rejected:* a second, separate stretcher pipeline. That would duplicate ordering, fallback and timeout handling the stage already proves.

## 4. Behaviour

### 4.1 Settings

The settings live in `settingsStore` as common settings, persisted like `playbackCatchUp` today:

| key | type | default | range |
|---|---|---|---|
| `settings.common.playbackSpeedMode` | `'auto' \| 'fixed'` | `'auto'` | |
| `settings.common.autoMaxSpeed` | number | 1.5 | 1.1–2.0, step 0.1 |
| `settings.common.fixedSpeed` | number | 1.0 | 0.5–2.0, step 0.1 |

A stored value outside its range is clamped when read; one that is not finite reads as the default. `playbackCatchUp` (never released) is removed.

### 4.2 auto speed

This is the catch-up design, with one change: every place `DEFAULT_MAX_SPEED` (1.5; `MAX_CATCH_UP` in the catch-up design) bounds a speed now reads the user's maximum `m`. That covers:

- the client rate;
- the hint;
- the Soniox engine factor;
- engine × client, together per clip;
- the facts-failure fallback (a clip without facts is taken at engine factor `m`, so it is not stretched).

`DEFAULT_MAX_SPEED` remains as the default of `m`.

Every engine speaks at speed 1 in auto mode. Soniox's catch-up opens a stream at `clamp(1 × e, 0.7, 1.3)`, with `e = engineFactor(lag)` clamped to `[1, m]`. The trimmer, the control law (`c(B)`, slew 0.03/s, 2 s target), the entry rule and the carry are unchanged.

### 4.3 Fixed speed

Let `u` be the fixed speed.

**Engines.** A unit whose engine has a speed speaks at `u` within its own range:

- Edge, Local Inference: `u`.
- Soniox: `clamp(u, 0.7, 1.3)`, with no engine pacing.
- Local Native: `appliedSpeed(family, u)`, which is 1 for a family that ignores speed.

The speech-to-speech services have no engine speed. Each audio event states the speed its audio was spoken at (`speed`, absent = 1).

**Client rate of a clip.** `r = min(u, L) ÷ s`. Here `s` is the clip's stated speed (absent, not finite, or ≤ 0: 1), and `L` is the speech unit's `speedLimit` (absent: no limit). Rates within 0.001 of 1 count as 1. Slowing down is never limited: for `u ≤ L`, `r = u ÷ s`.

**Declared limits.** Measured arrival rates (catch-up research, `api-speed-capabilities`) set them:

| Unit | `speedLimit` | Measured arrival |
|---|---|---|
| OpenAI Live, OpenAI Translate, Gemini | 1.0 | 0.9–1.1× real time |
| Every unit that speaks with Soniox TTS | 1.6 (engine 1.3 × client 1.25, down to the 0.1 step) | about 1.25–1.3× real time, whatever its engine speed |
| Everyone else | absent (no limit) | bursts: a sentence arrives far ahead of playing |

Local Native voices that ignore speed depend on the machine. Their pre-buffer takes the client rate into account instead (§4.6).

**Playback.**

- A clip with `r = 1` goes straight to its voice's queue, as today with catch-up off: not trimmed, the same PCM object.
- A clip with `r ≠ 1` is not trimmed and goes through the voice's stretcher at rate `r`:
  - From pass, it enters at `r` immediately: no backlog or clip-length rule, and the pre-roll is taken at `r`.
  - While stretching, each block's rate is the rate of the clip at the input position, applied without slew. A change can only happen between clips, and in practice never within a run.
  - It never leaves at silence. It leaves only by a starvation flush, or when a clip with `r = 1` reaches the input position.
  - A starvation flush leaves no carry.
- **Starvation margin.** A fixed stream is flushed when its voice's queue falls to `FIXED_STARVE_MARGIN_S` = 0.04 s, not at auto mode's `STARVE_MARGIN_S` = 0.3 s. A flush from entering releases the pre-roll at 1×, and one from a stretch makes the next clip enter again. Speech that arrives about as fast as it plays keeps only about the queue's lead (0.05 s) queued: with 0.3 s it was flushed after every clip, and most of it played at 1× (final review, C1).
- **Entry wait.** The pre-roll at an entry can be longer than the chunk that arrived, and a stream that has entered holds its latest clip until the next one comes. A fixed stream, entering or stretching, whose voice's queue is at or below `FIXED_STARVE_MARGIN_S` (empty, or a few milliseconds left), waits up to `FIXED_ENTRY_WAIT_MS` = 200 ms for more input before the flush. Without this, the first chunk of every utterance would play at 1× and the next chunks at `r`.
- The audio panel shows the limit when the fixed speed exceeds it for the selected speech service: "{{service}} sends its translated speech only so fast: fixed speed plays at most {{max}}×." Here `max` is its `speedLimit`.

### 4.4 Locked while a session runs

The mode, the maximum and the fixed speed are read when a run starts and do not change during it. The block is disabled while a session is active, with the panel's existing "Fixed for this session; stop it to change." Engines take their speed at start, so a mid-run switch would make the two modes stack.

This replaces the catch-up switch's live behaviour, which never shipped. The stage reads the settings at each clip, as it reads the switch now; with the controls locked, those reads are constant within a run.

### 4.5 When the stretcher cannot run

The worker or its WASM fails to start, or three calls fail in a row (catch-up design §6.3). Then:

- **Fixed:** engines keep speaking at their speed, and clips that would be stretched play at 1×.
- **Auto:** as today, trimming only.

One warning either way. Its text depends on the mode: "Playback speed is off for this page: … Translated speech plays at normal speed" in fixed mode, and "Auto speed is off for this page: … long pauses are still shortened" in auto mode.

### 4.6 Local Native pre-buffer

`SpeechPacer` (`local_native/preBuffer.ts`) holds a streamed sentence until generation will stay ahead of playback, assuming playback at 1×. It now takes the playback rate `q`, the client rate its clips will play at (1 in auto mode):

- `deficit = remaining ÷ rate − remaining ÷ q`;
- the projected tail of released audio advances at `q`;
- with `q ≠ 1`, it also holds what the stage keeps out of the queue: `max(chunk, STRETCH_PRE_ROLL_S) ÷ q + FIXED_STARVE_MARGIN_S`. The stage returns a clip only once the stretcher's output has passed its end, so the last chunk released stays out of the queue until the next one comes; `STRETCH_PRE_ROLL_S` = 0.18 s is the stretcher's longest pre-roll over the fixed speeds.

### 4.7 Telemetry

`playback_speed` replaces `enabled: boolean` with:

- `speed_mode: 'auto' | 'fixed'`;
- `speed_setting: number`: `m` in auto mode, `u` in fixed mode.

Everything else is unchanged; in fixed mode, the stretch fields describe the fixed stretch. The per-ref `cap_max` check reads `m`. Update `docs/ANALYTICS_EVENTS.md`.

### 4.8 Removed

- The four sliders, and `TtsSpeedControl`, which has no user left.
- The four settings fields and their parsing.
- Edge's legacy-speed migration (`LOCAL_SPEED_KEY`).
- The `audioPanel.catchUp*` strings.
- The Soniox voice preview plays at `u` in fixed mode and at 1.0 in auto mode, clamped to 0.7–1.3 as today.

## 5. Interfaces

- `SharedSettings.speed: { mode: 'auto' | 'fixed'; max: number; fixed: number }` replaces `catchUp?: boolean`. Builders read it.
- `UnitCapabilities.speedLimit?: number`: the fastest fixed speed (engine × client) the unit's speech keeps up with.
- `AdapterEvents.audio` and `SpeechEvents.audio` take `speed?: number`.
- Clip facts and the stretcher:
  - `ClipFacts` gains `rate?: number`: the fixed client rate, set by the run in fixed mode only.
  - `StretchClip` gains `rate?: number` (fixed) and `cap: number` (`m` in auto mode).
  - `StretchReply` gains `entering: boolean`.
- `SpeedOptions.enabled()` becomes `speed(): PlaybackSpeed`. The runner's `catchUp` port becomes `speed` too.
  - The stage reads the setting at each clip. Auto mode trims, and attaches `cap = max` to each clip.
  - Fixed mode does not trim. It plays each clip at `facts.rate`, or at 1 when the facts carry none (a facts failure).
  - The run's `SpeedFacts` makes hints and engine factors only in auto mode. In fixed mode it makes `rate` for every clip, with or without a ref, from the clip's stated `speed` and the speech unit's `speedLimit`.

## 6. What is left to the builder

- Copy for the new strings in all 30 locales, following the screens the owner approved (UI round 2026-12-05).
- The exact markup of the block, reusing `option-button`, `slider` and `SettingRow`.
- Test layout and names.

## 7. Names

The catch-up design's code is renamed before anything else changes (owner, 2026-12-05: "代码里的catchup也要改掉"):

| catch-up design | now |
|---|---|
| `src/lib/audio/catchUp/` | `src/lib/audio/speed/` |
| `CatchUpStage`, `CatchUpOptions` | `SpeedStage`, `SpeedOptions` |
| `CatchUpFacts` (`session/catchUpFacts.ts`) | `SpeedFacts` (`session/speedFacts.ts`) |
| `MAX_CATCH_UP` | `DEFAULT_MAX_SPEED` |
| `catchUpFactor` | `autoFactor` |
| event `playback_catch_up` | `playback_speed` |
| log frames `playback.catch_up*` | `playback.speed*` |
| `scripts/dev/catch-up-probe/`, `e2e/specs/catch-up.spec.ts`, `real-catch-up.spec.ts` | `scripts/dev/speed-probe/`, `playback-speed.spec.ts`, `real-playback-speed.spec.ts` |

The event and the frames never shipped, so the rename needs no compatibility. The switch's own names (`playbackCatchUp`, the `catchUp` port, `SharedSettings.catchUp`, the `audioPanel.catchUp*` strings) go when the switch goes. Code comments that cite "design §N" for the playback path still mean the catch-up design, which stays as written, as history. Unrelated code that happens to say "catch up" (window pushes in `electron/output-form-factor.js`, the macOS audio host, the contract clock) keeps its words.
