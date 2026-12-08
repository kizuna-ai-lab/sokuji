# Session and audio on one settings page: design

**Status:** owner-approved design of 2026-12-08, written up for building; amended the same day when the owner moved
every session switch onto the drawing (§6.6, §6.7).
**Branch:** `feat/session-audio-page`, from main `a8720524d`.
**Inputs:** the owner-approved Chinese design document and its mockups (kept outside the repository), and two read-only
code surveys of the settings page and the line-up. Code references below are `file:line` at `a8720524d`.

## 1. Why

- In "Languages and line-up" the user wants "hear" for the other side's translation, but the option is greyed. The
  reason (the whole system's sound is being captured) is fixed in another category, "Audio", at the bottom of the page,
  and the reason's button (`LineUpCategory.tsx:579`, `openAudio`) goes to the "Translation I hear" row, which is greyed
  for the same reason.
- The other side's source list is read once at start-up (`routes/Home.tsx:38`) and on the three refresh buttons only
  (`audioStore.ts:445-641`), so a meeting app opened later is not in it.
- The root cause: how this session is put together (the line-up) and the devices it uses (audio) are on two pages but
  constrain each other.
- Two more problems surfaced in the same discussion and are fixed here: there is no way to transcribe without
  translating, and the provider lists offer every service, including ones the user cannot use without a key.

## 2. Owner decisions (binding)

| Decision | Source |
|---|---|
| "Languages and line-up" and "Audio" become one category. Only the structure changes: today's styles are kept, the drawing is today's audio drawing extended, and the "I say …, the other side hears/reads …" sentence keeps its style | owner, 2026-12-08 |
| Top to bottom: the translation mode, the sentence, the drawing, then two tabs, "Line-up" and "Audio" | owner, 2026-12-08 (approach chosen from five) |
| The drawing's translate box follows the line-up: transcription and translation as two boxes, or one "Transcribe + translate" box when one service does both, or one box when one service does all three (KizunaAI's Qwen). Boxes say the stage name only; the service is in the hover tip | owner, 2026-12-08 |
| A notes box between the two rows, fed by a line from each side's transcription (notes are written from the original text) | owner, 2026-12-08 (the switches mockup) |
| Clickable parts completed: stage boxes and notes go to their cards in "Line-up"; "Virtual microphone" and "My playback device" go to their settings in "Audio". A side the mode does not use stays dimmed but readable and clickable | owner, 2026-12-08 |
| Colour scheme C (§6.5): on = green outline and line with a faint green fill; off = grey dashed, dimmer name; needs fixing = soft amber outline, faint warm fill, amber ⚠. One soft grey-white for every name and line label; a reason such as "not in effect yet" stays readable. Green means "configured on", not "session running". Hover and focus keep today's green and underline. Dark-theme trial values; the light theme follows the same roles with its own colours | owner chose C, 2026-12-08 |
| When "hear" is greyed because the whole system is captured: the reason stays where and as it is; its button becomes "Change the other side's audio" and goes to the Audio tab at the other side's source, highlighted; the drawing marks the source box amber and dashes the "Translation I hear" line. The user's "hear" is kept and takes effect once an application is the source. Sokuji never changes the source itself | owner, 2026-12-08 |
| The source list is read again each time it is opened | owner, 2026-12-08 |
| Transcription only is built: the drawing's "Translate" switch, off = transcribe only (it was first planned above the stage cards); translation and speech cards say "not used this time" and are drawn dashed; only services that can transcribe on their own are offered; the sentence keeps only who speaks what; not available with face-to-face (greyed, with the reason) | owner, 2026-12-08 |
| Every on/off of the session sits on the drawing, on the line it controls: Translate on transcribe → translate (one switch, drawn on both rows); each side's speech on translate → speech ("the other side hears" / "I hear"); "I hear it too" and "Passthrough" on their branch lines; "Live" and "After" notes inside the notes box. A service doing several stages carries the switch on a divider inside its box. A switch that cannot be used is greyed with a lock and its reason | owner, 2026-12-08 (switches mockup; "all" chosen) |
| The switches that exist today stay where they are (the sentence's hear/read, the Audio tab's rows, History and notes' two notes rows) and stay in step with the drawing: the same setting, the same greyed rule and reason | owner, 2026-12-08 |
| Where the drawing's place is under 640 px wide (a settings window under about 920 px; always in the extension), the same place shows a list of the same switches instead | owner, 2026-12-08 |
| Generating speech and sending it out stay one switch per side; no separate switch on speech → output | owner, 2026-12-08 (not objected to) |
| Provider lists: a service that needs the user's own key and has none, and a compatible service with no address, are not listed. KizunaAI is always listed, first, labelled "One-stop · no key". The current choice stays listed with its missing-key note. This-device, This-device (Native), Edge and Bing are listed. A last line says the others appear once set up in Accounts and keys. This replaces the 2026-11-22 rule ("a service not set up yet stays a choice") | owner, 2026-12-08 |
| KizunaAI's strengths are written per hosted combination, from today's text, each checked against what the service really does. "Detects which language I speak" goes into the Soniox one with its condition (only while only my side is translated) | owner, 2026-12-08 |
| Not built: the large "KizunaAI one-stop" card, the "custom combination" entry, and the wrapping drawing for narrow windows | owner, 2026-12-08 |

## 3. Approaches considered

| Approach | Outcome |
|---|---|
| Keep two pages; a small panel beside the greyed "hear" to change the source | rejected by the owner: not elegant |
| Exclude Sokuji's own sound from whole-system capture | rejected by the owner: wrong direction |
| One page whose drawing is the tab bar | not chosen: passthrough hangs on a line nobody thinks to click |
| Two pages with the same structure, mode and drawing on both | not chosen: two pages that look the same are hard to tell apart, and a part on the other page still needs a page jump |
| **One page: mode, sentence and drawing on top, two tabs below** | **chosen**: the drawing finds a setting by the flow, the tabs by name; both reach the same place |

## 4. Goals, non-goals, anti-goals

**Goals**
- One category, "Session and audio", replaces "Languages and line-up" and "Audio".
- From the greyed "hear", one click reaches the control that fixes it, on the same page.
- The drawing shows the session as the line-up builds it, and every part with a setting takes you there.
- Every on/off of the session can be found and flipped in one place: on the drawing, or the switch list where the drawing
  does not fit.
- A session can transcribe without translating, with the services that can.
- The provider lists offer what the user can actually use.

**Non-goals**
- Restyling anything beyond the colour scheme of the drawing and the new pieces listed here.
- The narrow-window drawing; the one-stop card; the custom-combination entry.
- Separate switches for generating speech and for sending it out (e.g. speech for me only).
- Removing or restyling today's switch rows; they only share their logic with the drawing.
- Transcription only together with face-to-face (no service that transcribes alone supports it today).
- Any change to the setup wizard's lists (keys are entered there), to the Accounts page, or to pricing: a hosted
  transcription-only session asks for the same session as today's Soniox-transcribing-beside-another-translator plan.
- Sokuji choosing the other side's source by itself, in any situation.

**Anti-goals (a failure even if it works)**
- A navigation link that opens the page but does not land on its control because that control sits in the other tab.
- An automatic refresh of the source list that switches the user's chosen application back to whole-system capture.
- A transcription-only session that silently runs as something else (face-to-face asked for but ignored, a provider
  that translates anyway, a transcript area left blank).
- A keyed provider that is missing from a list for good because its stored settings had not loaded yet.
- A switch on the drawing that shows or allows something its row elsewhere does not (one on, the other off; one
  locked, the other not).

## 5. The page

### 5.1 Category and sidebar

- One category replaces `lineup` and `audio` in `CATEGORIES` (`SettingsPage/categories.ts:34-48`), in the `session`
  group, first in the list (it stays the wide form's default). Title: "Session and audio" / 「会话与音频」.
- `lockedInSession: 'partly'`. Search words: the union of both categories' `words` and of both `settingsPage.words.*`
  strings in every locale.
- No page intro. The Audio tab starts with today's audio intro (`settingsPage.intro.audio`), which is about that tab.
- The "devices" group keeps only Display; its heading is unchanged.
- The ids `lineup` and `audio` are hard-coded only in `SettingsPage.tsx:35-57` (`CATEGORY_BODIES`, `TITLES`, `INTROS`).
  Everything else navigates by target string. Whether the merged category keeps the id `lineup` is the builder's call.

### 5.2 Top to bottom

| Part | Today | After |
|---|---|---|
| Translation mode (`AudioModeSwitch`) | first child of both categories (`LineUpCategory.tsx:593`, `DeviceCategories.tsx:47`) | once, at the top |
| Other side (`OtherSideChoice`: "In a meeting" / "Beside me") | only in the main panel's mode popover, the Audio tab's "Other's audio" section and the setup wizard | under the mode switch, shown in Both when the service offers face to face or a stored "beside me" is refused (one rule, `choiceShown`), locked with the mode switch. The Audio tab's one is kept; both are the same setting (owner, 2026-12-08) |
| The sentence (`ProviderLanguages` → `LanguagePairSection`) | `LineUpCategory.tsx:594-600` | under the mode; unchanged except the reason button (§7) and transcription only (§8) |
| The drawing (`SoundFlow`) | inside the Speech section, `SpeechOutputSection.tsx:197-209` | under the sentence, above the tabs (§6); the switch list in its place where it does not fit (§6.7) |
| Tabs "Line-up" 「会话组成」 and "Audio" 「音频」 | none | new (§5.3) |
| Line-up tab | the rest of the line-up body: speech mode (`SpeechSection`), the stage cards, the notes card | same order, same styles |
| Audio tab | `AudioDeviceSection`, `SpeechOutputSection` (without the drawing), `SystemAudioSection` | same order, same styles, same lock props as `AudioCategory` passes today (`DeviceCategories.tsx:41-52`) |

### 5.3 Tabs

- The look of `models-tabs` (`ModelsPage.tsx:359-368`, `SettingsPage.scss:773-796`), with the name only (no meta line).
- Keyboard: Left/Right/Home/End move between the tabs, as `Settings/shared/TabBar.tsx:23-52` does.
- The Line-up tab is shown when the category opens, unless a navigation target names the Audio tab. The user's own
  pick holds while the category stays open.
- The inactive tab's content need not be mounted. If it is not, the hooks it held stop with it; the top part must not
  depend on them (the drawing reads its own data, §6.1).

### 5.4 Navigation, tour, search

- Every target in `TARGETS` (`categories.ts:53-102`) that lands in `lineup` or `audio` lands in the merged category and
  names its tab. Targets in the top part (`languages`) name no tab.
- A target in the tab not shown switches the tab first, then the page scrolls and highlights as today. The anchor
  lookup runs 150 ms after the category opens (`SettingsPage.tsx:116-121`) and clears the target when the element is
  missing, so the switch must happen before that, the way `ModelsPage.tsx:122-128` switches on the store's target.
- New targets (each with its `#<anchor>-section` element):

| Target | Tab | Element |
|---|---|---|
| `participant-source` | Audio | the source picker row in `SystemAudioSection.tsx:116-127`; when there is no picker (extension, no sources) it resolves to `participant` |
| `speech-playback` | Audio | the default playback device row, `SpeechOutputSection.tsx:212-231` |
| `lineup-translation`, `lineup-speech` | Line-up | the stage card that holds that stage (as `lineup-transcription` does, `LineUpCategory.tsx:724`) |
| `lineup-notes` | Line-up | `#lineup-notes-section` (`LineUpCategory.tsx:756`, Electron only) |

- `lineup-transcription` keeps its meaning. A card holding several stages answers to each of its stages' targets.
- The tour's steps (`Tour/steps.ts`: microphone, monitor, participant source, models) reach their anchors through
  their targets, so they switch the tab the same way. `ANCHOR_CATEGORY` / `categoryHolding` (`categories.ts:109-120`,
  used only by `Tour/steps.settingsPage.test.ts`) name the merged category.
- Search filters the sidebar only, as today; it does not pick a tab.

### 5.5 During a session

Each part keeps today's locks:
- mode switch and sentence: locked as today (the sentence's hear/read words keep their own rules);
- the "Other side" choice under the mode switch: locked with the mode switch (§5.2);
- Line-up tab: everything locked (the single `locked` prop, as today);
- Audio tab: partly locked exactly as `AudioCategory` locks it today (microphone only in Other mode, source by mode
  only, playback speed and "Translation the other side hears" by the session);
- the drawing: its boxes and labels always navigate; each switch on it (and in the switch list) is locked exactly when
  its row elsewhere is (§6.6).

The page-level line while a session runs (`settingsPage.lockedLine`) stays.

### 5.6 Narrow windows, extension, face-to-face

- The drawing is drawn where its place is at least 640 px wide and not in the extension; otherwise the switch list takes
  its place (§6.7). This replaces "hidden in the narrow form" (`SettingsPage.scss:1066`). The width is the drawing's
  place, measured, not the window's form: a narrow-form window wider than about 700 px can show it, and a wide-form
  window under about 920 px shows the list.
- In face-to-face the drawing is not drawn, as today (`SpeechOutputSection.tsx:198`); the switch list takes its place.
- Face to face is chosen under the mode switch at the top of the page (§5.2), and still in the Audio tab's "Other's
  audio" section; the order stays mode, other side, sentence, then the list (owner, 2026-12-08).
- The reason and its button are in the sentence, so they show with the list too.
- The notes box, and the list's notes group, appear only where the notes card does (Electron).

## 6. The drawing

### 6.1 Placement and data

- It moves out of `SpeechOutputSection` to the top part. Its inputs come from hooks the Speech section reads today
  (`useHearingRows`, `useVbCablePresence`, the passthrough fields of `useAudioContext`, the turn mode, the platform,
  face-to-face; `SpeechOutputSection.tsx:119-136`) plus the plan's units (§6.2) and the switches (§6.6). Whether the
  drawing reads them itself or a small wrapper does is the builder's call.
- The figure caption stays ("Where the sound goes. Lit lines are on now …"); its wording may be adjusted to the
  colour scheme.

### 6.2 Stage boxes

- Today each side draws "Translate" then "Speech" (`SoundFlow.tsx:119-120, 136-137`). After: one box per unit of the
  composed plan, that is, as the session will actually run, which is what the owner's examples describe:
  - KizunaAI (Soniox) on all three stages: "Transcribe + translate", then "Speech" (two units);
  - KizunaAI (Qwen): one "Transcribe + translate + speech" box (one unit, `lib/plan/compose.ts:50-65`);
  - This device doing all three: one box, as it runs one unit (`providers/localInference/provider.ts:62-81`);
  - Soniox transcribing, Bing translating, Edge speaking: three boxes.
  "Speech" keeps today's label 「生成语音」. The cards keep their own grouping (`LineUpCategory.tsx:419-428`); the two
  may differ, and a merged box goes to the card holding its first stage.
- With no plan (the line-up is refused, or providers' settings are still loading): one box per stage.
- With transcription only on: a "Transcribe" box for the transcription unit, then "Translate" and "Speech" boxes drawn
  off, one per stage, whatever the kept line-up's grouping (the owner-approved transcription-only mockup).
- The boxes keep the order transcribe → translate → speech, so merging or splitting never moves a box to the other
  side of another. The view box grows from 660 to 720 units (the settings body's widest content, so the drawing shows
  at its own size in the default 1200 px window) and to about 206 high; the layout is §6.6's.
- Each box's hover tip names its service (e.g. "Transcribe · KizunaAI (Soniox)") along with where it goes.
- Lines inside a side: the line into speech follows that side's speech switch, as `mineSpeech` / `theirSpeech` do
  today. With all three stages in one box there is no inner line; the outgoing line still follows the switch.

### 6.3 Notes box

- Between the two rows, under the transcription boxes, with a line into it from each side's transcription (notes are
  written from both sides' original text). A feed line is on while notes are on and its side is used.
- On while live notes or notes after a session are switched on (`settingsStore.ts:83-87`), off otherwise. The drawing
  does not run the notes service's readiness check; the card shows that. Clicking its name goes to `lineup-notes`.
- It holds the two notes switches, "Live" 「实时」 and "After" 「会后」 (§6.6).

### 6.4 Clickable parts

| Part | Goes to |
|---|---|
| My microphone | `microphone` (today) |
| The other side's voice | `participant` (today); `participant-source` while it is marked amber (§7.2) |
| Transcribe / Translate / Speech box (or a merged box) | `lineup-transcription` / `lineup-translation` / `lineup-speech`; a merged box goes to its first stage's card |
| Notes | `lineup-notes` |
| Virtual microphone → the other side | `speech-other-hears` (the row that shows the virtual microphone, `SpeechOutputSection.tsx:250-256`) |
| My playback device | `speech-playback` |
| The four line labels | today's targets (`speech-other-hears`, `speech-me-too`, `speech-passthrough`, `speech-i-hear`) |

Every part goes there whatever its state and whichever side is dimmed, as today (B-27). A switch on the drawing flips
its setting and never navigates; clicking a box or label never flips anything.

### 6.5 Colour scheme C

| Part | On | Off | Needs fixing |
|---|---|---|---|
| Box | primary green outline, faint green fill (about 10 %) | grey dashed outline, no fill | soft amber outline, faint warm fill (about 10 %), amber ⚠ icon |
| Name in a box | soft grey-white | dimmer secondary grey, still readable | soft grey-white |
| Line | primary green | grey dashed | grey dashed |
| Label on a line | soft grey-white | dimmer secondary grey | a reason such as "not in effect yet" in readable secondary grey |

- Dark-theme trial values: green = the primary colour (`#0fbb8f`), amber `#C4A46B`, grey-white `#e0e0e0`, readable
  reason grey `#bdbdbd`. The light theme gets the same roles with its own values, chosen when built and shown to the
  owner.
- Values come from theme tokens (`styles/_tokens.scss`), not literals in the drawing; the amber is a new token.
- Green means the part is configured on, not that a session is running or sound is flowing.
- Hover and keyboard focus keep today's rule (`SettingsPage.scss:1053-1063`: primary colour and underlined name). Since
  lit boxes are now green, the underline is what tells focus apart.
- A side the mode does not use keeps `opacity: .3`, and its parts are drawn off.

When each part is on (the rules of the owner-approved mockups):

| Part | On when |
|---|---|
| My microphone | my side is used and the microphone is on |
| The other side's voice | the other side is used and its input is on; amber per §7.2 |
| Transcribe, Translate, or a merged box | its side is used and the stage runs (translate is off with transcription only) |
| Speech box | its side is used and its speech switch is on ("Translation the other side hears" for mine, the effective "Translation I hear" for theirs) |
| A box holding all three stages | its side is used; the line out of it follows the speech switch |
| Virtual microphone → the other side | there is a virtual microphone and something goes into it (the translation the other side hears, or passthrough) |
| My playback device | something plays there (the translation I hear, or "I hear it too") |
| Notes | §6.3 |
| Line transcribe → translate | its side is used and Translate is on |

Only the other side's voice is ever amber. A stage box does not show its service's readiness (key, sign-in, model);
the card below does.

### 6.6 Switches on the lines

Each switch is a small toggle drawn on the line it controls (the owner-approved switches mockup). Every one sets the
same stored setting as the control that exists today, so the two always agree.

| Switch | On the line | Setting it flips | Today's control, which stays |
|---|---|---|---|
| Translate 「翻译」 | transcribe → translate, on both rows | `!transcriptionOnly` on the line-up (§8.2) | none (new) |
| The other side hears 「对方听到」 | translate → speech, my row | `textOnly` (`setTextOnly`) | the sentence's hear/read for the other side; Audio "Translation the other side hears" |
| I hear 「我听到」 | translate → speech, their row | `participantSpeech` (`hearing.toggleThem`) | the sentence's hear/read for me; Audio "Translation I hear" |
| I hear it too 「我也听」 | the branch from my speech to my playback device | `hearing.toggleMe` | Audio "I hear it too" |
| Passthrough 「原声直通」 | the line from my microphone to the virtual microphone | `toggleRealVoicePassthrough` | Audio "Passthrough" (its volume stays there; the line label still shows the percent and goes to it) |
| Live 「实时」, After 「会后」 | inside the notes box | `liveNotes`, `notesAfterSession` via `setNotesSwitch` | History and notes' two notes rows |

- **One rule per switch, shared.** Whether a switch is on, whether it can be changed, whether it is dimmed, and the reason
  shown are computed once and used by the drawing, the switch list and the existing control. Today's rules are the
  ones kept (`SpeechOutputSection.tsx:233-336`, `HistoryCategory.tsx:58-76`, the sentence's `theirs` / `mine` choices).
  In particular "I hear" shows what the row shows today (`themOn`), so during the whole-system conflict it is off and
  locked with that reason while the line says "not in effect yet" (§7.2).
- **Translate.** One switch: drawn on both rows, both move together and hovering either lights both. Only one of the
  two is a focusable `switch` for keyboards and screen readers (on the first row the mode uses); the other is a mirror
  that a pointer can click. It can always be turned back on outside a session. It is greyed, with a lock and the reason,
  only for turning it off: face-to-face asked for (§8.5), or a current transcriber with no transcription-only unit
  ("This service translates as soon as it connects, so it cannot transcribe only. Choose a transcriber that can.").
  Locked in a session with the rest of the line-up.
- **No switch on speech → output.** The line from speech to the virtual microphone or the playback device follows the
  side's speech switch, as today.
- **Notes.** Turning a notes switch on for the first time shows today's once-only explanation (`NotesConsent`) under
  the drawing or the list, and the switch turns on only once it is accepted, exactly as on the History page. The logic
  moves out of `HistoryCategory` into one hook both use.
- **Looks.** A pill about 26 × 14 units: on = primary green with a light knob at the right; off = dark track, grey
  outline, knob at the left. Dimmed (the choice is kept but not in effect, e.g. "the other side hears" while Translate
  is off): the same pill at about 45 % opacity. Only the pill fades: the line it sits on stops at its ends, as at
  every other switch, and never shows through it (owner, 2026-12-08). Locked: dimmed, with a small lock drawn inside
  the pill in place of the knob, on the switch's own row (owner, 2026-12-08); its reason is the hover tip and is
  linked with `aria-describedby`. Keyboard focus draws today's focus ring around the pill.
- **Merged boxes.** Where one service does several stages, a dashed divider separates the stages inside its box and the
  switch sits on it; each stage's part of the box is drawn on or off by itself. Positions never move with the service.
- **Accessibility.** Each switch is `role="switch"` with `aria-checked`, named by the switch's name (e.g. "Translate"),
  toggled by Space and Enter, in the tab order after the box it follows.
- **Geometry (720 × ~206 units), from the mockup:** rows at y 34 and 164 (boxes 34 high). Source box x 6–102;
  transcribe 128–188; Translate switch at 213; translate 238–298; speech switch at 323; speech 348–416; the output line
  416–560 with its label; output box 560–714. Passthrough runs above my row at y 14 with its switch at x 260 and the
  label under the line. "I hear it too" leaves my output line at x 474, runs at y 116 to x 640 and down into my
  playback device, its switch at x 574. The notes box is x 128–298, y 102–130, fed at x 158 from both transcribe boxes,
  "Live" at x 214 and "After" at x 274. The builder may adjust by a few units; not the order or the rows.

### 6.7 The switch list

Where the drawing is not drawn (§5.6), the same place shows the same switches as a short list (mockup ⑥):

| Group | Switches |
|---|---|
| Both sides 「两边」 | Translate, with the hint "Off = transcribe only" 「关掉＝只转写」 |
| What I say 「我说的」 | The other side hears · I hear it too · Passthrough |
| What the other side says 「对方说的」 | I hear |
| Notes 「纪要」 (Electron) | Live · After |

- The same states, locks, reasons and consent flow as §6.6; the toggles are the app's existing `ToggleSwitch`.
- Face to face, "I hear it too" and "Passthrough" are left out (their rows are, `SpeechOutputSection.tsx:259, 273`), and
  the speech items take their rows' face-to-face names ("… translation plays on").
- Navigation targets that point at the drawing are not needed: the list has no boxes.

## 7. "Hear" greyed by whole-system capture

### 7.1 The sentence

- The reason text and its place stay (`LanguagePairSection.tsx:277-290`).
- When the "mine" reason is the whole-system one (`LineUpCategory.tsx:566`, `audioPanel.blockedWholeSystem`), the button
  says "Change the other side's audio" 「改对方的声音」 and goes to `participant-source`. Every other reason keeps today's
  "Audio settings" button and target.
- During a session the reason is "Fixed for this session; stop it to change." as today (it takes precedence,
  `LineUpCategory.tsx:563-568`).

### 7.2 The drawing

- While the sentence shows the whole-system reason, "The other side's voice" box is drawn amber with ⚠ and goes to
  `participant-source`.
- If the user's stored choice is "hear", the "Translation I hear" line is dashed and labelled
  "Translation I hear · not in effect yet" 「我听到的翻译 · 还没生效」 in the readable reason grey. If the stored choice is
  "read", the line is simply off.
- The "I hear" switch shows what its Audio row shows: off and locked, with the whole-system reason (§6.6).

### 7.3 The choice is kept

- Nothing changes the stored "hear" choice (`routingStore.participantSpeech`) because of the source. Once an
  application is the source, `recaptured` turns false (`useHearingRows.ts:32`, `participantSource.ts:60-63`) and the
  stored choice takes effect, as the code already does.

### 7.4 Reading the source list again

- The list is read again when the source picker is about to open: on pointer entering it, on focus, and on the keys
  that open it. Reading starts before the popup opens, and the list changes when the read is applied: a popup that
  opens while the read is still running shows the list of before. No read is made within three seconds of a read that
  updated the list (`PARTICIPANT_SOURCES_FRESH_MS`, `stores/audioStore.ts`): one opening fires several intents. An
  application started within those seconds appears when a later read or refresh applies a list that holds it; the
  window holds back reads only, so a refresh can apply such a list before it ends. A read is not applied when a
  refresh started or applied a list meanwhile: the list stays as that refresh leaves it. A read that fails keeps the
  list and the choice shown and does not count as a read, so the next intent reads again.
- Also when the Audio tab is shown and when a jump to `participant-source` lands.
- Only the source list is read (`listSystemAudioSources`, `lib/audio/devices.ts:140-156`), not the heavy
  `refreshDevices`, and the refresh buttons do not spin for it. One read at a time; requests while one runs are
  folded into it.
- **An automatic read never changes the choice.** If the chosen application is missing from the fresh list (it may
  simply not be playing at that moment), it stays chosen and stays listed. While the whole system stands in for a
  saved application that was missing, a read that lists the application again keeps the whole system and the saved
  key. `setParticipantSources`' reset to the whole system, and its return to the saved application, stay only for
  start-up and the refresh buttons.
- `DeviceSelect` (`Settings/shared/DeviceSelect.tsx:14-33, 60-67`) has no hook for any of this today; it gains one,
  used by the source picker only.

## 8. Transcription only

### 8.1 What the user sees

- The drawing's Translate switch (§6.6), or the list's (§6.7); off means transcribe only. There is no switch in the
  Line-up tab.
- Translate off:
  - the translation and speech cards show the existing "Not used this time" state (`settingsPage.lineup.state.notUsed`,
    「本次不使用」) with a line saying the session only transcribes and how to translate again; their selects stay usable and keep their choices
    for when Translate is turned back on (as the speech card's "not used" state does today, `LineUpCategory.tsx:582-589`);
  - the drawing draws translate and speech dashed, and nothing goes into the virtual microphone; the speech, "I hear it
    too" and passthrough switches keep their choices, dimmed; original text and notes go on as usual;
  - the transcription card lists only services that can transcribe on their own (§8.3);
  - the sentence keeps only who speaks what: "I speak Japanese" in Me mode, "the other side speaks English" in Other
    mode, both in Both mode. The hear/read words and the target language are folded away;
  - the Audio tab's three speech rows ("Translation the other side hears", "I hear it too", "Translation I hear") are
    greyed with the same short reason.
- With face-to-face asked for (mode Both and "beside me"), Translate cannot be turned off: greyed with its reason
  (§6.6).

### 8.2 Stored state

- One boolean on the stored line-up (`lib/lineup/types.ts:25`, `stores/lineUpStore.ts`), default off; the line-up's translation and speech
  choices stay as they are. A stored line-up without it reads as off.
- The setup wizard writes the switch off whenever it writes a line-up (`components/SetupWizard/lineUpOf.ts`).
- Locked during a session with the rest of the Line-up tab.
- Choosing a transcriber while the switch is on goes through today's `choose()` (`lib/plan/choose.ts:58-99`), which may
  move a bound stage as it does today (e.g. leaving KizunaAI (Soniox) moves its bound translation), so the kept line-up
  stays valid for when Translate is turned back on. "Kept" means the switch itself never clears translation or speech.
- The language choices stay as stored. Each side's list offers the transcriber's source languages. When the switch
  goes off and the translator cannot translate the stored pair, today's refusal says so on its card; Sokuji does not
  change the languages.

### 8.3 Which services

Units that occupy exactly the transcription stage (every `occupies` in `src/providers` checked):

| Provider | Unit |
|---|---|
| `kizunaai_soniox` | `sonioxTranscriptionUnitFor` (`providers/soniox/units.ts:62-78`, via `kizuna.ts:47`) |
| `soniox` | the same factory (`providers/soniox/provider.ts:82`) |
| `local_inference` | `localTranscriptionUnit` (`providers/localInference/transcriptionUnit.ts:66-89`) |
| `local_native` | `nativeTranscriptionUnit` (`providers/local_native/transcriptionUnit.ts:58-80`) |
| `fake_transcriber` | dev and E2E only (`providers/fake/transcriber.ts:71-86`) |

- `kizunaai_qwen`, OpenAI, Gemini, Qwen, Palabra and Doubao have no such unit and are not offered while the switch is
  on. "KizunaAI always listed" means KizunaAI (Soniox) here.
- The rest of §9 applies on top (a keyless own-key Soniox is not listed).
- The list is derived from the units (a provider is offered when it has a unit whose `occupies(['transcription'])`
  answers exactly that stage), not from a hand-kept list.
- While the current transcriber has no transcription-only unit, Translate cannot be turned off (greyed with the reason,
  §6.6); the user first picks a transcriber that can. A stored line-up that already has the flag on with such a
  transcriber (an older or imported one) keeps it selected and listed, its card says it cannot transcribe on its own,
  and Start waits (a new refusal, §8.4). Sokuji does not switch it.

### 8.4 The plan and the run

Today a line-up with no translation is refused before anything else (`lib/plan/compose.ts:127-132`,
`lineup_incomplete`), `choose(stage, null)` throws (`lib/plan/choose.ts:47`), and a plan needs a unit for every stage
(`lib/run/types.ts:165-169`). What exists already: a one-unit plan starts that unit directly
(`lib/plan/composite.ts:94-97`), and Soniox's transcription-alone unit runs today beside another translator
(`providers/soniox/transcriptionAlone.run.test.ts`).

Required:
- With the switch on, the composer builds a plan from the transcription choice alone, with that host's
  transcription-only unit. Translation and speech are not composed, checked or refused.
- A new refusal code, for a transcription choice with no transcription-only unit, with its notice text and its short
  card text. Such providers are not offered (§8.3), so the refusal is met only by a choice made before the switch was
  turned on.
- Every reader of the translation or speech stage treats a missing stage as "not running": `describePlan`,
  `contextsFor` (`legSpeaks`), `planLanguages` (each side's language from the transcriber's sources, no translation targets), `checkPlan`, `servesSpeech`,
  `stagesOf`, `checkStagesOf`, `stageIdsFor`, the Kizuna lease request, `useFaceToFace`
  (`lib/session/shape.ts:114-171`, `lib/plan/checks.ts:59-130`, `lib/plan/read.ts:32-58`, `lib/lineup/catalog.ts:109-113`,
  `providers/soniox/leaseRequest.ts:66-80`, `components/MainPanel/useFaceToFace.ts:39-57`). How the plan type says a
  stage is absent is the builder's call; the type must not let a missing stage pass unnoticed where translation is
  required.
- Both legs run with no speech.
- KizunaAI (Soniox) transcribing alone asks for today's text-only session (`leaseRequest.ts:42-50`). No backend change.
- The Soniox config already refuses to translate or speak when built alone (`providers/soniox/config.ts:122-125`), and
  the adapter emits source segments only (`adapter.ts:235`); local units refuse likewise.

### 8.5 Face-to-face, automatic language, push-to-translate

- Face-to-face: no transcription-only unit supports it (`faceToFace: false` on all of §8.3). With the switch on and
  face-to-face asked for, the session must not silently run as ordinary Both: the gate refuses with a notice that
  names the reason, and the switch is greyed (§8.1). Today's `refused` rule would not catch it, because there is no
  translation unit (`useFaceToFace.ts:56-57`).
- Automatic language detection (Soniox's "Detect automatically" source) keeps today's rule when the session
  translates (D20: only in Me mode, `lib/provider/languages.ts:32-43`, `lib/session/shape.ts:264-280`). Transcription
  only relaxes it (owner, 2026-12-08): nothing is translated into my language, so the other side's leg asks only that
  the transcriber hears the other side's language (`reverseHeard`), and Other and Both start on an automatic language
  of mine. The transcription-only Other view hides "I speak", so under the old rule nothing on that screen could clear
  the refusal.
- Push-to-talk and push-to-translate behave as they do when my side's speech is off today.

### 8.6 History, notes, the transcript

- A transcription-only session's History record names its transcriber; translation and speech are recorded as none.
  History, export ("(no translation)", `lib/export/exporter.ts:47`) and notes already handle sentences without a
  translation (`lib/history/types.ts:207-221`).
- The transcript never goes blank: while transcription only is on, a leg whose display setting would show only
  translations shows its original text (`lib/view/filter.ts`, `components/MainPanel/conversationFilter.ts`).

## 9. Provider lists

### 9.1 The rule

In each stage's list (`optionsFor`, `LineUpCategory.tsx:225-244`) and in the notes card's list (`notesOptions`,
`:246-304`):
- **Not listed:** an own-key service missing a required key (`credentialsMissing` gives `'key'`, `:113-123`), and a
  compatible service with no address (`'address'`).
- **Always listed:** KizunaAI, signed in or not, first. Signed out it keeps its "needs a sign-in" note.
- **Listed:** This device, This device (Native), Edge and Bing, with today's notes ("Free · offline", "Free · online, a
  Microsoft service").
- **The current choice** stays listed with its missing-key note. "Current" means chosen on any stage of the line-up:
  a provider chosen for transcription is still offered for translation (Soniox's shared card relies on this,
  `LineUpCategory.session.test.tsx:152-167`).
- **A last line** when something was left out of that list: "Other services appear here once set up in Accounts and
  keys." 「其他服务在「账号与密钥」设好后会出现在这里。」 Not selectable. Where the select draws rich options it is the
  list's footer; where it cannot, a muted line under the select.
- The 2026-11-22 comment (`LineUpCategory.tsx:230-233`) is replaced by one citing this decision.

### 9.2 Edge cases

- **Builds without KizunaAI.** KizunaAI is present only where the Kizuna umbrella is on (`lib/provider/presence.ts:26`,
  `utils/environment.ts:171-180`). "Always listed" holds where it is present; presence does not change.
- **Settings not loaded yet.** Own-key entries load on mount (`LineUpCategory.tsx:199-202`); until its entry loads, a
  provider reads as missing its key (`credentialsMissing` falls back to the defaults' fields). A provider whose entry has not loaded is left out until it
  loads, never shown and then withdrawn; the current choice is always listed.
- **Notes.** The same rule applies to the notes list: OpenAI and Gemini notes only when keyed
  (`lib/notes/notesService.ts:67-68`), the compatible service only with an address, Kizuna AI always (desktop). The
  default notes service can be a keyless OpenAI (`notesService.ts:86-93`); as the current choice it stays listed with
  today's "add an OpenAI key" line.
- **The setup wizard** keeps its own lists (`SetupWizard/providerPaths.ts`), where keys are entered.

### 9.3 KizunaAI's text

The option's name line gets the note "One-stop · no key" 「一站式 · 不用 key」 (beside "Powered by …"); the description
line lists the strengths of that combination:

| Provider | zh_CN | en |
|---|---|---|
| `kizunaai_soniox` | 60 种语言，3,600 个语言对 · 可克隆你自己的声音 · 自动识别我说的语言（只翻译我这一边时）· 无需在本机运行模型 | 60 languages, 3,600 pairs · clone your own voice · detects the language I speak (while only my side is translated) · no models to run on this computer |
| `kizunaai_qwen` | 60 种语言（29 种可配音）· 共享画面，人名和术语更准 · 声音复刻 · 无需在本机运行模型 | 60 languages (29 spoken) · share your screen for accurate names and terms · voice cloning · no models to run on this computer |

Each claim is checked against the code before it ships: AUTO is offered by `kizunaai_soniox`
(`providers/soniox/settings.ts:197-203`, `lib/provider/managed.ts:73`) and refused outside Me mode when the session
translates (D20; transcription only relaxes it, §8.5); Qwen's voice cloning is in its settings today
(`providers/qwen_livetranslate/settings.ts:18-20`).

## 10. New copy

en and zh_CN as below; every other locale gets its translation in the same change, as the locale tests require
(`locales/locales.consistency.test.ts`, `locales.coverage.test.ts`).

| Where | en | zh_CN |
|---|---|---|
| Category | Session and audio | 会话与音频 |
| Tabs | Line-up · Audio | 会话组成 · 音频 |
| Reason button | Change the other side's audio | 改对方的声音 |
| Drawing boxes | Transcribe · Transcribe + translate · Transcribe + translate + speech · Notes | 转写 · 转写＋翻译 · 转写＋翻译＋生成语音 · 纪要 |
| Line label suffix | · not in effect yet | · 还没生效 |
| Translate switch | Translate | 翻译 |
| Its tip | Translate · on. Off means transcribe only; both rows change together. / Translate · off: this session only transcribes. | 翻译 · 开。关掉就是只转写，两行一起变。／翻译 · 关：这次只转写。 |
| Translate greyed, face to face | Not available face to face: no service that transcribes alone supports it yet. | 面对面时不能用：能单独转写的服务现在都不支持面对面。 |
| Translate greyed, transcriber | This service translates as soon as it connects, so it cannot transcribe only. Choose a transcriber that can. | 这个服务一连上就翻译，不能只转写。要只转写，先把转写换成能单独转写的服务。 |
| Speech switches (names) | The other side hears · I hear | 对方听到 · 我听到 |
| Notes switches | Live · After | 实时 · 会后 |
| List groups | Both sides · What I say · What the other side says · Notes; hint "Off = transcribe only" | 两边 · 我说的 · 对方说的 · 纪要；提示「关掉＝只转写」 |
| Cards | This session only transcribes. Turn Translate back on above to translate. | 这次只转写。在上面打开「翻译」就会再翻译。 |
| Speech rows | This session only transcribes. | 这次只转写。 |
| Card refusal | This service cannot transcribe on its own. | 这个服务不能单独转写。 |
| List footer | Other services appear here once set up in Accounts and keys. | 其他服务在「账号与密钥」设好后会出现在这里。 |
| KizunaAI note | One-stop · no key | 一站式 · 不用 key |

## 11. Calls made in writing this up (the owner may change them)

1. The merged category is named "Session and audio" 「会话与音频」, sits first in the "Session" group; the "Devices and
   display" group keeps Display alone with its heading unchanged.
2. The tabs use the `models-tabs` look, add TabBar's arrow keys, and open on Line-up.
3. Boxes show the stage name; the service is in the hover tip.
4. The transcription-only switch is the drawing's Translate switch (owner); the sentence keeps each side's "speaks"
   part.
5. The drawing is drawn where its place is at least 640 px wide and not in the extension; the switch list otherwise
   (owner).
6. The amber mark follows the whole-system reason; "not in effect yet" is added only when the stored choice is "hear".
7. An automatic read of the source list never changes the chosen source, even if that application is missing from
   the fresh list.
8. "Current choice" in the provider lists means chosen on any stage. Providers whose settings have not loaded are left
   out until they load.
9. The provider rule applies to the notes list too.
10. "Not used this time" reuses the existing string (「本次不使用」) rather than adding 「这次不用」.
11. With transcription only, the translation and speech choices are kept, the selects stay usable, the Audio tab's
    speech rows are greyed with a reason, and the transcript shows original text rather than going blank.
12. The setup wizard turns transcription only off when it writes a line-up.
13. The drawing's boxes follow the plan's units (how the session runs), not the cards' grouping: KizunaAI (Qwen) and
    This device doing all three stages are one box; KizunaAI (Soniox) is two.
14. Parts are on or off by the rules in §6.5's second table; only the other side's voice is ever amber; stage boxes do
    not show readiness.
15. The notes box is on while live notes or notes after a session are switched on.
16. With transcription only on, choosing a transcriber works as today and may move a bound stage, so switching back
    finds a valid line-up; the other side's language list offers the transcriber's languages.
17. Translate is one switch drawn on both rows; only the first used row's copy is focusable, the other is a pointer
    mirror.
18. "I hear" on the drawing shows what its row shows today (off and locked during the whole-system conflict); the line
    label carries "not in effect yet".
19. Translate is greyed only for turning it off (face to face, or a transcriber that cannot transcribe alone, as in the
    owner-approved mockup ④); it can always be turned back on outside a session.
20. Face to face, the switch list takes the drawing's place, without "I hear it too" and "Passthrough".
21. The notes switches' once-only explanation shows under the drawing or list, through the same hook as History.

## 12. Testing

New or changed behaviour, each with a test:
- Settings page: one category in the sidebar; search finds it by either old category's words; the Line-up tab opens
  by default; each target in §5.4's tables opens the right tab and highlights its element; the tour's settings steps
  find their anchors.
- Drawing: boxes per stage group (split, transcribe + translate, all three), order stable; notes box on and off with
  its feed lines; every part in §6.4 navigates; scheme C classes for on, off and needs fixing; hover tip names the
  service.
- Switches: each switch in §6.6 flips its setting and does not navigate; Translate's two copies move together and only
  one is focusable; merged boxes carry the switch on their divider; dimmed and locked states with their reasons;
  Space/Enter toggle. Parity: for a matrix of states (session running, transcription only, whole-system conflict, a
  service that always or never speaks, push-to-translate, an unused side) each switch and its existing control show
  the same on/off and the same lock. The notes consent shows the first time, from the drawing as from History.
- Switch list: shown under 640 px, in the extension and face to face; drawing shown at 640 px and wider; its groups and
  face-to-face omissions.
- Whole-system conflict: button text and target; amber box; "not in effect yet" only with a stored "hear"; choosing an
  application source turns "hear" on without touching the stored choice.
- Source list: read on open, focus and pointer-enter, one at a time; a chosen application missing from the fresh list
  stays chosen; the refresh buttons keep today's reset rule.
- Transcription only: composer builds a one-unit plan; the new refusal for a provider without a transcription-only
  unit; face-to-face refused at the gate and the switch greyed; Kizuna lease request is today's text-only one; History
  record with no translation; the transcript shows original text; the wizard turns it off.
- Provider lists: keyless own-key and address-less services hidden; KizunaAI first and listed signed out; current
  choice (on any stage) listed with its note; footer only when something was hidden; nothing hidden then shown on
  load; the notes list follows the same rule.

Tests that change because the behaviour changes:
- `SettingsPage/LineUpCategory.test.tsx` :249, :274, :823, :894, :908 (they expect keyless services listed); the notes
  tests :1523, :1592, :1601, :1716, :1800.
- `SettingsPage/LineUpCategory.session.test.tsx` :116 (depends on the sign-in note, kept) and :152 (kept working by
  "any stage").
- `e2e/specs/lineup-not-set-up.spec.ts` (chooses a keyless Gemini text model).
- `SettingsPage/AudioModeSoundFlow.test.tsx` renders `AudioCategory` directly; `SoundFlow.test.tsx`,
  `SpeechOutputSection.test.tsx`, `SpeechOutputSection.virtualMic.test.tsx`, `DeviceCategories*.test.tsx`.
- The category-id and target tests: `categories.test.ts`, `SettingsPage.test.tsx`, `SettingsPage.navigation.test.tsx`,
  `SettingsPage.words.test.tsx`, `keys.test.ts`, `navAlign.styles.test.ts`, `Tour/steps.settingsPage.test.ts`,
  `locales/lineupMovedCopy.test.ts`, and the tests that match the "Languages and line-up" text
  (`SetupWizard/steps/StepProviderPath.test.tsx` and others listed by a grep).

## 13. Left to the builder

- Whether the merged category keeps the id `lineup`, and how targets carry their tab.
- Whether the inactive tab stays mounted (hidden) or unmounts.
- How the drawing gets its data, and small adjustments to §6.6's geometry within the 720-unit width.
- How the width is measured (a `ResizeObserver` as `useWideForm` does, or a container query with a testable fallback).
- The light-theme values for scheme C, shown to the owner before merge.
- How the plan type marks an absent stage.
- The exact keys that count as "about to open" for the source picker on each platform.
- Copy for the new refusal's notice, matching the existing notices' tone.
