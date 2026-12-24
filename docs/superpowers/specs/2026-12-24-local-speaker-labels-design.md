# Speaker labels for Local Native: design

**Status:** owner-approved design of 2026-12-24, step 1 of 2 (labels while the session runs).
**Branch:** `feat/local-diarization`, from main `62787bc4e`.

## 1. What it does

Several people can be on one side of a session: the remote people of a call arrive mixed in one stream, and a
meeting room shares one microphone. On the desktop, a Local Native leg says who speaks: rows read "Speaker 1",
"Speaker 2", …, and a row ends where another person takes over. The conversation, subtitles, export, History and notes
use the numbers through what they already do with `person`.

- Two switches under Local Native's options: the other side's people (on by default) and the user's own side (off).
- One model for both, Nemotron 3 Diarization (Q8_0, 109 MB), downloaded only when the user asks. Without it nothing
  changes, and no session waits for it.
- Numbers show once a second person is heard (`src/lib/view/people.ts`), count per side, stop at 8, and mean nothing
  outside their session. No voiceprints.

Not in this version: labels for cloud services, the browser extension and web app, streaming recognizers (their audio
is already recognised, so it cannot be cut again; the switch is greyed), face to face, removing loudspeaker echo from
the user's side (the switch's help says it), and labels after the session for CPU-only machines (step 2).

## 2. Decisions

| Decision | Why |
|---|---|
| The diarizer runs in the engine, on the recognizer's own audio | It can cut a segment where the speaker changes. Labels alone leave 27 % of the speech time in an English meeting under the wrong name; cutting leaves 18 % |
| Nothing waits for the diarizer. Labels are filled in late, and words that settled before a change was found move to the next row | Waiting would settle text about 0.3–0.5 s later |
| A whole sentence already sent to be translated or spoken stays with the person before, and is not translated again | It has been said |
| A change is another person speaking for 0.3 s while the one before is silent; the cut is 0.2 s before it. Overlaps and interjections cut nothing | The experiment's rule |
| An open row is labelled only when one person leads by 0.5 s; its end settles it | People who talk at once would take turns on the label |
| More than 5 s behind, or an error: labels stop for the session with one notice (`speaker_labels_off`) | Recognition and translation come first |

Where the model runs (`electron/engine/asr/speakerModel.ts`, `placeSpeakers`):

| Machine | Model on |
|---|---|
| A graphics card with its own memory | that card, beside the recognizer |
| Integrated graphics only | the CPU, while the recognizer is on the GPU |
| Apple silicon | Metal |
| No GPU, or integrated graphics with the recognizer on the CPU | nowhere: the switch is greyed with the reason |

On the CPU only one side is numbered at a time: measured on a Core i3-14100 with recognition and translation on its integrated GPU, one side
stayed within 0.6 s, and of two sides one fell 13 s behind. With both sides in a session and both switches on, the other
side has the labels, and the settings say so. On the graphics card (Radeon RX 6500 XT, 4 GB) two sides stayed within 0.4 s and
sentences took no longer. The model takes at most 8 CPU threads.

## 3. How it is built

- **Native** (`native/src/sk_diar.cpp`, ABI 5, 1.10.0): load, open a stream, feed audio, read the turns so far, close.
  It wraps transcribe.cpp 0.6.0's streaming diarizer in its low-latency preset; the library is not upgraded.
- **Engine** (`electron/engine/asr/speakers.ts`): `SpeakerTracker` feeds the stream beside recognition and reads only
  frames the diarizer has made final. `ChangeRule` finds changes; the engine cuts its open segment there
  (`splitAtSpeaker`) and goes on in a new *piece* of the same segment. Both sides share one loaded model, a stream each.
- **Wire:** `asr_init.speakers`; `partial` and `result` carry `seg` and `piece`; `speaker` says who a piece belongs to,
  again when that changes; `speakers_off` says labels stopped. `models_catalog` has the kind `speakers`, whose card
  states the `device` it would run on.
- **Client** (`src/providers/local_native`): each piece is an utterance of its own. `speakerRows.ts` keeps which rows a
  piece became, and says their text again with `person` when the label comes, translations included.
- **History:** `reviseSentences` can change a written sentence's speaker as well as its text. The stored format is the
  same.

With labels off, the engine sends exactly what it sent before.

## 4. Done when

- The engine over the experiment's recordings (English meetings, Japanese calls and conversations) labels rows right,
  and attributes speech time right, within 2 points of the experiment.
- With labels on, text settles and translations start no later than with labels off.
- On a discrete GPU with one side labelled, a sentence takes no longer; on integrated graphics at most 1.5 s longer.
  Both sides at once is measured separately.
- A real Japanese meeting recording is checked by hand.
