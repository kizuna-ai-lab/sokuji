# Local Native: a speech cap cuts back at the last pause

Date: 2026-12-10. Status: draft for the owner's review.

## Why

Local Native ends a turn that runs past its length cap (19 s of speech, or the user's shorter "Max speech") exactly
where the cap falls. That is usually inside a sentence and often inside a word. The next segment then opens on the
tail of a sentence. Two things go wrong:

- The recognizer gets a fragment with no context and often drops or misreads it. With live text it is worse: the
  short early re-runs of the next segment leave the fragment out, settle the words after it, and the final can only
  add text after what is settled, so the fragment is lost for good. In the Japanese replay recordings one such cut
  cost 11 errors with Cohere Transcribe 2 nano and 4 with Qwen3-ASR 0.6B, the largest single gap between live text
  and the finals.
- Translation gets two halves of one sentence.

The other local engines do not have this problem: their turn detector already moves a cap back to the last pause
before it (`capAtPause` in `turn-detector-core.ts`). Local Native was left out because its audio goes to the engine
as it arrives, so when the cap fires the audio before it has already been sent and the `end` mark cannot be put back
there.

## Goals

- When Local Native's cap fires, the segment ends at the same point the other engines would cut: after the last
  frame Silero calls silence in the cap's last quarter (at most 3 s back), else after the quietest frame. Under
  manual turns (push to talk), the existing loudness rule for a held key.
- The audio between that point and the cap opens the next segment. No audio is lost or heard twice.
- Live text never shows the same words twice and never takes back settled text.

## Non-goals

- The 19 s cap itself, the 3 s look-back and the pause rule do not change.
- Streaming Local Native cards (audio fed to the recognizer as it comes) keep cutting where the cap falls: their
  audio is already recognized and cannot be moved to the next segment.
- Voxtral in the browser, the other user of the audio-and-marks output, does not change.
- No change to how turns end on silence, Smart Turn, or a released key.

## Anti-goals

- A cut that loses audio, or puts audio into both segments.
- Settled live text that changes, or appears again at the start of the next segment.
- Holding audio back from the engine (it would delay live text and every result by up to 3 s).

## Approaches

1. **Hold the last 3 s in the relay.** The relay sends audio only once it is more than 3 s old, so a cut can still be
   placed anywhere. Simple, but every segment's live text and result arrive up to 3 s later. Rejected.
2. **The engine finds the pause itself**, from its own audio's loudness, when told a cap fired. No Silero there, so
   a weaker pause signal in noise, and a second copy of the pause rule to keep in step. Rejected.
3. **The detector picks the cut, the engine splits its buffer (chosen).** The turn detector runs the existing
   `capAtPause` rule. The relay, which has already sent the audio, sends the `end` mark with how far back the cut
   is. The offline engine still holds the open segment's audio, so it splits it there: the head is transcribed as
   this segment, the tail starts the next one.

### Live text and the cut (owner's pick: A)

With live text on, words before the cap may already be settled. If settled words lie after the cut, the next segment
would recognize them again and show them twice, and settled text cannot be taken back.

- **A (picked). Cut back only when the settled text ends before the cut; else cut where the cap fell, as today.**
  Live text does not change. In the replay recordings, 65 of 76 cap cuts could move back and 11 would stay where
  they are. The replay ran on a fast GPU, where text settles soonest; slower devices settle later and move back more
  often.
- **B. Settle nothing new in the last 3 s before the cap**, so every cut can move back. Cost: near the cap, the last
  seconds of a long segment stay grey until its result, and the engine would have to be told when the cap is near.

The detector picks the latest pause in the window. If settled text already passes it, every other pause in the
window is earlier still, so under A cutting where the cap fell is the only remaining choice.

## Design

### Turn detector (renderer)

- `turn-detector-leg.ts` turns `capAtPause` on for the marks output when the consumer asks for it, through a new
  leg option (e.g. `cutBack: true`). Local Native passes it only when its recognizer runs offline (the engine's
  offline mode, the one that buffers the open segment). Streaming Local Native cards and Voxtral do not pass it
  and behave exactly as today. The segments output keeps `capAtPause` as now.
- `turn-detector-core.ts` is unchanged: it already traces `close(at, 'cap')` at the pause and opens the continuation
  there, counted as heard when the frames after the cut had speech.

### Marks relay

- The relay tracks where the audio it has sent ends, on the 16 kHz timeline.
- A cap `close` whose boundary lies before the held frame: the held frame is sent first, then the `end` mark with
  `back`, the 16 kHz samples sent after the boundary (the held frame included). The mark therefore sits where the
  cap fell, and a consumer that does not read `back` cuts exactly as today. (A pause ends on a frame boundary, so
  the boundary is never strictly inside the held frame; if it is, the frame is split as now, with no `back`.)
- A boundary at or after the sent audio behaves as now (no `back`). Drops are always at the current position and
  never carry `back`. `back` is set only on the `end` of a cap cut and is never more than the look-back plus a frame.

### Transport

- `RelayOutput`'s mark gains an optional `back` (16 kHz samples). The Local Native adapter passes it on;
  `NativeAsrClient.sendVadMark` sends `{ type: 'vad_mark', event, back? }`; `vadMarkHandler` hands it to
  `engine.mark(event, back)`.

### Engine (offline cards)

- `mark('end', back)`: if `back > 0`, the cut is allowed (below), and `back` is less than the open segment's length,
  the segment is split `back` samples before its end. The head is transcribed and published as today: its
  `startSample` unchanged, its `durationMs` the head's, and its `recognitionTimeMs` plus the length of `back` (as
  `confirm()` already adds the time a withheld partial waited). The adapter places a result's heard span so that it
  ends `recognitionTimeMs` before it arrives; without this the head's span would end at the cap and overlap the
  next segment's, which skews History's sentence times and the speed estimate. The tail becomes the next segment's
  pre-roll: the `start` that follows (always next, for a continuation) opens the segment with the tail instead of the
  ring, so its `startSample` is the cut.
- With live text on, the cut is allowed only when the open utterance's settled text ends before it (A). The bound
  is the audio the settled text was heard in: `Commit` remembers, at each settle, the window end of the oldest of
  the agreeing runs (all of them contain the settled text). The cut is allowed when that bound is at or before the
  head's end. With no settled text, or live text off, it is always allowed.
- When the cut is not allowed, `end` is handled exactly as today, the `back` ignored.
- Streaming modes never receive `back` (the leg option is off for them); they ignore it if they do.

### After a refused cut (accepted)

The detector cannot know the engine refused: it has already opened the continuation at the pause and, because the
frames after the pause were speech, counted it as heard and confirmed it. The engine's continuation starts at the
cap instead. Two differences from today follow, both only when the speaker stops right at the cap:

- the continuation's live text is not withheld while nothing has been heard after the cap;
- a continuation with nothing heard after the cap ends with `end` (transcribed) instead of `cancel` (dropped).

Accepted: in the replay recordings no continuation after a cap was ever dropped (0 of 17; the shortest ran
1.6 s), because a speaker who has talked for 19 s rarely stops exactly at the cap. Refusals are themselves a minority
(11 of 76 cap cuts). Telling the detector the settled bound instead (engine to adapter to detector, before every cap)
would remove the case but adds a second message path for a case not seen in the data.

### Results the user sees

- Each cap-cut segment ends at a pause. With live text, the grey tail of the segment before the cut point stays in
  that segment; the grey words after it go away when the head's result arrives and come back as the start of the
  next segment's live text.
- History and translation get one result per segment as now, the head's heard span ending at the cut.

## Tests

- Relay: a cap close before the held frame sends the held frame, then `end` with the right `back`; with nothing
  held; a close at or after the sent audio has no `back`; a drop never has `back`.
- Leg: an offline Local Native marks output cuts at a pause; without the option (streaming cards, Voxtral) the cut
  falls where the cap falls and no `back` is sent.
- Engine: `end` with `back` splits head and tail; the next `start` opens with the tail; the head's `startSample`,
  `durationMs` and `recognitionTimeMs`, and the next segment's `startSample`; `back` at or past the segment length
  (cut as today); a cancel right after a split; a streaming engine ignores `back`.
- Engine with live text: cut allowed when settled text ends before it, refused when it passes it (then as today);
  no settled text; the next segment's first re-run includes the tail.
- `Commit`: the settled bound after one settle, after several, after a pause lift.
- Adapter: the head's heard span ends at the cut, not at the cap.
- Replay check, outside the repo: the replay harness used to measure live text (it drives the app's turn detector
  core, marks relay and engine through the engine's handlers at real-time pace, Silero replaced by cached
  probabilities) runs the six replay recordings on main and on the branch, same machine, live text on. Pass: no
  model and language worse than main by more than 0.5 point of error (the run-to-run spread is 0.25 to 0.55); the
  Japanese cap at 104.3 s cuts back and the half sentence it lost is in the shown text. One run with live text off
  checks the finals alone.

## Left to the builder

- Names of the new leg option and fields.
- How the relay tracks the sent position, and the exact `Commit` field.
- How the adapter learns whether the recognizer runs offline (the card or the engine's init reply).
- Whether `back` travels as samples or seconds on the sidecar wire (samples recommended: both sides count 16 kHz).
