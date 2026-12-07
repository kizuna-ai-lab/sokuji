# Settings Page on a Wide Window Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a wide window the settings content becomes one centred 1200px column; name-and-control settings stay
within 760px and sit in grouped boxes.

**Architecture:** Pure layout change in `SettingsPage.scss` (two new SCSS variables, three rule edits, one new shared
box rule), plus a root element for the Audio category so its width can be set. Style rules are pinned by a new
SCSS-compiling test, the same way `navAlign.styles.test.ts` does it; the look is checked with local screenshots.

**Tech Stack:** SCSS (sass), React 18 + TypeScript, Vitest, Playwright E2E (local only for screenshots).

**Spec:** `docs/superpowers/specs/2026-12-07-settings-wide-window-design.md`

## Global Constraints

- Column: `1200px` content + `28px` padding each side (`max-width: 1256px` compiled), centred with `margin-inline: auto`.
- Readable width: `760px`, **including** each block's border and padding (boxes, preview, lists end on one line).
- Box style: `padding: 0 12px`, `border: 1px solid $border-subtle`, `border-radius: 8px`, `background: $bg-surface`
  (same values as `.speech-card` / `.models-group__list`).
- Nothing changes in the narrow form (window < 768px). The intro line keeps `max-width: 560px`.
- Never commit the local screenshot spec (`e2e/specs/zz-local-*.spec.ts`). No internal links or names in the repo.
- Node: `~/.nvm/versions/node/v24.22.2/bin` first on `PATH`.

## Review Focus

1. A search jump to a row inside a box (e.g. "logs" → General's diagnostic-log row): the hint's `inset: -6px` must sit
   on the row, not spill oddly over the box edge — Task 4 screenshot.
2. Light theme: the box's `$bg-surface` against the page background must still read as a box — Task 4 screenshots.
3. 1280×800 and 1024×768: no horizontal scrollbar, Display's sticky preview still sticks inside the 760px column —
   Task 4 screenshots.
4. English UI: longer names and lines wrap inside 760px without pushing a control out of its box — Task 4 screenshots.
5. Keyboard: focus rings on switches and buttons inside a box are not clipped (the box has no `overflow`) — Task 4.

---

### Task 1: The centred 1200px column

**Files:**
- Modify: `src/components/SettingsPage/SettingsPage.scss:103-134` (`&__content`, its `header`, `&__body`)
- Create: `src/components/SettingsPage/wideLayout.styles.test.ts`

**Interfaces:**
- Produces: SCSS variable `$settings-column: 1200px` (top of `SettingsPage.scss`); test helper `rule(sheet, selector)`
  in the new test file (copy of the one in `navAlign.styles.test.ts`).

- [ ] **Step 1: Write the failing tests** in `wideLayout.styles.test.ts` (compile `SettingsPage.scss` with `sass`):
  - `'the content column is 1200px wide and centred'`: `rule(page, '.settings-page__content header')` and
    `rule(page, '.settings-page__body')` each match `/max-width:\s*1256px/` and `/margin-inline:\s*auto/`.
  - `'the scroll area keeps room for its scrollbar, so the column does not shift'`:
    `rule(page, '.settings-page__content')` matches `/scrollbar-gutter:\s*stable/`.
- [ ] **Step 2: Run** `npx vitest run src/components/SettingsPage/wideLayout.styles.test.ts` — expect 2 FAIL (1256px vs 776px).
- [ ] **Step 3: Implement** — add `$settings-column: 1200px;` with a one-line comment; header and body
  `max-width: $settings-column + 2 * 28px; margin-inline: auto;` (replace the mock comment with one naming the
  owner's 2026-12-07 choice); `scrollbar-gutter: stable;` on `&__content`.
- [ ] **Step 4: Run** the new test plus `navAlign.styles.test.ts` — expect all PASS.
- [ ] **Step 5: Commit** — `feat(settings): centre the settings content in a 1200px column on wide windows`.

### Task 2: The 760px readable width (General, History, Display, Audio)

**Files:**
- Modify: `src/components/SettingsPage/SettingsPage.scss` (top variables; `.general-category`, `.display-category`)
- Modify: `src/components/SettingsPage/DeviceCategories.tsx:41-53` (`AudioCategory` root)
- Modify: `src/components/SettingsPage/DeviceCategories.test.tsx:53-59`
- Test: `src/components/SettingsPage/wideLayout.styles.test.ts`

**Interfaces:**
- Consumes: `rule()` from Task 1's test file.
- Produces: SCSS variable `$settings-readable: 760px`; class `.audio-category` on Audio's root `<div>`.

- [ ] **Step 1: Write the failing tests**
  - styles: `'settings of a name and a control stay within 760px'` — for each of `.general-category`,
    `.display-category`, `.audio-category`, `rule(page, sel)` matches `/max-width:\s*760px/`. (History's root is
    `general-category history-category`, so it is covered.)
  - `DeviceCategories.test.tsx`, in `describe('audio')`: `'holds its sections in one root the page can size'` —
    `container.querySelector('.audio-category')` is not null and contains the four test ids from the existing test.
- [ ] **Step 2: Run** both files — expect the new tests to FAIL.
- [ ] **Step 3: Implement** — `$settings-readable: 760px;` (comment: includes a block's border and padding, so boxes,
  preview and lists end on one line); `max-width: $settings-readable` on `.general-category`, `.display-category`
  and a new `.audio-category` rule. Because the width sits on the category root, a box inside fills it border-box,
  so no `box-sizing` rule is needed. `AudioCategory` returns `<div className="audio-category">…</div>` instead of the
  fragment.
- [ ] **Step 4: Run** `npx vitest run src/components/SettingsPage` — expect all PASS.
- [ ] **Step 5: Commit** — `feat(settings): keep name-and-control settings within 760px`.

### Task 3: Grouped boxes

**Files:**
- Modify: `src/components/SettingsPage/SettingsPage.scss` (`.general-list` ~line 908; `.display-category` `&__rows` ~line 447)
- Test: `src/components/SettingsPage/wideLayout.styles.test.ts`

**Interfaces:**
- Consumes: `rule()` from Task 1.

- [ ] **Step 1: Write the failing tests** — `'groups of settings sit in a box like the speech card'`: for each of
  `.general-list` and `.display-category__rows`, `rule(page, sel)` matches `/padding:\s*0 12px/`,
  `/border:\s*1px solid var\(--sk-line-subtle\)/`, `/border-radius:\s*8px/`, `/background:\s*var\(--sk-bg-surface\)/`;
  `'the box edge closes the list'`: `rule(page, '.general-list > :last-child')` matches `/border-bottom:\s*none/` and
  `rule(page, '.display-category__rows > :first-child')` matches `/border-top:\s*none/`.
- [ ] **Step 2: Run** the test file — expect the new tests to FAIL.
- [ ] **Step 3: Implement** — one shared rule for `.general-list, .display-category__rows` with the box values (comment:
  the owner's 2026-12-07 pick, after Magpie; same values as `.speech-card`); drop `.general-list`'s `border-top`; add
  the two edge rules. Leave `.speech-card` and the preview alone.
- [ ] **Step 4: Run** `npx vitest run src/components/SettingsPage` — expect all PASS.
- [ ] **Step 5: Commit** — `feat(settings): group General, History and Display settings in boxes`.

### Task 4: Verify in the built app

**Files:**
- Create (local only, never committed): `e2e/specs/zz-local-settings-wide-check.spec.ts`, screenshots under the
  agent's work folder.

- [ ] **Step 1: Checks** — `npx tsc --noEmit -p tsconfig.json` and `npx vitest run src/components/SettingsPage src/components/Settings` — expect no errors, all PASS.
- [ ] **Step 2: Build** `npm run e2e:build` (or the repo's E2E build script) — expect success.
- [ ] **Step 3: Screenshots** with the local spec, seeded with the fake provider as in the sketches: every category at
  1920×1080 in dark Chinese; General, History, Display, Audio, Accounts also in light and in English; Display and
  General at 1280×800 and 1024×768; General after searching "logs" (jump hint inside a box); General with Tab focus on
  a switch. Check each against Review Focus 1–5 and the spec's Goals 1–5 (title edge identical across categories).
- [ ] **Step 4: OCR review** of the branch (`open-code-review`) and fix what it finds; rerun Step 1.
- [ ] **Step 5:** Post the screenshots on an artifacts page and ask the owner before pushing or opening a PR.
