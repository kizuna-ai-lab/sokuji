// src/lib/notes/notesSwitches.ts
//
// The two notes switches, flipped from wherever they are offered (Settings, the feature card, the idle hint): turned
// on, the once-only explanation is marked given first (the caller has shown it, `NotesConsent`); turned off, only the
// switch changes. Each flip that holds is counted with where it came from.
import { appTrack } from '../../app/appTrack';
import type { NotesToggleSource } from '../prompts/names';
import { useSettingsStore } from '../../stores/settingsStore';

export async function setNotesSwitch(which: 'after' | 'live', on: boolean, source: NotesToggleSource): Promise<void> {
  const s = useSettingsStore.getState();
  if (which === 'live') {
    if (on && !s.liveNotesExplained) await s.setLiveNotesExplained(true);
    await s.setLiveNotes(on);
    // The store puts the switch back when its write fails: a flip that did not hold is not counted.
    if (useSettingsStore.getState().liveNotes === on) appTrack('live_notes_toggled', { on, source });
  } else {
    if (on && !s.notesExplained) await s.setNotesExplained(true);
    await s.setNotesAfterSession(on);
    if (useSettingsStore.getState().notesAfterSession === on) appTrack('notes_after_session_toggled', { on, source });
  }
}
