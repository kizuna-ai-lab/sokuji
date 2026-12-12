/**
 * Tests for NativeVoiceSection — the native adapter over the generalized
 * VoiceLibrarySection. It composes a VoiceLibrarySection from `builtinVoices`
 * + the injected `store`'s custom voices, wiring import/record/rename/delete
 * to the store and surfacing capture errors inline. (The old speaker-id
 * slider for a `builtin === 'range'` capability died with the ONNX backends
 * that were its only producers — Task 5's catalog rewire onto native_tts,
 * swept out of this component in Task 7 — R4.)
 *
 * The real VoiceLibrarySection is used (not mocked) so these tests also
 * exercise the capability wiring (dropdown presentation, upload-only vs
 * record+upload) end to end; VoiceLibrarySection's own internals are covered
 * by VoiceLibrarySection.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import NativeVoiceSection, { validateVoiceClip } from './NativeVoiceSection';
import { VoiceCaptureError, type NativeVoiceStore } from '../../../lib/local-inference/native/nativeVoiceStores';
import { VoiceImportError } from '../../../lib/local-inference/voiceStorage';
import { createPreviewTts } from '../../../lib/local-inference/native/nativePreviewTts';
import { clearPreviewCache } from '../../../lib/tts/previewCache';
import { PREVIEW_SAMPLES } from '../../../lib/tts/previewSample';

// The native preview synthesis path (Task 6) is exercised on its own
// (nativePreviewTts.test.ts, at the method level against a fake
// NativeTtsClient). Here it's a seam: NativeVoiceSection.handlePreview only
// ever calls createPreviewTts() once and drives the returned handle, so
// mocking the whole module is the established way to observe that without
// standing up a fake sidecar connection (mirrors nativeModelStore's own
// "thin wrappers... so the renderer can mock it in tests" precedent).
vi.mock('../../../lib/local-inference/native/nativePreviewTts', () => ({
  createPreviewTts: vi.fn(),
}));

const builtinVoices = [
  { name: 'Ava', language: 'en', curated: true, unstable: false, default: true },
  { name: 'Bella', language: 'en', curated: true, unstable: false, default: false },
  { name: 'Adam', language: 'en', curated: false, unstable: true, default: false },
];

/** A minimal clip-store double (record + upload, throws VoiceCaptureError on invalid clips). */
function makeClipStore(overrides: Partial<NativeVoiceStore> = {}): NativeVoiceStore {
  return {
    kind: 'clip',
    capability: { importModes: ['record', 'upload'], accept: 'audio/*' },
    list: vi.fn().mockResolvedValue([]),
    onImport: vi.fn().mockResolvedValue(undefined),
    onRecord: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    resolveApply: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

const baseProps = {
  capability: { builtin: 'named' as const, custom: 'clip' as const },
  builtinVoices,
  selected: 'builtin:Ava',
  targetLanguage: 'en',
  isSessionActive: false,
  onSelect: vi.fn(),
  onCustomChanged: vi.fn(),
  ttsModelId: 'moss_tts_nano',
  ttsLanguages: ['en'],
};

/** A clip store with one eligible custom voice ("MyClone", id 1) whose
 *  resolveApply resolves a playable reference clip. */
function storeWithClip(overrides: Partial<NativeVoiceStore> = {}): NativeVoiceStore {
  return makeClipStore({
    list: vi.fn().mockResolvedValue([{ id: 1, name: 'MyClone' }]),
    resolveApply: vi.fn().mockResolvedValue({
      kind: 'clip', audio: new Float32Array([0.5, 0.6]), sampleRate: 16000, transcript: 'hi',
    }),
    ...overrides,
  });
}

/** Shared Web Audio stub — jsdom has no Web Audio API. Mirrors
 *  VoiceLibrarySection.test.tsx's own stubWebAudio, plus a `playedAudio()`
 *  accessor (not a shared helper anywhere in the codebase) so a test can
 *  assert on the actual samples handed to copyToChannel — the only way to
 *  tell "played the synthesis" apart from "played the clip" from outside. */
function stubWebAudio() {
  const mockSource: any = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null, buffer: null };
  let copied: Float32Array | null = null;
  const mockCtx: any = {
    state: 'running',
    resume: vi.fn().mockResolvedValue(undefined),
    destination: {},
    createBuffer: vi.fn(() => ({
      copyToChannel: vi.fn((data: Float32Array) => { copied = new Float32Array(data); }),
    })),
    createBufferSource: vi.fn(() => mockSource),
    close: vi.fn().mockResolvedValue(undefined),
  };
  (window as any).AudioContext = function AudioContext() { return mockCtx; };
  return { mockCtx, mockSource, playedAudio: () => copied };
}

// Opens the picker popover — the trigger is the one button with
// aria-expanded="false" before it opens (mirrors SonioxVoiceSection.test.tsx
// and VoiceLibrarySection.test.tsx's own openPicker helper).
const openPicker = () => fireEvent.click(screen.getByRole('button', { expanded: false }));

// Scopes a query to the grid: the picker's own TRIGGER button's accessible
// name is the concatenation of its value span and its subtitle span (e.g.
// "Ava en"), so an unscoped query meant for a row can match the trigger too.
const inGrid = () => within(screen.getByRole('grid'));

// See SonioxVoiceSection.test.tsx's copy of this: `role: 'dialog'` matters
// because /add a voice/i also matches the row button that opens the dialog.
const createDialog = () => screen.getByRole('dialog', { name: /add a voice/i });

// One alert, in the dialog that raised it. An unscoped alert query cannot
// tell "the user can read this" from "this is painted behind the modal".
const expectDialogAlert = (dialog: HTMLElement, pattern: RegExp) => {
  expect(within(dialog).getByRole('alert')).toHaveTextContent(pattern);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
};

// Finds a voice row by its own picker button's `aria-label` (the row's
// accessible NAME, not the gridcell wrapper's computed accessible name,
// which concatenates the label with the row's subtitle — see the "Three
// query traps" note this task's brief carries) and scopes further queries
// (▶, Rename, Delete) to it. Essential once a row's own name is not unique
// among BUTTON roles across the grid (e.g. every builtin preset is also
// previewable, so an unscoped "Play" query matches several rows at once).
const rowFor = (label: string | RegExp): HTMLElement =>
  inGrid().getByRole('button', { name: label }).closest('[role="row"]') as HTMLElement;

describe('validateVoiceClip', () => {
  it('rejects too-short, too-long, and silent clips; accepts a valid one', () => {
    expect(validateVoiceClip(new Float32Array(16000).fill(0.3), 16000)).toBe('too_short'); // 1s
    expect(validateVoiceClip(new Float32Array(16000 * 25).fill(0.3), 16000)).toBe('too_long'); // 25s
    expect(validateVoiceClip(new Float32Array(16000 * 5), 16000)).toBe('silent'); // 5s of zeros
    expect(validateVoiceClip(new Float32Array(16000 * 5).fill(0.3), 16000)).toBeNull();
  });
});

describe('NativeVoiceSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The preview cache (src/lib/tts/previewCache.ts) is a module-level
    // singleton so a synthesized preview survives a panel close/reopen --
    // several tests below preview the same (modelId, voice id, language,
    // speed) tuple, so a stale entry from an earlier test would otherwise
    // short-circuit the next one before it ever calls synthesize().
    clearPreviewCache();
  });

  it('renders nothing when the model has neither built-in nor custom voices', () => {
    const { container } = render(<NativeVoiceSection capability={{ builtin: 'none', custom: 'none' }}
      builtinVoices={[]} store={null} selected="" targetLanguage="en" onSelect={() => {}} onCustomChanged={() => {}}
      ttsModelId="m" ttsLanguages={['en']} />);
    expect(container).toBeEmptyDOMElement();
  });

  // Sophie on #888: Pocket TTS showed "No voice chosen" while the engine speaks with its first preset; MOSS-TTS-Nano
  // speaks with its own voice too. Only a model that cannot speak without a voice says nothing is chosen.
  it('says Default voice when nothing is chosen and the model speaks without one, No voice chosen when it cannot', () => {
    const { unmount } = render(<NativeVoiceSection {...baseProps} capability={{ builtin: 'named', custom: 'none' }} builtinVoices={[]}
      store={null} selected="" />);
    expect(screen.getByText('Default voice')).toBeInTheDocument();
    unmount();
    render(<NativeVoiceSection {...baseProps} capability={{ builtin: 'none', custom: 'clip', required: true }} builtinVoices={[]}
      store={makeClipStore()} selected="" />);
    expect(screen.getByText('No voice chosen')).toBeInTheDocument();
    expect(screen.queryByText('Default voice')).toBeNull();
  });

  // Review on #888: with the model not downloaded its voice list is empty, so a saved preset matched nothing and the
  // picker said "Default voice" while the setting still named that preset. Only an empty choice is the default.
  it('names a saved preset the list does not hold yet, instead of calling it the default', () => {
    render(<NativeVoiceSection {...baseProps} capability={{ builtin: 'named', custom: 'none' }} builtinVoices={[]}
      store={null} selected="builtin:Ava" />);
    expect(screen.getByText('Ava')).toBeInTheDocument();
    expect(screen.queryByText('Default voice')).toBeNull();
  });

  it('lists builtin voices and writes ttsVoice on select', async () => {
    const store = makeClipStore();
    const onSelect = vi.fn();
    render(<NativeVoiceSection {...baseProps} store={store} onSelect={onSelect} />);
    openPicker();
    fireEvent.click(await inGrid().findByRole('button', { name: 'Bella' }));
    expect(onSelect).toHaveBeenCalledWith('builtin:Bella');
  });

  it('uses the store capability for the dropdown import affordances (record + upload, audio)', async () => {
    const store = makeClipStore();
    render(<NativeVoiceSection {...baseProps} store={store} />);
    openPicker();
    fireEvent.click(await inGrid().findByRole('button', { name: /add a voice/i }));
    expect(screen.getByRole('button', { name: /record voice/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /import voice/i })).toBeInTheDocument();
  });

  it('rejects an invalid clip upload without storing it and surfaces a mapped error', async () => {
    const store = makeClipStore({
      onImport: vi.fn().mockRejectedValue(new VoiceCaptureError('too_short', 'Voice clip failed validation: too_short')),
    });
    const onCustomChanged = vi.fn();
    render(<NativeVoiceSection {...baseProps} store={store} onCustomChanged={onCustomChanged} />);
    openPicker();
    fireEvent.click(await inGrid().findByRole('button', { name: /add a voice/i }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File([new Uint8Array(8)], 'voice.wav')] } });
    await waitFor(() => expectDialogAlert(createDialog(), /too short/i));
    expect(onCustomChanged).not.toHaveBeenCalled();
  });

  it('surfaces a VoiceImportError message from a clip store (shared error type with the WASM lane)', async () => {
    // VoiceImportError itself lives in the shared voiceStorage.ts (the WASM
    // lane's own error type) — NativeVoiceSection imports only the type, not
    // a style-import flow, so any store can in principle throw it. The old
    // style-store producer of this error died in Task 5/6.
    const store = makeClipStore({
      onImport: vi.fn().mockRejectedValue(new VoiceImportError('not_json', 'Not a valid JSON file')),
    });
    const onCustomChanged = vi.fn();
    render(<NativeVoiceSection {...baseProps} store={store} onCustomChanged={onCustomChanged} />);
    openPicker();
    fireEvent.click(await inGrid().findByRole('button', { name: /add a voice/i }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(8)], 'voice.json');
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expectDialogAlert(createDialog(), /Not a valid JSON file/));
    expect(onCustomChanged).not.toHaveBeenCalled();
  });

  it('imports a voice via the clip store and notifies the parent', async () => {
    const store = makeClipStore();
    const onCustomChanged = vi.fn();
    render(<NativeVoiceSection {...baseProps} store={store} onCustomChanged={onCustomChanged} />);
    openPicker();
    fireEvent.click(await inGrid().findByRole('button', { name: /add a voice/i }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(8)], 'voice.wav');
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expect(store.onImport).toHaveBeenCalledWith(file));
    await waitFor(() => expect(onCustomChanged).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renames and deletes a custom voice through the store', async () => {
    const store = makeClipStore({ list: vi.fn().mockResolvedValue([{ id: 5, name: 'MyClone' }]) });
    render(<NativeVoiceSection {...baseProps} store={store} />);
    openPicker();
    await inGrid().findByRole('button', { name: 'MyClone' });
    fireEvent.click(inGrid().getByRole('button', { name: /^rename$/i }));
    fireEvent.change(screen.getByDisplayValue('MyClone'), { target: { value: 'Renamed' } });
    fireEvent.blur(screen.getByDisplayValue('Renamed'));
    await waitFor(() => expect(store.rename).toHaveBeenCalledWith(5, 'Renamed'));

    fireEvent.click(inGrid().getByRole('button', { name: /^delete$/i }));
    const dialog = screen.getByRole('dialog', { name: /delete voice/i });
    fireEvent.click(within(dialog).getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(store.delete).toHaveBeenCalledWith(5));
  });

  it('keeps the typed transcript after a rejected clip import so the user does not retype it', async () => {
    // Regression test: VoiceLibrarySection only clears the transcript field
    // when the awaited onImport call resolves ("Field cleared after SUCCESS
    // only"). NativeVoiceSection.handleImport must rethrow store failures
    // (not just surface them via captureError) so VoiceLibrarySection's own
    // try/catch sees the rejection and leaves the field untouched.
    const store = makeClipStore({
      onImport: vi.fn().mockRejectedValue(new VoiceCaptureError('too_short', 'Voice clip failed validation: too_short')),
    });
    render(<NativeVoiceSection {...baseProps}
      capability={{ builtin: 'named', custom: 'clip', transcriptRequired: true }}
      store={store} />);
    openPicker();
    fireEvent.click(await inGrid().findByRole('button', { name: /add a voice/i }));
    const transcriptInput = screen.getByPlaceholderText(/type exactly what the clip says/i);
    fireEvent.change(transcriptInput, { target: { value: 'hello world' } });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File([new Uint8Array(8)], 'voice.wav')] } });
    await waitFor(() => expectDialogAlert(createDialog(), /too short/i));
    expect(transcriptInput).toHaveValue('hello world');
  });

  it('filters custom clips without transcripts for transcriptRequired models', async () => {
    const store = {
      kind: 'clip', capability: { importModes: ['record', 'upload'] },
      list: async () => [{ id: 1, name: 'WithText', hasTranscript: true }, { id: 2, name: 'NoText', hasTranscript: false }],
      onImport: async () => {}, onRecord: async () => {}, rename: async () => {}, delete: async () => {}, resolveApply: async () => null,
    };
    render(<NativeVoiceSection capability={{ builtin: 'none', custom: 'clip', transcriptRequired: true }}
      builtinVoices={[]} store={store as any} selected="" targetLanguage="en"
      onSelect={() => {}} onCustomChanged={() => {}} ttsModelId="m" ttsLanguages={['en']} />);
    openPicker();
    expect(await inGrid().findByRole('button', { name: 'WithText' })).toBeInTheDocument();
    expect(inGrid().queryByRole('button', { name: 'NoText' })).toBeNull();
  });

  describe('clone-only voice gate (slice 5 — renderer mirror of the sidecar R16 pre-check)', () => {
    it('warns when a clone-only model (builtin:none, custom:clip) has no clip yet', async () => {
      const store = makeClipStore({ list: vi.fn().mockResolvedValue([]) });
      render(<NativeVoiceSection capability={{ builtin: 'none', custom: 'clip' }}
        builtinVoices={[]} store={store} selected="" targetLanguage="en"
        onSelect={() => {}} onCustomChanged={() => {}} ttsModelId="m" ttsLanguages={['en']} />);
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/needs a clip/i));
    });

    it('does not warn once a clip is stored for that clone-only model', async () => {
      const store = makeClipStore({ list: vi.fn().mockResolvedValue([{ id: 1, name: 'MyClone' }]) });
      render(<NativeVoiceSection capability={{ builtin: 'none', custom: 'clip' }}
        builtinVoices={[]} store={store} selected="" targetLanguage="en"
        onSelect={() => {}} onCustomChanged={() => {}} ttsModelId="m" ttsLanguages={['en']} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a transcriptRequired clone-only model still warns when clips exist but none carry a transcript', async () => {
      const store = makeClipStore({
        list: vi.fn().mockResolvedValue([{ id: 1, name: 'NoText', hasTranscript: false }]),
      });
      render(<NativeVoiceSection capability={{ builtin: 'none', custom: 'clip', transcriptRequired: true }}
        builtinVoices={[]} store={store} selected="" targetLanguage="en"
        onSelect={() => {}} onCustomChanged={() => {}} ttsModelId="m" ttsLanguages={['en']} />);
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/needs a clip/i));
    });

    it('a preset/named-voice family (MOSS-shaped) is unaffected even with zero custom clips', async () => {
      const store = makeClipStore({ list: vi.fn().mockResolvedValue([]) });
      render(<NativeVoiceSection {...baseProps} store={store} />);
      await screen.findByText('Ava');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('preview (Task 7 — synthesize with the cloned voice, falling back to the clip)', () => {
    it('synthesizes with the custom voice rather than replaying the clip', async () => {
      const { playedAudio } = stubWebAudio();
      const synthesize = vi.fn().mockResolvedValue({ audio: new Float32Array([0.25]), sampleRate: 24000 });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = storeWithClip();

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      // Scoped to the row: every builtin preset is ALSO previewable (Task 1),
      // so an unscoped "Play" query would match Ava/Bella/Adam's rows too.
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));

      // The clip is still read -- it is the reference the clone is built from --
      // but what plays is the SYNTHESIS, so the model must have been asked.
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      // Pinned to the actual sample sentence and the actual (fixed) preview
      // speed -- not `expect.any(...)` -- so a future edit that threads the
      // wrong text or a wrong/dropped speed through stays red here.
      expect(synthesize).toHaveBeenCalledWith({
        modelId: 'moss_tts_nano',
        language: 'en',
        text: PREVIEW_SAMPLES.en,
        speed: 1,
        voice: { kind: 'clip', audio: new Float32Array([0.5, 0.6]), sampleRate: 16000, refText: 'hi' },
        // The caller's abort signal is threaded through so an abandoned
        // preview can CANCEL the sidecar's synthesis, not merely discard its
        // result (PR #542 review). Asserted by shape rather than identity —
        // what matters is that a real signal arrives, not which one.
        signal: expect.any(AbortSignal),
      });
      await waitFor(() => expect(playedAudio()).toEqual(new Float32Array([0.25])));
    });

    it('falls back to replaying the reference clip when synthesis fails', async () => {
      // Deliberate, not a consolation prize: replaying answers "did I record
      // clearly?", synthesis answers "does the clone sound like me". Keeping the
      // old path as the failure mode costs nothing and loses nothing.
      const { playedAudio } = stubWebAudio();
      const synthesize = vi.fn().mockRejectedValue(new Error('synthesis exploded'));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const clipAudio = new Float32Array([0.7, 0.8]);
      const store = storeWithClip({
        resolveApply: vi.fn().mockResolvedValue({ kind: 'clip', audio: clipAudio, sampleRate: 16000, transcript: 'hi' }),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));

      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(playedAudio()).toEqual(clipAudio));
    });

    it("says why the engine refused the voice, and still replays the clip", async () => {
      const { playedAudio } = stubWebAudio();
      const reason = "zipvoice cannot read 'こ' (U+3053) in the reference clip's transcript: it reads Chinese characters and ASCII letters only";
      const synthesize = vi.fn().mockRejectedValue(new Error(`sk_tts_set_voice: ${reason} (status -1)`));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const clipAudio = new Float32Array([0.7, 0.8]);
      const store = storeWithClip({
        resolveApply: vi.fn().mockResolvedValue({ kind: 'clip', audio: clipAudio, sampleRate: 16000, transcript: 'こんにちは' }),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(reason);
      await waitFor(() => expect(playedAudio()).toEqual(clipAudio));
    });

    it('clears the previous refusal when a later preview starts', async () => {
      const { playedAudio } = stubWebAudio();
      const reason = "zipvoice cannot read 'こ' (U+3053) in the reference clip's transcript: it reads Chinese characters and ASCII letters only";
      const synthesize = vi.fn()
        .mockRejectedValueOnce(new Error(`sk_tts_set_voice: ${reason} (status -1)`))
        .mockResolvedValue({ audio: new Float32Array([0.25]), sampleRate: 24000 });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = storeWithClip({
        resolveApply: vi.fn().mockResolvedValue({ kind: 'clip', audio: new Float32Array([0.7, 0.8]), sampleRate: 16000, transcript: 'こんにちは' }),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(reason);

      fireEvent.click(within(rowFor('Ava')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(playedAudio()).toEqual(new Float32Array([0.25])));
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('clears the refusal when another voice is selected', async () => {
      stubWebAudio();
      const reason = 'zipvoice cannot read this transcript';
      const synthesize = vi.fn().mockRejectedValue(new Error(`sk_tts_set_voice: ${reason} (status -1)`));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = storeWithClip();

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(reason);

      fireEvent.click(inGrid().getByRole('button', { name: 'Bella' }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('clears the refusal when the selected model changes', async () => {
      stubWebAudio();
      const reason = 'zipvoice cannot read this transcript';
      const synthesize = vi.fn().mockRejectedValue(new Error(`sk_tts_set_voice: ${reason} (status -1)`));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = storeWithClip();

      const { rerender } = render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(reason);

      rerender(<NativeVoiceSection {...baseProps} store={store} ttsModelId="other_model" />);
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('keeps today\'s silent clip replay for a failure that is not a refusal: no raw engine text', async () => {
      const { playedAudio } = stubWebAudio();
      const synthesize = vi.fn().mockRejectedValue(new Error('sk_tts_set_voice: model is unloaded (status -2)'));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const clipAudio = new Float32Array([0.7, 0.8]);
      const store = storeWithClip({
        resolveApply: vi.fn().mockResolvedValue({ kind: 'clip', audio: clipAudio, sampleRate: 16000, transcript: 'hi' }),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));

      await waitFor(() => expect(playedAudio()).toEqual(clipAudio));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/unloaded/)).toBeNull();
    });

    it('disables preview with a reason while a session is active, and never dials out', async () => {
      // The sidecar's TTS engine is a process singleton guarded by `_owner_conn`;
      // a panel-issued tts_generate during a session returns _not_owner_error. So
      // refuse up front instead of failing slowly.
      const synthesize = vi.fn();
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = storeWithClip();

      render(<NativeVoiceSection {...baseProps} store={store} isSessionActive />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      // previewUnavailableReason disables the ▶ on EVERY row uniformly (both
      // presets and the clone), so any one of them proves the point.
      const btn = within(rowFor('MyClone')).getByRole('button', { name: /stop the session/i });
      expect(btn).toBeDisabled();

      fireEvent.click(btn);
      expect(synthesize).not.toHaveBeenCalled();
      expect(store.resolveApply).not.toHaveBeenCalled();
    });

    it('disables preview with a reason when no language the family speaks has a sample', async () => {
      // `ttsLanguages` names only a code the 28-entry table has no sentence for,
      // so `resolvePreviewSample` returns null and there is nothing to synthesize.
      const store = storeWithClip();
      render(<NativeVoiceSection {...baseProps} store={store} ttsLanguages={['xx']} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      const btn = within(rowFor('MyClone')).getByRole('button', { name: /no sample sentence/i });
      expect(btn).toBeDisabled();
    });

    it('closes the preview client when the section unmounts', async () => {
      // A resident TTS model is GB-scale; the memory goes back when the user
      // leaves the panel.
      stubWebAudio();
      const synthesize = vi.fn().mockResolvedValue({ audio: new Float32Array([0.25]), sampleRate: 24000 });
      const close = vi.fn();
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close });
      const store = storeWithClip();

      const { unmount } = render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));

      unmount();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('closes the preview client when a session starts, and makes a new one for a preview after it', async () => {
      // The preview's model is loaded on its own `preview` leg: left open beside a session's, a GB-scale model would
      // stay in memory for the whole session.
      stubWebAudio();
      const synthesize = vi.fn().mockResolvedValue({ audio: new Float32Array([0.25]), sampleRate: 24000 });
      const close = vi.fn();
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close });
      const store = storeWithClip();

      const { rerender } = render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      expect(createPreviewTts).toHaveBeenCalledTimes(1);

      rerender(<NativeVoiceSection {...baseProps} store={store} isSessionActive />);
      expect(close).toHaveBeenCalledTimes(1);
      rerender(<NativeVoiceSection {...baseProps} store={store} isSessionActive />);
      expect(close).toHaveBeenCalledTimes(1);                 // closed once, not on every render

      rerender(<NativeVoiceSection {...baseProps} store={store} isSessionActive={false} />);
      fireEvent.click(within(rowFor('Bella')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(createPreviewTts).toHaveBeenCalledTimes(2));
    });

    it('a preview cut off by a session starting says no error and plays nothing', async () => {
      // The session's start closes the preview client, which rejects the synthesis still running on it: that is the
      // panel's own teardown, not a voice that failed.
      const { playedAudio } = stubWebAudio();
      const rejects: Array<(e: Error) => void> = [];
      const synthesize = vi.fn(() => new Promise((_, reject) => { rejects.push(reject); }));
      const close = vi.fn(() => { for (const r of rejects) r(new Error('the preview connection closed')); });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close } as never);
      const store = storeWithClip();

      const { rerender } = render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('Bella')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      await act(async () => {
        rerender(<NativeVoiceSection {...baseProps} store={store} isSessionActive />);
      });
      expect(close).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/could not synthesize/i)).toBeNull();

      rerender(<NativeVoiceSection {...baseProps} store={store} />);
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2));
      await act(async () => {
        rerender(<NativeVoiceSection {...baseProps} store={store} isSessionActive />);
      });
      expect(playedAudio()).toBeNull();                        // the clip is not replayed over the session
    });

    it('a clone preview whose clip arrives after a session started never opens a preview client', async () => {
      // The clip is read before the synthesis: a session that starts meanwhile has already closed the old client, and
      // a new one opened now would load a preview model beside the session's for the whole session.
      stubWebAudio();
      const synthesize = vi.fn().mockResolvedValue({ audio: new Float32Array([0.25]), sampleRate: 24000 });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      let answerClip!: (v: unknown) => void;
      const store = storeWithClip({
        resolveApply: vi.fn().mockReturnValue(new Promise((r) => { answerClip = r; })),
      });

      const { rerender } = render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(store.resolveApply).toHaveBeenCalledTimes(1));

      rerender(<NativeVoiceSection {...baseProps} store={store} isSessionActive />);
      await act(async () => {
        answerClip({ kind: 'clip', audio: new Float32Array([0.5]), sampleRate: 16000, transcript: 'hi' });
      });
      expect(createPreviewTts).not.toHaveBeenCalled();
      expect(synthesize).not.toHaveBeenCalled();
    });

    it('does not start a second overlapping synthesize while one is already in flight for another voice', async () => {
      // Carried from Task 6's review: nativePreviewTts keeps its client as
      // unguarded closure state, trusting the CALLER to prevent overlap.
      // VoiceLibrarySection's per-row `disabled={isLoading}` only blocks a
      // second click on the SAME row -- clicking a DIFFERENT custom voice's
      // Play button while the first's synthesis is still pending is a real
      // path to two concurrent synthesize() calls on the same client, so
      // this component itself must refuse the second one.
      const { playedAudio } = stubWebAudio();
      let resolveFirst!: (v: { audio: Float32Array; sampleRate: number }) => void;
      const firstSynthesis = new Promise<{ audio: Float32Array; sampleRate: number }>((resolve) => { resolveFirst = resolve; });
      const synthesize = vi.fn()
        .mockImplementationOnce(() => firstSynthesis)
        .mockResolvedValue({ audio: new Float32Array([0.9]), sampleRate: 24000 });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });

      const store = makeClipStore({
        list: vi.fn().mockResolvedValue([{ id: 1, name: 'Voice1' }, { id: 2, name: 'Voice2' }]),
        resolveApply: vi.fn().mockImplementation((id: number) => Promise.resolve({
          kind: 'clip', audio: new Float32Array([id === 1 ? 0.1 : 0.2]), sampleRate: 16000, transcript: 'hi',
        })),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'Voice1' });
      await inGrid().findByRole('button', { name: 'Voice2' });
      // Scoped per-row, not `findAllByRole('button', {name: /play/i})`: since
      // Task 1, Ava/Bella/Adam's preset rows are previewable too, so an
      // unscoped Play query would return 5 buttons here, not 2 -- the
      // original `buttons[0]`/`buttons[1]` indexing no longer identifies
      // "the two custom voices" now that the redesign's own earlier task
      // widened who gets a ▶. Captured ONCE as element references (like the
      // original `buttons[0]`/`buttons[1]`), not re-queried by name on every
      // click: the button's own accessible name flips between Play/Stop/
      // Synthesizing… as state changes, so a live `/play/i` re-query would
      // stop matching its own target mid-test.
      const play1 = within(rowFor('Voice1')).getByRole('button', { name: /play/i });
      const play2 = within(rowFor('Voice2')).getByRole('button', { name: /play/i });

      fireEvent.click(play1);
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1)); // first synthesize is now pending

      fireEvent.click(play2);
      await waitFor(() => expect(store.resolveApply).toHaveBeenCalledWith(2));
      // The second request must NOT have started a second, concurrent
      // synthesize() call against the still-busy shared client -- it falls
      // back to replaying voice 2's own clip instead.
      expect(synthesize).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(playedAudio()).toEqual(new Float32Array([0.2])));

      // Once the first settles, the guard clears -- a later preview can use
      // the shared client again rather than being permanently locked out.
      // (Voice 1's own superseded-but-successful result is also cached now --
      // Finding 2, covered by its own test below -- so re-previewing voice 2,
      // which never reached a real synthesize() call, is what actually
      // proves the GUARD itself cleared rather than a cache hit doing it.)
      resolveFirst({ audio: new Float32Array([0.25]), sampleRate: 24000 });
      fireEvent.click(play2); // stop voice 2's clip playback
      fireEvent.click(play2); // a fresh request for voice 2
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2));
    });

    it('caches a superseded-but-successful synthesis instead of discarding it', async () => {
      // Finding 2: the user already waited and the sidecar already did the
      // work, so a request that finishes successfully AFTER being superseded
      // must still be cached -- only the immediate playback is skipped.
      const { playedAudio } = stubWebAudio();
      let resolveFirst!: (v: { audio: Float32Array; sampleRate: number }) => void;
      const firstSynthesis = new Promise<{ audio: Float32Array; sampleRate: number }>((resolve) => { resolveFirst = resolve; });
      const synthesize = vi.fn().mockImplementationOnce(() => firstSynthesis);
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });

      const store = makeClipStore({
        list: vi.fn().mockResolvedValue([{ id: 1, name: 'Voice1' }, { id: 2, name: 'Voice2' }]),
        resolveApply: vi.fn().mockImplementation((id: number) => Promise.resolve({
          kind: 'clip', audio: new Float32Array([id === 1 ? 0.1 : 0.2]), sampleRate: 16000, transcript: 'hi',
        })),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'Voice1' });
      await inGrid().findByRole('button', { name: 'Voice2' });
      // Captured ONCE, not re-queried by name — see the sibling test above's
      // comment on why a live `/play/i` re-query breaks once a button's own
      // label flips to Stop/Synthesizing….
      const play1 = within(rowFor('Voice1')).getByRole('button', { name: /play/i });
      const play2 = within(rowFor('Voice2')).getByRole('button', { name: /play/i });

      fireEvent.click(play1); // voice 1 -- synthesize() pending
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      fireEvent.click(play2); // supersedes voice 1's request (aborts its signal)
      await waitFor(() => expect(store.resolveApply).toHaveBeenCalledWith(2));

      // Voice 1's synthesis finishes successfully AFTER being superseded.
      // Its continuation (await -> cache write -> aborted check -> return
      // null) has no OTHER observable effect in this test, so flush the
      // microtask queue explicitly rather than polling for a side effect
      // that doesn't exist -- a bare `waitFor` here would pass immediately
      // on the state left over from the earlier assertions and prove
      // nothing.
      resolveFirst({ audio: new Float32Array([0.42]), sampleRate: 24000 });
      await new Promise((resolve) => setTimeout(resolve, 0));

      fireEvent.click(play2); // stop voice 2's clip playback
      fireEvent.click(play1); // voice 1 again -- must be a cache hit
      await waitFor(() => expect(playedAudio()).toEqual(new Float32Array([0.42])));
      // Still exactly 1 real synthesize() call -- the cache served the
      // second voice-1 preview instantly, no re-synthesis.
      expect(synthesize).toHaveBeenCalledTimes(1);
    });
  });

  describe('preset preview (Task 8 — presets audition in THEIR OWN language, not the target language)', () => {
    it('auditions a preset with the sentence for THAT voice language, not the target language', async () => {
      // targetLanguage is 'en' (baseProps); the preset's OWN meta.language
      // ('ja') is what must drive the sample and the synthesize() call, not
      // the target.
      const { playedAudio } = stubWebAudio();
      const synthesize = vi.fn().mockResolvedValue({ audio: new Float32Array([0.42]), sampleRate: 24000 });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = makeClipStore();
      const withJa = [...builtinVoices, { name: 'jp-voice', language: 'ja', curated: false, unstable: false, default: false }];

      render(<NativeVoiceSection {...baseProps} builtinVoices={withJa} store={store} ttsLanguages={['en', 'ja']} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'jp-voice' });
      fireEvent.click(within(rowFor('jp-voice')).getByRole('button', { name: /play/i }));

      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      expect(synthesize.mock.calls[0][0]).toMatchObject({
        language: 'ja',
        voice: { kind: 'name', name: 'jp-voice' },
      });
      await waitFor(() => expect(playedAudio()).toEqual(new Float32Array([0.42])));
    });

    it('re-inits the engine when the next audition is in another language', async () => {
      // A faithful-but-LOCAL fake of nativePreviewTts's own init-per-
      // (modelId, language) tracking (see nativePreviewTts.ts's synthesize
      // doc comment and its loadedModelId/loadedLanguage guard) -- scoped to
      // this one test, not shared with any other case in this file. A plain
      // `vi.fn().mockResolvedValue(...)`, as every other case here uses, only
      // records synthesize()'s ARGUMENTS; it cannot tell an init apart from a
      // reused warm engine, so it cannot make this title true. `initCalls`
      // below is the actual observable evidence of a re-init: it only grows
      // when (modelId, language) differs from what was last "loaded".
      const { playedAudio } = stubWebAudio();
      const initCalls: string[] = [];
      let loaded: string | null = null;
      const synthesize = vi.fn(async ({ modelId, language }: { modelId: string; language: string }) => {
        const key = `${modelId}:${language}`;
        if (loaded !== key) { initCalls.push(language); loaded = key; }
        return { audio: new Float32Array([0.1]), sampleRate: 24000 };
      });
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = makeClipStore();
      const withJa = [...builtinVoices, { name: 'jp-voice', language: 'ja', curated: false, unstable: false, default: false }];

      render(<NativeVoiceSection {...baseProps} builtinVoices={withJa} store={store} ttsLanguages={['en', 'ja']} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'Ava' });
      fireEvent.click(within(rowFor('Ava')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));

      fireEvent.click(within(rowFor('jp-voice')).getByRole('button', { name: /play/i }));
      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2));

      // Two auditions in different languages -> two inits, in order: this is
      // what "re-inits the engine" actually means, not merely that two
      // languages were passed as arguments.
      expect(initCalls).toEqual(['en', 'ja']);
      await waitFor(() => expect(playedAudio()).toEqual(new Float32Array([0.1])));
    });

    it('reports a failed preset audition instead of playing a clip', async () => {
      // A preset has no reference clip behind it, unlike a clone -- so a
      // synthesis failure has nothing to fall back to.
      const { playedAudio } = stubWebAudio();
      const synthesize = vi.fn().mockRejectedValue(new Error('synthesis exploded'));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const store = makeClipStore();

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'Ava' });
      fireEvent.click(within(rowFor('Ava')).getByRole('button', { name: /play/i }));

      expect(await screen.findByText(/could not synthesize a preview/i)).toBeInTheDocument();
      expect(playedAudio()).toBeNull();
    });

    it('still falls back to the reference clip when a CLONE fails to synthesize', async () => {
      // Guard for the sibling describe block above: presets (this block) have
      // no clip to fall back to, but a clone still does -- proving the new
      // `builtin:` branch of handlePreview left the pre-existing `custom:`
      // branch's fallback untouched.
      const { playedAudio } = stubWebAudio();
      const synthesize = vi.fn().mockRejectedValue(new Error('synthesis exploded'));
      vi.mocked(createPreviewTts).mockReturnValue({ synthesize, close: vi.fn() });
      const clipAudio = new Float32Array([0.33]);
      const store = storeWithClip({
        resolveApply: vi.fn().mockResolvedValue({ kind: 'clip', audio: clipAudio, sampleRate: 16000, transcript: 'hi' }),
      });

      render(<NativeVoiceSection {...baseProps} store={store} />);
      openPicker();
      await inGrid().findByRole('button', { name: 'MyClone' });
      fireEvent.click(within(rowFor('MyClone')).getByRole('button', { name: /play/i }));

      await waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(playedAudio()).toEqual(clipAudio));
    });
  });
});

// Reported 2026-09-18. `ttsVoice` is ONE global setting shared by every TTS
// model, and switching models rewrites only `selections[dir].tts.modelId` --
// so the stored selection routinely belongs to the model you just left. The
// displayed selection used to be `selected || defaultTtsVoice(...)`, a falsy
// check, so a non-empty foreign id stayed truthy and reached VoicePicker's
// `selected?.label ?? selectedId`, which printed it verbatim.
describe('a selection left behind by the previous TTS model', () => {
  it('does not print a moss clip id under supertonic, which has no custom voices', async () => {
    render(
      <NativeVoiceSection
        {...baseProps}
        capability={{ builtin: 'named', custom: 'none' }}
        store={null}
        builtinVoices={[{ name: 'F4', language: 'en', curated: true, unstable: false, default: true }]}
        selected="custom:21"
        ttsModelId="supertonic-3"
      />,
    );
    const trigger = await screen.findByRole('button', { expanded: false });
    expect(trigger).not.toHaveTextContent('custom:21');
    expect(trigger).toHaveTextContent('F4');
  });

  it('does not print a supertonic preset id under moss, which has no presets', async () => {
    render(
      <NativeVoiceSection
        {...baseProps}
        capability={{ builtin: 'none', custom: 'clip' }}
        store={storeWithClip()}
        builtinVoices={[]}
        selected="builtin:F4"
        ttsModelId="moss_tts_nano"
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { expanded: false })).toHaveTextContent('MyClone');
    });
    expect(screen.getByRole('button', { expanded: false })).not.toHaveTextContent('builtin:F4');
  });

  it('leaves the stored value alone, so switching back restores the choice', async () => {
    const onSelect = vi.fn();
    render(
      <NativeVoiceSection
        {...baseProps}
        capability={{ builtin: 'named', custom: 'none' }}
        store={null}
        builtinVoices={[{ name: 'F4', language: 'en', curated: true, unstable: false, default: true }]}
        selected="custom:21"
        ttsModelId="supertonic-3"
        onSelect={onSelect}
      />,
    );
    await screen.findByRole('button', { expanded: false });
    expect(onSelect).not.toHaveBeenCalled();
  });
});
