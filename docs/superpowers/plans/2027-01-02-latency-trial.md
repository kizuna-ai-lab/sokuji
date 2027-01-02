# Latency Trial — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Trial" tab in Settings › Session and audio that runs the user's real line-up on a recording, shows on one timeline where the delay arises, points at the setting to change, and lets them run and hear it again.

**Architecture:** A second `createRunner` with trial ports: a source that is the microphone (or the other side's audio) teed into a recording, or that recording replayed at real speed; the app's own `createPlayback` over a silent `AudioGraph`; and a new optional trace port. Pure functions turn a trace into a timeline and a hint. The tab draws them. Adapters gain one optional event (`speechPiece`), and units two optional capabilities (`streams`, `latencySettings`).

**Tech Stack:** TypeScript, React 18, zustand, vitest, i18next, lucide-react.

**Spec:** `docs/superpowers/specs/2027-01-02-latency-trial-design.md`

## Global Constraints

- One timeline, lanes top to bottom, the last one what is heard; never one row per sentence. Services that never cut use the streaming lanes (owner).
- No guesses: what the client cannot see is one merged lane. An estimated cut is dashed and called "about here".
- No provider is named in `src/lib/trial/` or the tab. Everything comes from capabilities and the trace.
- Trial sound reaches no output but "My playback device", and only on "Hear this try". Trial text and sound never reach History, notes, the Logs panel, analytics or disk.
- Recording: 24 kHz mono, at most 300 s, in memory. At most 10 tries and 100 MB of sound. Ending: 5 s quiet after the recording, at most 120 s; silence is RMS < 0.002. Disturbed: a replay chunk more than 250 ms late, or a reconnect.
- A session and a try never run together. Face-to-face is not offered; automatic, push-to-talk, push-to-translate, and either side are.
- Every file in English. Every one of the `src/locales/*/translation.json` catalogs gets each new key in its own language; Chinese uses the existing terms (会话组成, 音频) and 试说.
- Buttons show an icon and a word where there is room; icons from `lucide-react`; colours, type and spacing from the app's existing tokens, light and dark.
- Run `npm ci` once in the worktree (no `node_modules` yet). Tests: `npx vitest run <path>`. Types: `npx tsc --noEmit -p .`; record its error count before Task 1 and never raise it.
- Commits: conventional, each ending with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. No internal links, task numbers or agent names. Local only: pushing and the PR need the owner's OK.
- The spec's development switch (§12) is not built: everything lands in one branch and ships together.

## Review Focus

1. **The user closes the window, or leaves Settings, in the middle of a try:** the microphone, the sockets and a hosted lease are let go at once. Tests: Task 5 `abandon closes the source and the runner`, Task 6 `pagehide abandons a running try`.
2. **A recording of nothing, or of less than 2 s:** "We did not hear anything", no try, no numbers such as `NaN`. Test: Task 5 `a silent recording makes no try`; Task 7 `no heard sound gives null numbers`.
3. **A setting changes while a past try is on screen, or the line-up changes to another service:** old tries keep their own timeline and the "what changed" column says so; a hint never applies a setting of a service no longer in the line-up. Test: Task 8 `a hint is null when its unit is not in the current plan`.
4. **The computer sleeps or the tab is throttled during a replay:** the source catches up, the try is marked disturbed and gives no hint. Test: Task 3 `a late timer catches up and reports lateness`; Task 8 `no hint from a disturbed try`.
5. **The voice fails halfway:** translations without sound show up to "Translation shown", and the average uses only rows that were heard. Test: Task 7 `a row without sound is left out of the average`.

## File map

| File | Responsibility |
|---|---|
| `src/lib/contract/adapter.ts`, `speech.ts`, `events.ts`, `speechConformance.ts` | `SpeechPiece`, `speechPiece?` |
| `src/lib/run/types.ts` | `LatencySetting`, `UnitCapabilities.streams?`, `.latencySettings?` |
| `src/lib/session/ports.ts`, `run.ts` | `RunnerDeps.trace?` |
| `src/lib/trial/types.ts` | `Recording`, `TraceEntry`, `HeardClip`, `Try`, `Timeline`, `Hint` |
| `src/lib/trial/recording.ts` | recorder, live and replay sources |
| `src/lib/trial/silentGraph.ts`, `listen.ts` | silent `AudioGraph`; mixing a try for listening |
| `src/lib/trial/session.ts` | `createTrialSession`: recordings, tries, one runner, ending |
| `src/lib/trial/speech.ts` | where there is sound in pcm |
| `src/lib/trial/timeline.ts`, `numbers.ts` | trace → lanes; numbers |
| `src/lib/trial/suggest.ts`, `sharedSettings.ts`, `applySetting.ts` | hints; the shared latency settings; writing and undoing one |
| `src/app/trial.ts`, `src/app/occupied.ts` | the app's trial session and the one "occupied" state |
| `src/components/Trial/*` | the tab |

---

### Task 1: Contracts — the piece event, the trace port, the capabilities

**Files:** Modify `src/lib/contract/{adapter,speech,events,speechConformance}.ts`, `src/lib/plan/{compositeLeg,compositeStages,wholeUnit}.ts`, `src/lib/run/types.ts`, `src/lib/session/{ports,run}.ts`. Test: `events.test.ts`, `speechConformance.test.ts`, `compositeLeg.test.ts`, new `src/lib/session/run.trace.test.ts`, `src/providers/gemini/provider.test.ts`.

**Produces:**
```ts
// contract/adapter.ts
export interface SpeechPiece {
  ref: Ref; range?: TextRange; voice?: LegName;
  /** Run clock ms, all four. */
  receivedAt: number; freeAt: number; completeAt: number; firstAudioAt?: number;
}
// AdapterEvents:  speechPiece?(e: SpeechPiece): void;
// SpeechEvents:   speechPiece?(e: Omit<SpeechPiece, 'voice'> & { home?: LegName }): void;
// session/ports.ts
export interface TracePort { event(leg: LegName, event: AdapterEvent, at: number): void }
// RunnerDeps:     trace?: TracePort;   (guarded by guardPorts, its throw reported once per failing streak)
// run/types.ts
export type LatencyGoverns = 'cut' | 'wait' | 'speed' | 'translate';
export interface LatencySetting {
  key: string; governs: LatencyGoverns;
  /** Which way is sooner. */ faster: 'lower' | 'higher';
  values: { kind: 'range'; min: number; max: number; step: number; unit: 'ms' | 's' | 'x' | '' } | { kind: 'choice'; slowToFast: readonly (string | number | boolean)[] };
  /** False: shown and linked, never hinted: its effect is not measured. */ suggest: boolean;
  /** A `navigateToSettings` target. */ target: string;
  /** The label the setting has on its own control. */ labelKey: string;
}
// UnitCapabilities, WholeUnitParts (as functions of s): streams?: boolean; latencySettings?: readonly LatencySetting[]
```
`speechPiece` is an `AdapterEventKind` (unlike `lateSpeech`): `eventsFrom` always provides it, `Conversation.apply` ignores it, and `Run` does nothing with it but trace.

- [ ] **Step 1: Failing tests.** `events.test.ts`: `speechPiece is a tagged event`. `compositeLeg.test.ts`: `a voice's piece reaches the leg's events` and `a piece of the other leg's row goes to that leg with voice set` (home `'participant'` from the speaker's voice → participant events get `{ …, voice: 'speaker' }`); `a piece after the voice closed is dropped`. `speechConformance.test.ts`: rules `piece-times-ascend` (`receivedAt ≤ freeAt`, `receivedAt ≤ completeAt`, `freeAt ≤ firstAudioAt`) and `piece-range-in-span`. `run.trace.test.ts`: `the trace port gets every event of both legs with the run clock's time, frames too`, `a trace port that throws does not stop the run`, `nothing is traced after the run finished`. `gemini/provider.test.ts`: `a dialogue model does not stream, Live Translate does` (`capabilities(s).streams`), and `boundaries` unchanged for both.
- [ ] **Step 2: Run them; expect FAIL.**
- [ ] **Step 3: Implement.** The trace call is the first line of `Run.onEvent` after the `finished` check. `compositeStages` passes the event through like `speechRanges`; a text unit that sends one is dropped like its `speechRanges`.
- [ ] **Step 4: Run `npx vitest run src/lib/contract src/lib/plan src/lib/session src/providers/gemini`; expect PASS.** Existing tests that list event kinds are updated, not loosened.
- [ ] **Step 5: Commit** `feat(session): trace port, speech pieces and latency capabilities`.

### Task 2: Voices report their pieces

**Files:** Modify `src/providers/soniox/{ttsStream,speech,ttsUnit}.ts`, `src/providers/moss/speech.ts`, `src/lib/local-inference/sessions/{speech,speechSession}.ts`, `src/providers/localInference/adapter.ts`, `src/providers/local_native/{speech,speechSession,adapter}.ts`. Tests beside each.

**Consumes:** `SpeechPiece`. **Produces:** every one of these voices sends exactly one `speechPiece` per piece that was asked for, when it ends, also when it gave no sound or failed.

| Voice | `receivedAt` | `freeAt` | `completeAt` | `firstAudioAt` |
|---|---|---|---|---|
| Soniox | arrival of the segment's first text (`QueuedItem.at`) | the segment opened | `text_end` was sent | the first `data.audio` of the stream |
| MOSS | the sentence's first characters were spoken to it | the request went out | the sentence was complete, which may be before `freeAt` | the first chunk said (released, not received) |
| Edge, local voices | the translation was handed to `speakTranslation` / `speakNative` | that sentence's start | the same | the `audio` emit |

`completeAt` may come before `freeAt` (MOSS waits for the sentence, then for a free request) or after it (Soniox waits for a free stream, then for words); the timeline draws the two waits in the order they happened.

- [ ] **Step 1: Failing tests** on the virtual clock, one per voice: `reports one piece with its times` (exact numbers); `a piece queued behind another is free only when the other ended`; `a piece with no sound has no firstAudioAt`; Soniox also `text that ends no sentence completes after the wait` (`speechWaitMs: 400` → `completeAt − freeAt === 400`) and `speech that started first completes later` (`completeAt > firstAudioAt`); `a dropped piece is not reported`.
- [ ] **Step 2: Run; FAIL. Step 3: Implement.** Soniox: times live in the `segments` record and leave through `SonioxTtsSegmentEnd` (`times: { receivedAt, freeAt, completeAt, firstAudioAt? }`); a segment the socket lost before `text_end` has `completeAt` = the loss.
- [ ] **Step 4: Run `npx vitest run src/providers src/lib/local-inference`; PASS** (the speech conformance suite now checks the order for each).
- [ ] **Step 5: Commit** `feat(speech): voices report when each piece was asked for and first heard`.

### Task 3: Recording and its sources

**Files:** Create `src/lib/trial/{types,recording,speech}.ts` and tests.

**Produces:**
```ts
// types.ts
export interface Press { downMs: number; upMs: number }              // from the recording's start
export interface Recording { id: number; side: LegName; pcm: Int16Array; presses: readonly Press[]; turnMode: TurnMode; stamp: string }
// recording.ts
export const MAX_RECORDING_MS = 300_000;
export interface TrialSource extends Source {
  /** Run clock ms of the recording's first sample; null until it came. */ startedAt(): number | null;
  /** Ends the recording: the source goes on with silence. Live source only; a replay ends itself. */ finish(): void;
  onFinished(listener: () => void): () => void;
  /** Largest lateness of a chunk, ms; 0 for a live source. */ lateMs(): number;
}
export function liveSource(inner: Source, clock: Clock, o?: { maxMs?: number }): TrialSource & { take(): Int16Array };
export function replaySource(pcm: Int16Array, clock: Clock, o?: { chunkMs?: number }): TrialSource;   // chunkMs 100
// speech.ts
export interface Span { startMs: number; endMs: number }
/** Where there is sound: 20 ms frames over a level taken from the recording (max of −45 dBFS and its 20th percentile × 3), gaps under 200 ms closed, spans under 60 ms dropped. */
export function soundSpans(pcm: Int16Array): Span[];
```
- [ ] **Step 1: Failing tests.** Replay: `chunks carry the whole recording in order, paced by the clock`; `a late timer catches up and reports lateness` (advance 1 s in one step → 10 chunks at once, `lateMs() ≥ 250`); `after the end it sends silence and says finished once`; `stop() ends the timers` (`clock.pending() === 0`). Live: `tees what the microphone gives`, `finish() drops later sound and sends silence at the same pace`, `stops by itself at 300 s`, `the inner source's end and degradation pass through`. `soundSpans`: two tones with 1 s of silence → two spans within 20 ms; an all-zero buffer → `[]`; steady low noise → `[]`.
- [ ] **Step 2: FAIL. Step 3: Implement** (chunk `n` is due at `start + n·chunkMs`; each tick sends every chunk due). **Step 4: PASS. Step 5: Commit** `feat(trial): a recording that can be made once and replayed at real speed`.

### Task 4: Silent playback and listening

**Files:** Create `src/lib/trial/{silentGraph,listen}.ts` and tests.

**Produces:**
```ts
export interface PlayedClip { feed: 'speaker' | 'participant' | 'passthrough'; atMs: number; pcm: Int16Array }  // run clock ms; cut short when stopped
export function createSilentGraph(clock: Clock): { graph: AudioGraph; played(): readonly PlayedClip[]; clear(): void };
/** The recording at −14 dB with the clips over it at their times, 24 kHz, clipped to int16's range. */
export function mixForListening(recording: Int16Array, recordingAtMs: number, clips: readonly PlayedClip[]): PreviewClip;
```
- [ ] **Step 1: Failing tests.** `the app's playback schedules the same on it as on a real timeline`: one list of clips through `createPlayback` over `createSilentGraph` and over the existing fake timeline of `clipQueue.test.ts` gives equal `ClipReport.endAt`. `a stopped clip keeps only what had played`; `a cleared queue's later clips are not in played()`; `route, setSinks, meter and playOnce touch nothing` (no `AudioContext` constructed: stub the global to throw). `mixForListening`: sample values at the clip's offset, length = the later end, no wrap-around on loud sums.
- [ ] **Step 2–4:** FAIL, implement (`now()` = `clock.now() / 1000`; `onEnded` by `clock.setTimeout`), PASS. **Step 5: Commit** `feat(trial): silent playback that remembers what would be heard`.

### Task 5: The trial session

**Files:** Create `src/lib/trial/session.ts` and test.

**Consumes:** Tasks 1, 3, 4. **Produces:**
```ts
export type TraceEntry = { at: number; leg: LegName } & (
  | { kind: 'audio'; ref?: Ref; range?: TextRange; voice?: LegName; samples: number; silent: boolean }
  | Exclude<AdapterEvent, { kind: 'audio' | 'frame' }>);             // sound is never kept in the trace
export interface HeardClip { leg: LegName; voice: LegName; ref: Ref | undefined; index: number; arrivedAt: number; startAt: number; endAt: number }
export interface Try {
  id: number; recordingId: number; side: LegName; startedAt: number; ranMs: number;
  trace: readonly TraceEntry[]; heard: readonly HeardClip[]; played: readonly PlayedClip[] | null;   // null once its sound was let go
  plan: TryPlan; end: 'quiet' | 'stopped' | 'limit' | 'failed'; notice?: RunNotice; disturbed: 'late' | 'reconnect' | null;
}
/** What the run was: provider and unit per stage, streams, cutting settings, and each latency setting's value. */
export interface TryPlan { stages: Readonly<Record<RunStage, string>>; streams: boolean; speaks: boolean; polish: boolean; turnMode: TurnMode; settings: Readonly<Record<string, string | number | boolean>> }
export interface TrialState { phase: 'idle' | 'connecting' | 'recording' | 'replaying' | 'finishing'; recording: Recording | null; tries: readonly Try[]; live: Try | null; problem: 'nothing-heard' | null }
export interface TrialSession {
  readonly state: StoreApi<TrialState>; readonly runner: Runner;
  record(side: LegName): Promise<void>; finishRecording(): void; again(): Promise<void>;
  press(): void; release(): void;
  stop(): Promise<void>; abandon(): void; clear(): void;
}
export interface TrialDeps extends Omit<RunnerDeps, 'playback' | 'analytics' | 'frames' | 'trace' | 'audioTap' | 'speechReview' | 'replayAudio' | 'micMuted' | 'onRunEnded'> {
  routing: RoutingSource; stretcher?: () => StretchPort;
  /** What the recording depends on: source language, device, noise and echo settings. A different stamp asks for a new one. */ stamp(side: LegName): string;
  describe(shape: RunShape, side: LegName): TryPlan;
}
export function createTrialSession(deps: TrialDeps): TrialSession;
```
`HeardClip.startAt = endAt − outS · 1000` from `ClipReport`. The shape given to the runner is `readShape()` with `reviewSpeech: false` and `frames` removed. `startedAt` is the source's; clips and trace are kept in run-clock time. With both legs running, the other leg's source is `silentSource()`, and only the tried leg's events count for quiet.

- [ ] **Step 1: Failing tests** with the fake provider on a virtual clock: `the first try records while it runs`, `again() replays the same samples` (what `appendAudio` got, both times, equal until the end), `recording starts only once the run is live`, `ends 5 s after the last sound or text`, `a growing translation or an open row keeps it alive`, `silent samples do not keep it alive`, `ends at 120 s after the recording and says limit`, `stop() keeps what arrived and says stopped`, `a failed run keeps its trace and notice`, `a silent recording makes no try`, `a source that ends after 2 s keeps the recording, before 2 s does not`, `presses are replayed at their times and only held sound reaches the adapter`, `a push mode refuses a recording without presses`, `automatic mode takes one with presses`, `a changed stamp refuses again()`, `the other side: its source is recorded and the speaker's is silent`, `abandon closes the source and the runner`, `the 11th try drops the first`, `over 100 MB the oldest tries lose played, never the recording in use`, `no event reaches analytics or frames`, `a reconnect marks the try disturbed`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit** `feat(trial): run the line-up on a recording`.

### Task 6: In the app — one trial session, one occupied state

**Files:** Create `src/app/{trial,occupied}.ts` with tests. Modify `src/app/{session,useRun,runPhase,readiness}.ts`, `src/lib/subtitle/session.ts` and `appSession.ts`, `src/components/MainPanel/MainPanel.tsx` (its Start reason), `src/lib/view/noticeText.ts`.

**Produces:**
```ts
// occupied.ts
export type Occupied = 'session' | 'trial' | null;
export const occupied: { get(): Occupied; subscribe(l: () => void): () => void };   // fed by both runners' phases
// trial.ts
export function getAppTrial(): TrialSession;                                          // built on first call, over the app's ports
export type TrialRefusal = { code: 'session' | 'muted' | 'transcribes-only' | 'face-to-face' | 'needs-presses' | 'stale-recording' } | { code: 'start'; notice: Refusal };
export function trialRefusal(side: LegName): TrialRefusal | null;
```
- `useSessionLocked()`, the line-up and key stores' locks, the readiness driver's "only while idle", Electron's busy flag and preset switching read `occupied`. `currentRunPhase()` and `useRunPhase()` stay the session's.
- Start: `SubtitleSessionInput` gains `trialRunning?: boolean`; true → `canStart: false` and idle `{ kind: 'unready', code: 'trial_running', message: 'A trial is running. Stop it to start a session.' }`. `AppSession.start` refuses it too.
- The trial's `openSource` opens the app's sources (`micSettings`, `systemAudioSettings`, `tabSettings`) without the passthrough, meters and echo watch of `createAppCapture`: export its inner `open` as `openAppSource(leg, signal, platform)`.
- `pagehide` abandons both; the close request stops both and waits for both `settled()`. Leaving the category stops a try (Task 9 calls `stop()`).

- [ ] **Step 1: Failing tests:** `a running try locks what a session locks`, `Start is refused during a try, and a try during a session`, `the busy flag is up during a try and falls when it settled`, `pagehide abandons a running try`, `a close request stops a try before it answers`, `a try leaves History, the conversation, live notes and session analytics untouched`, `a hosted run's end still refetches the balance`, and `trialRefusal` for each code.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: `npx vitest run src/app src/lib/subtitle src/components/MainPanel src/stores`; PASS. Step 5: Commit** `feat(trial): a trial and a session never run together`.

### Task 7: Trace to timeline and numbers

**Files:** Create `src/lib/trial/{timeline,numbers}.ts`, `src/lib/trial/fixtures/*.json`, tests.

**Produces:**
```ts
export type LaneId = 'speech' | 'understand' | 'recognise' | 'translate' | 'service' | 'polish' | 'queue' | 'wait' | 'voice' | 'heard' | 'shown' | 'source-text' | 'target-text';
export interface Block { lane: LaneId; fromMs: number; toMs: number; row?: Ref; source?: string; target?: string; part?: 'cut-wait' | 'before-voice' | 'before-playing'; governs?: LatencyGoverns; tickMs?: number }
export interface Cut { atMs: number; about: boolean; kind: 'service' | 'release'; row: Ref; midSentence: boolean }
export interface Timeline { kind: 'cut' | 'stream'; lanes: readonly LaneId[]; blocks: readonly Block[]; cuts: readonly Cut[]; held: readonly Span[]; speech: readonly Span[]; lengthMs: number; rows: readonly Row[] }
export interface Row { ref: Ref; source: string; target: string; spokenFromMs: number | null; spokenToMs: number | null; about: boolean; heardFromMs: number | null; heardToMs: number | null }
export function buildTimeline(t: Try, recording: Recording): Timeline;
export interface Numbers { firstMs: number | null; averageMs: number | null; about: boolean; longestGapMs: number | null; afterReleaseMs: number | null; afterStopMs: number | null; cuts: number }
export function numbersOf(timeline: Timeline, untilMs?: number): Numbers;   // untilMs: the stretch two tries both ran
```
Lane rules are the spec's §7.2–§7.4, verbatim. Lanes present: by capability, not by data (a lane with no block yet still shows while its stage exists). Pairing of source and translation rows is by `origin`; rows without one pair in order of opening. `midSentence`: the source text does not end a sentence (the repository's `sentenceEnds`) and the next sound starts within 1000 ms of the cut.

- [ ] **Step 1: Fixtures.** Hand-written traces of 2–4 rows, no recorded speech: `soniox-cut`, `separate-stages`, `service-speaks` (no pieces, no `heard`), `stream` (Live Translate, one sound without a ref), `polish`, `push-to-talk`, `text-only`, `voice-fails`.
- [ ] **Step 2: Failing tests**, exact block edges per fixture; plus `gaps under 100 ms are not drawn`, `a translation complete before the speech ends draws no block`, `an estimated cut is about and sits at the last sound before the row closed`, `a row without sound is left out of the average`, `no heard sound gives null numbers`, `the longest gap leaves out the speaker's own pauses`, `numbers up to a shared stretch`, `a sound without a row counts for first and after-you-stop, not the average`.
- [ ] **Step 3: FAIL. Step 4: Implement. Step 5: PASS. Step 6: Commit** `feat(trial): one timeline from a trace`.

### Task 8: Latency settings and hints

**Files:** Modify the providers of the spec's §7.5 settings table (`soniox`, `qwen_livetranslate`, `gemini`, `openai`, `palabraai`, `localInference`, `local_native`, `src/lib/textModel/unit.ts`). Create `src/lib/trial/{sharedSettings,suggest,applySetting}.ts`, tests, and `src/providers/latencySettings.test.ts`.

**Produces:**
```ts
export interface TunableSetting extends LatencySetting { owner: { kind: 'provider'; id: string } | { kind: 'turn-detection' } | { kind: 'playback' } | { kind: 'polish' }; value: string | number | boolean; stage: RunStage }
export function tunableSettings(shape: RunShape, side: LegName): readonly TunableSetting[];      // the plan's units in stage order, then the shared ones in effect
export type Hint =
  | { kind: 'setting'; purpose: 'sooner' | 'whole-sentences'; lane: LaneId; meanMs: number; setting: TunableSetting; to: string | number | boolean }
  | { kind: 'speak'; why: 'shorter-sentences' | 'let-go-sooner'; meanMs: number | null }
  | { kind: 'other-service'; stage: RunStage | 'all'; meanMs: number };
export function suggest(a: { current: Try; timeline: Timeline; earlier: readonly { try: Try; timeline: Timeline; hint: Hint | null }[]; settings: readonly TunableSetting[] }): Hint | null;
export function applySetting(s: TunableSetting, to: string | number | boolean): { undo(): void };
```
Values are the spec's table. Soniox lists sensitivity, then max delay, then the adjustment level (`suggest: false`), and as the voice `speechWaitMs`; in push modes only what `endpointsWhileHeld` keeps alive. Gemini lists none for Live Translate. OpenAI lists by `turnDetectionMode`. This device: `minSilence`, or `smartTurnCheckAfter` in smart mode. Speed: `autoMaxSpeed` or `fixedSpeed` by mode, capped by `speedLimit`, absent when that is 1. Step: half the way to the fast end, rounded to `step`, at least one step; a choice moves one place.

- [ ] **Step 1: Failing tests.** `latencySettings.test.ts` over the registry: every key exists in its provider's defaults, its range contains the default, its target is one `targetToCategory` knows. `suggest`: one test per row of the spec's hint table; `half the distance, on the step` (wait 1500, 200..2000 → 800 or 900 by the setting's 100 ms step: assert 900); `a hint that did not shrink its lane by 200 ms is not repeated for the recording`; `once whole sentences were asked for, no cut setting is hinted`; `never for suggest: false`; `no speed hint at speedLimit 1, and none above 1.6 for Soniox in fixed mode`; `no hint from a disturbed try`; `a hint is null when its unit is not in the current plan`. `applySetting`: writes through the store that owns it, and `undo` restores the old value only if it is still the new one.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit** `feat(trial): name the setting behind the longest wait`.

### Task 9: The tab — record, run, timeline

**Files:** Create `src/components/Trial/{TrialTab,TrialControls,Timeline,Waveform,Overview,BlockDetail}.tsx`, `Trial.scss`, `useTrial.ts`, tests. Modify `SessionTabs.tsx`, `SessionAudioCategory.tsx`, `categories.ts` (`SessionTab` gains `'trial'`; target `trial: { category: 'lineup', tab: 'trial', anchor: 'trial' }`; search words `latency`, `delay`, `trial`), `src/locales/en/translation.json` (`trial.*`).

**Consumes:** `getAppTrial`, `trialRefusal`, `buildTimeline`, `numbersOf`.

- The approved mock-up is the reference for layout and colours: waveform in one piece with cut lines through it; tunable waits in their own colour with a worded legend; the heard lane last; "Last try" under it.
- Side choice ("What I say" / "What the other side says") only when both sides translate. Push modes: a hold button, and the user's push key through `usePushToTalk` with the trial's runner, active only while the tab records.
- Scale: 30 s across; "Zoom" toggles whole/30 s. Over 30 s `Overview` shows the whole recording with the three longest waits marked; a click scrolls there.
- Under 640 px lane names sit above their lanes and the timeline scrolls sideways.
- Blocks and cuts are `<button>`s with full labels; the detail line under the timeline says what it is, how long, its two texts, and links the setting.
- Leaving the category or closing Settings calls `stop()`; switching tabs does not.

- [ ] **Step 1: Failing tests:** `the third tab opens by click, arrow keys and the trial target`, `a refusal disables Record and says why`, `records, then shows lanes in order`, `lanes the line-up lacks are absent`, `a stream shows its four lanes and no cuts`, `a cut opens its explanation and its setting`, `an estimated cut is dashed and says about here`, `past tries can be looked at during a session`, `switching tabs keeps a try running and leaving the category stops it`, `over 30 s the overview scrolls the timeline`, `hold button and push key drive press and release`, `every block has a name for a screen reader`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit** `feat(trial): the Trial tab`.

### Task 10: The tab — hints, tries, listening

**Files:** Create `src/components/Trial/{NextStep,TriesTable,Listen}.tsx`, tests. Modify `TrialTab.tsx`, the English catalog, `src/components/Settings/…` and the provider panels that hold a `suggest: true` setting (a small "Trial" link, one shared `TrialLink` component).

- `Listen` plays `mixForListening` through `getAppAudio().playback.preview(clip, 'me')`, starting at a clicked time too, with a playhead over the lanes; a second press stops it; a try without sound says its sound was let go.
- `TriesTable`: recording letter, what changed against the try before it (from `TryPlan`), cuts, first, average, after you stop; push modes add "after you let go"; streaming shows the longest gap in place of the average. Numbers of two tries of one recording are compared over `min(ranMs)`. "Delete" clears everything.
- `NextStep`: the hint's sentence, [Change to …] [Open the setting] [Undo], then [Try again, same recording] or [Record again].
- The first try on a cloud service is preceded by one line: each try is billed as a session of its length; with both sides on separate connections, twice.

- [ ] **Step 1: Failing tests:** `the hint's button writes the setting and offers undo`, `try again is offered after applying`, `tries list what changed`, `tries cut short are compared over the shared stretch`, `a click on a try shows it`, `listening plays on my device and moves the playhead`, `a try with no sound left cannot be played and says why`, `the cost line shows for a cloud line-up and not for a local one`, `the link beside a setting opens the tab`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit** `feat(trial): hints, comparing tries and listening again`.

### Task 11: Words, analytics, documents

**Files:** `src/locales/*/translation.json`, `src/lib/analytics.ts`, `src/app/trial.ts`, `CONTEXT.md`, `CLAUDE.md` (the "Adding a New AI Provider" recipe: `latencySettings`, `streams`, `speechPiece`), `CHANGELOG.md` if the repository adds entries per feature.

- `latency_trial` event: `{ providers: Record<RunStage, string>; side; turn_mode; kind: 'cut' | 'stream'; recording: 'new' | 'repeat'; first_ms; average_ms; after_stop_ms; cuts; end; hint_applied?: string }`. Nothing else.
- [ ] **Step 1: Failing test** `the event carries numbers and ids only` (deep key list), and the existing locale consistency tests, which fail on the missing keys.
- [ ] **Step 2: Translate** every `trial.*` key into each catalog, following each catalog's own form of address and its existing names for the same settings.
- [ ] **Step 3: `npx vitest run src/locales src/lib/analytics* src/app`; PASS. Step 4: Commit** `feat(trial): words in every language, one analytics event, the glossary`.

### Task 12: Prove it in the real app

- [ ] **Step 1:** Full suite `npx vitest run`, type count, `npm run build`, extension build. Compare failures with the base commit.
- [ ] **Step 2:** In the browser build with a recorded voice as the microphone: one cutting line-up (Soniox), one streaming (Gemini Live Translate), one on this device. Check by eye and by number: lanes, cuts on pauses, `again()` within a few tenths of the first try, applying `speechWaitMs` shortens the wait lane, nothing in History, no sound in the virtual microphone. Keys from the local key files; never printed.
- [ ] **Step 3:** Push-to-talk, and the other side, once each. Light and dark, 1280 px and the extension's side panel, screenshots compared with the mock-up.
- [ ] **Step 4:** Fix what this finds, each with a test, and commit.
