# Per-side Translate switch

Date: 2026-12-12. Builds on the session and audio page design (`2026-12-08-session-audio-page-design.md`, §6.6, §6.7,
§8), which shipped in v0.56.0.

## 1. Intent

The sound drawing on "Session and audio" draws a Translate switch on each row: my row (what I say) and the other side's
row (what the other side says). Today the two are one setting, `transcriptionOnly` on the line-up: flipping either moves
both, and the whole session either translates or only transcribes.

The owner, looking at it in Both mode (2026-12-12): two switches drawn and bound together feels wrong; each should
control its own side. So each side gets its own Translate setting, and a Both session can translate one side while the
other side is only transcribed.

Typical use: I understand the other side's language, so I only want their words written down, while what I say is still
translated and spoken for them (or the reverse).

## 2. Goals, non-goals, anti-goals

Goals
- Each row's Translate switch flips that side only. Off on a side means that side is transcribed and nothing more: no
  translation, no speech.
- A Both session with one side on and one side off runs, is billed, recorded, shown and exported as exactly that.
- With both sides on, or both off, everything behaves as v0.56.0 does today (one plan for the run).

Non-goals
- Local Inference and Local Native in Both quietly transcribe a side whose direction has no translation model, and the
  record still names a translator (`providers/localInference/check.ts:24-31`, `config.ts:207`,
  `providers/local_native/config.ts:53`). That is today's behaviour for a side that is on, and stays as it is here.
- Changing a switch during a session. Still locked with the rest of the line-up (owner, 2026-12-12 09:23Z: 「会话进行中不可以修改」).
- A different transcriber, translator or voice per side. Both sides keep the one line-up.
- Any backend change. The hosted session-key request has no translation field (`providers/soniox/leaseRequest.ts`).

Anti-goals (a failure even if it "works")
- Translating the off side and hiding the result: it spends Kizuna AI credit and local compute, and the record would say
  the side was translated.
- Any surface where the two switches still move together, or where one side's switch greys or dims the other side's row.
- A transcript that goes blank for the off side because its view shows only translations.

## 3. Approaches considered

| | Approach | Trade-off | |
|---|---|---|---|
| A | **A plan per side, fixed at Start.** The side with Translate on runs today's full plan; the side with it off runs the transcriber alone (the same transcription service, its transcription-only unit, as a transcription-only session does today). Every place that asks "does this session translate?" asks "does this side translate?". | Touches start-up, the hosted request, the record, the view and the switches. No backend change. | **Picked** (owner, 2026-12-12 12:00Z: 「看着意思是对的」) |
| B | Keep translating both sides and hide the off side's translation. | Smallest change, but spends credit and compute for nothing, and the record lies. | Rejected (anti-goal) |
| C | Keep one setting and draw one switch. | Least work, but it is the opposite of what the owner asked for. | Rejected |

## 4. Stored state

- The line-up stores one Translate setting per side: my side (the `speaker` leg) and the other side's (the `participant`
  leg). Default on for both.
- Reading what is stored today:
  - no flag: both sides on (as today);
  - `transcriptionOnly: true` (written by v0.56.0): both sides off.
- **Downgrade must not lose the line-up (my call).** v0.56.0's validator (`stores/lineUpStore.ts:88`) rejects a
  `transcriptionOnly` that is not a boolean, which would throw away the whole stored line-up; it ignores fields it does
  not know. So the per-side setting goes in a new optional field, and `transcriptionOnly` keeps its meaning for an older
  app: written `true` only when both sides are off, `false` otherwise. An older app then reads a mixed line-up as
  translating both sides, which is safe. The exact field name and shape are the builder's.
- **After a downgrade the two can disagree (my call).** v0.56.0 copies the whole line-up when it writes
  (`lineUpStore.ts:392`, `lib/plan/choose.ts:57`), so it keeps the new field while flipping `transcriptionOnly`.
  Reading rule: `transcriptionOnly: true` means both off, whatever the new field says (the older app turned Translate
  off); `transcriptionOnly: false` with the new field saying both off means both on (the older app turned it back on);
  otherwise the new field.
- The setup wizard writes both sides on whenever it writes a line-up (`replace()`, `stores/lineUpStore.ts:300`, today
  `transcriptionOnly: false`).
- `choose()` (`lib/plan/choose.ts:82-85`) composes with Translate on to keep the line-up valid for later; it does that
  for both sides on.
- **Each side keeps its own setting across modes (my call).** In Me mode only my side runs, in Other mode only the
  other side; the side that does not run keeps its stored setting, dimmed, as every switch of a side that does not run
  is today (`audioPanel.lockedByMode`). Consequence, and a change from v0.56.0: turning Translate off in Me mode no
  longer also makes Other mode transcription-only.

## 5. Which sides count

Everything below reads the sides **that run in the current mode** (`legsFor(mode)`): my side in Me, the other side's
in Other, both in Both. A side that does not run is ignored: its setting neither restricts the transcriber list nor
greys a card. "A side is off" below means a running side with its Translate setting off.

## 6. What the user sees

### 6.1 The drawing (`components/Settings/sections/SoundFlow.tsx`)

- Two independent Translate switches, one on each row, each its own focusable `switch` for keyboards and screen
  readers. No more mirror copy; hovering one lights only its own row.
- Each row draws its own boxes from its own side's plan (today both rows are drawn from the one plan's units,
  `SessionFlow.tsx:44-47`; line 49 is only the no-plan fallback). In a mixed session one row can read
  "Transcribe + translate · Soniox" and the other "Transcribe · Soniox", with translate and speech dashed on the off
  row. The off row draws nothing into the playback device (their row); what my off row sends into the virtual
  microphone is §6.7.
- Tip text (my call): on: "Translate · on. Off means this side is only transcribed."; off: "Translate · off: this side
  is only transcribed." The old tip's "both rows change together" goes away.
- Lock reasons, per switch, as today's single switch has them (`sessionSwitches.ts:116-130`): locked in a session;
  turning off with face-to-face asked for; turning off with no transcriber, or a transcriber that cannot transcribe
  alone. Turning a side back on is always possible outside a session.

### 6.2 The switch list (`SessionSwitchList.tsx`, under 640 px, the extension, face to face)

- The "Both sides" group goes away. Each side's Translate switch is the first item of its own group: "What I say" and
  "What the other side says" (my call). Each keeps the hint "Off = transcribe only".

### 6.3 The other switches and the Audio tab

- My row's switches ("The other side hears", "I hear it too") dim with "This side only transcribes." when my side is
  off; "I hear" dims the same way when the other side is off. Passthrough does not dim when my side is off: §6.7. Each row only by its own side's setting (today
  all of them read the one flag, `sessionSwitches.ts:135-155`).
- The Audio tab's speech rows follow the same rule: "Translation the other side hears" and "I hear it too" by my side;
  "Translation I hear" by the other side.
- The reason text changes from "This session only transcribes." to "This side only transcribes." (my call), with its
  translations in every locale.

### 6.4 The Line-up tab (`LineUpCategory.tsx`)

- The translation and speech cards show "Not used this time" only when **no** running side translates (today:
  whenever the flag is on, `LineUpCategory.tsx:621`).
- When exactly one side translates, the translation and speech cards are in use, and carry one short line saying which
  side they serve: "Used only for what I say this time." / "Used only for what the other side says this time." (my
  call; the builder picks where the line sits).
- The transcription card lists only services that can transcribe alone when **any** running side is off (today: when
  the flag is on, `LineUpCategory.tsx:223`). The rule that derives them from the units (§8.3 of the 12-08 design) is
  unchanged.
- A stored line-up whose running side is off with a transcriber that cannot transcribe alone keeps it selected, its
  card says so, and Start waits on today's refusal `lineup_not_transcribing_alone` (`lib/plan/compose.ts:78`). This can
  now also happen by switching mode (e.g. the other side's setting was off while I picked such a transcriber in Me mode,
  then I switch to Both). Turning that side's Translate back on clears it.

### 6.5 The sentence (`SessionSentence.tsx`, `LanguagePairSection.tsx:410`)

- Each side's part follows its own setting. A side that is off keeps only who speaks what ("the other side speaks
  English"); a side that is on keeps today's hear/read words. With both off, today's fold.
- The target-language select stays whenever the other side's language is still needed, which it always is in Both.

### 6.6 The main window, the subtitle window, the Focus view

- A side that was off in the run on screen shows its original where its view would show only translations, as today's
  whole-run rule does (`shownWhenTranscribing`, `focusShownWhenTranscribing`), but per side. The side that translated
  shows as set.
- It is the run on screen that says so, not the switches now, as today (`conversationSet.ts:20-26`).
- `PanelToolbar` and `SubtitleView` take the per-side fact where they take `transcribesOnly` today; the builder decides
  what the toolbar does for a mixed run (it must not hide display choices the translating side still needs).

### 6.7 My voice into the virtual microphone when my side is off

Today nothing goes into the virtual microphone with Translate off, and Passthrough only runs while "The other side
hears" is on (`lib/audio/routes.ts:52-58`). In a meeting that listens to Sokuji's virtual microphone, turning my side
off would then make me silent to the other side.

Decided (owner, 2026-12-12 12:24Z, card aff216ee: "follow the Passthrough switch"):
- While my side is off, Passthrough works by its own switch and volume, without "The other side hears": on, my
  microphone goes into the virtual microphone at the Passthrough volume; off, nothing goes in. Nothing is turned on for
  the user.
- So with my side off, Passthrough is not dimmed (on my row, in the switch list and on the Audio tab), its volume is
  usable, and the drawing draws the microphone → virtual microphone line by the switch.
- The same holds when both sides are off (today's transcription-only session), since my side is off there too (my
  call).
- The key's gating stays as today (`passthrough.gate`: only while held under push-to-talk; push-to-translate's
  managed passthrough while the key is up). Builder's call if a mode turns out to make no sense with my side off.
- With my side on, nothing changes: Passthrough still needs "The other side hears".

## 7. The plan and the run

### 7.1 One plan per side

- The run's shape (`RunShape`, built by `readShapeFromStores`, `lib/session/appShape.ts:199-242`) carries a plan for
  each running side. Both sides on: today's full plan, both legs. Both off: today's transcriber-alone plan, both legs.
  Mixed: the full plan for the side that translates, the transcriber-alone plan for the side that is off.
- Both plans use the same transcription service, so the run's provider id (`run.ts:184`), the transcription account and
  the stored pair are one, as today.
- How the type carries the second plan is the builder's call. It must not let code that reads "the plan" silently get
  the wrong side's: every reader listed in §7.3 is checked.
- `planFromStores()` today returns one plan and is read by many surfaces (the cards, the gate, the drawing). The builder
  decides whether it returns both or a second function answers the other side's; either way the composer is asked
  once per distinct plan, and the transcriber-alone plan is composed only when some running side is off.

### 7.2 Start-up (`lib/session/run.ts`)

- Each leg's configs are built from its own side's plan (today one plan for both, `run.ts:322-337`).
- `admit` is called once per provider, with every leg's config for that provider's unit on that leg, even where the two
  legs run different units of it (today once per unit of the one plan, `run.ts:340-343`, which Local Inference relies
  on, `providers/localInference/provider.ts:85-94`). In a mixed local session the device's memory for both legs is then
  still added up, and the off leg counts no translation or speech model.
- The run's model names (`describePlan`, `run.ts:359`, today from the speaker's configs) name every model either leg
  uses, so a run where my side is off still records the other side's translation model.
- What assumes one plan for both legs is the run's start path: the `sole` and `together` checks (`run.ts:405-406`) and
  `startCompositeBoth(plan, …)` (`run.ts:512`, through `lib/plan/compositeBoth.ts:38-42`, `compositeLeg.ts:22-28`,
  `compositeStages.ts:25-34`). Soniox's own `startBoth` already starts each leg with its own config when the legs are
  split (`providers/soniox/adapter.ts:709-727`); only the shared-or-split choice reads the speaker's config (`:733`).
  How a mixed run is started (each leg on its own, or the both-legs path taught a plan per leg) is the builder's call,
  with these held:
  - Soniox's shared Both (one connection for both sides) never applies to a mixed run, as it already never applies when
    Soniox transcribes alone (`asksTranscriptionAlone`, `leaseRequest.ts:90, 119`). The speaker's config takes the
    shared setting from the user (`providers/soniox/config.ts:103`), so it is forced off for a mixed run, in the config
    and in the hosted request alike.
  - Agent text stays off for two split Soniox connections, as `startBoth` does today (`adapter.ts:711-712`): a mixed run
    must not reach `buildSoniox` (`config.ts:100`) with both legs running and agent text asked, which was measured to
    make talk-over worse.

### 7.3 Every reader of "does it translate / speak"

These read the run-wide plan or flag today and read the side's own after this change:

- `contextsFor` and `legSpeaks` (`lib/session/shape.ts:171-191`): a leg's `speech` from its own plan, so an off leg is
  never spoken.
- `speakFor` (`shape.ts:78-88`): "the other side hears" and "I hear it too" false when my side is off; "I hear" false
  when the other side is off.
- `planLanguages` (`shape.ts:121-164`) and the gate's reversed-pair check (`shape.ts:283-300`): the participant leg's
  check reads whether the participant leg translates (`reverseHeard` when it does not, `reverseSupported` when it does).
  The language lists the settings show come from the full plan whenever any running side translates.
- Automatic language (D20: an automatic source never reverses, `reverseSupported`, `lib/provider/languages.ts:40`): my language may be automatic unless the other side's leg
  translates (it would translate into my language). That is today's rule with "the session" read as "the other side's
  leg": Me mode as today; Other and Both allow automatic when the other side is off.
- `checkPlan` and `planRefusalFor` (`lib/plan/checks.ts`, `shape.ts:201-209`): each leg checked against its own plan; a
  refusal names its leg where it is about one leg.
- `stageIdsFor` (`lib/lineup/catalog.ts:110-114`), `stagedAnalytics`, and the stages handed to the conversation
  (`run.ts:484`): see §8.
- The Kizuna AI hosted request (`providers/soniox/leaseRequest.ts`): one request per run, as today, read from both
  legs: `bothSplit` true when the sides differ; `textOnly` true when my side is off (nothing of mine is spoken);
  `participantSpeaks` false when the other side is off. The floor (`kizunaBudget.ts`) prices the same roles, so the two
  keep agreeing. No backend change.
- A voice-only request (Kizuna AI speaks under another transcriber, `voiceOnlyRequest`): a leg that is off does not
  speak, so it asks no speech key for that leg.
- `balanceRefusal` (`shape.ts:228-257`): the floor of the request above.
- Readiness (`lib/session/appShape.ts:324-333`, `stores/providerStore.ts:414,471`, each provider's check): told which
  stages each running leg uses. Today Local Inference and Local Native insist on my direction in Both
  (`providers/localInference/check.ts:24-31, 91`); with my side off and the other side on, they insist on the other
  side's direction's translation instead, and an off leg asks for no translation or speech model. The line-up cards'
  "Needs a model" and the model libraries' "In use" marker follow the same per-leg stages.
- `useFaceToFace` (`components/MainPanel/useFaceToFace.ts`): unchanged, because face-to-face never allows a side off
  (§7.4).
- Push-to-talk and push-to-translate: behave as they do today with my side's speech off when my side is off; untouched
  when only the other side is off.

### 7.4 Face-to-face

No transcription-only unit supports face-to-face (12-08 design §8.5). With face-to-face asked for (Both and "beside
me"), neither side can be turned off, each switch greyed with today's reason. A stored line-up with a side off and
face-to-face asked for is refused by the gate with today's notice.

## 8. Records: History, export, notes, analytics

- The record keeps `stages` (`lib/history/types.ts:14`) as the stages the session used: for a mixed run, the
  translating side's (translation and speech named). It gains one optional field naming the sides that were only
  transcribed (my call; name and shape the builder's). Absent: none, so every existing record reads as before, and a
  record with `translation: null` still reads as both sides transcribed only.
- `transcribedOnly(info)` (`lib/session/conversationSet.ts:25`) becomes per side: a side was only transcribed when the
  stages' translation is null or the side is in the new fact. It reads the live run's `ConversationInfo`, so the fact
  goes there (`run.ts:484`), and into the info History's export rebuilds from a record
  (`components/History/RecordExportMenu.tsx:81`). Its readers today are the main window and the subtitle window
  (`MainPanel.tsx:184`, `lib/subtitle/appSession.ts:61`); History's record view and notes do not read it and show
  nothing new.
- The History bridge stores services as JSON (`electron/history-store.js`); the builder confirms the new field
  round-trips and that an older app reading the record ignores it.
- The export already writes "(no translation)" for a sentence without one (`lib/export/exporter.ts:47`); with mixed
  stages it names the translator as a several-services run does today (`stagesOf`, `exporter.ts:85`).
- Analytics: the start event says which sides only transcribed (a property the builder names), so a mixed run is not
  counted as a fully translated one.

## 9. Tests

- Store: reading no flag, v0.56.0's `transcriptionOnly: true`, and the new per-side field; writing keeps
  `transcriptionOnly` true exactly when both sides are off; an older-shape validator accepts what is written.
- Switches: each flips only its own side; dims and locks per row; matrix of mode (Me, Other, Both), each side on/off,
  face-to-face asked, transcriber with and without a transcription-only unit, in a session.
- Plan and run: the four Both combinations and the single-leg modes give the right plan per leg; a mixed run with
  Kizuna AI (Soniox), own-key Soniox, Local Inference and Local Native starts the right unit per leg, opens two
  connections for Soniox, speaks only on the translating leg, and records the right models.
- Hosted request and floor: mixed requests and their roles (`requestedRoles`) for each side off, shared Both setting
  on and off, the participant-speech flag on and off; the floor prices the same roles.
- Gate: D20 per side; the participant leg's reversed-pair check per side; face-to-face with a side off.
- View: a mixed run shows the off side's original under "translation only" in the main window, the subtitle window and
  Focus; a past mixed run keeps that after the switches change.
- History and export: a mixed record round-trips and exports; old records unchanged.

## 10. Left to the builder

- The stored field's name and shape (§4), the record's new field (§8), the analytics property.
- How the run shape carries a plan per side, and whether `planFromStores` returns both (§7.1).
- Whether a mixed Soniox run starts each leg on its own or `startBoth` learns per-leg configs (§7.2).
- What the toolbar does for a mixed run (§6.6), and where the cards' "used only for" line sits (§6.4).
- Exact wording in every locale of the strings marked as my call.
