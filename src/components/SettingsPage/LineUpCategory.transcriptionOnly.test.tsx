// Transcription only on the Line-up tab (spec §8.1-8.3, owner, 2026-12-08): no switch of its own, the translation and
// speech cards "not used", the transcription list cut to services that transcribe alone, a stored transcriber that
// cannot, and the sentence above the tabs keeping only who speaks what.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act } from '@testing-library/react';

vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isKizunaAIEnabled: () => true, isElectron: () => true, isExtension: () => false,
}));
vi.mock('../../utils/supportsBaseSelect', () => ({ supportsBaseSelect: () => false }));
vi.mock('../Settings/sections/SpeechSection', () => ({ SpeechSection: () => <div id="turn-detection-section" /> }));
vi.mock('./LocalVoices', () => ({ LocalVoices: () => <div /> }));
vi.mock('../providers/ProviderOwnSettings', () => ({
  ProviderEngine: () => <div />,
  ProviderOwnSettings: () => <div />,
  ProviderTurnDetectionControls: () => <div />,
}));
vi.mock('../../providers/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/registry')>();
  return { ...actual, presentProviders: () => actual.RELEASED };
});
vi.mock('../providers/useAuthContext', () => ({ useAuthContext: () => ({ signedIn: true, getToken: async () => null }) }));
vi.mock('../../lib/notes/notesPricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/notes/notesPricing')>()),
  useNotesPricing: () => null,
}));
vi.mock('../../lib/analytics', () => ({ useAnalytics: () => ({ trackEvent: () => {} }) }));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => null }));

import { LineUpCategory } from './LineUpCategory';
import { SessionSentence } from './SessionSentence';
import { RELEASED } from '../../providers/registry';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import useSettingsStore from '../../stores/settingsStore';
import useAudioStore from '../../stores/audioStore';
import { useRoutingStore } from '../../stores/routingStore';

const SOON = 'This session only transcribes. Turn Translate back on above to translate.';
// Soniox transcribes; Bing translates and Edge speaks: three cards, one per stage.
const apart = { transcription: 'soniox', translation: 'bing', speech: 'edge', summarisation: null };
const on = (lineUp: Record<string, unknown> = apart) => useLineUpStore.setState({ lineUp: { ...lineUp, transcriptionOnly: true } as never, stored: true });
const entry = (id: string, credentials: Record<string, string> = {}) => ({
  settings: RELEASED.find((p) => p.id === id)!.settings.defaults, credentials, pair: { source: 'en', target: 'ja' },
});
const card = (name: string) => screen.getByRole('combobox', { name }).closest('.lineup-stage') as HTMLElement;
const texts = (name: string) => within(screen.getByRole('combobox', { name })).getAllByRole('option').map((o) => o.textContent ?? '');

beforeEach(() => {
  runsOn('soniox');
  useProviderStore.setState({
    entries: { soniox: entry('soniox', { apiKey: 'k' }), bing: entry('bing'), edge: entry('edge'), local_inference: entry('local_inference'), kizunaai_qwen: entry('kizunaai_qwen') } as never,
    readiness: {},
  });
  useLineUpStore.setState({ lineUp: apart, stored: true, locked: false });
  useSettingsStore.setState({ settingsNavigationTarget: null, textOnly: false });
  useAudioStore.setState({ mode: 'speaker', otherSide: 'meeting' });
  useRoutingStore.setState({ participantSpeech: null });
});
afterEach(() => cleanup());

describe('transcription only on the Line-up tab', () => {
  it('has no switch of its own: Translate on the drawing turns it on, and the cards follow', async () => {
    render(<LineUpCategory locked={false} />);
    // Its one switch is the Translation card's own: it optimizes, it does not turn translation on.
    expect(screen.getAllByRole('switch').map((e) => e.getAttribute('aria-label'))).toEqual(['Optimize translation before speaking']);
    expect(screen.queryByText(SOON)).toBeNull();
    await act(async () => { await useLineUpStore.getState().setTranscriptionOnly(true); });
    expect(screen.getAllByText(SOON)).toHaveLength(2);
    await act(async () => { await useLineUpStore.getState().setTranscriptionOnly(false); });
    expect(screen.queryByText(SOON)).toBeNull();
  });

  it('on: the translation and speech cards say "Not used this time" and how to translate again; their selects stay usable and keep their choices', () => {
    on();
    render(<LineUpCategory locked={false} />);
    for (const name of ['Translation', 'Speech']) {
      const c = card(name);
      expect(within(c).getByText('Not used this time')).toBeTruthy();
      expect(within(c).getByText(SOON)).toBeTruthy();
      const select = within(c).getByRole('combobox', { name }) as HTMLSelectElement;
      expect(select.disabled).toBe(false);
    }
    expect((screen.getByRole('combobox', { name: 'Translation' }) as HTMLSelectElement).value).toBe('bing');
    expect((screen.getByRole('combobox', { name: 'Speech' }) as HTMLSelectElement).value).toBe('edge');
    // The transcription card is the one in use.
    expect(within(card('Transcription')).queryByText('Not used this time')).toBeNull();
    expect(within(card('Transcription')).queryByText(SOON)).toBeNull();
    // Nothing was cleared by the switch.
    expect(useLineUpStore.getState().lineUp).toMatchObject({ translation: 'bing', speech: 'edge' });
  });

  it('on: a choice in the translation list still goes through today\'s choose()', async () => {
    on();
    render(<LineUpCategory locked={false} />);
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Translation' }), { target: { value: 'local_inference' } }); });
    expect(useLineUpStore.getState().lineUp).toMatchObject({ translation: 'local_inference', transcriptionOnly: true });
  });

  it('on: the transcription list offers only services that transcribe alone', () => {
    on();
    render(<LineUpCategory locked={false} />);
    const list = texts('Transcription').filter((t) => !t.startsWith('Other services'));
    expect([...list].sort()).toEqual(['KizunaAI (Soniox)', 'Soniox', 'This device (Native)', 'This device (WASM/WebGPU) (No longer updated)']);
    expect(list.some((t) => t.includes('Qwen') || t.includes('OpenAI'))).toBe(false);
    // Off: the whole list again.
    act(() => useLineUpStore.setState({ lineUp: apart as never }));
    const all = texts('Transcription');
    expect(all.some((t) => t.startsWith('KizunaAI (Qwen)'))).toBe(true);
  });

  it('on: a keyless own-key Soniox is not listed, as off', () => {
    useProviderStore.setState({ entries: { soniox: entry('soniox', { apiKey: '' }), local_inference: entry('local_inference') } as never });
    on({ ...apart, transcription: 'local_inference' });
    render(<LineUpCategory locked={false} />);
    expect(texts('Transcription').some((t) => t === 'Soniox' || t.startsWith('Soniox '))).toBe(false);
  });

  it('on: a current transcriber that cannot transcribe alone stays chosen and listed, and says so', () => {
    on({ transcription: 'kizunaai_qwen', translation: 'kizunaai_qwen', speech: 'kizunaai_qwen', summarisation: null });
    render(<LineUpCategory locked={false} />);
    const select = screen.getByRole('combobox', { name: /Transcription/ }) as HTMLSelectElement;
    expect(select.value).toBe('kizunaai_qwen');
    expect(within(select).getAllByRole('option').some((o) => (o as HTMLOptionElement).value === 'kizunaai_qwen')).toBe(true);
    // The others are cut to the ones that can.
    expect(within(select).getAllByRole('option').some((o) => (o as HTMLOptionElement).value === 'openai')).toBe(false);
    const joint = select.closest('.lineup-stage') as HTMLElement;
    expect(within(joint).getAllByText('This service cannot transcribe on its own.')).toHaveLength(1);
    // The card holds transcription and translation: the translation part is not used this time, the transcription part is.
    expect(within(joint).getAllByText('Not used this time')).toHaveLength(1);
    expect(within(joint).getAllByText(SOON)).toHaveLength(1);
    // The speech card beside it says the same.
    expect(within(card('Speech')).getAllByText('Not used this time')).toHaveLength(1);
    expect(within(card('Speech')).getAllByText(SOON)).toHaveLength(1);
    // Sokuji never switches it.
    expect(useLineUpStore.getState().lineUp?.transcription).toBe('kizunaai_qwen');
  });

  // Spec 2026-12-12 per-side Translate §6.4: the sides that run in the mode count; one side off restricts the
  // transcribers, and translation and speech say whose words they serve.
  describe('one side only transcribing', () => {
    const MINE_OFF = { transcriptionOnly: false, translateBySide: { speaker: false, participant: true } };
    const THEIRS_OFF = { transcriptionOnly: false, translateBySide: { speaker: true, participant: false } };
    const sides = (over: Record<string, unknown>, lineUp: Record<string, unknown> = apart) => useLineUpStore.setState({ lineUp: { ...lineUp, ...over } as never, stored: true });
    const FOR_ME = 'Used only for what I say this time.';
    const FOR_THEM = 'Used only for what the other side says this time.';

    it('Both, my side off: translation and speech in use, for what the other side says; transcribers cut to those that work alone', () => {
      useAudioStore.setState({ mode: 'both' });
      sides(MINE_OFF);
      useRoutingStore.setState({ participantSpeech: true });
      render(<LineUpCategory locked={false} />);
      for (const name of ['Translation', 'Speech']) {
        expect(within(card(name)).queryByText('Not used this time'), name).toBeNull();
        expect(within(card(name)).getByText(FOR_THEM), name).toBeTruthy();
      }
      expect(screen.queryByText(FOR_ME)).toBeNull();
      expect(within(card('Transcription')).queryByText(FOR_THEM)).toBeNull();
      expect(texts('Transcription').some((t) => t.startsWith('KizunaAI (Qwen)'))).toBe(false);
    });

    it('Both, the other side off: for what I say', () => {
      useAudioStore.setState({ mode: 'both' });
      sides(THEIRS_OFF);
      render(<LineUpCategory locked={false} />);
      expect(within(card('Translation')).getByText(FOR_ME)).toBeTruthy();
      expect(screen.queryByText(FOR_THEM)).toBeNull();
    });

    it('says it once a card: on a joint card its translation part, not its transcription', () => {
      useAudioStore.setState({ mode: 'both' });
      // Soniox: transcription and translation share a card, speech has its own.
      sides(MINE_OFF, { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null });
      useRoutingStore.setState({ participantSpeech: true });
      render(<LineUpCategory locked={false} />);
      expect(screen.getAllByText(FOR_THEM)).toHaveLength(2);
      expect(within(document.querySelector('#lineup-translation-part-section') as HTMLElement).getByText(FOR_THEM)).toBeTruthy();
      expect(within(document.querySelector('#lineup-transcription-part-section') as HTMLElement).queryByText(FOR_THEM)).toBeNull();
      expect(within(card('Speech')).getByText(FOR_THEM)).toBeTruthy();
    });

    it('a side the mode does not use counts for nothing: Me with the other side off is a whole session as before', () => {
      sides(THEIRS_OFF);
      render(<LineUpCategory locked={false} />);
      expect(screen.queryByText('Not used this time')).toBeNull();
      expect(screen.queryByText(FOR_ME)).toBeNull();
      expect(texts('Transcription').some((t) => t.startsWith('KizunaAI (Qwen)'))).toBe(true);
    });

    it('Me with my side off: the session only transcribes', () => {
      sides(MINE_OFF);
      render(<LineUpCategory locked={false} />);
      for (const name of ['Translation', 'Speech']) expect(within(card(name)).getByText('Not used this time'), name).toBeTruthy();
      expect(screen.getAllByText(SOON)).toHaveLength(2);
    });

    // Spec §6.4: switching mode can put a running side off under a transcriber that cannot work alone; turning that
    // side back on clears it.
    it('a transcriber that cannot work alone, my side off and stored in Other mode, is refused once Both runs it; my side on clears it', async () => {
      useAudioStore.setState({ mode: 'participant' });
      sides(MINE_OFF, { transcription: 'kizunaai_qwen', translation: 'kizunaai_qwen', speech: 'kizunaai_qwen', summarisation: null });
      render(<LineUpCategory locked={false} />);
      expect(screen.queryByText('This service cannot transcribe on its own.')).toBeNull();
      act(() => useAudioStore.setState({ mode: 'both' }));
      expect(screen.getAllByText('This service cannot transcribe on its own.')).toHaveLength(1);
      await act(async () => { await useLineUpStore.getState().setSideTranslate('speaker', true); });
      expect(screen.queryByText('This service cannot transcribe on its own.')).toBeNull();
    });
  });

  describe('the sentence above the tabs', () => {
    const words = () => ({
      selects: screen.getAllByRole('combobox') as HTMLSelectElement[],
      hearOrRead: (screen.queryAllByRole('combobox') as HTMLSelectElement[]).filter((s) => [...s.options].some((o) => o.value === 'hear')),
    });

    it('Me: "I speak" and its language only, no hear or read word, no target language', () => {
      on();
      render(<SessionSentence locked={false} />);
      expect(screen.getByLabelText('I speak')).toBeTruthy();
      expect(words().hearOrRead).toHaveLength(0);
      expect(words().selects).toHaveLength(1);
    });

    it('Both: also "they speak" with the transcriber\'s languages, and still no hear or read word', () => {
      useAudioStore.setState({ mode: 'both' });
      on();
      render(<SessionSentence locked={false} />);
      expect(screen.getByLabelText('I speak')).toBeTruthy();
      const theirs = screen.getByLabelText('they speak') as HTMLSelectElement;
      expect(words().hearOrRead).toHaveLength(0);
      // The transcriber's own source languages: Soniox's, not a translator's targets.
      expect([...theirs.options].some((o) => o.value === 'ja')).toBe(true);
      expect([...theirs.options].some((o) => o.value === 'auto')).toBe(false);
    });

    it('Other: only the other side\'s language', () => {
      useAudioStore.setState({ mode: 'participant' });
      on();
      render(<SessionSentence locked={false} />);
      expect(screen.getByLabelText('they speak')).toBeTruthy();
      expect(screen.queryByLabelText('I speak')).toBeNull();
      expect(words().hearOrRead).toHaveLength(0);
      expect(words().selects).toHaveLength(1);
    });

    it('off: today\'s sentence, with the hear or read word', () => {
      render(<SessionSentence locked={false} />);
      expect(words().hearOrRead.length).toBeGreaterThan(0);
    });

    // Spec 2026-12-12 per-side Translate §6.5: each side's part follows its own switch.
    describe('one side off', () => {
      const sideOff = (side: 'speaker' | 'participant') => useLineUpStore.setState({
        lineUp: { ...apart, transcriptionOnly: false, translateBySide: { speaker: side !== 'speaker', participant: side !== 'participant' } } as never,
        stored: true,
      });
      const theirRow = () => screen.queryByTestId('language-their-row');

      it('Me with my side off: folded to "I speak" alone', () => {
        sideOff('speaker');
        render(<SessionSentence locked={false} />);
        expect(screen.getByLabelText('I speak')).toBeTruthy();
        expect(words().hearOrRead).toHaveLength(0);
        expect(words().selects).toHaveLength(1);
      });

      it('Me with the other side off: today\'s sentence, as their side does not run', () => {
        sideOff('participant');
        render(<SessionSentence locked={false} />);
        expect(words().hearOrRead).toHaveLength(1);
      });

      it('Other with the other side off: folded to "they speak" alone', () => {
        useAudioStore.setState({ mode: 'participant' });
        sideOff('participant');
        render(<SessionSentence locked={false} />);
        expect(screen.getByLabelText('they speak')).toBeTruthy();
        expect(words().hearOrRead).toHaveLength(0);
        expect(words().selects).toHaveLength(1);
      });

      it('Both with my side off: "I speak" alone in my row; their row keeps my hear or read word', () => {
        useAudioStore.setState({ mode: 'both' });
        sideOff('speaker');
        render(<SessionSentence locked={false} />);
        expect(screen.getByLabelText('I speak')).toBeTruthy();
        expect(words().hearOrRead).toHaveLength(1);
        expect(theirRow()!.contains(words().hearOrRead[0])).toBe(true);
      });

      it('Both with the other side off: my row keeps their hear or read word; their row says only what they speak', () => {
        useAudioStore.setState({ mode: 'both' });
        sideOff('participant');
        render(<SessionSentence locked={false} />);
        expect(words().hearOrRead).toHaveLength(1);
        expect(theirRow()!.contains(words().hearOrRead[0])).toBe(false);
        expect(within(theirRow()!).getAllByRole('combobox')).toHaveLength(1);
        expect(within(theirRow()!).getByText('they speak')).toBeTruthy();
      });
    });
  });
});
