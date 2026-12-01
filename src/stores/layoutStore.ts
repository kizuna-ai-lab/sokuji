// src/stores/layoutStore.ts
//
// The settings panel's open/closed state, lifted out of MainLayout so that a
// surface which is not MainLayout — the tour (spec §2.1) — can open the panel
// through the same state the title-bar button uses, instead of synthetically
// clicking that button. Persistence stays where it was: sessionStorage, so a
// reload within the same window keeps the panel as the user left it.
import { create } from 'zustand';
import { appTrack } from '../app/appTrack';
import type { HistoryOpenSource } from '../lib/prompts/names';

export const SHOW_SETTINGS_SESSION_KEY = 'panelState.showSettings';

/** Reads the persisted panel state directly from sessionStorage. Exported so
 *  the store's initial value and callers that need a fresh read (tests) share
 *  one implementation. */
export function readShowSettingsFromSession(): boolean {
  try {
    return sessionStorage.getItem(SHOW_SETTINGS_SESSION_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeSession(value: boolean): void {
  try {
    sessionStorage.setItem(SHOW_SETTINGS_SESSION_KEY, value ? 'true' : 'false');
  } catch {
    /* sessionStorage unavailable — state still lives in the store */
  }
}

export interface LayoutStore {
  showSettings: boolean;
  setShowSettings: (value: boolean) => void;
  /** Ephemeral: Help's "Run setup again" raises it; MainLayout mounts the
   *  wizard as an overlay while it is true. Never persisted. */
  setupWizardOpen: boolean;
  setSetupWizardOpen: (value: boolean) => void;
  /** Desktop: the History page in place of the conversation. Never persisted; opening it closes Settings, opening
   *  Settings closes it. */
  historyOpen: boolean;
  /** Closing History (`false`) drops the record and the import it was opened for. Open it with `openHistory`. */
  setHistoryOpen: (value: boolean) => void;
  /** The record History was opened at: for that opening only (History left any way opens at its list next time). */
  historyRecord: string | null;
  /** History was opened to import a file: the list takes the request once (`takeHistoryImport`). */
  historyImport: boolean;
  /** Opens History (closing Settings), at a record or to import a file, and counts where it was opened from. */
  openHistory: (source: HistoryOpenSource, at?: { recordId?: string; importFile?: boolean }) => void;
  /** True once for each opening that asked for an import; false after, and when none was asked for. */
  takeHistoryImport: () => boolean;
}

/** History closed: what it was opened for goes with it. */
const HISTORY_CLOSED = { historyOpen: false, historyRecord: null, historyImport: false } as const;

export const useLayoutStore = create<LayoutStore>()((set, get) => ({
  showSettings: readShowSettingsFromSession(),
  setShowSettings: (value) => {
    writeSession(value);
    set(value ? { showSettings: true, ...HISTORY_CLOSED } : { showSettings: false });
  },
  setupWizardOpen: false,
  setSetupWizardOpen: (value) => set({ setupWizardOpen: value }),
  historyOpen: false,
  setHistoryOpen: (value) => {
    if (value) writeSession(false);
    set(value ? { historyOpen: true, showSettings: false } : HISTORY_CLOSED);
  },
  historyRecord: null,
  historyImport: false,
  openHistory: (source, at) => {
    writeSession(false);
    set({ historyOpen: true, showSettings: false, historyRecord: at?.recordId ?? null, historyImport: at?.importFile === true });
    appTrack('history_opened', { source });
  },
  takeHistoryImport: () => {
    if (!get().historyImport) return false;
    set({ historyImport: false });
    return true;
  },
}));

export const useShowSettings = () => useLayoutStore((s) => s.showSettings);
export const useSetShowSettings = () => useLayoutStore((s) => s.setShowSettings);
export const useSetupWizardOpen = () => useLayoutStore((s) => s.setupWizardOpen);
export const useSetSetupWizardOpen = () => useLayoutStore((s) => s.setSetupWizardOpen);
export const useHistoryOpen = () => useLayoutStore((s) => s.historyOpen);
export const useSetHistoryOpen = () => useLayoutStore((s) => s.setHistoryOpen);
export const useHistoryRecord = () => useLayoutStore((s) => s.historyRecord);
export const useOpenHistory = () => useLayoutStore((s) => s.openHistory);
