import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const { stored } = vi.hoisted(() => ({ stored: new Map<string, unknown>() }));
vi.mock('../../../services/ServiceFactory', () => ({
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
vi.mock('../../../app/loadStores', async (importOriginal) => ({ ...(await importOriginal<object>()), reloadSessionStores: vi.fn(async () => true) }));
vi.mock('../../../lib/audio/devices', () => ({
  listAudioDevices: vi.fn(async () => ({ inputs: [], outputs: [], complete: true })),
  listSystemAudioSources: vi.fn(async () => []),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../../stores/settingsStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigateToSettings: () => navigate,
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

import { useLineUpStore } from '../../../stores/lineUpStore';
import { flushRecording, usePresetStore } from '../../../lib/presets/store';
import { settled } from '../../../services/persistSetting';
import { PresetFooterButton } from './PresetFooterButton';

const presets = () => usePresetStore.getState();
const button = () => document.querySelector<HTMLButtonElement>('.preset-footer-button')!;
async function make(...names: string[]) {
  for (const n of names) await act(async () => { expect(await presets().create(n)).toBe('done'); });
}

beforeEach(async () => {
  stored.clear();
  navigate.mockClear();
  useLineUpStore.setState({ locked: false });
  usePresetStore.setState({ loaded: false, current: null, presets: [], busy: false });
  await usePresetStore.getState().load();
});
afterEach(async () => {
  cleanup();
  await settled();
  await flushRecording();
});

describe('the footer preset button', () => {
  it("shows the current preset's name and a chevron", async () => {
    await make('Meeting', 'Travel');
    render(<PresetFooterButton locked={false} />);
    expect(button()).toHaveTextContent('Travel');
    expect(button().querySelector('svg')).not.toBeNull();
    expect(button()).toBeEnabled();
  });

  it('says "Presets" with none current', async () => {
    await make('A', 'B');
    await act(async () => { usePresetStore.setState({ current: null }); });
    render(<PresetFooterButton locked={false} />);
    expect(button()).toHaveTextContent('Presets');
  });

  it('opens the presets upward, the current one checked, and switches from the footer', async () => {
    await make('Meeting', 'Travel');
    const switchTo = vi.spyOn(presets(), 'switchTo').mockResolvedValue(undefined as never);
    usePresetStore.setState({ switchTo });
    render(<PresetFooterButton locked={false} />);
    fireEvent.click(button());
    const rows = screen.getAllByRole('menuitemradio');
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.getAttribute('aria-checked') === 'true')).toHaveTextContent('Travel');
    expect(document.querySelector('.mode-device-popover')).not.toBeNull();
    fireEvent.click(rows.find((r) => r.textContent?.includes('Meeting'))!);
    const id = presets().presets.find((p) => p.name === 'Meeting')!.id;
    expect(switchTo).toHaveBeenCalledWith(id, 'footer');
  });

  it('leads "Manage presets…" to Session and audio', async () => {
    await make('A', 'B');
    render(<PresetFooterButton locked={false} />);
    fireEvent.click(button());
    fireEvent.click(screen.getByRole('menuitem', { name: 'Manage presets…' }));
    expect(navigate).toHaveBeenCalledWith('session-presets');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('is disabled during a session, keeps the name, and says why', async () => {
    await make('A', 'B');
    render(<PresetFooterButton locked />);
    expect(button()).toBeDisabled();
    expect(button()).toHaveTextContent('B');
    expect(button()).toHaveAttribute('title', "Presets can't be switched during a session.");
  });
});
