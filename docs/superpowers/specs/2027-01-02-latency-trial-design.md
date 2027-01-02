# Trial: see where the delay comes from: design

**Status:** design for the owner's approval. The mock-up it follows (third version) is approved.
**Branch:** `feat/latency-trial`, from main `168543d45` (v0.63.0).
**Inputs:** the approved mock-up, measured runs made for it, and read-only surveys of the client. Code references are at
`168543d45`.

## 1. Why

Users say "the delay is long", and neither they nor we can tell where it comes from. The delay is a sum: the service
waits for the end of a sentence, translates, the client waits for more words, a voice is generated, and the sound queues
behind the previous one. Some of these waits are settings the user can change and some are not, and today nothing shows
which is which. A user who changes settings compares by feel, with a different sentence each time.

A **trial** answers it: say something once, see on one timeline where the time went, change what the biggest wait points
at, run it again, and hear the difference.

Measured for the mock-up (one synthetic Korean recording, one run per row, so ± a few tenths of a second):

| Change | Average until heard |
|---|---|
| sensitive cutting, wait 1.5 s, 1.0× | 6.3 s |
| wait 0.4 s | 5.6 s |
| and voice speed 1.3× | 5.2 s |
| and the same content said in shorter sentences | 3.5 s |

These figures were worked out per phrase, outside the client; the tab's average is per row (§7.4), so the two are
not to be compared.

The largest gain came from how the user speaks. So both loops matter: the same recording with other settings, and the
same settings with a new way of saying it.

## 2. Owner decisions (binding)

| Decision | Source |
|---|---|
| Record a passage, see which stage the delay is in, get a pointer to what to change, run again, hear it again | owner, 2027-01-01 |
| One recording holds several sentences. It may be longer than a minute; five minutes is fine | owner, 2027-01-01 (replaces the first limit of about a minute) |
| Next try: the same recording with other settings, or the same settings with a new recording | owner, 2027-01-01 |
| The cost of each try is acceptable | owner, 2027-01-01 |
| Speech-to-speech services may show fewer stages | owner, 2027-01-01 |
| One timeline, its lanes from top to bottom, the last one the sound that is heard; not one row per sentence | owner, 2027-01-01 (mock-up v3) |
| It works for streaming services that never cut | owner, 2027-01-01 (mock-up v3) |
| The speech stays one continuous waveform; each cut is a line on it, and the user is told that cutting can be tuned | owner, 2027-01-01 (mock-up v3) |
| Push-to-talk, push-to-translate and translating only the other side can be tried too; face-to-face cannot | owner, 2027-01-01 |

Everything below that is not in this table is a proposal.

## 3. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| **A. A second runner for trials.** `createRunner(deps)` takes every port by injection. A trial builds one with its own source (microphone, then the recording), its own playback (silent, recording what would be heard) and a trace port | The run, adapters, settings and plan are the real ones, so a trial measures what a session does. Needs a few small optional additions to the contracts, and a rule that only one of the two runners is active | **Recommended** |
| B. The app's own runner with a swapped source | Least new code, but a trial would enter the conversation, History, notes, analytics and the meeting's microphone, and every one of those would need a "not in a trial" branch | Rejected |
| C. A separate test harness per service | Free to measure anything, but repeats every adapter, drifts from them, and measures itself rather than the session | Rejected |

## 4. Goals, non-goals, anti-goals

**Goals**
- From one recording, show every stage the client can observe, on one time axis, for every service a line-up can use.
- Name the largest wait that can be tuned, and lead to (or apply) the setting.
- Compare tries on the same recording by numbers, by picture and by ear.
- A new service gets a correct timeline with no trial-specific code.

**Non-goals**
- Measuring the meeting app or the other side's network. The page says so.
- Judging translation quality. The text is shown, never scored.
- Searching for the best settings automatically, or running several settings in one go.
- Trying face-to-face or typed text, or both sides in one try (§6.5).
- Keeping tries after the app closes, or exporting them.

**Anti-goals** (a failure even if it works)
- A lane that shows a guess. What the client cannot see is merged into one honest lane (§7.3).
- A hint that names a setting the current line-up does not have.
- Trial sound reaching a meeting; trial text in History, notes or analytics.
- A per-service branch in the trial's code.

## 5. What the user sees

### 5.1 Where it lives

A third tab, "Trial" (试说), beside "Line-up" and "Audio" in Settings › Session and audio (`SessionTabs`, `SessionTab`).
It is no new window, page or layer: the translation mode, the sentence and the drawing stay above it, as for the other
two tabs, and show what is being tried.

| Alternative | Why not |
|---|---|
| A panel or dialog over the settings | the user goes back and forth between the timeline and a setting; a layer would have to be closed each time |
| A page of its own, like History | a settings tool, not a place to work; the session's settings would be a page away |
| On the conversation page | a try must not look like a session, and the page is full |

- **To a setting and back.** A hint's "Open the setting" is `navigateToSettings`, which switches to the right tab and
  highlights the control, as every link does today. Going back is one click on "Trial". The recording, the tries and the
  place in the timeline are kept in the trial session, not in the tab, so nothing is lost.
- **Ways in.** The tab; a small "Trial" link beside the settings that govern delay (the providers' cut and wait settings,
  turn detection, playback speed), which opens the tab through a new `trial` target; and the settings search
  ("latency", "delay", "trial"). Nothing is added to the conversation page.
- **During a session** the tab can be opened and past tries looked at, but not run: the button is off, with its reason.
- **During a try** the languages, line-up and audio settings are locked with the page's usual locked line, which then
  names the trial. Switching tabs lets it go on; leaving the category or the settings drops it (§6.7).
- **The extension** has the same tab in its side panel, in the narrow layout below. Under face-to-face the tab stays and
  says why it cannot be used.

### 5.2 The tab

Labels below are the English ones; every locale gets them.

```
 Trial                                                                 [x]
 (o Record)   up to 5 minutes; one is usually enough. Say it the way you would in a meeting.
 ----------------------------------------------------------------------
 Try 2: first sound 3.1 s, about 5.6 s until heard, 6.0 s more after you stop
 [> Hear this try]  [Zoom]
 You say          ~~~~|~~~~~~~|~~~~~|~~~~~~     | = the service cut here
 Recognise+transl.    ##      ##    ##
 Wait for words         ===     =      ==
 Make the voice            ##    ##      ##
 Queue                       ==     ====   ===
 The other side hears          ~~~~~  ~~~~~~~  ~~~~~~
 Last try                         ~~~~~~  ~~~~~~~~ ~~~~~~
                  0    5    10   15   20   25   30 s
 ----------------------------------------------------------------------
 Next: wait before speaking. The translation was there and waited 0.8 s
 on average for more words. [Change to 0.4 s] [Try again, same recording]
                            [Record again]
 ----------------------------------------------------------------------
 Tries  recording  what changed       cuts  first  average  after you stop
 2      A          wait 0.4 s         9     3.1    5.6      6.0
 1      A          -                  9     3.9    6.3      7.2
```

- **One timeline.** Lanes that the line-up does not have are absent, not empty. Waits that can be tuned share one
  colour of their own, whichever lane they are in, and the legend says so in words, not by colour alone.
- **Cuts.** A click on a cut line says that the service decided a sentence ended there, and names the setting that
  decides it, when there is one. Where the client knows no cut, there is no line.
- **A block** says what it is, how long it took, its original and its translation, and whether it can be tuned.
- **Hear this try** plays the user's voice quietly with the translation over it, at the real spacing, with a moving
  playhead. It plays on "My playback device" only.
- **Last try** shows the previous try of the same recording, so a change is visible.
- **Tries** lists what differs from the try before it. A click shows that try again.
- **Long recordings.** The timeline shows about 30 s at a readable scale and scrolls, following the sound. A strip above
  it shows the whole recording, with the slowest places marked; a click goes there.
- **Narrow windows and the extension:** the lanes' names sit above them, and the timeline scrolls sideways.
- Every block and cut is a real button with a full label, so the timeline reads in order with a screen reader.
- While a try runs, the lanes fill in as events arrive, with "Stop here" to end early.

**Streaming services** (the transcription unit never cuts, §7.5) use: You say · Original arrives · Translation arrives ·
The other side hears. The arrivals are ticks, and the numbers are first sound, longest silence in the middle, and how
long it goes on after you stop.

## 6. Running a try

### 6.1 The trial session

`createTrialSession` (`src/lib/trial/`) holds the recording, the tries and one runner, built with trial ports:

| Port | In a trial |
|---|---|
| `readShape`, `prepareShape`, `ensureReady`, `planRefusal`, local and native models, punctuation, `network`, `platform`, `clock` | the app's own, unchanged; `readShape` with the overrides of §6.4 |
| `openSource` of the tried side | its own source (the microphone, or the other side's chosen source), teed into the recording (first try), or the recording (later tries) |
| `openSource` of the other one | `silentSource()`, when the line-up runs both sides |
| `playback` | `TrialPlayback` (§6.3) |
| `speed` | the app's setting |
| `trace` (new, §7.1) | the try's trace |
| `onRunEnded`, `speechReview`, `audioTap`, `replayAudio`, `micMuted` | absent |
| `frames` | absent: frames carry what was said, and the Logs panel would keep it. A failed try is explained by its notice |
| `analytics` | dropped, except §9 |

### 6.2 The recording

- 24 kHz mono, as every source, at most 5 min, in memory (about 14 MB). Recording stops by itself at the limit, with a
  countdown over the last 15 s.
- A replay takes as long as the recording, and the tab says how long before it starts. "Stop here" keeps what there is:
  the numbers then cover the stretch that was run, and a comparison with another try uses the stretch both ran.
- **The first try runs while the user speaks**, so they speak once and see lanes at once. Recording starts when the run
  is live; until then the button says it is connecting. If the run fails to start, nothing is recorded.
- Later tries replay the recording at real speed, one chunk of the microphone's size at a time, paced against the clock
  and not by counting timer ticks, so that a late timer catches up. Sent faster, a service would cut and queue
  differently.
- After the recording's end the source sends silence in every try. So the first and the later tries end alike, and a
  service that needs silence to close the last sentence gets it.
- If a chunk was ever more than 250 ms late, the try is marked "disturbed: this computer was busy", and no hint is
  drawn from it.
- The recording carries its source's processing. Changing the source language, the microphone, the other side's source, noise suppression or
  echo cancellation therefore asks for a new recording, and the page says which change caused it.

### 6.3 Trial playback

`TrialPlayback` runs the app's own `ClipQueue` and `SpeedStage` over a silent `AudioTimeline` that advances with the run
clock and keeps each clip's samples with its scheduled start. So queueing, the speed setting and trimming behave as in a
session, and the heard time of each clip is exact. Nothing is connected to an output: no device, no virtual microphone,
no tab. Afterwards the kept clips are placed at their times and mixed with the recording (about −14 dB) for listening.

### 6.4 The shape

The trial reads the same frozen shape as Start, with two overrides: review before speaking is off (a try has nobody to
press Send), and screen context is not captured. Polish, glossaries, models, voices and turn detection stay as they are:
they are what is being measured.

Both sides stay open when the line-up has both, with a silent other side. Some services share one connection between the
sides and cut differently on it, so running the user's side alone would measure a different session.

### 6.5 Which side, which turn mode, and when it is not offered

**Side.** A trial tries one side. With only one side translated, it is that one. With both, the tab asks "What I say"
or "What the other side says", my side first. For the other side the recording comes from its source as chosen in
Settings (the whole system, an application, the tab), so something must be playing: a call, or a video in that language.
The tab says so before recording. The lanes read "The other side says" and "I hear", and hints point to that side's
settings and voice. Each side has its own recordings; a try compares only with tries of the same recording.

**Push-to-talk and push-to-translate** (my side only; the other side always runs automatically). The user records as they
would speak: a hold button in the tab, and the usual key, drive the trial runner's `press` and `release`. The recording
runs through the pauses and keeps the time of each press and release, and a replay repeats them at the same times. The
waveform shades the held parts; only they reach the service, as in a session. A release is drawn as an exact cut line
that says "you let go here". Cuts the service makes inside a hold are drawn as usual, where the line-up allows them
(`endpointsWhileHeld`). Push-to-translate sends the original voice out between holds; the trial lets "The other side
hears" show and play it there.

- A recording with presses can be tried again in automatic mode. One without them cannot be tried in a push mode; the
  panel asks for a new recording.
- The `cut` settings that do nothing in a push mode are not listed, so they are never suggested. What is left of that
  wait is the user's own: "let go as soon as you finish", or hold for a shorter stretch.
- A release still counts as in a session: a hold without voice is cancelled.

**Not offered**, with the reason beside the button: during a session; my side while the microphone is muted in the app
(a trial never goes round the user's mute); a side that only transcribes; face-to-face; and whenever Start itself is
unavailable, with Start's own reason. With the translation set to text only, the trial works, and the lanes end at
"Translation shown".

### 6.6 Ending

A try ends when the recording is over and, for 5 s, there has been no adapter event that carries text or sound, no
row is open or being polished, and nothing is queued. Silent samples (RMS under 0.002) do not count as sound. While a
finished translation that should be spoken still has no sound, the wait is 20 s instead of 5: a slow voice is what a
trial must show, not cut off. Upper bound: 2 min after the recording's end; the try is then marked "not finished".
"Stop here" ends it at once, and the timeline shows what had arrived. A run that fails keeps its partial timeline and
shows the run's own notice.

### 6.7 One at a time

A session and a try never run together. `src/app/` gets one "occupied" state, fed by both runners: it locks the same
settings `useSessionLocked()` locks today, disables Start, and feeds Electron's busy flag and the page-hide shutdown, so
a hosted lease or a local model is released when the window closes. Leaving the category or leaving Settings drops a
running try: it is not kept, while a finished recording and the earlier tries are. The app stays occupied until the
dropped run has let go of the microphone, the lease and the models, or the bound of an ending has passed. Start's reason
follows: a trial is running, or, when it only closes, the last run is still stopping (`trial: 'running' | 'closing' |
null` in the subtitle session's input). The sub-window (subtitles) ignores tries.

## 7. What is measured

### 7.1 Additions to the contracts

All are optional, and nothing changes for a caller or an adapter that does not use them.

1. **`RunnerDeps.trace?: { event(leg, e, at) }`**: every adapter event, as it passes the run, with the run clock's time.
   Guarded as the other ports are. `Run.onEvent` is the single point where every event reaches the run. (`lateSpeech`
   is used up earlier, in the composite leg; its sound and its piece still arrive.)
2. **`speechPiece?`** on `SpeechEvents` and `AdapterEvents`, sent wherever the client itself asks an engine for a
   voice, and so knows when it asked: the Soniox, MOSS and Edge voices and both local ones, alone or in a whole
   session, once per piece, when the piece
   ends. Everything in it is known by then; the piece's sound is already in the trace, so its lanes are only completed a
   little later. The composite leg forwards it, as it does `speechRanges`:

```ts
speechPiece?(e: {
  ref: Ref; range?: TextRange; voice?: LegName;
  /** Run clock ms. The piece's first text was handed to the voice. */ receivedAt: number;
  /** The engine was free to take it: later than `receivedAt` when the previous piece was still being made. */ freeAt: number;
  /** The engine was told the piece is complete. */ completeAt: number;
  /** Its first sound arrived; absent: none did. */ firstAudioAt?: number;
}): void;
```

   It carries times and ranges only. `completeAt` may be later than `firstAudioAt` for an engine that starts speaking
   before it is told the text is complete; the wait then ends at the first sound.

3. **`streams?`** and **`latencySettings?`** on `UnitCapabilities` (§7.5, §8).

Each try also keeps a **plan** (`TryPlan`), read from the frozen shape when the run starts, so that its timeline and a
comparison stay right after the settings have changed:
- the provider and unit of each stage, and which stages run on this computer;
- whether the service streams, whether the translation is spoken and can be heard, whether polish is on, and the turn
  mode;
- the kinds of wait that a setting in effect could change, whether one of them also decides the cut after a release, and
  the value of each such setting;
- the settings as they were stored, in effect or not, with their names, so that two tries differ only where something
  was changed. Never a key.

### 7.2 From trace to timeline

`buildTimeline(try, recording): Timeline` is a pure function of the try's trace, clips and plan and of the recording,
tested with recorded traces. Time 0 is when the recording's first sample was spoken, one chunk before the first chunk
was sent, and everything is in milliseconds from it. So a place in the recording and a time on the axis are the same
number.

| Lane | From | To |
|---|---|---|
| You say | the recording's own samples | |
| Cut line | the audio position where the last word of a source segment was heard (`heard`); else an estimate, drawn dashed and called "about here" | |
| Recognise and translate | the end of that segment's speech | its row's translation is complete; nothing is drawn when that came before the speech ended |
| the same as two lanes, when different units do them or both run here: Recognise | the end of that segment's speech | the source segment closed |
| Translate | the source segment closed | its row's translation is complete |
| Polish | `polishing` is set | `polishing` ends |
| Queue, part 1 | `receivedAt` | `freeAt` |
| Wait for words | `freeAt` | `completeAt` or `firstAudioAt`, the earlier |
| Make the voice | the end of the wait | `firstAudioAt` |
| Queue, part 2 | the clip arrived | the sound before it ended; what is left until its first word is its own silence |
| The other side hears | the clip's scheduled start | its end |

**A word's place** is the sound in it: a recogniser may place a whole segment at once, with the silence around it and the
first instant of the next sentence, and 0.2 s or more of that is taken off both ends. A short last word after a pause,
placed in the sound it begins, keeps its place: letters spread over a whole segment leave no gap there. So the pause that the recogniser
waited for is seen as its wait.

**An estimated cut** is at the end of the last sound that the segment's last words can hold: a sound that began less than
0.3 s before they came, or after, is taken to belong to the next sentence. In a sound that goes on, the cut is where the
last words came: it is never later than them, but for the last 0.2 s of a sound that ends just after. Words that still
come, or are rewritten, after the answer began are read in one of two ways. When a sound of this segment had ended by
then, with a pause of 0.5 s or more after it, the service answered a turn and its transcript is late: the cut is at the
end of that sound. Otherwise the service translates while it listens, and the answer says nothing of the sentence's end.
Where no words had come before the answer and no such sound had ended, the start of the answer stands in for the words.
The two readings can be confused: a service that translates while it listens, across a pause that long inside one
sentence, is read as answering by turns. The cut is never after the segment closed, nor after an answer to a turn.
It is never before a word the service did place. With no sound since the cut before, no line is drawn. Where a
segment gives only `timing`, its cut is estimated too.

When the unit that cuts has a `cut` setting, the part of the first lane from the end of speech to the cut is drawn in
the tunable colour.

Recognition and translation are placed per row, the voice's lanes per piece. A row may be spoken in several pieces, and
nothing tells which words of the original a piece belongs to, so the timeline does not claim it.

The two rows above read for a voice that waits for a free engine first. One that gathers the sentence first
(`completeAt` before `freeAt`) has the wait from `receivedAt` to `completeAt`, then the queue from there to `freeAt`.

Gaps under 100 ms are not drawn. A translation that is spoken while it is still growing starts its voice lanes before
the translation is complete; the lanes may overlap, and that is the truth of it.

### 7.3 Where the client cannot see

A service that speaks by itself sends no `speechPiece`. From the end of the speech to the sound is then one lane,
"Service: translate and speak"; a tick in it marks where the translation's first text arrived. A local recogniser
reports its cut late, after its own work; that is recognition time and is shown as such.
Services never report how long their own network or queue took, and the tab does not claim to know.

### 7.4 The numbers

| Number | Definition |
|---|---|
| First sound | from the user's first word to the first translated sound |
| Average until heard (cutting services) | for each row (a source segment and its translation): from the start of its original to the start of its first sound; the mean. With "about here" cuts, the original starts at the first sound in the recording after the previous cut, and the number is shown as "about" |
| Longest silence (streaming services) | the longest gap between two translated sounds while the user is speaking, pauses of the user's own excluded |
| After you let go (push modes) | for each hold: from the release until the translation of its last segment that was heard at all begins, 0 when that was before the release; the mean. A last sound that nobody translates ("um") does not hide the wait for the words before it. A hold of which nothing was heard is not counted |
| After you stop | from the user's last word to the end of the translated sound |
| Cuts | the number of source segments |

"Word" here is sound in the recording above a level measured from the recording itself. A row whose original the
client cannot place is left out of the mean, and if none can be placed the number is not shown. The text-only trial uses
"shown" in place of "heard".

### 7.5 Lanes and settings per service

The tab derives all of this from the line-up; the table is the expected result, and the basis of its tests.

**Lanes by what a stage's unit does**

| Unit | Services | Lanes |
|---|---|---|
| Transcribes and translates, cuts | Soniox, KizunaAI (Soniox) | You say with exact cut lines · Recognise and translate · then the voice's lanes |
| Transcribes only, cuts | Soniox, Gemini (transcription), This device, This device (native) | You say with cut lines · Recognise |
| Translates only | Bing, OpenAI / Gemini / OpenAI-compatible text models, This device, This device (native) | Translate |
| Speaks only | Soniox, MOSS, Edge, This device, This device (native) | Wait for words (Soniox, MOSS) · Make the voice · Queue · The other side hears |
| Does all three on this computer | This device, This device (native) | as the three units above |
| Does all three in the service, cuts | OpenAI Realtime, Qwen, KizunaAI (Qwen), Doubao AST 2.0, Palabra | You say with cut lines ("about here") · Service: translate and speak · Queue · The other side hears |
| Does all three in the service, never cuts | Gemini Live Translate, OpenAI Translate, OpenAI Live | the streaming timeline of §5 |

Notes, each checked in the code:
- Gemini's dialogue models cut by turns while the provider's one capability says it does not cut. `boundaries` is a
  function of the settings (`Provider.capabilities`), but Gemini answers one value for every model. The trial needs the
  true one, so it asks a new optional capability, `streams: boolean`, which Gemini answers by model; absent, it is
  `boundaries === 'silence'`. `boundaries` itself drives the transcript's display and stays as it is.
- Only Soniox, and the local recognisers for finished sentences, say where in the audio the words were (`heard`). Every
  other service gets the dashed "about here" line.
- Doubao's rows carry no pairing id, and Gemini Live Translate may send sound that belongs to no row. Such sound is
  drawn in "hears" and counts for first sound and after-you-stop, but not for the average.
- Edge, Doubao, This device's voices and the native voices that do not stream hand over a sentence's sound when all of
  it is made; "Make the
  voice" then ends at the whole sentence, which is when it could first be heard.

**Settings that change the delay**

| Service | Setting (key) | Range, default | Governs |
|---|---|---|---|
| Soniox, KizunaAI (Soniox) | `endpointSensitivity` | -1..1, 0 | cut |
| | `endpointMaxDelayMs` | 500..3000 ms, 2000 | cut |
| | `endpointLatencyAdjustmentLevel` | 0..3, 0 | cut |
| Soniox as the voice | `speechWaitMs` | 200..2000 ms, 400 | wait |
| Qwen, KizunaAI (Qwen) | `pauseMs` | 500..6000 ms, 2500 | cut |
| Gemini, dialogue models | `vadSilenceDurationMs` | 50..3000 ms, 500 | cut |
| | `vadEndSensitivity` | low / high, high | cut |
| OpenAI Realtime, normal detection | `silenceDuration` | 0..2 s, 0.5 | cut |
| OpenAI Realtime, semantic detection | `semanticEagerness` | Auto / Low / Medium / High, Auto | cut |
| OpenAI Realtime, reasoning models | `reasoningEffort` | minimal..xhigh, low | translate |
| Palabra | `segmentConfirmationSilenceThreshold` | 0.3..2 s, 0.7 | cut |
| | `desiredQueueLevelMs`, `maxQueueLevelMs` | 3..15 s, 8; 12..60 s, 24 | the service's own buffer |
| Text models | `translationReasoning` | by model, lowest | translate |
| This device (both) | `settings.turnDetection.minSilence` | 0.05..2 s, 1.4 | cut |
| | `endOfTurn`, `smartTurnCheckAfter` | normal / smart; 0.03..0.5 s, 0.3 | cut |
| Every voice whose sound does not arrive in real time | `autoMaxSpeed`, or `fixedSpeed` in fixed mode | 1.1..2.0, 1.5; 0.5..2.0, 1 | speed |
| Any line-up with polish | `optimizeSpeechProvider` | off by default | polish |
| Gemini Live Translate, OpenAI Translate, OpenAI Live, Doubao, Bing, Edge, MOSS, Gemini (transcription) | none that changes the delay; another model or service | | |

Gemini, OpenAI Translate and OpenAI Live state `speedLimit: 1`: their sound arrives in real time, so a faster voice has
nothing to play. The speed hint is never given for them. Any other limit caps the hint (Soniox: 1.6).

## 8. Hints

`suggest(timeline, settings): Hint | null` is pure as well. It adds up each tunable wait, takes the largest whose mean
is
over 0.3 s, and names one change. One change at a time, or the comparison means nothing.

| The largest wait | Hint |
|---|---|
| Push modes: from the end of speech to the release | let go as soon as you finish |
| From the end of speech to the cut | the setting that decides cuts, in the unit that cuts |
| Wait for words | the unit's own wait, when it has one |
| Queue | the voice's speed, up to the unit's `speedLimit`, and not at all when that is 1; then shorter sentences |
| Polish | turn polish off, or use a faster polish model |
| A cut inside a sentence (a segment whose text does not end a sentence, followed within 1 s by more speech) | make cutting less sensitive; this one comes before the others, since it breaks the translation |
| Recognise, Translate, Make the voice | compare another model or service for that stage |
| None over 0.3 s, or nothing left to tune | say it in shorter sentences and record again, or compare another model or service with the same recording |

- **Where settings come from.** A unit's capabilities may list `latencySettings`: what the setting
  governs (`cut`, `wait`, `speed`, `translate`), its key, its range and step, which direction is faster, and its
  `navigateToSettings` target. The trial reads this list and knows no service by name. A test requires every key to
  exist in the provider's defaults. The shared ones (turn detection, speed, polish) are listed once, beside the trial.
- **Only what is known to help is suggested.** Sensitivity, pauses, the Soniox wait and the speed shorten their lane by
  what they are. `translate` settings, Soniox's adjustment level and Palabra's buffer are listed with `suggest: false`:
  the block says the setting exists and links to it, but no hint is given until a measurement shows its effect.
- **The size of a step.** Half the distance to the fast end, never beyond the range, rounded to the setting's step. A
  hint is not repeated for a recording after a try in which the lane it aimed at did not shrink by 0.2 s on average; the
  next one is offered instead.
- **Which setting first.** A unit lists its settings in the order to try them, and lists only those in effect: the list
  is a function of the settings. Soniox: sensitivity, then the maximum delay. Gemini: the silence, then the end
  sensitivity. This device: `minSilence` in normal mode, `smartTurnCheckAfter` in smart mode.
- **Less sensitive cutting is for the translation, not for speed.** It is judged by fewer cuts inside sentences, and it
  says that the delay may grow. Once applied, no hint for the same recording asks for more sensitive cutting again.
- **Apply** writes the real setting, the one the user sees in Settings, and the tab offers "Undo". Nothing is written
  without a click. Choices that are not a value (a model, a service) get "Open the setting" instead.

## 9. Privacy, cost, analytics

- The recording and the tries are in memory only, gone when the app closes, with "Delete" in the tab. Never in
  History, never in the Logs panel's text, never sent anywhere but the services the line-up uses.
- At most ten tries are kept, and at most 100 MB of sound. A recording is kept as long as a kept try uses it, since
  nothing could draw that try without it, and it counts toward the 100 MB. Past that the oldest tries lose the sound that
  was heard and keep their timeline and numbers; if the recordings alone are still too much, the oldest go together with
  their tries. The recording in use is never dropped.
- A try on a cloud service is billed as a session of its length is, and the tab says so before the first one. A
  line-up with both sides open on separate connections is billed for both, as in a session. Whether two
  sides share one is the unit's own say, `oneConnection?` on `UnitCapabilities`, from the rule its adapter goes by.
- One analytics event, `latency_trial`, once per finished try: the provider id of each stage, the side, the turn mode,
  whether the service cuts or streams, whether the translation was spoken or only shown, whether it was a new
  recording or a repeat, first sound, average, after you stop and the number of cuts (§7.4), how the try ended, and the id of the setting a hint changed since the try before. A
  number that is not known is null. No text, no sound, no languages, and not the setting's value. A dropped try sends
  nothing. It goes the way of every other event, so a user who does not share usage sends none. Session events are not
  sent, so session statistics stay clean.

## 10. Errors

| Case | What happens |
|---|---|
| No microphone permission, or a source that ends while recording | the source's own notice; what was recorded is kept if it is over 2 s |
| Nothing was said (no sound above the level) | "We did not hear anything", no try is made |
| The service refuses, the key is wrong, the quota is used up | the run's own notice, with its own link |
| The connection drops and comes back | the try goes on, marked "disturbed", no hint |
| The voice fails but the text goes on | lanes end at "Translation shown", with the notice |
| The category or Settings is left during a try | the try is dropped, and the app stays occupied until it has let go (§6.7) |

## 11. Testing

- `buildTimeline` and `suggest`: recorded traces (no sound) for a cutting service, a streaming one, a service that
  speaks by itself, a local line-up, and polish on. Each lane's ends are asserted.
- Each speech unit that sends `speechPiece`: the order of its times, a piece queued behind another, a piece with no
  sound.
  The conformance suite checks the order for every unit that sends it.
- Push modes: presses are replayed at their times, and only held sound reaches the adapter.
- The other side: its source is recorded and replayed, its settings are the ones suggested.
- The replay source on a fake clock: pacing, catching up, silence after the end, the disturbed mark.
- `TrialPlayback` against the app's playback: the same clips give the same schedule.
- Isolation: after a try, History, the conversation, notes and session analytics are unchanged, and no output got sound.
- The occupied state: Start refused during a try, a try refused during a session, the busy flag, page-hide.
- By hand, before release: one cutting, one streaming and one local line-up, on the desktop and in the extension.

## 12. Order of building

1. The contract additions, with the speech units that send `speechPiece`.
2. The trial session: recording, replay, playback, ending, the occupied state.
3. `buildTimeline`, the numbers, and the tab for cutting and streaming services.
4. `latencySettings`, hints, applying, comparing tries.

Each step works on its own. All of them are built on one branch and ship together, so there is no development switch.

## 13. Left to the builder

File layout inside `src/lib/trial/` and the tab's components; how the waveform is drawn; exact wording and its
translations; the sizes at which the layout changes; the level used to find speech in the recording.
New terms go into `CONTEXT.md`: **Trial** (the feature and its session), **Recording**, **Try** (one run over a
recording), **Trace**, **Timeline**.
