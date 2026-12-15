// The word list in the settings: the table, pasting several, the session background, who uses what, the lock.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

const { stored, getSetting, setSetting } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    getSetting: vi.fn(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def)),
    setSetting: vi.fn(async (key: string, value: unknown): Promise<{ success: boolean; error?: string }> => { stored.set(key, value); return { success: true }; }),
  };
});
vi.mock('../../services/ServiceFactory', () => ({ ServiceFactory: { getSettingsService: () => ({ getSetting, setSetting }) } }));

import '../../locales';
import { MEETING_PROFILES_KEY, useWordList } from '../../lib/words/list';
import { WordsCategory, parsePasted } from './WordsCategory';

type StoredProfiles = { version: 1; activeId: string; profiles: Array<{ id: string; name: string; entries: unknown[]; background: string }> };
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const storedActive = () => {
  const data = stored.get(MEETING_PROFILES_KEY) as StoredProfiles | undefined;
  return data?.profiles.find((p) => p.id === data.activeId);
};
const storedEntries = () => storedActive()?.entries;

beforeEach(() => {
  cleanup();
  stored.clear();
  getSetting.mockReset();
  getSetting.mockImplementation(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def));
  setSetting.mockReset();
  setSetting.mockImplementation(async (key: string, value: unknown) => { stored.set(key, value); return { success: true }; });
  const initialEntries = [{ written: 'Soniox' }];
  useWordList.setState({
    profiles: [{ id: 'default', name: 'Default', background: '', entries: initialEntries, updatedAt: 0, isDefaultName: true }],
    activeProfileId: 'default',
    entries: initialEntries,
    background: '',
    loaded: true,
  });
});

describe('the word list in the settings', () => {
  it('adds a row, saves what is written when a cell is left, and removes a row', async () => {
    render(<WordsCategory locked={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a row' }));
    const written = screen.getByLabelText('Written as 2');
    fireEvent.change(written, { target: { value: 'Kizuna AI' } });
    fireEvent.change(screen.getByLabelText('Translation 2'), { target: { value: 'キズナAI' } });
    fireEvent.blur(written);
    await settle();
    expect(storedEntries()).toEqual([{ written: 'Soniox' }, { written: 'Kizuna AI', translation: 'キズナAI' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1' }));
    await settle();
    expect(storedEntries()).toEqual([{ written: 'Kizuna AI', translation: 'キズナAI' }]);
  });

  it('writes nothing when a cell is left unchanged', async () => {
    render(<WordsCategory locked={false} />);
    setSetting.mockClear();
    fireEvent.blur(screen.getByLabelText('Written as 1'));
    await settle();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('keeps a row still being filled in when another one is saved', async () => {
    render(<WordsCategory locked={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a row' }));
    fireEvent.change(screen.getByLabelText('Translation 2'), { target: { value: 'only a translation yet' } });
    fireEvent.blur(screen.getByLabelText('Written as 1'));
    await settle();
    expect((screen.getByLabelText('Translation 2') as HTMLInputElement).value).toBe('only a translation yet');
  });

  it('adds pasted lines, "written" or "written = translation", into the list', async () => {
    expect(parsePasted('Sokuji\nKizuna AI = キズナAI\n\n  = nothing')).toEqual([{ written: 'Sokuji' }, { written: 'Kizuna AI', translation: 'キズナAI' }]);
    render(<WordsCategory locked={false} />);
    fireEvent.change(screen.getByLabelText(/Paste several/), { target: { value: 'Sokuji\nSoniox = ソニオックス' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add these' }));
    await settle();
    expect(storedEntries()).toEqual([{ written: 'Soniox', translation: 'ソニオックス' }, { written: 'Sokuji' }]);
  });

  it('saves the session background when it is left', async () => {
    render(<WordsCategory locked={false} />);
    const field = screen.getByLabelText('Session background');
    fireEvent.change(field, { target: { value: 'A design review.' } });
    fireEvent.blur(field);
    await settle();
    expect(storedActive()?.background).toBe('A design review.');
  });

  it('says which services use which column', () => {
    render(<WordsCategory locked={false} />);
    const row = screen.getByRole('rowheader', { name: 'Doubao AST 2.0' }).closest('tr')!;
    expect(Array.from(row.querySelectorAll('td')).map((td) => td.textContent)).toEqual(['✓', '✓', '✓', '—']);
    const qwen = screen.getByRole('rowheader', { name: 'Qwen LiveTranslate' }).closest('tr')!;
    expect(Array.from(qwen.querySelectorAll('td')).map((td) => td.textContent)).toEqual(['—', '✓', '—', '—']);
  });

  it('marks a column some of a service’s models do not take as depending on the model, and says which take it', () => {
    render(<WordsCategory locked={false} />);
    const cells = (name: string) => Array.from(screen.getByRole('rowheader', { name }).closest('tr')!.querySelectorAll('td')).map((td) => td.textContent);
    expect(cells('OpenAI Realtime')).toEqual(['✓', '—', '—', '—']);
    expect(cells('Gemini Live')).toEqual(['Depends on model', '—', '—', '—']);
    expect(cells('This device')).toEqual(['Depends on model', 'Depends on model', '—', 'Depends on model']);
    expect(cells('Soniox')).toEqual(['✓', '✓', '—', '✓']);
    expect(screen.getByText(/gemini-3\.8-live/)).toBeTruthy();
  });

  it('is locked during a session', () => {
    render(<WordsCategory locked />);
    expect(screen.getByLabelText('Glossary profile')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'New' })).toBeDisabled();
    expect(screen.getByLabelText('Written as 1')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add a row' })).toBeDisabled();
    expect(screen.getByLabelText('Session background')).toBeDisabled();
  });

  it('creates, switches, renames, duplicates, and deletes named profiles in the UI', async () => {
    render(<WordsCategory locked={false} />);

    // Create a new profile
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.change(screen.getByLabelText('New glossary profile name'), { target: { value: 'Client Weekly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    expect(useWordList.getState().profiles).toHaveLength(2);
    expect(useWordList.getState().entries).toEqual([]);

    // Rename the active profile
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Rename glossary profile'), { target: { value: 'Client Sync' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    const renamed = useWordList.getState().profiles.find((p) => p.id === useWordList.getState().activeProfileId);
    expect(renamed?.name).toBe('Client Sync');

    // Duplicate it
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    await settle();
    expect(useWordList.getState().profiles).toHaveLength(3);

    // Delete asks first: Cancel keeps the profile, the confirming Delete removes it.
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('alert').textContent).toContain('cannot be brought back');
    const cancels = screen.getAllByRole('button', { name: 'Cancel' });
    fireEvent.click(cancels[cancels.length - 1]);
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(useWordList.getState().profiles).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(useWordList.getState().profiles).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]);
    await settle();
    expect(useWordList.getState().profiles).toHaveLength(2);

    // Switch back to Default via select
    fireEvent.change(screen.getByLabelText('Glossary profile'), { target: { value: 'default' } });
    await settle();
    expect(useWordList.getState().activeProfileId).toBe('default');
    expect(useWordList.getState().entries).toEqual([{ written: 'Soniox' }]);
  });

  it('validates imported glossary JSON shapes and preserves valid empty exports', async () => {
    const { container } = render(<WordsCategory locked={false} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const makeFile = (content: string, name = 'glossary.json') => ({
      name,
      text: vi.fn(async () => content),
    });

    // Reject JSON array root
    fireEvent.change(input, { target: { files: [makeFile('[]', 'array.json')] } });
    await settle();
    expect(screen.getByText(/Could not import file/)).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);

    // Reject non-array entries
    fireEvent.change(input, { target: { files: [makeFile('{"entries":"wrong"}', 'bad-entries.json')] } });
    await settle();
    expect(screen.getByText(/Could not import file/)).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);

    // Reject non-string name or background
    fireEvent.change(input, { target: { files: [makeFile('{"name":123,"entries":[]}', 'bad-name.json')] } });
    await settle();
    expect(screen.getByText(/Could not import file/)).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);

    // Reject invalid entry rows instead of silently discarding them
    fireEvent.change(input, { target: { files: [makeFile('{"entries":[{"written":42}]}', 'bad-row.json')] } });
    await settle();
    expect(screen.getByText(/Could not import file/)).toBeTruthy();
    expect(screen.queryByText(/Imported/)).toBeNull();
    expect(useWordList.getState().profiles).toHaveLength(1);

    fireEvent.change(input, { target: { files: [makeFile('{"entries":[null]}', 'null-row.json')] } });
    await settle();
    expect(screen.getByText(/Could not import file/)).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);

    fireEvent.change(input, { target: { files: [makeFile('{"entries":[{"written":"Sokuji","heardAs":123}]}', 'bad-heard.json')] } });
    await settle();
    expect(screen.getByText(/Could not import file/)).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);

    // Accept valid empty export
    fireEvent.change(input, { target: { files: [makeFile('{"entries":[]}', 'empty-export.json')] } });
    await settle();
    expect(screen.getByText(/Imported "empty-export" \(0\)/)).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(2);
    expect(useWordList.getState().entries).toEqual([]);
  });

  it('flushes draft edits to their original profile before reading an imported file', async () => {
    useWordList.setState({
      profiles: [
        { id: 'default', name: 'Default', background: 'Original default', entries: [{ written: 'Soniox' }], updatedAt: 1 },
        { id: 'other', name: 'Other', background: 'Original other', entries: [{ written: 'LiveKit' }], updatedAt: 2 },
      ],
      activeProfileId: 'default',
      entries: [{ written: 'Soniox' }],
      background: 'Original default',
      loaded: true,
    });

    const { container } = render(<WordsCategory locked={false} />);
    fireEvent.change(screen.getByLabelText('Session background'), { target: { value: 'Edited default draft' } });

    let resolveText!: (v: string) => void;
    const textPromise = new Promise<string>((r) => { resolveText = r; });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [{ name: 'imported.json', text: () => textPromise }] },
    });
    await settle();

    // Switch active profile externally while file.text() is still pending
    await act(async () => {
      await useWordList.getState().selectProfile('other');
    });

    resolveText(JSON.stringify({ name: 'Imported', background: 'Imp bg', entries: [] }));
    await settle();

    const profiles = useWordList.getState().profiles;
    expect(profiles.find((p) => p.id === 'default')?.background).toBe('Edited default draft');
    expect(profiles.find((p) => p.id === 'other')?.background).toBe('Original other');
    expect(profiles.find((p) => p.name === 'Imported')?.background).toBe('Imp bg');
  });

  it('waits for pending hydration before exporting and does not download when load fails', async () => {
    stored.set(MEETING_PROFILES_KEY, {
      version: 1,
      activeId: 'jp',
      profiles: [
        { id: 'default', name: 'Default', background: '', entries: [], updatedAt: 1, isDefaultName: true },
        { id: 'jp', name: 'Design JP', background: 'JP review', entries: [{ written: 'Kizuna AI' }], updatedAt: 2 },
      ],
    });
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0, isDefaultName: true }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    getSetting.mockImplementation(async (key: string, def: unknown) => {
      await gate;
      return stored.has(key) ? stored.get(key) : def;
    });

    let exportedBlob: Blob | null = null;
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((b: Blob | MediaSource) => {
      exportedBlob = b as Blob;
      return 'blob:glossary';
    });
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      render(<WordsCategory locked={false} />);
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      await settle();
      // Still waiting for hydration: no download yet.
      expect(createObjectURL).not.toHaveBeenCalled();

      release();
      await settle();
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(anchorClick).toHaveBeenCalledTimes(1);
      const blobText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(exportedBlob!);
      });
      const exportedJson = JSON.parse(blobText) as { name: string; background: string; entries: unknown[] };
      expect(exportedJson).toEqual({
        name: 'Design JP',
        background: 'JP review',
        entries: [{ written: 'Kizuna AI' }],
      });

      // Load failure: Export must show an error and must not download an empty file.
      cleanup();
      createObjectURL.mockClear();
      anchorClick.mockClear();
      useWordList.setState({
        profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0, isDefaultName: true }],
        activeProfileId: 'default',
        entries: [],
        background: '',
        loaded: false,
      });
      getSetting.mockRejectedValue(new Error('storage offline'));

      render(<WordsCategory locked={false} />);
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      await settle();
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(anchorClick).not.toHaveBeenCalled();
      expect(screen.getByText('Failed to save settings')).toBeTruthy();
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
      anchorClick.mockRestore();
    }
  });

  it('reports its own save failure when creating a profile fails and keeps the name input open for retry', async () => {
    setSetting.mockResolvedValue({ success: false, error: 'quota exceeded' });
    render(<WordsCategory locked={false} />);
    setSetting.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.change(screen.getByLabelText('New glossary profile name'), { target: { value: 'Unsaved Profile' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Created profile/)).toBeNull();
    expect(screen.getByText('Failed to save settings')).toBeTruthy();
    expect((screen.getByLabelText('New glossary profile name') as HTMLInputElement).value).toBe('Unsaved Profile');
    expect(useWordList.getState().profiles).toHaveLength(1);
  });

  it('reports its own save failure when renaming a profile fails and keeps the name input open for retry', async () => {
    setSetting.mockResolvedValue({ success: false, error: 'quota exceeded' });
    render(<WordsCategory locked={false} />);
    setSetting.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Rename glossary profile'), { target: { value: 'Renamed Unsaved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Renamed to/)).toBeNull();
    expect(screen.getByText('Failed to save settings')).toBeTruthy();
    expect((screen.getByLabelText('Rename glossary profile') as HTMLInputElement).value).toBe('Renamed Unsaved');
    expect(useWordList.getState().profiles[0].name).toBe('Default');
  });

  it('reports its own save failure when duplicating a profile fails', async () => {
    setSetting.mockResolvedValue({ success: false, error: 'quota exceeded' });
    render(<WordsCategory locked={false} />);
    setSetting.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    await settle();

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Duplicated as/)).toBeNull();
    expect(screen.getByText('Failed to save settings')).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);
  });

  it('reports its own save failure when importing a profile fails', async () => {
    setSetting.mockResolvedValue({ success: false, error: 'quota exceeded' });
    const { container } = render(<WordsCategory locked={false} />);
    setSetting.mockClear();

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [{ name: 'imp.json', text: async () => '{"entries":[]}' }] },
    });
    await settle();

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Imported "imp"/)).toBeNull();
    expect(screen.getByText('Failed to save settings')).toBeTruthy();
    expect(useWordList.getState().profiles).toHaveLength(1);
  });
});
