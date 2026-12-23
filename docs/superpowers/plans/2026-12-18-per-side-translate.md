# Per-side Translate switch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In Both mode each row's Translate switch controls only its own side, so one side can translate while the other only transcribes, end to end (switches, plans, start, records, views, export, analytics).

**Architecture:** The line-up stores one Translate setting per side (`speaker` = my side, `participant` = the other side). The composer still makes one full plan (today's) and one transcriber-alone plan per distinct need; each running leg runs the plan of its own side. Every reader that used to ask "does this run/rung translate or speak?" asks per leg through one helper (`planForLeg`), and records/mixed runs carry the per-side fact explicitly. No backend or hosted-API change.

**Tech Stack:** TypeScript, React, Zustand, vitest, Electron IPC (history store), i18next.

**Spec:** `docs/superpowers/specs/2026-12-12-per-side-translate-design.md`

## Global Constraints

- No backend change: the hosted session-key request keeps its four fields (`mode`, `textOnly`, `bothSplit`, `region`) plus existing `participantSpeech`/`payer`.
- Each side keeps its own stored Translate setting across modes; a side that does not run in the current mode is dimmed, its setting untouched.
- Switching Translate during a running session stays refused; turning a side off needs a transcriber that can transcribe alone; face-to-face asked refuses turning either running side off.
- Downgrade safety: the stored v0.56.0 field `transcriptionOnly` is written `true` only when both sides are off, `false` otherwise; reading rules in spec §4 (true = both off regardless of the new field; false + new field both off = both on; absent = both on).
- No translating an off side and hiding it; no UI where the two Translate switches move together or where one side's switch dims the other side's row.
- Existing tests must stay green; `npx tsc --noEmit`, `npm run build`, and the full `npx vitest run` pass before PR.
- Branch: local `feat/per-side-translate` in worktree `.claude/worktrees/per-side-translate` (already rebased on `origin/main` `8d341b953`).

## Review Focus

- A run where my side is off but the participant side is on: Passthrough into the virtual microphone must follow its own switch/volume (no "other side hears" dependency), speech only on the participant leg, no translation credit for my side. Test at the route table + hosted request + drawing.
- A stored line-up downgraded then upgraded: `transcriptionOnly: true` plus a stale `translateBySide`; `transcriptionOnly: false` plus `translateBySide` both off; values must normalize to both off and both on respectively. Test store load + `choose` + wizard `replace`.
- A mixed run with Local Inference/Local Native: `admit` must see both legs' configs (device memory for both), the off leg must ask no translation/speech model, and readiness must insist on the direction that still translates.
- Mode switch with a side off while the transcriber cannot transcribe alone (Me picked, then switched to Both): the gate still refuses with `lineup_not_transcribing_alone`; turning that side on clears it.
- Past mixed record after user flips the switches: the view of the last run reads the record (`ConversationInfo`), not current switches — original shown on the off side even after both switches are turned on again.
- Old records/export files with no new field: read as before (a record with `translation: null` = both sides transcribed only; otherwise both translated).

---

### Task 1: Stored per-side Translate setting and store API

**Files:**
- Modify: `src/lib/lineup/types.ts`
- Create: `src/lib/lineup/translateSides.ts` (+ `.test.ts`)
- Modify: `src/stores/lineUpStore.ts`, `src/stores/lineUpStore.test.ts`
- Modify: `src/lib/plan/choose.ts` (+ `choose.test.ts`)

**Interfaces:**
- Produces:
  - `LineUp.translateBySide?: { speaker: boolean; participant: boolean }`
  - `type SideTranslates = { speaker: boolean; participant: boolean }`
  - `translateSidesOf(lineUp: Pick<LineUp, 'transcriptionOnly' | 'translateBySide'> | null): SideTranslates`
  - `withTranslateSides<T extends Pick<LineUp, 'transcriptionOnly' | 'translateBySide'>>(lineUp: T, sides: SideTranslates): T`
  - `bothTranslate(lineUp: T): T` (clears the flags to both on for composer validity checks)
  - `LineUpStore.setSideTranslate(side: 'speaker' | 'participant', on: boolean): Promise<boolean>` (replaces `setTranscriptionOnly`)
  - `useTranslateSide(side: 'speaker' | 'participant'): boolean`
- Validator `isStoredLineUp` accepts an absent `translateBySide` or an object with two booleans; rejects anything else.

- [ ] **Step 1: Write failing tests for `translateSidesOf`** in `src/lib/lineup/translateSides.test.ts`: no flag → both true; `transcriptionOnly: true` (with or without any `translateBySide`) → both false; `transcriptionOnly: false, translateBySide: { speaker: false, participant: false }` → both true; `transcriptionOnly: false, translateBySide: { speaker: false, participant: true }` → as given.
- [ ] **Step 2: Implement `translateSidesOf`, `withTranslateSides`, `bothTranslate`**; `withTranslateSides` sets `translateBySide: sides` and `transcriptionOnly: !(sides.speaker || sides.participant)`.
- [ ] **Step 3: Store tests** for `setSideTranslate`: flipping speaker off while participant on writes `{ transcriptionOnly: false, translateBySide: { speaker: false, participant: true } }`; flipping both off writes `transcriptionOnly: true`; flipping one back on from both-off writes `transcriptionOnly: false`; turning a side off is refused when transcriber cannot transcribe alone (use the same fake as existing `setTranscriptionOnly` tests); refused when locked; `replace()` stores both on; `isStoredLineUp` rejects non-boolean sides.
- [ ] **Step 4: Implement the store change**: replace `setTranscriptionOnly` with `setSideTranslate` (serialised the same way); reading `lineUp` in `storedPlan`/`fromStores` uses `translateSidesOf`. Update `choose.ts`: validity compose uses `bothTranslate(next)` (both translating) instead of `{ ...next, transcriptionOnly: false }` in both places (lines ~82, ~85).
- [ ] **Step 5: Run** `npx vitest run src/lib/lineup/translateSides.test.ts src/stores/lineUpStore.test.ts src/lib/plan/choose.test.ts` → PASS.
- [ ] **Step 6: Commit** `feat(lineup): store Translate per side with downgrade-safe flags`.

---

### Task 2: Plans per side — composition and `PlanState`

**Files:**
- Modify: `src/lib/plan/fromStores.ts` (+ `fromStores.test.ts`, `fromStores.cycle.test.ts`)
- Modify: `src/lib/lineup/catalog.ts` (`stageIdsFor`)
- Modify: `src/lib/plan/types.ts` or `src/lib/session/types.ts` as needed

**Interfaces:**
- Produces:
  - `PlanState` ready shape gains `legPlans: Readonly<Partial<Record<'speaker' | 'participant', RunPlan>>>` computed for the legs of the current mode (`legsFor(mode)` from `appShape`, pass legs in to avoid a cycle — or read `useAudioStore` in fromStores; decide at implementation: a `legs` parameter defaulting to both keeps tests pure).
  - `plan` stays: the full plan if any running side translates, else the transcriber-alone plan.
  - `stageIdsFor(lineUp, stored, providerId, side?: 'speaker' | 'participant')`: with `side` and that side off → `{ transcription, translation: null, speech: null }`; otherwise existing rule (using `translateSidesOf`).
  - `composeSidePlans(lineUp, legs, input): { speaker?: RunPlan; participant?: RunPlan; refusal?: PlanRefusal }` pure helper in `fromStores.ts` (exported for tests); composes the full plan once (with `bothTranslate`) if any leg translates, the transcriber-alone plan once with `{...lineUp, transcriptionOnly: true}` if any leg is off.
- `storedPlan` awaits entries for the union of providers of every distinct plan in use; `ready` fills `accounts` for them.

- [ ] **Step 1: Tests** in `fromStores.test.ts`: stored line-up with `{ speaker: false, participant: true }` → `legPlans.speaker.units` is transcription-only (same as `compose({...lineUp, transcriptionOnly: true})`), `legPlans.participant` = full plan; Both with both on/off → both legs share the same plan object; Me mode → only speaker in `legPlans`; Other mode → only participant; a transcriber that cannot transcribe alone → `refused` with `lineup_not_transcribing_alone`; `plan` is full when any running side translates, alone when none.
- [ ] **Step 2: Implement** `composeSidePlans`, extend `PlanState`/`kept` keys, update `storedPlan` and `planFromStores` (pass the current audio mode's legs; `unstoredProvider` unchanged). Add `stageIdsFor` `side` argument and tests for it in `src/lib/lineup/catalog.test.ts`.
- [ ] **Step 3: Run** `npx vitest run src/lib/plan/fromStores.test.ts src/lib/plan/fromStores.cycle.test.ts src/lib/lineup/catalog.test.ts` → PASS.
- [ ] **Step 4: Commit** `feat(plan): compose a plan per side`.

---

### Task 3: RunShape carries per-leg plans; shape readers go per leg

**Files:**
- Modify: `src/lib/run/types.ts` (`RunShapeOf`): add `legPlans?: Readonly<Partial<Record<LegName, RunPlanOf<P>>>>` and `translateSides?: Readonly<Record<LegName, boolean>>`.
- Modify: `src/lib/plan/read.ts`: add `planForLeg(shape, leg): RunPlan`, `legTranslates(shape, leg): boolean`.
- Modify: `src/lib/session/shape.ts` (`contextsFor`, `speakFor`/`legSpeaks` inputs, `planLanguages`, `planRefusalFor`, `gate`, `balanceRefusal`), `src/lib/plan/checks.ts` (+ tests), `src/lib/session/appShape.ts` (`readShapeFromStores`, `gateInputFromStores`, `speechFromStores`, `ensureReadyFromStores`), `src/lib/session/appShape*.test.ts`.

**Interfaces:**
- `planForLeg(shape, leg) = shape.legPlans?.[leg] ?? shape.plan`
- `legTranslates(shape, leg) = shape.translateSides ? shape.translateSides[leg] !== false : !transcribesOnly(shape.plan)` (absent map: both share `plan`, so a transcription-only plan means both off).
- `contextsFor(shape)`: speaker context `speech` uses `legSpeaks(capabilitiesOf(shape, 'speech', 'speaker'), 'speaker', ...)`; participant from its own plan. Implement `capabilitiesOf(shape, stage, leg?)` reading `planForLeg(shape, leg)` when `leg` given.
- `speakFor` / `speechFromStores`: "other side hears" and "I hear it too" require the speaker leg's `translateSides.speaker`; "I hear" requires `translateSides.participant`. Add `translateSides` to `SpeakInputs` (default both true).
- `readShapeFromStores` sets `legPlans` (from `runPlanFromStores`) and `translateSides` from the line-up (`translateSidesOf`, or for unstored provider both true), and `lineUp` stays `stageIdsFor(lineUp, stored, heard.id)` (the translating side's stages; when both off it's null translation as today).
- `planRefusalFor(shape)`: run `checkPlan(planForLeg(shape, leg), { accounts, contexts: { [leg]: contexts[leg] }, ... })` for each running leg; return the first refusal, attaching `leg`.
- `gate`: the participant reversed-pair check reads `legTranslates(shape, 'participant')` instead of `transcribesOnly(shape.plan)` (and its message uses that); `balanceRefusal` floor reads `translateSides`/`textOnly`/`participantSpeech` already per leg via shape passed to `minimumBalance`.
- `planLanguages`: use `planForLeg` of the translating leg when only the participant side translates (the "heard" provider is the same transcription provider; targets come from `planForLeg(shape, translatingLeg)`). When my side is off and only participant translates, the speaker's direction is the one in `pair`; keep the existing shape contract (the pair is always speaker's direction, `reverse` used for participant). Tests must pin which side's direction is translated.

- [ ] **Step 1: Failing tests** in `shape.test.ts` / `appShape.mixed.test.ts`: mixed `{ speaker: false, participant: true }` Both: `contextsFor` gives `speaker.speech === false`, `participant.speech === true`; `speakFor` `other === false` for speaker-off; `gate` accepts an auto participant language when participant translates and refuses auto when participant is off; non-reversed pair refused only when participant translates.
- [ ] **Step 2: Implement** the helper/readers; keep old single-plan shapes (no `legPlans`) behaving exactly as today.
- [ ] **Step 3: Run** `npx vitest run src/lib/session src/lib/plan` → PASS.
- [ ] **Step 4: Commit** `feat(session): read plans, speech and gate checks per leg`.

---

### Task 4: Start-up (`run.ts`): build, admit, models, open legs

**Files:**
- Modify: `src/lib/session/run.ts`, `src/lib/plan/composite.ts` (`describePlan`), `src/lib/plan/compositeBoth.ts` (only if reused; mixed runs start per leg), tests `runner*.test.ts`, `appShape.apart.test.ts`.

**Interfaces:**
- Per leg: `buildPlan(planForLeg(shape, leg), contexts[leg]!, { accounts }, sharedFor(leg))`.
- `admit`: once per provider that declares `admit`; per leg pass the config of that provider's unit in that leg's plan (legs whose plan has no unit of that provider are omitted from the map). Local Inference's "both legs on one device" test asserts both configs arrive.
- `this.models = describePlanOver(shape)`: merge `describePlan(planForLeg(shape, leg), configs[leg])` across legs (union of non-empty names).
- `together` (`startBoth`) only when the two legs have the same translate side (`translateSides.speaker === translateSides.participant`); a mixed run opens each leg independently — `openLeg` uses `planForLeg(shape, leg)` (currently `startComposite(this.shape.plan, ...)` at `run.ts:722`), so Soniox opens two split connections. `providersIn(plan)` → union over `planForLeg` of each leg for accounts/keys/prepare/leases; `transcriptionProvider` from either plan (same id).
- Soniox `config.ts`: when sides differ force `sharedBoth` false and agent text off in the built config (and the hosted request does the same, Task 5); `sonioxSharedBoth` check must match.

- [ ] **Step 1: Failing tests**: mixed run with `soniox` own key / `kizunaai_soniox` starts two connections with the speaker leg alone transcription when speaker off; agent text not requested when split; mixed Local Inference calls `admit` with both legs' configs; `describePlan` result names the translating leg's translation + speech models even when it is the participant's; `together` false for mixed.
- [ ] **Step 2: Implement** the run changes and Soniox config forcing.
- [ ] **Step 3: Run** `npx vitest run src/lib/session src/providers/soniox src/providers/localInference` → PASS.
- [ ] **Step 4: Commit** `feat(session): start each leg from its own side's plan`.

---

### Task 5: Hosted request, floor and readiness per side

**Files:**
- Modify: `src/providers/soniox/leaseRequest.ts` (+ tests), `src/providers/soniox/kizunaBudget.ts` (+ tests), `src/providers/soniox/adapter.ts` (`startBoth` shared/split read), `src/providers/qwen_livetranslate/kizunaBudget.ts` if it reads `shape.plan`
- Modify: `src/providers/localInference/{check,config,provider}.ts`, `src/providers/local_native/{check,config}.ts`, `src/lib/plan/read.ts` (`checkStagesOf` / new `legStagesOf`), `src/lib/lineup/localStages.ts` and `src/lib/lineup/useStagesToNative.ts` (the models page's "In use" marker follows the same per-leg stages), `src/stores/providerStore.ts` readiness input, `src/lib/session/appShape.ts` `ensureReadyFromStores`.

**Interfaces:**
- `leaseRequest(shape, s, participantSpeech)`: `bothSplit = both && (asksTranscriptionAlone(shape) || sidesDiffer(shape) || !sonioxSharedBoth(faceToFace, s))`; `textOnly = !speech || !legs.includes('speaker') || textOnly_setting || !legTranslates(shape, 'speaker')`; `participantSpeaks = speech && legs.includes('participant') && participantSpeech && legTranslates(shape, 'participant')`. `voiceOnlyRequest`: speaker speaks only when speaker translates; participant speaks only when participant translates. `asksSpeech`: serves speech on any leg whose side translates; `asksTranscriptionAlone`/`asksVoiceAlone` unchanged in meaning (plan-level).
- `kizunaBudget` floor prices the same roles from the same per-side facts (both split, textOnly, participant speaks) via `requestedRoles`.
- Readiness request gains `legStages?: Partial<Record<LegName, readonly RunStage[]>>` (the stages each leg's plan uses this provider for); `stages` stays the union. `localInference/check.ts` and `local_native/check.ts`: insist on translation model for the direction of every leg that translates (instead of "my direction in Both"); an off leg's stages contain no `translation`/`speech`, so it asks no model.

- [ ] **Step 1: Failing tests** in `leaseRequest.test.ts` / `kizunaBudget.test.ts`: mixed speaker-off Both request `{ mode: 'both', textOnly: true, bothSplit: true }` (and with participantSpeech flag on: `participantSpeaks: true` only when participant translates); mixed participant-off request has `textOnly` from setting, `bothSplit: true`, `participantSpeaks` absent/false; `requestedRoles` and the floor agree for each; voice-only request speakers per side.
- [ ] **Step 2: Failing readiness tests** in local provider tests: mixed with speaker off → the other direction's translation model is required; off leg contributes no model; both on unchanged.
- [ ] **Step 3: Implement** lease request, floor, adapter split, and readiness per-leg stages.
- [ ] **Step 4: Run** `npx vitest run src/providers src/stores/providerStore.test.ts src/lib/session` → PASS.
- [ ] **Step 5: Commit** `feat(session): hosted request, floor and readiness per side`.

---

### Task 6: Record, export, analytics

**Files:**
- Modify: `src/lib/session/conversationSet.ts` (`ConversationInfo.transcribedOnlySides?: LegName[]`; `transcribedOnly(info, leg?)`), `src/lib/session/run.ts` (`host.conversations(...)` info gains the field when a leg is off), `src/lib/analytics` event type + run-start event, `src/lib/history/types.ts` (`HistoryServices.transcribedOnlySides?`), electron history bridge (`electron/history-store.js` round-trip), `src/lib/export/exporter.ts` (+ meta type), `src/components/History/RecordExportMenu.tsx:81`.

**Interfaces:**
- `transcribedOnly(info, leg?)`: null → false; `info.stages.translation === null` → true; no `leg` → false; else `info.transcribedOnlySides?.includes(leg) === true`.
- `HistoryServices` / `ConversationInfo` optional `transcribedOnlySides?: LegName[]` (written only when non-empty); old records lack it and read as before; old apps ignore unknown fields.
- Export: `stagesOf` unchanged (`severalHosts` check); pass `transcribedOnlySides` through transcript meta when present; rebuilt export info keeps it.
- Analytics: run-start event gains optional `transcribed_only_sides?: ('speaker' | 'participant')[]` (add to event type while keeping independent per stage); sent when a side is off.

- [ ] **Step 1: Failing tests**: `conversationSet.test.ts` per-side matrix; writer/bridge round-trip in electron history tests; exporter test for mixed info; analytics test start payload.
- [ ] **Step 2: Implement**; rebuild path in `RecordExportMenu.tsx` carries `info.stages` and `transcribedOnlySides` from the record.
- [ ] **Step 3: Run** `npx vitest run src/lib/session src/lib/history src/lib/export src/components/History` plus `npm run test:electron` if present → PASS.
- [ ] **Step 4: Commit** `feat(history): record which sides were transcribed only`.

---

### Task 7: Views per side (main window, subtitle, Focus)

**Files:**
- Modify: `src/lib/session/conversationSet.ts` readers: `src/components/MainPanel/MainPanel.tsx` (184-188, 233-234, 441), `src/components/MainPanel/PanelToolbar.tsx` (64-65), `src/lib/subtitle/appSession.ts` (61), `src/components/SubtitleView.tsx` (101-111), `src/lib/view/filter.ts` (41-43), `src/lib/view/focus.ts` (162) (+ tests in `src/lib/view`, `src/lib/subtitle`, `src/components/MainPanel`).

**Interfaces:**
- Per-leg views call `transcribedOnly(info, leg)`; the toolbar's hide-the-translation-options choice uses `transcribedOnly(info)` without leg (= both sides transcribed only), so a mixed run keeps the display choices for the translating side.
- The fact comes from `ConversationSet.info` (last run), never from current switches.

- [ ] **Step 1: Failing tests**: mixed info shows the off side's original under translation-only view and keeps translations for the on side in main window, subtitle, Focus; after switches change the last run's view stays; toolbar options stay available in mixed.
- [ ] **Step 2: Implement**; single-source helper usages.
- [ ] **Step 3: Run** `npx vitest run src/lib/view src/lib/subtitle src/components/MainPanel src/components` (targeted) → PASS.
- [ ] **Step 4: Commit** `feat(view): show each side per its own translation state`.

---

### Task 8: Settings UI — switches, drawing, cards, sentence

**Files:**
- Modify: `src/components/SettingsPage/sessionSwitches.ts` (+ tests), `src/components/Settings/sections/SoundFlow.tsx`, `src/components/SettingsPage/SessionFlow.tsx`, `src/components/SettingsPage/SessionSwitchList.tsx`, `src/components/SettingsPage/LineUpCategory.tsx` (+ `LineUpCategory.transcriptionOnly.test.tsx`), `src/components/SettingsPage/SessionSentence.tsx`, `src/components/providers/LanguagePairSection.tsx`, `src/components/providers/ProviderLanguages.tsx`, `src/components/SettingsPage/SessionAudioCategory.tsx`, `AudioModeSoundFlow.test.tsx`, `SessionFlow.test.tsx`.

**Interfaces / decisions:**
- `sessionSwitches.ts`: `translate` becomes per side: `translateSpeaker` / `translateParticipant` (state via `useTranslateSide`), each with its own dim {!legRuns ? notInMode : null}, its own lock reason (locked; faceToFaceAsked; no transcriber; transcriber not `transcribesAlone`), flip `setSideTranslate(side, !on)`. Hints: `settingsPage.audio.flow.translateHint` stays "Off = transcribe only". Dim reason text `audioPanel.onlyTranscribes` becomes "This side only transcribes." (key name kept, value changed in every locale). `otherHears`/`meToo`/`passthrough`/`iHear` use that side's translate flag; `passthrough` is *not* dimmed by speaker-off (spec §6.7): dim only `!myLegRuns ? notInMode : !otherOn ? needsOtherHears` when speaker on, and never by speaker off.
- `SoundFlow.tsx`: draw each row's Translate switch from that side's flag and that side's plan (`legPlans`/`translateSides`): two independent focusable switches, hover state per side (`translateHover` → `{ speaker, participant }`), tip on/off per spec §6.1. Drawing boxes: `SessionFlow` draws each row from its side's plan units so mixed rows read "Transcribe + translate · Soniox" vs "Transcribe · Soniox"; off row draws no speech/playback; with speaker off and Passthrough on draw mic → virtual mic.
- `SessionSwitchList.tsx`: drop "Both sides" group; first item of each side's group is its Translate switch; groups titled "What I say" / "What the other side says".
- `LineUpCategory.tsx`: translation/speech cards "Not used this time" only when no running side translates; when one translates add "Used only for what I say this time." / "Used only for what the other side says this time."; transcription card restricts to transcribe-alone services when any running side is off; keep `lineup_not_transcribing_alone` refusal display.
- `SessionSentence.tsx`/`LanguagePairSection.tsx`: per-side sentence parts; off side says only who speaks what; target-language select stays while the other side's language is needed (always in Both).
- `SessionAudioCategory.tsx`: speech rows per the side rule in spec §6.3.

- [ ] **Step 1: Failing switch-matrix tests** in `sessionSwitches.test.ts` (mode × each side on/off × faceToFace × transcriber with/without alone unit × locked): each switch only its side; dims/locks as above; Passthrough never dimmed by speaker off.
- [ ] **Step 2: Implement** sessionSwitches first, run its tests.
- [ ] **Step 3: Failing component tests** for SoundFlow (two focusable switches, hover per side, tips, mixed boxes), switch list groups, LineUpCategory "used only for" line and service restriction, Sentence parts; implement each; run tests.
- [ ] **Step 4: i18n**: add/update keys in every locale JSON: new `translateTipOn`/`translateTipOff`, `onlyTranscribes` value "This side only transcribes.", group labels "What I say"/"What the other side says", `usedOnlyForMe`/`usedOnlyForThem`; remove the old "both rows change together" text. Verify no locale misses a key (existing i18n test).
- [ ] **Step 5: Run** `npx vitest run src/components/SettingsPage src/components/Settings src/components/providers` → PASS.
- [ ] **Step 6: Commit** `feat(settings): independent Translate switch per side`.

---

### Task 9: Integration and final verification

- [ ] **Step 1: Full spec §9 matrix** — add the missing integration tests: four Both combinations × Me/Other; mixed runs with Kizuna AI (Soniox), own-key Soniox, Local Inference, Local Native; hosted request/floor; gate D20; face-to-face with a side off; history/export round-trip; past mixed run view.
- [ ] **Step 2: Run** `npx tsc --noEmit`, `npx vitest run` (full suite), `npm run build` → all pass; record counts.
- [ ] **Step 3: Commit** `test: per-side Translate matrix`.
- [ ] **Step 4: Report** to owner in `#sokuji:e33ba739` thread with results; ask for PR (not yet).
