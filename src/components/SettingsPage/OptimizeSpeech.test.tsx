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

const signIn = vi.hoisted(() => ({ signedIn: false, loaded: true }));
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: signIn.signedIn, loaded: signIn.loaded, getToken: async () => null }) }));

import useAudioStore from '../../stores/audioStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePresetStore } from '../../lib/presets/store';
import { useLineUpStore } from '../../stores/lineUpStore';
import { DEFAULT_OPTIMIZE_INSTRUCTION } from '../../lib/textModel/optimize';
import { forgetListedModels, rememberListedModels } from '../../lib/textModel/listedModels';
import { TEXT_MODEL_DEFAULTS } from '../../lib/textModel/unit';
import { presentProviders } from '../../providers/registry';
import { REALTIME_DEFAULTS } from '../../providers/openai/settings';
import { SONIOX_DEFAULTS } from '../../providers/soniox/settings';
import { OPTIMIZE_PROMPT_DEBOUNCE_MS, OptimizeSpeech } from './OptimizeSpeech';

const pick = (id: string, settings: unknown = SONIOX_DEFAULTS) => {
  runsOn(id);
  useProviderStore.setState({ entries: { [id]: { settings, credentials: {}, pair: { source: 'ja', target: 'en' } } } } as never);
};

beforeEach(() => {
  forgetListedModels();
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
const unfold = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const entry = (credentials: object, model = '') => ({ settings: { ...TEXT_MODEL_DEFAULTS, optimizeModel: { listed: '', typed: model } }, credentials, pair: { source: 'ja', target: 'en' } });
const set = (entries: object) => act(() => { useProviderStore.setState((s) => ({ entries: { ...s.entries, ...entries } }) as never); });
/** Soniox hears, `translation` translates, Edge speaks. */
const translatedBy = (translation: string) => {
  set(Object.fromEntries(['soniox', translation, 'edge'].map((id) => {
    const p = presentProviders().find((x) => x.id === id)!;
    return [id, { settings: p.settings.defaults, credentials: {}, pair: { source: 'ja', target: 'en' } }];
  })));
  act(() => { useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation, speech: 'edge', summarisation: null }, stored: true }); });
};

describe('OptimizeSpeech', () => {
  const ADD = 'Polish translation (optional)';
  const PROMPT = 'Optimization instructions';
  const originalLoad = useProviderStore.getState().load;

  beforeEach(async () => {
    useSettingsStore.setState({
      reviewSpeech: false, optimizeSpeechProvider: '', optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION,
    });
    useProviderStore.setState({ load: vi.fn(async () => {}) } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    useProviderStore.setState({ load: originalLoad } as never);
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeechProvider: '', optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION });
  });

  it('is one line that adds it while off; added, it is a card with the first service that has a key; removed, a line again', async () => {
    useSettingsStore.setState({ reviewSpeech: true });
    mount();
    set({ openai_text: entry({}), gemini_text: entry({ apiKey: 'gk' }, 'gemini-polish') });
    expect(screen.queryByRole('combobox')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: ADD })); });
    expect(useSettingsStore.getState().optimizeSpeechProvider).toBe('gemini_text');
    const select = screen.getByRole('combobox', { name: 'Polish' });
    expect(select).toHaveValue('gemini_text');
    expect(select).toHaveFocus();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove: Polish' })); });
    expect(useSettingsStore.getState().optimizeSpeechProvider).toBe('');
    expect(screen.getByRole('button', { name: ADD })).toHaveFocus();
    // The service's own model stays for the next time.
    expect((useProviderStore.getState().entries.gemini_text!.settings as typeof TEXT_MODEL_DEFAULTS).optimizeModel.typed).toBe('gemini-polish');
  });

  it('is not offered where a run never optimizes; added before, it is greyed with the reason and can only be removed', () => {
    useSettingsStore.setState({ reviewSpeech: true });
    mount();
    for (const [put, words] of [[() => act(() => pick('openai', REALTIME_DEFAULTS)), /translates and speaks in one step/], [() => { act(() => pick('soniox')); translatedBy('gemini_text'); }, /is a text model itself/]] as const) {
      act(() => { useSettingsStore.setState({ optimizeSpeechProvider: '' }); });
      put();
      expect(screen.queryByRole('button', { name: ADD })).toBeNull();
      act(() => { useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text' }); });
      expect(screen.getByText(words)).toBeInTheDocument();
      expect(screen.getByRole('combobox')).toBeDisabled();
      expect(screen.queryByRole('button', { name: PROMPT })).toBeNull();
      expect(screen.queryByText(/are sent to/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Remove: Polish' })).toBeEnabled();
    }
  });

  it('says the same with Review before speaking on or off: polish comes before speech, and speech starts a little later', () => {
    useSettingsStore.setState({ reviewSpeech: false, optimizeSpeechProvider: 'openai_text' });
    mount();
    set({ openai_text: entry({ apiKey: 'sk' }, 'gpt-polish') });
    expect(screen.queryByText(/Turn on Review before speaking/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
    const said = () => [
      screen.getByText(/to polish each sentence/).textContent,
      screen.getByText(/Polishing makes speech start a little later/).textContent,
      screen.getByText(/Captions, records and speech all use the polished translation/).textContent,
    ];
    const off = said();
    expect(screen.getByRole('combobox')).toBeEnabled();
    act(() => { useSettingsStore.setState({ reviewSpeech: true }); });
    expect(said()).toEqual(off);
    expect(screen.queryByText(/before you choose Send/)).toBeNull();
  });

  it('works the same where my translation is not spoken, and says nothing of a later start of speech', async () => {
    useSettingsStore.setState({ textOnly: true });
    mount();
    set({ openai_text: entry({ apiKey: 'sk' }, 'gpt-polish') });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: ADD })); });
    expect(screen.getByRole('combobox', { name: 'Polish' })).toBeEnabled();
    expect(screen.getByText(/are sent to openai_text \(gpt-polish\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Polishing makes speech start/)).toBeNull();
    expect(optimizePrepMock.prepare).toHaveBeenCalled();
  });

  it('is not offered where nothing of mine is translated; added before, it is greyed with the reason', () => {
    useAudioStore.setState({ mode: 'participant' });
    mount();
    expect(screen.queryByRole('button', { name: ADD })).toBeNull();
    act(() => { useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text' }); });
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.getByText(/Not in "Other" mode/)).toBeInTheDocument();
  });

  it('is locked during a session', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
    mount(true);
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove: Polish' })).toBeDisabled();
    unfold(PROMPT);
    expect(screen.getByRole('textbox', { name: PROMPT })).toBeDisabled();
  });

  it('folds the options and the instructions, and keeps who receives the text in sight', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
    mount();
    set({ openai_text: entry({ apiKey: 'sk' }, 'gpt-polish') });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/are sent to openai_text \(gpt-polish\)/)).toBeInTheDocument();
    unfold('openai_text options');
    fireEvent.change(screen.getByRole('textbox', { name: 'Or type a model name' }), { target: { value: 'gpt-other' } });
    const settings = useProviderStore.getState().entries.openai_text!.settings as typeof TEXT_MODEL_DEFAULTS;
    expect(settings.optimizeModel.typed).toBe('gpt-other');
    expect(settings.translationModel.typed).toBe('');
  });

  it('opens the options of a compatible service once chosen: its model has to be named', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
    mount();
    set({ openai_text: entry({ apiKey: 'sk' }, 'gpt-polish'), openai_compatible: entry({ baseUrl: '' }) });
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Polish' }), { target: { value: 'openai_compatible' } }); });
    expect(screen.getByRole('textbox', { name: 'Or type a model name' })).toBeInTheDocument();
    // The one chosen is not ready: said, and no other service takes its place.
    expect(screen.getByText(/Not ready yet/)).toBeInTheDocument();
    expect(screen.queryByText(/are sent to/)).toBeNull();
  });

  it('prefills the default instruction, accepts edits, restores default from the button or a cleared box, and hints when no text model is set', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
    mount();
    unfold(PROMPT);
    const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(screen.getByText(/Not ready yet, so translations are used as they are/)).toBeInTheDocument();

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
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
    const promptWrites = () => settingsWrites.setSetting.mock.calls.filter(([key]) => key === 'settings.common.optimizeSpeechPrompt');
    const view = mount();
    unfold(PROMPT);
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
    unfold(PROMPT);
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
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text', optimizeSpeechPrompt: 'Stored prompt' });
    settingsWrites.setSetting.mockClear();
    const view = mount();
    unfold(PROMPT);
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

  it('drops a draft that failed to save when another preset is switched to, and keeps it when one is only made', async () => {
    const settled = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
    const promptWrites = () => settingsWrites.setSetting.mock.calls.filter(([k]) => k === 'settings.common.optimizeSpeechPrompt').map(([, v]) => v);
    for (const switched of [true, false]) {
      useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text', optimizeSpeechPrompt: 'Prompt of A' });
      usePresetStore.setState({ current: 'a', busy: false });
      const view = mount();
      unfold(PROMPT);
      const box = screen.getByRole('textbox', { name: PROMPT }) as HTMLTextAreaElement;
      settingsWrites.setSetting.mockImplementationOnce(async () => ({ success: false }) as never);
      fireEvent.change(box, { target: { value: 'Draft of A' } });
      fireEvent.blur(box);
      await settled();
      expect(box.value).toBe('Draft of A');
      settingsWrites.setSetting.mockClear();
      act(() => { usePresetStore.setState({ busy: switched }); });
      act(() => { usePresetStore.setState({ current: 'b' }); });
      if (switched) act(() => { useSettingsStore.setState({ optimizeSpeechPrompt: 'Prompt of B' }); });
      act(() => { usePresetStore.setState({ busy: false }); });
      expect(box.value).toBe(switched ? 'Prompt of B' : 'Draft of A');
      view.unmount();
      await settled();
      expect(promptWrites()).toEqual(switched ? [] : ['Draft of A']);
    }
    usePresetStore.setState({ current: null });
  });

  it('accepts an external preset restoring the default after a local custom save settled', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text', optimizeSpeechPrompt: DEFAULT_OPTIMIZE_INSTRUCTION });
    mount();
    unfold(PROMPT);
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
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text', optimizeSpeechPrompt: 'Before blank' });
    mount();
    unfold(PROMPT);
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

  it('names the model once the list for this key arrives, as Start resolves it', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
    mount();
    set({ openai_text: entry({ apiKey: 'sk-new' }) });
    act(() => { rememberListedModels('openai', 'sk-old', ['gpt-old']); });
    expect(screen.getByText(/Not ready yet/)).toBeInTheDocument();
    act(() => { rememberListedModels('openai', 'sk-new', ['gpt-4.1-mini']); });
    expect(screen.getByText(/sent to openai_text \(gpt-4\.1-mini\)/)).toBeInTheDocument();
  });

  it('warns when the recipient is a plain-http address off this computer, with no key too', () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_compatible' });
    mount();
    const WARNING = /your conversation is sent as plain text/;
    set({ openai_compatible: entry({ baseUrl: 'http://192.168.1.10:11434/v1' }, 'qwen') });
    expect(screen.getByText(/192\.168\.1\.10:11434\/v1\) \(qwen\)/)).toBeInTheDocument();
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    set({ openai_compatible: entry({ baseUrl: 'http://localhost:11434/v1' }, 'qwen') });
    expect(screen.queryByText(WARNING)).toBeNull();
    set({ openai_compatible: entry({ baseUrl: 'https://192.168.1.10/v1' }, 'qwen') });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('is offered when this device runs every stage, and stays usable once added', async () => {
    useSettingsStore.setState({ reviewSpeech: true });
    mount();
    const p = presentProviders().find((x) => x.id === 'local_inference')!;
    set({ local_inference: { settings: p.settings.defaults, credentials: {}, pair: { source: 'ja', target: 'en' } }, openai_text: entry({ apiKey: 'sk' }, 'gpt-polish') });
    act(() => { useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: ADD })); });
    expect(screen.getByRole('combobox', { name: 'Polish' })).toBeEnabled();
    expect(screen.queryByText(/translates and speaks in one step/)).toBeNull();
    expect(screen.getByText(/are sent to/)).toBeInTheDocument();
  });

  it('says before it is added that the words leave this device, unless they go to an address on it', () => {
    useSettingsStore.setState({ reviewSpeech: true });
    mount();
    const LEAVES = /leave this computer/;
    expect(screen.queryByText(LEAVES)).toBeNull();
    translatedBy('local_inference');
    expect(screen.getByRole('button', { name: ADD })).toBeInTheDocument();
    expect(screen.getByText(LEAVES)).toBeInTheDocument();
    act(() => { useSettingsStore.setState({ optimizeSpeechProvider: 'openai_text' }); });
    expect(screen.getByText(LEAVES)).toBeInTheDocument();
    set({ openai_compatible: entry({ baseUrl: 'http://localhost:11434/v1' }, 'qwen') });
    act(() => { useSettingsStore.setState({ optimizeSpeechProvider: 'openai_compatible' }); });
    expect(screen.queryByText(LEAVES)).toBeNull();
  });
});

describe('optimize recipient preparation cancellation', () => {
  it('passes an AbortSignal to prepareSpeechOptimize and aborts it on credential change or unmount', async () => {
    useSettingsStore.setState({ reviewSpeech: true, optimizeSpeechProvider: 'openai_text' });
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

  it('offers Kizuna AI, first: it needs only a sign-in, says where the text goes and what pays, and has no options of its own', () => {
    useSettingsStore.setState({ optimizeSpeechProvider: 'kizunaai_openai' });
    signIn.signedIn = false;
    const { rerender } = mount();
    expect(screen.getByRole('combobox', { name: 'Polish' })).toHaveValue('kizunaai_openai');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Kizuna AI');
    expect(screen.getByText(/Sign in to have Kizuna AI polish translations/)).toBeInTheDocument();
    signIn.signedIn = true;
    rerender(<OptimizeSpeech locked={false} />);
    expect(screen.getByText(/through Kizuna AI’s server to OpenAI.*paid from your balance.*Cloudflare/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /options/ })).toBeNull();
    signIn.signedIn = false;
  });

  it('asks for no sign-in while the sign-in is still loading', () => {
    useSettingsStore.setState({ optimizeSpeechProvider: 'kizunaai_openai' });
    signIn.loaded = false;
    try {
      mount();
      expect(screen.getByText('Checking...')).toBeInTheDocument();
      expect(screen.queryByText(/Sign in to have Kizuna AI/)).toBeNull();
      expect(screen.getAllByRole('option')[0]).not.toHaveTextContent('needs a sign-in');
    } finally {
      signIn.loaded = true;
    }
  });

  it('says when the instructions are longer than Kizuna AI takes', () => {
    useSettingsStore.setState({ optimizeSpeechProvider: 'kizunaai_openai', optimizeSpeechPrompt: 'a'.repeat(2001) });
    mount();
    unfold('Optimization instructions');
    expect(screen.getByText(/up to 2000 characters/)).toBeInTheDocument();
  });
});
