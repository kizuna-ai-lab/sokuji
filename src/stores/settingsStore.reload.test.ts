/**
 * A session preset applied: the settings store reads its session fields again, as `loadSettings` reads them, and
 * nothing else (spec §9: the logs and usage switches, the theme and the interface language are not applied again).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const setSetting = vi.fn(async (): Promise<unknown> => ({ success: true }));
let stored: Record<string, unknown> = {};
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: vi.fn(() => ({
      getSetting: vi.fn(async (key: string, fallback: unknown) => (key in stored ? stored[key] : fallback)),
      setSetting: (...args: unknown[]) => setSetting(...(args as [])),
    })),
  },
}));

const { default: useSettingsStore, speedSaved } = await import('./settingsStore');
const { default: useLogStore } = await import('./logStore');

beforeEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  stored = {};
  setSetting.mockClear();
  setSetting.mockImplementation(async () => ({ success: true }));
});

describe('reloadSessionFields', () => {
  it('reads the session fields again and leaves the rest', async () => {
    stored['settings.common.textOnly'] = true;
    stored['settings.common.reviewSpeech'] = true;
    stored['settings.common.keepReplayAudio'] = true;
    stored['settings.common.playbackSpeedMode'] = 'fixed';
    stored['settings.common.autoMaxSpeed'] = 1.8;
    stored['settings.common.fixedSpeed'] = 1.2;
    stored['settings.notes.afterSession'] = true;
    stored['settings.notes.live'] = true;
    stored['settings.common.theme'] = 'light';
    stored['settings.common.uiLanguage'] = 'ja';
    stored['settings.common.diagnosticLogs'] = true;
    stored['settings.common.autoSaveOnStop'] = true;
    const logsBefore = useLogStore.getState().enabled;
    await useSettingsStore.getState().reloadSessionFields();
    const s = useSettingsStore.getState();
    expect(s).toMatchObject({
      textOnly: true,
      reviewSpeech: true,
      keepReplayAudio: true,
      playbackSpeedMode: 'fixed',
      autoMaxSpeed: 1.8,
      fixedSpeed: 1.2,
      notesAfterSession: true,
      liveNotes: true,
    });
    expect(s.theme).not.toBe('light');
    expect(s.uiLanguage).not.toBe('ja');
    expect(s.diagnosticLogs).toBe(false);
    expect(s.autoSaveOnStop).toBe(false);
    expect(useLogStore.getState().enabled).toBe(logsBefore);
    expect(setSetting).not.toHaveBeenCalled();
  });

  it("normalises as loadSettings does: defaults where nothing is stored, a provider the old registry lacks as OpenAI, speeds clamped", async () => {
    useSettingsStore.setState({ provider: 'local_native' as never, textOnly: true, reviewSpeech: true, notesAfterSession: true, liveNotes: true, playbackSpeedMode: 'fixed', fixedSpeed: 1.5 });
    stored['settings.common.provider'] = 'soniox';
    stored['settings.common.autoMaxSpeed'] = 9;
    stored['settings.notes.live'] = 'yes';
    await useSettingsStore.getState().reloadSessionFields();
    expect(useSettingsStore.getState()).toMatchObject({
      provider: 'openai',
      textOnly: false,
      reviewSpeech: false,
      notesAfterSession: false,
      liveNotes: false,
      playbackSpeedMode: 'auto',
      autoMaxSpeed: 2,
      fixedSpeed: 1,
    });
  });
});

describe('speedSaved', () => {
  it('resolves at once when no speed is being saved', async () => {
    await expect(speedSaved()).resolves.toBeUndefined();
  });

  it('waits for every speed field\'s queued write', async () => {
    const releases: Array<() => void> = [];
    setSetting.mockImplementation(() => new Promise((resolve) => { releases.push(() => resolve({ success: true })); }));
    void useSettingsStore.getState().setFixedSpeed(1.5);
    void useSettingsStore.getState().setFixedSpeed(1.6);
    void useSettingsStore.getState().setPlaybackSpeedMode('fixed');
    let done = false;
    const saving = speedSaved().then(() => { done = true; });
    // Each field's writes reach storage one at a time: release them as they arrive.
    for (let i = 0; i < 3; i += 1) {
      await vi.waitFor(() => expect(releases.length).toBeGreaterThan(0));
      expect(done).toBe(false);
      releases.shift()!();
    }
    await saving;
    expect(setSetting).toHaveBeenCalledTimes(3);
  });
});
