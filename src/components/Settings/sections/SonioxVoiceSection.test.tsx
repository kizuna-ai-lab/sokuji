import React from 'react';
import { registerOccupied } from '../../../app/occupied';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { resolve } from 'node:path';
import { compile } from 'sass';
import type { VoiceLibrarySource } from './voiceLibrarySource';
import { managedVoiceSource } from './voiceLibrarySource';
import type { ManagedVoicesClient } from '../../../providers/soniox/managedVoicesClient';
import { SONIOX_TTS_MODEL, SONIOX_DEFAULT_VOICE } from '../../../lib/soniox/ttsCatalog';
import { synthesizeOnce } from '../../../providers/soniox/ttsRest';
import { useAccountStore } from '../../../stores/accountStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { clearPreviewCache } from '../../../lib/tts/previewCache';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: () => ({ t: (_k: string, def?: string | { defaultValue?: string }) => (typeof def === 'string' ? def : def?.defaultValue ?? _k), i18n: { language: 'en' } }),
  };
});

// These stand in for whatever the section used to construct internally (a
// SonioxVoicesClient's list/create/delete/waitUntilReady). Now that the
// section receives its `source` as a prop (see voiceLibrarySource.ts), the
// fake below is the seam's test double — shared across tests so a test can
// keep configuring `listMock.mockResolvedValue(...)` etc. exactly as before.
const listMock = vi.fn();
const createMock = vi.fn();
const deleteMock = vi.fn();
const waitMock = vi.fn();

/** A fake source standing in for whatever the section used to construct
 *  internally. The assertions below are unchanged from before the seam
 *  existed — that is the point of this file: BYOK behaviour must come out
 *  bit-identical. Defaults route through the shared mocks above (not fresh
 *  vi.fn()s) so a test's `listMock.mockResolvedValue(...)` etc., set up
 *  before mount(), still reaches the source the component was given.
 *
 *  `preview`/`cacheNamespace` mirror what `byokVoiceSource` bakes in from its
 *  `ttsDeps` (apiKey 'k', region 'us' — matching this file's default
 *  `settings.apiKey`) and route through `synthesizeOnce`, which the
 *  `vi.mock` below replaces with `synthesizeMock` — so every preview
 *  assertion here keeps observing the same mock it always has. Only present
 *  when the FINAL `canPreview` (after `over`) is true, so a caller that
 *  overrides `canPreview: false` — standing in for a managed source — gets
 *  no `preview` either, exactly as `source?.preview` gates in the component. */
function fakeSource(over: Partial<VoiceLibrarySource> = {}): VoiceLibrarySource {
  const canPreview = over.canPreview ?? true;
  return {
    list: listMock,
    create: createMock,
    delete: deleteMock,
    waitUntilReady: waitMock,
    canPreview,
    ...(canPreview
      ? {
          preview: (args: { id: string; language: string; text: string; speed: number; signal?: AbortSignal }) =>
            synthesizeOnce({
              apiKey: 'k',
              region: 'us',
              voice: args.id,
              language: args.language,
              text: args.text,
              speed: args.speed,
              signal: args.signal,
            }),
          cacheNamespace: 'soniox:us',
        }
      : {}),
    ...over,
  } as VoiceLibrarySource;
}

/** A fake `ManagedVoicesClient`, for tests that exercise the REAL
 *  `managedVoiceSource` wrapper (rather than `fakeSource`'s hand-rolled
 *  stand-in) to prove a preset travels through the actual mint
 *  (`sessionKey`) → synthesize → report-done (`previewDone`) pipeline —
 *  mirrors `voiceLibrarySource.test.ts`'s own `fakeClient`. */
function fakeManagedClient(over: Partial<ManagedVoicesClient> = {}): ManagedVoicesClient {
  return {
    mine: vi.fn().mockResolvedValue(null),
    ensure: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    region: 'us',
    sessionKey: vi.fn(async () => ({ ttsApiKey: 'tk', region: 'us' as const })),
    previewDone: vi.fn().mockResolvedValue(undefined),
    ...over,
    // `ManagedVoicesClient` is a CLASS with private fields (its constructor
    // takes a `getToken`, and every network method is private) — no object
    // literal can structurally satisfy that, private members included, so
    // `as unknown as ManagedVoicesClient` is required to duck-type the six
    // members `managedVoiceSource` actually calls. Same cast, same reason,
    // as `voiceLibrarySource.test.ts`'s own `fakeClient`.
  } as unknown as ManagedVoicesClient;
}

// Typed against the real signature so it can be injected directly into
// managedVoiceSource's `synthesize` dependency (see the "auditions a preset"
// test below) without an `as any` at the call site.
const synthesizeMock = vi.fn<typeof synthesizeOnce>();
vi.mock('../../../providers/soniox/ttsRest', () => ({
  synthesizeOnce: (...args: Parameters<typeof synthesizeOnce>) => synthesizeMock(...args),
}));

// The picker renders every built-in voice, and each getByRole-with-name query
// and floating-ui's tabbable scan run getComputedStyle over all of them: the
// full 200-voice roster made this file take ~45 s, enough to time out under
// load. The tests only need the default voice (Adrian), the preview row
// (Grace) and more than one accent; retired or unknown names ('Maya',
// 'Orion') must stay absent.
vi.mock('../../../lib/soniox/sonioxVoiceRoster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/soniox/sonioxVoiceRoster')>();
  const keep = new Set(['Adrian', 'Grace', 'Daniel', 'Nina']);
  return { ...actual, SONIOX_VOICE_ROSTER: actual.SONIOX_VOICE_ROSTER.filter((v) => keep.has(v.id)) };
});

const { default: SonioxVoiceSection } = await import('./SonioxVoiceSection');
const { SonioxVoicesError } = await import('../../../providers/soniox/voicesClient');

const READY = { model: SONIOX_TTS_MODEL, status: 'ready', error_type: null, error_message: null };
const cloned = (over: object = {}) => ({ id: 'uuid-1', name: 'Me', models: [READY], ...over });

// jsdom has no Web Audio — stub AudioContext.decodeAudioData to resolve a
// fake AudioBuffer of the given duration (mono, constant amplitude so the
// silence check never trips).
function stubAudioContext(sampleRate: number, numSamples: number) {
  const mockCtx = {
    decodeAudioData: vi.fn().mockResolvedValue({
      numberOfChannels: 1,
      length: numSamples,
      sampleRate,
      getChannelData: () => new Float32Array(numSamples).fill(0.5),
    }),
    close: vi.fn().mockResolvedValue(undefined),
  };
  // regular function (not an arrow) so `new AudioContext()` is constructable
  (window as any).AudioContext = function AudioContext() { return mockCtx; };
  return mockCtx;
}

// The real constructor, captured before any test replaces it, so beforeEach can
// put it back — only the metadata-probe tests stub it, and a leaked stub would
// silently change how later tests reach the probe.
const REAL_AUDIO = (globalThis as any).Audio;

// Stands in for the <audio> element `probeDurationSeconds` uses to read a
// container's duration without decoding it. Setting `src` resolves the probe
// on a later tick, the way a real media element does: 'loadedmetadata' with
// the given duration, or 'error' for a file the browser can't parse.
function stubMetadataProbe(duration: number | 'error') {
  const listeners: Record<string, Array<() => void>> = {};
  const el: any = {
    preload: '',
    duration: duration === 'error' ? NaN : duration,
    addEventListener: (k: string, fn: () => void) => { (listeners[k] ??= []).push(fn); },
    removeAttribute: vi.fn(),
    set src(_v: string) {
      queueMicrotask(() => (listeners[duration === 'error' ? 'error' : 'loadedmetadata'] ?? []).forEach((fn) => fn()));
    },
    get src() { return ''; },
  };
  (window as any).Audio = function Audio() { return el; };
  return el;
}

// jsdom's File/Blob polyfill doesn't implement `arrayBuffer()` (unlike real
// browsers), so onImport's `file.arrayBuffer()` call throws under jsdom's
// real File. Build a minimal File-shaped object instead — only `size`,
// `name`, and `arrayBuffer()` are ever read by the component under test.
function fakeFile(name: string, size = 10): File {
  return {
    name,
    size,
    type: 'audio/wav',
    arrayBuffer: async () => new ArrayBuffer(size),
  } as unknown as File;
}

function mount(over: object = {}) {
  const onUpdate = vi.fn();
  const utils = render(
    <SonioxVoiceSection
      settings={{ voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' }}
      onUpdate={onUpdate}
      source={fakeSource()}
      managed={false}
      isSessionActive={false}
      {...over}
    />
  );
  return { onUpdate, ...utils };
}

// Opens the picker popover — the entry point for everything below. Mirrors
// VoiceLibrarySection.test.tsx's own helper: the trigger is the one button
// with `aria-expanded="false"` before it opens.
const openPicker = () => fireEvent.click(screen.getByRole('button', { expanded: false }));

// Opens the picker and then the "Add a voice…" modal — the entry point for
// every import/record test. There is exactly ONE dialog for the whole flow:
// staging a clip switches this same modal to its review phase (playback /
// name / consent) rather than opening a second dialog on top, so the queries
// below stay scoped with `within` for accessible-name ambiguity, not because
// two dialogs might overlap.
const openCreateModal = () => {
  openPicker();
  fireEvent.click(screen.getByRole('button', { name: /add a voice/i }));
};

// Scopes a query to the grid: the picker's own TRIGGER button's accessible
// name is the concatenation of its value span and its subtitle span, so an
// unscoped `getByRole('button', { name: 'Custom voice' })` matches the
// trigger too, not just the row — the same "computed accessible name" trap
// the row's own gridcell has, one level up.
//
// Clones no longer carry a subtitle, which made this trap SHARPER rather than
// milder: the trigger used to read "Custom voice My Voices" while the row
// read "Custom voice", so a name that happened to be exact matched only
// one of them. Now both compute to the same string, so any query for the
// SELECTED voice's name is ambiguous unless it is scoped. Three cases in this
// file were relying on that accidental difference.
const inGrid = () => within(screen.getByRole('grid'));

// Finds a voice row by its rendered label (the picker button's own
// `aria-label`, not the gridcell's computed accessible name — see this
// file's "Three query traps" note) and scopes further queries (▶, Rename,
// Delete) to it. Essential once Task 1 made every one of the ~200 presets
// previewable too: an unscoped `getByRole('button', { name: /^play$/i })`
// matches all of them, not just the row under test.
const rowFor = (label: string | RegExp): HTMLElement =>
  inGrid().getByRole('button', { name: label }).closest('[role="row"]') as HTMLElement;

// The review phase carries its own "Play"/"Stop" (staged-clip playback) and
// "Cancel" controls, sharing that exact text with the picker's per-row ▶, so
// queries for them are scoped to the dialog. That scope is `createDialog()`:
// the review step renders INSIDE the add-a-voice dialog, and the "Clone
// voice" dialog it used to be no longer exists. A named query stays necessary
// for the other reason VoiceLibrarySection.test.tsx's delete-modal query
// needs one — the picker's own floating wrapper is an unnamed
// `role="dialog"` that stays open behind this one.

// `role: 'dialog'` is load-bearing, not decoration: `addVoiceTitle` ("Add a
// voice") names this dialog while `addVoice` ("Add a voice…") labels the row
// button that opens it, and /add a voice/i matches both.
const createDialog = () => screen.getByRole('dialog', { name: /add a voice/i });
const deleteDialog = () => screen.getByRole('dialog', { name: /delete voice/i });

// One alert, in the dialog that owns the failure. Unscoped `getByRole('alert')`
// passed while the message rendered behind an overlay the user could not see,
// and also while it rendered twice; neither is what these cases mean.
const expectDialogAlert = (dialog: HTMLElement, pattern: RegExp) => {
  expect(within(dialog).getByRole('alert')).toHaveTextContent(pattern);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
};

const nameInputPlaceholder = /name for a new cloned voice/i;
const confirmButtonName = /^clone voice$/i;
// Checks the modal's usage-rights checkbox, without which the confirm
// button stays disabled. The only checkbox on the page, so this stays
// unscoped even while the create modal is also mounted.
const checkConsent = () => fireEvent.click(screen.getByRole('checkbox'));

// Opens the delete-confirmation modal for the (single) deletable row already
// on screen and confirms. Safe unscoped for the FIRST click because presets
// are never removable (only the clone/placeholder row under test has a
// Delete button); the SECOND click is scoped to the modal, whose own accept
// button shares the exact text "Delete" with the row's trigger, which stays
// on screen (still open) behind the modal — same reasoning as
// VoiceLibrarySection.test.tsx's own delete-flow test.
// Clicks a row's Delete, then confirms in the modal it opens. Mind the side
// effect: that first click also CLOSES the popover (final-review finding 2),
// so a caller wanting to inspect the grid afterwards must `openPicker()`
// again.
const confirmDelete = () => {
  fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
  const dialog = screen.getByRole('dialog', { name: /delete voice/i });
  fireEvent.click(within(dialog).getByRole('button', { name: /^delete$/i }));
};

describe('SonioxVoiceSection', () => {
  beforeEach(() => {
    // The preview cache (src/lib/tts/previewCache.ts) is a module-level
    // singleton, same reasoning as NativeVoiceSection.test.tsx's beforeEach:
    // now that the mount-time useEffect only clears on an ACTUAL source
    // change (see the remount test below), tests no longer get isolation for
    // free from a clear-on-every-mount side effect.
    clearPreviewCache();
    useSettingsStore.setState({ playbackSpeedMode: 'auto', fixedSpeed: 1 });
    listMock.mockReset().mockResolvedValue([]);
    createMock.mockReset();
    deleteMock.mockReset().mockResolvedValue(undefined);
    waitMock.mockReset();
    (window as any).Audio = REAL_AUDIO;
    // jsdom has no URL.createObjectURL — the review step's <audio> preview
    // needs it whenever a pending clip opens the modal.
    (URL as any).createObjectURL = vi.fn(() => 'blob:mock');
    (URL as any).revokeObjectURL = vi.fn();
    // jsdom's HTMLMediaElement doesn't implement play()/pause() (they throw
    // "not implemented") — the custom player's play-toggle button calls them
    // directly on the <audio> ref, so every test needs a stub.
    (window.HTMLMediaElement.prototype as any).play = vi.fn().mockResolvedValue(undefined);
    (window.HTMLMediaElement.prototype as any).pause = vi.fn();
    // VoiceLibrarySection's delete flow goes through the VoiceDeleteModal, not
    // window.confirm — nothing to stub there any more, but a stray global
    // confirm() from a leaked earlier stub must not swallow a click either.
    (window as any).confirm = vi.fn(() => true);
    synthesizeMock.mockReset().mockResolvedValue({ audio: new Float32Array(2048), sampleRate: 24000 });
    // VoiceLibrarySection plays the returned sample through Web Audio, which
    // jsdom does not implement. The confirm-modal tests stub AudioContext with
    // decodeAudioData only; preview needs the buffer-source surface too.
    (window as any).AudioContext = function AudioContext() {
      return {
        state: 'running',
        resume: vi.fn().mockResolvedValue(undefined),
        destination: {},
        createBuffer: vi.fn(() => ({ copyToChannel: vi.fn() })),
        createBufferSource: vi.fn(() => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null, buffer: null })),
        close: vi.fn().mockResolvedValue(undefined),
        decodeAudioData: vi.fn(),
      };
    };
  });

  it('renders the built-ins immediately and cloned voices after fetch', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount();
    openPicker();
    // Built-ins are static data, not fed by the fetch — the trigger and the
    // popover both offer the default voice on the very first render.
    expect(screen.getByRole('button', { name: SONIOX_DEFAULT_VOICE })).toBeInTheDocument();
    // The cloned voice arrives once the fetch resolves.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
  });

  it('one row, "Voice", in the section the Settings deep link lands on', () => {
    const { container } = mount();
    expect(container.querySelector('#voice-settings-section')).not.toBeNull();
    expect(screen.getByRole('group', { name: 'Voice' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Voice I hear' })).toBeNull();
  });

  describe('with the other party spoken', () => {
    const participant = (over: object = {}) => ({ voice: 'Grace', effective: 'Grace', language: 'zh', onSelect: vi.fn(), ...over });
    // By class: while the popover is open, floating-ui's focus guards sit beside the trigger.
    const triggerIn = (name: string) => screen.getByRole('group', { name }).querySelector('.voice-picker__trigger') as HTMLElement;
    const openIn = (name: string) => fireEvent.click(triggerIn(name));

    it('names both rows by who hears them, and the second lists the built-in voices only', async () => {
      listMock.mockResolvedValue([cloned()]);
      const p = participant();
      mount({ participant: p });
      expect(triggerIn('Voice the other side hears')).toHaveTextContent(SONIOX_DEFAULT_VOICE);
      expect(triggerIn('Voice I hear')).toHaveTextContent('Grace');
      // The clone reaches my picker…
      openIn('Voice the other side hears');
      await waitFor(() => expect(inGrid().getByRole('button', { name: 'Me' })).toBeInTheDocument());
      fireEvent.click(triggerIn('Voice the other side hears'));
      // …and never the other party's, which has no add row either.
      openIn('Voice I hear');
      expect(inGrid().getByRole('button', { name: 'Daniel' })).toBeInTheDocument();
      expect(inGrid().queryByRole('button', { name: 'Me' })).toBeNull();
      expect(screen.queryByRole('button', { name: /add a voice/i })).toBeNull();
      fireEvent.click(inGrid().getByRole('button', { name: 'Daniel' }));
      expect(p.onSelect).toHaveBeenCalledWith('Daniel');
    });

    it("previews the other party's voice in the language it reads to me in", async () => {
      mount({ participant: participant({ language: 'zh' }) });
      openIn('Voice I hear');
      fireEvent.click(within(rowFor('Daniel')).getByRole('button', { name: /^play$/i }));
      await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
      expect(synthesizeMock.mock.calls[0][0]).toMatchObject({ voice: 'Daniel', language: 'zh', text: '你好，这是这个声音的简短试听。' });
    });

    it('says so when the choice is my own voice, which the run swaps for another', () => {
      const { container, rerender } = mount({ participant: participant({ voice: 'Adrian', effective: 'Grace' }) });
      const note = () => within(screen.getByRole('group', { name: 'Voice I hear' })).queryByText(/Same as the voice the other side hears/);
      expect(note()).toBeInTheDocument();
      rerender(
        <SonioxVoiceSection
          settings={{ voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' }}
          onUpdate={vi.fn()}
          source={fakeSource()}
          managed={false}
          isSessionActive={false}
          participant={participant()}
        />
      );
      expect(note()).toBeNull();
      expect(container.querySelectorAll('#voice-settings-section')).toHaveLength(1);
    });
  });

  it('selecting a cloned voice writes the UUID through onUpdate', async () => {
    listMock.mockResolvedValue([cloned()]);
    const { onUpdate } = mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Me' }));
    expect(onUpdate).toHaveBeenCalledWith({ voice: 'uuid-1' });
  });

  it('resets a stale id to the default once the list has loaded, and never shows "(deleted voice)"', async () => {
    listMock.mockResolvedValue([]);
    const { onUpdate } = mount({ settings: { voice: 'gone-uuid', apiKey: 'k', targetLanguage: 'ja' } });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: SONIOX_DEFAULT_VOICE }));
    openPicker();
    expect(screen.queryByText(/deleted voice/i)).toBeNull();
  });

  it('a retired built-in name (Maya) is reset the same way', async () => {
    // 'Maya' was the shipped default under tts-rt-v1 and is absent from v2's
    // roster, so it is neither a built-in nor a clone.
    listMock.mockResolvedValue([]);
    const { onUpdate } = mount({ settings: { voice: 'Maya', apiKey: 'k', targetLanguage: 'ja' } });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: SONIOX_DEFAULT_VOICE }));
    expect(screen.queryByText(/deleted voice/i)).toBeNull();
  });

  it('own key leaves a stored id this project owns, and fires once only', async () => {
    listMock.mockResolvedValue([cloned({ id: 'uuid-1' })]);
    const { onUpdate } = mount({ settings: { voice: 'uuid-1', apiKey: 'k', targetLanguage: 'ja' } });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('managed adopts the account\'s own voice when the stored id is another', async () => {
    listMock.mockResolvedValue([cloned({ id: 'mine' })]);
    const { onUpdate } = mount({
      managed: true,
      source: fakeSource({ canPreview: false }),
      settings: { voice: 'other', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: 'mine' }));
  });

  it('managed keeps an unknown id this account can rebuild from its clip; its neutral row stays deletable', async () => {
    listMock.mockResolvedValue([]);
    const hasDeviceClip = vi.fn(async () => true);
    const { onUpdate } = mount({
      managed: true,
      source: fakeSource({ canPreview: false, hasDeviceClip }),
      settings: { voice: 'evicted-uuid', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(hasDeviceClip).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeInTheDocument());
    expect(within(rowFor('Custom voice')).getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
    // Without the clip the same empty list resets the id (next test group), so
    // this only holds because the clip answer was honoured.
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('a clip check that rejects changes nothing', async () => {
    listMock.mockResolvedValue([]);
    const hasDeviceClip = vi.fn(async () => { throw new Error('idb'); });
    const { onUpdate } = mount({
      managed: true,
      source: fakeSource({ canPreview: false, hasDeviceClip }),
      settings: { voice: 'evicted-uuid', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(hasDeviceClip).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('a failed list changes nothing and labels the id neutrally', async () => {
    listMock.mockRejectedValue(new Error('offline'));
    const { onUpdate } = mount({ settings: { voice: 'gone-uuid', apiKey: 'k', targetLanguage: 'ja' } });
    await waitFor(() => expect(screen.queryByText(/could not load cloned voices/i)).not.toBeNull());
    openPicker();
    expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeInTheDocument();
    expect(within(rowFor('Custom voice')).queryByRole('button', { name: /^delete$/i })).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('a loading list labels the id neutrally and changes nothing', async () => {
    listMock.mockReturnValue(new Promise(() => {}));
    const { onUpdate } = mount({ settings: { voice: 'gone-uuid', apiKey: 'k', targetLanguage: 'ja' } });
    openPicker();
    expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeInTheDocument();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('a pick made while the clip check runs is kept', async () => {
    listMock.mockResolvedValue([]);
    let release!: (v: boolean) => void;
    const hasDeviceClip = vi.fn(() => new Promise<boolean>((r) => { release = r; }));
    const props = {
      managed: true,
      source: fakeSource({ canPreview: false, hasDeviceClip }),
    };
    const { onUpdate, rerender } = mount({ ...props, settings: { voice: 'evicted-uuid', apiKey: '', targetLanguage: 'ja' } });
    await waitFor(() => expect(hasDeviceClip).toHaveBeenCalled());
    rerender(
      <SonioxVoiceSection
        {...props}
        onUpdate={onUpdate}
        isSessionActive={false}
        settings={{ voice: 'Grace', apiKey: '', targetLanguage: 'ja' }}
      />
    );
    // 'No clip' would reset the stale id; the user's pick must survive it.
    release(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('a clip check answering after a refresh listed the stored voice changes nothing', async () => {
    // The first list is empty, so the stored id goes to the clip check; while it runs, a refresh
    // brings the voice back. The late "no clip" answer was reconciled against the old, empty list.
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([cloned({ id: 'v1' })]);
    let release!: (v: boolean) => void;
    const hasDeviceClip = vi.fn(() => new Promise<boolean>((r) => { release = r; }));
    const { onUpdate } = mount({
      managed: true,
      source: fakeSource({ canPreview: false, hasDeviceClip }),
      settings: { voice: 'v1', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(hasDeviceClip).toHaveBeenCalled());
    openPicker();
    const refreshButton = screen.getByRole('button', { name: /refresh voice list/i });
    await waitFor(() => expect(refreshButton).not.toBeDisabled());
    fireEvent.click(refreshButton);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(refreshButton).not.toBeDisabled());
    release(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(hasDeviceClip).toHaveBeenCalledTimes(1);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('managed with an empty list, no clip and no clip support resets the id', async () => {
    listMock.mockResolvedValue([]);
    const { onUpdate } = mount({
      managed: true,
      source: fakeSource({ canPreview: false, hasDeviceClip: async () => false }),
      settings: { voice: 'evicted-uuid', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: SONIOX_DEFAULT_VOICE }));
  });

  it('a region switch never reconciles against the previous source\'s list (own key)', async () => {
    const onUpdate = vi.fn();
    const a = fakeSource({ list: vi.fn(async () => [cloned({ id: 'uuid-A' })] as any) });
    const view = (source: VoiceLibrarySource | null, voice: string) => (
      <SonioxVoiceSection
        settings={{ voice, apiKey: 'k', targetLanguage: 'ja' }}
        onUpdate={onUpdate} source={source} managed={false} isSessionActive={false}
      />
    );
    const { rerender } = render(view(a, 'uuid-A'));
    await waitFor(() => expect(a.list).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    const b = fakeSource({ list: vi.fn(async () => [cloned({ id: 'uuid-B' })] as any) });
    rerender(view(b, 'uuid-B'));
    await new Promise((r) => setTimeout(r, 30));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('going from no source to a source never reconciles against the empty initial list', async () => {
    const onUpdate = vi.fn();
    const view = (source: VoiceLibrarySource | null) => (
      <SonioxVoiceSection
        settings={{ voice: 'uuid-1', apiKey: 'k', targetLanguage: 'ja' }}
        onUpdate={onUpdate} source={source} managed={false} isSessionActive={false}
      />
    );
    const { rerender } = render(view(null));
    rerender(view(fakeSource({ list: vi.fn(async () => [cloned({ id: 'uuid-1' })] as any) })));
    await new Promise((r) => setTimeout(r, 30));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('managed mode renders built-ins only: no fetch, no refresh/create affordances', () => {
    mount({ managed: true, source: null });
    expect(listMock).not.toHaveBeenCalled();
    openPicker();
    // inGrid() (not bare `screen`): `screen.getByRole('grid')` inside it
    // throws if the popover never actually opened, so this fails loudly
    // instead of passing vacuously on a broken openPicker().
    expect(inGrid().queryByRole('button', { name: /refresh voice list/i })).toBeNull();
    expect(inGrid().queryByRole('button', { name: /add a voice/i })).toBeNull();
  });

  it('marks failed clones and offers no selection benefit (label carries the failed hint)', async () => {
    listMock.mockResolvedValue([cloned({ id: 'bad', name: 'Broken', models: [{ model: SONIOX_TTS_MODEL, status: 'failed' }] })]);
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: /broken.*failed/i })).toBeInTheDocument());
  });

  it('import/record are available as soon as a client exists (no consent gate)', async () => {
    listMock.mockResolvedValue([]);
    mount();
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openCreateModal();
    expect(screen.getByRole('button', { name: /import voice/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /record voice/i })).toBeInTheDocument();
  });

  it('cloned voices are deletable (manage list shows a Delete button)', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    expect(within(rowFor('Me')).getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
  });

  it('the refresh button re-fetches the voice list', async () => {
    listMock.mockResolvedValueOnce([]).mockResolvedValueOnce([cloned()]);
    mount();
    openPicker();
    // The refresh button is disabled while the list is loading, and the first
    // fetch having been *called* does not mean it has resolved - clicking in
    // that window is a no-op and the second fetch never happens. Wait for the
    // button a user could actually press.
    const refreshButton = screen.getByRole('button', { name: /refresh voice list/i });
    await waitFor(() => expect(refreshButton).not.toBeDisabled());
    fireEvent.click(refreshButton);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
  });

  // A class name is not a style. `.option-button` exists in Settings.scss, but
  // only nested under `.turn-detection-options`, whose members it stretches with
  // `flex: 1` and whose shared border the CONTAINER draws. Borrowing that class
  // for the standalone retry button in `.setting-description` matched no rule at
  // all, and shipped a browser-default button — invisible to TypeScript, to
  // every render test, and to review, because the class does exist somewhere.
  //
  // So this asserts the pairing that actually broke, against what the browser
  // would really receive: Settings.scss is COMPILED, and the emitted CSS must
  // contain a selector reaching the button through the ancestors the rendered
  // DOM actually places it under. Compiling (rather than parsing the source
  // text) makes the check immune to how the stylesheet is formatted or nested,
  // and it is the only evidence that answers "does the rule reach this element"
  // — a `toContain('.' + cls)` over the source would have passed on the bug.
  it('styles the list-error retry button where it actually lives', async () => {
    listMock.mockRejectedValue(new Error('offline'));
    mount();
    const btn = await screen.findByRole('button', { name: /retry/i });
    const cls = btn.className.trim();
    expect(cls).toBeTruthy();
    expect(cls).not.toBe('option-button');

    // The chain is read off the real DOM, not assumed, and in ORDER: the
    // button must sit in a `.setting-description` which itself sits in a
    // `.settings-section`. Two independent `closest()` calls from the button
    // would only prove both ancestors exist somewhere above it — a reversed
    // nesting would pass them while the descendant selector below could
    // never match. Chaining the second lookup from the first pins the order.
    const description = btn.closest('.setting-description');
    expect(description).not.toBeNull();
    expect(description!.closest('.settings-section')).not.toBeNull();

    const { css } = compile(resolve(__dirname, '../Settings.scss'));
    expect(css).toMatch(new RegExp(String.raw`\.settings-section \.setting-description \.${cls}(?![\w-])`));
  });

  it('a transport failure on the readiness poll leaves only the list-error banner, with no raw fetch message', async () => {
    // Mount and the post-create refresh both succeed; only the refresh that
    // finishCreate runs AFTER the poll dies fails. That pins the list banner
    // to the poll-triggered refresh specifically — with an earlier refresh
    // failing too, the banner would already be up before the poll ran and
    // the test would prove less than it claims. (refresh() swallows its own
    // rejection, so an earlier failure would not have stopped the flow — it
    // would only have muddied what the assertion is about.)
    listMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockRejectedValue(new SonioxVoicesError('network', 'Failed to fetch', 0));
    createMock.mockResolvedValue({ id: 'new-id', name: 'Me', models: [] });
    waitMock.mockRejectedValue(new SonioxVoicesError('network', 'Failed to fetch', 0));
    stubAudioContext(16000, 16000 * 5);
    mount({ managed: true });
    // Managed: the create modal renders only once the first list has settled.
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    // Managed hides the name field (the backend names voices), so the modal's
    // arrival is marked by its confirm button, not the name input.
    const confirm = await screen.findByRole('button', { name: confirmButtonName });
    checkConsent();
    fireEvent.click(confirm);

    // The one surface: the list banner, translated, with its retry.
    await screen.findByText(/could not load your voice/i);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    // And not the other: no capture-error alert at all, and the raw fetch text
    // never reaches the DOM.
    await waitFor(() => expect(waitMock).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/failed to fetch/i)).toBeNull();
  });

  // The guard on the guard: a NON-transport poll outcome is not a duplicate of
  // anything — `voice_failed` carries its own advice ("delete this voice and
  // try a clearer clip") that the list banner does not — so it must keep its
  // alert. Suppressing every poll failure would hide this one.
  it('a voice_failed outcome on the readiness poll still surfaces in the capture-error alert', async () => {
    listMock.mockResolvedValue([]);
    createMock.mockResolvedValue({ id: 'new-id', name: 'Me', models: [] });
    waitMock.mockRejectedValue(new SonioxVoicesError('voice_failed', 'terminal', 503));
    stubAudioContext(16000, 16000 * 5);
    mount({ managed: true });
    // Managed: the create modal renders only once the first list has settled.
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    // Managed hides the name field (the backend names voices), so the modal's
    // arrival is marked by its confirm button, not the name input.
    const confirm = await screen.findByRole('button', { name: confirmButtonName });
    checkConsent();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/processing failed/i));
  });

  // Reported from production 2026-09-05: a "Failed to fetch" in the
  // capture-error alert stayed on screen after the list had reloaded fine.
  // Nothing ever cleared it — the only `setCaptureError(null)` calls sat at
  // the START of the next record/import/preview, so an outage message
  // outlived the outage until the user happened to start a new capture. A
  // successful list load is positive evidence that whatever last went wrong
  // has been superseded, so it clears the banner.
  // REWRITTEN once the delete dialog became the owner of its own failure.
  // The old version asserted that a successful list refresh cleared a stale
  // capture-error BANNER, which only made sense while the section owned the
  // message. It does not any more: a failure raised by an action taken inside
  // a dialog is shown by that dialog, so it clears when the user retries or
  // closes — not because a refresh happened behind the overlay. Asserting the
  // old premise now would be asserting that the error vanishes while the user
  // is still reading it.
  it('a failed delete is reported by the dialog, and clearing it is the dialog closing — not a refresh behind it', async () => {
    listMock.mockResolvedValue([cloned()]);
    deleteMock.mockRejectedValue(new Error('boom'));
    mount();
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'Me' })).toBeInTheDocument());
    confirmDelete();

    // Exactly one alert, and it is inside the delete dialog rather than in the
    // section behind it. `getByRole` (not `queryAll`) is the assertion that
    // the message is not duplicated: two identical role="alert" nodes would
    // be announced twice by a screen reader, which is what an earlier version
    // of this fix produced.
    const dialog = await screen.findByRole('dialog', { name: /delete voice/i });
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(/boom/));
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // The dialog stays open on failure, so the user can read the reason and
    // decide. The old code closed it before the rejection even arrived.
    expect(dialog).toBeInTheDocument();

    // Dismissing is what clears it.
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('onImport rejects a file over 35MB before decoding, creating, or opening the modal', async () => {
    listMock.mockResolvedValue([]);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const bigFile = fakeFile('big.wav', 36 * 1000 * 1000);
    fireEvent.change(fileInput, { target: { files: [bigFile] } });
    await waitFor(() => expectDialogAlert(createDialog(), /too large/i));
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull();
  });

  it('onImport rejects a decoded clip shorter than 3s with the localized message, without opening the modal', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 1); // 1s — below the 3s minimum
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = fakeFile('clip.wav');
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expectDialogAlert(createDialog(), /too short/i));
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull();
  });

  it('onImport rejects a decoded clip longer than 2 minutes with the localized message, without opening the modal', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 130); // 130s — above the 120s maximum
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = fakeFile('clip.wav');
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expectDialogAlert(createDialog(), /too long/i));
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull();
  });

  it('rejects an over-long import from container metadata, without ever decoding it', async () => {
    listMock.mockResolvedValue([]);
    // Short enough to sail through validation IF the decode were ever reached,
    // so the assertion below can only pass via the metadata probe.
    const ctx = stubAudioContext(44100, 44100 * 5);
    stubMetadataProbe(8500); // ~2.4 h: what 34 MB of 32 kbps MP3 actually holds
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const longFile = new File([new Uint8Array(64)], 'podcast.mp3', { type: 'audio/mpeg' });
    fireEvent.change(fileInput, { target: { files: [longFile] } });
    await waitFor(() => expectDialogAlert(createDialog(), /too long/i));
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull();
  });

  it('falls back to the decode when the container reports no usable duration', async () => {
    listMock.mockResolvedValue([]);
    const ctx = stubAudioContext(16000, 16000 * 5);
    stubMetadataProbe('error');
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    // A REAL File, because the probe only runs on a Blob — but jsdom's Blob has
    // no arrayBuffer(), which the decode path needs, so lend it one.
    const file = new File([new Uint8Array(64)], 'clip.wav', { type: 'audio/wav' });
    (file as any).arrayBuffer = async () => new ArrayBuffer(64);
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByPlaceholderText(nameInputPlaceholder)).toBeTruthy());
    expect(ctx.decodeAudioData).toHaveBeenCalled();
  });

  it('onImport accepts a 100s clip — past the old 20s bound, inside the 2-minute one', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 100);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await waitFor(() => expect(screen.getByPlaceholderText(nameInputPlaceholder)).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('selecting multiple files stages only the first (single pending slot; no silent last-wins)', async () => {
    listMock.mockResolvedValue([]);
    createMock.mockResolvedValue({ id: 'new-id', name: 'first', models: [] });
    waitMock.mockResolvedValue({ id: 'new-id', name: 'first', models: [READY] });
    stubAudioContext(16000, 16000 * 5);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput.multiple).toBe(false);
    fireEvent.change(fileInput, {
      target: { files: [fakeFile('first.wav'), fakeFile('second.wav')] },
    });
    // The name field never prefills — confirming it blank falls back to the
    // staged clip's suggested name, which proves the FIRST file won.
    const nameInput = await screen.findByPlaceholderText(nameInputPlaceholder);
    expect(nameInput).toHaveValue('');
    checkConsent();
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(createMock.mock.calls[0][0]).toBe('first');
  });

  it('importing a valid file opens the review phase with an empty name field; confirm calls create, refreshes the list BEFORE closing the dialog, then finishes the ready-wait chain in the background', async () => {
    // Sequenced so each list() call is distinguishable: initial mount load,
    // then the post-create refresh (still processing — this is the one that
    // must land before the modal closes), then finishCreate's refresh once
    // waitUntilReady resolves.
    listMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([cloned({ id: 'new-id', name: 'Custom Name', models: [] })])
      .mockResolvedValueOnce([cloned({ id: 'new-id', name: 'Custom Name', models: [READY] })]);
    createMock.mockResolvedValue({ id: 'new-id', name: 'Custom Name', models: [] });
    // Held open deliberately: this proves the modal's close doesn't wait on
    // waitUntilReady (only on create + the one refresh), and lets us inspect
    // state at the "closed but not yet ready" midpoint before resolving it.
    let resolveWait: (v: unknown) => void = () => {};
    waitMock.mockReturnValue(new Promise((resolve) => { resolveWait = resolve; }));
    stubAudioContext(16000, 16000 * 5); // 5s — valid
    const { onUpdate } = mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = fakeFile('my-clip.wav');
    fireEvent.change(fileInput, { target: { files: [file] } });

    const nameInput = await screen.findByPlaceholderText(nameInputPlaceholder);
    expect(nameInput).toHaveValue(''); // no prefill — the placeholder shows instead
    expect(createMock).not.toHaveBeenCalled(); // staged, not yet uploaded

    fireEvent.change(nameInput, { target: { value: 'Custom Name' } });
    checkConsent();
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));

    await waitFor(() => expect(createMock).toHaveBeenCalledWith('Custom Name', file, 'my-clip.wav'));
    // The dialog closes only once create() AND the post-create refresh
    // resolve.
    await waitFor(() => expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull());
    expect(listMock).toHaveBeenCalledTimes(2); // mount load + the one refresh that gates the close

    // The refreshed (still-processing) list is already reflected in the
    // picker right after close — proving refresh() landed before the close,
    // not after. Reopened first because `openCreateModal()` closes the
    // popover as the modal opens (final-review finding 2), so the rows have
    // to be brought back on screen before they can be inspected. That does
    // not weaken the ordering claim this case exists for: the list state
    // asserted below was captured by the refresh that GATED the close, which
    // the assertion above already pinned as having happened by then.
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: /Custom Name.*processing/i })).toBeInTheDocument());
    expect(onUpdate).not.toHaveBeenCalled(); // auto-select hasn't run yet — still awaiting waitUntilReady

    // Background chain continues after close: waitUntilReady resolves →
    // refresh (3rd list call) → auto-select.
    resolveWait({ id: 'new-id', name: 'Custom Name', models: [READY] });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: 'new-id' }));
    expect(listMock).toHaveBeenCalledTimes(3);
  });

  it('shows the busy spinner on the accept button while create() is pending, with both buttons disabled; resolving create → refresh closes the dialog', async () => {
    listMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([cloned({ id: 'new-id', name: 'x', models: [] })]);
    let resolveCreate: (v: unknown) => void = () => {};
    createMock.mockReturnValue(new Promise((resolve) => { resolveCreate = resolve; }));
    // Never resolves: this test only cares about the create-then-refresh
    // handoff that closes the modal, not the background ready-wait chain —
    // leaving waitUntilReady pending keeps the post-close refresh count
    // (asserted below) deterministic instead of racing finishCreate's own
    // refresh.
    waitMock.mockReturnValue(new Promise(() => {}));
    stubAudioContext(16000, 16000 * 5);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await screen.findByPlaceholderText(nameInputPlaceholder);

    checkConsent();
    const dialog = createDialog();
    const acceptButton = within(dialog).getByRole('button', { name: confirmButtonName });
    const cancelButton = within(dialog).getByRole('button', { name: /^cancel$/i });
    fireEvent.click(acceptButton);

    expect(createMock).toHaveBeenCalled();
    expect(screen.getByTestId('soniox-clone-confirm-busy-spinner')).toBeInTheDocument();
    expect(acceptButton).toBeDisabled();
    expect(cancelButton).toBeDisabled();

    resolveCreate({ id: 'new-id', name: 'x', models: [] });
    await waitFor(() => expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull());
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('soniox-clone-confirm-busy-spinner')).toBeNull();
  });

  it('renders a custom player for the staged clip instead of native <audio controls>; clicking play invokes HTMLMediaElement.play', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 5);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await screen.findByPlaceholderText(nameInputPlaceholder);

    // The object URL is created in an effect, so the player renders one commit
    // after the name input awaited above - which is already present on the
    // modal's first render. Anchoring on it therefore raced the player and this
    // test failed roughly one run in twelve. Wait for the player's own control,
    // scoped to the confirm dialog: the picker's ~200 preset rows (still open
    // behind it) and their own ▶ buttons share the exact "Play" name.
    const dialog = createDialog();
    const playButton = await within(dialog).findByRole('button', { name: /^play$/i });

    const audioEl = dialog.querySelector('audio');
    expect(audioEl).not.toBeNull();
    expect(audioEl!.hasAttribute('controls')).toBe(false); // custom player, not native chrome

    fireEvent.click(playButton);
    expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it('importing a file whose basename strips to empty falls back to the "My Voice N" default in the modal', async () => {
    listMock.mockResolvedValue([]);
    createMock.mockResolvedValue({ id: 'new-id', name: 'x', models: [] });
    waitMock.mockResolvedValue({ id: 'new-id', name: 'x', models: [READY] });
    stubAudioContext(16000, 16000 * 5); // 5s — valid
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    // ".wav" strips to an empty basename via the `.[^.]+$` replace.
    const file = fakeFile('.wav');
    fireEvent.change(fileInput, { target: { files: [file] } });

    const nameInput = await screen.findByPlaceholderText(nameInputPlaceholder);
    expect(nameInput).toHaveValue(''); // no prefill — fallback applies at confirm time

    checkConsent();
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(createMock.mock.calls[0][0]).toBe('My Voice {{n}}');
  });

  it('refuses to delete the selected voice while a session is active (reported in the dialog, no API call)', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount({ settings: { voice: 'uuid-1', apiKey: 'k', targetLanguage: 'ja' }, isSessionActive: true });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'Me' })).toBeInTheDocument());
    confirmDelete();
    await waitFor(() => expectDialogAlert(deleteDialog(), /active session/i));
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('says that a trial uses the selected voice, when it is one', async () => {
    registerOccupied({ get: () => 'trial', subscribe: () => () => {} });
    try {
      listMock.mockResolvedValue([cloned()]);
      mount({ settings: { voice: 'uuid-1', apiKey: 'k', targetLanguage: 'ja' }, isSessionActive: true });
      await waitFor(() => expect(listMock).toHaveBeenCalled());
      openPicker();
      await waitFor(() => expect(inGrid().getByRole('button', { name: 'Me' })).toBeInTheDocument());
      confirmDelete();
      await waitFor(() => expectDialogAlert(deleteDialog(), /^A trial is using this voice\./));
      expect(deleteMock).not.toHaveBeenCalled();
    } finally {
      registerOccupied({ get: () => null, subscribe: () => () => {} });
    }
  });

  it('surfaces a failed delete in the delete dialog, which stays open', async () => {
    listMock.mockResolvedValue([cloned()]);
    deleteMock.mockRejectedValue(new Error('boom'));
    mount();
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    confirmDelete();
    await waitFor(() => expectDialogAlert(deleteDialog(), /boom/));
  });

  it('renders processing/failed clones as disabled options; ready clones stay selectable', async () => {
    listMock.mockResolvedValue([
      cloned(),
      cloned({ id: 'proc', name: 'Cooking', models: [{ model: SONIOX_TTS_MODEL, status: 'processing' }] }),
      cloned({ id: 'bad', name: 'Broken', models: [{ model: SONIOX_TTS_MODEL, status: 'failed' }] }),
    ]);
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: /Cooking/ })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Me' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /Cooking/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Broken/ })).toBeDisabled();
  });

  it('clears the previous project\'s clones as soon as the API key changes', async () => {
    listMock.mockResolvedValueOnce([cloned()]).mockReturnValueOnce(new Promise(() => {}));
    const onUpdate = vi.fn();
    const props = { settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k' }, onUpdate, source: fakeSource(), managed: false, isSessionActive: false };
    const { rerender } = render(<SonioxVoiceSection {...props} />);
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    // A changed API key means a (possibly) different project — in production
    // this is a fresh SonioxVoicesClient instance behind a fresh memoized
    // source (ProviderSpecificSettings.tsx's useMemo keyed on the key
    // string); a new fakeSource() here plays that same role.
    rerender(<SonioxVoiceSection {...props} settings={{ voice: SONIOX_DEFAULT_VOICE, apiKey: 'other-key' }} source={fakeSource()} />);
    // The new key's fetch never resolves — the old project's clone must
    // already be gone rather than lingering selectable.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Me' })).toBeNull());
  });

  it('a late auto-select does not overwrite a voice the user picked while the clone was processing', async () => {
    listMock.mockResolvedValue([]);
    createMock.mockResolvedValue({ id: 'new-id', name: 'x', models: [] });
    let resolveWait: (v: unknown) => void = () => {};
    waitMock.mockReturnValue(new Promise((resolve) => { resolveWait = resolve; }));
    stubAudioContext(16000, 16000 * 5);
    const onUpdate = vi.fn();
    const props = { settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k' }, onUpdate, source: fakeSource(), managed: false, isSessionActive: false };
    const { rerender } = render(<SonioxVoiceSection {...props} />);
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await screen.findByPlaceholderText(nameInputPlaceholder);
    checkConsent();
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());

    // The user picks a different voice while the clone is still processing.
    // The API key (and therefore the source) is unchanged — only `voice`
    // moves — so `source` is deliberately NOT replaced on this rerender.
    rerender(<SonioxVoiceSection {...props} settings={{ voice: 'Orion', apiKey: 'k' }} />);

    resolveWait({ id: 'new-id', name: 'x', models: [READY] });
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(onUpdate).not.toHaveBeenCalledWith({ voice: 'new-id' });
  });

  it('a late auto-select does not fire after the API key changed mid-processing', async () => {
    listMock.mockResolvedValue([]);
    createMock.mockResolvedValue({ id: 'new-id', name: 'x', models: [] });
    let resolveWait: (v: unknown) => void = () => {};
    waitMock.mockReturnValue(new Promise((resolve) => { resolveWait = resolve; }));
    stubAudioContext(16000, 16000 * 5);
    const onUpdate = vi.fn();
    const props = { settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k' }, onUpdate, source: fakeSource(), managed: false, isSessionActive: false };
    const { rerender } = render(<SonioxVoiceSection {...props} />);
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await screen.findByPlaceholderText(nameInputPlaceholder);
    checkConsent();
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());

    // The user swaps to a different project's key while the clone processes —
    // the old project's UUID must not be written under the new key. A new
    // fakeSource() mirrors the fresh memoized source a real key swap produces.
    rerender(<SonioxVoiceSection {...props} settings={{ voice: SONIOX_DEFAULT_VOICE, apiKey: 'other-key' }} source={fakeSource()} />);

    resolveWait({ id: 'new-id', name: 'x', models: [READY] });
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(onUpdate).not.toHaveBeenCalledWith({ voice: 'new-id' });
  });

  // With no source there is no list to reconcile against, so a stale UUID is
  // left alone and rendered as a disabled neutral "Custom voice" row.
  it('managed mode with no source shows a stale UUID as a disabled neutral row', () => {
    mount({ managed: true, source: null, settings: { voice: 'stale-uuid', apiKey: '' } });
    openPicker();
    // No source: nothing to reconcile against, so the id stays, labelled neutrally.
    expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeDisabled();
    // Still grouped under "My Voices", not "Presets" — the picker's own
    // group label is a `role="columnheader"` (VoicePicker.tsx:771-772), and
    // this row must sit BEFORE the "Presets" header in the grid, in the
    // clones section the placeholder was pushed into.
    const presetsHeader = screen.getByRole('columnheader', { name: /Presets/i }).closest('[role="row"]')!;
    expect(rowFor('Custom voice').compareDocumentPosition(presetsHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // A managed account with a healthy voice cannot replace it by recording
  // again: the backend's POST /ensure returns the voice it already holds and
  // ignores the uploaded clip, rebuilding only when the voice is gone at
  // Soniox or terminally failed. Offering the affordance anyway would report
  // success and change nothing audible.
  it('managed mode withdraws the add-voice affordance while a healthy voice exists, and its count says the one slot is taken', async () => {
    // The count beside "Custom voices" is what says why there is no add row:
    // the account's one voice slot is in use (owner, 2026-10-12). No note
    // under the picker: with two rows it would sit between them.
    listMock.mockResolvedValue([cloned()]);
    const { container } = mount({ managed: true, source: fakeSource() });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    expect(screen.queryByRole('button', { name: /add a voice/i })).toBeNull();
    // The delete button is the way forward, so it must still be there.
    await waitFor(() => expect(screen.getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    expect(within(rowFor('My voice')).getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Custom voices (1/1)' })).toBeInTheDocument();
    expect(container.querySelector('.voice-library-info')).toBeNull();
  });

  it('managed mode counts an empty slot, and an own key shows no count: its limit is the Soniox project\'s, unknown here', async () => {
    const managedMount = mount({ managed: true, source: fakeSource() });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('columnheader', { name: 'Custom voices (0/1)' })).toBeInTheDocument());
    managedMount.unmount();

    mount();
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    openPicker();
    expect(screen.getByRole('columnheader', { name: 'Custom voices' })).toBeInTheDocument();
  });

  it('managed mode keeps record/import when the existing voice terminally failed', async () => {
    // The backend DOES rebuild from a fresh clip in this case, so withdrawing
    // the affordances here would strand the user with a dead voice.
    listMock.mockResolvedValue([cloned({ models: [{ model: SONIOX_TTS_MODEL, status: 'failed' }] })]);
    mount({ managed: true, source: fakeSource({ canPreview: false }) });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openCreateModal();
    expect(screen.getByRole('button', { name: /record voice/i })).toBeInTheDocument();
    // The replace-restriction hint is reachable (manageNote renders inside
    // this same modal — VoiceCreateModal.tsx:364) but must NOT appear here:
    // creation genuinely is permitted in this state. Scoped to the dialog so
    // it fences the actual regression (the hint leaking into a state where
    // it doesn't belong) rather than a coincidental absence elsewhere.
    expect(
      within(screen.getByRole('dialog', { name: /add a voice/i })).queryByText(
        /delete this voice before recording a new one/i
      )
    ).toBeNull();
  });

  it('BYOK keeps record/import with a healthy clone listed — the replace restriction is managed-only', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount();
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openCreateModal();
    expect(screen.getByRole('button', { name: /record voice/i })).toBeInTheDocument();
    // Same reasoning as the managed/terminally-failed case above: the hint is
    // Soniox-managed-only, so a BYOK create modal must never show it.
    expect(
      within(screen.getByRole('dialog', { name: /add a voice/i })).queryByText(
        /delete this voice before recording a new one/i
      )
    ).toBeNull();
  });

  // Eviction is the NORMAL outcome of a small LRU cache serving unbounded
  // users. When this device still holds the clip, the id is kept (a Start
  // rebuilds the voice) and its neutral row must be deletable, or the
  // on-device recording would stay there forever.
  it('managed mode lets an evicted voice\'s placeholder be deleted, clearing the stale setting', async () => {
    listMock.mockResolvedValue([]);
    const source = fakeSource({ canPreview: false, hasDeviceClip: async () => true });
    const { onUpdate } = mount({
      managed: true,
      source,
      settings: { voice: 'evicted-uuid', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeInTheDocument());
    confirmDelete();
    // DELETE /mine answers 200 with no row, so this is safe and idempotent.
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith('evicted-uuid'));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: SONIOX_DEFAULT_VOICE }));
  });

  it('BYOK still refuses to delete an unknown id — there it belongs to another project', async () => {
    listMock.mockResolvedValue([]);
    mount({ settings: { voice: 'someone-elses-uuid', apiKey: 'k', targetLanguage: 'ja' } });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeInTheDocument());
    expect(within(rowFor('Custom voice')).queryByRole('button', { name: /^delete$/i })).toBeNull();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('surfaces a half-completed managed delete instead of reporting success', async () => {
    // The voice is gone but its recording is still on this device. The banner
    // must say which half failed — silence here would leave biometric
    // material behind under a claim it was removed.
    listMock.mockResolvedValue([cloned()]);
    deleteMock.mockRejectedValue(new SonioxVoicesError('clip_clear_failed', 'denied', 0));
    mount({ managed: true, source: fakeSource({ canPreview: false }) });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    confirmDelete();
    await waitFor(() =>
      expect(screen.queryByText(/could not be removed from this device/i)).not.toBeNull()
    );
  });

  it('a half-completed managed delete still refreshes the list and resets the stored voice', async () => {
    // clip_clear_failed is the ONE failure where the backend delete already
    // succeeded. Bailing out on it would leave the deleted voice listed and
    // still selected, so the next Start would 409 clip_required, upload the
    // surviving clip, and silently rebuild the voice the user just deleted.
    listMock.mockResolvedValueOnce([cloned()]).mockResolvedValue([]);
    deleteMock.mockRejectedValue(new SonioxVoicesError('clip_clear_failed', 'denied', 0));
    const { onUpdate } = mount({
      managed: true,
      source: fakeSource({ canPreview: false }),
      settings: { voice: 'uuid-1', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    confirmDelete();
    // The list is re-fetched...
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    // ...and the setting stops pointing at a voice that no longer exists.
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: SONIOX_DEFAULT_VOICE }));
    // The clip failure is still reported, just after the panel tells the truth.
    expect(screen.queryByText(/could not be removed from this device/i)).not.toBeNull();
  });

  // AN ERRORED LIST IS NOT AN EMPTY LIST. After a failed GET /mine the panel
  // knows nothing about the account's voice, and both managed-only
  // affordances decide on exactly that knowledge.
  it('managed mode offers no delete for the placeholder when the list fetch FAILED', async () => {
    // The healthy voice is invisible only because the fetch failed. `delete`
    // ignores the id and issues an unconditional DELETE /mine, so one click
    // would destroy the real voice at Soniox AND the reference clip that is
    // the only thing able to rebuild it.
    listMock.mockRejectedValue(new Error('offline'));
    mount({
      managed: true,
      source: fakeSource({ canPreview: false }),
      settings: { voice: 'real-uuid', apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(screen.queryByText(/could not load your voice/i)).not.toBeNull());
    openPicker();
    await waitFor(() => expect(inGrid().getByRole('button', { name: 'Custom voice' })).toBeInTheDocument());
    expect(within(rowFor('Custom voice')).queryByRole('button', { name: /^delete$/i })).toBeNull();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('managed mode withholds record/import when the list fetch FAILED', async () => {
    // `clones` is [] because nothing arrived, not because nothing exists —
    // so offering Record here reproduces the original no-op the C3 fix is
    // about: the backend hands back the existing voice and ignores the clip.
    listMock.mockRejectedValue(new Error('offline'));
    mount({ managed: true, source: fakeSource({ canPreview: false }) });
    await waitFor(() => expect(screen.queryByText(/could not load your voice/i)).not.toBeNull());
    openPicker();
    // Grid-scoped (see the comment on the same assertion above) so a broken
    // openPicker() fails loudly instead of passing vacuously.
    expect(inGrid().queryByRole('button', { name: /add a voice/i })).toBeNull();
  });

  it('BYOK keeps record/import after a failed list fetch — the unknown-list rule is managed-only', async () => {
    // BYOK's list error means "check the API key", and its create path does
    // not depend on knowing what the project already holds.
    listMock.mockRejectedValue(new Error('offline'));
    mount();
    await waitFor(() => expect(screen.queryByText(/could not load cloned voices/i)).not.toBeNull());
    openCreateModal();
    expect(screen.getByRole('button', { name: /record voice/i })).toBeInTheDocument();
  });

  it('the confirm button stays disabled until the usage-rights checkbox is checked', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 5);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await screen.findByPlaceholderText(nameInputPlaceholder);

    const acceptButton = screen.getByRole('button', { name: confirmButtonName });
    expect(acceptButton).toBeDisabled();
    fireEvent.click(acceptButton);
    expect(createMock).not.toHaveBeenCalled();

    checkConsent();
    expect(acceptButton).not.toBeDisabled();
  });

  it('cancel discards the pending clip without calling create', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 5);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    await screen.findByPlaceholderText(nameInputPlaceholder);

    // Scoped: the create modal (still open behind this one — see
    // openCreateModal's comment) has its own "Cancel" button too.
    fireEvent.click(within(createDialog()).getByRole('button', { name: /^cancel$/i }));

    expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull();
    expect(createMock).not.toHaveBeenCalled();
  });

  it('a voice_name_conflict on confirm keeps the modal open with the mapped message, and a retry succeeds', async () => {
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 5);
    createMock
      .mockRejectedValueOnce(new SonioxVoicesError('voice_name_conflict', 'conflict', 409))
      .mockResolvedValueOnce({ id: 'ok-id', name: 'Retry Name', models: [] });
    waitMock.mockResolvedValue({ id: 'ok-id', name: 'Retry Name', models: [READY] });
    const { onUpdate } = mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    const nameInput = await screen.findByPlaceholderText(nameInputPlaceholder);

    checkConsent();
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/already exists/i));
    // Modal is still open with the clip intact — rename and retry.
    expect(screen.getByPlaceholderText(nameInputPlaceholder)).toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: 'Retry Name' } });
    fireEvent.click(screen.getByRole('button', { name: confirmButtonName }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ voice: 'ok-id' }));
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByPlaceholderText(nameInputPlaceholder)).toBeNull();
  });

  it('recording a clip opens the review phase with the "My Voice N" default name', async () => {
    listMock.mockResolvedValue([]);
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const gum = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } });
    // Plain mutable field (mirrors VoiceLibrarySection.test.tsx's own
    // FakeAudioContext) — VoiceCreateModal assigns `processor.onaudioprocess
    // = fn` directly, so capturing the created processor object and reading
    // its property back is enough; no getter/setter indirection needed.
    // `any` sidesteps TS narrowing the closure-assigned variable to `null`
    // (it can't see the write, which happens inside a method invoked
    // indirectly by VoiceCreateModal's own recording code).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let processorNode: any = null;
    class FakeAudioContext {
      sampleRate = 16000;
      destination = {};
      createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
      createScriptProcessor() {
        processorNode = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
        return processorNode;
      }
      close = vi.fn().mockResolvedValue(undefined);
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);

    try {
      mount();
      openCreateModal();
      fireEvent.click(screen.getByRole('button', { name: /record voice/i }));
      // findByRole (not a gum-called waitFor): the button relabels to "Stop
      // recording" only after startRecording's awaits finish and the state
      // update renders — awaiting the gum call alone is scheduling-dependent.
      const stopButton = await screen.findByRole('button', { name: /stop recording/i });
      // Feed one chunk so the captured clip isn't empty.
      processorNode?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(0.1) } });
      fireEvent.click(stopButton);

      const nameInput = await screen.findByPlaceholderText(nameInputPlaceholder);
      expect(nameInput).toHaveValue(''); // no prefill; "My Voice N" applies only if confirmed blank
      expect(createMock).not.toHaveBeenCalled(); // staged, not yet uploaded
    } finally {
      if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
      else delete (navigator as { mediaDevices?: unknown }).mediaDevices;
      vi.unstubAllGlobals();
    }
  });

  it('previews a ready clone with the target language pair, at speed 1.0 in auto mode', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount({ settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' } });
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    expect(synthesizeMock.mock.calls[0][0]).toMatchObject({
      apiKey: 'k',
      voice: 'uuid-1',
      language: 'ja',
      text: 'こんにちは。これはこの声の短い試聴です。',
      speed: 1,
    });
  });

  it('previews at the fixed speed, clamped to the voice\'s 0.7-1.3 range', async () => {
    useSettingsStore.setState({ playbackSpeedMode: 'fixed', fixedSpeed: 1.8 });
    listMock.mockResolvedValue([cloned()]);
    mount({ settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' } });
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    expect(synthesizeMock.mock.calls[0][0]).toMatchObject({ speed: 1.3 });
  });

  it('falls back to the English pair for a target language with no seeded sentence', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount({ settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'cy' } });
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    expect(synthesizeMock.mock.calls[0][0]).toMatchObject({
      language: 'en',
      text: 'Hello. This is a short preview of how this voice sounds.',
    });
  });

  it('reuses the cached clip on a second preview of the same voice', async () => {
    listMock.mockResolvedValue([cloned()]);
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    const row = rowFor('Me');
    fireEvent.click(within(row).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    // Stop, then play again — no second synthesis, no second charge.
    fireEvent.click(within(row).getByRole('button', { name: /^stop$/i }));
    fireEvent.click(within(row).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(within(row).getByRole('button', { name: /^stop$/i })).toBeInTheDocument());
    expect(synthesizeMock).toHaveBeenCalledTimes(1);
  });

  it('a remount with an equivalent source (settings panel reopened) does not lose a cached preview', async () => {
    // Regression coverage for the mount-time cache wipe: the settings panel
    // lives inside <Activity>, which tears down and recreates this
    // component's effects on every hide/show. A plain
    // `useEffect(() => clearPreviewCache(), [source])` fires on EVERY mount,
    // not only on an actual source change -- which would spend the user's
    // wallet balance and take the account's exclusivity lease again on the
    // very next listen after simply reopening settings. See
    // previewCache.ts's module docstring for why the cache was moved out of
    // the component in the first place.
    listMock.mockResolvedValue([cloned()]);
    const { unmount } = mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    unmount();

    // A fresh mount with an equivalent (not the same object) source, exactly
    // as Activity's remount would produce.
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(within(rowFor('Me')).getByRole('button', { name: /^stop$/i })).toBeInTheDocument());
    expect(synthesizeMock).toHaveBeenCalledTimes(1);
  });

  it('does not replay a preview cached under a previous API key after the client changes', async () => {
    // A changed API key means a (possibly) different Soniox project: audio
    // cached against the old project's UUIDs must not replay under the new
    // key — that would mean hearing another project's cloned voice.
    listMock.mockResolvedValue([cloned()]);
    const onUpdate = vi.fn();
    const props = {
      settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' },
      onUpdate,
      source: fakeSource(),
      managed: false,
      isSessionActive: false,
    };
    const { rerender } = render(<SonioxVoiceSection {...props} />);
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^stop$/i }));

    // A new fakeSource() mirrors the fresh memoized source a real key swap
    // produces in ProviderSpecificSettings.tsx.
    rerender(<SonioxVoiceSection {...props} settings={{ ...props.settings, apiKey: 'other-key' }} source={fakeSource()} />);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(2));
  });

  it('discards a preview that resolves after the API key changed', async () => {
    // The in-flight case the clear-on-change effect cannot cover on its own:
    // it clears at swap time, but a request started under the OLD key lands
    // afterwards and would both play the old project's audio and reseed the
    // NEW key's cache with it.
    listMock.mockResolvedValue([cloned()]);
    let release: (v: { audio: Float32Array; sampleRate: number }) => void = () => {};
    synthesizeMock.mockImplementationOnce(() => new Promise((res) => { release = res; }));
    const props = {
      settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' },
      onUpdate: vi.fn(),
      source: fakeSource(),
      managed: false,
      isSessionActive: false,
    };
    const { rerender } = render(<SonioxVoiceSection {...props} />);
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));

    // Swap the key while the synthesis is still in flight, then let it land.
    // A new fakeSource() mirrors the fresh memoized source a real key swap
    // produces in ProviderSpecificSettings.tsx.
    rerender(<SonioxVoiceSection {...props} settings={{ ...props.settings, apiKey: 'other-key' }} source={fakeSource()} />);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    release({ audio: new Float32Array(2048), sampleRate: 24000 });
    await waitFor(() => expect(screen.queryByRole('button', { name: /synthesizing/i })).toBeNull());

    // Neither played...
    expect(screen.queryByRole('button', { name: /^stop$/i })).toBeNull();
    // ...nor cached: the next click has to synthesize again.
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(2));
  });

  it('renders no preview button for processing or failed clones', async () => {
    listMock.mockResolvedValue([
      cloned({ id: 'proc', name: 'Cooking', models: [{ model: SONIOX_TTS_MODEL, status: 'processing' }] }),
      cloned({ id: 'bad', name: 'Broken', models: [{ model: SONIOX_TTS_MODEL, status: 'failed' }] }),
    ]);
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: /Cooking/ })).toBeInTheDocument());
    expect(within(rowFor(/Cooking/)).queryByRole('button', { name: /^play$/i })).toBeNull();
    expect(within(rowFor(/Broken/)).queryByRole('button', { name: /^play$/i })).toBeNull();
  });

  it('surfaces a mapped synthesis failure in the capture-error banner (BYOK 401 still says check the API key)', async () => {
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError('unauthenticated', 'bad key', 401));
    mount({ managed: false });
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/check the API key/i);
  });

  it('maps a managed preview\'s 401 to "sign in", not the BYOK API-key copy', async () => {
    // ManagedVoicesClient.fetchWithAuth throws `authentication_required` (401)
    // whenever the Better Auth token is missing or expired -- routine, not
    // exotic -- and a backend 401 reaches the same arm through
    // throwBackendError. A managed user has no API key to check; the correct
    // remedy (sign in) is sitting in mapCreateError's existing, already
    // translated copy one function above.
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError('authentication_required', 'sign in again', 401));
    mount({ managed: true });
    // Managed: the picker's clone row renders only once the first list has settled.
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('My voice')).getByRole('button', { name: /^play$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/sign in to build a custom voice/i);
    expect(alert).not.toHaveTextContent(/check the API key/i);
  });

  // The 402/409 arms describe ManagedVoicesClient.sessionKey's own failure
  // modes — a managed preview's session-key mint, not a direct Soniox call —
  // so they must only fire for a managed source.
  it('maps a managed preview\'s 402 to "top up your balance", not the BYOK auth/quota copy', async () => {
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError('insufficient_balance', 'no funds', 402));
    mount({ managed: true });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('My voice')).getByRole('button', { name: /^play$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/top up your balance/i);
  });

  it.each(['org_insufficient_balance', 'org_wallet_frozen', 'org_balance_held', 'not_org_member'])('words a managed preview\'s %s refusal as the organization\'s notice and refetches the wallet', async (errorType) => {
    const refetchQuotaMock = vi.fn(async () => {});
    useAccountStore.getState().setRefreshAccount(refetchQuotaMock);
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError(errorType, 'refused', errorType === 'not_org_member' || errorType === 'org_wallet_frozen' ? 403 : 402));
    mount({ managed: true });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('My voice')).getByRole('button', { name: /^play$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent(/top up your balance to preview/i);
    expect(alert).toHaveTextContent(/organization/i);
    expect(refetchQuotaMock).toHaveBeenCalledTimes(1);
    useAccountStore.getState().setRefreshAccount(null);
  });

  it('maps a managed preview\'s 409 to "a session is running"', async () => {
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError('active_lease', 'busy', 409));
    mount({ managed: true });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'My voice' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('My voice')).getByRole('button', { name: /^play$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/session is running/i);
  });

  it('does NOT reinterpret a BYOK preview\'s 402/409 as a balance/session problem — those describe the managed mint, not Soniox\'s own API', async () => {
    // A BYOK user's own Soniox project can answer 402 (out of Soniox credit)
    // or 409 directly. Telling them to "top up your balance" points at a
    // Sokuji billing page that has nothing to do with it.
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError('insufficient_balance', 'soniox says no funds', 402));
    mount({ managed: false });
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveTextContent(/top up your balance/i);
    expect(alert).not.toHaveTextContent(/session is running/i);
  });

  it('keeps the banner empty when the preview was cancelled by the user', async () => {
    listMock.mockResolvedValue([cloned()]);
    synthesizeMock.mockRejectedValue(new SonioxVoicesError('aborted', 'Preview cancelled', 0));
    mount();
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers no preview affordance and no cost hint without an API key', async () => {
    mount({ settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: '', targetLanguage: 'ja' }, source: null });
    openPicker();
    // Grid-scoped so a broken openPicker() fails loudly instead of passing
    // vacuously (see the comment on "managed mode renders built-ins only").
    // The cost hint below is NOT scoped the same way: it renders inside
    // VoiceCreateModal, never inside the grid at all, so this correctly
    // stays a screen-level absence check regardless of popover state.
    expect(inGrid().queryByRole('button', { name: /^play$/i })).toBeNull();
    expect(screen.queryByText(/your own Soniox quota/i)).toBeNull();
  });

  it('renders the cost hint inside the add-voice modal, not as a standalone setting item', async () => {
    // The hint now lives alongside the controls it describes (design §4.3:
    // "manageNote moves inside the create modal"). Only the ancestry
    // assertions actually pin placement — mere presence would not catch a
    // regression, since a <div> keeps offscreen content in the DOM too.
    mount();
    openCreateModal();
    const hint = await screen.findByText(/your own Soniox quota/i);
    expect(hint.closest('.voice-create-modal__note')).not.toBeNull();
    expect(hint.closest('.setting-item')).toBeNull();
  });

  it('keeps preview available during an active session', async () => {
    // Deliberate: VoiceLibrarySection's contract keeps import/rename/delete
    // open mid-session so users can stage voices for the next one, and preview
    // audio goes to the default output rather than the session's (possibly
    // virtual) device, so it cannot leak into a meeting.
    listMock.mockResolvedValue([cloned()]);
    mount({ isSessionActive: true });
    openPicker();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument());
    fireEvent.click(within(rowFor('Me')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
  });

  // ---- Task 7: presets are auditionable through the same paths as clones ----

  it('auditions a preset through the same mint-and-report path as a clone', async () => {
    // A managed source built from the REAL managedVoiceSource wrapper (not
    // this file's hand-rolled fakeSource), so the assertions below observe
    // the actual mint (sessionKey) → synthesize → report-done (previewDone)
    // pipeline a preview travels through — proving a PRESET's id reaches it
    // exactly the way a clone's UUID always has.
    const client = fakeManagedClient();
    const source = managedVoiceSource(client, 'user-a', { synthesize: synthesizeMock });
    mount({
      managed: true,
      source,
      settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: '', targetLanguage: 'ja' },
    });
    await waitFor(() => expect(client.mine).toHaveBeenCalled());
    openPicker();
    fireEvent.click(within(rowFor('Grace')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(client.sessionKey).toHaveBeenCalledWith({ mode: 'voice_preview' }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    expect(synthesizeMock.mock.calls[0][0]).toMatchObject({ voice: 'Grace', language: 'ja' });
    await waitFor(() => expect(client.previewDone).toHaveBeenCalledTimes(1));
  });

  it('caches a preset audition per language and speed, but treats a changed speed as a cache miss', async () => {
    // Fix round 1: the previous version of this case clicked twice at the
    // SAME language+speed, which only proves a cache HIT, not that the cache
    // is keyed on language/speed at all (a cache keyed on voice id alone
    // would pass it too). This proves the keying: change one key component
    // (speed here) with everything else — the source object included, so a
    // source swap's own cache-clear effect can't be mistaken for this — held
    // fixed, and a second synthesis must happen.
    listMock.mockResolvedValue([]);
    const source = fakeSource();
    const props = {
      settings: { voice: SONIOX_DEFAULT_VOICE, apiKey: 'k', targetLanguage: 'ja' },
      onUpdate: vi.fn(),
      source,
      managed: false,
      isSessionActive: false,
    };
    const { rerender } = render(<SonioxVoiceSection {...props} />);
    openPicker();
    const row = rowFor('Grace');
    fireEvent.click(within(row).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(1));
    fireEvent.click(within(row).getByRole('button', { name: /^stop$/i }));

    // Same key (same language, same speed): a second click is a cache hit.
    fireEvent.click(within(row).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(within(row).getByRole('button', { name: /^stop$/i })).toBeInTheDocument());
    expect(synthesizeMock).toHaveBeenCalledTimes(1);
    fireEvent.click(within(row).getByRole('button', { name: /^stop$/i }));

    // Now change ONLY the speed. A real cache miss, not a repeat.
    act(() => { useSettingsStore.setState({ playbackSpeedMode: 'fixed', fixedSpeed: 1.2 }); });
    rerender(<SonioxVoiceSection {...props} />);
    fireEvent.click(within(rowFor('Grace')).getByRole('button', { name: /^play$/i }));
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledTimes(2));
  });

  it('stages the clip and switches the same dialog to its review phase', async () => {
    // onImport still stages `pending`; what changed is where that lands. The
    // clip's review is a phase of the dialog the user already had open, so
    // this asserts the SINGLE dialog is still present with the name field in
    // it — and, below, that no second dialog was opened. The modal's own
    // success path does call onClose(); `isOpen={creating || !!createReview}`
    // is what keeps it on screen, which is why one dialog remains.

    // Named-dialog count, not `getAllByRole('dialog')`: the picker's floating
    // wrapper is an unnamed role="dialog" that legitimately stays open too.
    const namedDialogs = () =>
      screen.getAllByRole('dialog').filter((d) => d.getAttribute('aria-label'));
    listMock.mockResolvedValue([]);
    stubAudioContext(16000, 16000 * 5);
    mount();
    openCreateModal();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [fakeFile('clip.wav')] } });
    expect(await screen.findByPlaceholderText(nameInputPlaceholder)).toBeInTheDocument();
    expect(createDialog()).toBeInTheDocument();
    // The point of the merge: one dialog, not two stacked ones.
    expect(namedDialogs()).toHaveLength(1);
  });
});
