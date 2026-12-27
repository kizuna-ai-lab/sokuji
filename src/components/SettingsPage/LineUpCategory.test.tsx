import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act, waitFor } from '@testing-library/react';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => env.electron, isExtension: () => !env.electron,
}));
const baseSelect = vi.hoisted(() => ({ rich: false }));
vi.mock('../../utils/supportsBaseSelect', () => ({ supportsBaseSelect: () => baseSelect.rich }));
const languagesProps = vi.hoisted(() => ({ last: null as null | { heading?: boolean; receive?: ReceiveChoices } }));
vi.mock('../providers/ProviderLanguages', () => ({ ProviderLanguages: (props: { heading?: boolean }) => { languagesProps.last = props; return <div id="languages-section" data-heading={String(props.heading)} />; } }));
vi.mock('../Settings/sections/SpeechSection', () => ({ SpeechSection: () => <div id="turn-detection-section" /> }));
vi.mock('./LocalVoices', () => ({ LocalVoices: () => <div id="local-voices-section" /> }));
const engineProps = vi.hoisted(() => [] as Array<{ initialSlot?: unknown; onInitialSlotConsumed?: () => void }>);
vi.mock('../providers/ProviderOwnSettings', async () => {
  // The provider's settings say which stage they are drawn for, so a test can tell whose options a fold holds.
  const { useSettingsStage } = await import('../providers/stageParts');
  return {
    ProviderEngine: (props: { initialSlot?: unknown; onInitialSlotConsumed?: () => void; providerId?: string }) => { engineProps.push(props); return <div id="model-management-section" data-provider={props.providerId ?? ''}><div id="model-tts-section" /></div>; },
    // Also whose settings they are, and the stages that provider serves: what its parts are cut by. Edge's own
    // settings hold its voices, under the anchor the `edge-voices` target scrolls to.
    ProviderOwnSettings: ({ providerId }: { providerId?: string }) => (
      <div id="provider-own-settings" data-provider={providerId ?? ''} data-stage={useSettingsStage()?.stage ?? ''} data-served={(useSettingsStage()?.served ?? []).join(',')}>
        {providerId === 'edge' && <div id="edge-voices-section" />}
      </div>
    ),
    ProviderTurnDetectionControls: () => <div id="turn-detection-tuning-section" />,
  };
});
// Every released provider offered, and signed in: the list shows what a signed-in user of a release sees. The extension
// offers no native engine.
const noHosted = vi.hoisted(() => ({ value: false }));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED.filter((p) => (!noHosted.value || p.kind !== 'managed') && (env.electron || p.id !== 'local_native')) };
});
const authState = vi.hoisted(() => ({ signedIn: true }));
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: authState.signedIn, getToken: async () => null }) }));
// The notes' prices per hour, as the backend's pricing table would give them (null: not known).
const notesPricing = vi.hoisted(() => ({ value: null as null | { liveUsdPerHour: number; afterSessionUsdPerHour: number } }));
vi.mock('../../lib/notes/notesPricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/notes/notesPricing')>()),
  useNotesPricing: () => notesPricing.value,
}));
// A refusal the stores of these tests do not reach, when a test sets one; else the stores' own answer.
const forcedRefusal = vi.hoisted(() => ({ value: null as null | { code: string; message: string; params: Record<string, string>; stage: string } }));
vi.mock('../../lib/session/useLineUpNotice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/session/useLineUpNotice')>();
  return { useLineUpNotice: () => { const own = actual.useLineUpNotice(); return forcedRefusal.value ?? own; } };
});
// The next save of the line-up waits for this promise, when a test sets one: a choice still being saved.
const lineUpSave = vi.hoisted(() => ({ held: null as null | Promise<void> }));
vi.mock('../../services/persistSetting', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/persistSetting')>();
  return {
    ...actual,
    persistSetting: async (...args: Parameters<typeof actual.persistSetting>) => {
      const held = args[0] === 'settings.lineup' ? lineUpSave.held : null;
      if (held) { lineUpSave.held = null; await held; }
      return actual.persistSetting(...args);
    },
  };
});
// A catalog in which Kizuna AI's Soniox voice is not offered alone, when a test asks for it: no released option
// makes speech follow a choice or is held back for its voice any more, and the page keeps both for a voice that
// reads only its own translation. The page's candidate check and the store's choice both build theirs here.
const voiceNotAlone = vi.hoisted(() => ({ on: false }));
// A catalog in which own-key Soniox's text takes no other voice, when a test asks for it: no released choice is held
// back for how the line-up is put together any more (a voice that reads only its own translation brings its text side,
// and the other managed provider moves away), and the page keeps the mechanism for one that would be.
const voiceNotTaken = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/plan/choice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/plan/choice')>();
  const { allCaps } = await import('../../lib/lineup/catalog');
  const choiceInput: typeof actual.choiceInput = (providers, entries) => {
    const input = actual.choiceInput(providers, entries);
    const tweak = (c: ReturnType<typeof allCaps>[number]) => (voiceNotAlone.on && c.id === 'kizunaai_soniox' ? { ...c, voiceAlone: false }
      : voiceNotTaken.on && c.id === 'soniox' ? { ...c, takesVoice: false } : c);
    return voiceNotAlone.on || voiceNotTaken.on ? { ...input, catalog: allCaps().map(tweak) } : input;
  };
  return { ...actual, choiceInput };
});
// The Notes card's own check (text models, part C), answered here and never sent anywhere: the providers it was asked
// for (outside a session), and the answer a test gives. Its own rules are notesReadiness.test.tsx's.
const notesCheck = vi.hoisted(() => ({ asked: [] as string[], answer: {} as Record<string, unknown> }));
vi.mock('./notesReadiness', () => ({
  useNotesReadiness: (p: { id: string } | undefined, _auth: unknown, locked: boolean) => {
    if (p && !locked && !notesCheck.asked.includes(p.id)) notesCheck.asked.push(p.id);
    return (p ? notesCheck.answer[p.id] : undefined) ?? { state: 'unknown' };
  },
}));
// A text model's list of models, for the notes' options: answered here, never asked of a service.
vi.mock('../../lib/textModel/modelList', () => ({ textModelList: async () => ({ ok: true, ids: ['gpt-5-mini', 'gpt-6-luna'] }) }));
const tracked = vi.hoisted(() => [] as Array<[string, unknown]>);
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: (name: string, props: unknown) => tracked.push([name, props]) }) }));

import { LineUpCategory, stageInSentence } from './LineUpCategory';
import { SessionSentence } from './SessionSentence';
import type { ReceiveChoices } from '../providers/LanguagePairSection';
import { useWordList } from '../../lib/words/list';
import { RELEASED } from '../../providers/registry';
import { TEXT_MODEL_DEFAULTS } from '../../lib/textModel/unit';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import useSettingsStore from '../../stores/settingsStore';
import useAudioStore from '../../stores/audioStore';
import { useRoutingStore } from '../../stores/routingStore';
import { useModelStore } from '../../stores/modelStore';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { providerTarget } from './accountRows';
import { FOOTER_VALUE } from '../providers/ProviderOption';

const soniox = { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null };
/** What the composer answers for a voice that is not offered alone: no released line-up is refused so. */
const NOT_ALONE = { code: 'lineup_voice_not_alone', message: '', params: { stage: 'speech', provider: 'kizunaai_soniox', vendor: 'Soniox' }, stage: 'speech' };
/** The sentence above the tabs and the Line-up tab: the speech stage reads the sentence's choices. */
const Page = ({ locked }: { locked: boolean }) => <><SessionSentence locked={locked} /><LineUpCategory locked={locked} /></>;
const optionTexts = (name: string) => within(screen.getByRole('combobox', { name })).getAllByRole('option').map((o) => o.textContent ?? '');

beforeEach(() => {
  notesCheck.asked = [];
  notesCheck.answer = {};
  languagesProps.last = null;
  env.electron = true;
  authState.signedIn = true;
  notesPricing.value = null;
  noHosted.value = false;
  tracked.length = 0;
  forcedRefusal.value = null;
  voiceNotAlone.on = false;
  voiceNotTaken.on = false;
  lineUpSave.held = null;
  runsOn('soniox');
  useProviderStore.setState({ entries: {}, readiness: {} });
  useLineUpStore.setState({ lineUp: soniox, stored: true, locked: false });
  useSettingsStore.setState({ settingsNavigationTarget: null, textOnly: false });
  useAudioStore.setState({ mode: 'speaker' });
  useRoutingStore.setState({ participantSpeech: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

// Owner, 2026-11-18 (design 1): the page opens with the translation mode, and a speech stage nothing will be read
// aloud by this time says so instead of offering its models.
describe('the translation mode and the speech stage', () => {
  const local = { transcription: 'local_inference', translation: 'bing', speech: 'local_inference', summarisation: null };
  const speechCard = () => screen.getByRole('combobox', { name: 'Speech' }).closest('.lineup-stage') as HTMLElement;

  it("says speech is not used this time when nothing is read aloud: the Other mode, Translation I hear off", () => {
    useAudioStore.setState({ mode: 'participant' });
    useRoutingStore.setState({ participantSpeech: false });
    runsOn('local_inference');
    useLineUpStore.setState({ lineUp: local, stored: true });
    render(<LineUpCategory locked={false} />);
    const card = speechCard();
    expect(within(card).getByText('Not used this time')).toBeTruthy();
    expect(within(card).queryByText(/options$/)).toBeNull();
    expect(within(card).queryByText('Needs a model')).toBeNull();
    // The choice stays, to be used again once something is read aloud.
    expect((within(card).getByRole('combobox', { name: 'Speech' }) as HTMLSelectElement).value).toBe('local_inference');
  });

  it('keeps speech in use, with its options, while my translation is read to the other side', () => {
    useAudioStore.setState({ mode: 'speaker' });
    useSettingsStore.setState({ textOnly: false });
    runsOn('local_inference');
    useLineUpStore.setState({ lineUp: local, stored: true });
    render(<LineUpCategory locked={false} />);
    const card = speechCard();
    expect(within(card).queryByText('Not used this time')).toBeNull();
    expect(within(card).getByText(/options$/)).toBeTruthy();
  });

  it("says speech is not used this time in the Me mode when the other side reads", () => {
    useAudioStore.setState({ mode: 'speaker' });
    useSettingsStore.setState({ textOnly: true });
    runsOn('gemini');
    useLineUpStore.setState({ lineUp: { transcription: 'gemini', translation: 'gemini', speech: 'gemini', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    // One card for the three stages of one connection: only its speech part is not used, the others keep their state.
    expect(screen.getAllByText('Not used this time')).toHaveLength(1);
    const parts = [...document.querySelectorAll('.lineup-stage__part')].map((p) => p.querySelector('.lineup-stage__state')?.textContent);
    expect(parts).toHaveLength(3);
    expect(parts.filter((text) => text !== 'Not used this time')).toHaveLength(2);
    // Review (PR #784): until the sentence's provider has loaded there is no sentence above to point to.
    expect(screen.queryByText('To have it read aloud, choose “hear” in the sentence above.')).toBeNull();
    act(() => useProviderStore.setState({ entries: { gemini: { settings: {}, credentials: {}, pair: { source: 'en', target: 'ja' } } } as never }));
    // Gemini leaves speaking to the switch: the reason is the switch, so the note says how to hear.
    expect(screen.getByText('To have it read aloud, choose “hear” in the sentence above.')).toBeTruthy();
  });

  it("the sentence's words are the audio page's switches: reading turns Translation the other side hears off", async () => {
    useAudioStore.setState({ mode: 'speaker' });
    render(<Page locked={false} />);
    const { theirs } = languagesProps.last!.receive!;
    expect(theirs).toMatchObject({ hears: true, blocked: null });
    await act(async () => { theirs!.onChange(false); });
    expect(useSettingsStore.getState().textOnly).toBe(true);
  });

  it('a word that cannot change during a session says why, and the idle speech stage then says no way to hear', () => {
    useAudioStore.setState({ mode: 'participant' });
    render(<Page locked />);
    expect(languagesProps.last!.receive!.mine!.blocked).toBe('Fixed for this session; stop it to change.');
    expect(screen.getByText('Not used this time')).toBeTruthy();
    expect(screen.queryByText('To have it read aloud, choose “hear” in the sentence above.')).toBeNull();
    cleanup();
    useAudioStore.setState({ mode: 'both' });
    render(<Page locked />);
    expect(languagesProps.last!.receive!.theirs!.blocked).toBe('Fixed for this session; stop it to change.');
  });

  it('Both: speech is used while either running leg is read aloud', () => {
    useAudioStore.setState({ mode: 'both' });
    useSettingsStore.setState({ textOnly: true });
    render(<Page locked={false} />);
    expect(screen.getByText('Not used this time')).toBeTruthy();
    cleanup();
    useSettingsStore.setState({ textOnly: false });
    render(<Page locked={false} />);
    expect(screen.queryByText('Not used this time')).toBeNull();
    cleanup();
    // Only the other side's leg read aloud (to me): still in use.
    useSettingsStore.setState({ textOnly: true });
    useRoutingStore.setState({ participantSpeech: true });
    render(<Page locked={false} />);
    expect(languagesProps.last!.receive!.mine!.hears).toBe(true);
    expect(screen.queryByText('Not used this time')).toBeNull();
    cleanup();
    // Both legs read aloud.
    useSettingsStore.setState({ textOnly: false });
    render(<Page locked={false} />);
    expect(screen.queryByText('Not used this time')).toBeNull();
  });

  it("each side's audio-settings link opens that side's switch", () => {
    useAudioStore.setState({ mode: 'both' });
    render(<Page locked={false} />);
    act(() => { languagesProps.last!.receive!.onOpenAudio!('theirs'); });
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('speech-other-hears');
    act(() => { languagesProps.last!.receive!.onOpenAudio!('mine'); });
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('speech-i-hear');
  });
});

describe('languages and line-up', () => {
  it('lists the providers that can serve each stage, each once, the hosted ones apart', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    const translation = optionTexts('Translation');
    // A service with no key is not offered (owner, 2026-12-08): Soniox and OpenAI Realtime are chosen on no stage here.
    expect(translation).toEqual(expect.arrayContaining(['KizunaAI (Soniox)', 'KizunaAI (Qwen)', 'This device (WASM/WebGPU) (No longer updated)', 'Bing']));
    expect(translation.filter((t) => t.startsWith('KizunaAI (Soniox)'))).toHaveLength(1);
    expect(translation.some((t) => t.startsWith('Soniox') || t.startsWith('OpenAI Realtime'))).toBe(false);
    const speech = optionTexts('Speech');
    expect(speech).toContain('Edge');
    expect(speech).not.toContain('Bing');
    // Bing and Edge are listed once each, right after the engines on this device (#578 ruling 1), as before they were
    // providers of their own; the native engine first, the WASM/WebGPU one no longer being updated (owner, 2026-12-09).
    expect(translation.filter((t) => t === 'Bing')).toHaveLength(1);
    expect(speech.filter((t) => t === 'Edge')).toHaveLength(1);
    expect(translation.slice(translation.indexOf('This device (Native)'), translation.indexOf('This device (Native)') + 3)).toEqual(['This device (Native)', 'This device (WASM/WebGPU) (No longer updated)', 'Bing']);
    expect(speech.slice(speech.indexOf('This device (Native)'), speech.indexOf('This device (Native)') + 3)).toEqual(['This device (Native)', 'This device (WASM/WebGPU) (No longer updated)', 'Edge']);
  });

  // Owner, 2026-12-09: where the native engine is offered, the WASM/WebGPU engine is no longer updated; its option
  // says so and stays a choice on every stage, the chosen one included. The extension, with no native engine, keeps
  // it as it was.
  it('tags the WASM/WebGPU engine "No longer updated" on the desktop, still a choice; the extension keeps it untagged', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    const { unmount } = render(<LineUpCategory locked={false} />);
    for (const stage of ['Transcription', 'Translation', 'Speech']) {
      const options = within(screen.getByRole('combobox', { name: stage })).getAllByRole('option') as HTMLOptionElement[];
      const wasm = options.find((o) => o.value === 'local_inference')!;
      expect(wasm.textContent, stage).toBe('This device (WASM/WebGPU) (No longer updated)');
      expect(wasm.disabled, stage).toBe(false);
      expect(options.find((o) => o.value === 'local_native')?.textContent, stage).toBe('This device (Native)');
    }
    unmount();
    env.electron = false;
    render(<LineUpCategory locked={false} />);
    const options = within(screen.getByRole('combobox', { name: 'Transcription' })).getAllByRole('option') as HTMLOptionElement[];
    expect(options.find((o) => o.value === 'local_inference')?.textContent).toBe('This device');
    expect(options.some((o) => o.value === 'local_native')).toBe(false);
  });

  // Owner, 2026-12-08: a list offers what can be used. KizunaAI always, first; the current choice; the services that need
  // nothing; an own-key service once its key is there, a compatible one once it has an address. The rest is said in a last line.
  describe('what the lists offer', () => {
    const MORE = 'Other services appear here once set up in Accounts and keys.';
    const here = { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null };
    const options = (name: string) => within(screen.getByRole('combobox', { name })).getAllByRole('option') as HTMLOptionElement[];
    const option = (name: string, id: string) => options(name).find((o) => o.value === id);
    const keyed = (id: string) => {
      const p = RELEASED.find((x) => x.id === id)!;
      const credentials: Record<string, string> = {};
      if (p.kind === 'own-key') for (const f of p.credentials.fields(p.settings.defaults as never)) credentials[f.key] = f.key === 'baseUrl' ? 'http://localhost:11434/v1' : 'k';
      return { settings: p.settings.defaults, credentials, pair: { source: 'en', target: 'ja' } };
    };
    const everyKeyed = () => useProviderStore.setState({
      entries: Object.fromEntries(RELEASED.filter((p) => p.kind === 'own-key').map((p) => [p.id, keyed(p.id)])) as never,
    });

    it('lists KizunaAI first on every stage, signed out too, with its one-stop note', () => {
      baseSelect.rich = true;
      try {
        authState.signedIn = false;
        useLineUpStore.setState({ lineUp: here, stored: true });
        render(<LineUpCategory locked={false} />);
        for (const name of ['Transcription', 'Translation', 'Speech']) {
          const first = options(name)[0];
          expect([name, first.textContent]).toEqual([name, expect.stringMatching(/KizunaAI/)]);
          expect(first.textContent).toMatch(/One-stop · no key/);
        }
      } finally {
        baseSelect.rich = false;
      }
    });

    it('keeps a current choice whose key was removed, with its note', () => {
      render(<LineUpCategory locked={false} />);
      expect(option('Transcription and translation', 'soniox')).toHaveTextContent(/needs a key/);
    });

    it('keeps a provider chosen on another stage on this stage too', () => {
      useLineUpStore.setState({ lineUp: { ...here, transcription: 'soniox' }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(option('Translation', 'soniox')).toHaveTextContent(/needs a key/);
      expect(option('Speech', 'soniox')).toBeDefined();
    });

    it('ends a list that left something out with where the rest come from, not selectable', () => {
      useLineUpStore.setState({ lineUp: here, stored: true });
      render(<LineUpCategory locked={false} />);
      for (const name of ['Transcription', 'Translation', 'Speech']) {
        const all = options(name);
        const last = all[all.length - 1];
        expect([name, last.textContent, last.disabled]).toEqual([name, MORE, true]);
        expect(last.value).toBe(FOOTER_VALUE);
      }
    });

    it('ends a list the same way where the select draws rich options: plain text, not selectable, not a card', () => {
      baseSelect.rich = true;
      try {
        useLineUpStore.setState({ lineUp: here, stored: true });
        render(<LineUpCategory locked={false} />);
        for (const name of ['Transcription', 'Translation', 'Speech']) {
          const all = options(name);
          const last = all[all.length - 1];
          expect([name, last.textContent, last.disabled, last.value]).toEqual([name, MORE, true, FOOTER_VALUE]);
          expect(last.classList.contains('provider-select__more')).toBe(true);
          expect(last.querySelector('.provider-select__text')).toBeNull();
          // Only the last one is the line: every other option is a card.
          expect(all.slice(0, -1).every((o) => o.querySelector('.provider-select__text') !== null)).toBe(true);
        }
      } finally {
        baseSelect.rich = false;
      }
    });

    it('has no such line when nothing was left out', () => {
      everyKeyed();
      useLineUpStore.setState({ lineUp: here, stored: true });
      render(<LineUpCategory locked={false} />);
      for (const name of ['Transcription', 'Translation', 'Speech']) expect(options(name).some((o) => o.textContent === MORE)).toBe(false);
    });

    it('never offers a keyed provider and then withdraws it while entries load', () => {
      const load = useProviderStore.getState().load;
      useProviderStore.setState({ load: async () => {} });
      try {
        useLineUpStore.setState({ lineUp: here, stored: true });
        const seen: boolean[] = [];
        render(<LineUpCategory locked={false} />);
        seen.push(Boolean(option('Translation', 'gemini_text')));
        expect(seen).toEqual([false]);
        act(() => { useProviderStore.setState({ entries: { gemini_text: keyed('gemini_text') } as never }); });
        seen.push(Boolean(option('Translation', 'gemini_text')));
        expect(seen).toEqual([false, true]);
      } finally {
        useProviderStore.setState({ load });
      }
    });

    it('offers This device, This device (Native), Bing and Edge with no key', () => {
      useLineUpStore.setState({ lineUp: here, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(optionTexts('Translation')).toEqual(expect.arrayContaining(['This device (WASM/WebGPU) (No longer updated)', 'This device (Native)', 'Bing']));
      expect(optionTexts('Speech')).toEqual(expect.arrayContaining(['This device (WASM/WebGPU) (No longer updated)', 'This device (Native)', 'Edge']));
    });
  });

  describe("a text model for the translation (text models, part B)", () => {
    const textLineUp = { transcription: 'soniox', translation: 'openai_text', speech: 'soniox', summarisation: null };
    const entry = (id: string, credentials: Record<string, string>) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair: { source: 'en', target: 'ja' } });
    const translationCard = () => screen.getByRole('combobox', { name: 'Translation' }).closest('.lineup-stage') as HTMLElement;

    // Owner, 2026-12-08: a text model with no key, and a compatible service with no address, are not offered.
    it('the Translation list offers a text model once it can be used: one with no key, or no address, is left out', () => {
      useLineUpStore.setState({ lineUp: soniox, stored: true });
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_text: entry('openai_text', { apiKey: 'test-key-0000' }), gemini_text: entry('gemini_text', { apiKey: '' }), openai_compatible: entry('openai_compatible', { baseUrl: '', apiKey: '' }) } as never });
      render(<LineUpCategory locked={false} />);
      const translation = optionTexts('Translation');
      expect(translation).toContain('OpenAI Text Model');
      expect(translation.some((t) => t.startsWith('Gemini Text Model') || t.startsWith('OpenAI-Compatible Service'))).toBe(false);
      const choice = (id: string) => (within(screen.getByRole('combobox', { name: 'Translation' })).getAllByRole('option') as HTMLOptionElement[]).find((o) => o.value === id)!;
      expect(choice('openai_text').disabled).toBe(false);
      // Only for translation: never offered to transcribe or to speak.
      for (const name of ['OpenAI Text Model', 'Gemini Text Model', 'OpenAI-Compatible Service']) {
        expect(optionTexts('Transcription and translation').some((t) => t.startsWith(name))).toBe(false);
        expect(optionTexts('Speech').some((t) => t.startsWith(name))).toBe(false);
      }
    });

    it('chosen under Soniox, it keeps Soniox transcribing and its voice; the card is its own, with its options', async () => {
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_text: entry('openai_text', { apiKey: 'test-key-0000' }) } as never });
      render(<LineUpCategory locked={false} />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Translation' }), { target: { value: 'openai_text' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      expect(useLineUpStore.getState().lineUp).toMatchObject(textLineUp);
      expect(tracked).toContainEqual(['lineup_changed', { stage: 'translation', from: 'soniox', to: 'openai_text', moved: [], during_session: false }]);
      fireEvent.click(within(translationCard()).getByRole('button', { name: 'OpenAI Text Model options' }));
      expect(translationCard().querySelector('#provider-own-settings')).toHaveAttribute('data-provider', 'openai_text');
      expect(translationCard().querySelector('#provider-own-settings')).toHaveAttribute('data-stage', 'translation');
    });

    it("the card's state: a key missing leads to its row; a key refused, to its row; another refusal of the check is said in the check's words", () => {
      useLineUpStore.setState({ lineUp: textLineUp, stored: true });
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_text: entry('openai_text', { apiKey: '' }) } as never });
      const first = render(<LineUpCategory locked={false} />);
      const state = () => translationCard().querySelector('.lineup-stage__state') as HTMLElement;
      expect(state()).toHaveTextContent('Needs a key');
      fireEvent.click(state());
      expect(useSettingsStore.getState().settingsNavigationTarget).toBe(providerTarget('openai_text'));
      first.unmount();
      useProviderStore.setState({
        entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_text: entry('openai_text', { apiKey: 'test-key-0000' }) } as never,
        readiness: { openai_text: { state: 'not-ready', code: 'auth', reason: 'Incorrect API key provided.', params: { provider: 'openai_text' } } },
      });
      const second = render(<LineUpCategory locked={false} />);
      expect(state()).toHaveTextContent('Key not accepted');
      second.unmount();
      useProviderStore.setState({ readiness: { openai_text: { state: 'not-ready', code: 'refused', reason: "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model." } } });
      const third = render(<LineUpCategory locked={false} />);
      expect(state()).toHaveTextContent('Not ready');
      expect(within(translationCard()).getByRole('status')).toHaveTextContent("The provider rejected the request: Unsupported value: 'reasoning_effort' does not support 'minimal' with this model.");
      third.unmount();
      // The service out of reach: the check threw, which the store keeps with no code. The key is not verified, and
      // leads to its row; nothing is said as the service's refusal.
      useProviderStore.setState({ readiness: { openai_text: { state: 'not-ready', reason: 'The service could not be reached: Failed to fetch' } } });
      render(<LineUpCategory locked={false} />);
      expect(state()).toHaveTextContent('Key not verified');
      expect(within(translationCard()).queryByRole('status')).toBeNull();
    });

    it('a compatible service never set up, with nothing stored for it, needs an address, not a key', () => {
      useLineUpStore.setState({ lineUp: { ...textLineUp, translation: 'openai_compatible' }, stored: true });
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }) } as never });
      render(<LineUpCategory locked={false} />);
      expect(translationCard().querySelector('.lineup-stage__state')).toHaveTextContent('Needs an address');
    });

    it('a compatible service with no address says so, and leads to where it is entered; a model not chosen is said on the card', () => {
      useLineUpStore.setState({ lineUp: { ...textLineUp, translation: 'openai_compatible' }, stored: true });
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_compatible: entry('openai_compatible', { baseUrl: '', apiKey: '' }) } as never });
      const first = render(<LineUpCategory locked={false} />);
      const state = () => translationCard().querySelector('.lineup-stage__state') as HTMLElement;
      expect(state()).toHaveTextContent('Needs an address');
      fireEvent.click(state());
      expect(useSettingsStore.getState().settingsNavigationTarget).toBe(providerTarget('openai_compatible'));
      first.unmount();
      useProviderStore.setState({
        entries: { soniox: entry('soniox', { apiKey: 'k' }), openai_compatible: entry('openai_compatible', { baseUrl: 'http://localhost:11434/v1', apiKey: '' }) } as never,
        readiness: { openai_compatible: { state: 'not-ready', code: 'text_model_unset', reason: 'No model is chosen.' } },
      });
      render(<LineUpCategory locked={false} />);
      expect(state()).toHaveTextContent('Not ready');
      expect(within(translationCard()).getByRole('status')).toHaveTextContent('Choose a model for the translation, or type its name, in “Session and audio”.');
    });
  });

  it('a choice goes through the line-up store and moves no other stage', async () => {
    render(<LineUpCategory locked={false} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Speech' }), { target: { value: 'edge' } });
    await waitFor(() => expect(tracked).toHaveLength(1));
    expect(useLineUpStore.getState().lineUp).toMatchObject({ transcription: 'soniox', translation: 'soniox', speech: 'edge' });
    expect(tracked).toContainEqual(['lineup_changed', { stage: 'speech', from: 'soniox', to: 'edge', moved: [], during_session: false }]);
    expect(screen.queryByText(/moved/)).toBeNull();
    expect(document.querySelector('.lineup-stage__moved')).toBeNull();
  });

  it('a provider that holds two stages jointly takes both, and the joint line says so; the voice stays', async () => {
    render(<LineUpCategory locked={false} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'kizunaai_soniox' } });
    await waitFor(() => expect(tracked).toHaveLength(1));
    expect(useLineUpStore.getState().lineUp).toMatchObject({ transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'soniox' });
    expect(screen.getAllByText(/over one connection/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/moved/)).toBeNull();
  });

  describe('a line-up that cannot run says why on the card of the stage it is about', () => {
    const pair = { source: 'en', target: 'ja' };
    const load = (target = 'ja') => {
      const entry = (id: string, credentials: Record<string, string> = {}) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair: { ...pair, target } });
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), kizunaai_soniox: entry('kizunaai_soniox'), local_inference: entry('local_inference'), bing: entry('bing'), edge: entry('edge'), gemini: entry('gemini', { apiKey: 'k' }) } as never });
    };
    const cardOf = (name: string) => screen.getByRole('combobox', { name }).closest('.lineup-stage') as HTMLElement;

    it("Kizuna AI's Soniox voice under own-key Soniox text runs: nothing is said on either card", () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(screen.getByRole('combobox', { name: 'Speech' })).toHaveValue('kizunaai_soniox');
      expect(screen.getByRole('combobox', { name: 'Transcription and translation' })).toHaveValue('soniox');
      expect(screen.queryByRole('status')).toBeNull();
    });

    it("a voice that is not offered alone, under another service's text: on the speech card, in the start gate's words", () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      forcedRefusal.value = NOT_ALONE;
      render(<LineUpCategory locked={false} />);
      const status = within(cardOf('Speech')).getByRole('status');
      expect(status).toHaveTextContent('Use KizunaAI (Soniox) for transcription and translation, or choose another speech service.');
      expect(status).toHaveClass('lineup-stage__refusal');
      expect(within(cardOf('Transcription and translation')).queryByRole('status')).toBeNull();
    });

    it("another service for the text can be chosen from Kizuna AI's Soniox on every stage, and Kizuna AI's voice stays: nothing is said to have switched", async () => {
      load();
      const everyStage = { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null };
      useLineUpStore.setState({ lineUp: everyStage, stored: true });
      render(<LineUpCategory locked={false} />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'soniox' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      // Own-key Soniox for the text, read by Kizuna AI's Soniox voice: only the stage that goes with the choice moved.
      expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, speech: 'kizunaai_soniox' });
      expect(tracked).toContainEqual(['lineup_changed', { stage: 'transcription', from: 'kizunaai_soniox', to: 'soniox', moved: ['translation'], during_session: false }]);
      expect(screen.getByRole('combobox', { name: 'Speech' })).toHaveValue('kizunaai_soniox');
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole('status')).toBeNull();
      // This device for the text: the same.
      fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'local_inference' } });
      await waitFor(() => expect(tracked).toHaveLength(2));
      expect(useLineUpStore.getState().lineUp).toEqual({ transcription: 'local_inference', translation: 'bing', speech: 'kizunaai_soniox', summarisation: null });
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText(/Speech switched to/)).toBeNull();
    });

    it("a voice that is not offered alone follows another service chosen for the text, and the speech card says so until the next choice", async () => {
      voiceNotAlone.on = true;
      load();
      useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(screen.queryByRole('status')).toBeNull();
      const text = screen.getByRole('combobox', { name: 'Transcription and translation' });
      const option = within(text).getAllByRole('option').find((o) => (o as HTMLOptionElement).value === 'soniox') as HTMLOptionElement;
      expect(option.disabled).toBe(false);
      expect(option).toHaveTextContent(/^Soniox$/);
      fireEvent.change(text, { target: { value: 'soniox' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      expect(useLineUpStore.getState().lineUp).toEqual(soniox);
      // The voice that followed is one of the stages that moved.
      expect(tracked).toContainEqual(['lineup_changed', { stage: 'transcription', from: 'kizunaai_soniox', to: 'soniox', moved: ['translation', 'speech'], during_session: false }]);
      const status = await within(cardOf('Speech')).findByRole('status');
      expect(status).toHaveTextContent('Speech switched to Soniox. The previous speech service only supports its own translations.');
      // News, not a refusal and not a standing rule: the joint line's shape in the secondary text colour.
      expect(status).toHaveClass('lineup-stage__joint', 'lineup-stage__joint--news');
      expect(screen.getAllByRole('status')).toHaveLength(1);
      // The next choice, which makes nothing follow, takes the line away.
      fireEvent.change(screen.getByRole('combobox', { name: 'Speech' }), { target: { value: 'edge' } });
      await waitFor(() => expect(tracked).toHaveLength(2));
      await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    });

    describe('the line that says speech followed belongs to the line-up it was said about', () => {
      const everyStage = { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null };
      const follow = async () => {
        voiceNotAlone.on = true;
        load();
        useLineUpStore.setState({ lineUp: everyStage, stored: true });
        render(<LineUpCategory locked={false} />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'soniox' } });
        expect(await within(cardOf('Speech')).findByRole('status')).toHaveTextContent('Speech switched to Soniox.');
      };

      it('a line-up replaced from outside takes the line away', async () => {
        await follow();
        // The same line-up stored again (another window's copy) is still the one the choice made.
        act(() => useLineUpStore.setState({ lineUp: { ...soniox } }));
        expect(within(cardOf('Speech')).getByRole('status')).toHaveTextContent('Speech switched to Soniox.');
        act(() => useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' } }));
        expect(screen.queryByText(/Speech switched to/)).toBeNull();
        // Back by another way: the line was about the choice, and is not said again.
        act(() => useLineUpStore.setState({ lineUp: soniox }));
        expect(screen.queryByText(/Speech switched to/)).toBeNull();
      });

      it('a choice that is refused takes the line away', async () => {
        await follow();
        // A session holds the line-up: the store refuses the choice.
        act(() => useLineUpStore.setState({ locked: true }));
        const before = tracked.length;
        fireEvent.change(screen.getByRole('combobox', { name: 'Speech' }), { target: { value: 'edge' } });
        await waitFor(() => expect(screen.queryByText(/Speech switched to/)).toBeNull());
        expect(useLineUpStore.getState().lineUp).toEqual(soniox);
        expect(tracked).toHaveLength(before);
      });

      it('a choice for the notes takes the line away', async () => {
        await follow();
        const openai = { settings: RELEASED.find((p) => p.id === 'openai')!.settings.defaults, credentials: { apiKey: 'k' }, pair };
        act(() => useProviderStore.setState((s) => ({ entries: { ...s.entries, openai } as never })));
        expect(within(cardOf('Speech')).getByRole('status')).toHaveTextContent('Speech switched to Soniox.');
        fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: 'openai' } });
        await waitFor(() => expect(screen.queryByText(/Speech switched to/)).toBeNull());
      });

      describe('while the choice that made speech follow is still being saved', () => {
        // The choice is shown at once and its save held: `saved` lets it complete.
        const followHeld = () => {
          voiceNotAlone.on = true;
          load();
          const openai = { settings: RELEASED.find((p) => p.id === 'openai')!.settings.defaults, credentials: { apiKey: 'k' }, pair };
          useProviderStore.setState((s) => ({ entries: { ...s.entries, openai } as never }));
          useLineUpStore.setState({ lineUp: everyStage, stored: true });
          let saved = () => {};
          lineUpSave.held = new Promise<void>((resolve) => { saved = resolve; });
          render(<LineUpCategory locked={false} />);
          fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'soniox' } });
          expect(useLineUpStore.getState().lineUp).toEqual(soniox);
          expect(screen.queryByText(/Speech switched to/)).toBeNull();
          return saved;
        };

        it('a choice for the notes made meanwhile keeps the line away once the save completes', async () => {
          const saved = followHeld();
          fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: 'openai' } });
          await act(async () => { saved(); });
          // Both choices are saved and reported: nothing is left to complete.
          await waitFor(() => expect(tracked).toHaveLength(2));
          expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, summarisation: 'openai' });
          await act(async () => { await Promise.resolve(); });
          expect(screen.queryByText(/Speech switched to/)).toBeNull();
        });

        it('with no other choice made meanwhile, the line is said once the save completes', async () => {
          const saved = followHeld();
          await act(async () => { saved(); });
          expect(await within(cardOf('Speech')).findByRole('status')).toHaveTextContent('Speech switched to Soniox.');
        });
      });
    });

    it("this device for the text, from a voice that is not offered alone on every stage: speech follows to Edge", async () => {
      voiceNotAlone.on = true;
      load();
      useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'local_inference' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      expect(useLineUpStore.getState().lineUp).toEqual({ transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null });
      expect(await within(cardOf('Speech')).findByRole('status')).toHaveTextContent('Speech switched to Edge. The previous speech service only supports its own translations.');
    });

    it('a voice that can stay is not said to have changed', async () => {
      load();
      useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'edge', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'soniox' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, speech: 'edge' });
      expect(screen.queryByRole('status')).toBeNull();
    });

    it("Soniox's translation without its transcription: on the transcription card, naming Soniox and the stage to change", () => {
      load();
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(within(cardOf('Transcription')).getByRole('status')).toHaveTextContent('Soniox translation requires Soniox transcription. Choose Soniox for transcription, or choose another translation service.');
      expect(within(cardOf('Translation')).queryByRole('status')).toBeNull();
      expect(within(cardOf('Speech')).queryByRole('status')).toBeNull();
    });

    // A design review, 2026-11-21: the translation card of such a stored line-up kept the frame and the line of
    // stages joined over one connection, beside "Can't be combined" on the transcription card.
    describe('the frame and the line of stages joined over one connection', () => {
      const JOINED = /over one connection/;
      const framed = () => [...document.querySelectorAll('.lineup-stage')].filter((c) => c.classList.contains('is-joint'));

      it.each([
        ['this device', 'local_inference', 'edge'],
        ['this device, Soniox speaking', 'local_inference', 'soniox'],
      ])("Soniox's translation beside the transcription of %s: neither, on any card; the refusal stays", (_name, transcription, speech) => {
        load();
        useLineUpStore.setState({ lineUp: { transcription, translation: 'soniox', speech, summarisation: null }, stored: true });
        render(<LineUpCategory locked={false} />);
        expect(framed()).toEqual([]);
        expect(screen.queryByText(JOINED)).toBeNull();
        expect(cardOf('Transcription').querySelector('.lineup-stage__state')).toHaveTextContent("Can't be combined");
        expect(within(cardOf('Transcription')).getByRole('status')).toHaveClass('lineup-stage__refusal');
        expect(screen.getByRole('combobox', { name: 'Translation' })).toHaveValue('soniox');
      });

      it('Soniox on both stages: the one card they share is framed and says they go over one connection, as before', () => {
        load();
        useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
        render(<LineUpCategory locked={false} />);
        expect(framed()).toEqual([cardOf('Transcription and translation')]);
        expect(screen.getAllByText(JOINED).map((line) => line.textContent)).toEqual(['Transcription and translation go over one connection. Another service can do the translation: choose it below.']);
        expect(screen.queryByRole('status')).toBeNull();
      });

      it("Soniox transcribing for Bing's translation: no frame and no line, as before", () => {
        load();
        useLineUpStore.setState({ lineUp: { ...soniox, translation: 'bing' }, stored: true });
        render(<LineUpCategory locked={false} />);
        expect(framed()).toEqual([]);
        expect(screen.queryByText(JOINED)).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
      });
    });

    it("Soniox transcribing for Bing's translation runs: a card each, and nothing is refused", () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, translation: 'bing' }, stored: true });
      render(<LineUpCategory locked={false} />);
      for (const name of ['Transcription', 'Translation', 'Speech']) expect(within(cardOf(name)).queryByRole('status')).toBeNull();
      expect(document.querySelector('.lineup-stage.is-joint')).toBeNull();
    });

    // The `lineup-transcription` target (what importing a recording needs) lands on the card that holds the
    // transcription, alone or shared.
    it('marks the card holding the transcription as the transcription target, and no other', () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, translation: 'bing' }, stored: true });
      const { unmount } = render(<LineUpCategory locked={false} />);
      expect(document.getElementById('lineup-transcription-section')).toBe(cardOf('Transcription'));
      expect(document.querySelectorAll('#lineup-transcription-section')).toHaveLength(1);
      unmount();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(document.getElementById('lineup-transcription-section')).toBe(cardOf('Transcription and translation'));
    });

    it('Edge under Soniox text into a language Edge has no voice for: on the speech card', () => {
      load('eu');
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(within(cardOf('Speech')).getByRole('status')).toHaveTextContent('Edge has no voice for Basque. Choose another speech service, or turn speech off for this session.');
    });

    it('the same line-up into a language Edge speaks, and a line-up on one provider: nothing is said', () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      const first = render(<LineUpCategory locked={false} />);
      expect(screen.queryByRole('status')).toBeNull();
      first.unmount();
      useLineUpStore.setState({ lineUp: soniox, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('the line comes and goes with the pair and the text-only switch, the line-up unchanged', () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(screen.queryByRole('status')).toBeNull();
      act(() => load('eu'));
      expect(within(cardOf('Speech')).getByRole('status')).toHaveTextContent('Edge has no voice for Basque.');
      // Nothing is read aloud: nothing to refuse.
      act(() => useSettingsStore.setState({ textOnly: true }));
      expect(screen.queryByRole('status')).toBeNull();
      act(() => useSettingsStore.setState({ textOnly: false }));
      expect(within(cardOf('Speech')).getByRole('status')).toHaveTextContent('Edge has no voice for Basque.');
      act(() => load());
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('a stage the line-up leaves out: on that stage\'s card', () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(screen.getByRole('status')).toHaveTextContent('Choose a service for speech first.');
    });
  });

  // A card that says why the line-up cannot run does not say Ready above it: its state is the reason, in a few words.
  describe('the state of a card the line-up is refused on', () => {
    const pair = { source: 'en', target: 'ja' };
    const load = (target = 'ja', sonioxKey: Record<string, string> = { apiKey: 'k' }) => {
      const entry = (id: string, credentials: Record<string, string> = {}) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair: { ...pair, target } });
      useProviderStore.setState({
        entries: { soniox: entry('soniox', sonioxKey), kizunaai_soniox: entry('kizunaai_soniox'), local_inference: entry('local_inference'), bing: entry('bing'), edge: entry('edge') } as never,
        readiness: { soniox: { state: 'ready' } } as never,
      });
    };
    const cardOf = (name: string) => screen.getByRole('combobox', { name }).closest('.lineup-stage') as HTMLElement;
    const stateOfCard = (name: string) => {
      const states = cardOf(name).querySelectorAll('.lineup-stage__state');
      expect(states).toHaveLength(1);
      return states[0] as HTMLElement;
    };
    /** Plain text in the tone of a state that needs something: not Ready's, and not a way to an account row. */
    const expectReason = (state: HTMLElement, text: string) => {
      expect(state).toHaveTextContent(text);
      expect(state.tagName).toBe('EM');
      expect(state.className).toBe('lineup-stage__state');
    };

    it('a language the voice does not speak: "Unsupported language" on the speech card, the other card as it was', () => {
      load('eu');
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      render(<LineUpCategory locked={false} />);
      expectReason(stateOfCard('Speech'), 'Unsupported language');
      expect(within(cardOf('Speech')).queryByText('Ready')).toBeNull();
      expect(within(cardOf('Speech')).getByRole('status')).toHaveClass('lineup-stage__refusal');
      const text = [...cardOf('Transcription and translation').querySelectorAll('.lineup-stage__state')];
      expect(text.map((s) => [s.textContent, s.className])).toEqual([['Ready', 'lineup-stage__state is-ready'], ['Ready', 'lineup-stage__state is-ready']]);
    });

    it("a voice that is not offered alone: \"Can't be combined\" on the speech card", () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      forcedRefusal.value = NOT_ALONE;
      render(<LineUpCategory locked={false} />);
      expectReason(stateOfCard('Speech'), "Can't be combined");
    });

    // Own-key text read by Kizuna AI's voice needs two things, and each card says its own.
    it("Kizuna AI's Soniox voice beside own-key Soniox text: the text card says the key's state, the speech card the sign-in's, each leading to its own account row", () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      const ready = render(<LineUpCategory locked={false} />);
      expect(screen.queryByRole('status')).toBeNull();
      const tags = () => [...document.querySelectorAll('.lineup-section .lineup-stage__state')].slice(0, 3).map((s) => [s.textContent, s.tagName]);
      // A key that works and a sign-in: every stage is ready.
      expect(tags()).toEqual([['Ready', 'EM'], ['Ready', 'EM'], ['Ready', 'EM']]);
      ready.unmount();

      // Neither: the key is asked for on the text card, the sign-in on the speech card.
      load('ja', {});
      authState.signedIn = false;
      const neither = render(<LineUpCategory locked={false} />);
      expect(tags()).toEqual([['Needs a key', 'BUTTON'], ['Needs a key', 'BUTTON'], ['Needs a sign-in', 'BUTTON']]);
      fireEvent.click(within(cardOf('Speech')).getByRole('button', { name: 'Needs a sign-in' }));
      expect(useSettingsStore.getState().settingsNavigationTarget).toBe(providerTarget('kizunaai_soniox'));
      fireEvent.click(within(cardOf('Transcription and translation')).getAllByRole('button', { name: 'Needs a key' })[0]);
      expect(useSettingsStore.getState().settingsNavigationTarget).toBe(providerTarget('soniox'));
      neither.unmount();

      // The key alone: the speech card still asks for the sign-in; the sign-in alone: the text card still asks for the key.
      load();
      const keyOnly = render(<LineUpCategory locked={false} />);
      expect(tags()).toEqual([['Ready', 'EM'], ['Ready', 'EM'], ['Needs a sign-in', 'BUTTON']]);
      keyOnly.unmount();
      load('ja', {});
      authState.signedIn = true;
      render(<LineUpCategory locked={false} />);
      expect(tags()).toEqual([['Needs a key', 'BUTTON'], ['Needs a key', 'BUTTON'], ['Ready', 'EM']]);
    });

    it("Soniox's translation without its transcription: \"Can't be combined\" on the transcription's card, not this device's Ready", () => {
      load();
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      expectReason(stateOfCard('Transcription'), "Can't be combined");
      expect(stateOfCard('Translation')).toHaveTextContent('Ready');
      expect(stateOfCard('Speech')).toHaveTextContent('Ready');
    });

    it.each([
      ['lineup_language_not_spoken', 'Unsupported language'],
      ['lineup_pair_not_translated', 'Unsupported language'],
      ['lineup_source_not_fixed', 'Unsupported language'],
      ['lineup_face_to_face_apart', "Can't be combined"],
      ['lineup_voice_not_alone', "Can't be combined"],
      ['lineup_voice_not_taken', "Can't be combined"],
      ['lineup_stage_split', "Can't be combined"],
      ['lineup_translation_bound', "Can't be combined"],
      ['lineup_no_unit', "Can't be combined"],
      ['lineup_two_managed', "Can't be combined"],
      ['lineup_not_offered', 'Not available here'],
    ])('%s reads "%s"', (code, text) => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      forcedRefusal.value = { code, message: '', params: { stage: 'speech', provider: 'edge', language: 'eu' }, stage: 'speech' };
      render(<LineUpCategory locked={false} />);
      expectReason(stateOfCard('Speech'), text);
      for (const state of cardOf('Transcription and translation').querySelectorAll('.lineup-stage__state')) expect(state).toHaveTextContent('Ready');
    });

    it('a stage with no service keeps the state it has', () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: null }, stored: true });
      const refused = render(<LineUpCategory locked={false} />);
      expect(screen.getByRole('status')).toHaveTextContent('Choose a service for speech first.');
      const shown = stateOfCard('Speech');
      const was = [shown.textContent, shown.tagName, shown.className];
      refused.unmount();
      // What the card of a stage with no service shows today.
      expect(was).toEqual(['Ready', 'EM', 'lineup-stage__state is-ready']);
    });

    it('a key the card\'s service lacks is said when nothing is refused on the card, and the refusal first when both apply', () => {
      load('ja', {});
      authState.signedIn = false;
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      forcedRefusal.value = NOT_ALONE;
      render(<LineUpCategory locked={false} />);
      // Speech: refused, and its service waits for a sign-in. The refusal is said; it is no link.
      expectReason(stateOfCard('Speech'), "Can't be combined");
      expect(within(cardOf('Speech')).queryByRole('button', { name: 'Needs a sign-in' })).toBeNull();
      // The text card is not refused: its missing key is said as ever, and leads to the key.
      expect(within(cardOf('Transcription and translation')).getAllByRole('button', { name: 'Needs a key' })).toHaveLength(2);
    });

    it('a line-up that runs keeps every state it had', () => {
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'edge' }, stored: true });
      const first = render(<LineUpCategory locked={false} />);
      expect(screen.queryByRole('status')).toBeNull();
      const tags = () => [...document.querySelectorAll('.lineup-section .lineup-stage__state')].slice(0, 3).map((s) => [s.textContent, s.tagName, s.className]);
      expect(tags()).toEqual([['Ready', 'EM', 'lineup-stage__state is-ready'], ['Ready', 'EM', 'lineup-stage__state is-ready'], ['Ready', 'EM', 'lineup-stage__state is-ready']]);
      first.unmount();
      load('ja', {});
      render(<LineUpCategory locked={false} />);
      expect(tags()).toEqual([
        ['Needs a key', 'BUTTON', 'lineup-stage__state lineup-stage__state--link'],
        ['Needs a key', 'BUTTON', 'lineup-stage__state lineup-stage__state--link'],
        ['Ready', 'EM', 'lineup-stage__state is-ready'],
      ]);
    });
  });

  // An option that would leave a line-up the composer refuses is shown as one that cannot be chosen, with the reason,
  // before it is chosen; what a choice makes of the other stages is `choose`'s, and whether that runs the composer's.
  describe('an option that cannot be combined with the other stages', () => {
    const pair = { source: 'en', target: 'ja' };
    const load = () => {
      const entry = (id: string, credentials: Record<string, string> = {}) => ({ settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair });
      useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: 'k' }), kizunaai_soniox: entry('kizunaai_soniox'), local_inference: entry('local_inference'), bing: entry('bing'), edge: entry('edge'), gemini: entry('gemini', { apiKey: 'k' }) } as never });
    };
    const all = (id: string) => ({ transcription: id, translation: id, speech: id, summarisation: null });
    const options = (name: string) => within(screen.getByRole('combobox', { name })).getAllByRole('option') as HTMLOptionElement[];
    const option = (name: string, id: string) => options(name).find((o) => o.value === id)!;
    const REASON = 'Use KizunaAI (Soniox) for transcription and translation, or choose another speech service.';

    it("Kizuna AI's Soniox on every stage: every voice can be chosen, an end-to-end service's too (it takes the other stages with it)", () => {
      load();
      useLineUpStore.setState({ lineUp: all('kizunaai_soniox'), stored: true });
      render(<LineUpCategory locked={false} />);
      for (const id of ['kizunaai_soniox', 'soniox', 'edge', 'local_inference', 'gemini', 'kizunaai_qwen']) expect([id, option('Speech', id).disabled]).toEqual([id, false]);
      // None is held back, and a service with no key is not listed (owner, 2026-12-08); the list's last line is no choice.
      expect(options('Speech').filter((o) => o.disabled && !o.classList.contains('provider-select__more'))).toEqual([]);
      expect(options('Speech').some((o) => /needs a key/.test(o.textContent ?? ''))).toBe(false);
      expect(options('Speech').some((o) => o.value === 'openai')).toBe(false);
      expect(options('Speech').some((o) => /choose another speech service/.test(o.textContent ?? ''))).toBe(false);
    });

    it("Kizuna AI's Soniox on every stage: another service for the text can be chosen (Kizuna AI's voice follows it)", () => {
      load();
      useLineUpStore.setState({ lineUp: all('kizunaai_soniox'), stored: true });
      render(<LineUpCategory locked={false} />);
      const text = 'Transcription and translation';
      for (const id of ['soniox', 'local_inference', 'gemini', 'kizunaai_soniox']) expect([id, option(text, id).disabled]).toEqual([id, false]);
      expect(option(text, 'soniox')).toHaveTextContent(/^Soniox$/);
      // None is held back (owner, 2026-12-08); the list's last line is no choice.
      expect(options(text).filter((o) => o.disabled && !o.classList.contains('provider-select__more'))).toEqual([]);
    });

    it("Soniox with an own key on every stage, signed in: Kizuna AI's Soniox can be chosen for speech alone, and choosing it moves nothing else", async () => {
      load();
      render(<LineUpCategory locked={false} />);
      expect(option('Speech', 'kizunaai_soniox').disabled).toBe(false);
      expect(option('Speech', 'kizunaai_soniox').textContent).toBe('KizunaAI (Soniox)');
      // The other hosted service is still one that takes every stage with it; no option says it cannot be combined.
      expect(options('Speech').filter((o) => o.disabled && !o.classList.contains('provider-select__more'))).toEqual([]);
      fireEvent.change(screen.getByRole('combobox', { name: 'Speech' }), { target: { value: 'kizunaai_soniox' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, speech: 'kizunaai_soniox' });
      expect(tracked).toContainEqual(['lineup_changed', { stage: 'speech', from: 'soniox', to: 'kizunaai_soniox', moved: [], during_session: false }]);
      expect(screen.queryByRole('status')).toBeNull();
    });

    it("this device on every stage, signed in: Kizuna AI's Soniox can be chosen for speech alone", () => {
      load();
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(option('Speech', 'kizunaai_soniox').disabled).toBe(false);
      expect(option('Speech', 'kizunaai_soniox').textContent).toBe('KizunaAI (Soniox)');
    });

    it("Kizuna AI's Qwen on every stage: choosing Kizuna AI's Soniox moves every stage to it, so the two hosted services are never chosen together", async () => {
      load();
      useLineUpStore.setState({ lineUp: all('kizunaai_qwen'), stored: true });
      render(<LineUpCategory locked={false} />);
      // Qwen carries its transcription and translation together, and its voice may be another's: two cards.
      const voice = screen.getByRole('combobox', { name: 'Speech' }) as HTMLSelectElement;
      expect(([...voice.options].find((o) => o.value === 'kizunaai_soniox') as HTMLOptionElement).disabled).toBe(false);
      fireEvent.change(voice, { target: { value: 'kizunaai_soniox' } });
      await waitFor(() => expect(tracked).toHaveLength(1));
      // The two hosted services never run together: Qwen's text goes to the chosen service too.
      expect(useLineUpStore.getState().lineUp).toEqual(all('kizunaai_soniox'));
      // And back: Qwen for the text takes speech with it.
      fireEvent.change(screen.getByRole('combobox', { name: 'Transcription and translation' }), { target: { value: 'kizunaai_qwen' } });
      await waitFor(() => expect(tracked).toHaveLength(2));
      expect(useLineUpStore.getState().lineUp).toEqual(all('kizunaai_qwen'));
    });

    it("a voice that is not offered alone, chosen for speech under another service's text, brings its text side: it is not held back", async () => {
      voiceNotAlone.on = true;
      load();
      render(<LineUpCategory locked={false} />);
      expect(option('Speech', 'kizunaai_soniox').disabled).toBe(false);
      expect(option('Speech', 'kizunaai_soniox').textContent).toBe('KizunaAI (Soniox)');
      fireEvent.change(screen.getByRole('combobox', { name: 'Speech' }), { target: { value: 'kizunaai_soniox' } });
      await waitFor(() => expect(useLineUpStore.getState().lineUp).toEqual(all('kizunaai_soniox')));
    });

    it("a voice beside a text side that takes no other voice cannot be chosen for speech, and says why", () => {
      voiceNotTaken.on = true;
      load();
      render(<LineUpCategory locked={false} />);
      // A few words after the name; the whole sentence is the card's, for a line-up that is stored so.
      expect(option('Speech', 'edge').disabled).toBe(true);
      expect(option('Speech', 'edge').textContent).toBe('Edge (uses only its own voice)');
      // Soniox's own voice, and a voice that brings its own text side, can be chosen.
      for (const id of ['soniox', 'gemini']) expect([id, option('Speech', id).disabled]).toEqual([id, false]);
      // For the text, Kizuna AI's Soniox can be chosen: Soniox's voice reads it.
      expect(option('Transcription and translation', 'kizunaai_soniox').disabled).toBe(false);
    });

    // Owner, 2026-12-08: a sign-in a service lacks does not hold it back (KizunaAI is always offered); a service
    // with no key is not offered.
    it('a missing sign-in is said in its own words, and the service can still be chosen; a service with no key is not offered', async () => {
      load();
      authState.signedIn = false;
      render(<LineUpCategory locked={false} />);
      expect(option('Speech', 'kizunaai_soniox').disabled).toBe(false);
      expect(option('Speech', 'kizunaai_soniox')).toHaveTextContent('KizunaAI (Soniox) (needs a sign-in)');
      expect(options('Speech').some((o) => o.value === 'openai')).toBe(false);
      // Chosen, it is stored, and its card says what it needs, leading to where that is set up.
      fireEvent.change(screen.getByRole('combobox', { name: 'Speech' }), { target: { value: 'kizunaai_soniox' } });
      await waitFor(() => expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, speech: 'kizunaai_soniox' }));
      const card = screen.getByRole('combobox', { name: 'Speech' }).closest('.lineup-stage') as HTMLElement;
      fireEvent.click(within(card).getByRole('button', { name: 'Needs a sign-in' }));
      expect(useSettingsStore.getState().settingsNavigationTarget).toBe('provider:kizunaai_soniox');
    });

    it('a service that lacks a key and cannot be combined is held back, with the reason it cannot be combined', () => {
      voiceNotTaken.on = true;
      load();
      authState.signedIn = false;
      render(<LineUpCategory locked={false} />);
      expect(option('Speech', 'kizunaai_soniox').disabled).toBe(true);
      expect(option('Speech', 'kizunaai_soniox').textContent).toBe('KizunaAI (Soniox) (uses only its own voice)');
    });

    it('where the select draws rich options, what a service needs is its muted note, the option a choice', () => {
      baseSelect.rich = true;
      try {
        load();
        authState.signedIn = false;
        render(<LineUpCategory locked={false} />);
        const needing = option('Speech', 'kizunaai_soniox');
        expect(needing.disabled).toBe(false);
        expect(needing.querySelector('.provider-needs')?.textContent).toBe('needs a sign-in');
        expect(needing.querySelector('.provider-blocked')).toBeNull();
      } finally {
        baseSelect.rich = false;
      }
    });

    it('a stored line-up that is refused: its reason on the card, the current choice not held back, and the voices that fix it can be chosen', () => {
      voiceNotAlone.on = true;
      load();
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      forcedRefusal.value = NOT_ALONE;
      render(<LineUpCategory locked={false} />);
      const card = screen.getByRole('combobox', { name: 'Speech' }).closest('.lineup-stage') as HTMLElement;
      expect(within(card).getByRole('status')).toHaveTextContent(REASON);
      expect(screen.getByRole('combobox', { name: 'Speech' })).toHaveValue('kizunaai_soniox');
      expect(option('Speech', 'kizunaai_soniox').disabled).toBe(false);
      expect(option('Speech', 'kizunaai_soniox')).toHaveTextContent(/^KizunaAI \(Soniox\)$/);
      for (const id of ['edge', 'soniox', 'local_inference']) expect([id, option('Speech', id).disabled]).toEqual([id, false]);
      // So does Kizuna AI's Soniox for the text, and another text side: the voice follows it.
      expect(option('Transcription and translation', 'kizunaai_soniox').disabled).toBe(false);
      expect(option('Transcription and translation', 'local_inference').disabled).toBe(false);
    });

    it('where the select draws rich options, the reason is the option\'s muted note', () => {
      baseSelect.rich = true;
      voiceNotTaken.on = true;
      try {
        load();
        render(<LineUpCategory locked={false} />);
        const blocked = option('Speech', 'edge');
        expect(blocked.disabled).toBe(true);
        expect(blocked.querySelector('.provider-blocked')?.textContent).toBe('uses only its own voice');
      } finally {
        baseSelect.rich = false;
      }
    });
  });

  // Each card's options are those of the provider that serves the card's stage, cut by the stages it serves there.
  describe('whose options a card holds when two services share the line-up', () => {
    const cardOf = (name: string) => screen.getByRole('combobox', { name }).closest('.lineup-stage') as HTMLElement;
    const open = (card: HTMLElement) => { for (const fold of within(card).queryAllByText(/options$/)) fireEvent.click(fold); };
    const own = (card: HTMLElement) => [...card.querySelectorAll('#provider-own-settings')].map((e) => `${e.getAttribute('data-provider')}:${e.getAttribute('data-stage')}:${e.getAttribute('data-served')}`);

    it("Soniox on every stage: its voice options are in the speech card, as before", () => {
      render(<LineUpCategory locked={false} />);
      open(cardOf('Speech'));
      expect(within(cardOf('Speech')).getByText('Soniox options')).toBeTruthy();
      expect(own(cardOf('Speech'))).toEqual(['soniox:speech:transcription,translation,speech']);
      expect(cardOf('Speech').querySelector('#edge-voices-section, #local-voices-section')).toBeNull();
    });

    it("Kizuna AI's Soniox read by Edge: Edge's voices under Speech, and the text card holds no option for speech", () => {
      useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'edge', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      open(cardOf('Speech'));
      expect(within(cardOf('Speech')).getByText('Edge options')).toBeTruthy();
      expect(cardOf('Speech').querySelector('#edge-voices-section')).not.toBeNull();
      // Edge is a provider of its own: its card's options are its own, its voices in its own settings. The engine asked
      // for is Edge's (it has none to draw), never this device's.
      expect([...cardOf('Speech').querySelectorAll('#model-management-section')].map((e) => e.getAttribute('data-provider'))).toEqual(['edge']);
      expect(own(cardOf('Speech'))).toEqual(['edge:speech:speech']);
      const text = cardOf('Transcription and translation');
      open(text);
      expect(own(text).length).toBeGreaterThan(0);
      for (const drawn of own(text)) expect(drawn).toMatch(/^kizunaai_soniox:(transcription|translation):transcription,translation$/);
      expect(text.querySelector('#edge-voices-section, #local-voices-section')).toBeNull();
    });

    it("Soniox with an own key read by Kizuna AI's Soniox voice: Kizuna AI's voice options under Speech, the own key's options under the text", () => {
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, stored: true });
      render(<LineUpCategory locked={false} />);
      open(cardOf('Speech'));
      expect(within(cardOf('Speech')).getByText('KizunaAI options')).toBeTruthy();
      expect(own(cardOf('Speech'))).toEqual(['kizunaai_soniox:speech:speech']);
      const text = cardOf('Transcription and translation');
      open(text);
      expect(own(text).length).toBeGreaterThan(0);
      for (const drawn of own(text)) expect(drawn).toMatch(/^soniox:(transcription|translation):transcription,translation$/);
    });

    it("Soniox with an own key read by a voice of this device: this device's speech model and voices under Speech", () => {
      useLineUpStore.setState({ lineUp: { ...soniox, speech: 'local_inference' }, stored: true });
      render(<LineUpCategory locked={false} />);
      open(cardOf('Speech'));
      expect(within(cardOf('Speech')).getByText('This device (WASM/WebGPU) options')).toBeTruthy();
      expect(cardOf('Speech').querySelector('#model-management-section')?.getAttribute('data-provider')).toBe('local_inference');
      expect(cardOf('Speech').querySelector('#local-voices-section')).not.toBeNull();
      expect(own(cardOf('Speech'))).toEqual(['local_inference:speech:speech']);
      const text = cardOf('Transcription and translation');
      open(text);
      for (const drawn of own(text)) expect(drawn).toMatch(/^soniox:(transcription|translation):transcription,translation$/);
    });

    it("this device's text read by Soniox's voice: Soniox's voice options under Speech, none of this device's", () => {
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'soniox', summarisation: null }, stored: true });
      render(<LineUpCategory locked={false} />);
      open(cardOf('Speech'));
      expect(within(cardOf('Speech')).getByText('Soniox options')).toBeTruthy();
      expect(own(cardOf('Speech'))).toEqual(['soniox:speech:speech']);
      // The engine asked for is Soniox's (it has none to draw), never this device's.
      expect([...cardOf('Speech').querySelectorAll('#model-management-section')].map((e) => e.getAttribute('data-provider'))).toEqual(['soniox']);
      expect(cardOf('Speech').querySelector('#edge-voices-section, #local-voices-section')).toBeNull();
      for (const name of ['Transcription', 'Translation']) {
        open(cardOf(name));
        for (const drawn of own(cardOf(name))) expect(drawn).toMatch(/^local_inference:(transcription|translation):transcription,translation$/);
      }
    });
  });

  it('locks everything during a session', () => {
    render(<LineUpCategory locked />);
    // Soniox holds transcription and translation jointly: one choice for both.
    for (const name of ['Transcription and translation', 'Speech', 'Notes']) expect(screen.getByRole('combobox', { name })).toBeDisabled();
  });

  it('a navigation target inside the provider options unfolds them', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'local_inference', summarisation: null }, stored: true });
    runsOn('local_inference');
    render(<LineUpCategory locked={false} />);
    expect(document.getElementById('model-tts-section')).toBeNull();
    act(() => { useSettingsStore.getState().navigateToSettings('model-tts'); });
    expect(document.getElementById('model-tts-section')).not.toBeNull();
  });

  it("with Edge speaking, the speech card holds Edge's voices, in Edge's own settings, in place of this device's speech slot", () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    render(<LineUpCategory locked={false} />);
    expect(document.getElementById('edge-voices-section')).toBeNull();
    act(() => { useSettingsStore.getState().navigateToSettings('edge-voices'); });
    const card = document.getElementById('edge-voices-section')!.closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByRole('combobox', { name: 'Speech' })).toHaveValue('edge');
    // The engine asked for is Edge's (it has none to draw), never this device's.
    expect([...card.querySelectorAll('#model-management-section')].map((e) => e.getAttribute('data-provider'))).toEqual(['edge']);
    expect(document.getElementById('edge-voices-section')!.closest('#provider-own-settings')?.getAttribute('data-provider')).toBe('edge');
  });

  // B-20: the local engine's voices moved out of its model library into the speech card's own options.
  it("with this device speaking, the speech card holds the local engine's voices under its speech slot", () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'local_inference', summarisation: null }, stored: true });
    runsOn('local_inference');
    render(<LineUpCategory locked={false} />);
    expect(document.getElementById('local-voices-section')).toBeNull();
    act(() => { useSettingsStore.getState().navigateToSettings('local-voices'); });
    const card = document.getElementById('local-voices-section')!.closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByRole('combobox', { name: 'Speech' })).toHaveValue('local_inference');
    expect(document.querySelectorAll('#local-voices-section')).toHaveLength(1);
  });

  it("with Edge speaking, the speech card has no local voices", () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    render(<LineUpCategory locked={false} />);
    act(() => { useSettingsStore.getState().navigateToSettings('edge-voices'); });
    expect(document.getElementById('local-voices-section')).toBeNull();
  });

  it('says so when Granite Speech turns speech straight into the translation', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    useProviderStore.setState({
      entries: { local_inference: { settings: { selections: { 'ja→en': { asr: { modelId: 'granite-speech' }, translation: { modelId: 'granite-speech' }, tts: { modelId: '' } } } }, credentials: {}, pair: { source: 'ja', target: 'en' } } } as never,
    });
    render(<LineUpCategory locked={false} />);
    expect(screen.getByText(/Granite Speech turns speech straight into the translation/)).toBeInTheDocument();
  });

  it('says on the desktop that Soniox recognition also transcribes imported files and records again', () => {
    env.electron = true;
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true });
    const { unmount } = render(<LineUpCategory locked={false} />);
    expect(screen.getByText('Also transcribes imported files and records again.')).toBeInTheDocument();
    unmount();
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByText('Also transcribes imported files and records again.')).toBeNull();
  });

  it("says it for Kizuna AI's Soniox too, which transcribes files through the sign-in, and not for Kizuna AI's Qwen", () => {
    env.electron = true;
    useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null }, stored: true });
    const { unmount } = render(<LineUpCategory locked={false} />);
    expect(screen.getByText('Also transcribes imported files and records again.')).toBeInTheDocument();
    unmount();
    useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_qwen', translation: 'kizunaai_qwen', speech: 'kizunaai_qwen', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByText('Also transcribes imported files and records again.')).toBeNull();
  });

  it("says on a stage how many word list entries its service leaves out, once per service", () => {
    useWordList.setState({ entries: Array.from({ length: 1005 }, (_, i) => ({ written: `w${i}`, translation: `t${i}` })), background: '', loaded: true });
    useLineUpStore.setState({ lineUp: { transcription: 'qwen_livetranslate', translation: 'qwen_livetranslate', speech: 'qwen_livetranslate', summarisation: null }, stored: true });
    const { unmount } = render(<LineUpCategory locked={false} />);
    expect(screen.getAllByText('Word list: 5 entries over this service’s limit are left out.')).toHaveLength(1);
    unmount();
    useWordList.setState({ entries: [{ written: 'Sokuji' }], background: '', loaded: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByText(/left out/)).toBeNull();
  });

  it('says one entry left out in the singular', () => {
    useWordList.setState({ entries: Array.from({ length: 1001 }, (_, i) => ({ written: `w${i}`, translation: `t${i}` })), background: '', loaded: true });
    useLineUpStore.setState({ lineUp: { transcription: 'qwen_livetranslate', translation: 'qwen_livetranslate', speech: 'qwen_livetranslate', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.getByText('Word list: 1 entry over this service’s limit is left out.')).toBeInTheDocument();
  });

  it('says when the chosen Gemini model cannot use the word list, and not when it can or the list is empty', () => {
    useWordList.setState({ entries: [{ written: 'Sokuji' }], background: '', loaded: true });
    useLineUpStore.setState({ lineUp: { transcription: 'gemini', translation: 'gemini', speech: 'gemini', summarisation: null }, stored: true });
    const gemini = (model: string) => useProviderStore.setState({
      entries: { gemini: { settings: { model }, credentials: { apiKey: 'k' }, pair: { source: 'ja', target: 'en' } } } as never,
    });
    gemini('gemini-2.5-flash-native-audio-preview-12-2025');
    const first = render(<LineUpCategory locked={false} />);
    expect(screen.getAllByText('Word list: this model cannot use it.')).toHaveLength(1);
    first.unmount();
    gemini('gemini-3.8-live');
    const second = render(<LineUpCategory locked={false} />);
    expect(screen.queryByText('Word list: this model cannot use it.')).toBeNull();
    second.unmount();
    gemini('gemini-2.5-flash-native-audio-preview-12-2025');
    useWordList.setState({ entries: [], background: '', loaded: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByText('Word list: this model cannot use it.')).toBeNull();
  });

  it('says on each row whether the stage is ready or what it lacks', () => {
    useProviderStore.setState({ entries: { soniox: { settings: { region: 'us' }, credentials: { apiKey: '' }, pair: { source: 'ja', target: 'en' } } } as never });
    render(<LineUpCategory locked={false} />);
    expect(screen.getAllByText('Needs a key')).toHaveLength(3);
  });
});

describe('languages and line-up — the way in from a notice', () => {
  it("a 'provider-options' target unfolds the provider's options", () => {
    render(<LineUpCategory locked={false} />);
    expect(document.getElementById('provider-own-settings')).toBeNull();
    act(() => { useSettingsStore.getState().navigateToSettings('provider-options'); });
    expect(document.getElementById('provider-own-settings')).not.toBeNull();
    expect(document.getElementById('provider-options-section')).not.toBeNull();
  });

  it("hands a pending engine slot to the provider's engine, and clears it once the engine has opened it", () => {
    engineProps.length = 0;
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true });
    runsOn('local_inference');
    useSettingsStore.setState({ engineSlotTarget: { dir: 'ja→en', stage: 'tts' } });
    render(<LineUpCategory locked={false} />);
    act(() => { useSettingsStore.getState().navigateToSettings('provider-options'); });
    const props = engineProps[engineProps.length - 1];
    expect(props.initialSlot).toEqual({ dir: 'ja→en', stage: 'tts' });
    act(() => props.onInitialSlotConsumed?.());
    expect(useSettingsStore.getState().engineSlotTarget).toBeNull();
  });

  // Owner, 2026-11-28: "Needs a model" is each card's own: shown on a card whose stage has no model, for the directions a
  // session runs, and leading to that stage's models in Local models and storage, in its engine's library.
  describe('"Needs a model", stage by stage', () => {
    const wasmResolve = useModelStore.getState().resolve;
    const nativeResolve = useNativeModelStore.getState().resolve;
    afterEach(() => {
      useModelStore.setState({ resolve: wasmResolve });
      useNativeModelStore.setState({ resolve: nativeResolve });
    });
    const has = (ids: Partial<Record<'asr' | 'translation' | 'tts', string>>) => () => ({
      asr: ids.asr ? { modelId: ids.asr, source: 'auto' as const } : null,
      translation: ids.translation ? { modelId: ids.translation, source: 'auto' as const } : null,
      tts: ids.tts ? { modelId: ids.tts, source: 'auto' as const } : null,
      notes: [], prunes: [],
    });
    const entry = { settings: { selections: {} }, pair: { source: 'ja', target: 'en' } };
    const states = () => [...document.querySelectorAll('.lineup-stage')].slice(0, 3).map((c) => {
      const tag = c.querySelector('.lineup-stage__state');
      return `${tag?.textContent}${tag?.tagName === 'BUTTON' ? ' (link)' : ''}`;
    });
    const follow = (index: number) => {
      fireEvent.click(document.querySelectorAll('.lineup-stage')[index].querySelector('button.lineup-stage__state')!);
      return useSettingsStore.getState().settingsNavigationTarget;
    };

    it('on this device (WASM/WebGPU): only the stages with no model say so, each leading to its own models', () => {
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true });
      runsOn('local_inference');
      useModelStore.setState({ resolve: has({ asr: 'a' }) });
      useProviderStore.setState({ entries: { local_inference: entry } as never, readiness: { local_inference: { state: 'not-ready', reason: 'x', code: 'local_models_missing', params: { stage: 'translation' } } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states()).toEqual(['Ready', 'Needs a model (link)', 'Needs a model (link)']);
      expect(follow(1)).toBe('models-translation');
      expect(follow(2)).toBe('models-tts');
    });

    it('with no model at all, each card leads to its own stage', () => {
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true });
      runsOn('local_inference');
      useModelStore.setState({ resolve: has({}) });
      useProviderStore.setState({ entries: { local_inference: entry } as never, readiness: { local_inference: { state: 'not-ready', reason: 'x', code: 'local_models_missing', params: { stage: 'asr' } } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states()).toEqual(['Needs a model (link)', 'Needs a model (link)', 'Needs a model (link)']);
      expect(follow(0)).toBe('models-asr');
      expect(follow(1)).toBe('models-translation');
      expect(follow(2)).toBe('models-tts');
    });

    it("with both directions running, the transcription needs the other side's recognition model too", () => {
      useAudioStore.setState({ mode: 'both' });
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'edge', summarisation: null }, stored: true });
      runsOn('local_inference');
      useModelStore.setState({ resolve: (src: string) => has(src === 'ja' ? { asr: 'a', translation: 't' } : { translation: 't' })() });
      useProviderStore.setState({ entries: { local_inference: entry } as never, readiness: { local_inference: { state: 'not-ready', reason: 'x', code: 'no_asr', params: { source: 'en' } } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states().slice(0, 2)).toEqual(['Needs a model (link)', 'Ready']);
      expect(follow(0)).toBe('models-asr');
    });

    // Spec 2026-12-12 per-side Translate §7.1: with my side only transcribing, the translation the session cannot run
    // without is the other side's, so its card reads the reverse direction's model.
    it("with my side only transcribing in Both, the translation card reads the other side's direction", () => {
      useAudioStore.setState({ mode: 'both' });
      const lineUp = { transcription: 'local_inference', translation: 'local_inference', speech: 'edge', summarisation: null };
      useLineUpStore.setState({ lineUp: { ...lineUp, transcriptionOnly: false, translateBySide: { speaker: false, participant: true } } as never, stored: true });
      runsOn('local_inference');
      // ja→en (mine) has no translation model; en→ja (theirs) has one; both directions can be heard.
      useModelStore.setState({ resolve: (src: string) => has(src === 'ja' ? { asr: 'a' } : { asr: 'a', translation: 't' })() });
      useProviderStore.setState({ entries: { local_inference: entry } as never, readiness: { local_inference: { state: 'ready' } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states().slice(0, 2)).toEqual(['Ready', 'Ready']);
      cleanup();
      // Both sides translating, my direction's missing model is the one that counts.
      useLineUpStore.setState({ lineUp: lineUp as never, stored: true });
      render(<LineUpCategory locked={false} />);
      expect(states().slice(0, 2)).toEqual(['Ready', 'Needs a model (link)']);
    });

    it('a stage the check names as missing says so, whatever this page resolves', () => {
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'edge', summarisation: null }, stored: true });
      runsOn('local_inference');
      useModelStore.setState({ resolve: has({ asr: 'a', translation: 't' }) });
      useProviderStore.setState({ entries: { local_inference: entry } as never, readiness: { local_inference: { state: 'not-ready', reason: 'x', code: 'local_models_missing', params: { stage: 'translation' } } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states().slice(0, 2)).toEqual(['Ready', 'Needs a model (link)']);
    });

    it("on the native engine: its own library; and the engine's card when the engine itself is missing", () => {
      useLineUpStore.setState({ lineUp: { transcription: 'local_native', translation: 'local_native', speech: 'edge', summarisation: null }, stored: true });
      runsOn('local_native');
      useNativeModelStore.setState({ resolve: has({ translation: 't' }) });
      useProviderStore.setState({ entries: { local_native: entry } as never, readiness: { local_native: { state: 'not-ready', reason: 'x', code: 'native_asr_missing' } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states().slice(0, 2)).toEqual(['Needs a model (link)', 'Ready']);
      expect(follow(0)).toBe('native-models-asr');
      cleanup();
      useProviderStore.setState({ readiness: { local_native: { state: 'not-ready', reason: 'x', code: 'native_engine_required' } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states().slice(0, 2)).toEqual(['Needs a model (link)', 'Needs a model (link)']);
      expect(follow(1)).toBe('native-engine');
    });

    // Review: translating what another provider transcribes, it is checked for the transcriber's pair, not its own.
    it("translating what another provider hears, the translation card reads the pair that provider runs", () => {
      useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'local_inference', speech: 'edge', summarisation: null }, stored: true });
      useModelStore.setState({ resolve: (src: string) => has(src === 'ko' ? { translation: 't' } : {})() });
      useProviderStore.setState({
        stages: { soniox: ['transcription'], local_inference: ['translation'] }, intent: { source: 'ko', target: 'en' },
        entries: { soniox: { settings: {}, credentials: { apiKey: 'k' }, pair: { source: 'ko', target: 'en' } }, local_inference: entry } as never,
        readiness: { local_inference: { state: 'ready' } } as never,
      });
      render(<LineUpCategory locked={false} />);
      const card = screen.getByRole('combobox', { name: 'Translation' }).closest('.lineup-stage') as HTMLElement;
      expect(card.querySelector('.lineup-stage__state')?.textContent).toBe('Ready');
    });

    it('ready, a speech model that is missing is said on the speech card alone', () => {
      useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true });
      runsOn('local_inference');
      useModelStore.setState({ resolve: has({ asr: 'a', translation: 't' }) });
      useProviderStore.setState({ entries: { local_inference: entry } as never, readiness: { local_inference: { state: 'ready' } } as never });
      render(<LineUpCategory locked={false} />);
      expect(states()).toEqual(['Ready', 'Ready', 'Needs a model (link)']);
    });
  });

  it("a local provider that is not ready for another reason keeps a plain state: nothing in Local models and storage answers it", () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_native', translation: 'local_native', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_native');
    useProviderStore.setState({ readiness: { local_native: { state: 'not-ready', reason: 'x', code: 'native_starting' } } as never });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByRole('button', { name: 'Needs a model' })).toBeNull();
  });

  it('Bing and Edge need no model: their rows read Ready while the local models are missing', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    useProviderStore.setState({ readiness: { local_inference: { state: 'not-ready' } } as never });
    render(<LineUpCategory locked={false} />);
    // The three stages' cards (the notes card after them has its own state).
    const states = [...document.querySelectorAll('.lineup-stage')].slice(0, 3).map((c) => c.querySelector('.lineup-stage__state')?.textContent);
    expect(states).toEqual(['Needs a model', 'Ready', 'Ready']);
  });
});

describe('a stage named inside a sentence', () => {
  it('is lower-cased where the language writes it so, and kept as is in German', () => {
    expect(stageInSentence('Translation', 'en')).toBe('translation');
    expect(stageInSentence('Übersetzung', 'de')).toBe('Übersetzung');
    expect(stageInSentence('Traduction', 'fr')).toBe('traduction');
    expect(stageInSentence('翻译', 'zh_CN')).toBe('翻译');
  });
});

// Mock v19 (the owner's call, 2026-11-15): each stage card holds the options of the provider serving it, inside it.
describe('languages and line-up — options inside each stage card', () => {
  const card = (name: string) => screen.getByText(name, { selector: '.lineup-stage__name' }).closest('.lineup-stage') as HTMLElement;

  it("this device, Bing and Edge: each card names its provider's options; Bing has none", () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(within(card('Transcription')).getByRole('button', { name: /This device \(WASM\/WebGPU\) options/ })).toBeInTheDocument();
    expect(within(card('Translation')).queryByRole('button', { name: /options/ })).toBeNull();
    expect(within(card('Speech')).getByRole('button', { name: /Edge options/ })).toBeInTheDocument();
  });

  it('opens one card without the others', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    fireEvent.click(within(card('Speech')).getByRole('button', { name: /options/ }));
    expect(within(card('Speech')).getByRole('button', { name: /options/ })).toHaveAttribute('aria-expanded', 'true');
    expect(within(card('Transcription')).getByRole('button', { name: /options/ })).toHaveAttribute('aria-expanded', 'false');
    expect(within(card('Speech')).queryByText((_, el) => el?.id === 'provider-own-settings')).not.toBeNull();
  });

  it("a later card points back to the first for the options acting on several stages, naming them", () => {
    // Soniox's region acts on all three stages, its session background on transcription and translation.
    render(<LineUpCategory locked={false} />);
    // Transcription and translation share one card (Soniox holds them jointly): the speech card points back to it.
    fireEvent.click(within(card('Speech')).getByRole('button', { name: /Soniox options/ }));
    expect(within(card('Speech')).getByText('The options acting on transcription, translation and speech are in the “Transcription” card.')).toBeInTheDocument();
  });
});

// The detailed VAD block of the old Advanced provider tab: in the provider's options, opened by the speech mode's summary link.
describe('languages and line-up — the detailed turn detection', () => {
  it("the summary link's target unfolds the provider's options, where the detailed block is", () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    render(<LineUpCategory locked={false} />);
    expect(document.getElementById('turn-detection-tuning-section')).toBeNull();
    act(() => { useSettingsStore.getState().navigateToSettings('turn-detection-tuning'); });
    expect(document.getElementById('turn-detection-tuning-section')).not.toBeNull();
  });
});

// The mock's line-up page (v18): the language pair without its own heading, then the line-up under a plain
// heading with its hint, one card per stage — its name and state on top, the choice under them.
describe('languages and line-up — as the mock draws them', () => {
  it('asks the language pair to leave its heading out', () => {
    render(<SessionSentence locked={false} />);
    expect(document.getElementById('languages-section')).toHaveAttribute('data-heading', 'false');
  });

  it('heads the line-up with its name and a hint', () => {
    render(<LineUpCategory locked={false} />);
    const heading = screen.getByRole('heading', { name: /Line-up/ });
    expect(heading).toHaveClass('settings-subhead');
    expect(heading).toHaveTextContent('Which service does each stage');
  });

  it('draws each stage as a card: its name and state on one line, the choice under them', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    const cards = document.querySelectorAll('.lineup-stage');
    // The three a session runs, then the notes (desktop).
    expect(cards).toHaveLength(4);
    const first = cards[0];
    const head = first.querySelector('.lineup-stage__head')!;
    expect(head.querySelector('.lineup-stage__name')).toHaveTextContent('Transcription');
    expect(head.querySelector('.lineup-stage__state')).not.toBeNull();
    expect(head.nextElementSibling?.tagName).toBe('SELECT');
  });

  // Owner, 2026-11-17: the stages one provider holds jointly were each outlined apart; they share one frame, each stage named
  // with its state, one choice for them all (Rudolf's details). Stages that merely use the same provider stay apart.
  it('frames the stages one provider holds jointly in one card: each named with its state, one choice for them', () => {
    render(<LineUpCategory locked={false} />);
    const cards = [...document.querySelectorAll('.lineup-stage')];
    expect(cards.map((c) => c.classList.contains('is-joint'))).toEqual([true, false, false]);
    const joint = cards[0];
    expect([...joint.querySelectorAll('.lineup-stage__head .lineup-stage__name')].map((n) => n.textContent)).toEqual(['Transcription', 'Translation']);
    expect(joint.querySelectorAll('.lineup-stage__head .lineup-stage__state')).toHaveLength(2);
    // Soniox's translation can be given to another service: the card's one choice for both, and the translation's own,
    // each under its stage's name and state as a card of one stage has it (owner, 2026-11-28: the card's choice sat over
    // the card, above the transcription's name).
    expect(within(joint as HTMLElement).getAllByRole('combobox').map((c) => c.getAttribute('aria-label'))).toEqual(['Transcription and translation', 'Translation']);
    for (const part of joint.querySelectorAll('.lineup-stage__part')) {
      expect(part.querySelector('.lineup-stage__head')?.nextElementSibling?.tagName).toBe('SELECT');
    }
    expect(within(joint as HTMLElement).getByText('Transcription and translation go over one connection. Another service can do the translation: choose it below.')).toBeInTheDocument();
    // An end-to-end service holds its stages jointly: one choice for them all, and they change together.
    cleanup();
    useLineUpStore.setState({ lineUp: { transcription: 'gemini', translation: 'gemini', speech: 'gemini', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    const whole = document.querySelector('.lineup-stage.is-joint') as HTMLElement;
    expect(within(whole).getAllByRole('combobox').map((c) => c.getAttribute('aria-label'))).toEqual(['Transcription and translation and speech']);
    expect(within(whole).getByText(/go over one connection; they change together\./)).toBeInTheDocument();
  });

  // Owner, 2026-11-17: one frame and one choice do not merge the stages' options; each stage keeps its own, under its name.
  it('in a joint card each stage keeps its own options, under its own name', () => {
    // Gemini runs all three stages over one connection: one card, a part per stage.
    useLineUpStore.setState({ lineUp: { transcription: 'gemini', translation: 'gemini', speech: 'gemini', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    const joint = document.querySelector('.lineup-stage.is-joint') as HTMLElement;
    const parts = [...joint.querySelectorAll<HTMLElement>('.lineup-stage__part')];
    expect(parts.map((p) => p.querySelector('.lineup-stage__name')?.textContent)).toEqual(['Transcription', 'Translation', 'Speech']);
    // Each part: its name and state, then its own options fold.
    for (const part of parts) expect(within(part).getByRole('button', { name: /Gemini options/ })).toHaveAttribute('aria-expanded', 'false');
    // Opening one stage's options opens that stage's alone, drawn for that stage.
    fireEvent.click(within(parts[1]).getByRole('button', { name: /Gemini options/ }));
    expect(within(parts[0]).getByRole('button', { name: /Gemini options/ })).toHaveAttribute('aria-expanded', 'false');
    expect(parts[1].querySelector('#provider-own-settings')).toHaveAttribute('data-stage', 'translation');
    fireEvent.click(within(parts[2]).getByRole('button', { name: /Gemini options/ }));
    expect(parts[2].querySelector('#provider-own-settings')).toHaveAttribute('data-stage', 'speech');
    fireEvent.click(within(parts[0]).getByRole('button', { name: /Gemini options/ }));
    expect(parts[0].querySelector('#provider-own-settings')).toHaveAttribute('data-stage', 'transcription');
    // The options acting on several stages sit under the first of them, in the same frame: no pointer to it.
    expect(joint.querySelector('.lineup-stage__pointer')).toBeNull();
  });

  it('in a joint card a stage with no options of its own has no fold', () => {
    // Soniox holds transcription and translation jointly; every option acting on translation also acts on transcription.
    render(<LineUpCategory locked={false} />);
    const parts = [...document.querySelectorAll<HTMLElement>('.lineup-stage.is-joint .lineup-stage__part')];
    expect(parts.map((p) => p.querySelector('.lineup-stage__name')?.textContent)).toEqual(['Transcription', 'Translation']);
    expect(within(parts[0]).getByRole('button', { name: /Soniox options/ })).toBeInTheDocument();
    expect(within(parts[1]).queryByRole('button', { name: /options/ })).toBeNull();
  });

  it('keeps apart the stages that merely use the same provider', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    const cards = [...document.querySelectorAll('.lineup-stage')];
    expect(cards).toHaveLength(4);
    expect(cards.some((c) => c.classList.contains('is-joint'))).toBe(false);
  });
});

// The fourth stage (stage 3, client side): the notes after a session, written with the user's own key by a text model
// (text models, part C: OpenAI's, Gemini's or a compatible service's), or by Kizuna AI.
describe('the notes card', () => {
  // The one OpenAI key, which OpenAI's text model writes the notes with, as the app loads it: in both entries.
  const openAiKey = (apiKey = 'sk-test') => useProviderStore.setState((st) => ({
    entries: {
      ...st.entries,
      openai: { settings: {}, credentials: { apiKey } },
      openai_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey }, pair: { source: 'ja', target: 'en' } },
    },
  }) as never);
  const geminiKey = () => useProviderStore.setState((st) => ({
    entries: { ...st.entries, gemini_text: { settings: TEXT_MODEL_DEFAULTS, credentials: { apiKey: 'gm-test' }, pair: { source: 'ja', target: 'en' } } },
  }) as never);
  const notesCard = () => screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

  // The owner, 2026-11-17: OpenAI chosen for the notes said "Key not verified" for ever — only the session's own
  // provider is checked by itself. The card asks the notes' check of the service it shows, outside a session.
  it("checks an OpenAI key chosen for the notes, though the session runs on another service: OpenAI's text model, about the notes", async () => {
    authState.signedIn = false;
    openAiKey();
    render(<LineUpCategory locked={false} />);
    await waitFor(() => expect(notesCheck.asked).toEqual(['openai_text']));
  });

  it('checks no OpenAI key when Kizuna AI writes the notes', async () => {
    authState.signedIn = true;
    openAiKey();
    render(<LineUpCategory locked={false} />);
    await settle();
    expect(notesCheck.asked).toEqual([]);
  });

  // Andrew's review: each condition on its own, the key never checked yet.
  it('checks no OpenAI key during a session, though it was never checked', async () => {
    authState.signedIn = false;
    openAiKey();
    render(<LineUpCategory locked />);
    await settle();
    expect(notesCheck.asked).toEqual([]);
  });

  it('checks nothing when OpenAI is chosen for the notes but has no key', async () => {
    authState.signedIn = false;
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai' }, stored: true });
    openAiKey('');
    render(<LineUpCategory locked={false} />);
    await settle();
    expect(notesCheck.asked).toEqual([]);
  });

  // Owner, 2026-11-17: no "None"; the card always names a service, Kizuna AI by default where it is offered.
  it('signed out with no OpenAI key: Kizuna AI by default, waiting for a sign-in, and the card says how to have notes written', () => {
    authState.signedIn = false;
    render(<LineUpCategory locked={false} />);
    // A service with no key, or no address, is not offered (owner, 2026-12-08); Kizuna AI always is, saying what it needs.
    expect(optionTexts('Notes')).toEqual(['Kizuna AI (needs a sign-in)', 'Other services appear here once set up in Accounts and keys.']);
    expect(screen.getByRole('combobox', { name: 'Notes' })).toHaveValue('kizunaai_openai');
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByText('Needs a sign-in')).toBeInTheDocument();
    expect(screen.getByText('Sign in, or add an OpenAI key in Accounts and keys, to have notes written.')).toBeInTheDocument();
  });

  // Owner, 2026-11-18: Kizuna AI's notes are written by OpenAI; its mark reads so, as the other hosted services' do: the
  // Kizuna AI logo with OpenAI's mark as a corner badge.
  it("draws Kizuna AI's notes as Kizuna AI with OpenAI's badge", () => {
    baseSelect.rich = true;
    try {
      useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'kizunaai_openai' }, stored: true });
      render(<LineUpCategory locked={false} />);
      const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
      const badge = card.querySelector('.hosted-provider-icon__badge');
      expect(badge).not.toBeNull();
      expect(badge!.querySelector('svg path')?.getAttribute('d')).toMatch(/^M9\.205 8\.658/);
    } finally {
      baseSelect.rich = false;
    }
  });

  // Andrew's review of B-48: Kizuna AI can be the notes' service while signed out; its prices wait for a sign-in.
  it('shows no Kizuna AI prices signed out, though Kizuna AI writes the notes', () => {
    authState.signedIn = false;
    notesPricing.value = { liveUsdPerHour: 0.04, afterSessionUsdPerHour: 0.012 };
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'kizunaai_openai' }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.getByRole('combobox', { name: 'Notes' })).toHaveValue('kizunaai_openai');
    expect(screen.queryByText(/^Kizuna AI estimates/)).toBeNull();
  });

  it('signed in: offers Kizuna AI with its estimated prices per hour, and a choice sets the notes stage', async () => {
    notesPricing.value = { liveUsdPerHour: 0.04, afterSessionUsdPerHour: 0.012 };
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai' }, stored: true });
    openAiKey();
    render(<LineUpCategory locked={false} />);
    expect(optionTexts('Notes')).toEqual(['Kizuna AI', 'OpenAI Text Model', 'Other services appear here once set up in Accounts and keys.']);
    expect(screen.queryByText(/Add an OpenAI key/)).toBeNull();
    // The owner, 2026-11-17: Kizuna AI's prices only where Kizuna AI writes the notes; not under OpenAI's own key.
    const price = 'Kizuna AI estimates: live notes about $0.04 an hour, notes after a session about $0.012 an hour, paid from the balance that pays for your sessions.';
    expect(screen.queryByText(price)).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: 'kizunaai_openai' } });
    await waitFor(() => expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, summarisation: 'kizunaai_openai' }));
    expect(await screen.findByText(price)).toBeInTheDocument();
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByText('Ready')).toBeInTheDocument();
  });

  // The card's state follows the service the notes stage names: OpenAI's key state while OpenAI writes
  // them, Kizuna AI's sign-in once Kizuna AI does, with nothing of OpenAI's key left.
  it("swaps OpenAI's key state for Kizuna AI's sign-in when the notes stage changes to Kizuna AI", async () => {
    openAiKey();
    notesCheck.answer.openai_text = { state: 'not-ready', code: 'auth', reason: 'HTTP 401' };
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai' }, stored: true });
    render(<LineUpCategory locked={false} />);
    const card = () => screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card()).getByRole('button', { name: 'Key not accepted' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: 'kizunaai_openai' } });
    await waitFor(() => expect(within(card()).getByText('Ready')).toBeInTheDocument());
    expect(within(card()).queryByRole('button', { name: /^Key / })).toBeNull();
    expect(within(card()).queryByText(/OpenAI key/)).toBeNull();
  });

  it('keeps showing Kizuna AI while it is chosen, saying it needs a sign-in once signed out', () => {
    authState.signedIn = false;
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'kizunaai_openai' }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(optionTexts('Notes')).toEqual(['Kizuna AI (needs a sign-in)', 'Other services appear here once set up in Accounts and keys.']);
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByText('Needs a sign-in')).toBeInTheDocument();
  });

  it('without the hosted services, OpenAI by default, needing a key, and the card says where to add one', () => {
    noHosted.value = true;
    render(<LineUpCategory locked={false} />);
    // The default notes service, with no key, is the current choice: it stays, with its note (owner, 2026-12-08).
    expect(optionTexts('Notes')).toEqual(['OpenAI Text Model (needs a key)', 'Other services appear here once set up in Accounts and keys.']);
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByText('Needs a key')).toBeInTheDocument();
    expect(screen.getByText('Add an OpenAI key in Accounts and keys to have notes written.')).toBeInTheDocument();
  });

  it('offers OpenAI with its key, and a choice sets the notes stage alone', async () => {
    openAiKey();
    render(<LineUpCategory locked={false} />);
    expect(optionTexts('Notes')).toEqual(['Kizuna AI', 'OpenAI Text Model', 'Other services appear here once set up in Accounts and keys.']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: 'openai' } });
    await waitFor(() => expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, summarisation: 'openai' }));
    expect(tracked).toContainEqual(['lineup_changed', { stage: 'summarisation', from: null, to: 'openai', moved: [], during_session: false }]);
  });

  // B-11 (the owner, 2026-11-17): Ready means the key works, not only that one is saved. A Soniox key the selected
  // region refuses says so, by region, and takes you to the key.
  it("says a Soniox key the selected region refuses is no working key there, and takes you to the key", () => {
    useProviderStore.setState({
      entries: { soniox: { settings: { region: 'jp' }, credentials: { apiKey: 'sk-us', apiKeyJp: 'sk-wrong' }, pair: { source: 'ja', target: 'en' } } } as never,
      readiness: { soniox: { state: 'not-ready', code: 'auth', reason: 'HTTP 401' } } as never,
    });
    render(<LineUpCategory locked={false} />);
    const card = screen.getByRole('combobox', { name: 'Transcription and translation' }).closest('.lineup-stage') as HTMLElement;
    const state = within(card).getAllByRole('button', { name: 'No working key for 日本 (Japan)' })[0];
    fireEvent.click(state);
    // Owner, 2026-11-17: to that provider's key, not only to the accounts page.
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('provider:soniox');
  });

  // Rudolf's review of B-11: a saved key is not a working key. Only a check that passed says Ready; a key never
  // checked, or whose check could not reach the service, says it is not verified (a key that passed before for the
  // same region is served from that answer by the store, so it stays Ready).
  it('says Ready only for a key whose check passed', () => {
    const sonioxKey = (readiness: unknown) => useProviderStore.setState({
      entries: { soniox: { settings: { region: 'us' }, credentials: { apiKey: 'sk-us' }, pair: { source: 'ja', target: 'en' } } } as never,
      readiness: (readiness === undefined ? {} : { soniox: readiness }) as never,
    });
    const card = () => screen.getByRole('combobox', { name: 'Transcription and translation' }).closest('.lineup-stage') as HTMLElement;
    sonioxKey({ state: 'ready', models: [] });
    const { unmount } = render(<LineUpCategory locked={false} />);
    expect(within(card()).getAllByText('Ready').length).toBeGreaterThan(0);
    unmount();
    sonioxKey({ state: 'not-ready', code: 'network', reason: 'offline' });
    const second = render(<LineUpCategory locked={false} />);
    expect(within(card()).getAllByRole('button', { name: 'Key not verified' }).length).toBeGreaterThan(0);
    expect(within(card()).queryByText('Ready')).toBeNull();
    second.unmount();
    sonioxKey(undefined);
    const third = render(<LineUpCategory locked={false} />);
    expect(within(card()).getAllByRole('button', { name: 'Key not verified' }).length).toBeGreaterThan(0);
    third.unmount();
    sonioxKey({ state: 'checking' });
    render(<LineUpCategory locked={false} />);
    expect(within(card()).getAllByText('Checking the key…').length).toBeGreaterThan(0);
  });

  it('takes you to the key from "Needs a key"', () => {
    render(<LineUpCategory locked={false} />);
    const needs = screen.getAllByRole('button', { name: 'Needs a key' })[0];
    const card = needs.closest('.lineup-stage') as HTMLElement;
    const chosen = (within(card).getAllByRole('combobox')[0] as HTMLSelectElement).value;
    fireEvent.click(needs);
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe(`provider:${chosen}`);
  });

  // Review: signed out with an OpenAI key, the notes are written with that key; no extra choice is needed. Ready
  // once the key's check has passed (B-11: a saved key is not a working key).
  it('signed out with an OpenAI key and nothing chosen: OpenAI by default, ready', () => {
    authState.signedIn = false;
    openAiKey();
    notesCheck.answer.openai_text = { state: 'ready', models: [] };
    render(<LineUpCategory locked={false} />);
    expect(screen.getByRole('combobox', { name: 'Notes' })).toHaveValue('openai');
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByText('Ready')).toBeInTheDocument();
  });

  // #728 review: the notes card follows the OpenAI key's check, as the other stages do.
  it('does not call an OpenAI key the service refuses Ready on the notes card, and takes you to the key', () => {
    authState.signedIn = false;
    openAiKey();
    notesCheck.answer.openai_text = { state: 'not-ready', code: 'auth', reason: 'HTTP 401' };
    render(<LineUpCategory locked={false} />);
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).queryByText('Ready')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Key not accepted' }));
    // Owner, 2026-11-17: to OpenAI's key, whatever provider the session runs on.
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('provider:openai');
  });

  it('says an OpenAI key not checked yet is not verified on the notes card', () => {
    authState.signedIn = false;
    openAiKey();
    render(<LineUpCategory locked={false} />);
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).queryByText('Ready')).toBeNull();
    expect(within(card).getByRole('button', { name: 'Key not verified' })).toBeInTheDocument();
  });

  // Review: a Kizuna AI chosen on purpose is not changed by adding a key; the guidance says to choose OpenAI here too.
  it('with Kizuna AI chosen and signed out, says to sign in or to choose OpenAI here (adding a key first if need be)', () => {
    authState.signedIn = false;
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'kizunaai_openai' }, stored: true });
    const { unmount } = render(<LineUpCategory locked={false} />);
    expect(screen.getByText('Sign in, or add an OpenAI key in Accounts and keys and choose OpenAI here, to have notes written.')).toBeInTheDocument();
    unmount();
    openAiKey();
    render(<LineUpCategory locked={false} />);
    expect(screen.getByText('Sign in, or choose OpenAI here, to have notes written.')).toBeInTheDocument();
  });

  it('keeps showing OpenAI while it is chosen, saying it needs a key once the key is gone', () => {
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai' }, stored: true });
    render(<LineUpCategory locked={false} />);
    // The current choice says what it needs, as the others do; so does its card.
    expect(optionTexts('Notes')).toEqual(['Kizuna AI', 'OpenAI Text Model (needs a key)', 'Other services appear here once set up in Accounts and keys.']);
    const card = screen.getByRole('combobox', { name: 'Notes' }).closest('.lineup-stage') as HTMLElement;
    expect(within(card).getByText('Needs a key')).toBeInTheDocument();
    expect(screen.getByText('Add an OpenAI key in Accounts and keys to have notes written.')).toBeInTheDocument();
  });

  // Owner, 2026-11-17: the notes card's choice is drawn like the other stages' (icon, name, a line under it), its
  // lines about writing notes, not about what the providers do in a session.
  it('draws its choices like the other stages: an icon, the name, a line about writing notes', () => {
    baseSelect.rich = true;
    openAiKey();
    try {
      render(<LineUpCategory locked={false} />);
      const select = screen.getByRole('combobox', { name: 'Notes' });
      expect(select).toHaveClass('provider-select');
      const kizuna = within(select).getByRole('option', { name: /^Kizuna AI/ });
      const openai = within(select).getByRole('option', { name: /^OpenAI(?!-Compatible)/ });
      expect(kizuna.querySelector('.provider-select__icon')).not.toBeNull();
      expect(openai.querySelector('.provider-select__icon')).not.toBeNull();
      expect(kizuna.querySelector('.provider-select__description')).toHaveTextContent('OpenAI writes the notes through Kizuna AI, paid from your balance.');
      expect(openai.querySelector('.provider-select__description')).toHaveTextContent('Writes the notes with your own OpenAI key.');
    } finally {
      baseSelect.rich = false;
    }
  });

  it('is not in the extension', () => {
    env.electron = false;
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByRole('combobox', { name: 'Notes' })).toBeNull();
  });

  // The extension has no notes card and writes no notes: with an OpenAI key stored, OpenAI's text model still
  // translates there, so the notes' readiness check must not run (it would list the models and send a probe).
  it('runs no notes readiness check in the extension, though an OpenAI key is stored', async () => {
    env.electron = false;
    authState.signedIn = false;
    openAiKey();
    render(<LineUpCategory locked={false} />);
    await settle();
    expect(screen.queryByRole('combobox', { name: 'Notes' })).toBeNull();
    expect(notesCheck.asked).toEqual([]);
  });
  // Text models, part C: Gemini's text model and a compatible service write the notes too.
  it("offers Gemini's text model with its key and its line; a choice sets the notes stage and checks it", async () => {
    baseSelect.rich = true;
    geminiKey();
    try {
      render(<LineUpCategory locked={false} />);
      const values = within(screen.getByRole('combobox', { name: 'Notes' })).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
      // OpenAI has no key and the compatible service no address: left out, the list's last line (not a choice) says so (owner, 2026-12-08).
      expect(values).toEqual(['kizunaai_openai', 'gemini_text', '__footer__']);
      const gemini = within(screen.getByRole('combobox', { name: 'Notes' })).getByRole('option', { name: /^Gemini Text Model/ });
      expect(gemini.querySelector('.provider-select__description')).toHaveTextContent('Writes the notes with your own Gemini key.');
    } finally {
      baseSelect.rich = false;
    }
    fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: 'gemini_text' } });
    await waitFor(() => expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, summarisation: 'gemini_text' }));
    await waitFor(() => expect(notesCheck.asked).toEqual(['gemini_text']));
  });

  it("says a notes model or reasoning the service refuses on the card, in the service's words: Not ready", () => {
    geminiKey();
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'gemini_text' }, stored: true });
    notesCheck.answer.gemini_text = { state: 'not-ready', code: 'refused', reason: "Unsupported value: 'reasoning_effort' does not support 'high'." };
    render(<LineUpCategory locked={false} />);
    expect(within(notesCard()).getByText('Not ready')).toBeInTheDocument();
    expect(within(notesCard()).getByRole('status')).toHaveTextContent("Unsupported value: 'reasoning_effort' does not support 'high'.");
    cleanup();
    notesCheck.answer.gemini_text = { state: 'ready', models: [] };
    render(<LineUpCategory locked={false} />);
    expect(within(notesCard()).getByText('Ready')).toBeInTheDocument();
    expect(within(notesCard()).queryByRole('status')).toBeNull();
  });

  it('a compatible service chosen with no address needs one, and leads to its row', () => {
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai_compatible' }, stored: true });
    useProviderStore.setState({ entries: { openai_compatible: { settings: TEXT_MODEL_DEFAULTS, credentials: { baseUrl: '', apiKey: '' }, pair: { source: 'ja', target: 'en' } } } as never });
    render(<LineUpCategory locked={false} />);
    expect(screen.getByRole('combobox', { name: 'Notes' })).toHaveValue('openai_compatible');
    // Review: the card says how to have notes written, as it does for OpenAI with no key.
    expect(within(notesCard()).getByText("Add the compatible service's address in Accounts and keys to have notes written.")).toBeInTheDocument();
    fireEvent.click(within(notesCard()).getByRole('button', { name: 'Needs an address' }));
    expect(useSettingsStore.getState().settingsNavigationTarget).toBe('provider:openai_compatible');
    expect(notesCheck.asked).toEqual([]);
    cleanup();
    useProviderStore.setState({ entries: { openai_compatible: { settings: TEXT_MODEL_DEFAULTS, credentials: { baseUrl: 'http://localhost:11434/v1', apiKey: '' }, pair: { source: 'ja', target: 'en' } } } as never });
    render(<LineUpCategory locked={false} />);
    expect(within(notesCard()).queryByText(/address in Accounts and keys/)).toBeNull();
  });

  // Review: Gemini's text model chosen with no key said so by its state alone.
  it("Gemini's text model chosen with no key: needs a key, and the card says where to add one", () => {
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'gemini_text' }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.getByRole('combobox', { name: 'Notes' })).toHaveValue('gemini_text');
    expect(within(notesCard()).getByRole('button', { name: 'Needs a key' })).toBeInTheDocument();
    expect(within(notesCard()).getByText('Add a Gemini key in Accounts and keys to have notes written.')).toBeInTheDocument();
    expect(within(notesCard()).queryByText(/OpenAI key/)).toBeNull();
    cleanup();
    geminiKey();
    render(<LineUpCategory locked={false} />);
    expect(within(notesCard()).queryByText(/Gemini key in Accounts/)).toBeNull();
  });

  it("folds the service's notes model and reasoning under the choice: Automatic and Medium by default, a choice its own", async () => {
    openAiKey();
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai' }, stored: true });
    render(<LineUpCategory locked={false} />);
    const fold = within(notesCard()).getByRole('button', { name: 'OpenAI Text Model options' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(fold);
    const model = within(notesCard()).getByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(within(model).getAllByRole('option').map((o) => o.textContent)).toEqual(['Automatic (gpt-6-luna)', 'gpt-5-mini', 'gpt-6-luna']));
    const reasoning = within(notesCard()).getByRole('combobox', { name: 'Reasoning effort' });
    expect(reasoning).toHaveValue('medium');
    fireEvent.change(reasoning, { target: { value: 'high' } });
    expect((useProviderStore.getState().entries.openai_text?.settings as typeof TEXT_MODEL_DEFAULTS).notesReasoning).toEqual({ level: 'high', typed: '' });
    expect((useProviderStore.getState().entries.openai_text?.settings as typeof TEXT_MODEL_DEFAULTS).translationReasoning).toEqual(TEXT_MODEL_DEFAULTS.translationReasoning);
  });

  it('has no options to fold for Kizuna AI, and none during a session that can be changed', () => {
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'kizunaai_openai' }, stored: true });
    const first = render(<LineUpCategory locked={false} />);
    expect(within(notesCard()).queryByRole('button', { name: /options$/ })).toBeNull();
    first.unmount();
    openAiKey();
    useLineUpStore.setState({ lineUp: { ...soniox, summarisation: 'openai' }, stored: true });
    render(<LineUpCategory locked />);
    fireEvent.click(within(notesCard()).getByRole('button', { name: 'OpenAI Text Model options' }));
    expect(within(notesCard()).getByRole('combobox', { name: 'Reasoning effort' })).toBeDisabled();
  });
});

// Owner, 2026-12-09: where the native engine is offered, the WASM/WebGPU engine is no longer updated. One notice at the
// top of the line-up says so while a stage the switch can move is on it, and one press moves those stages to the native
// engine, as choosing it in each card would; nothing is downloaded, the cards then say what the native engine needs.
describe('the notice that leads from the WASM/WebGPU engine to the native one', () => {
  const ALL_WASM = { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference', summarisation: null };
  const voice = (language: string) => ({ id: `tts-${language}`, name: `tts-${language}`, languages: [language], recommended: true, tiers: [], order: 0, repo: `org/tts-${language}`, kind: 'tts' as const });
  const NOTICE = 'This device (WASM/WebGPU) is no longer updated. This device (Native) is faster and can use more recognition models.';
  const SWITCH = 'Switch to This device (Native)';
  const { installBundle, download } = useNativeModelStore.getState();
  const notice = () => document.getElementById('lineup-local-engine-section');
  beforeEach(() => {
    // This machine has an engine built for it, not installed yet; its catalog is empty until it is.
    useNativeModelStore.setState({ bundleStatus: 'absent', catalog: {}, installBundle: vi.fn(async () => {}), download: vi.fn(async () => {}) });
    useProviderStore.setState({ intent: { source: 'ja', target: 'en' }, legs: ['speaker'] });
    runsOn('local_inference');
  });
  afterEach(() => {
    useNativeModelStore.setState({ bundleStatus: 'unknown', catalog: {}, installBundle, download });
    useProviderStore.setState({ intent: undefined, legs: ['speaker'] });
  });

  it('says so once, at the top of the line-up, while stages are on it', () => {
    useLineUpStore.setState({ lineUp: ALL_WASM, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    const box = notice()!;
    expect(box).toHaveTextContent(NOTICE);
    expect(within(box).getByRole('button', { name: SWITCH })).toBeEnabled();
    const list = document.getElementById('lineup-section')!;
    expect(list.contains(box)).toBe(true);
    const firstCard = list.querySelector('.lineup-stage')!;
    expect(box.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('moves every stage it can to the native engine with one press, each a choice counted as one, and downloads nothing', async () => {
    useNativeModelStore.setState({ catalog: { 'tts-en': voice('en') } });
    useLineUpStore.setState({ lineUp: ALL_WASM, stored: true });
    render(<LineUpCategory locked={false} />);
    fireEvent.click(screen.getByRole('button', { name: SWITCH }));
    await waitFor(() => expect(useLineUpStore.getState().lineUp).toMatchObject({ transcription: 'local_native', translation: 'local_native', speech: 'local_native' }));
    await waitFor(() => expect(tracked).toHaveLength(3));
    expect(tracked.map(([name, props]) => [name, (props as { stage: string; from: string; to: string }).stage, (props as { from: string }).from, (props as { to: string }).to])).toEqual([
      ['lineup_changed', 'transcription', 'local_inference', 'local_native'],
      ['lineup_changed', 'translation', 'local_inference', 'local_native'],
      ['lineup_changed', 'speech', 'local_inference', 'local_native'],
    ]);
    expect(useNativeModelStore.getState().installBundle).not.toHaveBeenCalled();
    expect(useNativeModelStore.getState().download).not.toHaveBeenCalled();
    await waitFor(() => expect(notice()).toBeNull());
  });

  it('moves only the stages on that engine: Bing and Edge stay', async () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    fireEvent.click(screen.getByRole('button', { name: SWITCH }));
    await waitFor(() => expect(useLineUpStore.getState().lineUp).toMatchObject({ transcription: 'local_native', translation: 'bing', speech: 'edge' }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(tracked).toHaveLength(1);
  });

  it('leaves speech where no native voice is known for each language the session speaks into, and is gone once nothing else is left', async () => {
    // Both sides are read aloud: English and Japanese; the native engine has an English voice only.
    useNativeModelStore.setState({ catalog: { 'tts-en': voice('en') } });
    useProviderStore.setState({ legs: ['speaker', 'participant'] });
    useLineUpStore.setState({ lineUp: ALL_WASM, stored: true });
    render(<LineUpCategory locked={false} />);
    fireEvent.click(screen.getByRole('button', { name: SWITCH }));
    await waitFor(() => expect(useLineUpStore.getState().lineUp).toMatchObject({ transcription: 'local_native', translation: 'local_native', speech: 'local_inference' }));
    await waitFor(() => expect(notice()).toBeNull());
  });

  it('says nothing for speech alone while no native voice is known (the engine not installed yet)', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'local_inference', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(notice()).toBeNull();
    expect(screen.queryByRole('button', { name: SWITCH })).toBeNull();
  });

  it('says nothing where this machine cannot run the native engine, nor before it is known whether it can', () => {
    useLineUpStore.setState({ lineUp: ALL_WASM, stored: true });
    for (const bundleStatus of ['unsupported', 'unknown'] as const) {
      useNativeModelStore.setState({ bundleStatus });
      const { unmount } = render(<LineUpCategory locked={false} />);
      expect(notice(), bundleStatus).toBeNull();
      unmount();
    }
  });

  it('says nothing in the extension, which has no native engine', () => {
    env.electron = false;
    useLineUpStore.setState({ lineUp: ALL_WASM, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(notice()).toBeNull();
  });

  it('says nothing when no stage is on the WASM/WebGPU engine', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_native', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(notice()).toBeNull();
  });

  it('during a session its button is disabled, as the line-up choices are', () => {
    useLineUpStore.setState({ lineUp: ALL_WASM, stored: true });
    render(<LineUpCategory locked />);
    expect(notice()).toHaveTextContent(NOTICE);
    expect(screen.getByRole('button', { name: SWITCH })).toBeDisabled();
  });
});

// #968's filter for the WebGPU recognizers: in "This device" transcription options, after its turn detection, and
// nowhere else (owner, 2026-12-15).
describe('languages and line-up — the WebGPU recognition filter', () => {
  const FILTER = 'Filter silence hallucinations and decode loops';
  const transcriptionCard = () => screen.getByRole('combobox', { name: 'Transcription' }).closest('.lineup-stage') as HTMLElement;
  afterEach(() => { useAudioStore.setState({ webgpuHallucinationFilter: true }); });

  it('is in This device transcription options, after the turn detection, on by default, and saved to the audio settings', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    useAudioStore.setState({ webgpuHallucinationFilter: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.queryByRole('switch', { name: FILTER })).toBeNull();
    fireEvent.click(within(transcriptionCard()).getByRole('button', { name: /options/ }));
    const toggle = within(transcriptionCard()).getByRole('switch', { name: FILTER });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    const tuning = document.getElementById('turn-detection-tuning-section')!;
    const section = document.getElementById('webgpu-hallucination-filter-section')!;
    expect(tuning.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(toggle);
    expect(useAudioStore.getState().webgpuHallucinationFilter).toBe(false);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('is locked during a session, as the rest of the line-up', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('local_inference');
    render(<LineUpCategory locked />);
    fireEvent.click(within(transcriptionCard()).getByRole('button', { name: /options/ }));
    fireEvent.click(within(transcriptionCard()).getByRole('switch', { name: FILTER }));
    expect(useAudioStore.getState().webgpuHallucinationFilter).toBe(true);
  });

  it('is not offered when another service transcribes, even with This device translating', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'local_inference', speech: 'edge', summarisation: null }, stored: true });
    runsOn('soniox');
    render(<LineUpCategory locked={false} />);
    for (const fold of screen.queryAllByRole('button', { name: /options$/ })) fireEvent.click(fold);
    expect(screen.queryByRole('switch', { name: FILTER })).toBeNull();
  });
});

describe('Optimize translation before speaking', () => {
  const LABEL = 'Optimize translation before speaking';
  it('is on the Translation card itself, outside the service options, whichever service translates', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    runsOn('soniox');
    const { unmount } = render(<LineUpCategory locked={false} />);
    const toggle = screen.getByRole('switch', { name: LABEL });
    expect(toggle.closest('.lineup-stage')).toBe(document.getElementById('lineup-translation-section'));
    expect(toggle.closest('.lineup-stage__options')).toBeNull();
    unmount();

    // One service for the transcription and the translation: the translation's part of the shared card.
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null }, stored: true });
    render(<LineUpCategory locked={false} />);
    expect(screen.getByRole('switch', { name: LABEL }).closest('.lineup-stage__part')).toBe(document.getElementById('lineup-translation-part-section'));
  });
});
