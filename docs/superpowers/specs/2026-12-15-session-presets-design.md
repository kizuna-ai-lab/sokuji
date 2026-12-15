# Session presets

Date: 2026-12-15. Status: design, awaiting the owner's approval.

## 1. Why

A user who translates in two kinds of situations, an online meeting both ways and a news video for only the other
side, sets the "Session and audio" and "Word list and background" pages up again every time they switch. They asked
for a way to save these settings and switch with one click. Asked whether they want in-app presets or a settings file
to export and import, they chose presets ("about five"), and listed what should switch: almost everything on the two
pages (direction, languages, the transcription and translation models, the audio input and output devices). The notes
switches too, though they are fine as they are.

The owner decided (2026-12-15):

- Presets are made by the user. The app ships none (the owner's standing rule: generality first, no scenario presets
  by default).
- A change to a setting is recorded in the current preset by itself. There is no Save button.
- Exporting and importing a file is left for later.
- The way it is built: when a preset is switched to, its values are written back to storage and each part of the app
  reads them again, the way it does at start-up (option 1 of three, below).

## 2. Goals, non-goals, anti-goals

Goals

- A list of named presets the user creates, renames and deletes. No fixed number of slots.
- One click to switch, from the title row of "Session and audio" and "Word list and background", and from the main
  screen's footer.
- A preset holds what the two pages show (section 4). Switching changes all of it at once.
- Whatever the user changes while a preset is current is in that preset when they switch away and back.
- A user who never makes a preset sees nothing new except the one row that offers it.

Non-goals (this round)

- Exporting or importing a preset as a file.
- Presets in the mobile apps.
- Built-in presets.
- Syncing presets between machines.
- Automatically picking a preset (by audio source, time of day, and so on).

Anti-goals: what would make this a failure even if it works

- A switch that leaves some part of the app on the old value (a line-up from the new preset but the old provider's
  model, say). A half-switched session is worse than no presets.
- Losing a change the user made because they switched preset before saving. With auto-recording there is nothing to
  forget.
- Keys or sign-ins copied into presets. Credentials stay where they are, once per service.
- Settings from other pages (display, models, history) changing when a preset is switched.

## 3. Approaches considered

Common to all three: a preset is a set of setting values; the current preset follows the changes made while it is
current; switching to another writes that one's values back. (When the options were put to the owner this was
described as recording the values on leaving a preset; section 5.2 says why recording happens as each setting is
written instead. What the user sees is the same.)

1. **Write back, then each part reads again (chosen).** Storage stays as it is. After the values are written, each part
   re-reads them the way start-up does (`src/app/loadStores.ts`, `refreshDevices`, `loadSettings`, the word list).
   The cost: the provider store and the line-up store load once and skip later loads today, so they need a real
   re-read, with tests. The switch is close to instant and the screen does not reload.
2. **Write back, then reload the window.** The simplest and surest, but every switch blanks the window for a second or
   two and resets what is open (the page, the logs panel). It does not feel like one click.
3. **One storage area per preset.** Every read and write of these settings goes to the current preset's own area, so
   recording is free. But it changes the lowest storage layer, needs a migration, an older version of the app cannot
   read it, and the extension's split between synced and local storage gets harder. The riskiest.

The owner picked 1 (card, 2026-12-15). Where one part cannot re-read cleanly, that part alone may fall back to 2's
reload; the plan must say so explicitly if it happens.

## 4. What a preset holds

The rule: **what the "Session and audio" and "Word list and background" pages let the user change, except
credentials.** Settings shown on other pages are not in a preset, even when they belong to a provider.

Included (storage keys as written today):

| Group | Keys |
|---|---|
| Mode and the other side | `audio.mode`, `audio.otherSide` |
| Languages | `settings.common.sourceLanguage`, `settings.common.targetLanguage` |
| Line-up (which service does each stage, Translate on/off, the notes service) | `settings.lineup`, `settings.common.provider` |
| What is heard | `settings.common.textOnly`, `settings.routing.participantSpeech` |
| Speech mode and push key | `settings.common.turnMode`, `settings.common.pushKey` |
| Turn detection (local) | `settings.turnDetection.*` |
| Notes switches (desktop) | `settings.notes.live`, `settings.notes.afterSession` |
| Every provider's options | `settings.<provider.settings.key>.<field>` for each field of the provider's `settings.defaults`, minus its `credentials.keys` (and their `storedAt` keys), minus the fields listed as "other pages" below |
| Notes model and reasoning | the text providers' `notesModel`, `notesReasoning` (they are provider fields, so the row above covers them) |
| Devices | `audio.selectedInputDeviceId`, `audio.selectedMonitorDeviceId`, `audio.outlet.{other,me,them}.{device,channel}`, `audio.selectedParticipantAppKey` |
| Audio switches | `audio.isMicMuted`, `audio.isParticipantMuted`, `audio.isMonitorMuted`, `audio.noiseSuppressionMode`, `audio.echoCancellationMode`, `audio.isRealVoicePassthroughEnabled`, `audio.realVoicePassthroughVolume` |
| Playback | `settings.common.playbackSpeedMode`, `settings.common.autoMaxSpeed`, `settings.common.fixedSpeed`, `settings.common.keepReplayAudio` |
| Words and background | `settings.words`, `settings.sessionBackground` |

Not included:

- Credentials: every provider's `credentials.keys`, wherever they are stored; the Kizuna sign-in.
- Provider fields shown on other pages. For the local engines these are on "Local models and storage": the engine
  devices (`asrDevice`, `translationDevice`, `ttsDevice`), `ttsVoice`, `liveText`, `removeFillers`. The builder lists
  the exact fields per provider (section 9); the rule is "not on the two pages".
- `settings.routing.meeting`: only a development control writes it.
- One-time flags and markers: `audio.bothPopoverSeen`, `audio.participantTapAudioSeen`, `settings.notes.explained`,
  `settings.notes.liveExplained`, the legacy `audio.isNoiseSuppressEnabled`, `audio.isInputDeviceOn`,
  `audio.isMonitorDeviceOn`, `audio.isSystemAudioCaptureEnabled` (unless the builder finds one is still what a
  control on the page writes).
- Anything outside SettingsService: imported local voices (IndexedDB), cloned voices, model files,
  `regionRecommendation.*` (localStorage).
- Display, history, general settings, interface language, theme.

The key list lives in one module and is built from the provider registry, so a provider added later is covered
without touching the preset code. **Each key carries the value the app uses when nothing is stored** (a provider's
`settings.defaults[field]`, a store's load default), so a preset can hold what the user sees for every key, stored or
not (section 5.2). A test fails when a key written by a control on the two pages is neither included
nor deliberately excluded.

## 5. How it behaves

### 5.1 The list and the current preset

- Stored as one value, `settings.sessionPresets` = `{ version: 1, current: id | null, presets: [{ id, name, values }] }`.
  `values` maps every included key to the value in effect: the stored value, or the key's default when nothing is
  stored. A key absent from `values` is one the preset has never seen (a setting added in a later version).
- Before the first preset there is no current preset and nothing changes.
- **New** takes a full snapshot of the current settings (every included key, section 5.2) under a name the user types
  and makes it current. The settings themselves do not change. (The first New therefore turns today's settings into
  the first preset.)
- **Switch** to another preset: make it current and apply it (section 5.3). Nothing needs recording at that moment:
  the preset being left already holds every change (section 5.2).
- **Rename**: name only. Names are trimmed, must not be empty, at most 40 characters; duplicates are allowed (the
  user's business), but the builder may warn.
- **Delete** asks for confirmation. Deleting the current preset leaves the settings as they are and makes none
  current; the picker then shows "Current settings (not in a preset)".

### 5.2 Recording ("auto-save")

The current preset is kept up to date **as each setting is written**, through the seam every store already writes
through (`persistSetting`; the few direct `setSetting` calls of included keys, such as `settings.common.provider` in
`settingsStore`, are moved onto it). When an included key is written and a preset is current, the new value is put
into that preset's `values`. The preset list is read from storage before each such update and written back after it
(a read-modify-write, debounced), so two open copies of the app (side panels in several tabs) do not overwrite each
other's list.

So a change made on any page, by the user or by the app (a voice the app fixes for a region, the microphone `setMode`
picks), is recorded the way the user saw it, and only changes made by this copy of the app are recorded.

A snapshot (New) reads every included key from storage and records its stored value, or its default when nothing is
stored. Without the defaults, a setting never changed in the first preset (most provider fields, outlets, turn
detection: nothing writes them until the user changes them) would be missing from it, and switching back to it would
keep the value of the preset just left: the half-switched session of the anti-goals.

Why not record by reading storage at switch time instead: in the extension most of these keys live in
`chrome.storage.sync` and reach the user's other computers, while the presets are kept on each machine (section 7).
A switch on one computer writes its preset's values into the other's storage; recording from storage would then copy
them into the other computer's current preset. Recording at write time records only what this copy of the app wrote.

### 5.3 Applying

1. Refused, with nothing written, while a session is not idle (`runPhase !== 'idle'`, the same lock as the line-up).
   The pickers are disabled then, with the existing locked note.
2. Make the preset current, then write every key in its `values` whose value differs from the value in effect now
   (stored, or the default when nothing is stored), in one batch (section 7). A default is written as an explicit
   value; no key is removed, so no start-up migration runs again. Only keys that differ are written, so storage grows
   only by the settings the user actually changed in some preset. Keys in the included list but absent from `values`
   (a setting added in a later version) keep their current value; the preset records them when they are next written.
   These writes go through the recording seam with the new preset already current, so they record into it, a no-op.
3. Re-read, in this order: settings store fields of section 4; devices (`refreshDevices`); turn mode and push key;
   turn detection; routing switches; the line-up (a new re-read, not `load`); every provider entry already loaded and
   every provider the line-up names (a new re-read: settings and the language pair from storage); the word list.
4. The usual checks then run as after any change: readiness, the line-up's own rules, device fallback.
5. A write that fails is reported once in the panel, as `persistSetting` does today, and the preset is still made
   current: what landed is live, and the next recording records what is live.

Values that no longer fit are handled by the parts that read them, as at start-up:

- A device that is not there: today's rule. The app uses the default and returns to the saved device when it is
  plugged in again.
- A provider retired or not offered here, a model not downloaded, a key not entered: the line-up and readiness show
  it as they would after start-up; Start says why it cannot start.
- A provider option this version does not know: ignored by the provider's own load, as today.

## 6. Screens

Mockups (injected into the real app's page; the final controls use the app's own components):

1. **Settings > Session and audio, in the page's title row** (changed 2026-12-16: the page already stacks several
   blocks above the flow diagram, so no new block). A compact control right of the heading: "Preset Meeting
   Me · Auto-detect → English ▾". It takes the title row's empty right side, so nothing below moves (measured: a
   separate block pushed the flow diagram down 136 px wide, 182 px at side-panel width; the title row, 0).
   - Its menu: one line ("This page's and 'Word list and background''s settings, saved as a set and switched with one
     click. Changes are recorded in the current preset."), the presets with summaries (a check on the current one),
     then New preset…, Rename «Meeting»…, Delete «Meeting»….
   - New opens a small popover under the control: a name field, Save and Cancel, and the line "Copies the current
     settings; later changes on these two pages are recorded in the new preset."
   - Before any preset exists the same place shows a dashed "+ Save as preset…" button that opens the same popover.
   - At side-panel width the summary is hidden and a long name ends in "…".
2. **Word list and background**: the same control in its title row (changed 2026-12-16 from a note line: it costs no
   space, so both pages switch and create).
3. **Main screen footer**, beside the language pair (owner picked footer + empty state, 2026-12-16): a framed button
   "Meeting ▾" in the footer's existing shape, not a pill: the debug button's frame (28px high, 6px radius, 1px
   `--sk-line-strong`, transparent, the hover tint), the language pair's text (12px, `--sk-text-secondary`), the
   chevron on the right; no accent colour, no shadow (the name is the current set, not a state). Shown once there are
   two or more presets. Its menu opens upward in the footer popover's classes (`mode-device-popover`): the presets with
   summaries, a check on the current one, then "Manage presets…" (opens Settings > Session and audio). During a session
   it is disabled, keeps its name, and its hover says presets cannot be switched in a session. Reviewed by Rudolf.
   - Long names: at most 180px, ending in "…", the chevron always shown; narrower still when the footer is narrow.
   - Narrow footer: today's footer already overflows at side-panel widths (at 420 and 360px the output meter is cut
     and the language pair is not visible). When the footer's own width is short, it becomes two full rows: mode,
     meters, Start and debug; then, right-aligned, the preset button and the language pair. The meters narrow (110px →
     about 64px at 420, 44px at 360). Start never moves, the preset never shrinks to a bare ▾. The switch is by the
     footer container's width; a long name, the session timer appearing or Start becoming End must never push a third
     row or move Start. The language pair may also end in "…" with its full text on hover. Check once wired: 360px,
     long preset name, long language pair, session timer.
4. **Main screen empty state** (idle, list empty): under "Click Start to begin real-time translation", a row of the
   presets as two-line buttons (name, summary), the current one highlighted, then "Manage presets…". Same names, check
   and in-session rule as the footer button. The footer button stays, since the empty state goes once the list has
   content (it stays until Clear conversation or the next start).

The summary is worked out from the preset's recorded `audio.mode` and language keys; for the current preset, from the
live settings.

## 7. Constraints

- **Extension storage.** Most settings live in `chrome.storage.sync` (8 KB an item, 512 items and 100 KB in all, 120
  write operations a minute, copied to the user's other computers); `settings.words` and `settings.sessionBackground` live in
  `chrome.storage.local`. `settings.sessionPresets` holds word lists and device ids, so it goes in `LOCAL_AREA_KEYS`:
  local, not synced. Applying writes many keys: SettingsService gets a batch write (one `set` call per storage area
  in the extension, one loop in Electron), and only keys that differ are written. The builder confirms Chrome counts
  one `set` with many items as one write operation.
- **Electron storage** is `localStorage`. A preset with a long word list is a few hundred KB at most; the builder
  checks the total stays well inside the quota and caps the number of presets if needed (a soft limit, for example
  20, with a plain message).
- **Older versions** of the app ignore `settings.sessionPresets`; going back to one keeps the live settings.
- **Several computers (extension).** The live settings keep syncing between computers as they do today; the presets do
  not. A switch on one computer therefore changes the live settings on the other as any setting change does today,
  and the other computer's label keeps naming its own current preset until it is switched there. Its presets are not
  changed by this (section 5.2). Accepted as a known limit this round; syncing presets is a non-goal.
- **Privacy**: preset names may say who or what a meeting is for. Analytics events, if any, carry counts only, never
  names or values.
- **Interface text** in every locale the app ships, following the project's copy rules.

## 8. What the owner decided, and the calls made here

Decided by the owner: user-made presets only; auto-recording; no file export this round; approach 1.

Calls made in this design (the owner may overturn any):

- No fixed slot count; a soft cap only if storage requires it.
- What is in and out of a preset, by the rule "what the two pages change, minus credentials" (section 4), including
  devices and the word list as the user asked.
- Recording happens as each setting is written (through `persistSetting`), not by reading storage at switch time,
  so settings arriving from another computer are never recorded into a preset (section 5.2).
- A snapshot records the default for a key with nothing stored, and applying writes defaults explicitly instead of
  removing keys (sections 5.2, 5.3).
- On several computers (extension), the other computer's label can name a preset whose values it no longer shows
  until it is switched there: a known limit (section 7).
- Deleting the current preset keeps the settings and leaves none current.
- The footer chip appears only with two or more presets. In Settings the control sits in the title row of both pages,
  not in a block of its own (2026-12-16).
- The summary (mode and languages) next to each name.
- Switching is refused during a session, like the line-up.

## 9. Left to the builder

- The exact per-provider list of fields shown on other pages, and the test that every key a control on the two pages
  writes is classified.
- The shape of the re-read methods on the provider store and the line-up store, and making sure a re-read cannot race
  a load already under way (`loadOnce`, the line-up watcher).
- Whether `loadSettings` can be called again as is or needs a narrower re-read of the preset's fields (it resets every
  common field and re-applies the logs and usage switches).
- The batch write's API and its failure reporting.
- Where each non-provider key's default comes from (the store's own load default), kept in one place with the key
  list; and the debounce of the preset-list writes.
- Whether the automatic writers (Edge voices, Soniox voice reconciliation, `setMode`'s microphone pick) need anything
  after a switch, beyond running as they do after start-up.
- Copy, layout and component reuse within the app's settings style; keyboard and screen-reader behaviour of the
  picker and the footer menu.
