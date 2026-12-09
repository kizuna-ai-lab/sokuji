# Focus View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A third display view, Focus (one language big, the other small and light), in the main window and caption mode,
with its own settings and a view switch on the Display settings page, the toolbar and the caption bar; the existing views
renamed Detailed and Compact.

**Architecture:** Two pure modules (`lib/view/focusView.ts` for the settings shape and clamping, `lib/view/focus.ts` for
grouping entries into exchange blocks) feed one small store (`focusViewStore`) and three components (`FocusExchange`,
`FocusList` for the main window, `FocusCaptions` for caption mode). Each surface's existing store gains a `view` field
that replaces `compactMode` as the source of truth while still writing `compactMode` for older versions.

**Tech Stack:** React 19 + TypeScript, zustand, SCSS, react-i18next (30 locales), vitest + Testing Library, Playwright E2E.

**Spec:** `docs/superpowers/specs/2026-12-09-focus-view-design.md`

## Global Constraints

- View ids `expanded | compact | focus` in code and storage; labels **Detailed · Compact · Focus** (zh 详细 · 精简 · 聚焦).
- Storage keys: `settings.common.conversationDisplay.view`, `settings.common.subtitle.view`,
  `settings.common.focusView.main`, `settings.common.focusView.caption`.
- `compactMode` keeps being written (`view === 'compact'`) so an older version opens in Detailed or Compact.
- Focus defaults (main / caption): size 22 / 32 (12–64, step 2); smallScale 70 / 65 (40–100, step 5); weight 500
  (400 · 500 · 700); emphasis translation; mine, theirs both; bigColor null; smallColor null; dimMine off; header label
  (main only); lines 2, align center, fadeOlder on, bgColor `#000000`, bgOpacity 80 (caption only).
- Small line colour when unset: the big colour mixed to 58 %. Older caption exchanges faded to 45 %; `dimMine` at 55 %.
- Focus containers set `--tentative-strength: 75%`.
- Every new text class joins `src/styles/_selectable.scss`.
- Every locale has the same keys (`locales.consistency.test.ts`); code passes an English default to every `t()`.
- No internal ids, task numbers or machine names in the repo (code, comments, docs, commit messages).
- Run `npx vitest run <files>` per task; the full suite (`npx vitest run`) before the last commit.

## Review Focus

1. **Source arrives before its translation** (mode both, emphasis translation): the source line is drawn small and alone;
   when the translation arrives it appears below, and the source does not change size. Pinned in Task 4.
2. **Stored values that are not what this version wrote** (unknown `view` string, `focusView.*` stored as null, an array,
   a string, or with out-of-range numbers): the view falls back to the one `compactMode` implies, settings to the
   surface defaults field by field. Pinned in Tasks 1 and 2.
3. **A transcription-only run with Focus set to "translation only"**: the side shows its original, as the other views do
   (`shownWhenTranscribing`). Pinned in Task 5.
4. **Both sides set to "none" in Focus**: the main window shows its empty state and notices only; caption mode shows
   notices only, no blank blocks. Pinned in Tasks 5 and 6.
5. **The newest caption is taller than the bar**: its end stays visible and its start is cut and faded. Pinned in Task 6
   (structure) and Task 10 (E2E screenshot assertion on the newest block's bottom edge).

---

## Phase 1 — data (Tasks 1–3 can run in parallel)

### Task 1: Focus settings shape and clamping

**Files:**
- Create: `src/lib/view/focusView.ts`
- Test: `src/lib/view/focusView.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type FocusSurface = 'conversation' | 'subtitle';
  export type FocusHeader = 'label' | 'none' | 'avatar' | 'time';
  export interface FocusViewSettings {
    mine: DisplayMode; theirs: DisplayMode;            // DisplayMode from stores/subtitleStore
    header: FocusHeader;
    emphasis: 'translation' | 'source';
    size: number; smallScale: number; weight: 400 | 500 | 700;
    bigColor: string | null; smallColor: string | null;
    dimMine: boolean;
    lines: number; align: 'center' | 'start'; fadeOlder: boolean;
    bgColor: string; bgOpacity: number;
  }
  export const FOCUS_DEFAULTS: Readonly<Record<FocusSurface, Readonly<FocusViewSettings>>>;
  export const FOCUS_RANGES: { size: { min: 12; max: 64; step: 2 }; smallScale: { min: 40; max: 100; step: 5 }; lines: { min: 1; max: 4 }; bgOpacity: { min: 0; max: 100 } };
  export const FOCUS_STORAGE_KEY: Record<FocusSurface, string>; // 'settings.common.focusView.main' | '…caption'
  export function clampFocusView(raw: unknown, surface: FocusSurface): FocusViewSettings;
  ```

- [ ] **Step 1: Write the failing tests** — `describe('clampFocusView')`:
  - `clampFocusView(undefined, 'conversation')` equals `FOCUS_DEFAULTS.conversation`; same for `null`, `[]`, `'x'`, `42`.
  - Main defaults: `{ size: 22, smallScale: 70, weight: 500, emphasis: 'translation', header: 'label', mine: 'both', theirs: 'both', bigColor: null, smallColor: null, dimMine: false }`; caption: `size: 32, smallScale: 65, lines: 2, align: 'center', fadeOlder: true, bgColor: '#000000', bgOpacity: 80`.
  - Numbers: `size: 7 → 12`, `size: 99 → 64`, `size: 23.4 → 23` (rounded, not snapped to the step), `smallScale: 72 → 70`, `smallScale: 10 → 40`, `lines: 0 → 1`, `lines: 9 → 4`, `bgOpacity: -5 → 0`, `size: '30' → 22` (wrong type → default).
  - Enums: `weight: 600 → 500`, `emphasis: 'both' → 'translation'`, `header: 'big' → 'label'`, `mine: 'all' → 'both'`, `align: 'right' → 'center'`.
  - Colours: `bigColor: '#FFAA66'` kept, `bigColor: 'red' → null`, `bgColor: 'nope' → '#000000'`.
  - `{ ...valid, extra: 1 }` → result has no `extra` key.
  - A valid partial object keeps its fields and fills the rest from the surface's defaults.

- [ ] **Step 2: Run** `npx vitest run src/lib/view/focusView.test.ts` — Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `focusView.ts`. Colour check `/^#[0-9a-f]{6}$/i`. Pattern of `clampTurnDetection`
  (`src/lib/turn/turnDetectionSettings.ts`): each field validated on its own, falling back to the default.

- [ ] **Step 4: Run** the test — Expected: PASS.

- [ ] **Step 5: Commit** `feat(display): Focus view settings shape and clamping`

### Task 2: `focusViewStore`

**Files:**
- Create: `src/stores/focusViewStore.ts`
- Modify: `src/routes/Home.tsx:46-48` (hydrate with the other display stores), `src/subtitle-overlay-entry.tsx:22` (hydrate at boot)
- Test: `src/stores/focusViewStore.test.ts`

**Interfaces:**
- Consumes: Task 1's `FocusViewSettings`, `FocusSurface`, `FOCUS_DEFAULTS`, `FOCUS_STORAGE_KEY`, `clampFocusView`.
- Produces:
  ```ts
  export const useFocusViewStore: UseBoundStore<…>; // state: { conversation: FocusViewSettings; subtitle: FocusViewSettings; update(surface, patch): Promise<void>; hydrate(): Promise<void> }
  export const useFocusView: (surface: FocusSurface) => FocusViewSettings;
  export const useUpdateFocusView: () => (surface: FocusSurface, patch: Partial<FocusViewSettings>) => Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests** (mock `ServiceFactory.getSettingsService` and `persistSetting` as
  `conversationDisplayStore.test.ts` does):
  - Before hydrate both surfaces equal their defaults.
  - `hydrate()` reads `settings.common.focusView.main` / `.caption` and stores `clampFocusView(raw, surface)`; a stored
    `{ size: 999, header: 'avatar' }` for main gives `size 64, header 'avatar'`, rest default.
  - `update('subtitle', { lines: 3 })` sets the caption object with `lines 3`, leaves the main object untouched, and calls
    `persistSetting('settings.common.focusView.caption', <whole clamped object>)`.
  - `update('conversation', { size: 100 })` stores and persists `size 64`.
  - When `persistSetting` resolves `false`, the surface's object rolls back to its previous value.

- [ ] **Step 2: Run** `npx vitest run src/stores/focusViewStore.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** the store (`zustand` `create` + `subscribeWithSelector`, as `conversationDisplayStore`),
  persisting the whole surface object under its key. Add `useFocusViewStore.getState().hydrate()` to Home's
  `Promise.all` and to the overlay entry after `useSubtitleStore.getState().hydrate()`.

- [ ] **Step 4: Run** the store test and `npx vitest run src/subtitle-overlay-entry.test.tsx src/subtitle-overlay-entry.consistency.test.ts src/routes` — Expected: PASS (update the overlay consistency test's list of hydrated stores if it enumerates them).

- [ ] **Step 5: Commit** `feat(display): Focus view settings store`

### Task 3: `view` on the two display stores

**Files:**
- Create: `src/lib/view/displayView.ts`
- Modify: `src/stores/conversationDisplayStore.ts`, `src/stores/subtitleStore.ts`
- Test: `src/stores/conversationDisplayStore.test.ts`, `src/stores/subtitleStore.test.ts` (extend)

**Interfaces:**
- Produces:
  ```ts
  // lib/view/displayView.ts
  export type DisplayView = 'expanded' | 'compact' | 'focus';
  export const DISPLAY_VIEWS: readonly DisplayView[]; // ['expanded', 'compact', 'focus']
  export function viewFrom(stored: unknown, compactMode: boolean): DisplayView;
  // both stores
  view: DisplayView; setView(v: DisplayView): Promise<void>;
  setCompactMode(b: boolean): Promise<void>;   // now = setView(b ? 'compact' : 'expanded')
  // hooks
  export const useConversationDisplayView: () => DisplayView;
  export const useSetConversationDisplayView: () => (v: DisplayView) => Promise<void>;
  export const useSubtitleView: () => DisplayView;
  export const useSetSubtitleView: () => (v: DisplayView) => Promise<void>;
  ```
  `useSubtitleSettings()` gains `view`.

- [ ] **Step 1: Write the failing tests**, for each store:
  - `viewFrom(undefined, true) === 'compact'`, `viewFrom(undefined, false) === 'expanded'`, `viewFrom('focus', true) === 'focus'`, `viewFrom('wide', true) === 'compact'`, `viewFrom(null, false) === 'expanded'`.
  - Hydrate with no stored `view` and `compactMode: true` → `view 'compact'`, `compactMode true`.
  - Hydrate with stored `view: 'focus'`, `compactMode: false` → `view 'focus'`, `compactMode false`.
  - `setView('focus')` → state `{ view: 'focus', compactMode: false }`; persists `…view = 'focus'` and `…compactMode = false`.
  - `setView('compact')` persists `compactMode = true`.
  - `setCompactMode(true)` → `view 'compact'`.
  - A failed `view` write rolls back both `view` and `compactMode`.

- [ ] **Step 2: Run** `npx vitest run src/lib/view src/stores/conversationDisplayStore.test.ts src/stores/subtitleStore.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement.** `compactMode` stays a stored field (set together with `view`), so every existing reader keeps
  compiling; Task 5–8 move the readers that must tell three views apart.

- [ ] **Step 4: Run** the same command plus `npx vitest run src/components` — Expected: PASS, no existing test changed.

- [ ] **Step 5: Commit** `feat(display): a view per surface (expanded, compact, focus), compactMode kept for older versions`

## Phase 2 — drawing (Task 4 first; then 5 and 6 in parallel)

### Task 4: Exchange blocks and `FocusExchange`

**Files:**
- Create: `src/lib/view/focus.ts`, `src/components/Focus/FocusExchange.tsx`, `src/components/Focus/Focus.scss`,
  `src/components/Conversation/RubyText.tsx` (moved out of `ConversationList.tsx:290-327`, exported, unchanged)
- Modify: `src/components/Conversation/ConversationList.tsx` (import `RubyText`), `src/styles/_selectable.scss` (`.focus-line`)
- Test: `src/lib/view/focus.test.ts`, `src/components/Focus/FocusExchange.test.tsx`

**Interfaces:**
- Consumes: `Entry`, `Row` (`lib/projection/types.ts`); `LegFilters`, `NoticeEntry`, `showsSide` (`lib/view/filter.ts`);
  `people`, `entryPerson`, `personShade` (`lib/view/people.ts`); `sameRow` (`lib/projection/project.ts`);
  Task 1's `FocusHeader`.
- Produces:
  ```ts
  // lib/view/focus.ts
  export interface FocusLine { side: Side; text: string; rows: readonly Row[]; language: string; final: boolean }
  export interface FocusBlock { kind: 'exchange'; key: string; leg: LegName; person?: number; t: number; mode: SideFilter; lines: readonly FocusLine[] }
  export type FocusItem = FocusBlock | { kind: 'notice'; notice: NoticeEntry };
  export function focusItems(entries: readonly Entry[], filters: LegFilters, previous?: readonly FocusItem[], who?: People): FocusItem[];
  export function playedChars(rows: readonly Row[], lit: ReadonlyMap<SegmentId, number>): number;
  export function bigSide(mode: SideFilter, emphasis: 'translation' | 'source'): Side;
  // components/Focus/FocusExchange.tsx
  export const FocusExchange: React.MemoExoticComponent<(p: {
    block: FocusBlock; emphasis: 'translation' | 'source'; header: FocusHeader;
    played: number;                                   // the translation line's spoken characters
    readings?: ReadonlySet<ReadingLanguage>;
    older?: boolean; dim?: boolean;
  }) => JSX.Element>;
  ```

- [ ] **Step 1: Write the failing tests** for `focus.ts`:
  - One exchange with two source rows `'Hello '`, `'there. '` and one translation row → one block, `lines[0]` is the
    source with `text 'Hello there.'` (joined, trimmed), `lines[1]` the translation; time order source first.
  - A leg filtered `'translation'` → its block has only the translation line; `'none'` → no block for that leg; a block
    whose shown sides are both empty (no rows yet) is not emitted.
  - Notices pass through in place under every filter.
  - `person` comes from `people(entries).numberOf(leg, entryPerson(entry))`.
  - Reuse: calling again with the previous output and unchanged entries returns the same block objects (`toBe`); a
    changed row text returns a new block for that exchange only.
  - `line.language`: the first row's `language`, else the leg's target (translation) or source (source).
  - `line.final`: every row final.
  - `bigSide('both','translation') === 'translation'`, `bigSide('source','translation') === 'source'`,
    `bigSide('translation','source') === 'translation'`.
  - `playedChars`: rows `[{segmentId:'a', start:0, text:' Hi '}]`, lit `{a:2}` → `1` (leading space trimmed);
    two segments `a` fully lit and `b` with 3 → length of `a`'s trimmed text plus 3; no lit entry → `0`.

  For `FocusExchange` (render with Testing Library):
  - Mode both, emphasis translation → translation has class `focus-line--big`, source `focus-line--small`; source is
    first in DOM order.
  - Emphasis source → source big, translation small, source still first.
  - **Review Focus 1:** mode both, translation not yet arrived (block has only the source line) → the source line has
    `focus-line--small`.
  - Mode `'source'` → the source line is `focus-line--big`.
  - `header 'label'` renders `.focus-head` with the name (`Me` / `Other`, or `Speaker 2` when `person: 2`) and the
    time `HH:MM` of `block.t`; `'none'` renders no `.focus-head`; `'avatar'` renders `.row-header` with `.row-avatar`;
    `'time'` renders only `.focus-time`.
  - Readings are drawn (a `<ruby>`) on the big line only, when its language is in `readings`.
  - `played: 3` on an emphasised translation `'Hello'` → `.karaoke-played` contains `Hel`.
  - `older` adds `focus-ex--older`; `dim` adds `focus-ex--dim`; the root has `data-leg`.

- [ ] **Step 2: Run** `npx vitest run src/lib/view/focus.test.ts src/components/Focus` — Expected: FAIL.

- [ ] **Step 3: Implement.** `focusItems` mirrors `displayItems` (`lib/view/filter.ts:82-123`) but emits one block per
  exchange. `FocusExchange` reuses `useReading` and `RubyText` for the big line; the small line is plain text (readings
  never there). Name and time as `ConversationList.tsx:198-203` and its `formatTime` (move `formatTime` into
  `lib/view/focus.ts` as `formatClock(ts: number): string` and import it in `ConversationList`).
  `Focus.scss`: `.focus-ex` with a 3 px left bar `var(--focus-bar)` (leg colour, or the person shade class);
  `.focus-line--big { font-size: var(--focus-size); font-weight: var(--focus-weight); color: var(--focus-big-color) }`;
  `.focus-line--small { font-size: calc(var(--focus-size) * var(--focus-small)); font-weight: 400; color: var(--focus-small-color, color-mix(in srgb, var(--focus-big-color) 58%, transparent)) }`;
  `.focus-ex--older { opacity: .45 }`, `.focus-ex--dim { opacity: .55 }`; `.focus-head` small and muted, its name in the
  bar colour; the containers (Tasks 5, 6) set `--tentative-strength: 75%`.

- [ ] **Step 4: Run** the Step 2 command plus `npx vitest run src/components/Conversation` — Expected: PASS.

- [ ] **Step 5: Commit** `feat(display): Focus exchange blocks`

### Task 5: Main window — `FocusList`

**Files:**
- Create: `src/components/Focus/FocusList.tsx`
- Create: `src/components/Display/useSideModes.ts`
- Modify: `src/components/MainPanel/MainPanel.tsx:182-218,439-456`, `src/components/MainPanel/panel/PanelToolbar.tsx:145-160` (side buttons and export scope through `useSideModes`)
- Test: `src/components/Focus/FocusList.test.tsx`, `src/components/Display/useSideModes.test.ts`

**Interfaces:**
- Consumes: Task 2's `useFocusView`, `useUpdateFocusView`; Task 3's `useConversationDisplayView`, `useSubtitleView`;
  Task 4's `focusItems`, `FocusExchange`, `playedChars`.
- Produces:
  ```ts
  export function useSideModes(surface: FocusSurface): { mine: DisplayMode; theirs: DisplayMode; setMine(m: DisplayMode): void; setTheirs(m: DisplayMode): void };
  // Detailed/Compact: settingsStore speaker/participantDisplayMode (main) or subtitleStore's (caption); Focus: focusView mine/theirs.
  export function FocusList(p: {
    items: readonly FocusItem[]; lit: ReadonlyMap<SegmentId, number>;
    settings: FocusViewSettings; readings?: ReadonlySet<ReadingLanguage>;
    noticeAction?(n: NoticeEntry): NoticeAction | null;
    bigColor: string;            // resolved: settings.bigColor ?? useConversationColours().translationTextColor
    tone?: Tone; empty: ReactNode;
  }): JSX.Element;
  ```

- [ ] **Step 1: Write the failing tests**:
  - `useSideModes('conversation')` under view `expanded` returns and sets settingsStore's modes; under `focus` returns
    and sets `focusView.conversation.mine/theirs`, leaving settingsStore unchanged. Same for `'subtitle'` with
    subtitleStore.
  - `FocusList` with three blocks and one notice renders three `.focus-ex` and one `SystemRow` in order, inside
    `.conversation-display` with `--focus-size: 22px` and `--tentative-strength: 75%`.
  - `dimMine` on → the speaker leg's blocks have `focus-ex--dim`.
  - **Review Focus 4:** no items → the `empty` node is shown.
  - The dock appears after scrolling up (reuse the follow test's helpers in `ConversationList.follow.test.tsx`).
  - In `MainPanel` (extend its existing view test, or `MainPanel.focus.test.tsx`): view `focus` draws `FocusList`, not
    `ConversationList`. **Review Focus 3:** transcription-only run with Focus `mine: 'translation'` → the speaker's block
    shows its source line.

- [ ] **Step 2: Run** `npx vitest run src/components/Focus src/components/Display/useSideModes.test.ts src/components/MainPanel` — Expected: FAIL.

- [ ] **Step 3: Implement.** In `MainPanel`, compute the modes through `useSideModes('conversation')`, still wrapped in
  `shownWhenTranscribing`; for view `focus` build `focusItems(shown, modes, previousFocus.current)` instead of
  `displayItems`, and draw `FocusList` with the same `noticeAction`, `readings`, `tone` and `empty`. `PanelToolbar`'s
  two `DisplayModeButton`s and `ExportMenuButton` read `useSideModes('conversation')`.

- [ ] **Step 4: Run** the Step 2 command — Expected: PASS.

- [ ] **Step 5: Commit** `feat(display): Focus view in the main window`

### Task 6: Caption mode — `FocusCaptions`

**Files:**
- Create: `src/components/Focus/FocusCaptions.tsx`
- Modify: `src/components/Subtitle/SubtitleBands.tsx:36-82` (`SubtitleBody` takes `view` instead of `compact`),
  `src/components/Subtitle/SubtitleView.tsx:101-102,158-184` (modes via `useSideModes('subtitle')`, pass `view`; status
  line when `view === 'expanded'`), `src/components/Subtitle/useSubtitleChrome.tsx:225-250` (Focus background)
- Test: `src/components/Focus/FocusCaptions.test.tsx`; extend `SubtitleView.test.tsx`, `useSubtitleChrome.test.tsx`

**Interfaces:**
- Consumes: Tasks 2–5 (`useFocusView('subtitle')`, `useSubtitleView`, `focusItems`, `FocusExchange`, `playedChars`, `useSideModes`).
- Produces:
  ```ts
  export function FocusCaptions(p: { entries: readonly Entry[]; lit: ReadonlyMap<SegmentId, number>; filters: LegFilters; settings: FocusViewSettings; readings?: ReadonlySet<ReadingLanguage> }): JSX.Element;
  ```

- [ ] **Step 1: Write the failing tests**:
  - Five exchanges, `lines: 2` → two `.focus-ex`, the last two; `lines: 4` → four.
  - The filters apply before counting: speaker `'none'`, `lines: 2` → the last two participant blocks.
  - `fadeOlder` on → every block but the newest has `focus-ex--older`; off → none.
  - `align 'start'` → root has `focus-cap--start`; default `focus-cap--center`.
  - No `.focus-head` in caption mode whatever the main window's header is.
  - **Review Focus 4:** both sides `'none'` with one notice → only the notice is drawn (small, `.focus-cap__notice`).
  - **Review Focus 5 (structure):** the newest block carries `focus-ex--newest`; `Focus.scss` gives `.focus-cap` `container-type: size`, bottom-pinned flex column, and `.focus-ex--newest .focus-flow` `display: flex; flex-direction: column-reverse; max-height: 100cqh; overflow: hidden` with the top mask of `SubtitleStream.scss:43-44` (assert the classes; the pixels are Task 10's).
  - `SubtitleView` with view `focus` draws `FocusCaptions` and no status line; with `expanded` the status line shows.
  - `useSubtitleChrome` under view `focus` paints `focusView.subtitle.bgColor` at `bgOpacity` and sets `data-tone` from it.

- [ ] **Step 2: Run** `npx vitest run src/components/Focus/FocusCaptions.test.tsx src/components/Subtitle` — Expected: FAIL.

- [ ] **Step 3: Implement.** `FocusCaptions` takes `focusItems(entries, filters).slice(-settings.lines)`; big colour
  `settings.bigColor ?? '#ffffff'`; `useVisibleEntries` as `SubtitleBody` does. `SubtitleBody`: `view === 'compact'`
  bands, `'expanded'` list, `'focus'` `FocusCaptions`.

- [ ] **Step 4: Run** the Step 2 command — Expected: PASS.

- [ ] **Step 5: Commit** `feat(display): Focus view in caption mode`

## Phase 3 — controls (Tasks 7 and 8 in parallel)

### Task 7: View menu, A−/A+ and the gear popover on the toolbar and caption bar

**Files:**
- Create: `src/components/Display/ViewMenuButton.tsx`, `src/components/Display/FocusColourRows.tsx`, `src/components/Display/useViewSize.ts`
- Modify: `src/components/MainPanel/panel/PanelToolbar.tsx:162-199`, `src/components/Subtitle/SubtitleBar.tsx:104-112,205-262,364`,
  `src/components/Display/DisplaySettingsPopover.tsx` (Focus branch)
- Test: `src/components/Display/ViewMenuButton.test.tsx`, `src/components/Display/useViewSize.test.ts`; extend `SubtitleBar.test.tsx`,
  `PanelToolbar.test.tsx`, `DisplaySettingsPopover.test.tsx`, `DisplaySettingsPopover.readings.test.tsx`

**Interfaces:**
- Consumes: Task 2 (`useFocusView`, `useUpdateFocusView`), Task 3 (`DisplayView`, `DISPLAY_VIEWS`, view hooks), Task 5 (`useSideModes`).
- Produces:
  ```ts
  export function ViewMenuButton(p: { surface: FocusSurface; className: string }): JSX.Element; // shows the current view's icon; menu of three `menuitemradio`
  export function FocusColourRows(p: { surface: FocusSurface; layout: 'popover' | 'page' }): JSX.Element; // big colour, small colour, small size; caption: background, opacity
  export function useViewSize(surface: FocusSurface): { size: number; min: number; max: number; setSize(n: number): void };
  ```

- [ ] **Step 1: Write the failing tests**:
  - `ViewMenuButton`: the button's accessible name is "View: Detailed" (etc.); clicking opens a `role="menu"` with three
    `menuitemradio` named Detailed, Compact, Focus, the current one `aria-checked="true"`; ArrowDown moves focus;
    Enter on Focus calls the surface's `setView('focus')` and closes; Escape closes and returns focus to the button.
    Icons: Detailed `ChevronsDownUp`, Compact `ChevronsUpDown`, Focus `Captions` (lucide).
  - `useViewSize('conversation')`: under `expanded` it reads/writes `conversationDisplay.fontSize`; under `focus`
    `focusView.conversation.size` (12–64). A+ on the toolbar under Focus raises `focusView.conversation.size` by 2.
  - Caption bar: the side buttons under Focus change `focusView.subtitle.mine/theirs`; readings are offered when
    `surface === 'electron' && view !== 'compact'`.
  - Gear popover under Focus shows `FocusColourRows` (big colour chips with "Follow theme" first in the main window,
    "Default" in caption mode; small colour chips with "Auto" first; small size; caption: background, opacity), not the
    Detailed/Compact colour rows.

- [ ] **Step 2: Run** `npx vitest run src/components/Display src/components/Subtitle/SubtitleBar.test.tsx src/components/MainPanel/panel` — Expected: FAIL.

- [ ] **Step 3: Implement.** Floating menu on the pattern of `ExportButton.tsx:156-200` (`useFloating`, `useDismiss`,
  `useListNavigation`, `useRole`). Colour chips reuse `DisplaySettingsPopover`'s `ColorRow` (`:415`) and preset lists.

- [ ] **Step 4: Run** the Step 2 command — Expected: PASS.

- [ ] **Step 5: Commit** `feat(display): view menu and Focus-aware size and colours on the toolbar and caption bar`

### Task 8: Display settings page

**Files:**
- Create: `src/components/SettingsPage/FocusRows.tsx`
- Modify: `src/components/SettingsPage/DisplayCategory.tsx`, `src/components/SettingsPage/DisplayPreview.tsx`
- Test: `src/components/SettingsPage/DisplayCategory.test.tsx` (the "Compact view" switch at `:115` moves to the view
  control), `DisplayPreviewLive.test.tsx`, new `FocusRows.test.tsx`

**Interfaces:**
- Consumes: Tasks 1–7 (`FOCUS_RANGES`, `useFocusView`, `useUpdateFocusView`, `DISPLAY_VIEWS`, view hooks, `FocusExchange`,
  `FocusColourRows`, `useSideModes`).
- Produces: `PreviewValues.compact: boolean` becomes `PreviewValues.view: DisplayView` plus `focus?: FocusViewSettings`.

- [ ] **Step 1: Write the failing tests**:
  - The header row has a `radiogroup` "View" with Detailed, Compact, Focus; choosing Focus on Main window sets
    `conversationDisplay.view` to `focus` (and leaves the caption surface's view alone), and the rows below become
    `FocusRows`.
  - Under Detailed or Compact the rows are today's, under the line "Detailed and Compact share these settings."
  - `FocusRows` main window: What my side shows, What the other side shows, Name and time (four choices), Big text
    (Translation / Original), Big text size A−/A+ (step 2), Small text size slider (40–100, step 5), Big text weight
    (Regular / Medium / Bold), `FocusColourRows layout="page"`, Dim what I said, Readings. Caption mode adds Lines
    (1–4), Alignment (Centre / Left), Fade older lines; no Name and time.
  - The preview under Focus draws `.focus-ex` blocks from the three samples (caption: the last `lines`).
  - Readings row shows in caption mode on the desktop under Detailed and Focus, not Compact.

- [ ] **Step 2: Run** `npx vitest run src/components/SettingsPage` — Expected: FAIL.

- [ ] **Step 3: Implement.** The preview builds `FocusBlock`s from its samples (rows with `final: true`, keys
  `sample:<i>:<side>`) and draws them with `FocusExchange`; the caption preview reuses `FocusCaptions`' class names.
  Remove the `ToggleSwitch` row for Compact.

- [ ] **Step 4: Run** the Step 2 command — Expected: PASS.

- [ ] **Step 5: Commit** `feat(display): choose the view on the Display settings page, with Focus's own rows and preview`

## Phase 4 — copy and end to end

### Task 9: Copy in 30 locales

**Files:**
- Modify: `src/locales/*/translation.json` (30), `src/components/SettingsPage/categories.ts:44` search words
- Test: `npx vitest run src/locales`

- [ ] **Step 1: Collect** every new `t()` key from Tasks 5–8 with its English default (`grep -rn "t('settingsPage.display\|t('mainPanel.view\|t('subtitle.bar.view\|t('focus" src`).
- [ ] **Step 2: Write `en`, `zh_CN` and `zh_TW`** by hand. Renames: `mainPanel.expandedView`, `subtitle.bar.expand` →
  "Detailed" / 详细; `mainPanel.compactView`, `subtitle.bar.compact`, `settingsPage.display.compact` → "Compact" / 精简
  (keys whose element was removed in Tasks 7–8 are deleted from every locale).
- [ ] **Step 3: Translate** the other locales by key path (keep `{{placeholders}}`).
- [ ] **Step 4: Search words**: add "focus view, detailed, view" (each locale's words) to the display category.
- [ ] **Step 5: Run** `npx vitest run src/locales src/components/SettingsPage` — Expected: PASS.
- [ ] **Step 6: Commit** `feat(display): Focus view copy; Expanded and Compact renamed Detailed and Compact`

### Task 10: E2E and final verification

**Files:**
- Create: `e2e/specs/focus-view.spec.ts` (session setup as in `e2e/specs/session-to-history.spec.ts`)

- [ ] **Step 1: Write the spec**: open Settings → Display, choose Focus on Main window, start a fake session, assert a
  `.focus-ex` with a `.focus-head`, a `.focus-line--small` above a `.focus-line--big`; switch to caption mode with Focus,
  assert at most 2 `.focus-ex`; feed one long utterance and assert the newest block's last line's bounding box bottom is
  inside the bar (**Review Focus 5**).
- [ ] **Step 2: Run** `npm run e2e:build && npx playwright test -c e2e/playwright.config.ts e2e/specs/focus-view.spec.ts` — Expected: PASS.
- [ ] **Step 3: Run** `npx vitest run` (full) and `npx tsc --noEmit -p .` — Expected: all pass; no new type errors in changed files.
- [ ] **Step 4: Commit** `test(e2e): Focus view in the main window and caption mode`
