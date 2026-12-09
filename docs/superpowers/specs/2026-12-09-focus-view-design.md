# Focus View — a third display view for the main window and caption mode

Status: Draft · 2026-12-09

## Problem

The main window and caption mode each draw the conversation in two views, today called Expanded and Compact. In all four
combinations the original and its translation are drawn at the same size, one after the other: the original only differs
by colour and italics. Caption mode's Compact view is four running bands (my original, my translation, their original,
their translation), and its bands are not paired sentence by sentence. Neither reads like subtitles, where one language is
large and the other small and light, or hidden.

Our own mobile app (original 15 pt grey above the translation at 22 pt) and the LAN caption page (the reader's language
bold, the other at 0.7× and muted) already draw it that way. The desktop app, the web app and the extension do not.

## Decisions (owner, 2026-12-09)

1. A third view, **Focus**, next to the two existing views, on both surfaces.
2. The three views are named **Detailed · Compact · Focus** (zh 详细 · 精简 · 聚焦): Detailed is today's Expanded, Compact
   is today's Compact, under new names. "Subtitle view" was dropped because it clashes with caption mode (字幕模式).
3. In the main window Focus keeps the **whole history**, scrollable as today. In caption mode it shows **only the newest
   few exchanges**: 2 by default, centred.
4. Focus has **its own group of settings** on each surface; Detailed and Compact keep sharing the group they share today
   (chosen over per-view groups for all three, or one shared group).
5. In the main window, Focus shows **the speaker's name and the time** on a small line above each exchange by default; a
   setting offers none, avatar with name and time (as Detailed), or the time only.
6. The Display settings page **switches between the three views**, with the preview and the settings below following the
   choice. The choice is the view in use: it replaces the "Compact view" switch.
7. A− / A+ on the main window toolbar and the caption bar act on **the current view's** size.

## Non-goals

- Changing how Detailed and Compact look, or splitting their shared settings.
- The LAN caption page and the mobile app (already drawn this way).
- Sizing the caption window to its content: the window keeps the size the user gives it, as today.
- Live sync of caption settings between the extension's side panel and its overlay (a gap today for every caption
  setting; see Extension).

## Vocabulary

- **Surface**: the main window (`conversation`) or caption mode (`subtitle`), as in `DisplayCategory`.
- **View**: `expanded | compact | focus` in code and storage; shown as Detailed · Compact · Focus. The code keeps the word
  `expanded` for the Detailed view (its class names, tests and comments use it throughout); only the labels change.
- **Exchange**: one `Entry` of kind `exchange` (`lib/projection/types.ts`): one leg's source rows and translation rows,
  paired by the adapter or inferred (`pairing: stated | inferred | none`). An unpaired exchange has only one side.
- **Big line / small line**: in an exchange, the side the user chose to emphasise, and the other side.

## Look

### Main window, Focus view

```
┃ Me · 14:02                                ← head line (default): name and time, small and muted
┃ 下周三之前能交货吗？                      ← small line: source, 70 % of the big size, big colour at 58 %
┃ Can you deliver by next Wednesday?       ← big line: translation, 22 px, weight 500
┃ Other · 14:02
┃ It depends on the certification test results.
┃ 要看认证测试的结果。
```

- One block per exchange, in time order, newest at the bottom; the original above its translation, whichever is big, so
  new text always arrives below and nothing above moves.
- A 3 px bar at the block's left in the leg's colour (green: me, orange: the other side), or the person's shade on a
  labelled leg, as the Detailed avatar.
- **Head** (`header` setting, every block):
  - `label` (default): the name and the time on one small line above the block, the name in the bar's colour.
  - `none`: nothing; the bar alone tells the sides apart.
  - `avatar`: Detailed's row header (avatar, name, time).
  - `time`: the time alone, small, at the block's top right.
  The name is Detailed's (`Me` / `Other`, or `Speaker N` on a labelled leg); the time is the exchange's earliest
  `openedAt`, formatted as Detailed formats it. Every block gets its head, unlike Detailed's grouped rows: the owner
  picked it from mockups with one per block, and each exchange has its own time.
- No language badge, ear tags or replay button: those stay Detailed's.
- A side shown alone (the side's mode is "translation only" or "source only") is drawn as the big line.
- Notices (errors, warnings, info) are drawn as in the other views, as the system rows they are today.
- Scrolling, follow-latest and "Back to live" are those of the list today (`useFollowLatest`, `FollowDock`).
- Text is selectable: the new text classes join `src/styles/_selectable.scss`.

### Caption mode, Focus view

```
          It depends on the certification test results.        ← older exchange, faded to 45 %
                要看认证测试的结果。
               结果什么时候出来？                                 ← newest exchange
          When will the results be out?                         (32 px, centred)
```

- The newest **N** exchanges after the side filters (N = 1–4, default 2), pinned to the bottom of the bar, centred or
  left-aligned. Older ones are faded when "Fade older lines" is on. No head line.
- The newest exchange always shows its end: when it is taller than the room left, its start is cut and faded, as the
  Detailed rows do today (`max(40cqh, 2.8em)`, `column-reverse`, #652). When the N exchanges do not fit the bar, the
  oldest lose their top first.
- The bar keeps its size, position, always-on-top and lock behaviour. Its background colour and opacity come from the
  Focus view's own settings (`useSubtitleChrome` reads them while the view is Focus). The takeover's status line stays
  Detailed's, as today.
- A notice takes the place of an exchange, drawn small.

### Light theme

The main window's big colour follows the theme when unset (as `--conversation-translation-color` does today). Caption
mode's colours are its own and do not follow the theme, as today.

## Settings

Each surface keeps one `FocusViewSettings`. Defaults differ per surface.

| Field | Type / range | Main window | Caption mode | Notes |
|---|---|---|---|---|
| `mine`, `theirs` | `both · translation · source · none` | both | both | Focus's own; Detailed/Compact keep theirs |
| `header` | `label · none · avatar · time` | label | — | main window only |
| `emphasis` | `translation · source` | translation | translation | which side is big |
| `size` | 12–64 px, step 2 | 22 | 32 | the big line |
| `smallScale` | 40–100 %, step 5 | 70 | 65 | the small line, relative to `size` |
| `weight` | 400 · 500 · 700 | 500 | 500 | the big line; the small line is 400 |
| `bigColor` | colour or null | null = theme | null = `#ffffff` | |
| `smallColor` | colour or null | null = auto | null = auto | auto = `bigColor` mixed to 58 % |
| `dimMine` | boolean | off | off | my side's exchanges at 55 % |
| `lines` | 1–4 | — | 2 | caption mode only |
| `align` | `center · start` | — | center | caption mode only |
| `fadeOlder` | boolean | — | on | caption mode only |
| `bgColor`, `bgOpacity` | colour, 0–100 | — | `#000000`, 80 | caption mode only |

Shared with the surface's other views, not duplicated: readings (the surface's `showReadings` switch; readings are drawn on
the big line only), and caption mode's window behaviour (always on top, lock, bounds).

New-text highlight does not apply to the Focus view: fading older exchanges does that job.

## Data

### The view

`conversationDisplayStore` and `subtitleStore` each gain `view: 'expanded' | 'compact' | 'focus'` and `setView(view)`,
persisted as `settings.common.conversationDisplay.view` and `settings.common.subtitle.view`.

- When `view` has never been stored, it is read from the old `compactMode` (`true` → `compact`, else `expanded`).
- `compactMode` stays in the store as a derived value (`view === 'compact'`) so its readers keep working, and is still
  written (`compact` → true, otherwise false) so an older version of the app opens in Detailed or Compact.
- `setCompactMode(b)` stays as `setView(b ? 'compact' : 'expanded')` for its remaining callers (the dev previews).
- Readers that must tell three views apart (`MainPanel`, `SubtitleView`, `SubtitleBody`, `SubtitleBar`, `PanelToolbar`,
  `DisplayCategory`, `useSubtitleChrome`) move to `view`.

### The Focus view's settings

A small store, `focusViewStore`, holds `{ conversation: FocusViewSettings; subtitle: FocusViewSettings }`, one stored
object per surface: `settings.common.focusView.main` and `settings.common.focusView.caption`.

- `clampFocusView(raw, surface)` keeps each valid field, clamps numbers to range and drops anything else, falling back to
  the surface default (the pattern of `clampTurnDetection`). Unknown fields from a newer version are dropped.
- Setters update the store first, persist, and roll back on failure, as the display stores do.
- Hydrated with the other display stores in `routes/Home.tsx`, and by the extension overlay at boot
  (`subtitle-overlay-entry.tsx`).

## Components

- **`FocusExchange`** (new, memoised): one exchange as a big and a small line, with its head in the main window. Joins
  and trims each side's rows the way a bubble does; readings through the existing `RubyText` on the big line; the karaoke
  split (`played`) on the translation as `RowBubble` does today.
- **Main window**: a new **`FocusList`** next to `ConversationList`, which `MainPanel` draws for `focus`. It groups the
  visible entries by exchange (`displayItems` flattens them into rows, so the grouping is new: `focusItems` in
  `lib/view/focus.ts`) and draws `FocusExchange` blocks and notice rows with the list's own scroller class, follow logic
  (`useFollowLatest`), dock and `SystemRow`. The background stays the main window's, shared with the other views.
- **Caption mode**: `SubtitleBody` draws a new **`FocusCaptions`** for `focus`: the last N exchanges after the side
  filters, bottom-pinned, older faded, the newest one's end kept in view.
- **Still-changing text** (the pseudo-streaming work, designed in parallel): the source line's unsettled tail takes
  `.text-tentative`, coloured at `--tentative-strength` of the current colour. On an already light small line 55 % is too
  faint, so the Focus view sets `--tentative-strength` on its own container (75 % to start; checked on dark and light
  backgrounds). Whichever of the two lands second wires `Row.stableEnd` into `FocusExchange`; neither rewrites
  `RowBubble` or `Stretch`.

## Controls

### Display settings page

- The header row: the surface switch (Main window · Caption mode) on the left; **View: Detailed · Compact · Focus** on
  the right (a segmented control). Picking a view sets that surface's `view` at once and swaps the preview and the rows
  below. The "Compact view" switch row goes.
- Detailed or Compact: today's rows, under one line saying that the two views share them.
- Focus: the rows of the table above, in that order; colour rows reuse the popover's palette (eight presets and the
  custom picker), with "Follow theme" / "Default" and "Auto (big colour, lighter)" as first chips; the readings row as
  today.
- The preview draws the Focus view with the same `FocusExchange` / `FocusCaptions` the surfaces use, over the page's
  three sample exchanges.
- The category's search words gain "focus view", "detailed" in every language.

### Main window toolbar and caption bar

- The Expanded/Compact toggle becomes a **view button** that cycles: each click goes to the next view (Detailed →
  Compact → Focus → Detailed). It shows the current view's icon, and its tooltip and accessible name say both the view in
  use and the one a click goes to ("View: Detailed (click for Compact)"), since the icon alone cannot. (A three-item menu
  was built first; one click per switch was preferred in review.)
- A− / A+ change the current view's size: the shared text size in Detailed and Compact, the big line in Focus.
- The side-mode buttons on the toolbar and the caption bar act on the current view's `mine` / `theirs`, and so does the
  export menu's starting scope on the toolbar.
- The gear popover shows the current view's colours: in Focus, the big and small colours, the small size and, in caption
  mode, background and opacity; the full set stays on the Settings page.

## Extension

- The side panel is the main window and the page overlay is caption mode; both get the Focus view.
- The overlay only receives the newest 30 entries (`OVERLAY_ENTRIES`), far more than the four the view can show.
- The side panel and the overlay iframe keep separate copies of the caption settings and the overlay reads them once at
  boot; a change made on one side reaches the other on the next open. That holds for every caption setting today and is
  left as it is; a `chrome.storage.onChanged` listener for the display keys would fix it and can follow separately.

## Copy

- The two existing views are renamed wherever they are shown: "Expanded view" → **Detailed**, "Compact view" →
  **Compact** (zh 展开视图 → 详细, 紧凑视图 → 精简), in every locale.
- New keys under `settingsPage.display.*` (view, views, the shared-settings line, the Focus rows and their choices),
  `displayView.*` (the view names and the view button's tooltip), in all 30 locales (`locales.consistency.test.ts`).

## Testing

- **Stores**: `view` from a stored `compactMode`; `compactMode` written alongside; `clampFocusView` (range, invalid
  values, unknown fields, per-surface defaults); setters roll back on failure.
- **`FocusExchange`**: emphasis, a side shown alone drawn big, unpaired exchanges, readings on the big line only, the four
  heads, selectable classes.
- **Main window list**: grouping by exchange, notices in place, follow-latest unchanged, `dimMine`.
- **`FocusCaptions`**: last N after side filters, fade, alignment, the newest exchange's end kept.
- **Settings page**: the view control sets each surface's view; the rows swap; the shared line under Detailed/Compact;
  the existing tests that click the "Compact view" switch move to the control.
- **Toolbar and caption bar**: the view button steps through the three views; A−/A+ act on the current view.
- **E2E**: switch to the Focus view in Settings, run a fake session, see the head, big and small lines in the main window
  and in caption mode.
