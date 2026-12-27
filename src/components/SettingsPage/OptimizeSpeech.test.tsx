// src/components/SettingsPage/OptimizeSpeech.test.tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, def?: string | Record<string, unknown>, opts?: Record<string, unknown>) => {
      const o = typeof def === 'object' ? def : opts;
      const d = typeof def === 'string' ? def : (o?.defaultValue as string | undefined) ?? key;
      return d.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? ''));
    },
  }),
}));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: vi.fn() }) }));
const settingsWrites = vi.hoisted(() => ({ setSetting: vi.fn(async (_key: string, _value: unknown) => ({ success: true })) }));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: settingsWrites.setSetting }) },
}));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => 'electron', isElectron: () => true, isExtension: () => false,
}));
const optimizePrepMock = vi.hoisted(() => ({ prepare: vi.fn(async (..._args: unknown[]) => {}) }));
vi.mock('../../app/loadStores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/loadStores')>()),
  prepareSpeechOptimize: (...args: unknown[]) => optimizePrepMock.prepare(...args),
}));

import useAudioStore from '../../stores/audioStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useSettingsStore } from '../../stores/settingsStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { DEFAULT_OPTIMIZE_INSTRUCTION } from '../../lib/textModel/optimize';
import { forgetOptimizeModelIds, rememberOptimizeModelIds, optimizeTargetFromStore } from '../../lib/textModel/optimizeTarget';
import { REALTIME_DEFAULTS } from '../../providers/openai/settings';
import { SONIOX_DEFAULTS } from '../../providers/soniox/settings';
import { OPTIMIZE_PROMPT_DEBOUNCE_MS, OptimizeSpeech } from './OptimizeSpeech';

const pick = (id: string, settings: unknown = SONIOX_DEFAULTS) => {
  runsOn(id);
  useProviderStore.setState({ entries: { [id]: { settings, credentials: {}, pair: { source: 'ja', target: 'en' } } } } as never);
};

beforeEach(() => {
  forgetOptimizeModelIds();
  settingsWrites.setSetting.mockReset();
  settingsWrites.setSetting.mockImplementation(async () => ({ success: true }));
  optimizePrepMock.prepare.mockReset();
  optimizePrepMock.prepare.mockImplementation(async () => {});
  useLineUpStore.setState({ lineUp: null, stored: false });
  pick('soniox');
  useAudioStore.setState({ mode: 'speaker', otherSide: 'meeting' });
  useSettingsStore.setState({ textOnly: false, settingsNavigationTarget: null });
});

const mount = (locked = false) => render(<OptimizeSpeech locked={locked} />);
const row = (label: string) => screen.getByText(label, { selector: '.setting-row__label' }).closest('.setting-row') as HTMLElement;
const sw = (label: string) => screen.getByRole('switch', { name: label });
const greyed = (label: string) => row(label).classList.contains('setting-row--greyed');

describe('OptimizeSpeech', () => {
  const LABEL = 'Optimize translation before speaking';
  const PROMPT = 'Optimization instructions';
  const originalLoad = useProviderStore.getState().load;

  beforeEach(async () => {
    useSettingsStore.setState({
      reviewSpeech: false, optimizeSpeech: false, optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION,
    });
    useProviderStore.setState({ load: vi.fn(async () => {}) } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    useProviderStore.setState({ load: originalLoad } as never);
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeech: false, optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION });
  });

  it('is off by default and dims/disabled with its reason when Review before speaking is off, keeping its stored value', () => {
    expect(useSettingsStore.getState().optimizeSpeech).toBe(false);
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeech: true });
    mount();
    expect(greyed(LABEL)).toBe(true);
    expect(row(LABEL).getAttribute('title')).toBe('Turn on Review before speaking to optimize translations before they are spoken. Your setting is kept.');
    expect(sw(LABEL)).toHaveAttribute('aria-checked', 'false');
    expect(sw(LABEL)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sw(LABEL));
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
    expect(screen.getByText('Turn on Review before speaking to optimize translations before they are spoken. Your setting is kept.')).toBeInTheDocument();
  });

  it('leads to Review before speaking while that is off, and says the reason review itself cannot run', () => {
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeech: true });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Review before speaking' }));
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('speech-review');
    act(() => { useSettingsStore.setState({ reviewSpeech: true, textOnly: true }); });
    expect(greyed(LABEL)).toBe(true);
    expect(row(LABEL).getAttribute('title')).not.toMatch(/Turn on Review/);
  });

  it('is greyed with its reason when one service translates and speaks in one step: a run never optimizes there', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    pick('openai', REALTIME_DEFAULTS);
    mount();
    expect(greyed(LABEL)).toBe(true);
    expect(row(LABEL).getAttribute('title')).toMatch(/translates and speaks in one step/);
    expect(sw(LABEL)).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('textbox', { name: PROMPT })).toBeNull();
    expect(screen.queryByText(/are sent to/)).toBeNull();
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
  });

  it('is enabled and persists flips when Review before speaking is on', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: false });
    mount();
    expect(greyed(LABEL)).toBe(false);
    fireEvent.click(sw(LABEL));
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
    expect(sw(LABEL)).toHaveAttribute('aria-checked', 'true');
  });

  it('is locked during a session like Review before speaking', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount(true);
    expect(sw(LABEL)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sw(LABEL));
    expect(useSettingsStore.getState().optimizeSpeech).toBe(true);
    expect(screen.getByRole('textbox', { name: PROMPT })).toBeDisabled();
  });

  it('prefills the default instruction, accepts edits, restores default from the button or a cleared box, and hints when no text model is set', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(screen.getByText(/Choose or enter a text model in Accounts and keys/)).toBeInTheDocument();

    fireEvent.change(box, { target: { value: 'Keep it very short' } });
    expect(box.value).toBe('Keep it very short');
    fireEvent.blur(box);
    await act(async () => { await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Keep it very short');
    const reset = screen.getByRole('button', { name: 'Restore default' });
    expect(reset).toBeEnabled();
    await act(async () => { fireEvent.click(reset); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);

    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.blur(box);
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('coalesces keystrokes into one debounced write, flushes on blur and unmount, and keeps draft on a failed save', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    const promptWrites = () => settingsWrites.setSetting.mock.calls.filter(([key]) => key === 'settings.common.optimizeSpeechPrompt');
    const view = mount();
    settingsWrites.setSetting.mockClear();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;

    for (const value of ['S', 'Sh', 'Short', 'Shorter']) fireEvent.change(box, { target: { value } });
    expect(promptWrites()).toHaveLength(0);
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    await act(async () => { vi.advanceTimersByTime(OPTIMIZE_PROMPT_DEBOUNCE_MS); });
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(promptWrites()).toHaveLength(1);
    expect(promptWrites()[0][1]).toBe('Shorter');

    fireEvent.change(box, { target: { value: 'Blur value' } });
    fireEvent.blur(box);
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(promptWrites()).toHaveLength(2);
    expect(promptWrites()[1][1]).toBe('Blur value');

    // Unmount while the debounce is still pending: the latest typed draft is flushed.
    fireEvent.change(box, { target: { value: 'Unmount value' } });
    view.unmount();
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Unmount value');

    // A failed persistence rolls the store back, never the in-progress draft in the box; blur retries it.
    settingsWrites.setSetting.mockImplementationOnce(async () => ({ success: false }) as never);
    const again = mount();
    const box2 = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box2, { target: { value: 'Keep typing me' } });
    fireEvent.blur(box2);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(box2.value).toBe('Keep typing me');
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Unmount value');
    // Blur with an unsaved failed draft retries and succeeds.
    fireEvent.blur(box2);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Keep typing me');
    again.unmount();
  });

  it('retries a failed debounced save on unmount so typed text is never lost', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true, optimizeSpeechPrompt: 'Stored prompt' });
    settingsWrites.setSetting.mockClear();
    const view = mount();
    settingsWrites.setSetting.mockImplementationOnce(async () => ({ success: false }) as never);
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Unsaved draft' } });
    await act(async () => { vi.advanceTimersByTime(OPTIMIZE_PROMPT_DEBOUNCE_MS); });
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(box.value).toBe('Unsaved draft');
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Stored prompt');
    settingsWrites.setSetting.mockClear();

    view.unmount();
    await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
    const writes = settingsWrites.setSetting.mock.calls.filter(([k]) => k === 'settings.common.optimizeSpeechPrompt');
    expect(writes.map(([, v]) => v)).toContain('Unsaved draft');
  });

  it('accepts an external preset restoring the default after a local custom save settled', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true, optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION });
    mount();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Local custom prompt' } });
    fireEvent.blur(box);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe('Local custom prompt');
    expect(box.value).toBe('Local custom prompt');

    // A session preset reloads stored settings into the store (including the default prompt).
    act(() => { useSettingsStore.setState({ optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION }); });
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('keeps a blank prompt blank in the focused box across debounce and normalizes it to default on blur', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true, optimizeSpeechPrompt: 'Before blank' });
    mount();
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '' } });
    await act(async () => { vi.advanceTimersByTime(OPTIMIZE_PROMPT_DEBOUNCE_MS); });
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

    // Persisted as default for the run, but the focused editor still shows what the user typed (nothing yet).
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(box.value).toBe('');

    fireEvent.blur(box);
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(useSettingsStore.getState().optimizeSpeechPrompt).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
  });

  it('re-resolves the disclosed Automatic recipient when a model list arrives after initial render, matching Start', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const prevUnstored = useLineUpStore.getState().unstoredProvider;
    try {
      act(() => {
        forgetOptimizeModelIds();
        useProviderStore.setState({
          entries: {
            ...useProviderStore.getState().entries,
            openai_text: {
              settings: { translationModel: { listed: '', typed: '' } }, // Automatic: needs a model list
              credentials: { apiKey: 'sk-openai' },
              pair: { source: 'en', target: 'ja' },
            } as never,
            gemini_text: {
              settings: { translationModel: { listed: '', typed: 'gemini-typed-model' } },
              credentials: { apiKey: 'gk-gemini' },
              pair: { source: 'en', target: 'ja' },
            } as never,
          },
        });
        useLineUpStore.setState({
          lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null },
          stored: true,
        });
      });
      // Before OpenAI's model list arrives, Automatic cannot resolve -> Gemini is the only usable target.
      expect(screen.getByText(/sent to gemini_text \(gemini-typed-model\)/)).toBeInTheDocument();
      expect(screen.queryByText(/sent to openai_text/)).toBeNull();

      // OpenAI's model list lands (as prepareSpeechOptimize fetches it at Start or on mount): hint updates to OpenAI.
      act(() => { rememberOptimizeModelIds('openai_text', ['gpt-4.1-mini']); });
      const expected = optimizeTargetFromStore({ signedIn: false, getToken: async () => null }, useProviderStore.getState().entries, useProviderStore.getState().models);
      expect(expected?.providerId).toBe('openai_text');
      expect(screen.getByText(new RegExp(`sent to openai_text \\(${expected!.model}\\)`))).toBeInTheDocument();
      expect(screen.queryByText(/sent to gemini_text/)).toBeNull();
    } finally {
      act(() => {
        forgetOptimizeModelIds();
        useLineUpStore.setState({ lineUp: null, stored: false });
        runsOn(prevUnstored);
      });
    }
  });

  it('warns when the recipient is a plain-http address off this computer, with no key too', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const prevUnstored = useLineUpStore.getState().unstoredProvider;
    const WARNING = /your conversation is sent as plain text/;
    const at = (baseUrl: string) => act(() => {
      useProviderStore.setState({
        entries: {
          ...useProviderStore.getState().entries,
          openai_compatible: {
            settings: { translationModel: { listed: '', typed: 'qwen' } },
            credentials: { baseUrl, apiKey: '' },
            pair: { source: 'en', target: 'ja' },
          } as never,
        },
      });
      useLineUpStore.setState({
        lineUp: { transcription: 'soniox', translation: 'openai_compatible', speech: 'soniox', summarisation: null },
        stored: true,
      });
    });
    try {
      at('http://192.168.1.10:11434/v1');
      expect(screen.getByText(/192\.168\.1\.10:11434\/v1\) \(qwen\)/)).toBeInTheDocument();
      expect(screen.getByText(WARNING)).toBeInTheDocument();
      at('http://localhost:11434/v1');
      expect(screen.getByText(/localhost:11434\/v1\) \(qwen\)/)).toBeInTheDocument();
      expect(screen.queryByText(WARNING)).toBeNull();
      at('https://192.168.1.10/v1');
      expect(screen.queryByText(WARNING)).toBeNull();
    } finally {
      act(() => {
        useLineUpStore.setState({ lineUp: null, stored: false });
        runsOn(prevUnstored);
      });
    }
  });

  it('names the same translation-priority recipient as Start when OpenAI and Gemini are both usable', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    const prevUnstored = useLineUpStore.getState().unstoredProvider;
    try {
      act(() => {
        useProviderStore.setState({
          entries: {
            ...useProviderStore.getState().entries,
            openai_text: {
              settings: { translationModel: { listed: '', typed: 'gpt-openai-pick' } },
              credentials: { apiKey: 'sk-openai' },
              pair: { source: 'en', target: 'ja' },
            } as never,
            gemini_text: {
              settings: { translationModel: { listed: '', typed: 'gemini-google-pick' } },
              credentials: { apiKey: 'gk-gemini' },
              pair: { source: 'en', target: 'ja' },
            } as never,
          },
        });
        useLineUpStore.setState({
          lineUp: { transcription: 'soniox', translation: 'gemini_text', speech: 'soniox', summarisation: null },
          stored: true,
        });
      });
      expect(screen.getByText(/sent to gemini_text \(gemini-google-pick\) to polish each sentence/)).toBeInTheDocument();
      expect(screen.queryByText(/sent to openai_text/)).toBeNull();

      // Switching the line-up's translation provider updates the disclosed recipient and model.
      act(() => {
        useLineUpStore.setState({
          lineUp: { transcription: 'soniox', translation: 'openai_text', speech: 'soniox', summarisation: null },
          stored: true,
        });
      });
      expect(screen.getByText(/sent to openai_text \(gpt-openai-pick\) to polish each sentence/)).toBeInTheDocument();
      expect(screen.queryByText(/sent to gemini_text/)).toBeNull();
    } finally {
      act(() => {
        useLineUpStore.setState({ lineUp: null, stored: false });
        runsOn(prevUnstored);
      });
    }
  });

  it('hides the text-model hint once a configured text model with a key and model is in the store', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    mount();
    expect(screen.getByText(/Choose or enter a text model in Accounts and keys/)).toBeInTheDocument();
    act(() => {
      useProviderStore.setState({
        entries: {
          ...useProviderStore.getState().entries,
          openai_text: {
            settings: { translationModel: { listed: 'gpt-4.1-mini', typed: '' } },
            credentials: { apiKey: 'sk-test' },
            pair: { source: 'en', target: 'ja' },
          } as never,
        },
      });
    });
    expect(screen.queryByText(/Choose or enter a text model in Accounts and keys/)).toBeNull();
    expect(screen.getByText(/gpt-4\.1-mini.*before you choose Send/)).toBeInTheDocument();
  });
});

describe('optimize recipient preparation cancellation', () => {
  it('passes an AbortSignal to prepareSpeechOptimize and aborts it on credential change or unmount', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeech: true });
    const view = mount();
    await act(async () => { await Promise.resolve(); });
    const signals = () => optimizePrepMock.prepare.mock.calls.map((c) => c[2]).filter((s): s is AbortSignal => s instanceof AbortSignal);
    expect(signals().length).toBeGreaterThanOrEqual(1);
    // Mount-time entry loads may supersede an earlier preparation; the latest signal is the active one.
    const activeBefore = signals()[signals().length - 1]!;
    expect(activeBefore.aborted).toBe(false);

    // Credential change updates providerEntries and re-runs the effect: active preparation's signal is aborted.
    act(() => {
      useProviderStore.setState((state) => ({
        entries: {
          ...state.entries,
          openai_text: { settings: { translationModel: { listed: '', typed: 'gpt-x' } }, credentials: { apiKey: '{{SECRET_6jmvq4ta}}' }, pair: { source: 'en', target: 'ja' } } as never,
        },
      }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(activeBefore.aborted).toBe(true);

    view.unmount();
    for (const sig of signals()) expect(sig.aborted).toBe(true);
  });
});
