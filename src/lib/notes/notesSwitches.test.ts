// The two notes switches, flipped from Settings, the card or the idle hint: the explanation marked given on the way on,
// and each flip counted with where it came from.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const settings = vi.hoisted(() => ({ fail: new Set<string>() }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_k: string, d: unknown) => d,
      setSetting: async (k: string) => (settings.fail.has(k) ? { success: false, error: 'disk full' } : { success: true }),
    }),
  },
}));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
vi.mock('../diagnostics/report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../diagnostics/report')>()),
  reportWarning: vi.fn(),
}));

import { appTrack } from '../../app/appTrack';
import useSettingsStore from '../../stores/settingsStore';
import { setNotesSwitch } from './notesSwitches';

beforeEach(() => {
  settings.fail.clear();
  vi.mocked(appTrack).mockClear();
  useSettingsStore.setState({ notesAfterSession: true, notesExplained: true, liveNotes: false, liveNotesExplained: false } as never);
});

describe('the notes switches', () => {
  it('turning on marks the explanation given, then switches; turning off only switches', async () => {
    await setNotesSwitch('live', true, 'idle_prompt');
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: true, liveNotesExplained: true });
    expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: true, source: 'idle_prompt' });
    await setNotesSwitch('after', false, 'settings');
    expect(useSettingsStore.getState().notesAfterSession).toBe(false);
    expect(useSettingsStore.getState().notesExplained).toBe(true);
    expect(appTrack).toHaveBeenLastCalledWith('notes_after_session_toggled', { on: false, source: 'settings' });
  });

  it('turning off leaves the explanation as it was', async () => {
    useSettingsStore.setState({ liveNotes: true, liveNotesExplained: false } as never);
    await setNotesSwitch('live', false, 'try_features');
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: false, liveNotesExplained: false });
    expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: false, source: 'try_features' });
  });

  // The store puts a switch back when its write fails: a flip that did not hold is not counted.
  it('counts nothing when the switch could not be saved', async () => {
    settings.fail.add('settings.notes.live');
    await setNotesSwitch('live', true, 'idle_prompt');
    expect(useSettingsStore.getState().liveNotes).toBe(false);
    expect(appTrack).not.toHaveBeenCalled();
  });
});
