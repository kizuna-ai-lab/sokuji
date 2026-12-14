# Typed Text Anywhere — Phase 1A (engine, typed-text box, live mark) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Typed text works with every line-up: what is typed is shown as my source row with a keyboard mark, translated, and spoken to the other side, through the route the spec's rule picks, with Bing and Edge as the automatic typed-text translation and voice.

**Architecture:** A pure `typedRoute(plan, settingsOf)` answers where typed text goes (`unit` | `translation` | `source` | `own`); every reader asks it. The composer adds `plan.typed` (the typed-text translation unit, and a voice unit when the line-up's own voice cannot be reused) beside the untouched speech stages. A `TypedPath` inside the speaker leg opens its own translation (and, case 5, voice) lazily, emits rows with negative refs through the leg's events, and reports failures as `degraded`, never `failed`. The run prepares typed providers softly: a typed provider that is missing a key or refuses to build only turns typing off, with a notice.

**Tech Stack:** TypeScript, React, Zustand, Vitest (`npx vitest run <path>`), typecheck `npx tsc --noEmit -p tsconfig.json`.

**Spec:** `docs/superpowers/specs/2026-12-10-typed-text-anywhere-design.md` (sections 2, 3.3, 4.1–4.4, 4.6, 7). Phase 1B (history and exports, the line-up store fields and the Typed text card, the flow diagram's typed row, icons and crossings) is a separate plan.

## Global Constraints

- Typed text is the speaker leg's only; the participant leg never gets a typed path.
- Never through our backend; a typed-text unit is never a managed (hosted) provider's (`provider.kind === 'managed'`). Hosted Qwen gets no Omni (spec 4.6).
- The speech path is unchanged: `compose`'s stage units, `separateStages`, `textAndSpeech`, `describePlan` and one unit per stage stay as they are; typed units live only in `plan.typed`.
- Translate off (`transcriptionOnly`): typed text becomes a source row only, no translation, no speech; the box stays shown (spec 7.1).
- Automatic typed-text translation `bing`, automatic typed-text voice `edge` (spec 7.2); a line-up's `typedTranslation` / `typedSpeech` wins when its provider is offered, not managed, and has a unit for exactly that stage.
- A typed-path failure never ends the leg: it is `degraded` with code `typed_text_failed`, and the next typed text tries again.
- Refs: every unit numbers its rows with positive integers (contract rule, checked by the conformance suite); rows a leg makes for typed text take negative refs (`-1, -2, …`, one counter per leg). `StagedLeg` keeps its own positive counter.
- Typed rows carry `typed: true` on `segmentOpened`, `Segment` and `Row`.
- Every new UI string goes into all 30 locales under `src/locales/<lang>/translation.json` (`locales.consistency.test.ts`).
- Below 768 px with a side panel open the box stays hidden, as today (`MainLayout.scss:33`).

## Review Focus

- Several typed texts sent while the typed translation is still opening: each is handed in order once it opens, and each is translated once (test in Task 3).
- The run stops while the typed translation is opening: nothing reaches the leg after the stop and no rejection goes unhandled (test in Task 3).
- A pair the typed translator does not translate, or a target the typed voice does not speak: the run still starts; typing is off (translator) or text-only (voice) with a notice saying which (test in Task 5).
- Typed text while the transcription connection is reconnecting (cases 3 and 5): the typed path does not wait for it and still translates and speaks (test in Task 4).
- Both legs on one shared connection (`startCompositeBoth`, `info.shared`): the speaker's typed rows (negative refs) never collide with either leg's rows in the shared audio counts (test in Task 4).

---

### Task 1: Typed units in the plan, and the route

**Files:**
- Modify: `src/lib/run/types.ts` (beside `StageUnits`, `RunPlanOf`)
- Modify: `src/lib/lineup/types.ts:28-38` (`LineUp`)
- Create: `src/lib/plan/typed.ts`
- Modify: `src/lib/plan/compose.ts` (`compose`, the final `return`)
- Modify: `src/lib/plan/read.ts` (beside `providersIn`), `src/lib/plan/types.ts` (beside `PlannedUnit`)
- Test: `src/lib/plan/typed.test.ts`, `src/lib/plan/compose.test.ts`

**Interfaces:**
- Produces:
  - `run/types.ts`: `export interface TypedUnitsOf<P> { translation: PlannedUnitOf<P>; speech?: PlannedUnitOf<P> }`; `RunPlanOf<P>` gains `typed?: TypedUnitsOf<P>`.
  - `plan/types.ts`: `export type TypedUnits = TypedUnitsOf<AnyProvider>`.
  - `lineup/types.ts`: `LineUp` gains `typedTranslation?: string; typedSpeech?: string` (option ids).
  - `plan/typed.ts`:
    - `export const TYPED_DEFAULTS = { translation: 'bing', speech: 'edge' } as const;`
    - `export type TypedRoute = { via: 'unit' } | { via: 'translation' } | { via: 'source' } | { via: 'own'; translation: PlannedUnit; speech: 'leg' | PlannedUnit | null };`
    - `export function typedRoute(plan: RunPlan, settingsOf: (provider: AnyProvider) => unknown): TypedRoute | null`
    - `export function typedUnitsFor(lineUp: Pick<LineUp, 'typedTranslation' | 'typedSpeech'>, plan: RunPlan, input: ComposeInput): TypedUnits | undefined`
  - `read.ts`: `export function typedProvidersIn(plan: RunPlan): readonly AnyProvider[]` (the typed units' providers that are not already in `providersIn(plan)`).
  - `compose(lineUp: Pick<LineUp, RunStage | 'transcriptionOnly' | 'typedTranslation' | 'typedSpeech'>, input)` returns `{ units, byStage, typed }` when `typedUnitsFor` gives units, else `{ units, byStage }` as today.

The route rule, first match wins (spec section 2):
1. no `byStage.translation` → `{ via: 'source' }`
2. `byStage.translation !== byStage.transcription` → `{ via: 'translation' }`
3. the transcription unit's `capabilities(settingsOf(provider)).textInput` → `{ via: 'unit' }`
4. no `plan.typed` → `null`
5. `byStage.speech` exists and is not the transcription unit → `{ via: 'own', translation: plan.typed.translation, speech: 'leg' }`
6. else → `{ via: 'own', translation: plan.typed.translation, speech: plan.typed.speech ?? null }`

`typedUnitsFor` gives `undefined` unless rules 1–3 all fail for the plan. Candidates: `[lineUp.typedTranslation, TYPED_DEFAULTS.translation]` (then the same for speech), skipping undefined ones. A candidate is taken when `caps(id)` names a host that `input.providers` offers, that provider's `kind` is not `'managed'`, and one of its units occupies exactly `['translation']` (resp. `['speech']`) under `input.settings(provider.id)` (the `serving` test `compose` already uses, with `sameStages`). The voice is looked for only when rule 5 does not apply. No translation found → `undefined` (so the route is `null`).

- [ ] **Step 1: Write the failing tests**

In `src/lib/plan/typed.test.ts`, build plans from the stubs in `src/lib/plan/testing.ts` (`stubTextUnit`, `stubTranslationUnit`, `stubSpeechUnit`, `separatePlan`, `textAndSpeechPlan`, `transcribingPlan`, `planOf`), with `settingsOf = () => undefined`:

```ts
it('a plan that only transcribes takes typed text as a source row', () => {
  expect(typedRoute(transcribingPlan(stubTextUnit().planned), () => undefined)).toEqual({ via: 'source' });
});
it('a separate translation takes typed text (case 1)', () => {
  const plan = separatePlan(stubTextUnit().planned, stubTranslationUnit().planned, stubSpeechUnit().planned);
  expect(typedRoute(plan, () => undefined)).toEqual({ via: 'translation' });
});
it('a unit that takes text keeps it (case 2)', () => {
  const plan = planOf(stubProvider('whole_text', { textInput: () => true }));
  expect(typedRoute(plan, () => undefined)).toEqual({ via: 'unit' });
});
it('a text unit without text beside a voice: own translation, the leg speaks (case 3)', () => {
  const text = stubTextUnit().planned;
  const tl = stubTranslationUnit().planned;
  const plan = { ...textAndSpeechPlan(text, stubSpeechUnit().planned), typed: { translation: tl } };
  expect(typedRoute(plan, () => undefined)).toEqual({ via: 'own', translation: tl, speech: 'leg' });
});
it('a whole unit without text: own translation and own voice (case 5)', () => {
  const tl = stubTranslationUnit().planned;
  const sp = stubSpeechUnit().planned;
  const plan = { ...planOf(stubProvider('whole')), typed: { translation: tl, speech: sp } };
  expect(typedRoute(plan, () => undefined)).toEqual({ via: 'own', translation: tl, speech: sp });
});
it('no typed units where they are needed: no route', () => {
  expect(typedRoute(planOf(stubProvider('whole')), () => undefined)).toBeNull();
});
```

In `src/lib/plan/compose.test.ts`, with a `catalog` and `providers` that offer a whole-unit host `w` (no text input, occupies all three stages), a translation-only host `bing`, a speech-only host `edge`, a translation-only host `tl_own` and a managed translation-only host `tl_managed` (use `catalogOf` from `capsOf.ts` over these stubs):

```ts
it('a whole unit without text gets Bing and Edge for typed text', () => {
  const plan = compose({ ...lineUpAll('w') }, input);
  expect(plan.typed?.translation.provider.id).toBe('bing');
  expect(plan.typed?.speech?.provider.id).toBe('edge');
});
it("the line-up's typed choice wins", () => {
  expect(compose({ ...lineUpAll('w'), typedTranslation: 'tl_own' }, input).typed?.translation.provider.id).toBe('tl_own');
});
it('a managed typed choice is passed over for the default', () => {
  expect(compose({ ...lineUpAll('w'), typedTranslation: 'tl_managed' }, input).typed?.translation.provider.id).toBe('bing');
});
it('a line-up whose text unit takes text gets no typed units', () => {
  expect(compose(lineUpAll('w_text'), input).typed).toBeUndefined();
});
it('the speech stages are the same with or without typed units', () => {
  const plain = compose(lineUpAll('w'), { ...input, providers: input.providers.filter((p) => p.id !== 'bing') });
  const typed = compose(lineUpAll('w'), input);
  expect(typed.units).toEqual(plain.units);
  expect(plain.typed).toBeUndefined();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/lib/plan/typed.test.ts src/lib/plan/compose.test.ts`
Expected: FAIL (`typedRoute` / `typed` not defined).

- [ ] **Step 3: Implement the types, `typedRoute`, `typedUnitsFor`, `typedProvidersIn`, and the `compose` change** as in Interfaces above.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npx vitest run src/lib/plan && npx tsc --noEmit -p tsconfig.json`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/run/types.ts src/lib/lineup/types.ts src/lib/plan/typed.ts src/lib/plan/typed.test.ts src/lib/plan/compose.ts src/lib/plan/compose.test.ts src/lib/plan/read.ts src/lib/plan/types.ts
git commit -m "feat(plan): the typed-text route and the typed units beside a plan's stages"
```

---

### Task 2: Positive unit refs, and the typed mark on a segment

**Files:**
- Modify: `src/lib/contract/adapter.ts:21` (`Ref` doc), `:139` (`segmentOpened`)
- Modify: `src/lib/contract/conformance.ts` (a new check)
- Modify: `src/lib/conversation/types.ts:18-39` (`Segment`), `src/lib/conversation/Conversation.ts:202-212` (`open`)
- Modify: `src/lib/projection/types.ts:5-30` (`Row`), `src/lib/projection/cut.ts:80`, `src/lib/projection/project.ts:151`
- Test: `src/lib/contract/conformance.test.ts`, `src/lib/conversation/Conversation.test.ts`, the projection's test beside `cut.ts`

**Interfaces:**
- Produces:
  - `AdapterEvents.segmentOpened(e: { ref: Ref; side: Side; origin?: string; person?: string; typed?: true })`.
  - `Ref` doc: "A unit numbers its segments with positive integers. Negative refs are a leg's own rows (typed text, `TypedPath`)."
  - `Segment.typed?: true`, `Row.typed?: true` (copied like `person`; part of row equality).
  - Conformance violation code `ref_not_positive` for any event whose `ref` is `< 1`.

- [ ] **Step 1: Write the failing tests**

```ts
// conformance.test.ts
it('flags a ref below 1', () => {
  const report = check([{ type: 'segmentOpened', ref: 0, side: 'source' }]);   // use the file's existing event-feeding helper
  expect(report.violations.map((v) => v.code)).toContain('ref_not_positive');
});
// Conversation.test.ts
it('keeps the typed mark of a segment', () => {
  conversation.event({ type: 'segmentOpened', ref: -1, side: 'source', origin: 'typed-1', typed: true }); // the file's own way of feeding events
  expect(conversation.segments()[0].typed).toBe(true);
});
// projection test
it('a typed source row says so, and a change of it is a change of the row', () => {
  // project a typed segment and an untyped one with the same text: rows differ only by `typed`
  expect(rowOf(typedSegment).typed).toBe(true);
  expect(rowsEqual(rowOf(typedSegment), rowOf(plainSegment))).toBe(false);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/contract/conformance.test.ts src/lib/conversation src/lib/projection`
Expected: FAIL.

- [ ] **Step 3: Implement** the contract text, the conformance check, `Segment.typed` set in `Conversation.open` from the event, and `Row.typed` in `cut.ts` and the equality in `project.ts`.

- [ ] **Step 4: Run every adapter's conformance suite and the history store's tests**

Run: `npx vitest run src/lib/contract src/providers src/lib/conversation src/lib/projection src/lib/history electron`
Expected: PASS. Every adapter already counts from 1; a failure here is an adapter that does not, and is fixed in its own adapter. `electron/history-store.js` `checkSegment` (:131) must accept the extra `typed` key unchanged (Phase 1B stores it).

- [ ] **Step 5: Commit**

```bash
git add src/lib/contract src/lib/conversation src/lib/projection
git commit -m "feat(contract): positive unit refs, and a typed mark on source segments"
```

---

### Task 3: `TypedPath`

**Files:**
- Create: `src/lib/plan/typedPath.ts`
- Modify: `src/lib/diagnostics/clientDiagnostics.ts` (`CLIENT_DIAGNOSTICS`), `src/lib/view/noticeText.ts` (`NOTICE_WORDS`), `src/locales/*/translation.json` (`notices.typed_text_failed`)
- Test: `src/lib/plan/typedPath.test.ts`

**Interfaces:**
- Consumes: `PlanRequest` (`compositeLeg.ts`), `createSpeechFeed` (`speechFeed.ts`), stubs from `testing.ts`.
- Produces:

```ts
export interface TypedPathParts {
  leg: LegName;
  request: PlanRequest;
  /** Where its rows go: the leg's events. A `CompositeLeg`'s `textEvents` when the leg's own voice reads them (case 3). */
  sink: AdapterEvents;
  /** Absent: rows only (Translate off). */
  translation?: PlannedUnit;
  /** A voice of its own (case 5); absent: the sink's voice reads, or nobody. Opened only when `request.context.speech`. */
  speech?: PlannedUnit;
}
export class TypedPath {
  constructor(parts: TypedPathParts);
  append(text: string): void;
  setSpeech(on: boolean): void;
  stop(): Promise<void>;
}
/** `session` with typed text going to `path`: `appendText` → `path.append`, `setSpeech` → both, `stop` → session then path. */
export function withTyped(session: AdapterSession, path: TypedPath): AdapterSession;
```

Behaviour the tests pin: one negative counter per path (`-1, -2, …`) for its source rows and its translation rows; origins `typed-1, typed-2, …`; the source row is emitted at once (`segmentOpened` with `typed: true`, `segmentText` with the text as typed, `segmentClosed` with its origin); the translation session is started on the first `append` with context `speech: false` and the unit's config and credentials from `request`, and is handed `{ origin, text: text.trim(), stableLen: text.trim().length, closed: true }` once `open()` resolves (queued in order before that); its segments become the sink's translation segments under the path's own negative refs; with `speech`, a voice is started with the leg's context, `counts: new Map()` and `request.pacing`, fed by a `createSpeechFeed` whose `speak` reads only text in the leg's target language, and its `audio` / `speechRanges` go to the sink; `degraded`, `loading` and `frame` pass to the sink with `runStage` `translation` or `speech`; a translation that says `failed` or whose `open()` rejects is stopped quietly and reported as `sink.degraded({ code: 'typed_text_failed', message, runStage: 'translation' })`, after which the next `append` starts a new session; `sink.failed` is never called; after `stop()` nothing reaches the sink.

Notice English (`NOTICE_WORDS.typed_text_failed` and `en` `notices.typed_text_failed`): `"Typed text could not be translated: {{detail}}"`.

- [ ] **Step 1: Write the failing tests** (`calls` and stubs from `testing.ts`; `sink` records every event as `[name, payload]`)

```ts
it('Translate off: the typed text is a marked source row, nothing more', () => {
  const path = new TypedPath({ leg: 'speaker', request, sink });
  path.append('hi');
  expect(sunk).toEqual([
    ['segmentOpened', { ref: -1, side: 'source', origin: 'typed-1', typed: true }],
    ['segmentText', { ref: -1, text: 'hi' }],
    ['segmentClosed', { ref: -1, origin: 'typed-1' }],
  ]);
});
it('opens its translation on the first typed text, once, and hands it the text closed', async () => {
  path.append(' hi ');
  path.append('yo');
  await flush();
  expect(calls.filter(([c]) => c === 'translation.start')).toHaveLength(1);
  expect(translation.sessions[0].sources).toEqual([
    { origin: 'typed-1', text: 'hi', stableLen: 2, closed: true },
    { origin: 'typed-2', text: 'yo', stableLen: 2, closed: true },
  ]);
  expect(translation.sessions[0].request.context.speech).toBe(false);
});
it('texts typed while the translation is opening are handed in order once it opens', async () => {
  // stubTranslationUnit(calls, { held: true }); append 'a', 'b'; sources stay [] until sessions[0].open(); then both, in order
});
it("its translations are the leg's rows under its own negative refs", () => {
  const { events } = translation.sessions[0];
  events.translationOpened({ ref: 7, origin: 'typed-1' });
  events.translationText({ ref: 7, text: 'hola', stableLen: 4 });
  events.translationClosed({ ref: 7 });
  expect(sunk.slice(3)).toEqual([
    ['segmentOpened', { ref: -2, side: 'translation', origin: 'typed-1' }],
    ['segmentText', { ref: -2, text: 'hola', stableLen: 4 }],
    ['segmentClosed', { ref: -2, origin: 'typed-1' }],
  ]);
});
it('with a voice of its own, reads its translations into the target and its audio goes to the leg', () => {
  // speech: stubSpeechUnit(calls, { answers: true }).planned; context.speech true, target 'es'
  // after the translation events above: calls include ['voice.speak', 'speaker', -2, 'hola', [0, 4], 'es', undefined] and ['voice.endUtterance', 'speaker', -2]
  // sunk includes ['audio', expect.objectContaining({ ref: -2 })]
});
it('opens no voice when the leg does not speak', () => { /* context.speech false → no 'voice.start' */ });
it('a speech switch set before the voice opens is applied when it does', () => { /* setSpeech(false) then append → ['voice.setOn', 'speaker', false] */ });
it('a failed translation is degraded, not failed, and the next text opens a new one', () => {
  translation.sessions[0].events.failed({ message: 'boom' });
  expect(sunk).toContainEqual(['degraded', expect.objectContaining({ code: 'typed_text_failed', runStage: 'translation' })]);
  expect(sunk.some(([name]) => name === 'failed')).toBe(false);
  path.append('again');
  expect(calls.filter(([c]) => c === 'translation.start')).toHaveLength(2);
});
it('a translation that cannot open is degraded and its row still stands', async () => { /* openFails */ });
it('stopped while its translation opens: nothing after the stop, nothing unhandled', async () => {
  // held translation; append; await path.stop(); sessions[0].open(); await flush(); no new sink events after the stop; 'translation.stop' called
});
it('withTyped sends typed text to the path, the switch to both, and stops both', async () => { /* stubTextSession */ });
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/plan/typedPath.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `TypedPath` and `withTyped`; add `typed_text_failed: { severity: 'warning' }` to `CLIENT_DIAGNOSTICS`, its English to `NOTICE_WORDS`, and `notices.typed_text_failed` to all 30 locales.**

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/plan/typedPath.test.ts src/lib/view/noticeText.test.ts src/locales`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/plan/typedPath.ts src/lib/plan/typedPath.test.ts src/lib/diagnostics/clientDiagnostics.ts src/lib/view/noticeText.ts src/locales
git commit -m "feat(plan): TypedPath, the speaker leg's own way for typed text"
```

---

### Task 4: Every leg shape takes typed text by its route

**Files:**
- Modify: `src/lib/plan/composite.ts` (`startComposite`), `src/lib/plan/compositeLeg.ts` (`startCompositeLeg`), `src/lib/plan/compositeStages.ts` (`StagedLeg`, `startStagedLeg`, `startStagedBoth`), `src/lib/plan/compositeBoth.ts` (`startCompositeBoth`)
- Modify: `src/lib/contract/translation.ts` (header: typed text now enters as a source from the keyboard)
- Test: `composite.test.ts`, `compositeLeg.test.ts`, `compositeStages.test.ts`, `compositeBoth.test.ts`

**Interfaces:**
- Consumes: `TypedRoute` (Task 1), `TypedPath`, `withTyped` (Task 3).
- Produces (new last parameter, default `null`; only the speaker leg is ever given one):
  - `startComposite(plan, request, events, leg = 'speaker', typed: TypedRoute | null = null)`
  - `startCompositeLeg(text, speech, request, events, name, typed: TypedRoute | null = null)`
  - `startStagedLeg(units, request, events, name, typed: TypedRoute | null = null)`; `startStagedBoth(units, requests, events, typed: TypedRoute | null = null)`
  - `startCompositeBoth(plan, requests, events, typed: TypedRoute | null = null)`, which now also starts a plan of one unit whose provider has `session.startBoth` (each leg's request is the `PlanRequest`'s config and credentials for that unit), so the run has one call for every plan that starts both legs together.

Wiring per route:
- `unit` / `null`: no change; `appendText` reaches the unit (`null`: as today, the unit decides).
- `translation` (only a `StagedLeg`): the leg's own `appendText` emits a source row from its positive counter with origin `typed-<n>` and `typed: true` through `inner.textEvents`, then hands `{ origin, text: text.trim(), stableLen, closed: true }` to its translation session. The transcription unit's `appendText` is not called.
- `source` / `own` on a plan of one unit: `withTyped(session, new TypedPath({ leg, request, sink: events, translation?, speech? }))` — `translation` for `own`, `speech` only when the route's `speech` is a `PlannedUnit`.
- `own` with `speech: 'leg'` (a `CompositeLeg`): `withTyped(leg.session(...), new TypedPath({ leg: name, request, sink: leg.textEvents, translation }))`, so the leg's feed reads the typed translations with the leg's voice.

- [ ] **Step 1: Write the failing tests**

```ts
// composite.test.ts
it("a whole unit without text: typed text takes the typed path, not the unit's appendText", async () => {
  const session = await startComposite(plan, request, events, 'speaker', { via: 'own', translation: tl.planned, speech: sp.planned });
  session.appendText('hi');
  expect(calls).not.toContainEqual(['text.appendText', 'hi']);
  expect(calls).toContainEqual(['translation.start', 'speaker']);
});
it('a unit that takes text keeps getting it', async () => { /* via 'unit' → ['text.appendText', 'hi'] */ });
// compositeLeg.test.ts
it("case 3: the typed translation is read by the leg's own voice", async () => {
  // textAndSpeechPlan(text, voice) with stubSpeechUnit(calls, { answers: true }); typed { via: 'own', translation, speech: 'leg' }
  // append 'hi'; translation events open/text/close ref 9 origin 'typed-1'
  expect(calls).toContainEqual(['voice.speak', 'speaker', -2, 'hola', [0, 4], 'es', undefined]);
  expect(calls.filter(([c]) => c === 'voice.start')).toHaveLength(1);   // no second voice
});
it('case 3: typed text is translated while the transcription is reconnecting', async () => {
  // text.starts[0].events.reconnecting({...}); append 'hi'; → ['translation.source', 'speaker', 'typed-1', 'hi', 2, true]
});
// compositeStages.test.ts
it("case 1: typed text is a row of the leg's own numbering, handed to its translation", async () => {
  session.appendText('hi');
  expect(sunk[0]).toEqual(['segmentOpened', expect.objectContaining({ side: 'source', origin: 'typed-1', typed: true })]);
  expect(calls).toContainEqual(['translation.source', 'speaker', 'typed-1', 'hi', 2, true]);
  expect(calls).not.toContainEqual(['text.appendText', 'hi']);
});
// compositeBoth.test.ts
it('legs on one connection: typed rows of the speaker never share a ref with either leg', async () => {
  // stubStartBoth({ shared: true }) + voice; participant row ref 1 and speaker row ref 1 from the unit; speaker typed text → refs -1/-2
  // every ref the voices were asked to speak is distinct per row: counts map keys include -2 and 1, and no audio of -2 is counted for ref 1
});
it('a plan of one unit whose provider starts both: only the speaker gets the typed path', async () => {
  // planOf(stubProvider('w', { session: { startBoth } })) with typed own; participant.appendText('x') → ['text.appendText', 'participant', 'x']
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/plan/composite.test.ts src/lib/plan/compositeLeg.test.ts src/lib/plan/compositeStages.test.ts src/lib/plan/compositeBoth.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the wiring above, and rewrite the header paragraph of `translation.ts` that says typed text is not part of the contract: typed text reaches a translation session as a source snapshot whose origin the leg names (`typed-<n>`); no member of the contract changes.**

- [ ] **Step 4: Run the plan tests**

Run: `npx vitest run src/lib/plan`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/plan src/lib/contract/translation.ts
git commit -m "feat(plan): every leg shape takes typed text by its route"
```

---

### Task 5: The run prepares typed units softly and sends typed text by the route

**Files:**
- Modify: `src/lib/session/run.ts` (`runOpen` around :250–:520, `openLeg` :718, `sendText` :680)
- Modify: `src/lib/session/codes.ts` (`RUN_NOTICE_CODES`), `src/lib/view/noticeText.ts`, `src/locales/*/translation.json` (`notices.typed_text_unavailable`)
- Modify: `src/lib/analytics.ts:218` (`text_input_sent`)
- Test: `src/lib/session/run.typed.test.ts` (new, modelled on `run.stages.test.ts`), `src/lib/session/runner.turns.test.ts:248`

**Interfaces:**
- Consumes: `typedRoute`, `typedProvidersIn` (Task 1); the new start parameters (Task 4).
- Produces:
  - `Run` keeps `private typed: TypedRoute | null`, decided in `runOpen` when `shape.legs` includes `'speaker'` (else `null`).
  - `sendText(text)` guard: `this.typed !== null` replaces `capabilitiesOf(this.shape, 'transcription').textInput`.
  - `text_input_sent` gains `typed_via: TypedRoute['via']`, `typed_translation?: string`, `typed_speech?: string` (provider ids, `own` only).
  - Run notice `typed_text_unavailable`, English `"Typing is unavailable in this session: {{detail}}"`.

Soft preparation, for `typedProvidersIn(plan)` only (the plan's own providers go through today's code unchanged): credentials (`readCredentials`), `deps.ensureReady`, models, then each typed unit built for the speaker leg's context only (`speech: false` for the translation unit, the leg's `speech` for the voice) with that provider's `sharedOf`. Any refusal or missing key of the translation unit → `this.typed = null` and one notice `typed_text_unavailable` on the speaker's conversation; of the voice → the route's `speech` becomes `null` and the same notice. A typed translation unit whose `capabilities(settings).translates?.(source, target) === false` for the speaker's direction is a refusal; a voice whose `speaks?.(target) === false` likewise. The typed configs are added to the speaker leg's `PlanConfigs` (a new `Map`), and the speaker's credentials map includes the typed providers. A typed provider with `session.acquire` or `session.startBoth` is never prepared (Task 1 never picks managed providers; this is the guard). None of this can throw `RefusedError`.

- [ ] **Step 1: Write the failing tests** (`run.typed.test.ts`, with a whole stub provider that takes no text, and stub `bing` / `edge` providers offered beside it; shape built like `run.stages.test.ts` builds its shapes)

```ts
it('a whole unit without text: typed text is translated by the typed unit and the event names the route', async () => {
  await run.open();
  run.sendText('hi');
  expect(calls).toContainEqual(['translation.start', 'speaker']);
  expect(events('text_input_sent')).toEqual([expect.objectContaining({ typed_via: 'own', typed_translation: 'bing', typed_speech: 'edge' })]);
});
it('a typed translator with no key leaves the run running, typing off, with a notice', async () => {
  await run.open();   // resolves: no RefusedError
  expect(notices('speaker')).toContainEqual(expect.objectContaining({ code: 'typed_text_unavailable' }));
  run.sendText('hi');
  expect(events('text_input_sent')).toEqual([]);
});
it('a pair the typed translator does not translate: typing off, the run starts', async () => { /* translates: () => false */ });
it('a typed voice with no voice for the target: typed text is translated, not spoken, and a notice says so', async () => { /* speaks: () => false → no 'voice.start' for edge */ });
it('a participant-only run prepares no typed units', async () => { /* legs ['participant'] → no 'translation.start', no typed notice */ });
```

Update `runner.turns.test.ts:248` to the new event shape (`typed_via: 'unit'` for the fake provider that takes text).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/session/run.typed.test.ts src/lib/session/runner.turns.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the soft preparation, the route, the start parameters (`openLeg` passes `this.typed` for the speaker; the `together` branch calls `startCompositeBoth(plan, …, this.typed)` for every plan, the sole-unit `startBoth` call moving into it), the `sendText` guard and event, the notice code and its words in all 30 locales.**

- [ ] **Step 4: Run the session tests and the typecheck**

Run: `npx vitest run src/lib/session && npx tsc --noEmit -p tsconfig.json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/session src/lib/view/noticeText.ts src/lib/analytics.ts src/locales
git commit -m "feat(session): typed units prepared softly, typed text sent by its route"
```

---

### Task 6: Units that take text mark the rows they make of it

**Files:**
- Modify: `src/providers/openai/items.ts:80-87` (`typed`) and `:218-221` (`openInput`)
- Modify: the source segment `GeminiTurns.typed` (`src/providers/gemini/turns.ts:246`) opens
- Modify: `src/providers/localInference/adapter.ts:367-372`, `src/providers/local_native/adapter.ts:430-435` (`appendText`)
- Test: each adapter's existing typed-text test (`items.test.ts`, `turns.test.ts` / `adapter.test.ts` in `gemini`, `localInference/adapter*.test.ts`, `local_native/adapter*.test.ts`)

**Interfaces:**
- Consumes: `segmentOpened`'s `typed?: true` (Task 2).
- Produces: the source segment each of these opens for `appendText` says `typed: true`; segments of speech never do.

- [ ] **Step 1: In each adapter's typed-text test, add the expectation:**

```ts
expect(opened).toContainEqual(expect.objectContaining({ side: 'source', typed: true }));   // the segment of the typed text
expect(openedForSpeech.every((e) => e.typed === undefined)).toBe(true);                   // a spoken segment is not marked
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/providers/openai src/providers/gemini src/providers/localInference src/providers/local_native`
Expected: FAIL on the new expectations.

- [ ] **Step 3: Implement**: OpenAI `openInput(itemId, known, typed?: true)` passes the mark from `typed()`; Gemini marks the segment its typed turn opens; the two local adapters add `typed: true` to the `segmentOpened` in `appendText`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/providers`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/providers/openai src/providers/gemini src/providers/localInference src/providers/local_native
git commit -m "feat(providers): units that take text mark the rows they make of it"
```

---

### Task 7: The main panel shows the box by the route and marks typed rows

**Files:**
- Modify: `src/lib/plan/fromStores.ts` (beside `useStageUnit`)
- Modify: `src/components/MainPanel/MainPanel.tsx:347` (`canSendText`)
- Modify: `src/components/Conversation/ConversationList.tsx:192` (`RowBubble`) and its stylesheet
- Modify: `src/locales/*/translation.json` (`mainPanel.typedMark`)
- Test: `src/components/MainPanel/MainPanel*.test.tsx` (the file that covers `canSendText` today), `src/components/Conversation/ConversationList.test.tsx`, `src/lib/plan/fromStores.test.ts`

**Interfaces:**
- Consumes: `typedRoute` (Task 1); `Row.typed` (Task 2).
- Produces:
  - `export function useTypedRoute(): TypedRoute | null` in `fromStores.ts`: `typedRoute(found.plan, (p) => found.accounts[p.id]?.settings)` while the plan is ready, else `null`; memoised on the plan state like `useUnitIn`.
  - `canSendText = speakerLive && typedRoute !== null`.
  - `RowBubble` draws a keyboard mark (an inline SVG icon, `aria-label` / `title` from `mainPanel.typedMark`, English `"Typed"`) in the row header of a source row whose `row.typed` is true.

- [ ] **Step 1: Write the failing tests**

```ts
// fromStores.test.ts
it('the typed route of the plan as the stores stand', () => {
  // stores holding a line-up of a whole unit without text, with bing offered → { via: 'own', … }
});
// MainPanel test
it('shows the typed-text box for a line-up whose transcriber takes no text, once typing has a route', () => {
  // mock useTypedRoute → { via: 'own', … }; speaker live → the TypedText input is in the document
});
it('hides the box when there is no route', () => { /* useTypedRoute → null */ });
// ConversationList.test.tsx
it('marks a typed row with a keyboard, and a spoken row not', () => {
  // items: a source row with typed: true and one without → getAllByLabelText('Typed') has length 1
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/plan/fromStores.test.ts src/components/MainPanel src/components/Conversation`
Expected: FAIL.

- [ ] **Step 3: Implement `useTypedRoute`, the new `canSendText`, the mark in `RowBubble`, and `mainPanel.typedMark` in all 30 locales.**

- [ ] **Step 4: Run the whole suite and the typecheck**

Run: `npx vitest run && npx tsc --noEmit -p tsconfig.json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/plan/fromStores.ts src/lib/plan/fromStores.test.ts src/components/MainPanel src/components/Conversation src/locales
git commit -m "feat(ui): the typed-text box follows the typed route; typed rows carry a keyboard mark"
```

---

### Task 8: Try it with real services

Not a code task: the checks a person runs on the desktop app built from this branch (`npm run electron:dev` or the project's usual dev start), before Phase 1B.

- [ ] For each line-up, type one sentence in Japanese, Chinese, English and Korean and check the row (keyboard mark), its translation, the voice the other side hears, and that speaking still works between typed texts:
  - case 1: local transcription + Bing + Edge
  - case 2: OpenAI Realtime
  - case 3: KizunaAI (Soniox) with Soniox voice; Qwen LiveTranslate with Edge voice
  - case 5: Qwen LiveTranslate with its own voice; Palabra; OpenAI Translate
  - Translate off: Soniox transcription only (row only)
- [ ] Cut the network for a few seconds while typing in case 3: typing recovers on the next text; speech goes on.
- [ ] Record the outcome per line-up in the pull request.

---

## Carried to Phase 1B

Phase 1A writes no `typedTranslation` or `typedSpeech`, so its typed units are always Bing and Edge (or the leg's own voice). These matter once Phase 1B lets the user choose the typed translator and voice, and are settled there:

- **Soniox (own key) as the typed voice.** `readiesAlone` (`src/lib/plan/typed.ts`) passes over a provider that starts both legs or leases its key, and `prepareTyped` refuses the same ones, so such a choice falls to Edge. To offer Soniox's voice, both must accept its standalone speech unit together.
- **A typed voice whose load fails.** A local engine that fails to load says `tts_degraded` and its `open()` still resolves; `TypedPath` keeps the voice, as `CompositeLeg` keeps the leg's own, so typed text stays unspoken for the run. A local typed voice must be told apart from a voice that fails one utterance (Edge), for example by a degradation that arrives before `open()` settles, and started again on the next typed text.
- **Admission of typed configs.** The typed configs are built after the admission loop in `run.ts` and never pass `session.admit`. A local typed translator or voice must be admitted together with the plan's own local units, so the local model budget counts it, and a refusal becomes the typed-text notice.
- **Smaller ones:** the typed voice's start-failure notice names the step only for a voice that breaks the contract; `prepareTyped` reads the typed providers' settings as the shape froze them, without the preparation's overrides.
