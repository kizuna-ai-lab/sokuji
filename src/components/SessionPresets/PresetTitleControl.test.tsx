import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// The settings storage every store reads and writes, as the preset store's own suite stands it in.
const { stored } = vi.hoisted(() => ({ stored: new Map<string, unknown>() }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def),
      setSetting: vi.fn(async (key: string, value: unknown) => { stored.set(key, value); return { success: true }; }),
      setSettings: vi.fn(async (entries: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(entries)) stored.set(key, value);
        return { success: true };
      }),
    }),
  },
}));
vi.mock('../../app/loadStores', async (importOriginal) => ({ ...(await importOriginal<object>()), reloadSessionStores: vi.fn(async () => true) }));
vi.mock('../../lib/audio/devices', () => ({
  listAudioDevices: vi.fn(async () => ({ inputs: [], outputs: [], complete: true })),
  listSystemAudioSources: vi.fn(async () => []),
}));
const env = vi.hoisted(() => ({ extension: false, locked: false }));
vi.mock('../../app/useRun', () => ({ useSessionLocked: () => env.locked }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isExtension: () => env.extension,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const def = typeof a === 'string' ? a : (a?.defaultValue as string | undefined) ?? key;
      const vars = (typeof a === 'object' ? a : b) ?? {};
      return def.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));
    },
  }),
}));

import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { MAX_PRESETS, usePresetStore } from '../../lib/presets/store';
import { settled } from '../../services/persistSetting';
import { flushRecording } from '../../lib/presets/store';
import { SettingsPage } from '../SettingsPage/SettingsPage';
import { PresetTitleControl } from './PresetTitleControl';

const presets = () => usePresetStore.getState();
const button = () => document.querySelector<HTMLButtonElement>('#session-presets-section > button')!;
const open = () => fireEvent.click(button());
async function make(...names: string[]) {
  for (const n of names) await act(async () => { expect(await presets().create(n)).toBe('done'); });
}
const typeName = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value } });

beforeEach(async () => {
  stored.clear();
  env.extension = false; env.locked = false;
  useLineUpStore.setState({ locked: false });
  usePresetStore.setState({ loaded: false, current: null, presets: [], busy: false });
  await usePresetStore.getState().load();
});
afterEach(async () => {
  cleanup();
  await settled();
  await flushRecording();
});

describe('the preset control', () => {
  it('offers "+ Save as preset…" before any preset, and creates one from the popover', async () => {
    render(<PresetTitleControl />);
    expect(button()).toHaveTextContent('+ Save as preset…');
    open();
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(field).toHaveFocus();
    expect(screen.getByText(/Copies the current settings/)).toBeInTheDocument();
    typeName('Meeting');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(presets().presets.map((p) => p.name)).toEqual(['Meeting']);
    expect(button()).toHaveTextContent(/^PresetMeeting/);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(button()).toHaveFocus();
  });

  it('saves with Enter and cancels with Esc', async () => {
    render(<PresetTitleControl />);
    open();
    typeName('A');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(presets().presets).toHaveLength(0);
    open();
    typeName('A');
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(presets().presets.map((p) => p.name)).toEqual(['A']);
  });

  it('does not save on the Enter that accepts an input method candidate', async () => {
    render(<PresetTitleControl />);
    open();
    typeName('会議');
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', isComposing: true }); });
    expect(presets().presets).toHaveLength(0);
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); });
    expect(presets().presets.map((p) => p.name)).toEqual(['会議']);
  });

  it('makes one preset when Save is pressed again, or Enter, while the first is being saved', async () => {
    render(<PresetTitleControl />);
    open();
    typeName('Meeting');
    const save = screen.getByRole('button', { name: 'Save' });
    await act(async () => {
      fireEvent.click(save);
      fireEvent.click(save);
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    });
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(presets().presets.map((p) => p.name)).toEqual(['Meeting']);
  });

  it('lists the presets with summaries, the current one checked', async () => {
    useAudioStore.setState({ mode: 'speaker' });
    await make('One', 'Two');
    render(<PresetTitleControl />);
    expect(button()).toHaveAttribute('aria-haspopup', 'menu');
    expect(button()).toHaveAttribute('aria-expanded', 'false');
    open();
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    const rows = screen.getAllByRole('menuitemradio');
    expect(rows.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(rows[0]).toHaveTextContent('One');
    expect(rows[0]).toHaveTextContent('Me');
    expect(screen.getByText(/saved as a set and switched with one click/)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Rename “Two”…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete “Two”…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'New preset…' })).toBeEnabled();
  });

  it('moves through the rows with the arrow keys, and Esc closes with focus back on the button', async () => {
    await make('One', 'Two');
    render(<PresetTitleControl />);
    open();
    const rows = screen.getAllByRole('menuitemradio');
    await waitFor(() => expect(rows[1]).toHaveFocus());
    fireEvent.keyDown(rows[1], { key: 'ArrowUp' });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(rows[1]).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button()).toHaveFocus();
  });

  it('switches with one click on a row', async () => {
    await make('One', 'Two');
    const first = presets().presets[0].id;
    render(<PresetTitleControl />);
    open();
    await act(async () => { fireEvent.click(screen.getAllByRole('menuitemradio')[0]); });
    expect(presets().current).toBe(first);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button()).toHaveTextContent(/^PresetOne/);
  });

  it('renames the current preset', async () => {
    await make('One');
    render(<PresetTitleControl />);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename “One”…' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('One');
    expect(screen.queryByText(/Copies the current settings/)).toBeNull();
    typeName('Uno');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(presets().presets.map((p) => p.name)).toEqual(['Uno']);
  });

  it('asks before deleting, Cancel first, and leaves none current after Delete', async () => {
    await make('One', 'Two');
    render(<PresetTitleControl />);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete “Two”…' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Delete “Two”? The current settings stay as they are.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(presets().presets).toHaveLength(2);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete “Two”…' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })); });
    expect(presets().presets.map((p) => p.name)).toEqual(['One']);
    expect(presets().current).toBeNull();
    expect(button()).toHaveTextContent('Current settings (not in a preset)');
  });

  it('keeps Save off for a blank name and caps the field at 40', () => {
    render(<PresetTitleControl />);
    open();
    expect(screen.getByRole('textbox')).toHaveAttribute('maxLength', '40');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    typeName('   ');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    typeName('x');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('disables New at 20 presets with the "up to 20" line', async () => {
    await make(...Array.from({ length: MAX_PRESETS }, (_, i) => `P${i}`));
    render(<PresetTitleControl />);
    open();
    expect(screen.getByRole('menuitem', { name: /New preset…/ })).toBeDisabled();
    expect(screen.getByText('You can keep up to 20 presets.')).toBeInTheDocument();
  });

  it('is disabled during a session, with the locked line', async () => {
    await make('One');
    env.locked = true;
    render(<PresetTitleControl />);
    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute('title', "Presets can't be switched during a session.");
  });

  it('is disabled while a switch is under way', async () => {
    await make('One');
    usePresetStore.setState({ busy: true });
    render(<PresetTitleControl />);
    expect(button()).toBeDisabled();
  });

  it('keeps the form open with the name and says why when a change is refused', async () => {
    render(<PresetTitleControl />);
    open();
    typeName('Meeting');
    const create = vi.spyOn(usePresetStore.getState(), 'create').mockResolvedValueOnce('full');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    create.mockRestore();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Meeting');
    expect(screen.getByRole('alert')).toHaveTextContent('You can keep up to 20 presets.');
    const again = vi.spyOn(usePresetStore.getState(), 'create').mockResolvedValueOnce('failed');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    again.mockRestore();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Meeting');
    expect(screen.getByRole('alert')).toHaveTextContent('That did not work. Try again.');
  });

  it('renames or deletes the preset the panel was opened for, even if another is current by then', async () => {
    await make('A');
    render(<PresetTitleControl />);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename “A”…' }));
    // Another change makes another preset current while this panel is open.
    await act(async () => { expect(await presets().create('C')).toBe('done'); });
    typeName('A2');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(presets().presets.map((p) => p.name)).toEqual(['A2', 'C']);
    expect(presets().current).toBe(presets().presets[1].id);
  });

  it('an earlier confirmation does not close a panel opened after it', async () => {
    await make('One');
    render(<PresetTitleControl />);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'New preset…' }));
    typeName('First');
    let finish!: (result: 'done') => void;
    const create = vi.spyOn(usePresetStore.getState(), 'create').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(button());
    fireEvent.click(screen.getByRole('menuitem', { name: 'New preset…' }));
    typeName('Second');
    await act(async () => { finish('done'); await Promise.resolve(); });
    create.mockRestore();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Second');
  });

  it('shows "Current settings" with none current', async () => {
    await make('One');
    usePresetStore.setState({ current: null });
    render(<PresetTitleControl />);
    expect(button()).toHaveTextContent('Current settings (not in a preset)');
  });
});

describe('where the control sits', () => {
  const Body = () => <div>body</div>;
  const bodies = { lineup: Body, words: Body, display: Body };
  const titleRow = () => document.querySelector('.settings-page__title-row');

  it('is in the title row of both pages and nowhere else', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    const nav = screen.getByRole('navigation');
    expect(titleRow()?.querySelector('h2')).toHaveTextContent('Session and audio');
    expect(titleRow()?.querySelector('#session-presets-section')).not.toBeNull();
    fireEvent.click(within(nav).getByRole('button', { name: /Word list/ }));
    expect(titleRow()?.querySelector('#session-presets-section')).not.toBeNull();
    fireEvent.click(within(nav).getByRole('button', { name: /^Display/ }));
    expect(screen.getByRole('heading', { level: 2, name: 'Display' })).toBeInTheDocument();
    expect(document.getElementById('session-presets-section')).toBeNull();
    expect(titleRow()).toBeNull();
  });
});
