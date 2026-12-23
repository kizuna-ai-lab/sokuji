# "Review before speaking" on the sound drawing

Date: 2026-12-23. Builds on the session and audio page design (`2026-12-08-session-audio-page-design.md`, §6.6, §6.7).

## Intent

"Review before speaking" (v0.59.0) holds my translated speech until I choose Send. It was only a row under Audio. The
owner asked for it on the sound drawing as well, where the other session switches are.

## Approaches

| | Approach | Trade-off | |
|---|---|---|---|
| A | The switch on the line, its name under it | Least change; but every other switch on a line dashes it when off, and this one would stay on a lit line | Rejected |
| B | A box of its own with the switch inside | "I hear it too" branches further right; long languages need a short name | **Picked** (owner, 2026-12-23) |

## Design

- **Place.** On my row, after Speech and before the "I hear it too" branch: held speech plays neither into the virtual
  microphone nor on my side. Passthrough is not reviewed, so its line is unchanged.
- **The line's name** ("Translation the other side hears") is not drawn over the box: squeezed between the box and the
  Passthrough line it did not say whose it was (owner, 2026-12-23). The box the line ends in names the other side and goes
  to the same setting. Rejected: more height with the name above the box (it reads as the box's title), and the name
  under the box (it reads as the box's caption, beside "I hear it too").
- **Passthrough's name** goes above its line, beside its switch, as every other line's name is above its own.
- **States.** On: the box is lit. Off: the box is dashed and the line through it stays lit, since the speech is played
  at once. The box is off whenever nothing of mine is spoken.
- **The switch** is `reviewSpeech` in `sessionSwitches.ts`, the one rule for the drawing, the list and the row: locked in
  a session; dim, its choice kept, while the mode does not use my side, my side only transcribes, or the other side does
  not hear the translation.
- **The row** under Audio is greyed with that reason instead of disappearing (as "I hear it too" is), so the name in the
  box always has a row to go to.
- **Name.** The box has a short name (`flow.switchReview`, "Review"); its hover tip, its screen-reader name, the list and
  the row have the full one.
- **The list** (narrow windows, the extension, face to face) has it under "The other side hears".

Not in scope: changing the setting during a session, and anything about how review itself works.
