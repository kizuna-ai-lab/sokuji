import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../app/appTrack', () => ({ appTrack: vi.fn() }));

import { appTrack } from '../app/appTrack';
import { useLayoutStore, SHOW_SETTINGS_SESSION_KEY, readShowSettingsFromSession } from './layoutStore';

beforeEach(() => {
  sessionStorage.clear();
  useLayoutStore.setState({ showSettings: false, historyOpen: false, historyRecord: null, historyImport: false });
  vi.mocked(appTrack).mockClear();
});

describe('layoutStore', () => {
  it('persists showSettings to sessionStorage the way MainLayout did', () => {
    useLayoutStore.getState().setShowSettings(true);
    expect(useLayoutStore.getState().showSettings).toBe(true);
    expect(sessionStorage.getItem(SHOW_SETTINGS_SESSION_KEY)).toBe('true');
    useLayoutStore.getState().setShowSettings(false);
    expect(sessionStorage.getItem(SHOW_SETTINGS_SESSION_KEY)).toBe('false');
  });

  it('initialises from sessionStorage', () => {
    sessionStorage.setItem(SHOW_SETTINGS_SESSION_KEY, 'true');
    expect(readShowSettingsFromSession()).toBe(true);
    sessionStorage.removeItem(SHOW_SETTINGS_SESSION_KEY);
    expect(readShowSettingsFromSession()).toBe(false);
  });
});

describe('layoutStore.setupWizardOpen', () => {
  it('is an ephemeral flag — not persisted', () => {
    useLayoutStore.getState().setSetupWizardOpen(true);
    expect(useLayoutStore.getState().setupWizardOpen).toBe(true);
    expect(sessionStorage.length).toBe(0);
    useLayoutStore.getState().setSetupWizardOpen(false);
    expect(useLayoutStore.getState().setupWizardOpen).toBe(false);
  });
});

describe('layoutStore: opening History', () => {
  it('opens History at a record and counts where from', () => {
    useLayoutStore.setState({ showSettings: true });
    useLayoutStore.getState().openHistory('saved_row', { recordId: 'rec1' });
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, showSettings: false, historyRecord: 'rec1' });
    expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'saved_row' });
    expect(sessionStorage.getItem(SHOW_SETTINGS_SESSION_KEY)).toBe('false');
    useLayoutStore.getState().setHistoryOpen(false);
    expect(useLayoutStore.getState().historyRecord).toBeNull();
  });

  it('hands an import request over once', () => {
    useLayoutStore.getState().openHistory('try_features', { importFile: true });
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, historyImport: true, historyRecord: null });
    expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'try_features' });
    expect(useLayoutStore.getState().takeHistoryImport()).toBe(true);
    expect(useLayoutStore.getState().takeHistoryImport()).toBe(false);
  });

  it('drops the record and the import request when History is left for the settings', () => {
    useLayoutStore.getState().openHistory('saved_row', { recordId: 'rec1', importFile: true });
    useLayoutStore.getState().setShowSettings(true);
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: false, historyRecord: null, historyImport: false });
    expect(useLayoutStore.getState().takeHistoryImport()).toBe(false);
  });

  it('opens at the list, with nothing to import, when only the source is given', () => {
    useLayoutStore.getState().openHistory('saved_row', { recordId: 'rec1', importFile: true });
    useLayoutStore.getState().setHistoryOpen(false);
    useLayoutStore.getState().openHistory('title_bar');
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, historyRecord: null, historyImport: false });
    expect(appTrack).toHaveBeenLastCalledWith('history_opened', { source: 'title_bar' });
  });
});
