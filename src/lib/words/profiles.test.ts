import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_KEY, MEETING_PROFILES_KEY, WORDS_KEY, addWords, profileDisplayName, useWordList } from './list';
import { parsePasted } from '../../components/SettingsPage/WordsCategory';

const { memoryStore, getSettingMock, setSettingMock } = vi.hoisted(() => {
  const memoryStore = new Map<string, unknown>();
  return {
    memoryStore,
    getSettingMock: vi.fn(async (key: string, fallback: unknown) => (memoryStore.has(key) ? memoryStore.get(key) : fallback)),
    setSettingMock: vi.fn(async (key: string, value: unknown): Promise<{ success: boolean; error?: string }> => {
      memoryStore.set(key, value);
      return { success: true };
    }),
  };
});

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: getSettingMock,
      setSetting: setSettingMock,
    }),
  },
}));

describe('named meeting glossary profiles', () => {
  beforeEach(async () => {
    memoryStore.clear();
    getSettingMock.mockReset();
    getSettingMock.mockImplementation(async (key: string, fallback: unknown) => (memoryStore.has(key) ? memoryStore.get(key) : fallback));
    setSettingMock.mockReset();
    setSettingMock.mockImplementation(async (key: string, value: unknown) => {
      memoryStore.set(key, value);
      return { success: true };
    });
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0 }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });
    await useWordList.getState().load();
  });

  it('creates, switches, renames, duplicates, imports, and deletes profiles independently', async () => {
    await useWordList.getState().setBackground('General company sync');
    await useWordList.getState().setEntries([{ written: 'Sokuji', translation: 'ソクジ' }]);

    const { profile: jpMeeting, saved: createdSaved } = await useWordList.getState().createProfile('Client JP Weekly', {
      background: 'Weekly technical review in Japanese',
      entries: [{ written: 'Kizuna AI', translation: 'キズナAI', heardAs: 'kizuna eye' }],
    });

    expect(createdSaved).toBe(true);
    expect(useWordList.getState().activeProfileId).toBe(jpMeeting.id);
    expect(useWordList.getState().background).toBe('Weekly technical review in Japanese');
    expect(useWordList.getState().entries).toHaveLength(1);

    // Switch back to Default and verify isolation
    await useWordList.getState().selectProfile('default');
    expect(useWordList.getState().background).toBe('General company sync');
    expect(useWordList.getState().entries[0].written).toBe('Sokuji');

    // Rename & duplicate
    expect(await useWordList.getState().renameProfile(jpMeeting.id, 'Design JP Sync')).toBe(true);
    const copyResult = await useWordList.getState().duplicateProfile(jpMeeting.id);
    expect(copyResult?.saved).toBe(true);
    const copy = copyResult?.profile;
    expect(copy?.name).toBe('Design JP Sync (Copy)');
    expect(useWordList.getState().profiles).toHaveLength(3);

    // Import a profile from JSON payload
    const { profile: imported, saved: importedSaved } = await useWordList.getState().importProfile({
      name: 'Release Review',
      background: 'Pre-release checklist',
      entries: [{ written: 'Soniox', translation: 'ソニオックス' }],
    });
    expect(importedSaved).toBe(true);
    expect(imported.name).toBe('Release Review');
    expect(useWordList.getState().activeProfileId).toBe(imported.id);
    expect(useWordList.getState().profiles).toHaveLength(4);

    // Deleting the active profile falls back to the first remaining profile
    expect(await useWordList.getState().deleteProfile(imported.id)).toBe(true);
    expect(useWordList.getState().activeProfileId).toBe('default');

    // Delete copy
    expect(await useWordList.getState().deleteProfile(copy!.id)).toBe(true);
    expect(useWordList.getState().profiles).toHaveLength(2);
    expect(memoryStore.has(MEETING_PROFILES_KEY)).toBe(true);
  });

  it('shows the untouched first profile in the interface language, and any renamed one by its name', () => {
    expect(profileDisplayName({ id: 'default', name: 'Default' }, 'Mặc định')).toBe('Mặc định');
    expect(profileDisplayName({ id: 'default', name: 'Weekly' }, 'Mặc định')).toBe('Weekly');
    expect(profileDisplayName({ id: 'other', name: 'Default' }, 'Mặc định')).toBe('Default');
  });

  it('refuses to delete the last remaining profile', async () => {
    expect(await useWordList.getState().deleteProfile('default')).toBe(false);
    expect(useWordList.getState().profiles).toHaveLength(1);
  });

  it('migrates legacy WORDS_KEY and BACKGROUND_KEY into Default on first load', async () => {
    memoryStore.clear();
    memoryStore.set(WORDS_KEY, { version: 1, entries: [{ written: 'LiveKit', heardAs: 'live kid' }] });
    memoryStore.set(BACKGROUND_KEY, 'Legacy sprint review.');
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0 }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });

    await useWordList.getState().load();
    const state = useWordList.getState();
    expect(state.loaded).toBe(true);
    expect(state.profiles).toHaveLength(1);
    expect(state.activeProfileId).toBe('default');
    expect(state.entries).toEqual([{ written: 'LiveKit', heardAs: 'live kid' }]);
    expect(state.background).toBe('Legacy sprint review.');
  });

  it('parses bulk pasted lines with optional translation and heardAs', () => {
    const parsed = parsePasted([
      'Kizuna AI = キズナAI | kizuna eye, kids una',
      '要件定義 = Requirement Definition',
      'スプリント | スプリット',
    ].join('\n'));
    expect(parsed).toEqual([
      { written: 'Kizuna AI', translation: 'キズナAI', heardAs: 'kizuna eye, kids una' },
      { written: '要件定義', translation: 'Requirement Definition' },
      { written: 'スプリント', heardAs: 'スプリット' },
    ]);
  });

  it('shares one in-flight load across concurrent callers and stays idempotent once loaded', async () => {
    memoryStore.set(MEETING_PROFILES_KEY, {
      version: 1,
      activeId: 'jp',
      profiles: [
        { id: 'default', name: 'Default', background: '', entries: [], updatedAt: 1 },
        { id: 'jp', name: 'Design JP', background: 'JP review', entries: [{ written: 'Sokuji' }], updatedAt: 2 },
      ],
    });
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0 }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    getSettingMock.mockReset();
    getSettingMock.mockImplementation(async (key: string, fallback: unknown) => {
      await gate;
      return memoryStore.has(key) ? memoryStore.get(key) : fallback;
    });

    const p1 = useWordList.getState().load();
    const p2 = useWordList.getState().load();
    expect(p1).toBe(p2);
    expect(getSettingMock).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([p1, p2]);
    expect(useWordList.getState().loaded).toBe(true);
    expect(useWordList.getState().activeProfileId).toBe('jp');

    // Already loaded: calling load() again is a no-op and does not hit storage.
    await useWordList.getState().load();
    expect(getSettingMock).toHaveBeenCalledTimes(1);
  });

  it('waits for hydration before persisting mutations so saved named profiles are preserved', async () => {
    memoryStore.set(MEETING_PROFILES_KEY, {
      version: 1,
      activeId: 'default',
      profiles: [
        { id: 'default', name: 'Default', background: 'Old bg', entries: [{ written: 'Palabra' }], updatedAt: 1 },
        { id: 'jp', name: 'Design JP', background: 'JP review', entries: [{ written: 'Kizuna AI' }], updatedAt: 2 },
      ],
    });
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0 }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    getSettingMock.mockReset();
    getSettingMock.mockImplementation(async (key: string, fallback: unknown) => {
      await gate;
      return memoryStore.has(key) ? memoryStore.get(key) : fallback;
    });

    const loadPromise = useWordList.getState().load();
    const bgPromise = useWordList.getState().setBackground('Updated bg');
    const addPromise = addWords([{ written: 'Sokuji' }]);

    release();
    await Promise.all([loadPromise, bgPromise, addPromise]);

    const state = useWordList.getState();
    expect(state.profiles.map((p) => p.id)).toEqual(['default', 'jp']);
    expect(state.background).toBe('Updated bg');
    expect(state.entries).toEqual([{ written: 'Palabra' }, { written: 'Sokuji' }]);
    const stored = memoryStore.get(MEETING_PROFILES_KEY) as { profiles: Array<{ id: string; background: string; entries: unknown[] }> };
    expect(stored.profiles.map((p) => p.id)).toEqual(['default', 'jp']);
  });

  it('targets an explicit profileId in setEntries and setBackground without clobbering another active profile', async () => {
    const { profile: jp } = await useWordList.getState().createProfile('Design JP', {
      background: 'JP agenda',
      entries: [{ written: 'Kizuna AI' }],
    });
    expect(useWordList.getState().activeProfileId).toBe(jp.id);

    expect(await useWordList.getState().setEntries([{ written: 'DefaultOnly' }], 'default')).toBe(true);
    expect(await useWordList.getState().setBackground('Default bg', 'default')).toBe(true);

    // Active profile remains jp and untouched
    expect(useWordList.getState().activeProfileId).toBe(jp.id);
    expect(useWordList.getState().entries).toEqual([{ written: 'Kizuna AI' }]);
    expect(useWordList.getState().background).toBe('JP agenda');

    const defaultProfile = useWordList.getState().profiles.find((p) => p.id === 'default');
    expect(defaultProfile?.entries).toEqual([{ written: 'DefaultOnly' }]);
    expect(defaultProfile?.background).toBe('Default bg');

    // Unknown explicit profileId is rejected without modifying anything
    expect(await useWordList.getState().setEntries([{ written: 'Ghost' }], 'missing-id')).toBe(false);
    expect(await useWordList.getState().setBackground('Ghost bg', 'missing-id')).toBe(false);
  });

  it('rolls back failed profile saves so retrying after recovery creates only one profile', async () => {
    setSettingMock.mockResolvedValue({ success: false, error: 'disk full' });

    const created = await useWordList.getState().createProfile('Unsaved');
    expect(created.saved).toBe(false);
    expect(useWordList.getState().profiles).toHaveLength(1);
    expect(useWordList.getState().activeProfileId).toBe('default');

    const dup = await useWordList.getState().duplicateProfile('default');
    expect(dup?.saved).toBe(false);
    expect(useWordList.getState().profiles).toHaveLength(1);

    const imp = await useWordList.getState().importProfile({ name: 'Imported Unsaved', entries: [] });
    expect(imp.saved).toBe(false);
    expect(useWordList.getState().profiles).toHaveLength(1);

    expect(await useWordList.getState().renameProfile('default', 'Still Unsaved')).toBe(false);
    expect(useWordList.getState().profiles[0].name).toBe('Default');

    // Recover storage and retry creating the profile: only ONE profile is added, never two.
    setSettingMock.mockImplementation(async (key: string, value: unknown) => {
      memoryStore.set(key, value);
      return { success: true };
    });
    const retried = await useWordList.getState().createProfile('Unsaved');
    expect(retried.saved).toBe(true);
    expect(useWordList.getState().profiles).toHaveLength(2);
    expect(useWordList.getState().profiles.filter((p) => p.name === 'Unsaved')).toHaveLength(1);
  });

  it('leaves loaded false without migrating when storage reads fail, blocks writes, and succeeds on retry', async () => {
    memoryStore.set(MEETING_PROFILES_KEY, {
      version: 1,
      activeId: 'jp',
      profiles: [
        { id: 'default', name: 'Default', background: '', entries: [], updatedAt: 1, isDefaultName: true },
        { id: 'jp', name: 'Design JP', background: 'JP review', entries: [{ written: 'Sokuji' }], updatedAt: 2 },
      ],
    });
    memoryStore.set(WORDS_KEY, { version: 1, entries: [{ written: 'Legacy' }] });
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0, isDefaultName: true }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });

    getSettingMock.mockRejectedValue(new Error('storage offline'));
    setSettingMock.mockClear();

    await useWordList.getState().load();
    expect(useWordList.getState().loaded).toBe(false);
    expect(useWordList.getState().entries).toEqual([]);
    expect(getSettingMock).toHaveBeenCalledWith(MEETING_PROFILES_KEY, null, { strict: true });

    // Mutations must bail out without overwriting storage while load() cannot hydrate.
    expect(await useWordList.getState().setEntries([{ written: 'Temp' }])).toBe(false);
    expect(await useWordList.getState().setBackground('Temp bg')).toBe(false);
    expect(await addWords([{ written: 'Temp' }])).toBe(false);
    expect((await useWordList.getState().createProfile('Temp')).saved).toBe(false);
    expect(await useWordList.getState().duplicateProfile('default')).toBeNull();
    expect(setSettingMock).not.toHaveBeenCalled();

    // Storage recovers: retrying load() hydrates the saved profiles instead of migrating legacy data.
    getSettingMock.mockImplementation(async (key: string, fallback: unknown) => (memoryStore.has(key) ? memoryStore.get(key) : fallback));
    await useWordList.getState().load();
    expect(useWordList.getState().loaded).toBe(true);
    expect(useWordList.getState().activeProfileId).toBe('jp');
    expect(useWordList.getState().profiles.map((p) => p.id)).toEqual(['default', 'jp']);
    expect(useWordList.getState().entries).toEqual([{ written: 'Sokuji' }]);
  });

  it('preserves profiles added to storage by another panel during select, edit, and chrome.storage.onChanged', async () => {
    await useWordList.getState().setEntries([{ written: 'Initial' }]);

    // Another side panel adds a new profile directly to storage.
    const existing = memoryStore.get(MEETING_PROFILES_KEY) as {
      version: 1;
      activeId: string;
      profiles: Array<{ id: string; name: string; background: string; entries: Array<{ written: string }>; updatedAt: number }>;
    };
    memoryStore.set(MEETING_PROFILES_KEY, {
      ...existing,
      profiles: [
        ...existing.profiles,
        { id: 'panel-2', name: 'Panel 2 Sync', background: 'From panel 2', entries: [{ written: 'LiveKit' }], updatedAt: 99 },
      ],
    });

    // Current panel selects default or edits entries: panel-2 must not be overwritten.
    expect(await useWordList.getState().selectProfile('default')).toBe(true);
    expect(useWordList.getState().profiles.map((p) => p.id)).toEqual(['default', 'panel-2']);
    const afterSelect = memoryStore.get(MEETING_PROFILES_KEY) as { profiles: Array<{ id: string }> };
    expect(afterSelect.profiles.map((p) => p.id)).toEqual(['default', 'panel-2']);

    expect(await useWordList.getState().setEntries([{ written: 'Updated' }])).toBe(true);
    const afterEdit = memoryStore.get(MEETING_PROFILES_KEY) as { profiles: Array<{ id: string; entries: Array<{ written: string }> }> };
    expect(afterEdit.profiles.map((p) => p.id)).toEqual(['default', 'panel-2']);
    expect(afterEdit.profiles.find((p) => p.id === 'panel-2')?.entries).toEqual([{ written: 'LiveKit' }]);

    // chrome.storage.onChanged updates open panels when another tab writes MEETING_PROFILES_KEY.
    const listeners: Array<(changes: Record<string, { newValue?: unknown }>, areaName: string) => void> = [];
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        onChanged: {
          addListener: (fn: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void) => {
            listeners.push(fn);
          },
        },
      },
    };
    try {
      await useWordList.getState().load();
      expect(listeners).toHaveLength(1);
      listeners[0](
        {
          [MEETING_PROFILES_KEY]: {
            newValue: {
              version: 1,
              activeId: 'panel-3',
              profiles: [
                { id: 'default', name: 'Default', background: '', entries: [], updatedAt: 1, isDefaultName: true },
                { id: 'panel-3', name: 'Panel 3 Sync', background: 'Synced live', entries: [{ written: 'Soniox' }], updatedAt: 100 },
              ],
            },
          },
        },
        'local',
      );
      expect(useWordList.getState().activeProfileId).toBe('panel-3');
      expect(useWordList.getState().profiles.map((p) => p.id)).toEqual(['default', 'panel-3']);
      expect(useWordList.getState().entries).toEqual([{ written: 'Soniox' }]);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('preserves an explicit rename to literal "Default" in non-English locales', async () => {
    // Untouched default profile is localised.
    expect(profileDisplayName(useWordList.getState().profiles[0], 'Mặc định')).toBe('Mặc định');

    // Rename Default -> Weekly -> Default.
    expect(await useWordList.getState().renameProfile('default', 'Weekly')).toBe(true);
    expect(profileDisplayName(useWordList.getState().profiles[0], 'Mặc định')).toBe('Weekly');

    expect(await useWordList.getState().renameProfile('default', 'Default')).toBe(true);
    expect(profileDisplayName(useWordList.getState().profiles[0], 'Mặc định')).toBe('Default');

    // Reload from storage: explicit literal "Default" remains unlocalised across restarts.
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0, isDefaultName: true }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });
    await useWordList.getState().load();
    expect(useWordList.getState().profiles[0].isDefaultName).toBe(false);
    expect(profileDisplayName(useWordList.getState().profiles[0], 'Mặc định')).toBe('Default');
  });
});
