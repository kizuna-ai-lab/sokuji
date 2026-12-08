# Settings page on a wide window

## Why

On a full-screen 1920×1080 window the settings page leaves up to half of the window empty. Every category's header and
body are capped at 720px (plus 28px padding each side), as the mock drew them, and sit against the navigation on the
left. The window grows; the content does not, so everything to the right of it is blank.

## Decisions already made (owner, 2026-12-07)

The owner chose from sketches of every option, each a CSS layer over the real app at 1920×1080.

- **Layout C, after Magpie.** The navigation stays as it is, fixed against the window's left edge. Every category's
  content is one column of the same width, 1200px, centred in the space to the navigation's right. Switching
  categories moves neither the navigation nor the title's left edge.
- **C2b for rows of a name and one control.** Lists where each row is a name (and a line under it) with one switch,
  select or button keep a readable width of 760px inside the 1200px column, controls on the right. On a 1200px row the
  name and its switch would be about 1100px apart.
- **Display stays stacked.** The preview stays above the settings, as today; the two are not side by side, however
  wide the window.
- **Grouped boxes** (from a second Magpie screenshot): each group of name-and-control rows sits in a rounded box with
  a slightly raised background and rules between its rows, the style Audio's speech card and the Models page's lists
  already use.
- **Display and Audio narrowed too:** they follow the same 760px rule as General.
- Rejected: A (navigation and content centred together as one block, content still 720px); B (one wider centred
  frame, Display in two columns); C2a (a fixed 420px name column with the control right after it, rules still 1200px
  long); a 1200px grouped box with controls at the far right (brings the 1100px gap back).

## Revised (owner, 2026-12-08)

On the built page the two widths (760px for the name-and-control categories, 1200px for the rest) made the column's
right edge jump when switching categories. From shots of every category at 760, 900 and 1000px, the owner chose one
width for all of them: **900px**. It replaces the 1200px column and the 760px rule above, and Goals 1 and 4 read with
900px. A name and its control can now be up to about 870px apart in a box, more than Goal 3's 700px; the owner accepted
that for one steady column. 900px is a maximum: a 1280×800 window fits it beside the navigation, a narrower window
narrows it.

## Goals

1. On a wide window the content column is at most 1200px and centred in the space right of the navigation; the empty
   space is split evenly on both sides of it.
2. The title's left edge and the navigation stay put when switching categories, and when a category starts or stops
   scrolling.
3. In a list of settings, a setting's name and its control are never further apart than they are today (about
   700px). The accounts list is not a list of settings: its rows are services, each with tags and a status line, and
   the owner reviewed it at full width in sketch C.
4. Content that has real use for width — the word list's table and text boxes, the accounts list, the line-up's stage
   cards, the models' cards — uses the full 1200px.
5. Nothing changes in the narrow form (windows below 768px).

## Layout rules

### The column

- `.settings-page__content header` and `.settings-page__body` change from `max-width: 720px + 2 * 28px` to
  `max-width: 1200px + 2 * 28px` with `margin-inline: auto`. Padding stays 28px.
- `.settings-page__content` gets `scrollbar-gutter: stable`. Without it a category tall enough to scroll gains a
  scrollbar and the centred column moves about 5px left, so the title jumps when switching between a short and a long
  category.
- The intro line under the title keeps its 560px cap.

Below a 1480px window (224px navigation + 1256px column) the column simply fills the space, as today's does below
1000px. So a 1280px window shows a column of about 1000px: wider than today's 720px for the wide content, the same 760px for
name-and-control settings.

### The readable width

One SCSS variable, `$settings-readable: 760px`, is the most a block of name-and-control settings may take. It
**includes** the block's border and padding (`box-sizing: border-box`), so a grouped box, a stacked preview and a
plain list that all carry it end on the same line.

| Category | Gets the readable width | Uses the full column |
|---|---|---|
| Line-up | — | everything (language pickers, stage cards) |
| Words | — | everything (table, text boxes, coverage table) |
| Accounts | — | the account list |
| Models | — | tabs and model cards |
| Audio | the whole category: microphone block and the speech card | — |
| Display | the whole category: surface switch, preview, rows | — |
| History | the list and its subheadings | — |
| General | the lists, their subheadings and the help links | — |

Audio's body today is a fragment; it gets a root `div.audio-category` so the rule has something to hold on to.

### Grouped boxes

- `.general-list` (General's two groups, History's list) and `.display-category__rows` take the existing box style:
  `padding: 0 12px`, `border: 1px solid $border-subtle`, `border-radius: 8px`, `background: $bg-surface` — the same
  values as `.speech-card` and `.models-group__list`, so all boxes on the page look alike. The `border-top` the list
  has today goes; the last row's `border-bottom` goes too, since the box's edge closes the list.
- Audio's speech card is already a box and gets no second one.
- Display's preview is a box already and stays outside the rows' box.
- The search jump hint (`.general-row.highlight`) is checked inside a box: the hint must still sit on the row it marks
  and not be clipped by the box's radius.

## Not included

- **Whole-row hover highlight.** It was suggested to help with the 1100px gap; at 760px the gap is the same as today,
  so it is not needed. It can be added later on its own.
- **Moving switches to the left of their names** (as Magpie does for a single switch). Our lists mix switches,
  selects and buttons; moving only the switches would leave two alignments in one list.
- Display side by side, and anything else from options A and B.

## Testing

- Style tests in the existing `*.styles.test.ts` way (compile `SettingsPage.scss`, assert on rules): the column's
  1200px cap and `margin-inline: auto`; `scrollbar-gutter: stable` on the content; the readable width on each
  category root in the table (a box inside a root fills it border-box); the box style on `.general-list` and `.display-category__rows`
  and no box on `.speech-card`'s contents. The existing nav-alignment tests must still pass.
- Screenshots of the built app (local E2E run, not committed) at 1920×1080, 1280×800 and 1024×768, every category, dark
  and light, Chinese and English: the column centred, title edge not moving across categories, boxes ending on the
  760px line, nothing clipped. Also a search that jumps to a row inside a box.
- Keyboard: Tab order through General and Display is unchanged, and focus rings inside a box are not clipped.
- Unit tests and type check as usual; OCR review before the pull request.

## Files

- `src/components/SettingsPage/SettingsPage.scss` — the column, the gutter, the readable width, the boxes.
- `src/components/SettingsPage/DeviceCategories.tsx` — Audio's root `div.audio-category`.
- A new `src/components/SettingsPage/wideLayout.styles.test.ts` for the style tests.
