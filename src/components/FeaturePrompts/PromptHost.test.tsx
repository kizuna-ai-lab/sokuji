// The prompts' host: it hands the store the app's state and tells it when History opens.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import React, { useLayoutEffect } from 'react';

const settings = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    service: {
      getSetting: async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def),
      setSetting: async (key: string, value: unknown) => {
        stored.set(key, value);
        return { success: true };
      },
    },
  };
});
vi.mock('../../services/ServiceFactory', () => ({ ServiceFactory: { getSettingsService: () => settings.service } }));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
// The desktop app, where the host is mounted.
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => true,
}));
vi.mock('../../lib/prompts/mobileBeta', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/prompts/mobileBeta')>()),
  mobileBetaOnce: async () => [],
}));
vi.mock('../../lib/prompts/access', () => ({
  liveNotesAccess: vi.fn(async () => 'ready'),
  importAccess: vi.fn(async () => ({ ready: true })),
  hasImportedRecord: vi.fn(async () => false),
  betaOffered: vi.fn(() => false),
}));
// `trial`: a latency trial's try occupies the app, while the session's own phase stays idle.
const run = vi.hoisted(() => ({ phase: 'idle' as string, trial: false }));
vi.mock('../../app/useRun', () => ({ useRunPhase: () => run.phase, useSessionLocked: () => run.phase !== 'idle' || run.trial }));
const tour = vi.hoisted(() => ({ active: false }));
vi.mock('../Tour/TourProvider', () => ({ useTour: () => ({ active: tour.active }) }));
const auth = vi.hoisted(() => ({ isLoaded: true, isSignedIn: false, userId: undefined as string | undefined }));
vi.mock('../../lib/auth/hooks', () => ({ useAuth: () => ({ ...auth }) }));
// The providers of this file's platform, or the desktop app's with the native engine, for the engine reminder's tests.
const native = vi.hoisted(() => ({ offered: false }));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: (...args: Parameters<typeof actual.presentProviders>) => (native.offered ? actual.RELEASED : actual.presentProviders(...args)) };
});

// The line-up's catalog, as the app registers it at start.
import '../../providers/registry';
import { betaOffered, hasImportedRecord, importAccess, liveNotesAccess } from '../../lib/prompts/access';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { useProviderStore } from '../../stores/providerStore';
import useSettingsStore from '../../stores/settingsStore';
import useUpdateStore from '../../stores/updateStore';
import { useVbCableStore } from '../../stores/vbCableStore';
import PromptHost from './PromptHost';

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const initial = useFeaturePrompts.getState();
const prompts = () => useFeaturePrompts.getState();
const env = () => prompts().env;

beforeEach(async () => {
  settings.stored.clear();
  useFeaturePrompts.setState(initial, true);
  run.phase = 'idle';
  run.trial = false;
  tour.active = false;
  Object.assign(auth, { isLoaded: true, isSignedIn: false, userId: undefined });
  vi.mocked(liveNotesAccess).mockReset().mockResolvedValue('ready');
  vi.mocked(importAccess).mockReset().mockResolvedValue({ ready: true });
  vi.mocked(hasImportedRecord).mockReset().mockResolvedValue(false);
  vi.mocked(betaOffered).mockReset().mockReturnValue(false);
  useSettingsStore.setState({ settingsLoaded: true, liveNotes: false, liveNotesExplained: false, subtitleModeActive: false, authOverlay: null } as never);
  useLayoutStore.setState({ showSettings: false, historyOpen: false, setupWizardOpen: false });
  useUpdateStore.setState({ dialogOpen: false });
  useVbCableStore.setState({ introShowing: false });
  useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true } as never);
  await useFeaturePrompts.getState().load({ version: '0.53.0', upgraded: true });
});
afterEach(cleanup);

describe('PromptHost', () => {
  it('hands the store the app’s state, and the card takes the slot only once idle', async () => {
    run.phase = 'running';
    const { rerender } = render(<PromptHost />);
    await settle();
    expect(env()).toEqual({
      ready: true, idle: false, mainScreen: true, covered: false,
      liveNotes: { on: false, explained: false, access: 'ready' }, importAccess: { ready: true }, imported: false, betaOffered: false,
      localEngine: false,
    });
    expect(prompts().slot).toBeNull();
    run.phase = 'idle';
    rerender(<PromptHost />);
    await settle();
    expect(prompts()).toMatchObject({ slot: 'try_features', card: 'proactive' });
  });

  it('offers nothing while a latency trial runs, which the session’s phase does not show', async () => {
    run.trial = true;
    const { rerender } = render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, idle: false });
    expect(prompts().slot).toBeNull();
    run.trial = false;
    rerender(<PromptHost />);
    await settle();
    expect(prompts()).toMatchObject({ slot: 'try_features', card: 'proactive' });
  });

  it('follows the live notes switches, the access answers and whether the beta is offered', async () => {
    vi.mocked(liveNotesAccess).mockResolvedValue('sign-in');
    vi.mocked(importAccess).mockResolvedValue({ ready: false, missing: 'no-key' });
    vi.mocked(hasImportedRecord).mockResolvedValue(true);
    vi.mocked(betaOffered).mockReturnValue(true);
    useSettingsStore.setState({ liveNotes: true, liveNotesExplained: true } as never);
    render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({
      liveNotes: { on: true, explained: true, access: 'sign-in' }, importAccess: { ready: false, missing: 'no-key' }, imported: true, betaOffered: true,
    });
    expect(betaOffered).toHaveBeenLastCalledWith('soniox');
  });

  it('is not ready until the settings, the sign-in and every rule have answered', async () => {
    let answer!: (a: 'ready') => void;
    vi.mocked(liveNotesAccess).mockReturnValue(new Promise((r) => { answer = r; }));
    render(<PromptHost />);
    await settle();
    expect(env()?.ready).toBe(false);
    expect(prompts().slot).toBeNull();
    await act(async () => answer('ready'));
    await settle();
    expect(env()?.ready).toBe(true);
    expect(prompts().slot).toBe('try_features');
  });

  it('asks nothing before the line-up has loaded, and is ready only with the answer for the loaded line-up', async () => {
    useLineUpStore.setState({ lineUp: null, stored: false } as never);
    render(<PromptHost />);
    await settle();
    expect(liveNotesAccess).not.toHaveBeenCalled();
    expect(importAccess).not.toHaveBeenCalled();
    expect(env()?.ready).toBe(false);
    let answer!: (a: 'ready') => void;
    vi.mocked(liveNotesAccess).mockReturnValue(new Promise((r) => { answer = r; }));
    act(() => useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true } as never));
    await settle();
    expect(liveNotesAccess).toHaveBeenCalledTimes(1);
    expect(env()?.ready).toBe(false);
    expect(prompts().slot).toBeNull();
    await act(async () => answer('ready'));
    await settle();
    expect(env()).toMatchObject({ ready: true, liveNotes: { access: 'ready' } });
    expect(prompts().slot).toBe('try_features');
  });

  it('waits for the settings and the sign-in', async () => {
    useSettingsStore.setState({ settingsLoaded: false } as never);
    auth.isLoaded = false;
    const { rerender } = render(<PromptHost />);
    await settle();
    expect(env()?.ready).toBe(false);
    act(() => useSettingsStore.setState({ settingsLoaded: true } as never));
    await settle();
    expect(env()?.ready).toBe(false);
    auth.isLoaded = true;
    rerender(<PromptHost />);
    await settle();
    expect(env()?.ready).toBe(true);
  });

  it('asks the rules again when the line-up or the sign-in changes, and the imports each time History closes', async () => {
    const { rerender } = render(<PromptHost />);
    await settle();
    expect(liveNotesAccess).toHaveBeenCalledTimes(1);
    expect(importAccess).toHaveBeenCalledTimes(1);
    expect(hasImportedRecord).toHaveBeenCalledTimes(1);
    vi.mocked(liveNotesAccess).mockResolvedValue('none');
    act(() => useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: 'openai' } } as never));
    await settle();
    expect(liveNotesAccess).toHaveBeenCalledTimes(2);
    expect(env()?.liveNotes.access).toBe('none');
    act(() => useProviderStore.setState({ entries: { soniox: { settings: {}, credentials: { apiKey: 'k' } } } } as never));
    await settle();
    expect(importAccess).toHaveBeenCalledTimes(3);
    Object.assign(auth, { isSignedIn: true, userId: 'u1' });
    rerender(<PromptHost />);
    await settle();
    expect(liveNotesAccess).toHaveBeenCalledTimes(4);
    expect(importAccess).toHaveBeenCalledTimes(4);
    vi.mocked(hasImportedRecord).mockResolvedValue(true);
    act(() => useLayoutStore.getState().setHistoryOpen(true));
    await settle();
    expect(hasImportedRecord).toHaveBeenCalledTimes(1);
    act(() => useLayoutStore.getState().setHistoryOpen(false));
    await settle();
    expect(hasImportedRecord).toHaveBeenCalledTimes(2);
    expect(env()?.imported).toBe(true);
  });

  it('is not ready while the lookup for the History close just made is pending, so a stale answer takes no slot', async () => {
    run.phase = 'running';
    const { rerender } = render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, imported: false });
    act(() => useLayoutStore.getState().setHistoryOpen(true));
    await settle();
    // While History is open the facts stand, so the tip and the record hint (drawn inside History) can show.
    expect(env()?.ready).toBe(true);
    expect(prompts().facts).not.toBeNull();
    let answer!: (imported: boolean) => void;
    vi.mocked(hasImportedRecord).mockReturnValue(new Promise((r) => { answer = r; }));
    act(() => useLayoutStore.getState().setHistoryOpen(false));
    run.phase = 'idle';
    rerender(<PromptHost />);
    await settle();
    expect(env()?.ready).toBe(false);
    expect(prompts().slot).toBeNull();
    await act(async () => answer(true));
    await settle();
    expect(env()).toMatchObject({ ready: true, imported: true });
    expect(prompts().slot).toBe('try_features');
  });

  it('counts the tour, the wizard, the sign-in, the update dialog and the VB-CABLE intro as covering the screen', async () => {
    const covers: [string, (on: boolean) => void][] = [
      ['tour', (on) => { tour.active = on; }],
      ['wizard', (on) => useLayoutStore.setState({ setupWizardOpen: on })],
      ['sign-in', (on) => useSettingsStore.setState({ authOverlay: on ? 'sign-in' : null } as never)],
      ['update dialog', (on) => useUpdateStore.setState({ dialogOpen: on })],
      ['VB-CABLE intro', (on) => useVbCableStore.getState().setIntroShowing(on)],
    ];
    const { rerender } = render(<PromptHost />);
    for (const [name, cover] of covers) {
      act(() => cover(true));
      rerender(<PromptHost />);
      await settle();
      expect({ name, covered: env()?.covered }).toEqual({ name, covered: true });
      expect(prompts().slot).toBeNull();
      act(() => cover(false));
      rerender(<PromptHost />);
      await settle();
      expect({ name, covered: env()?.covered }).toEqual({ name, covered: false });
      useFeaturePrompts.setState({ slot: null, card: null });
    }
  });

  it('does not take the slot in the commit where the tour ends and the intro opens', async () => {
    tour.active = true;
    // What the intro does: it publishes the cover in the commit where it becomes wanted, ahead of every effect.
    const Intro: React.FC = () => {
      useLayoutEffect(() => { useVbCableStore.getState().setIntroShowing(!tour.active); });
      return null;
    };
    const { rerender } = render(<><Intro /><PromptHost /></>);
    await settle();
    expect(prompts().slot).toBeNull();
    tour.active = false;
    rerender(<><Intro /><PromptHost /></>);
    await settle();
    expect(env()?.covered).toBe(true);
    expect(prompts().slot).toBeNull();
    expect(prompts().card).toBeNull();
  });

  it('is off the main screen in Settings, in History and in subtitle mode', async () => {
    const away: [string, (on: boolean) => void][] = [
      ['settings', (on) => useLayoutStore.setState({ showSettings: on })],
      ['history', (on) => useLayoutStore.setState({ historyOpen: on })],
      ['subtitles', (on) => useSettingsStore.setState({ subtitleModeActive: on } as never)],
    ];
    render(<PromptHost />);
    for (const [name, go] of away) {
      act(() => go(true));
      await settle();
      expect({ name, mainScreen: env()?.mainScreen }).toEqual({ name, mainScreen: false });
      act(() => go(false));
      await settle();
      useFeaturePrompts.setState({ slot: null, card: null });
    }
  });

  it('marks History visited when History opens by any route', async () => {
    render(<PromptHost />);
    await settle();
    expect(prompts().flags.historyVisited).toBe(false);
    act(() => useLayoutStore.getState().setHistoryOpen(true));
    expect(prompts().flags.historyVisited).toBe(true);
    expect(settings.stored.get('prompts.historyVisited')).toBe(true);
  });

  it('offers live notes to no one when it cannot tell whether they can be used', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(liveNotesAccess).mockRejectedValue(new Error('settings gone'));
    render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, liveNotes: { access: 'none' } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('settings gone'), expect.any(Error));
    warn.mockRestore();
  });

  it('leaves the store unready once it is gone (the subtitle takeover)', async () => {
    run.phase = 'running';
    const { unmount } = render(<PromptHost />);
    await settle();
    expect(env()?.ready).toBe(true);
    unmount();
    expect(env()?.ready).toBe(false);
    expect(prompts().facts).toBeNull();
  });

  it('renders nothing while no prompt of its own is open', () => {
    const { container } = render(<PromptHost />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the card once it takes the slot', async () => {
    render(<PromptHost />);
    expect(screen.queryByRole('dialog', { name: 'Try these features' })).toBeNull();
    await settle();
    expect(screen.getByRole('dialog', { name: 'Try these features' })).toBeTruthy();
  });
});

// The WASM/WebGPU engine is no longer updated where the native one is offered (owner, 2026-12-09): the host tells the
// store whether the line-up page's notice would show, and the reminder takes the launch before every other prompt.
describe('PromptHost — the reminder about the WASM/WebGPU engine', () => {
  const realRefresh = useNativeModelStore.getState().refreshBundle;
  const onWasm = { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null };
  beforeEach(() => {
    native.offered = true;
    useNativeModelStore.setState({ bundleStatus: 'absent' });
    useLineUpStore.setState({ lineUp: onWasm, stored: true } as never);
  });
  afterEach(() => {
    native.offered = false;
    useNativeModelStore.setState({ bundleStatus: 'unknown', refreshBundle: realRefresh });
  });

  it('says the switch would move a stage, and the reminder takes the launch before the card', async () => {
    render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, localEngine: true });
    expect(prompts()).toMatchObject({ slot: 'local_engine', card: null });
    expect(screen.getByRole('dialog', { name: 'This device (WASM/WebGPU) is no longer updated' })).toBeTruthy();
  });

  it('is not ready until the desktop app has said whether the native engine runs on this computer', async () => {
    let answer!: () => void;
    const refreshBundle = vi.fn(() => new Promise<void>((resolve) => {
      answer = () => { useNativeModelStore.setState({ bundleStatus: 'absent' }); resolve(); };
    }));
    useNativeModelStore.setState({ bundleStatus: 'unknown', refreshBundle });
    render(<PromptHost />);
    await settle();
    expect(refreshBundle).toHaveBeenCalledTimes(1);
    expect(env()).toMatchObject({ ready: false, localEngine: false });
    expect(prompts().slot).toBeNull();
    await act(async () => answer());
    await settle();
    expect(env()).toMatchObject({ ready: true, localEngine: true });
    expect(prompts().slot).toBe('local_engine');
  });

  it('goes on without the reminder when the desktop app gives no answer', async () => {
    useNativeModelStore.setState({ bundleStatus: 'unknown', refreshBundle: vi.fn(async () => {}) });
    render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, localEngine: false });
    expect(prompts().slot).toBe('try_features');
  });

  it('has nothing to move on a computer the native engine cannot run on', async () => {
    useNativeModelStore.setState({ bundleStatus: 'unsupported' });
    render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, localEngine: false });
    expect(prompts().slot).toBe('try_features');
  });

  it('has nothing to move once the stages are on the native engine', async () => {
    render(<PromptHost />);
    await settle();
    expect(env()?.localEngine).toBe(true);
    act(() => useLineUpStore.setState({ lineUp: { ...onWasm, transcription: 'local_native' }, stored: true } as never));
    await settle();
    expect(env()?.localEngine).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'This device (WASM/WebGPU) is no longer updated' })).toBeNull();
  });

  it('has nothing to move where the native engine is not offered, and asks the desktop app nothing', async () => {
    native.offered = false;
    const refreshBundle = vi.fn(async () => {});
    useNativeModelStore.setState({ bundleStatus: 'unknown', refreshBundle });
    render(<PromptHost />);
    await settle();
    expect(env()).toMatchObject({ ready: true, localEngine: false });
    expect(refreshBundle).not.toHaveBeenCalled();
    expect(prompts().slot).toBe('try_features');
  });
});
