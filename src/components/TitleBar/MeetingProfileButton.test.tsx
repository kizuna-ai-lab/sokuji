import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';

const env = vi.hoisted(() => ({
  locked: false,
  navigateToSettings: vi.fn(),
  stored: new Map<string, unknown>(),
}));

vi.mock('../../app/useRun', () => ({
  useSessionLocked: () => env.locked,
}));
vi.mock('../../stores/settingsStore', () => ({
  useNavigateToSettings: () => env.navigateToSettings,
}));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: vi.fn(async (key: string, def: unknown) => (env.stored.has(key) ? env.stored.get(key) : def)),
      setSetting: vi.fn(async (key: string, value: unknown) => {
        env.stored.set(key, value);
        return { success: true };
      }),
    }),
  },
}));

import '../../locales';
import { useWordList } from '../../lib/words/list';
import MeetingProfileButton from './MeetingProfileButton';

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

beforeEach(() => {
  cleanup();
  env.locked = false;
  env.navigateToSettings.mockClear();
  env.stored.clear();
  useWordList.setState({
    profiles: [
      { id: 'default', name: 'Default', background: 'General sync.', entries: [{ written: 'Sokuji' }], updatedAt: 1 },
      { id: 'jp', name: 'Design JP', background: 'Design review.', entries: [{ written: 'Kizuna AI' }, { written: 'Soniox' }], updatedAt: 2 },
    ],
    activeProfileId: 'default',
    entries: [{ written: 'Sokuji' }],
    background: 'General sync.',
    loaded: true,
  });
});

describe('MeetingProfileButton', () => {
  it('opens the popover and switches the active glossary profile when idle', async () => {
    render(<MeetingProfileButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Glossary profile: Default' }));

    expect(screen.getByRole('listbox', { name: 'Glossary profiles' })).toBeTruthy();
    expect(screen.getByText('General sync.')).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: /Design JP/ }));
    await settle();

    expect(useWordList.getState().activeProfileId).toBe('jp');
    expect(useWordList.getState().entries).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Glossary profile: Design JP' })).toBeTruthy();
  });

  it('locks switching to other profiles while a session is running', () => {
    env.locked = true;
    render(<MeetingProfileButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Glossary profile: Default' }));

    expect(screen.getByText('Locked in session')).toBeTruthy();
    expect(screen.getByRole('option', { name: /Design JP/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /Default/ })).toBeEnabled();
  });

  it('navigates to the words settings category from Manage glossaries', () => {
    render(<MeetingProfileButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Glossary profile: Default' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage glossaries…' }));

    expect(env.navigateToSettings).toHaveBeenCalledWith('words');
  });

  it('moves keyboard focus into the popup on open and returns it to the trigger on close', async () => {
    render(<MeetingProfileButton />);
    const trigger = screen.getByRole('button', { name: 'Glossary profile: Default' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Glossary profiles' });
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Glossary profiles' })).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('supports ArrowDown, ArrowUp, Home, and End across enabled listbox options and skips disabled options when locked', () => {
    useWordList.setState({
      profiles: [
        { id: 'default', name: 'Default', background: 'General sync.', entries: [{ written: 'Sokuji' }], updatedAt: 1 },
        { id: 'jp', name: 'Design JP', background: 'Design review.', entries: [{ written: 'Kizuna AI' }], updatedAt: 2 },
        { id: 'client', name: 'Client Weekly', background: '', entries: [], updatedAt: 3 },
      ],
      activeProfileId: 'default',
      entries: [{ written: 'Sokuji' }],
      background: 'General sync.',
      loaded: true,
    });

    render(<MeetingProfileButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Glossary profile: Default' }));

    const listbox = screen.getByRole('listbox', { name: 'Glossary profiles' });
    const optDefault = screen.getByRole('option', { name: /Default/ });
    const optJp = screen.getByRole('option', { name: /Design JP/ });
    const optClient = screen.getByRole('option', { name: /Client Weekly/ });

    optDefault.focus();
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(optJp);

    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(optClient);

    // Wraps from last back to first
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(optDefault);

    // Wraps from first back to last
    fireEvent.keyDown(listbox, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(optClient);

    fireEvent.keyDown(listbox, { key: 'Home' });
    expect(document.activeElement).toBe(optDefault);

    fireEvent.keyDown(listbox, { key: 'End' });
    expect(document.activeElement).toBe(optClient);

    // When locked during a session, disabled options are skipped.
    cleanup();
    env.locked = true;
    render(<MeetingProfileButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Glossary profile: Default' }));

    const lockedListbox = screen.getByRole('listbox', { name: 'Glossary profiles' });
    const enabledDefault = screen.getByRole('option', { name: /Default/ });
    enabledDefault.focus();
    fireEvent.keyDown(lockedListbox, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(enabledDefault);
    fireEvent.keyDown(lockedListbox, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(enabledDefault);
  });
});
