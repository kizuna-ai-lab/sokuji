// The reminder at launch that the WASM/WebGPU engine is no longer updated (owner, 2026-12-09; desktop): once, while
// the line-up page's notice would show, with Show me (Settings at that notice) and Not now; closed either way, ended.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => env.electron,
}));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
const settings = vi.hoisted(() => ({ stored: new Map<string, unknown>() }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_k: string, def: unknown) => def,
      setSetting: async (key: string, value: unknown) => { settings.stored.set(key, value); return { success: true }; },
    }),
  },
}));
// The desktop app's providers: the native engine is offered, so the older one goes by its engine's name.
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED };
});

import '../../locales';
import { appTrack } from '../../app/appTrack';
import type { ProactivePrompt } from '../../lib/prompts/coordinator';
import { testEnv, testFacts } from '../../lib/prompts/testing';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import useSettingsStore from '../../stores/settingsStore';
import LocalEngineDialog from './LocalEngineDialog';

const TITLE = 'This device (WASM/WebGPU) is no longer updated';
const BODY = 'Your line-up uses it. This device (Native) is faster and can use more recognition models.';
const navigateToSettings = vi.fn();
const realNavigate = useSettingsStore.getState().navigateToSettings;
const show = (over: Parameters<typeof testFacts>[0] = {}, slot: ProactivePrompt = 'local_engine') =>
  act(() => useFeaturePrompts.setState({ slot, facts: testFacts({ localEngine: true, ...over }) }));
const dialog = () => screen.queryByRole('dialog', { name: TITLE });

beforeEach(() => {
  env.electron = true;
  settings.stored.clear();
  useFeaturePrompts.setState({ ...useFeaturePrompts.getInitialState(), loaded: true, platformsKnown: true, env: testEnv({ localEngine: true }) }, true);
  navigateToSettings.mockClear();
  useSettingsStore.setState({ navigateToSettings });
  vi.mocked(appTrack).mockClear();
});
afterEach(() => {
  cleanup();
  useSettingsStore.setState({ navigateToSettings: realNavigate });
});

describe('the reminder that the WASM/WebGPU engine is no longer updated', () => {
  it('says so, and what the native engine does better, with Show me and Not now', () => {
    show();
    render(<LocalEngineDialog />);
    const shown = screen.getByRole('dialog', { name: TITLE });
    expect(within(shown).getByText(BODY)).toBeTruthy();
    expect(within(shown).getByRole('button', { name: 'Show me' })).toBeTruthy();
    expect(within(shown).getByRole('button', { name: 'Not now' })).toBeTruthy();
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'local_engine' });
  });

  it('Show me opens Settings at the line-up’s notice, and ends the reminder for good', async () => {
    show();
    render(<LocalEngineDialog />);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(navigateToSettings).toHaveBeenCalledWith('lineup-local-engine');
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'local_engine', action: 'show_me' });
    expect(useFeaturePrompts.getState().flags.localEngineDismissed).toBe(true);
    await act(async () => { await Promise.resolve(); });
    expect(settings.stored.get('prompts.localEngineDismissed')).toBe(true);
    expect(dialog()).toBeNull();
  });

  it('Not now ends it for good, and opens nothing', () => {
    show();
    render(<LocalEngineDialog />);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(useFeaturePrompts.getState().flags.localEngineDismissed).toBe(true);
    expect(appTrack).toHaveBeenCalledWith('prompt_dismissed', { prompt: 'local_engine' });
    expect(navigateToSettings).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('closing it by its × ends it too', () => {
    show();
    render(<LocalEngineDialog />);
    fireEvent.click(within(screen.getByRole('dialog', { name: TITLE })).getByRole('button', { name: 'Close' }));
    expect(useFeaturePrompts.getState().flags.localEngineDismissed).toBe(true);
    expect(appTrack).toHaveBeenCalledWith('prompt_dismissed', { prompt: 'local_engine' });
    expect(dialog()).toBeNull();
  });

  it('hides during a session and under another dialog, and is back at the next quiet moment', () => {
    show({ idle: false });
    render(<LocalEngineDialog />);
    expect(dialog()).toBeNull();
    show({ covered: true });
    expect(dialog()).toBeNull();
    show();
    expect(dialog()).not.toBeNull();
    expect(useFeaturePrompts.getState().flags.localEngineDismissed).toBe(false);
  });

  it('is gone once the stages are on the native engine, and never while another prompt holds the launch', () => {
    show({ localEngine: false });
    render(<LocalEngineDialog />);
    expect(dialog()).toBeNull();
    show({}, 'try_features');
    expect(dialog()).toBeNull();
    expect(appTrack).not.toHaveBeenCalled();
  });

  it('shows only in the desktop app', () => {
    env.electron = false;
    show();
    render(<LocalEngineDialog />);
    expect(dialog()).toBeNull();
  });
});
