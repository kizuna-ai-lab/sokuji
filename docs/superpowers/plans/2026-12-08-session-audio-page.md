# Session and audio page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One settings category, "Session and audio", replacing "Languages and line-up" and "Audio": mode, sentence and the sound drawing on top, "Line-up" and "Audio" tabs below; the drawing built from the plan with colour scheme C and every session switch on its lines (a switch list where it does not fit); the whole-system-capture conflict fixed in place; transcription only; and the provider-list rule.

**Architecture:** The engine change comes first: a plan may hold only a transcription unit (`byStage.translation` and `byStage.speech` become optional), driven by a `transcriptionOnly` flag stored on the line-up. Then the provider lists, then the page merge (one category id `lineup`, a tab per old category, targets that name their tab), then the drawing, one shared rule per switch (used by the old rows and the drawing alike), the switches on the drawing and the switch list, the conflict button and the source-list refresh, and last the transcription-only UI that ties the flag to the page.

**Tech Stack:** React 19 + TypeScript, zustand stores, SCSS with theme tokens, i18next (30 locales), vitest + Testing Library, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-08-session-audio-page-design.md` (code references at `a8720524d`).

## Global Constraints

- Work only in this worktree (`.claude/worktrees/session-audio`, branch `feat/session-audio-page`). Never push. Never use `git stash`.
- Setup once: `ln -s /home/jiangzhuo/Desktop/kizunaai/sokuji/node_modules node_modules` (if a test then fails to resolve a package, run `npm ci` instead).
- Heavy commands run under `nice -n 19`, one at a time. Single test file: `nice -n 19 npx vitest run <path>`. Types: `nice -n 19 npx tsc --noEmit -p tsconfig.json`. Whole suite: `nice -n 19 npx vitest run`.
- Every new or changed user-visible string: en and zh_CN exactly as the spec's §10 table (and §9.3 for KizunaAI); the other 28 locales get a real translation in the same commit (`locales/locales.consistency.test.ts`, `locales.coverage.test.ts` must pass).
- Existing styles stay. The only visual changes: the drawing's colour scheme C and its switches, the switch list, the tabs (the `models-tabs` look), the list footer, the amber mark. Today's switch rows stay as they are (owner, 2026-12-08): they only take their rules from the shared hook.
- Colour scheme C, dark theme: primary `#0fbb8f` (existing token), amber `#C4A46B`, names and line labels `#e0e0e0`, readable reason `#bdbdbd`, off names `$text-muted`, off strokes `$text-disabled`, fills about 10 % (`color-mix(in srgb, <colour> 10%, transparent)`). Light-theme values: the implementer picks them per role and lists them in the final report for the owner.
- Comments follow the repo's habit: say why, cite "(owner, 2026-12-08)" for owner decisions. No artifact links, message ids or agent names anywhere in the repo.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A transcription-only session started with a stored "beside me" face-to-face ask — must be refused with the face-to-face notice, never run as ordinary Both (Task 3 pins the gate, Task 8 the greyed Translate switch, Task 12 the "beside me" choice).
2. An automatic source-list read while the chosen meeting app is silent — the choice must stay the app, during a session too (Task 11).
3. Opening the page from every existing `navigateToSettings` caller that used to land in "Audio" (main-panel hearing button, mode popover, tour, notices) — each must switch to the Audio tab and highlight (Task 6 iterates all targets).
4. A switch flipped in one place while its other place shows something else — during the whole-system conflict, with transcription only on, with push-to-translate, on a side the mode does not use — the drawing, the list and the old row must show the same on/off and the same lock (Task 8's parity matrix; Task 9 renders from it). The empty-list case stays pinned in Task 4.
5. Switching transcription only off after changing the transcriber while it was on — the line-up must compose (or say why on its card), never throw (Task 2, `choose` keeps the flag and today's moves).

---

## Phase 1: transcription only in the engine

### Task 1: A plan may hold only a transcription unit

**Files:**
- Modify: `src/lib/run/types.ts:163-169` (`RunPlanOf`)
- Modify: `src/lib/plan/read.ts` (all readers), `src/lib/plan/compositeLeg.ts:23`, `src/lib/plan/compositeStages.ts:26`, `src/lib/plan/composite.ts:54-69`, `src/lib/plan/checks.ts:59-120`, `src/providers/soniox/leaseRequest.ts:90`, `src/lib/plan/fromStores.ts:122-136`, `src/lib/plan/testing.ts`
- Test: `src/lib/plan/read.test.ts`, `src/lib/plan/composite.test.ts`, `src/lib/plan/fromStores.test.ts`

**Interfaces:**
- Produces:
  - `type StageUnits<P> = Readonly<{ transcription: PlannedUnitOf<P>; translation?: PlannedUnitOf<P>; speech?: PlannedUnitOf<P> }>`; `RunPlanOf<P>.byStage: StageUnits<P>`.
  - `transcribesOnly(plan: RunPlan): boolean` in `read.ts` — true when `byStage.translation === undefined`.
  - `unitFor(plan, 'transcription'): PlannedUnit` and `unitFor(plan, stage: RunStage): PlannedUnit | undefined` (overloads).
  - `noSpeechCapabilities(of: UnitCapabilities): UnitCapabilities` in `read.ts`: `speech: 'never'`, `participantSpeech: false`, no `speedLimit`, no `speaks`, no `translates`; `turns`, `boundaries`, `textInput`, `faceToFace` read through from `of` (getters, since capabilities may be computed when read).
  - `capabilitiesOf(shape, stage)`: for a stage the plan lacks, `noSpeechCapabilities(capabilitiesOf(shape, 'transcription'))`.
  - `useStageUnit('speech')` in a transcription-only plan: the transcription unit's provider, unit and settings with `noSpeechCapabilities(...)`; `useStageUnit('translation')` there: `null`.
  - `transcribingPlan(unit: PlannedUnit): RunPlan` test helper in `testing.ts` → `{ units: [unit], byStage: { transcription: unit } }`.

- [ ] **Step 1: Write the failing tests** (in `read.test.ts`, using the file's fake units)

```ts
describe('a plan that only transcribes', () => {
  it('has no translation or speech unit, and says so', () => {
    const plan = transcribingPlan(trOnly);
    expect(transcribesOnly(plan)).toBe(true);
    expect(unitFor(plan, 'translation')).toBeUndefined();
    expect(unitFor(plan, 'speech')).toBeUndefined();
    expect(stagesOf(plan, trOnly.provider)).toEqual(['transcription']);
    expect(servesSpeech(plan, trOnly.provider)).toBe(false);
    expect(checkStagesOf(plan, trOnly.provider)).toEqual(['transcription']);
  });
  it('never speaks: its speech capabilities are none, the rest the transcriber\'s', () => {
    const caps = capabilitiesOf({ plan: transcribingPlan(trOnly), accounts }, 'speech');
    expect(caps.speech).toBe('never');
    expect(caps.participantSpeech).toBe(false);
    expect(caps.turns).toEqual(capabilitiesOf({ plan: transcribingPlan(trOnly), accounts }, 'transcription').turns);
  });
});
```

Also in `composite.test.ts`: `describePlan(transcribingPlan(trOnly), configs)` names only the transcription model (no throw). In `fromStores.test.ts`: `useStageUnit('speech')` for a transcription-only plan has `capabilities.speech === 'never'`; `useStageUnit('translation')` is `null`.

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/lib/plan/read.test.ts src/lib/plan/composite.test.ts src/lib/plan/fromStores.test.ts`
Expected: FAIL (`transcribingPlan` / `transcribesOnly` / `noSpeechCapabilities` not exported).

- [ ] **Step 3: Change the type and every reader**

Change `RunPlanOf.byStage`, then let `tsc` list every reader; fix each so a missing stage means "not running": `servesSpeech` false, `stagesOf` skips absent stages, `describePlan` skips them, `compositeLeg`/`compositeStages` are never reached for a one-unit plan (`startComposite` already starts a one-unit plan directly, `composite.ts:94-97`) but must type-check, `checks.ts` translation/speech checks return null when their unit is absent, `leaseRequest.ts:90` uses `?.`.

- [ ] **Step 4: Run tests and the type check**

Run: `nice -n 19 npx vitest run src/lib/plan src/lib/session src/providers/soniox && nice -n 19 npx tsc --noEmit -p tsconfig.json`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit** — `feat(plan): a plan may transcribe only, with no translation or speech unit`

### Task 2: The transcription-only flag, the composer and the store

**Files:**
- Modify: `src/lib/lineup/types.ts:25-30` (`LineUp`), `src/lib/plan/types.ts:29-42` (codes), `src/lib/plan/compose.ts:68`, `src/lib/plan/fromStores.ts:60-78` (`storedPlan`), `src/lib/plan/choose.ts:45`, `src/stores/lineUpStore.ts` (interface :43-71, `isStoredLineUp` :77-83, `replace`), notice texts for the two new codes in all 30 `src/locales/*/translation.json` (next to `lineup_incomplete`, en line ~1644) — `noticeText.test.ts` wants a text for every run notice code, so the texts come with the codes
- Create: `src/lib/plan/transcribesAlone.ts`
- Test: `src/lib/plan/compose.test.ts`, `src/lib/plan/choose.test.ts`, `src/lib/plan/transcribesAlone.test.ts`, `src/stores/lineUpStore.test.ts`, `src/lib/plan/fromStores.test.ts`, `src/lib/view/noticeTargets.test.ts`

**Interfaces:**
- Consumes: `StageUnits`, `transcribesOnly` (Task 1).
- Produces:
  - `LineUp.transcriptionOnly?: boolean` (absent = off).
  - Refusal codes `'lineup_not_transcribing_alone'` and `'lineup_face_to_face_transcribing_only'` appended to `PLAN_REFUSAL_CODES`.
  - `compose(lineUp: Pick<LineUp, RunStage | 'transcriptionOnly'>, input)`: with the flag on, only transcription is composed.
  - `transcriptionAloneUnit(p: AnyProvider, settings: unknown): UnitDefinition | undefined` and `transcribesAlone(p: AnyProvider): boolean` (under `p.settings.defaults`) in `transcribesAlone.ts`: a unit whose `occupies(settings, new Set(TR))` is exactly `TR`.
  - `LineUpStore.setTranscriptionOnly(on: boolean): Promise<boolean>` — false and nothing written during a run (`locked`) or while no line-up is shown; otherwise stores the line-up with the flag.
  - `LineUpStore.replace(...)` stores `transcriptionOnly: false`.

- [ ] **Step 1: Write the failing tests**

`transcribesAlone.test.ts`:
```ts
it.each(['soniox', 'kizunaai_soniox', 'local_inference', 'local_native'])('%s transcribes alone', (id) => expect(transcribesAlone(provider(id))).toBe(true));
it.each(['kizunaai_qwen', 'openai', 'gemini', 'qwen_livetranslate', 'palabraai', 'volcengine_ast2'])('%s does not', (id) => expect(transcribesAlone(provider(id))).toBe(false));
```
`compose.test.ts`:
```ts
it('with transcription only, composes the transcriber alone and ignores the other stages', () => {
  const plan = compose({ transcription: 'soniox', translation: 'bing', speech: 'edge', transcriptionOnly: true }, input());
  expect(isRefusal(plan)).toBe(false);
  expect((plan as RunPlan).units).toHaveLength(1);
  expect(transcribesOnly(plan as RunPlan)).toBe(true);
});
it('with transcription only, a translation or speech left out is no refusal', () => {
  expect(isRefusal(compose({ transcription: 'soniox', translation: null, speech: null, transcriptionOnly: true }, input()))).toBe(false);
});
it('with transcription only, a transcriber that cannot transcribe alone is refused', () => {
  expect(compose({ transcription: 'openai', translation: 'openai', speech: 'openai', transcriptionOnly: true }, input()))
    .toEqual({ refused: 'lineup_not_transcribing_alone', stage: 'transcription', provider: 'openai' });
});
```
`choose.test.ts`: choosing a transcriber on a line-up with `transcriptionOnly: true` returns a line-up that still has `transcriptionOnly: true`, and moves a bound translation exactly as it does without the flag (leaving `kizunaai_soniox` for `local_inference` gives the same `translation` with and without the flag).
`lineUpStore.test.ts`: `setTranscriptionOnly(true)` stores `{ version: 2, stages: { …, transcriptionOnly: true } }`; refused (returns false, nothing written) while `locked`; a stored line-up without the field loads with it off; `replace(...)` stores it off.
`fromStores.test.ts`: a stored transcription-only line-up whose translation names a provider not offered here is still ready (only the transcriber's entry is awaited).

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/lib/plan/compose.test.ts src/lib/plan/choose.test.ts src/lib/plan/transcribesAlone.test.ts src/stores/lineUpStore.test.ts src/lib/plan/fromStores.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`compose`: when `lineUp.transcriptionOnly`, return before today's loop: transcription option missing → `lineup_incomplete`; host not offered → `lineup_not_offered`; `transcriptionAloneUnit(host, settings)` missing → `lineup_not_transcribing_alone`; else `{ units: [u], byStage: { transcription: u } }`. `storedPlan`: the stages it waits on are `['transcription']` when the flag is on. `choose`: carry the flag through unchanged. Store: `isStoredLineUp` accepts an optional boolean `transcriptionOnly`. Notices (en / zh_CN exactly; other locales translated):
- `lineup_not_transcribing_alone`: "Translate is off (transcribe only), and {{provider}} cannot transcribe on its own. Choose another service for transcription, or turn Translate back on." / 「「翻译」已关掉（只转写），{{provider}} 不能单独转写。请为转写另选一个服务，或重新打开「翻译」。」
- `lineup_face_to_face_transcribing_only`: "Transcribe only is not available face to face. Turn Translate back on, or have the other side join from a meeting." / 「面对面时不能只转写。请重新打开「翻译」，或把对方改为在会议里。」
Both lead to the `lineup` target (`lib/view/noticeTargets.ts` already sends every `lineup_*` code there; add them to its test).

- [ ] **Step 4: Run them to see them pass, plus the plan and store suites**

Run: `nice -n 19 npx vitest run src/lib/plan src/stores/lineUpStore.test.ts && nice -n 19 npx tsc --noEmit -p tsconfig.json`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(lineup): a transcription-only switch on the line-up, composed as the transcriber alone`

### Task 3: The session runs a transcription-only plan

**Files:**
- Modify: `src/lib/session/shape.ts:114-149` (`planLanguages`), `src/lib/plan/checks.ts:96-130, 153+` (face-to-face, notices), `src/lib/lineup/types.ts:11` (`StageIds`), `src/lib/lineup/catalog.ts:81, 109-115`, `src/lib/history/services.ts:10`, `src/lib/export/exporter.ts:89`
- Test: `src/lib/session/shape.test.ts`, `src/lib/plan/checks.test.ts`, `src/lib/lineup/catalog.test.ts` (or the file holding `stageIdsFor` tests), `src/providers/soniox/transcriptionAlone.run.test.ts`

**Interfaces:**
- Consumes: Task 1 readers, Task 2 codes (with their notice texts) and flag.
- Produces:
  - `StageIds = Readonly<{ transcription: string; translation: string | null; speech: string | null }>` — null: no unit ran that stage.
  - `stageIdsFor(lineUp, stored, providerId)`: for a stored transcription-only line-up `{ transcription, translation: null, speech: null }`.
  - `checkPlan` gives `{ refused: 'lineup_face_to_face_transcribing_only', stage: 'transcription' }` when `transcribesOnly(plan) && context.faceToFaceAsked`.

- [ ] **Step 1: Write the failing tests**

```ts
// shape.test.ts
it('a transcription-only plan offers the transcriber\'s languages on both sides, with no translation targets', () => {
  const { languages } = planLanguages({ plan: transcribingPlan(sonioxAlone), accounts });
  const sources = languages.sources(settings, undefined).map((o) => o.value);
  expect(languages.targets('ja', settings, undefined).map((o) => o.value)).toEqual(sources.filter((v) => v !== AUTO && v !== 'ja'));
});
it('neither leg speaks in a transcription-only plan, whatever textOnly and the participant switch say', () => {
  // contextsFor(...) with textOnly false and participantSpeech true → both legs' speech is off
});
// checks.test.ts
it('refuses face to face with transcription only, naming the reason', () => {
  expect(checkPlan(transcribingPlan(sonioxAlone), { ...context, faceToFaceAsked: true })).toEqual({ refused: 'lineup_face_to_face_transcribing_only', stage: 'transcription' });
});
it('a transcription-only plan is not refused for languages no voice speaks or pairs nobody translates', () => {
  expect(checkPlan(transcribingPlan(sonioxAlone), { ...context, pair: { source: 'ja', target: 'xx' } })).toBeNull();
});
// stageIdsFor
expect(stageIdsFor({ transcription: 'soniox', translation: 'bing', speech: 'edge', transcriptionOnly: true }, true, 'soniox'))
  .toEqual({ transcription: 'soniox', translation: null, speech: null });
```
`exporter.test.ts`: a record whose stages are `{ transcription: 'soniox', translation: null, speech: null }` exports with only the transcriber named and "(no translation)" rows; `recordStages` of such a record returns it unchanged.
`transcriptionAlone.run.test.ts`: replace the stale header comment ("no line-up reaches this unit yet") and add: a session of `compose({ transcription: 'kizunaai_soniox', …, transcriptionOnly: true })` through the runner sends today's text-only lease request and starts one unit; with the `fake_transcriber` a transcription-only run emits source segments and no translation.

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/lib/session/shape.test.ts src/lib/plan/checks.test.ts src/providers/soniox/transcriptionAlone.run.test.ts src/lib/lineup`
Expected: FAIL.

- [ ] **Step 3: Implement**

`planLanguages`: for `transcribesOnly(plan)`, `sources` = the transcriber's; `targets(source)` = the transcriber's sources without `AUTO` and without `source`; `reverse` as today. D20 stays (`shape.ts:264-280` unchanged). The two notices' texts came with their codes in Task 2.

- [ ] **Step 4: Run the session, plan, history and export suites**

Run: `nice -n 19 npx vitest run src/lib src/providers/soniox && nice -n 19 npx tsc --noEmit -p tsconfig.json`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(session): run a transcription-only plan: languages, gate, notices, recorded stages`

## Phase 2: provider lists

### Task 4: Lists offer what can be used

**Files:**
- Modify: `src/components/SettingsPage/LineUpCategory.tsx:113-123, 199-202, 225-304, 694-705` (`credentialsMissing`, loads, `optionsFor`, `notesOptions`, the selects), `src/components/providers/ProviderOption.tsx:34-94` (note + description for managed), locales (`providers.kizunaai_soniox.description`, `providers.kizunaai_qwen.description`, new `providers.oneStop`, new `settingsPage.lineup.moreAfterSetup`)
- Test: `src/components/SettingsPage/LineUpCategory.test.tsx`, `LineUpCategory.session.test.tsx`, `src/components/providers/ProviderOption.test.tsx`, `e2e/specs/lineup-not-set-up.spec.ts`

**Interfaces:**
- Produces: `listedFor(p: AnyProvider, opts: { signedIn: boolean; loaded: boolean; current: boolean }): boolean` (exported from a new `src/components/SettingsPage/listedFor.ts` for unit tests): managed → true; `current` → true; own-key not `loaded` → false; `credentialsMissing` `'key'` or `'address'` → false; else true.

- [ ] **Step 1: Rewrite the tests that pinned the 2026-11-22 rule, and add the new ones**

In `LineUpCategory.test.tsx` change :249, :274, :823, :894, :908 and the notes tests :1523, :1592, :1601, :1716, :1800 to the new rule (a keyless own-key service and an address-less compatible service are absent; replace the cited comment with "(owner, 2026-12-08)"). New tests:
```ts
it('lists KizunaAI first on every stage, signed out too, with its one-stop note', ...)        // options('Transcription')[0] matches /KizunaAI/ and /One-stop · no key/
it('keeps a current choice whose key was removed, with its note', ...)                        // option('Transcription','soniox') matches /needs a key/
it('keeps a provider chosen on another stage on this stage too', ...)                          // Soniox current on transcription, keyless → listed under Translation
it('ends a list that left something out with where the rest come from, not selectable', ...)   // last entry text 'Other services appear here once set up in Accounts and keys.' and disabled
it('has no such line when nothing was left out', ...)
it('never offers a keyed provider and then withdraws it while entries load', ...)              // before load: absent; after load: present; never present→absent
it('offers This device, This device (Native), Bing and Edge with no key', ...)
```
`LineUpCategory.session.test.tsx` :116 and :152 keep passing unchanged. `ProviderOption.test.tsx`: a managed option shows the note `One-stop · no key` on the name line and the §9.3 description. e2e `lineup-not-set-up.spec.ts`: replace with "a service with no key is not offered, and the list says where the others come from" (assert `gemini_text` absent and the footer text present).

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/SettingsPage/LineUpCategory.test.tsx src/components/SettingsPage/LineUpCategory.session.test.tsx src/components/providers/ProviderOption.test.tsx`
Expected: FAIL on the new tests and the rewritten ones.

- [ ] **Step 3: Implement**

`optionsFor` and `notesOptions` filter with `listedFor` (current = the id is any run stage's choice, or the notes choice for the notes list). The footer is the last `<option disabled value="">` with class `provider-select__more` (muted, styled as a footer where the select draws rich options); it is rendered only when the filter dropped something. Copy from spec §9.3 and §10 (en/zh_CN; other locales translated):
- `settingsPage.lineup.moreAfterSetup`: "Other services appear here once set up in Accounts and keys." / 「其他服务在「账号与密钥」设好后会出现在这里。」
- `providers.oneStop` (the note on KizunaAI's name line, beside "Powered by …"): "One-stop · no key" / 「一站式 · 不用 key」
- `providers.kizunaai_soniox.description`: "60 languages, 3,600 pairs · clone your own voice · detects the language I speak (while only my side is translated) · no models to run on this computer" / 「60 种语言，3,600 个语言对 · 可克隆你自己的声音 · 自动识别我说的语言（只翻译我这一边时）· 无需在本机运行模型」
- `providers.kizunaai_qwen.description`: "60 languages (29 spoken) · share your screen for accurate names and terms · voice cloning · no models to run on this computer" / 「60 种语言（29 种可配音）· 共享画面，人名和术语更准 · 声音复刻 · 无需在本机运行模型」

- [ ] **Step 4: Run them to see them pass**

Run: `nice -n 19 npx vitest run src/components/SettingsPage src/components/providers`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(lineup): list only services that can be used, KizunaAI first (owner, 2026-12-08)`

## Phase 3: one page

### Task 5: One category, targets that name their tab

**Files:**
- Modify: `src/components/SettingsPage/categories.ts:9, 34-48, 53-140`, `src/components/SettingsPage/SettingsPage.tsx:35-57`, all 30 locales (`settingsPage.categories.lineup`, `settingsPage.words.lineup`, remove `settingsPage.categories.audio` / `words.audio` only if no test or code reads them, and the 10 strings per locale that name "Languages and line-up")
- Test: `src/components/SettingsPage/categories.test.ts`, `SettingsPage.words.test.tsx`, `src/components/Tour/steps.settingsPage.test.ts`, `src/locales/lineupMovedCopy.test.ts` (add a check)

**Interfaces:**
- Produces:
  - `CategoryId` without `'audio'`; the category `lineup` keeps its id, `group: 'session'`, `lockedInSession: 'partly'`, `words` = the union of both lists.
  - `export type SessionTab = 'lineup' | 'audio'`.
  - `targetToCategory(target): { category: CategoryId; anchor: string | null; tab?: SessionTab; fallback?: string }` — `fallback`: the anchor to use when `anchor`'s element is not on the page (`participant-source` → `participant`: no picker in the extension or with no sources).
  - New targets: `participant-source` (anchor `participant-source`, tab `audio`), `speech-playback` (`speech-playback`, `audio`), `lineup-translation`, `lineup-speech`, `lineup-notes` (tab `lineup`). Every former `audio` target → `{ category: 'lineup', tab: 'audio' }`; every former `lineup` target → `tab: 'lineup'` except `languages` (no tab).

- [ ] **Step 1: Write the failing tests**

```ts
it('has one category for the session and its audio, and none called audio', () => {
  expect(CATEGORIES.map((c) => c.id)).not.toContain('audio');
  expect(CATEGORIES[0]).toMatchObject({ id: 'lineup', group: 'session', lockedInSession: 'partly' });
});
it.each(['microphone', 'speech', 'participant', 'system-audio', 'speech-other-hears', 'speech-me-too', 'speech-passthrough', 'speech-i-hear', 'participant-source', 'speech-playback'])('%s opens the Audio tab', (t) => expect(targetToCategory(t)).toMatchObject({ category: 'lineup', tab: 'audio' }));
it.each(['lineup', 'provider-options', 'turn-detection', 'lineup-transcription', 'lineup-translation', 'lineup-speech', 'lineup-notes', 'local-voices'])('%s opens the Line-up tab', (t) => expect(targetToCategory(t)).toMatchObject({ category: 'lineup', tab: 'lineup' }));
it('the languages are on top, in no tab', () => expect(targetToCategory('languages').tab).toBeUndefined());
// words: filterCategories('microphone') and filterCategories('transcription') both find 'lineup'; so do the zh words 麦克风 and 转写
// lineupMovedCopy.test.ts: no locale still names the old category (en 'Languages and line-up', zh_CN '语言与会话组成')
```

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/SettingsPage/categories.test.ts src/components/SettingsPage/SettingsPage.words.test.tsx src/locales/lineupMovedCopy.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** — table and copy changes; `SettingsPage.tsx` drops the `audio` body, title and intro (the intro text moves to the Audio tab in Task 6); `ANCHOR_CATEGORY` maps the three audio anchors to `lineup`. Category title: en "Session and audio", zh_CN 「会话与音频」; the 10 strings say the new name in every locale.

- [ ] **Step 4: Run the settings, tour and locale suites**

Run: `nice -n 19 npx vitest run src/components/SettingsPage src/components/Tour src/locales src/lib/view`
Expected: PASS except tests that render the old `audio` body (fixed in Task 6); list them in the commit message if any remain red, and fix them in Task 6.

- [ ] **Step 5: Commit** — `feat(settings): one category for the session and its audio; targets name their tab`

### Task 6: The page with its tabs

**Files:**
- Create: `src/components/SettingsPage/SessionAudioCategory.tsx`, `src/components/SettingsPage/SessionTabs.tsx`, `src/components/SettingsPage/SessionSentence.tsx`
- Modify: `src/components/SettingsPage/LineUpCategory.tsx:552-600` (sentence moved out; body keeps speech mode, stage cards, notes), `:724` (card ids per stage), `src/components/SettingsPage/DeviceCategories.tsx:41-52` (`AudioCategory` without the mode switch, with the audio intro first), `src/components/Settings/sections/SpeechOutputSection.tsx:196-209, 212` (drawing removed; `id="speech-playback-section"` on the default playback row), `src/components/Settings/sections/SystemAudioSection.tsx:116` (`id="participant-source-section"` on the source row), `src/components/SettingsPage/SettingsPage.tsx:35-44`, `src/components/SettingsPage/SettingsPage.scss` (tab spacing only, reusing `.models-tabs`)
- Test: `src/components/SettingsPage/SessionAudioCategory.test.tsx` (new), `SettingsPage.navigation.test.tsx`, `DeviceCategories.test.tsx`, `DeviceCategories.session.test.tsx`, `AudioModeSwitch.test.tsx`, `LineUpCategory*.test.tsx`, `src/components/Tour/*.test.ts*`, `src/components/MainLayout/MainLayout.historyNoticeToSettings.test.tsx`

**Interfaces:**
- Consumes: `targetToCategory(...).tab`, `SessionTab` (Task 5).
- Produces:
  - `SessionAudioCategory({ locked }: CategoryBodyProps)` — the `lineup` body: `AudioModeSwitch`, `SessionSentence`, a slot for the drawing (Task 7 fills it; Task 9 adds the switch list), `SessionTabs`, then the active tab's panel (`LineUpCategory` or `AudioCategory`).
  - `SessionTabs({ tab, onTab }: { tab: SessionTab; onTab(tab: SessionTab): void })` — `role="tablist"`, `.models-tabs` classes, ids `session-tab-lineup` / `session-tab-audio`, panel id `session-panel`, Left/Right/Home/End as `Settings/shared/TabBar.tsx:23-52`.
  - `SessionSentence({ locked }: { locked: boolean })` — today's `ProviderLanguages` call with its receive choices (moved verbatim from `LineUpCategory.tsx:552-600`).
  - Stage card ids: each card has `id="lineup-<first stage>-section"` and `data-stages="<its stages, space-separated>"`. `SettingsPage`'s anchor lookup (`SettingsPage.tsx:116-121`) tries, in order: `#<anchor>-section`; for `lineup-<stage>`, the card whose `data-stages` lists that stage; the target's `fallback` anchor. Only then does it give up and clear the target.

- [ ] **Step 1: Write the failing tests** (`SessionAudioCategory.test.tsx`, with the stores the line-up tests already set up)

```ts
it('shows the mode once, the sentence, then the Line-up tab', ...)               // one 'Translation mode' group; tab 'Line-up' aria-selected
it('switches tabs by click and by arrow keys', ...)                              // ArrowRight on Line-up → Audio selected and focused
it.each(audioTargets)('navigating to %s shows the Audio tab and highlights its element', ...) // all ten Audio targets of Task 5; element gets class 'highlight'
it.each(lineupTargets)('navigating to %s shows the Line-up tab and highlights its element', ...)
it('a target on top keeps the tab the user chose', ...)                          // user picks Audio, then 'languages' → Audio still selected
it("the tour's microphone, monitor and participant steps find their anchors", ...)
it('participant-source lands on the other side\'s section where there is no source picker', ...)
it('lineup-translation lands on the shared Transcription and Translation card', ...)
it('says "Partly locked during a session" in the sidebar, locks the Line-up tab and the mode, and leaves the Audio tab as partly locked as before', ...)
```
Update `SettingsPage.navigation.test.tsx` and the device-category tests for the new structure (no mode switch in `AudioCategory`; intro line first).

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/SettingsPage/SessionAudioCategory.test.tsx src/components/SettingsPage/SettingsPage.navigation.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** — tab state `useState<SessionTab>(() => targetToCategory(navTarget ?? '').tab ?? 'lineup')` plus an effect on `useSettingsNavigationTarget()` that sets the target's tab when it names one (as `ModelsPage.tsx:122-128`); only the active panel is mounted. Tab names (spec §10): en "Line-up" · "Audio", zh_CN 「会话组成」 · 「音频」 (reuse an existing key whose text is exactly that in every locale, else add `settingsPage.tabs.lineup` / `settingsPage.tabs.audio` with real translations in all 30 locales).

- [ ] **Step 4: Run the settings, tour, main-layout and sections suites**

Run: `nice -n 19 npx vitest run src/components/SettingsPage src/components/Tour src/components/MainLayout src/components/Settings`
Expected: PASS (`AudioModeSoundFlow.test.tsx` may still fail on the drawing's place; it is rewritten in Task 7 — note it in the commit if so).

- [ ] **Step 5: Commit** — `feat(settings): the session and audio page: mode, sentence, then Line-up and Audio tabs`

## Phase 4: the drawing

### Task 7: Boxes from the plan, colour scheme C, every part a way in

**Files:**
- Modify: `src/components/Settings/sections/SoundFlow.tsx` (whole), `src/components/SettingsPage/SettingsPage.scss:1041-1066`, `src/styles/theme.scss` (dark map ~:26-61, light map ~:88-123), `src/styles/_tokens.scss`, locales (`settingsPage.audio.flow.*`)
- Create: `src/components/SettingsPage/SessionFlow.tsx`
- Modify: `src/components/SettingsPage/SessionAudioCategory.tsx` (render `SessionFlow` between the sentence and the tabs)
- Test: `src/components/Settings/sections/SoundFlow.test.tsx`, `src/components/SettingsPage/AudioModeSoundFlow.test.tsx` (renders `SessionAudioCategory` now), `src/components/SettingsPage/SessionFlow.test.tsx` (new)

**Interfaces:**
- Consumes: `usePlan()`, `transcribesOnly` (Task 1); targets (Task 5).
- Produces:
  - `export interface FlowGroup { stages: readonly RunStage[]; service: string | null }` (service = the provider's display name, for the hover tip).
  - `SoundFlowProps` gains: `groups: readonly FlowGroup[]` (stages that run, in order; stages missing from every group are drawn as off single-stage boxes), `micOn: boolean`, `theirInputOn: boolean`, `conflict: 'none' | 'blocked' | 'blocked-wanted'`, `notes?: { on: boolean }` (absent: no notes box).
  - `SoundFlowTarget` gains `'participant-source' | 'speech-playback' | 'lineup-transcription' | 'lineup-translation' | 'lineup-speech' | 'lineup-notes'`.
  - Classes: `.sound-flow__box.is-on | .is-off | .is-warn`; tokens `--sk-flow-label`, `--sk-flow-reason`, `--sk-needs-fixing` (dark `#e0e0e0`, `#bdbdbd`, `#C4A46B`).
  - `SessionFlow()` — computes the props from `usePlan()` (ready: one group per plan unit, service from `providerNameKey`; not ready: one group per stage with `service: null`), `useHearingRows(locked)`, `useAudioStore` (`!isMicMuted`, `!isParticipantMuted`), `useVbCablePresence`, `useAudioContext` passthrough fields, turn mode, `useSettingsStore` `liveNotes || notesAfterSession`, `isElectron()`; returns null in face-to-face; `conflict` from Task 10's rule (pass `'none'` until then).

- [ ] **Step 1: Write the failing tests** (`SoundFlow.test.tsx`)

```ts
it('draws one box per group: Transcribe + translate, then Speech', ...)    // groups [{TR,TL},{SP}] → box names ['Transcribe + translate','Speech'] on each side
it('draws one box for a service that does all three', ...)                 // groups [{TR,TL,SP}] → ['Transcribe + translate + speech']
it('draws Transcribe, Translate and Speech apart', ...)
it('draws the stages no group runs as off boxes, in their place', ...)     // groups [{TR}] → Transcribe is-on; Translate, Speech is-off; order kept
it('keeps the box order when stages merge or split', ...)                  // x of Transcribe box < x of the next box in all three layouts
it('names the service in each box\'s hover tip', ...)                      // <title> contains 'KizunaAI (Soniox)'
it.each([['Transcribe','lineup-transcription'],['Translate','lineup-translation'],['Speech','lineup-speech'],['Notes','lineup-notes'],['Virtual mic → the other side','speech-other-hears'],['My playback device','speech-playback']])('%s goes to %s', ...)
it('a merged box goes to its first stage\'s card', ...)                    // 'Transcribe + translate' → lineup-transcription
it('marks parts on, off and needing a fix with their classes', ...)        // per the on-rules table of spec §6.5
it('draws the notes box only when asked, on while notes are switched on, fed from both transcribe boxes', ...) // two feed lines; each on only while its side is used
it('draws a merged box with a divider per inner stage, each part on or off by itself', ...)
it('draws a side the mode does not use off and dimmed, still clickable', ...)
```
`SessionFlow.test.tsx`: Soniox on all three → two groups; KizunaAI Qwen → one; a transcription-only line-up → `[ {stages:['transcription']} ]`; a refused line-up → three single groups; nothing rendered face to face. `AudioModeSoundFlow.test.tsx`: same assertions as today against `SessionAudioCategory`, plus the compiled SCSS has `.sound-flow__box.is-off rect { stroke-dasharray }` and a fill on `.is-on rect`.

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/Settings/sections/SoundFlow.test.tsx src/components/SettingsPage/SessionFlow.test.tsx src/components/SettingsPage/AudioModeSoundFlow.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** — the 720 × 206 layout of spec §6.6 (rows at y 34 and 164; transcribe 128–188, translate 238–298, speech 348–416, gaps of 50 left for Task 9's switches at x 213 and 323; a merged box spans 128–298 or 128–416 with dashed dividers at 213 / 323, each stage's part drawn on or off by itself; output line 416–560; output boxes 560–714; passthrough at y 14; "I hear it too" from x 474 via y 116 to x 640; notes box x 128–298, y 102–130, with feed lines at x 158 from both transcribe boxes, on while notes are on and that side is used). CSS `max-width` of the svg 660 → 720. Box text: names `--sk-flow-label`, off `$text-muted`; the "not in effect yet" label `--sk-flow-reason`. Hover/focus keep `SettingsPage.scss:1053-1063`. The passthrough line keeps today's rule (lit only while the other side hears the translation, `SoundFlow.tsx:129`), so it is off with transcription only. Labels: en "Transcribe", "Transcribe + translate", "Transcribe + translate + speech", "Notes"; zh_CN 「转写」「转写＋翻译」「转写＋翻译＋生成语音」「纪要」; "Speech" keeps `settingsPage.audio.flow.speech`.

- [ ] **Step 4: Run the sections and settings suites**

Run: `nice -n 19 npx vitest run src/components/Settings src/components/SettingsPage`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(settings): the sound drawing follows the plan, in colour scheme C, every part a way in (owner, 2026-12-08)`

### Task 8: One rule per switch, shared with today's controls

**Files:**
- Create: `src/components/SettingsPage/sessionSwitches.ts` (`useSessionSwitches`), `src/components/History/useNotesSwitches.tsx`
- Modify: `src/stores/lineUpStore.ts` (`useTranscriptionOnly`), `src/components/Settings/sections/SpeechOutputSection.tsx:233-336` (the four rows take `checked`, `disabled`, `greyed` and `title` from the hook), `src/components/SettingsPage/HistoryCategory.tsx:44-76, 130-136` (uses `useNotesSwitches`), `src/components/SettingsPage/SessionSentence.tsx` (the receive choices' `hears` and `blocked` from the hook), locales (spec §10: the two Translate greyed texts and "This session only transcribes.")
- Test: `src/components/SettingsPage/sessionSwitches.test.tsx` (new); the existing `SpeechOutputSection*.test.tsx`, `HistoryCategory*.test.tsx` and sentence tests stay green unchanged

**Interfaces:**
- Consumes: `setTranscriptionOnly`, `transcribesAlone` (Task 2); `useHearingRows`.
- Produces:
  - `useTranscriptionOnly(): boolean` in `src/stores/lineUpStore.ts` (`lineUp?.transcriptionOnly === true`) — made here, used by Tasks 9, 12 and 13.
  - `export type SwitchId = 'translate' | 'otherHears' | 'iHear' | 'meToo' | 'passthrough' | 'liveNotes' | 'notesAfter'`.
  - `export interface SessionSwitch { id: SwitchId; on: boolean; disabled: boolean; dim: boolean; reason: string | null; flip(): void }`.
  - `useSessionSwitches(locked: boolean): { switches: Partial<Record<SwitchId, SessionSwitch>>; consent: ReactNode | null }` — a switch is absent where its row is not offered (notes outside Electron; `meToo` and `passthrough` face to face; `passthrough` without a virtual microphone).
  - `useNotesSwitches(): { after: { on: boolean; flip(): void }; live: { on: boolean; flip(): void }; consent: ReactNode | null }` — moved verbatim from `HistoryCategory` (first time on → `NotesConsent`; `setNotesSwitch(which, on, 'settings')`).
  - The rules are today's, moved, not rewritten: `otherHears` = the row at `SpeechOutputSection.tsx:233-257` (`on: otherOn`, `disabled: isSessionActive || speech !== 'optional'`, dim and reason from its `greyed`); `iHear` = the row at :309-326 (`on: themOn`, `disabled: themLocked || recaptured || !participantOffered || speech !== 'optional'`); `meToo` :259-271; `passthrough` :273-305; `translate`: `on: !transcriptionOnly`, `disabled: locked || (on && (faceToFaceAsked || !transcribesAlone(current transcriber)))` with `faceToFaceAsked = mode === 'both' && otherSide === 'beside'`, reason the matching §10 text (session: `audioPanel.rowLockedByRun`); notes: never disabled (History stays open in a session). With transcription only on, `otherHears`, `iHear`, `meToo` and `passthrough` are `dim` with "This session only transcribes.".

- [ ] **Step 1: Write the failing tests** (`sessionSwitches.test.tsx`)

```ts
it.each(STATES)('%s: every switch matches its row', ...)
// STATES: idle Both; session running; transcription only; whole-system capture with hear stored; a service that
// always speaks; one that never speaks; push-to-translate; mode Me (their side unused); face to face.
// For each: render the hook and SpeechOutputSection with the same stores; for otherHears, iHear, meToo, passthrough
// assert switch.on === row aria-checked and switch.disabled === row disabled.
it('translate cannot be turned off face to face, saying why', ...)            // mode both + beside → disabled, reason = the §10 face-to-face text
it('translate cannot be turned off with a transcriber that cannot transcribe alone', ...) // kizunaai_qwen → disabled, §10 transcriber text
it('translate can always be turned back on outside a session', ...)            // transcriptionOnly true + kizunaai_qwen stored → disabled false
it('translate flips the stored line-up flag', ...)                             // flip() → lineUp.transcriptionOnly true
it('turning a notes switch on the first time asks first, then turns on', ...)   // flip() → consent rendered; accept → settings liveNotes true
it('leaves out what is not offered', ...)                                      // web build: no liveNotes/notesAfter; face to face: no meToo/passthrough
it('with transcription only on, the Audio tab\'s three speech rows are greyed with "This session only transcribes."', ...) // SpeechOutputSection: otherHears, meToo, iHear rows
```

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/SettingsPage/sessionSwitches.test.tsx`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement** — move the row expressions into the hook; the rows and History read from it; no behaviour change in the rows.

Copy (spec §10; en / zh_CN exactly, other locales translated):
- Translate greyed, face to face: "Not available face to face: no service that transcribes alone supports it yet." / 「面对面时不能用：能单独转写的服务现在都不支持面对面。」
- Translate greyed, transcriber: "This service translates as soon as it connects, so it cannot transcribe only. Choose a transcriber that can." / 「这个服务一连上就翻译，不能只转写。要只转写，先把转写换成能单独转写的服务。」
- Speech rows with transcription only: "This session only transcribes." / 「这次只转写。」

- [ ] **Step 4: Run the sections, settings and history suites**

Run: `nice -n 19 npx vitest run src/components/Settings src/components/SettingsPage src/components/History src/components/providers`
Expected: PASS, with the existing row and History tests unchanged.

- [ ] **Step 5: Commit** — `refactor(settings): one rule per session switch, shared by every place that shows it (owner, 2026-12-08)`

### Task 9: The switches on the drawing, and the switch list where it does not fit

**Files:**
- Create: `src/components/Settings/sections/FlowSwitch.tsx`, `src/components/SettingsPage/SessionSwitchList.tsx`, `src/components/SettingsPage/useFlowFits.ts`
- Modify: `src/components/Settings/sections/SoundFlow.tsx` (switches on the lines), `src/components/SettingsPage/SessionFlow.tsx` (passes the switches; picks the drawing or the list), `src/components/SettingsPage/SettingsPage.scss` (the switch and list styles; remove `.settings-page--narrow .sound-flow { display: none; }`), locales (§10: switch names, notes "Live" / "After", list groups and hint, Translate tips)
- Test: `src/components/Settings/sections/SoundFlow.test.tsx`, `src/components/SettingsPage/SessionSwitchList.test.tsx` (new), `src/components/SettingsPage/SessionFlow.test.tsx`

**Interfaces:**
- Consumes: `useSessionSwitches` (Task 8); the layout of Task 7.
- Produces:
  - `SoundFlowProps.switches?: Partial<Record<SwitchId, SessionSwitch>>` (absent: a drawing with no switches, as in tests of Task 7).
  - `FlowSwitch({ sw, x, y, focusable, label }: { sw: SessionSwitch; x: number; y: number; focusable: boolean; label: string })` — an svg `<g role="switch" aria-checked tabIndex>`; pill 26 × 14 at (x, y); `is-on | is-off`, `is-dim`, `is-locked` (with a lock glyph); `<title>` = the reason when locked, else the tip; `aria-describedby` to the reason; Space/Enter and click call `sw.flip()` unless disabled; the event never reaches the box's navigation.
  - `useFlowFits(ref: RefObject<HTMLElement | null>): boolean` — `!isExtension() && width >= FLOW_MIN` with `export const FLOW_MIN = 640`, measured with a `ResizeObserver` as `useWideForm.ts` does.
  - `SessionSwitchList({ switches, faceToFace }: { switches: Partial<Record<SwitchId, SessionSwitch>>; faceToFace: boolean })` — groups of spec §6.7 with `ToggleSwitch`, disabled and titled from each switch.
  - `SessionFlow` renders the drawing when `useFlowFits` and not face to face, else `SessionSwitchList`; the notes `consent` under either.

- [ ] **Step 1: Write the failing tests**

```ts
// SoundFlow.test.tsx
it.each([['translate',[213,51]],['otherHears',[323,51]],['iHear',[323,181]],['meToo',[574,116]],['passthrough',[260,14]],['liveNotes',[214,116]],['notesAfter',[274,116]]])('draws %s on its line', ...) // switch g translated to those coordinates
it('flips a switch by click, Space and Enter, without navigating', ...)       // onGo not called; flip called once each
it('draws Translate on both rows, one focusable, both following one state', ...) // two pills; one role=switch in the tab order; the mirror aria-hidden
it('puts the switch on the divider inside a merged box', ...)               // groups [{TR,TL},{SP}] → translate pill at x 213 inside the box
it('draws a locked switch dimmed with a lock and its reason', ...)          // disabled → is-locked, <title> = reason, aria-disabled
it('draws a kept-but-idle choice dimmed', ...)                              // dim → is-dim
// SessionSwitchList.test.tsx
it('lists the switches in four groups', ...)                                // Both sides: Translate (+ hint); What I say: 3; What the other side says: 1; Notes: 2
it('leaves out I hear it too and Passthrough face to face', ...)
it('flips the same settings as the drawing', ...)
// SessionFlow.test.tsx
it('draws the drawing at 640 px and wider, the list below', ...)            // mock ResizeObserver widths 640 / 639
it('shows the list in the extension and face to face', ...)
it('shows the notes explanation under the drawing the first time notes go on', ...)
```

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/Settings/sections/SoundFlow.test.tsx src/components/SettingsPage/SessionSwitchList.test.tsx src/components/SettingsPage/SessionFlow.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** — pill on: `--sk-primary` fill, light knob right; off: dark track, `$text-disabled` outline, knob left; dim and locked at opacity .45; a background-coloured rect behind each pill breaks the line under it; focus ring as `vars.focus-ring`. Translate's focusable copy sits on the first row the mode uses. Hovering either Translate copy lights both (`.is-hover` on the pair).

Copy (spec §10; en / zh_CN exactly, other locales translated; "I hear it too" and "Passthrough" keep the Audio rows' existing names):
- Translate switch: "Translate" / 「翻译」. Its tip on: "Translate · on. Off means transcribe only; both rows change together." / 「翻译 · 开。关掉就是只转写，两行一起变。」; off: "Translate · off: this session only transcribes." / 「翻译 · 关：这次只转写。」
- Speech switches: "The other side hears" · "I hear" / 「对方听到」 · 「我听到」
- Notes switches: "Live" · "After" / 「实时」 · 「会后」
- List groups: "Both sides" · "What I say" · "What the other side says" · "Notes" / 「两边」 · 「我说的」 · 「对方说的」 · 「纪要」; the Translate hint "Off = transcribe only" / 「关掉＝只转写」

- [ ] **Step 4: Run the sections and settings suites**

Run: `nice -n 19 npx vitest run src/components/Settings src/components/SettingsPage`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(settings): every session switch on the drawing's lines, and a switch list where it does not fit (owner, 2026-12-08)`

## Phase 5: the conflict and the source list

### Task 10: "Hear" greyed by whole-system capture is fixed in place

**Files:**
- Modify: `src/components/providers/LanguagePairSection.tsx:69-81, 277-290` (`ReceiveChoice`, `reasonFor`), `src/components/SettingsPage/SessionSentence.tsx`, `src/components/SettingsPage/SessionFlow.tsx`, locales (`settingsPage.flow.changeTheirAudio`, `settingsPage.audio.flow.notYet`)
- Test: `src/components/providers/LanguagePairSection.test.tsx` (or the file testing `reasonFor`), `src/components/SettingsPage/SessionAudioCategory.test.tsx`, `src/components/SettingsPage/SessionFlow.test.tsx`

**Interfaces:**
- Produces:
  - `ReceiveChoice.go?: { label: string; onGo(): void }` — when present the reason's button uses it instead of `onOpenAudio`.
  - `wholeSystemConflict(h: ReturnType<typeof useHearingRows>, locked: boolean): 'none' | 'blocked' | 'blocked-wanted'` in `SessionFlow.tsx`: `'none'` unless the mine reason would be the whole-system one (`!locked && !h.themLocked && h.participantOffered && h.recaptured`); then `'blocked-wanted'` when the stored choice is hear (`participantSpeech ?? faceToFace` is true), else `'blocked'`.

- [ ] **Step 1: Write the failing tests**

```ts
it('with the whole system captured, the reason\'s button says "Change the other side\'s audio" and goes to the source', ...) // click → navigateToSettings('participant-source'); Audio tab shown; #participant-source-section has 'highlight'
it('other reasons keep "Audio settings" and today\'s target', ...)                    // participantOffered false → button 'Audio settings' → 'speech-i-hear'
it('during a session the reason is "Fixed for this session" and no source button', ...)
it('marks the other side\'s voice amber, with "not in effect yet" only when hear was chosen', ...) // conflict 'blocked-wanted' → box is-warn, iHear label ends '· not in effect yet'; 'blocked' → is-warn, plain label
it('choosing an application source turns hear on without changing the stored choice', ...)        // routingStore.participantSpeech unchanged; themOn true after selectParticipantSource(app)
```

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/providers src/components/SettingsPage/SessionAudioCategory.test.tsx src/components/SettingsPage/SessionFlow.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** — copy: button en "Change the other side's audio" / zh_CN 「改对方的声音」; suffix en "· not in effect yet" / zh_CN 「· 还没生效」. The amber box goes to `participant-source` (resolved to `participant` when there is no picker, Task 5's target rule).

- [ ] **Step 4: Run them to see them pass**

Run: `nice -n 19 npx vitest run src/components/providers src/components/SettingsPage src/components/MainPanel`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(settings): fix a greyed "hear" from the sentence: straight to the other side's source (owner, 2026-12-08)`

### Task 11: The source list is read again as it opens, and never drops the choice

**Files:**
- Modify: `src/components/Settings/shared/DeviceSelect.tsx:14-33, 60-67`, `src/stores/audioStore.ts` (new action beside `setParticipantSources` :259-290), `src/components/Settings/sections/SystemAudioSection.tsx:116-127`, `src/components/SettingsPage/SessionAudioCategory.tsx` (read when the Audio tab is shown)
- Test: `src/components/Settings/shared/DeviceSelect.test.tsx`, `src/stores/audioStore.test.ts`, `src/components/Settings/sections/SystemAudioSection.test.tsx` (create if absent)

**Interfaces:**
- Produces:
  - `DeviceSelectProps.onOpenIntent?: () => void` — called on pointer enter, focus, mouse down, and keydown of `Enter`, `' '`, `ArrowDown`, `ArrowUp`, `F4`.
  - `AudioStore.readParticipantSources(): Promise<void>` — calls `listSystemAudioSources()` without touching `isLoading`; a call while one runs joins it; the chosen source stays chosen: a chosen application missing from the fresh list is kept and listed (appended); never resets to the whole system. `refreshDevices` and its reset rule are unchanged.

- [ ] **Step 1: Write the failing tests**

```ts
// audioStore.test.ts
it('keeps a chosen application that is missing from a fresh read', async () => {
  // selected app:pid:42 'Zoom'; listSystemAudioSources resolves [desktop-audio-loopback]
  await useAudioStore.getState().readParticipantSources();
  expect(useAudioStore.getState().selectedParticipantSource?.deviceId).toBe('app:pid:42');
  expect(useAudioStore.getState().participantSources.map((s) => s.deviceId)).toEqual(['desktop-audio-loopback', 'app:pid:42']);
});
it('re-finds a restarted application by its key, as the start-up read does', ...)
it('reads once while a read is running', ...)              // two calls → listSystemAudioSources called once
it('does not spin the refresh buttons', ...)              // isLoading stays false throughout
it('refreshDevices still resets a vanished application to the whole system', ...)
// DeviceSelect.test.tsx
it.each(['pointerenter', 'focus', 'mousedown'])('tells %s as an intent to open', ...)
it.each(['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'])('tells the %s key as an intent to open', ...)
// SystemAudioSection.test.tsx
it('reads the sources when the picker is about to open', ...)
```

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/stores/audioStore.test.ts src/components/Settings/shared/DeviceSelect.test.tsx src/components/Settings/sections/SystemAudioSection.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** — wire `onOpenIntent={() => void readParticipantSources()}` on the source picker only; also read when the Audio tab becomes active and when a `participant-source` jump lands.

- [ ] **Step 4: Run them to see them pass**

Run: `nice -n 19 npx vitest run src/stores src/components/Settings`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(audio): read the other side's sources as the list opens, never dropping the choice (owner, 2026-12-08)`

## Phase 6: transcription only on the page

### Task 12: The switch, the cards, the sentence and the Audio rows

**Files:**
- Modify: `src/components/SettingsPage/LineUpCategory.tsx` (no switch here: it is the drawing's Translate, Task 9; `optionsFor('transcription')` filtered by `transcribesAlone` while on; translation and speech cards' state; `refusalTag`/`shortReason` ~:210, :500-507 for the new code), `src/components/SettingsPage/SessionSentence.tsx`, `src/components/providers/LanguagePairSection.tsx` (a `transcriptionOnly` sentence), `src/components/providers/receiveWords.ts`, `src/components/MainPanel/useFaceToFace.ts:53-57`, locales
- Test: `src/components/SettingsPage/LineUpCategory.transcriptionOnly.test.tsx` (new), `src/components/providers/LanguagePairSection.test.tsx`, `src/components/Settings/sections/SpeechOutputSection.test.tsx`, `src/components/MainPanel/useFaceToFace.test.ts*`, `src/components/SetupWizard/*` (wizard turns it off)

**Interfaces:**
- Consumes: `setTranscriptionOnly`, `transcribesAlone`, `lineup_not_transcribing_alone` (Task 2), the page (Task 6), the Translate switch (Tasks 8-9).
- Consumes also: `useTranscriptionOnly()` (Task 8).
- Produces: `FaceToFaceView.refused` is also true when transcription only is on and face-to-face is asked.

- [ ] **Step 1: Write the failing tests**

```ts
it('has no switch of its own in the Line-up tab: Translate on the drawing turns it on', ...)
it('on: translation and speech cards say "Not used this time" and "This session only transcribes. Turn Translate back on above to translate.", their selects still usable', ...)
it('on: the transcription list offers only services that transcribe alone', ...)   // KizunaAI (Soniox), Soniox (keyed), This device, This device (Native); no KizunaAI (Qwen), no OpenAI
it('on: a current transcriber that cannot transcribe alone stays chosen and says "This service cannot transcribe on its own."', ...)
it('on: the sentence keeps who speaks what', ...)                                  // Me: 'I speak' + language only, no hear/read select; Both: also 'The other side speaks' with the transcriber's languages
it('on, with face to face asked, the "beside me" choice shows so it can be changed', ...) // useFaceToFace().refused === true
it('the setup wizard turns it off', ...)
```

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/components/SettingsPage/LineUpCategory.transcriptionOnly.test.tsx src/components/providers src/components/Settings/sections/SpeechOutputSection.test.tsx src/components/MainPanel`
Expected: FAIL.

- [ ] **Step 3: Implement** — copy from spec §10 (cards "This session only transcribes. Turn Translate back on above to translate." / 「这次只转写。在上面打开「翻译」就会再翻译。」; speech rows "This session only transcribes." / 「这次只转写。」; "This service cannot transcribe on its own." / 「这个服务不能单独转写。」; the "not used" tag reuses `settingsPage.lineup.state.notUsed`).

- [ ] **Step 4: Run the settings, providers, sections, main panel and wizard suites**

Run: `nice -n 19 npx vitest run src/components`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(lineup): transcribe only: its cards, its list, its sentence (owner, 2026-12-08)`

### Task 13: The transcript never goes blank, and the whole suite

**Files:**
- Modify: `src/lib/view/filter.ts` (new helper), `src/components/MainPanel/MainPanel.tsx:178-179`, `src/components/Subtitle/SubtitleBar.tsx:102-103`
- Test: `src/lib/view/filter.test.ts`, `e2e/specs/transcription-only.spec.ts` (new, with `fake_transcriber`)

**Interfaces:**
- Consumes: `useTranscriptionOnly()` (Task 8).
- Produces: `shownWhenTranscribing(mode: DisplayMode, transcribesOnly: boolean): DisplayMode` — `'translation'` becomes `'source'` when `transcribesOnly`; every other mode unchanged.

- [ ] **Step 1: Write the failing tests**

```ts
it('shows the original where only translations would show, while transcribing only', () => {
  expect(shownWhenTranscribing('translation', true)).toBe('source');
  expect(shownWhenTranscribing('both', true)).toBe('both');
  expect(shownWhenTranscribing('translation', false)).toBe('translation');
});
```
e2e `transcription-only.spec.ts`: with the fake transcriber chosen and Translate switched off on the drawing, Start runs, transcript rows appear with no translation rows, the speaker display mode set to translation still shows them; mode Both + beside me → Start is refused with the face-to-face notice.

- [ ] **Step 2: Run them to see them fail**

Run: `nice -n 19 npx vitest run src/lib/view/filter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** — apply the helper where `MainPanel` and `SubtitleBar` read the two display modes.

- [ ] **Step 4: Whole suite, types, e2e**

Run: `nice -n 19 npx tsc --noEmit -p tsconfig.json && nice -n 19 npx vitest run`, then `nice -n 19 npm run e2e:build && nice -n 19 npx playwright test -c e2e/playwright.config.ts e2e/specs/transcription-only.spec.ts e2e/specs/lineup-not-set-up.spec.ts e2e/specs/mixed-line-up.spec.ts`
Expected: all PASS. Any failure is reported by name.

- [ ] **Step 5: Commit** — `feat(view): a transcription-only session shows its original text`

### Task 14: Screens for the owner

**Files:** none in the repository; screenshots go to the plan's git-ignored workspace (`.superpowers/sdd/2026-12-08-session-audio-page/`).

- [ ] **Step 1:** Run the app in dev (`nice -n 19 npm run dev` in the browser build, or the Electron dev run) and capture, in the dark and light themes, wide window: the page top with Soniox on all stages (Both mode), its switches; KizunaAI Qwen with Translate locked; the whole-system conflict; transcription only on; a transcription list with its footer; and a window under 920 px and the extension showing the switch list. Expected: each matches the spec's §6.5 roles; the light-theme values chosen in Task 7 are listed with the screenshots.
- [ ] **Step 2:** No commit. The screenshots and the light-theme values go into the final report for the owner.
