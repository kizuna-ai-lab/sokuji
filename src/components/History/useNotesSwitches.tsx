// src/components/History/useNotesSwitches.tsx
//
// The two notes switches and their once-only explanation, in one place for every surface that shows them: History
// and notes, and the session page's drawing and list (owner, 2026-12-08). The first time a switch is turned on, the
// explanation (`NotesConsent`) comes first and the switch turns on only once it is accepted; after that it switches.
import { useState, type ReactNode } from 'react';
import { useLiveNotesExplained, useLiveNotesSetting, useNotesAfterSession, useNotesExplained } from '../../stores/settingsStore';
import { setNotesSwitch } from '../../lib/notes/notesSwitches';
import { NotesConsent } from './NotesConsent';

export interface NotesSwitch { on: boolean; flip(): void }

export function useNotesSwitches(): { after: NotesSwitch; live: NotesSwitch; consent: ReactNode | null; asking: 'after' | 'live' | null } {
  const notesOn = useNotesAfterSession();
  const explained = useNotesExplained();
  const liveOn = useLiveNotesSetting();
  const liveExplained = useLiveNotesExplained();
  /** Which switch's once-only explanation is shown. */
  const [explaining, setExplaining] = useState<'after' | 'live' | null>(null);

  // The first time on, the explanation comes first; after that the switch switches.
  const flipNotes = () => {
    if (!notesOn && !explained) { setExplaining('after'); return; }
    void setNotesSwitch('after', !notesOn, 'settings');
  };
  // Turned on during a session, live notes start with the next sentence; turned off, they stop at once; turned on
  // again in the same session, they go on from the notes on screen.
  const flipLive = () => {
    if (!liveOn && !liveExplained) { setExplaining('live'); return; }
    void setNotesSwitch('live', !liveOn, 'settings');
  };
  const turnOn = () => {
    const which = explaining;
    setExplaining(null);
    if (which) void setNotesSwitch(which, true, 'settings');
  };

  return {
    after: { on: notesOn, flip: flipNotes },
    live: { on: liveOn, flip: flipLive },
    // The first-time explanation, to be drawn right under the switch that asked for it.
    consent: explaining && <NotesConsent which={explaining} onCancel={() => setExplaining(null)} onConfirm={turnOn} />,
    asking: explaining,
  };
}
