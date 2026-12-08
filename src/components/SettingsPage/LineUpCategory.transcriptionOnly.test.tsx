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
    expect(screen.queryByRole('switch')).toBeNull();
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
  });
});
