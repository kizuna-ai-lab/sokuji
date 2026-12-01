# Feature prompts in the desktop app

## Why

Several features shipped in 0.51–0.52 are almost unused, and the reason is that people never find them, not that they tried and left. Over the first 2.8 days of 0.52.0, 152 real desktop users ran a session:

| Feature | Users | Why |
|---|---|---|
| Live notes | 1 | The switch is four clicks deep in Settings, and the toolbar has no button while it is off. In the same period 68 users held sessions of 10 minutes or more. |
| Importing a recording | 0 | It lives in History, which nothing ever introduces. Only users whose transcription service is Soniox can use it, and the others learn that only after picking a file. |
| Notes after a session or in History | 3 | Off by default. 6 of 9 runs failed, and a signed-out user is told "no notes service is set" instead of "sign in". |
| Mobile app beta | — | The desktop app never mentions the phone app. |

The next desktop release adds a few prompts that put these features in front of the people who can use them, at the moment they are useful. Untracked actions are not counted as zero; the numbers are a sample, not a census.

## Decisions already made (owner, 2026-12-01)

- **Approach A:** a once-per-batch "Try these features" card after an upgrade, plus light prompts next to where each feature is used.
  - Rejected B: a top banner that opens the same card, plus the end-of-session row. It is lighter, but the banner is easily dismissed, and users would still have to find live notes themselves.
  - Rejected C: entry-point prompts only. Import stays unseen by anyone who never opens History, and the beta has nowhere to go.
- **The live-notes prompt appears only before a meeting, on the idle screen.** There is no in-session prompt. Turning live notes on mid-session only notes from the next sentence on, so an in-session prompt could only ever cover half a meeting.
- **Mobile beta:** shown only to users whose line-up uses the Kizuna AI hosted service. The mobile app only works with it.
- **Live notes and import:** prompted to whoever can actually use them, judged per feature as described below. This is not limited to hosted users.
- The beta's join links come from the website's version file, so the beta can be opened or withdrawn without a desktop release.

## Goals

1. **Try-these-features card (①).** Shown once per feature batch to people who upgraded, on the idle main screen. Each item has one purpose line and one action.
2. **Live-notes prompt before a meeting (②).** Shown on the idle main screen while live notes are off. The user turns live notes on in place through the existing explanation step, without leaving for Settings.
3. **Saved-to-History row (③).** After a session of at least 1 minute, the conversation ends with "Saved to History; you can view the transcript and write notes" and one action, "Open this record". It shows for the first 5 successful saves only.
4. **First visit to History (④).** A dot on the title bar's History button until History is opened, and a one-line tip at the top of the History list: "Open a record to write notes, or import a recording you already have".
5. **Mobile beta (⑤⑥).**
   - The card has a beta row when a platform is open and the user is on the hosted service.
   - The row opens a join dialog with a QR code to `https://sokuji.kizuna.ai/download#mobile` and steps for each open platform.
   - If the beta opens after the user has dismissed the card, a one-time idle hint appears instead (⑥).
6. **Three fixes that make the prompts' buttons work:**
   - a Settings jump target for the live-notes switch;
   - the right failure reason when notes fail because the user is signed out;
   - telling a user who cannot import why, before they pick a file.
7. **Analytics** for prompts (shown, clicked, dismissed), for opening History (with its source), and for toggling live notes and notes-after-session.
8. **A record-page hint (⑦).** The first time a record opens, a one-time hint on the record page introduces fixing misheard words and merging speakers, both from 0.51.1.

## Non-goals

- An in-session live-notes prompt. The owner chose before-meeting only.
- Making import independent of the line-up's transcription service.
- Investigating why OpenAI-compatible services fail to write notes. That is a separate task.
- Prompts in the browser extension.
- Prompting text-model translation, the native engine or one-click top-up. The first has a small audience; the other two are already used.
- A changelog viewer. "See all updates" links out to the GitHub release notes.

## Anti-goals (failures even if it "works")

- A prompt that leads to a failure screen or a dead end. A button must work for the user who sees it, or must not be shown to them.
- Covering or scrolling the conversation, or interrupting a running session.
- More than one proactive prompt in one app launch. For example, the card closes and the History dot or another hint appears right after.
- A prompt that never goes away: every prompt ends on use or on dismissal, and its "seen" state persists.
- Turning a feature on without the user's explicit confirmation of what is sent, to whom, and who pays (the existing explanation step).
- Calling an old feature "new". The card is titled "Try these features" and the version is secondary.
- A stale number or claim, such as "12 testers needed" or a platform shown as open when it is not.
- Kizuna AI content in community builds (`isKizunaAIEnabled()` false).

## Who sees what

| Prompt | Conditions to show | Ends when |
|---|---|---|
| ① Card | Desktop. Settings loaded. Not a fresh install: a `settings.setup` record existed before this launch, or this is a later launch after the first. No session running (`currentRunPhase() === 'idle'`). The tour and setup wizard are not open. The update dialog and VB-CABLE intro are not showing. No other proactive prompt yet in this launch. The card's batch id differs from the stored one. The card has at least one item to show. | Closed (any way), or any item's action taken. It stores the batch id. It can be reopened from Settings → General → "Feature introductions", which ignores every condition except "no session". |
| ② Live-notes idle prompt | Desktop. Idle. Live notes off. The user has never turned live notes on (`liveNotesExplained` false). The live-notes service would work right now (`notesChatFromStores()` not null), or there is a fix one click away (signed out with Kizuna AI as the notes service: the button becomes "Sign in"). No other proactive prompt yet in this launch. Not dismissed before. | "×", or live notes turned on by any route. |
| ③ Saved-to-History row | Desktop. The session lasted at least 1 minute. History confirmed the save. Shown fewer than 5 times. Not dismissed. | After 5 showings, on the first "Open this record" click, or on "×". It is not a "proactive prompt" for the one-per-launch rule, because it answers the user's own action. |
| ④ History dot | Desktop. History never opened (stored flag). No other proactive prompt yet in this launch. | History opened by any route. |
| ④ History tip | First time History opens. | "×", or the Import button used. |
| ⑤ Beta row in the card | A platform is open (below), and the line-up's transcription provider is the Kizuna AI hosted one (`kind === 'managed'`), and `isKizunaAIEnabled()`. | With the card. |
| ⑥ Beta idle hint | Same as ⑤. The card for this batch was already seen. The open set of platforms differs from the set stored at last dismissal. No other proactive prompt yet in this launch. | "×" or "How to join". It stores the platform set, so a newly opened platform prompts once more. |
| ⑦ Record-page hint | The first record opened. | "×", or an edit made. |

"A platform is open" means: `ios.testflight.join` is an https URL on `testflight.apple.com` for iOS, or `android.playTest.group` (on `groups.google.com`) and `android.playTest.join` (on `play.google.com`) are both present for Android. These come from `https://sokuji.kizuna.ai/mobile/version.json`, fetched once per launch, the way `useNotesPricing` fetches `/api/pricing`. Any failure counts as "none open". The link hosts are checked before anything is opened.

### Per-feature "can use" rules (the owner's rule for live notes and import)

- **Live notes:**
  - Shown when `notesChatFromStores()` returns a service.
  - When the line-up's notes service is Kizuna AI and the user is signed out, the item and ② show "Sign in" in place of "Set up live notes".
  - Otherwise (no key, not signed in, no hosted service) the item is left out.
- **Import:**
  - Shown with "Import a file" when the transcription provider has `fileRecognition` and its credentials are present: Soniox with a key, or Kizuna AI's Soniox while signed in.
  - Otherwise the item says what import needs. The action is "What import needs", which opens Settings → Line-up at the transcription card. No file picker is shown.

## The prompts

Copy is given in English and Chinese. The other 28 locales are translated as usual, keeping the same meaning.

### ① Try these features

A `Modal` in the style of the VB-CABLE intro (`src/components/VbCable/VbCableIntro.tsx`), mounted with it in `MainLayout`.

- Title: "Try these features" / 试试这些功能.
- Subtitle: "Reopen any time in Settings → General · Sokuji <version>".
- **Live notes:**
  - Text: "Live notes. While you meet, the right side notes the key points, decisions and to-dos; they're saved to History afterwards."
  - A second line shows the current notes service and who pays, as the Line-up's notes card already words it.
  - Action: "Set up live notes" (or "Sign in").
- **Import a recording:**
  - Text: "Import a recording. Turn a recording or video you already have into text, then write notes."
  - Action: "Import a file" (or "What import needs").
- **Mobile beta:** only under the ⑤ conditions.
  - Text: "Sokuji on your phone (beta). <platforms open>. Kizuna AI hosted service only."
  - Action: "How to join" → ⑤ dialog.
- Footer: "See all updates" (link to the GitHub release) and "Got it".

What "Set up live notes" does: it runs the same explanation and confirmation the Settings switch runs on first use (`HistoryCategory.tsx` live-notes explanation). Confirming turns live notes on and closes the card. Cancelling leaves them off. It never goes to Settings.

### ② Live notes, before a meeting

A slim hint above the bottom bar on the idle main screen. It never covers the conversation and is never shown during a session.

- Text: "About to meet? Turn on live notes and the key points, decisions and to-dos are noted as you talk."
- Action: "Turn on live notes" (the same explanation and confirmation as ①), plus "×".

### ③ Saved to History

A panel note (`panelNotesStore`) written when the session closes and History has saved the record (`session.ts` `onClosed`).

- Text: "Saved to History: you can view the transcript and write notes." The text mentions playback only when the record kept audio.
- One action: "Open this record".
  - A new notice action `{ kind: 'open-history', recordId }`, handled in `MainPanel`.
  - It opens History at that record (the existing `setHistoryRecord` / `setHistoryOpen` path).
- One action per row, per the notice rules.

### ④ History

- **Dot on the History title-bar button:**
  - Styled like the account button's dot.
  - The reason goes in the button's title and `aria-label`, as the account button does.
- **Tip at the top of the History list:**
  - Built like the existing space-used notice (`HistoryList.tsx`).
  - Text: "Open a record to write notes, or import a recording you already have."
  - Action: "Import a file" (or "What import needs"), plus "×".

### ⑤ Join the mobile beta

A `Modal`:

- Title: "Sokuji on your phone (beta)".
- Line: "Scan with your phone to open the join page. Kizuna AI hosted service only; sign in with the same account."
- A QR code for `https://sokuji.kizuna.ai/download#mobile`, using the existing `CaptionShare/QrCode.tsx`.
- One block per open platform:
  - **iPhone:** "1. Install TestFlight from the App Store. 2. Open the invite link and follow the prompts."
  - **Android:** "1. Join the testers' Google group. 2. Open the testing link, follow the page to become a tester, then install from Google Play." Plus "Needs a Google account".
- Footer: "Copy link" and "Close".
- No tester counts.

### ⑥ Beta opened later

The same slim idle hint as ②:

- Text: "Sokuji for <platforms> is open for testing (Kizuna AI hosted service only)."
- Action: "How to join" → ⑤, plus "×".

### ⑦ Record page

A one-line hint in the record page:

- Text: "Misheard a word? Select it to fix it everywhere and add it to the word list; speakers can be merged from the side panel."
- Action: "×" only.

## One proactive prompt per launch

A small coordinator (a store) is given the candidate prompts after settings load: ① → ② → ⑥ → ④-dot. It shows the first whose conditions hold and blocks the rest for this launch. Rules:

- ③ and ⑦ are not counted, because they answer the user's own action.
- If ①'s conditions hold but it was blocked this launch (for example, a session is running), ① waits for the next idle moment in the same launch rather than giving the slot away.

## Fixes shipped with the prompts

1. **Settings jump target:**
   - Add "History and notes" to `categories.ts`'s jump table.
   - Give the live-notes and notes-after-session rows ids, so `navigateToSettings('liveNotes')` highlights the switch.
2. **Failure reason for signed-out users:**
   - When the notes service is Kizuna AI and the user is signed out, record and show "Sign in to write notes" with a "Sign in" action.
   - Today the message says "No notes service is set" with no action.
3. **Explain before picking a file:**
   - The History "Import a file" button runs the import check first.
   - When the user cannot import, it shows the existing explanation and the "Open language and session setup" action instead of the file picker.

## Analytics

New `AnalyticsEvents` entries:

- `prompt_shown { prompt }`, `prompt_clicked { prompt, action }` and `prompt_dismissed { prompt }`, where `prompt` is one of `try_features`, `live_notes_idle`, `saved_to_history`, `history_dot`, `history_tip`, `mobile_beta`, `mobile_beta_hint`, `record_hint`.
- `history_opened { source }`, where `source` is one of `title_bar`, `saved_row`, `try_features`, `live_notes_panel`.
- `live_notes_toggled { on, source }` and `notes_after_session_toggled { on, source }`, where `source` is one of `settings`, `try_features`, `idle_prompt`.

Two weeks after release, compare the live-notes and import user counts with the numbers above, and check each prompt's shown → clicked rate.

## Builder's calls (settled while writing this design)

- **Fresh install vs upgrade.** On the first launch of this version, if `prompts.firstSeenVersion` is absent:
  - If `settings.setup` existed before this launch (or `settings.tour.method === 'migrated'`), the user is an upgrader. Store the current version; ① is eligible now.
  - Otherwise it is a fresh install. Store the version; ① becomes eligible from the next launch. The tour does not cover these features, so new users see the card too, just not during their first run.
- **Existing History users** see ④ and ⑦ once like everyone else. Every line in them is still true for someone who already uses History, and each goes away on dismissal. There is no backfill.
- **Items already adopted drop out of ①:**
  - The live-notes item is left out when live notes are on or were ever turned on (`liveNotesExplained`).
  - The import item is left out when History holds an imported record.
  - The Settings "Feature introductions" reopen shows every item the user can use, adopted or not.
- **"Sign in"** uses the existing sign-in entry (the account button's). ① closes when any action is taken. ② stays until live notes are on or it is dismissed. After signing in, ② shows "Turn on live notes".
- **The per-launch slot:**
  - The first proactive prompt shown takes the launch's slot and keeps it after it is dismissed or used. No second proactive prompt appears in that launch.
  - ② stays visible on idle screens for that launch until dismissed.
  - A ④ dot blocked by another prompt shows on a later launch.
- **The version file** is live and currently `{"schema":1}`. Its shape is the one in kizuna-ai-lab/sokuji-backend's `docs/superpowers/specs/2026-11-30-mobile-downloads-design.md`. The renderer can fetch it as it fetches `/api/pricing`: the server sends `Access-Control-Allow-Origin: *`, and the main process already adjusts CORS for this host. Tests use fixtures.

## Storage

All under the existing `SettingsService` keys, never localStorage, so a reset clears them consistently:

- `prompts.firstSeenVersion`: the version of the first launch that ran this code.
- `prompts.batchSeen`: the card's batch id.
- `prompts.liveNotesIdleDismissed`
- `prompts.savedRowCount` and `prompts.savedRowDismissed`
- `prompts.historyVisited`
- `prompts.historyTipDismissed`
- `prompts.betaPlatformsDismissed`: a sorted list such as `['android','ios']`.
- `prompts.recordHintDismissed`

The batch id is a constant in code, changed when the card's items change. Patch releases keep it.

## Testing

- **Unit tests for the coordinator:** order, one per launch, ① waiting for idle, ③ and ⑦ exempt.
- **Unit tests for every show and end condition** in the table, including community builds, a fresh install, and both beta platforms (open, closed, invalid hosts).
- **Component tests:**
  - ① with and without each item;
  - "Set up live notes" running the explanation and turning live notes on, with nothing turned on when cancelled;
  - ③'s action opening the record;
  - ④'s import button not opening a file picker for a user who can't import;
  - ⑤ listing only open platforms.
- **E2E:** an upgraded user sees ① once on the idle screen; a session afterwards shows no proactive prompt; ③ appears after a 1-minute session.
- **Manual:** check every prompt at the smallest window size and the largest text setting, in English, Chinese and Arabic (RTL).

## Left to the builder

- Exact styles, within the existing Modal, hint and notice patterns.
- Where the coordinator store and the version-file reader live, following the repo's layout.
- The 28 other locales' wording.
