import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_KEY, MEETING_PROFILES_KEY, WORDS_KEY, profileDisplayName, useWordList } from './list';
import { parsePasted } from '../../components/SettingsPage/WordsCategory';

const memoryStore = new Map<string, unknown>();

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: vi.fn(async (key: string, fallback: unknown) => (memoryStore.has(key) ? memoryStore.get(key) : fallback)),
      setSetting: vi.fn(async (key: string, value: unknown) => {
        memoryStore.set(key, value);
        return { success: true };
      }),
    }),
  },
}));

describe('named meeting glossary profiles', () => {
  beforeEach(async () => {
    memoryStore.clear();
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

    const jpMeeting = await useWordList.getState().createProfile('Client JP Weekly', {
      background: 'Weekly technical review in Japanese',
      entries: [{ written: 'Kizuna AI', translation: 'キズナAI', heardAs: 'kizuna eye' }],
    });

    expect(useWordList.getState().activeProfileId).toBe(jpMeeting.id);
    expect(useWordList.getState().background).toBe('Weekly technical review in Japanese');
    expect(useWordList.getState().entries).toHaveLength(1);

    // Switch back to Default and verify isolation
    await useWordList.getState().selectProfile('default');
    expect(useWordList.getState().background).toBe('General company sync');
    expect(useWordList.getState().entries[0].written).toBe('Sokuji');

    // Rename & duplicate
    expect(await useWordList.getState().renameProfile(jpMeeting.id, 'Design JP Sync')).toBe(true);
    const copy = await useWordList.getState().duplicateProfile(jpMeeting.id);
    expect(copy?.name).toBe('Design JP Sync (Copy)');
    expect(useWordList.getState().profiles).toHaveLength(3);

    // Import a profile from JSON payload
    const imported = await useWordList.getState().importProfile({
      name: 'Release Review',
      background: 'Pre-release checklist',
      entries: [{ written: 'Soniox', translation: 'ソニオックス' }],
    });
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
});
