// src/app/savedRow.ts
//
// ③ Saved to History (spec 2026-12-01): once History has kept a session's record, the conversation it belongs to ends
// with a row that says so and opens the record. Only after a session of a minute or more, for the first five records,
// and never once the row was used or dismissed.
import { describeCause, reportWarning } from '../lib/diagnostics/report';
import { appTrack } from './appTrack';
import type { HistoryPort } from '../lib/history/port';
import type { HistoryRecord } from '../lib/history/types';
import { SAVED_ROW_LIMIT, SAVED_ROW_MIN_MS } from '../lib/prompts/coordinator';
import { useFeaturePrompts } from '../stores/featurePromptsStore';
import { PANEL_NOTE_CODES, panelNoteWriter } from '../stores/panelNotesStore';

/** The row can still show: `takeSavedRow` decides; this spares History a read that could only be thrown away. */
function savedRowOpen(): boolean {
  const { loaded, flags } = useFeaturePrompts.getState();
  return loaded && !flags.savedRowDismissed && flags.savedRowCount < SAVED_ROW_LIMIT;
}

/**
 * Writes the row for a record History kept, on the conversation that was on screen when it closed. The record is read
 * first (how long it ran, whether its audio was kept): a Clear or the next start before it is read takes that
 * conversation away, and then nothing is written and the showing is not counted. Never rejects.
 */
export function savedRowWriter(d: { port: Pick<HistoryPort, 'getRecord'>; shownRecord(): string | undefined }): (recordId: string) => Promise<void> {
  return async (recordId) => {
    if (!savedRowOpen()) return;
    const write = panelNoteWriter();
    let record: HistoryRecord | null;
    try {
      record = await d.port.getRecord(recordId);
    } catch (error) {
      reportWarning('History', `Could not read the saved record, so its row is not shown: ${describeCause(error)}`, { cause: error, dedupeKey: 'history:saved-row' });
      return;
    }
    if (!record || record.endedAt === null || record.endedAt - record.startedAt < SAVED_ROW_MIN_MS) return;
    if (!write.current() || d.shownRecord() !== recordId) return;
    if (!useFeaturePrompts.getState().takeSavedRow()) return;
    write({
      severity: 'info',
      // The words name playback only when the record kept its audio.
      code: record.hasRecording ? PANEL_NOTE_CODES.savedToHistoryAudio : PANEL_NOTE_CODES.savedToHistory,
      message: 'Saved to History.',
      prompt: 'saved_to_history',
      action: { kind: 'open-history', recordId },
    });
    // Every row is a showing, sent as it is counted: not once per launch, as the proactive prompts are.
    appTrack('prompt_shown', { prompt: 'saved_to_history' });
  };
}
