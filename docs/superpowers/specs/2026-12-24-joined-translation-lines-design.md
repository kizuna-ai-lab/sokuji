# One line for a source's translations (2026-12-24)

## Problem

Since live text from offline recognizers (#951, spec 2026-12-09 "pseudo-streaming"), Local Native translates each
sentence of an utterance as soon as it settles. Every sentence is its own translation segment, and the conversation
list drew every segment as its own row: a source of three sentences, one row, had three translation rows under it.
The owner asked (2026-12-24) for one paragraph: the translations of one source read as one line, as the source does.
The 2026-12-09 spec said the translations "stack in one bubble"; drawing them as one line was never weighed.

## Decision

`displayItems` (`src/lib/view/filter.ts`), which every bubble surface uses (the main window, face-to-face, the
subtitle window's expanded list), draws one side of an exchange as lines instead of rows:

- Segments of one side of an exchange that follow one another join into one line: each trimmed, a space between them
  only where the script wants one (`needsSpace`: none for Chinese or Japanese). The line is keyed by its first row, so
  the same bubble grows as sentences arrive, and it is open while any of its segments is.
- A segment the (hidden) cut split into several rows keeps its rows; nothing joins across it.
- A translation in another language than its neighbours (a code-switched line, read into the other ear in
  face-to-face) keeps a line of its own, as does a segment of another person.
- The source side follows the same rule; in practice a source is one segment already.

The joined text and its grey tail use the Focus view's helpers, moved to `src/lib/view/lines.ts` (`joinRuns`,
`stableOf`, `playedChars`).

On a joined line (`DisplayItem.rows` lists its rows):

- Karaoke lights through the sentences before the one playing, as the Focus view does. While the line is replayed, the
  replay's position is the one shown, even if live speech is still in another of its sentences.
- The replay button plays every finished sentence of the line, in order, as one replay (`Playback.replay` takes
  several segments); a replay of any of them shows on the line's button.
- Speech review marks each sentence under the line, with its words, as the Focus view's exchange does.

Unchanged: what is translated and when (still a sentence at a time), what is spoken, History, export, the LAN caption
viewer and the subtitle bands, which already join an exchange's segments.

## Testing

- `filter.test.ts`: joining, spacing, open state, key kept as the line grows, other language, cut rows, source grey
  tail, people, reuse.
- `ConversationList.test.tsx`: one paragraph, karaoke across it, replay of all its segments, replay state, review lines.
- `playback.test.ts`: several segments replayed in order; outlet chosen by the first voiced entry.
- The fake service's `sentences` script (Local Native's shape) and `e2e/specs/joined-translations.spec.ts`.
