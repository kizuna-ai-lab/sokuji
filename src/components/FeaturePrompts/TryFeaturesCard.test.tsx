// ① Try these features (spec 2026-12-01): after an upgrade, on the idle screen, one block per feature the user can use,
// each with one action that works for them; live notes turned on only through the once-only explanation; closed (and
// counted as closed) by any action, Got it, ×, the backdrop or a session starting. Reopened from Settings, it lists
// what the user already adopted too.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => env.electron,
}));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));
// `trial`: a latency trial's try occupies the app, while the session's own phase stays idle.
const run = vi.hoisted(() => ({ phase: 'idle' as string, trial: false }));
vi.mock('../../app/useRun', () => ({ useRunPhase: () => run.phase, useSessionLocked: () => run.phase !== 'idle' || run.trial }));
vi.mock('../../utils/openExternalUrl', () => ({ openExternalUrl: vi.fn() }));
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
import { FEATURE_BATCH } from '../../lib/prompts/batch';
import type { PromptFacts, PromptFlags } from '../../lib/prompts/coordinator';
import { testEnv, testFacts } from '../../lib/prompts/testing';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import useSettingsStore from '../../stores/settingsStore';
import { openExternalUrl } from '../../utils/openExternalUrl';
import TryFeaturesCard from './TryFeaturesCard';

const TITLE = 'Try these features';
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const stored = (key: string) => settings.stored.get(key);
/** The card open, proactive unless a test reopens it from Settings, with the facts as a test says. */
const open = (over: Partial<PromptFacts> = {}, flags: Partial<PromptFlags> = {}, card: 'proactive' | 'reopened' = 'proactive') =>
  act(() => useFeaturePrompts.setState({ loaded: true, version: '0.53.0', card, facts: testFacts(over, flags) }));
const dialog = () => screen.getByRole('dialog', { name: TITLE });
const consent = () => screen.getByRole('group', { name: 'Before live notes are written' });
const calls = (event: string) => vi.mocked(appTrack).mock.calls.filter(([e]) => e === event);

beforeEach(() => {
  env.electron = true;
  run.phase = 'idle';
  run.trial = false;
  settings.stored.clear();
  // Loaded and handed the app's state, as at a launch: closing the card works the facts out again from it.
  useFeaturePrompts.setState({ ...useFeaturePrompts.getInitialState(), loaded: true, platformsKnown: true, env: testEnv() }, true);
  useSettingsStore.setState({ liveNotes: false, liveNotesExplained: false, authOverlay: null, settingsNavigationTarget: null } as never);
  useLayoutStore.setState({ showSettings: false, historyOpen: false, historyRecord: null, historyImport: false });
  // The line-up's notes service: OpenAI, with the user's own key.
  useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: 'openai' }, stored: true } as never);
  useProviderStore.setState({ entries: { openai_text: { settings: {}, credentials: { apiKey: 'sk-test' } } } } as never);
  vi.mocked(appTrack).mockClear();
  vi.mocked(openExternalUrl).mockClear();
});
afterEach(cleanup);

describe('the Try these features card', () => {
  it('shows each item the user can use, with one action each', () => {
    open();
    render(<TryFeaturesCard />);
    const card = dialog();
    expect(within(card).getByText('Reopen any time in Settings → General · Sokuji 0.53.0')).toBeTruthy();
    expect(within(card).getByText(/^Live notes\. While you meet/)).toBeTruthy();
    expect(within(card).getByText('Writes the notes with your own OpenAI key.')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Set up live notes' })).toBeTruthy();
    expect(within(card).getByText(/^Import a recording\. Turn a recording/)).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Import a file' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'See all updates' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Got it' })).toBeTruthy();
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'try_features' });
  });

  it('leaves out live notes the user cannot use, and says what import needs', () => {
    open({ liveNotes: { on: false, explained: false, access: 'none' }, importAccess: { ready: false, missing: 'no-file-service' } });
    render(<TryFeaturesCard />);
    expect(screen.queryByText(/^Live notes\./)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set up live notes' })).toBeNull();
    expect(screen.getByText('Files are transcribed only by Soniox. Choose it for transcription in the line-up.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Import a file' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'What import needs' }));
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('lineup-transcription');
    expect(useLayoutStore.getState().historyOpen).toBe(false);
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'try_features', action: 'import_needs' });
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  });

  it('turns live notes on only after the explanation, and nothing when cancelled', async () => {
    open();
    render(<TryFeaturesCard />);
    // The press is the click, counted at the button whatever follows.
    fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
    expect(calls('prompt_clicked')).toEqual([['prompt_clicked', { prompt: 'try_features', action: 'live_notes' }]]);
    fireEvent.click(within(consent()).getByRole('button', { name: 'Cancel' }));
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: false, liveNotesExplained: false });
    expect(calls('live_notes_toggled')).toHaveLength(0);
    expect(calls('prompt_clicked')).toHaveLength(1);
    expect(dialog()).toBeTruthy();
    expect(stored('prompts.batchSeen')).toBeUndefined();

    // A second press, counted on its own; Turn on counts no further click.
    vi.mocked(appTrack).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
    expect(calls('prompt_clicked')).toHaveLength(1);
    fireEvent.click(within(consent()).getByRole('button', { name: 'Turn on' }));
    await settle();
    expect(useSettingsStore.getState()).toMatchObject({ liveNotes: true, liveNotesExplained: true });
    expect(appTrack).toHaveBeenCalledWith('live_notes_toggled', { on: true, source: 'try_features' });
    expect(calls('prompt_clicked')).toEqual([['prompt_clicked', { prompt: 'try_features', action: 'live_notes' }]]);
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  });

  it('turns live notes on at once once explained, and never flips a switch that is already on', async () => {
    useSettingsStore.setState({ liveNotes: false, liveNotesExplained: true } as never);
    open({ liveNotes: { on: false, explained: true, access: 'ready' } }, {}, 'reopened');
    render(<TryFeaturesCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    await settle();
    expect(useSettingsStore.getState().liveNotes).toBe(true);
    expect(calls('live_notes_toggled')).toEqual([['live_notes_toggled', { on: true, source: 'try_features' }]]);
    expect(calls('prompt_clicked')).toEqual([['prompt_clicked', { prompt: 'try_features', action: 'live_notes' }]]);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();

    // Already on: the card closes, and nothing is written or counted as a flip; the press is counted.
    open({ liveNotes: { on: true, explained: true, access: 'ready' } }, {}, 'reopened');
    fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
    await settle();
    expect(calls('live_notes_toggled')).toHaveLength(1);
    expect(calls('prompt_clicked')).toHaveLength(2);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  });

  // Never a button that fails: signed out with the explanation open, its Turn on goes and Sign In takes its place.
  it('closes the explanation when signing out leaves live notes a sign-in away', () => {
    open();
    render(<TryFeaturesCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up live notes' }));
    expect(consent()).toBeTruthy();
    open({ liveNotes: { on: false, explained: false, access: 'sign-in' } });
    expect(screen.queryByRole('group', { name: 'Before live notes are written' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy();
  });

  it('signs in, or imports through History, and closes', () => {
    // Kizuna AI's notes, signed out: the line says who writes them and who pays.
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: 'kizunaai_openai' } } as never);
    open({ liveNotes: { on: false, explained: false, access: 'sign-in' } });
    render(<TryFeaturesCard />);
    expect(screen.getByText('OpenAI writes the notes through Kizuna AI, paid from your balance. In regions OpenAI does not support, Cloudflare may process the text.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up live notes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(useSettingsStore.getState().authOverlay).toBe('sign-in');
    expect(useFeaturePrompts.getState().card).toBeNull();
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'try_features', action: 'sign_in' });
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();

    open();
    fireEvent.click(screen.getByRole('button', { name: 'Import a file' }));
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, historyImport: true });
    expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'try_features' });
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'try_features', action: 'import' });
    expect(useFeaturePrompts.getState().card).toBeNull();
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
  });

  it('Got it, ×, or See all updates', () => {
    open();
    render(<TryFeaturesCard />);
    fireEvent.click(screen.getByRole('button', { name: 'See all updates' }));
    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/kizuna-ai-lab/sokuji/releases/tag/v0.53.0');
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'try_features', action: 'see_all' });
    expect(dialog()).toBeTruthy();
    expect(stored('prompts.batchSeen')).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(useFeaturePrompts.getState().card).toBeNull();
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(calls('prompt_dismissed')).toEqual([['prompt_dismissed', { prompt: 'try_features' }]]);

    // × in the title bar, then the backdrop: each closes it, as dismissed.
    open();
    fireEvent.click(dialog().querySelector('.close-button') as HTMLElement);
    expect(useFeaturePrompts.getState().card).toBeNull();
    open();
    fireEvent.click(document.querySelector('.modal-overlay') as HTMLElement);
    expect(useFeaturePrompts.getState().card).toBeNull();
    expect(calls('prompt_dismissed')).toHaveLength(3);
    expect(calls('prompt_clicked')).toHaveLength(1);
  });

  it('has a beta row only on the hosted service with a platform open', () => {
    open({ betaOffered: true, platforms: ['android', 'ios'] });
    render(<TryFeaturesCard />);
    expect(screen.getByText('Sokuji on your phone (beta). Open on iPhone and Android. Kizuna AI hosted service only.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'How to join' }));
    expect(calls('prompt_clicked')).toEqual([['prompt_clicked', { prompt: 'try_features', action: 'mobile_beta' }]]);
    expect(useFeaturePrompts.getState()).toMatchObject({ card: null, betaDialog: true });
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    expect(stored('prompts.betaPlatformsDismissed')).toEqual(['android', 'ios']);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();

    cleanup();
    open({ betaOffered: false, platforms: ['ios'] });
    render(<TryFeaturesCard />);
    expect(screen.queryByText(/Sokuji on your phone/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'How to join' })).toBeNull();
    cleanup();
    open({ betaOffered: true, platforms: [] });
    render(<TryFeaturesCard />);
    expect(screen.queryByRole('button', { name: 'How to join' })).toBeNull();
  });

  it('lists only the open platform in the beta row', () => {
    open({ betaOffered: true, platforms: ['ios'] });
    render(<TryFeaturesCard />);
    expect(screen.getByText('Sokuji on your phone (beta). Open on iPhone. Kizuna AI hosted service only.')).toBeTruthy();
  });

  it('closes when a session starts', () => {
    open();
    const { rerender } = render(<TryFeaturesCard />);
    expect(dialog()).toBeTruthy();
    run.phase = 'starting';
    rerender(<TryFeaturesCard />);
    expect(useFeaturePrompts.getState().card).toBeNull();
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(stored('prompts.batchSeen')).toBe(FEATURE_BATCH);
    // Closed by the session, not by the user.
    expect(calls('prompt_dismissed')).toHaveLength(0);
  });

  it('hides under another dialog and comes back when it goes, still open', () => {
    open();
    render(<TryFeaturesCard />);
    expect(dialog()).toBeTruthy();
    // The update dialog (or the VB-CABLE introduction) opened by itself: the card waits under it, not closed.
    open({ covered: true });
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(useFeaturePrompts.getState().card).toBe('proactive');
    expect(stored('prompts.batchSeen')).toBeUndefined();
    expect(calls('prompt_dismissed')).toHaveLength(0);
    open();
    expect(dialog()).toBeTruthy();
    expect(calls('prompt_shown')).toEqual([['prompt_shown', { prompt: 'try_features' }]]);
  });

  it('never draws during a session, not even before it closes', () => {
    run.phase = 'running';
    open();
    render(<TryFeaturesCard />);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(calls('prompt_shown')).toHaveLength(0);
  });

  it('waits for a latency trial to let go of the app, still open', () => {
    run.trial = true;
    open({}, {}, 'reopened');
    const { rerender } = render(<TryFeaturesCard />);
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(useFeaturePrompts.getState().card).toBe('reopened');
    expect(calls('prompt_shown')).toHaveLength(0);
    run.trial = false;
    rerender(<TryFeaturesCard />);
    expect(dialog()).toBeTruthy();
  });

  it('marks nothing seen when a session starts with no card open', () => {
    act(() => useFeaturePrompts.setState({ card: null, facts: testFacts() }));
    run.phase = 'running';
    render(<TryFeaturesCard />);
    expect(useFeaturePrompts.getState().flags.batchSeen).toBeNull();
    expect(settings.stored.has('prompts.batchSeen')).toBe(false);
  });

  it('reopened from Settings, lists adopted items too', () => {
    open({ liveNotes: { on: true, explained: true, access: 'ready' }, imported: true }, { batchSeen: FEATURE_BATCH }, 'reopened');
    render(<TryFeaturesCard />);
    expect(screen.getByRole('button', { name: 'Set up live notes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import a file' })).toBeTruthy();
  });

  it('draws nothing with no card open, before the prompts know the app’s state, or off the desktop', () => {
    act(() => useFeaturePrompts.setState({ card: null, facts: testFacts() }));
    const { container, rerender } = render(<TryFeaturesCard />);
    expect(container).toBeEmptyDOMElement();
    act(() => useFeaturePrompts.setState({ card: 'proactive', facts: null }));
    rerender(<TryFeaturesCard />);
    expect(container).toBeEmptyDOMElement();
    env.electron = false;
    open();
    rerender(<TryFeaturesCard />);
    expect(container).toBeEmptyDOMElement();
    expect(calls('prompt_shown')).toHaveLength(0);
  });
});
