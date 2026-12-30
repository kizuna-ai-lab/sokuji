import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => ({ success: true }) }) },
}));

import '../../locales';
import { clearPreviewCache } from '../../lib/tts/previewCache';
import { mossProvider } from './provider';
import { DEFAULT_VOICES, MOSS_DEFAULTS, type MossSettings } from './settings';
import { clearMossVoices } from './voices';
import { MossSettingsView } from './MossSettings';
import { MossVoiceSummary } from './MossVoiceSummary';

const clip = vi.hoisted(() => vi.fn(async () => ({ audio: new Float32Array(1), sampleRate: 48000 })));
vi.mock('../../lib/tts/clip', () => ({ previewClip: clip }));

const LISTS: Record<string, unknown[]> = {};
const voice = (id: string, name: string) => ({ voice_id: id, name, gender: 'female', age_range: 'adult', preview_audio_url: `https://img.mosi.cn/${id}.wav`, voice_tags: [] });
let refuse: string | null = null;
const asked = vi.fn();

beforeEach(() => {
  clearMossVoices(); clearPreviewCache(); clip.mockClear(); asked.mockClear(); refuse = null;
  Object.assign(LISTS, { own: [voice('mine', 'My clone')], 'en-US': [voice('e1', 'Emma'), voice('e2', 'Eric')], 'ja-JP': [voice('j1', 'さくら')], 'ko-KR': [] });
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    const list = url.pathname.endsWith('/private') ? 'own' : url.searchParams.get('language')!;
    asked(list);
    if (list === refuse) return new Response('{}', { status: 400 });
    return new Response(JSON.stringify({ data: LISTS[list], has_more: false }), { status: 200 });
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const update = vi.fn();
const auth = { signedIn: false, getToken: async () => null };
function show(o: { settings?: Partial<MossSettings>; pair?: { source: string; target: string }; key?: string; participantSpeaks?: boolean; disabled?: boolean } = {}) {
  update.mockClear();
  render(<MossSettingsView settings={{ ...MOSS_DEFAULTS, ...o.settings }} update={update} pair={o.pair ?? { source: 'ja', target: 'en' }} disabled={o.disabled}
    legs={['speaker', 'participant']} participantSpeaks={o.participantSpeaks ?? false} account={{ credentials: { apiKey: o.key ?? 'k' }, auth } as never} />);
}
const triggers = () => screen.getAllByRole('button', { expanded: false }).map((b) => b.textContent);
const openFirst = () => fireEvent.click(screen.getAllByRole('button', { expanded: false })[0]);

describe('MOSS as a provider', () => {
  it('takes one key, trimmed, and names it when missing', () => {
    expect(mossProvider.credentials.read({ apiKey: ' k\n' }, auth)).toEqual({ apiKey: 'k' });
    expect(mossProvider.credentials.read({ apiKey: ' ' }, auth)).toHaveProperty('missing');
  });

  it('is offered on the desktop and in the extension, on the speech card', () => {
    expect(mossProvider.platforms).toEqual(['electron', 'extension']);
    expect(mossProvider.settingsStages).toEqual([['speech']]);
    expect(mossProvider.sites).toEqual(['https://api.moss.cn/*', 'https://img.mosi.cn/*']);
  });

  it('names the voice of each leg from the language it hears', () => {
    const all = { settings: { ...MOSS_DEFAULTS, voices: { en: { id: 'e1', name: 'Emma' } } }, update, pair: { source: 'ja', target: 'en' } };
    const { container } = render(<><MossVoiceSummary {...all} leg="speaker" />/<MossVoiceSummary {...all} leg="participant" /></>);
    expect(container.textContent).toBe(`Emma/${DEFAULT_VOICES.ja.name}`);
  });
});

describe("MOSS's options", () => {
  it('offers the two models, the faster one first', () => {
    show();
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect([...model.querySelectorAll('option')].map((x) => x.textContent)).toEqual(['MOSS TTS 2.0 Flash (faster)', 'MOSS TTS 2.0 Pro']);
    fireEvent.change(model, { target: { value: 'moss-tts-2.0-pro-preview' } });
    expect(update).toHaveBeenCalledWith({ model: 'moss-tts-2.0-pro-preview' });
  });

  it('keeps a voice by the language it reads, with its name', async () => {
    show({ settings: { voices: { ja: { id: 'j1', name: 'さくら' } } } });
    await waitFor(() => expect(asked).toHaveBeenCalledWith('en-US'));
    openFirst();
    fireEvent.click(await screen.findByRole('button', { name: 'Emma' }));
    expect(update).toHaveBeenCalledWith({ voices: { ja: { id: 'j1', name: 'さくら' }, en: { id: 'e1', name: 'Emma' } } });
  });

  it("lists the account's own voices apart, and a row for my side only when it is read aloud", async () => {
    show({ participantSpeaks: true });
    expect(screen.getByText('Translation the other side hears (English)')).toBeInTheDocument();
    expect(screen.getByText('Translation I hear (Japanese)')).toBeInTheDocument();
    openFirst();
    expect(await screen.findByRole('button', { name: 'My clone' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Custom voices/ })).toBeInTheDocument();
    cleanup();
    show();
    expect(screen.queryByText('Translation I hear (Japanese)')).toBeNull();
  });

  it('keeps a voice that is no longer listed as the choice, by its name', async () => {
    show({ settings: { voices: { en: { id: 'gone', name: 'Old friend' } } } });
    await waitFor(() => expect(asked).toHaveBeenCalledWith('en-US'));
    openFirst();
    await screen.findByRole('button', { name: 'Emma' });
    fireEvent.click(screen.getByRole('button', { expanded: true }));
    expect(triggers()[0]).toContain('Old friend');
    expect(update).not.toHaveBeenCalled();
  });

  it.each(['ko', 'th'])('lists the English voices for %s and says so', async (target) => {
    show({ pair: { source: 'ja', target } });
    expect(await screen.findByText(/MOSS has no voices made for this language/)).toBeInTheDocument();
    openFirst();
    fireEvent.click(await screen.findByRole('button', { name: 'Eric' }));
    expect(update).toHaveBeenCalledWith({ voices: { [target]: { id: 'e2', name: 'Eric' } } });
  });

  it("does not call the account's own voice an English one", async () => {
    show({ pair: { source: 'ja', target: 'it' }, settings: { voices: { it: { id: 'mine', name: 'My clone' } } } });
    await waitFor(() => expect(asked).toHaveBeenCalledWith('en-US'));
    await waitFor(() => expect(screen.queryByText(/MOSS has no voices made for this language/)).toBeNull());
  });

  it('does not call a voice the list lacks an English one', async () => {
    show({ pair: { source: 'ja', target: 'it' }, settings: { voices: { it: { id: 'gone', name: 'Old clone' } } } });
    await waitFor(() => expect(asked).toHaveBeenCalledWith('en-US'));
    openFirst();
    await screen.findByRole('button', { name: 'Emma' });
    expect(screen.queryByText(/MOSS has no voices made for this language/)).toBeNull();
  });

  it('says when voices did not come, and the refresh button asks again', async () => {
    refuse = 'en-US';
    show();
    await screen.findByText(/Some voices could not be loaded/);
    refuse = null;
    openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh voice list' }));
    expect(await screen.findByRole('button', { name: 'Emma' })).toBeInTheDocument();
    expect(screen.queryByText(/Some voices could not be loaded/)).toBeNull();
  });

  it("keeps the account's own voices that came before a page of them failed", async () => {
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      if (!url.pathname.endsWith('/private')) return new Response(JSON.stringify({ data: LISTS['en-US'], has_more: false }));
      if (url.searchParams.has('after')) return new Response('{}', { status: 400 });
      return new Response(JSON.stringify({ data: LISTS.own, has_more: true, next_cursor: 'c1' }));
    });
    show();
    await screen.findByText(/Some voices could not be loaded/);
    openFirst();
    expect(screen.getByRole('button', { name: 'My clone' })).toBeInTheDocument();
  });

  it("plays MOSS's own sample, fetched once", async () => {
    show();
    openFirst();
    await screen.findByRole('button', { name: 'Emma' });
    const play = () => screen.getAllByRole('button', { name: 'Play' })[1];
    fireEvent.click(play());
    await waitFor(() => expect(clip).toHaveBeenCalledTimes(1));
    expect(clip).toHaveBeenCalledWith({ url: 'https://img.mosi.cn/e1.wav', name: 'Emma', scope: 'MOSS' }, expect.anything());
  });

  it('asks MOSS nothing without a key, and still names the voice that would read', () => {
    show({ key: '' });
    expect(asked).not.toHaveBeenCalled();
    expect(triggers()[0]).toContain(DEFAULT_VOICES.en.name);
  });
});
