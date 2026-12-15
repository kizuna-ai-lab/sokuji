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

  it('propagates saved: false when persistence fails while keeping the optimistic profile for retry', async () => {
    setSettingMock.mockResolvedValue({ success: false, error: 'disk full' });

    const created = await useWordList.getState().createProfile('Unsaved');
    expect(created.saved).toBe(false);
    expect(useWordList.getState().profiles.some((p) => p.id === created.profile.id)).toBe(true);

    const dup = await useWordList.getState().duplicateProfile(created.profile.id);
    expect(dup?.saved).toBe(false);

    const imp = await useWordList.getState().importProfile({ name: 'Imported Unsaved', entries: [] });
    expect(imp.saved).toBe(false);

    expect(await useWordList.getState().renameProfile(created.profile.id, 'Still Unsaved')).toBe(false);
  });
});
