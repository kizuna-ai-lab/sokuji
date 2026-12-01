// The idle hint (spec 2026-12-01 ② live notes, before a meeting): a slim row above the status line while the launch's
// slot is its own, gone during a session and back at idle until dismissed, its button following the sign-in, and live
// notes turned on only through the once-only explanation.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => env.electron,
}));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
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

import '../../locales';
import { appTrack } from '../../app/appTrack';
import type { PromptFacts } from '../../lib/prompts/coordinator';
import { FEATURE_BATCH } from '../../lib/prompts/batch';
import { testEnv, testFacts } from '../../lib/prompts/testing';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import useSettingsStore from '../../stores/settingsStore';
import IdleHint from './IdleHint';

const TEXT = 'About to meet? Turn on live notes and the key points, decisions and to-dos are noted as you talk.';
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
/** The launch's slot is ②'s, with the facts as a test says. */
const on = (over: Partial<PromptFacts> = {}) => act(() => useFeaturePrompts.setState({ slot: 'live_notes_idle', facts: testFacts(over) }));
const consent = () => screen.getByRole('group', { name: 'Before live notes are written' });
const calls = (event: string) => vi.mocked(appTrack).mock.calls.filter(([e]) => e === event);

beforeEach(() => {
  env.electron = true;
  settings.stored.clear();
  // Loaded and handed the app's state, as at a launch: a flag that ends ② works the facts out again.
  useFeaturePrompts.setState({ ...useFeaturePrompts.getInitialState(), loaded: true, platformsKnown: true, env: testEnv() }, true);
  useSettingsStore.setState({ liveNotes: false, liveNotesExplained: false, authOverlay: null } as never);
  vi.mocked(appTrack).mockClear();
});
afterEach(cleanup);

describe('the idle hint: live notes before a meeting', () => {
  it('asks before a meeting and turns live notes on through the explanation', async () => {
    on();
    render(<IdleHint />);
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'live_notes_idle' });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on live notes' }));
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'live_notes_idle', action: 'turn_on' });
    // The explanation first: nothing is on yet.
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: false, liveNotesExplained: false });
    fireEvent.click(within(consent()).getByRole('button', { name: 'Turn on' }));
    await settle();
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: true, liveNotesExplained: true });
    expect(settings.stored.get('settings.notes.live')).toBe(true);
    expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: true, source: 'idle_prompt' });
    on({ liveNotes: { on: true, explained: true, access: 'ready' } });
    expect(screen.queryByText(/About to meet/)).toBeNull();
  });

  it('turns nothing on when the explanation is cancelled, and offers it again', () => {
    on();
    render(<IdleHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on live notes' }));
    fireEvent.click(within(consent()).getByRole('button', { name: 'Cancel' }));
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: false, liveNotesExplained: false });
    expect(calls('live_notes_toggled')).toHaveLength(0);
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn on live notes' })).toBeTruthy();
  });

  it('follows the sign-in', () => {
    on({ liveNotes: { on: false, explained: false, access: 'sign-in' } });
    render(<IdleHint />);
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on live notes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(useSettingsStore.getState().authOverlay).toBe('sign-in');
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'live_notes_idle', action: 'sign_in' });
    on({ liveNotes: { on: false, explained: false, access: 'ready' } });
    expect(screen.getByRole('button', { name: 'Turn on live notes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign In' })).toBeNull();
    on({ liveNotes: { on: false, explained: false, access: 'none' } });
    expect(screen.queryByText(/About to meet/)).toBeNull();
  });

  // Never a button that fails: signed out with the explanation open, its Turn on goes and Sign In takes its place.
  it('closes the explanation when signing out leaves live notes a sign-in away', () => {
    on();
    render(<IdleHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on live notes' }));
    expect(consent()).toBeTruthy();
    on({ liveNotes: { on: false, explained: false, access: 'sign-in' } });
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy();
    // Signed in again: the row, not the explanation left half-answered.
    on();
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn on live notes' })).toBeTruthy();
  });

  it('hides during a session and returns at idle', () => {
    on();
    render(<IdleHint />);
    on({ idle: false });
    expect(screen.queryByText(/About to meet/)).toBeNull();
    on();
    expect(screen.getByText(/About to meet/)).toBeTruthy();
    // Shown once in the launch, however often it comes back.
    expect(calls('prompt_shown')).toEqual([['prompt_shown', { prompt: 'live_notes_idle' }]]);
  });

  it('leaves the explanation unanswered when a session starts, and nothing turns on', () => {
    on();
    render(<IdleHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on live notes' }));
    on({ idle: false });
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    on();
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: false, liveNotesExplained: false });
  });

  it('× ends it for good', async () => {
    on();
    render(<IdleHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await settle();
    expect(useFeaturePrompts.getState().flags.liveNotesIdleDismissed).toBe(true);
    expect(settings.stored.get('prompts.liveNotesIdleDismissed')).toBe(true);
    expect(appTrack).toHaveBeenCalledWith('prompt_dismissed', { prompt: 'live_notes_idle' });
    expect(screen.queryByText(/About to meet/)).toBeNull();
    // Not back at the next idle moment either.
    act(() => useFeaturePrompts.getState().evaluate(testEnv({ idle: false })));
    act(() => useFeaturePrompts.getState().evaluate(testEnv()));
    expect(screen.queryByText(/About to meet/)).toBeNull();
  });

  it('draws nothing when another prompt holds the launch', () => {
    act(() => useFeaturePrompts.setState({ slot: 'history_dot', facts: testFacts() }));
    const { container } = render(<IdleHint />);
    expect(container).toBeEmptyDOMElement();
    expect(appTrack).not.toHaveBeenCalled();
  });

  it('draws nothing before the prompts know the app’s state', () => {
    act(() => useFeaturePrompts.setState({ slot: 'live_notes_idle', facts: null }));
    const { container } = render(<IdleHint />);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws nothing off the desktop', () => {
    env.electron = false;
    on();
    const { container } = render(<IdleHint />);
    expect(container).toBeEmptyDOMElement();
    expect(appTrack).not.toHaveBeenCalled();
  });
});

describe('the idle hint: the mobile beta', () => {
  const hint = (over: Partial<PromptFacts> = {}, flags: Partial<PromptFacts['flags']> = {}) =>
    act(() => useFeaturePrompts.setState({
      slot: 'mobile_beta_hint',
      facts: testFacts({ betaOffered: true, platforms: ['android', 'ios'], ...over }, { batchSeen: FEATURE_BATCH, betaPlatformsDismissed: ['ios'], ...flags }),
    }));
  const TEXT_6 = 'Sokuji for iPhone and Android is open for testing (Kizuna AI hosted service only).';

  it('⑥ announces a newly opened platform once', () => {
    hint();
    render(<IdleHint />);
    expect(screen.getByText(TEXT_6)).toBeTruthy();
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'mobile_beta_hint' });
    fireEvent.click(screen.getByRole('button', { name: 'How to join' }));
    expect(calls('prompt_clicked')).toEqual([['prompt_clicked', { prompt: 'mobile_beta_hint', action: 'how_to_join' }]]);
    expect(useFeaturePrompts.getState().betaDialog).toBe(true);
    expect(settings.stored.get('prompts.betaPlatformsDismissed')).toEqual(['android', 'ios']);
    expect(screen.queryByText(TEXT_6)).toBeNull();
  });

  it('names a single open platform', () => {
    hint({ platforms: ['android'] }, { betaPlatformsDismissed: null });
    render(<IdleHint />);
    expect(screen.getByText('Sokuji for Android is open for testing (Kizuna AI hosted service only).')).toBeTruthy();
  });

  it('× stores the set and counts the dismissal', () => {
    hint();
    render(<IdleHint />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(settings.stored.get('prompts.betaPlatformsDismissed')).toEqual(['android', 'ios']);
    expect(useFeaturePrompts.getState().betaDialog).toBe(false);
    expect(calls('prompt_dismissed')).toEqual([['prompt_dismissed', { prompt: 'mobile_beta_hint' }]]);
    expect(screen.queryByText(TEXT_6)).toBeNull();
  });

  it('hides during a session and returns at idle', () => {
    hint({ idle: false });
    render(<IdleHint />);
    expect(screen.queryByText(TEXT_6)).toBeNull();
    expect(calls('prompt_shown')).toHaveLength(0);
    hint({ idle: true });
    expect(screen.getByText(TEXT_6)).toBeTruthy();
  });

  it('waits for the card of this batch to be seen, and for a set not yet dismissed', () => {
    hint({}, { batchSeen: null });
    const { container } = render(<IdleHint />);
    expect(container).toBeEmptyDOMElement();
    hint({}, { betaPlatformsDismissed: ['android', 'ios'] });
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the idle hint: styles', () => {
  // In the footer's flow, never over the conversation: no position of its own, and it keeps its height.
  it('is a row in the flow, like the status line', async () => {
    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'IdleHint.scss')).css;
    const row = css.match(/\.prompt-hint\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(row).toMatch(/display:\s*flex/);
    expect(row).toMatch(/flex-shrink:\s*0/);
    expect(css).not.toMatch(/position:\s*(absolute|fixed|sticky)/);
  });
});
