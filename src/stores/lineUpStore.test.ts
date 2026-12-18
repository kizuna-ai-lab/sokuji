import { describe, it, expect, beforeEach, vi } from 'vitest';

const { stored, getSetting, setSetting, model } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  const model = {
    scan: Promise.resolve() as Promise<void>,
    initialized: true,
    resolved: { translation: 'bing-translator', tts: 'edge-tts' } as { translation: string | null; tts: string | null },
    /** Per direction ('ja>en'), when a test needs the two directions to differ. */
    byDirection: {} as Record<string, { translation: string | null; tts: string | null }>,
  };
  return {
    stored,
    model,
    getSetting: vi.fn(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def)),
    setSetting: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { success: true };
    }),
  };
});
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting, setSetting }) },
}));
vi.mock('./modelStore', () => ({
  useModelStore: {
    getState: () => ({
      initialize: () => model.scan,
      get initialized() { return model.initialized; },
      resolve: (src: string, tgt: string) => {
        const r = model.byDirection[`${src}>${tgt}`] ?? model.resolved;
        return {
          asr: null,
          translation: r.translation ? { modelId: r.translation, source: 'auto' } : null,
          tts: r.tts ? { modelId: r.tts, source: 'auto' } : null,
          notes: [], prunes: [],
        };
      },
    }),
  },
}));

// The AST cross-stage guard, as a session applies it: a test may make it downgrade the translation stage.
const guard = vi.hoisted(() => ({ translation: undefined as string | null | undefined }));
vi.mock('../services/providers/astGuard', () => ({
  guardAstCrossStage: (_s: string, _t: string, _sel: unknown, raw: { translation: unknown }) =>
    guard.translation === undefined ? raw : { ...raw, translation: guard.translation ? { modelId: guard.translation, source: 'auto' } : null },
}));

// A catalog in which Kizuna AI's Soniox voice is not offered alone, when a test asks for it: no released option
// makes speech follow a choice any more, and the rule is kept for a voice that reads only its own translation.
const voiceNotAlone = vi.hoisted(() => ({ on: false }));
// A catalog in which own-key Soniox's text takes no other voice: a choice the composer refuses, kept as chosen.
const voiceNotTaken = vi.hoisted(() => ({ on: false }));
vi.mock('../lib/plan/choice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/plan/choice')>();
  const { allCaps } = await import('../lib/lineup/catalog');
  const choiceInput: typeof actual.choiceInput = (providers, entries) => {
    const input = actual.choiceInput(providers, entries);
    const tweak = (c: ReturnType<typeof allCaps>[number]) => (voiceNotAlone.on && c.id === 'kizunaai_soniox' ? { ...c, voiceAlone: false }
      : voiceNotTaken.on && c.id === 'soniox' ? { ...c, takesVoice: false } : c);
    return voiceNotAlone.on || voiceNotTaken.on ? { ...input, catalog: allCaps().map(tweak) } : input;
  };
  return { ...actual, choiceInput };
});

import { act, renderHook } from '@testing-library/react';
import { useLineUpStore, LINEUP_KEY, lineUpChangedEvent, lineUpThatRuns, runUnstored, storedLocalStages, useStoredLocalStages } from './lineUpStore';
import { useProviderStore } from './providerStore';
import useLogStore from './logStore';
import { settleReports } from '../lib/diagnostics/report';
import { registerPresentProviders } from '../lib/plan/present';
import { stubHosts, stubProvider } from '../lib/plan/testing';
import { registerReleasedCatalog } from '../lib/lineup/catalog.testing';

registerReleasedCatalog();

// The registry stays out of these tests: every host is offered, as a stub, so a choice composes as it does in the app.
// The two Soniox providers have a text unit and a voice, as in the app, so a line-up that mixes them composes, and a
// unit that transcribes alone, as in the app, so they can serve transcription only; the other stubs cannot.
const textUnit = { id: 'stt', occupies: (_s: unknown, want: ReadonlySet<string>) => (want.size === 2 && want.has('transcription') && want.has('translation') ? ['transcription', 'translation'] : null), start: () => undefined };
const voiceUnit = { id: 'tts', occupies: (_s: unknown, want: ReadonlySet<string>) => (want.size === 1 && want.has('speech') ? ['speech'] : null), startSpeech: () => undefined };
const aloneUnit = { id: 'stt-alone', occupies: (_s: unknown, want: ReadonlySet<string>) => (want.size === 1 && want.has('transcription') ? ['transcription'] : null), start: () => undefined };
const hosts = stubHosts({ settings: { defaults: undefined } }).providers
  .map((p) => (p.id === 'soniox' || p.id === 'kizunaai_soniox' ? stubProvider(p.id, { settings: { defaults: undefined }, kind: p.id === 'soniox' ? 'own-key' : 'managed', units: [textUnit, voiceUnit, aloneUnit] }) : p));
registerPresentProviders(() => hosts);

const PROVIDER_KEY = 'settings.common.provider';
const soniox = { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null };
const localEntry = { settings: { selections: {} }, credentials: {}, pair: { source: 'ja', target: 'en' } };

beforeEach(() => {
  voiceNotAlone.on = false;
  voiceNotTaken.on = false;
  stored.clear();
  getSetting.mockClear();
  setSetting.mockClear();
  // A case may make a write fail or hang: every case starts with writes that land.
  setSetting.mockImplementation(async (key: string, value: unknown) => {
    stored.set(key, value);
    return { success: true };
  });
  model.scan = Promise.resolve();
  model.initialized = true;
  model.byDirection = {};
  guard.translation = undefined;
  model.resolved = { translation: 'bing-translator', tts: 'edge-tts' };
  useProviderStore.setState({ entries: {}, intent: undefined });
  useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null, locked: false });
});

describe('the line-up store', () => {
  it('migrates once: writes the line-up and nothing else', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    await useLineUpStore.getState().load();
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: soniox });
  });

  it('a stored line-up is read, never migrated again', async () => {
    const openai = { transcription: 'openai', translation: 'openai', speech: 'openai', summarisation: null };
    stored.set(LINEUP_KEY, { version: 2, stages: openai });
    stored.set(PROVIDER_KEY, 'openai');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: openai });
    expect(setSetting).not.toHaveBeenCalled();
  });

  // A launch that changes nothing writes nothing: a version-1 line-up is written as version 2 by its next change.
  it('a version-1 line-up its stored provider runs is read as it is, and not written again', async () => {
    const openai = { transcription: 'openai', translation: 'openai', speech: 'openai', summarisation: null };
    stored.set(LINEUP_KEY, { version: 1, stages: openai });
    stored.set(PROVIDER_KEY, 'openai');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: openai, unstoredProvider: null });
    expect(setSetting).not.toHaveBeenCalled();
    await useLineUpStore.getState().choose('summarisation', 'notes-x');
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...openai, summarisation: 'notes-x' } });
  });

  // Version 1 was written after its provider: a save cut short by a restart leaves the old line-up beside the new
  // provider. The provider is the newer choice: the line-up is worked out from it again, once, and written as
  // version 2.
  it('a version-1 line-up its stored provider does not run is worked out again from the provider, and written as version 2', async () => {
    const local = { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null };
    stored.set(LINEUP_KEY, { version: 1, stages: local });
    stored.set(PROVIDER_KEY, 'soniox');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: soniox, unstoredProvider: null });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
  });

  it('a version-1 free line-up (this device, Bing, Edge) is kept as stored when the stored provider is this device: it belongs to it, though the three are hosts of their own', async () => {
    const free = { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null };
    stored.set(LINEUP_KEY, { version: 1, stages: free });
    stored.set(PROVIDER_KEY, 'local_inference');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: free, unstoredProvider: null });
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('a version-2 line-up is used as stored, whatever the stored provider says', async () => {
    const local = { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null };
    stored.set(LINEUP_KEY, { version: 2, stages: local });
    stored.set(PROVIDER_KEY, 'soniox');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: local, unstoredProvider: null });
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('a version-2 line-up no one provider runs is kept as stored', async () => {
    const mixed = { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null };
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    stored.set(PROVIDER_KEY, 'soniox');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: mixed });
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('a stored line-up naming a provider this build does not know is neither used nor overwritten', async () => {
    stored.set(LINEUP_KEY, { version: 2, stages: { transcription: 'later_provider', translation: 'later_provider', speech: 'later_provider', summarisation: null } });
    stored.set(PROVIDER_KEY, 'soniox');
    await useLineUpStore.getState().load();
    expect(setSetting).not.toHaveBeenCalled();
    // Shown as today's values, which are what runs.
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, lineUp: soniox, unstoredProvider: 'soniox' });
  });

  it('a stored value of a later version, or one that is not a line-up, is neither used nor overwritten', async () => {
    for (const value of [{ version: 3, stages: soniox }, soniox, 'soniox', { version: 2, stages: { transcription: 'soniox' } }]) {
      stored.set(LINEUP_KEY, value);
      stored.set(PROVIDER_KEY, 'openai');
      useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null });
      await useLineUpStore.getState().load();
      expect(setSetting).not.toHaveBeenCalled();
      expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'openai', lineUp: { transcription: 'openai', translation: 'openai', speech: 'openai' } });
    }
  });

  // Such a value under this device: what runs is the user's own local choices, as before the line-up was stored,
  // never Bing and Edge online by default. Shown once the scan ends, and never written.
  it("a stored value this build cannot read, under this device: today's local choices are shown and run once the scan ends, and nothing is written", async () => {
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
    model.resolved = { translation: 'hy-mt15-1.8b-translation', tts: 'edge-tts' };
    const later = { version: 3, stages: soniox };
    stored.set(LINEUP_KEY, later);
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    // Until the scan ends: the local host's defaults, as on the first start.
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'local_inference', lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge' } });
    finishScan();
    const today = { transcription: 'local_inference', translation: 'local_inference', speech: 'edge', summarisation: null };
    await vi.waitFor(() => expect(useLineUpStore.getState().lineUp).toEqual(today));
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'local_inference' });
    expect(lineUpThatRuns()).toEqual({ lineUp: today, stored: true });
    expect(setSetting).not.toHaveBeenCalled();
    expect(stored.get(LINEUP_KEY)).toBe(later);
  });

  it('a stored value this build cannot read, under this device, keeps the shown defaults when the scan failed', async () => {
    model.initialized = false;
    model.resolved = { translation: 'hy-mt15-1.8b-translation', tts: 'supertonic-3' };
    stored.set(LINEUP_KEY, { version: 3, stages: soniox });
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'local_inference', lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null } });
    expect(setSetting).not.toHaveBeenCalled();
  });

  it("a stored value this build cannot read, under this device, shows nothing over a provider that came to run, or a line-up chosen, while the scan ran", async () => {
    model.resolved = { translation: 'hy-mt15-1.8b-translation', tts: 'supertonic-3' };
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    for (const meanwhile of ['run', 'choose'] as const) {
      let finishScan!: () => void;
      model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
      stored.set(LINEUP_KEY, { version: 3, stages: soniox });
      useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null });
      await useLineUpStore.getState().load();
      if (meanwhile === 'run') expect(runUnstored('openai')).toBe(true);
      else await useLineUpStore.getState().choose('speech', 'soniox');
      const before = useLineUpStore.getState().lineUp;
      finishScan();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(useLineUpStore.getState().lineUp, meanwhile).toBe(before);
    }
  });

  // A run freezes the line-up it started with: a scan that ends during the run shows nothing until the run is over.
  it.each(['unlock', 'superseded'] as const)('a stored value this build cannot read, under this device: a scan that ends during a run waits for the run (%s)', async (how) => {
    model.resolved = { translation: 'hy-mt15-1.8b-translation', tts: 'edge-tts' };
    stored.set(PROVIDER_KEY, 'local_inference');
    stored.set(LINEUP_KEY, { version: 3, stages: soniox });
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
    await useLineUpStore.getState().load();
    const defaults = useLineUpStore.getState().lineUp;
    useLineUpStore.getState().setLocked(true);
    finishScan();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useLineUpStore.getState().lineUp).toBe(defaults);
    if (how === 'superseded') useLineUpStore.setState({ unstoredProvider: 'openai' });
    const shown = useLineUpStore.getState().lineUp;
    useLineUpStore.getState().setLocked(false);
    if (how === 'unlock') expect(useLineUpStore.getState().lineUp).toEqual({ transcription: 'local_inference', translation: 'local_inference', speech: 'edge', summarisation: null });
    else expect(useLineUpStore.getState().lineUp).toBe(shown);
  });

  it('with nothing stored and a provider this build does not offer, the first offered provider runs, and the stored id stays', async () => {
    // OpenAI Compatible is retired: no build offers it whole. Its id is now a text model's, which only translates
    // another provider's transcription, so a stored selection of it does not run either.
    stored.set(PROVIDER_KEY, 'openai_compatible');
    let release!: () => void;
    setSetting.mockImplementationOnce((key: string, value: unknown) => new Promise((resolve) => {
      release = () => { stored.set(key, value); resolve({ success: true }); };
    }));
    const loading = useLineUpStore.getState().load();
    // Until its line-up is stored, the provider that runs is named apart from the line-up.
    await vi.waitFor(() => expect(useLineUpStore.getState().unstoredProvider).toBe(hosts[0].id));
    expect(useLineUpStore.getState().stored).toBe(false);
    release();
    await loading;
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, unstoredProvider: null, lineUp: { transcription: hosts[0].id } });
    expect(stored.get(PROVIDER_KEY)).toBe('openai_compatible');
  });

  it('with nothing stored and a provider this build does not offer, the fallback is the WASM/WebGPU engine though the native engine is listed above it', async () => {
    // The pickers list the native engine first, but whether it runs on this machine is answered later, over IPC: a
    // fallback that picked it could store a line-up that never starts. The line-up notice offers the move later.
    const local = hosts.filter((p) => p.id === 'local_native' || p.id === 'local_inference')
      .sort((a, b) => (a.id === 'local_native' ? -1 : b.id === 'local_native' ? 1 : 0));
    expect(local.map((p) => p.id)).toEqual(['local_native', 'local_inference']);
    registerPresentProviders(() => local);
    try {
      stored.set(PROVIDER_KEY, 'openai_compatible');
      await useLineUpStore.getState().load();
      expect(useLineUpStore.getState().lineUp?.transcription).toBe('local_inference');
    } finally {
      registerPresentProviders(() => hosts);
    }
  });

  it.each(['unlock', 'superseded'] as const)('a run that locks the store while the migration writes: the line-up shown waits for the run (%s)', async (how) => {
    stored.set(PROVIDER_KEY, 'openai_compatible');
    let release!: () => void;
    setSetting.mockImplementationOnce((key: string, value: unknown) => new Promise((resolve) => {
      release = () => { stored.set(key, value); resolve({ success: true }); };
    }));
    const loading = useLineUpStore.getState().load();
    await vi.waitFor(() => expect(useLineUpStore.getState().unstoredProvider).toBe(hosts[0].id));
    const before = useLineUpStore.getState().lineUp;
    useLineUpStore.getState().setLocked(true);
    release();
    // The launch's loading does not wait for the run.
    await loading;
    expect(useLineUpStore.getState().lineUp).toBe(before);
    expect(useLineUpStore.getState().stored).toBe(false);
    if (how === 'superseded') useLineUpStore.setState({ unstoredProvider: 'openai' });
    const shown = useLineUpStore.getState().lineUp;
    useLineUpStore.getState().setLocked(false);
    if (how === 'unlock') expect(useLineUpStore.getState()).toMatchObject({ stored: true, unstoredProvider: null, lineUp: { transcription: hosts[0].id } });
    else expect(useLineUpStore.getState().lineUp).toBe(shown);
  });

  it('a stored id of a provider this build does not offer does not throw, with or without a line-up', async () => {
    stored.set(PROVIDER_KEY, 'not_a_provider');
    await expect(useLineUpStore.getState().load()).resolves.toBeUndefined();
    useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null });
    stored.set(LINEUP_KEY, { version: 1, stages: soniox });
    await expect(useLineUpStore.getState().load()).resolves.toBeUndefined();
  });

  // A development build's fake is in no catalog: there is no line-up to store for it, and it runs as it is.
  it('a stored provider the catalog does not hold runs with no line-up stored, and nothing is written', async () => {
    registerPresentProviders(() => [...hosts, stubProvider('fake')]);
    try {
      stored.set(PROVIDER_KEY, 'fake');
      await useLineUpStore.getState().load();
      expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'fake' });
      expect(setSetting).not.toHaveBeenCalled();
      // A version-1 line-up an earlier build wrote beside it does not run in its place.
      stored.set(LINEUP_KEY, { version: 1, stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null } });
      useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null });
      await useLineUpStore.getState().load();
      expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'fake' });
      expect(setSetting).not.toHaveBeenCalled();
    } finally {
      registerPresentProviders(() => hosts);
    }
  });

  // The development preview runs a provider in memory before the launch load: what is stored is not applied over it.
  it('a provider the page already runs in memory stays, and nothing stored is read over it or written', async () => {
    stored.set(LINEUP_KEY, { version: 2, stages: soniox });
    stored.set(PROVIDER_KEY, 'soniox');
    expect(runUnstored('openai')).toBe(true);
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'openai', lineUp: { transcription: 'openai' } });
    expect(setSetting).not.toHaveBeenCalledWith(LINEUP_KEY, expect.anything());
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
  });

  it.each(['unlock', 'superseded'] as const)('the local migration, its scan ended during a run, writes nothing until the run ends (%s)', async (how) => {
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
    model.resolved = { translation: 'hy-mt15-1.8b-translation', tts: 'edge-tts' };
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    useLineUpStore.getState().setLocked(true);
    finishScan();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(setSetting).not.toHaveBeenCalled();
    if (how === 'superseded') useLineUpStore.setState({ unstoredProvider: 'openai' });
    useLineUpStore.getState().setLocked(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (how === 'unlock') {
      expect(setSetting).toHaveBeenCalledWith(LINEUP_KEY, expect.anything());
      expect(useLineUpStore.getState().stored).toBe(true);
    } else {
      expect(setSetting).not.toHaveBeenCalled();
    }
  });

  it('the local migration waits for the scan, then writes what today resolves to', async () => {
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState().stored).toBe(false);
    expect(setSetting).not.toHaveBeenCalled();
    finishScan();
    await vi.waitFor(() => expect(useLineUpStore.getState().stored).toBe(true));
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null } });
    expect(useLineUpStore.getState().unstoredProvider).toBeNull();
  });

  // The provider that runs may change while the migration waits for the scan (the development preview's picker).
  it('the local migration writes nothing over a provider that came to run while it waited for the scan', async () => {
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    expect(runUnstored('openai')).toBe(true);
    finishScan();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'openai', lineUp: { transcription: 'openai' } });
    expect(setSetting).not.toHaveBeenCalledWith(LINEUP_KEY, expect.anything());
  });

  it('the local migration shows nothing over a provider that came to run while its line-up was being written', async () => {
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    let release!: () => void;
    setSetting.mockImplementation((key: string, value: unknown) =>
      new Promise((resolve) => { release = () => { stored.set(key, value); resolve({ success: true }); }; }));
    await useLineUpStore.getState().load();
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith(LINEUP_KEY, expect.anything()));
    expect(runUnstored('openai')).toBe(true);
    release();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'openai', lineUp: { transcription: 'openai' } });
  });

  it('works out the local line-up as a session would, through the AST guard', async () => {
    model.resolved = { translation: 'granite-speech', tts: 'edge-tts' };
    guard.translation = 'bing-translator'; // today's guard drops a mismatched Granite pick back to automatic: Bing
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    await vi.waitFor(() => expect(useLineUpStore.getState().stored).toBe(true));
    expect(useLineUpStore.getState().lineUp).toMatchObject({ translation: 'bing' });
  });

  it('keeps Bing and Edge when either direction uses them today (owner, 2026-11-15)', async () => {
    // Supertonic has no Chinese: the English voice is the local model, the Chinese one is Edge today.
    model.byDirection = {
      'ja>en': { translation: 'hy-mt15-1.8b-translation', tts: 'supertonic-3' },
      'en>ja': { translation: 'bing-translator', tts: 'edge-tts' },
    };
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    await vi.waitFor(() => expect(useLineUpStore.getState().stored).toBe(true));
    expect(useLineUpStore.getState().lineUp).toEqual({ transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null });
  });

  it('writes nothing when the scan of downloaded models failed', async () => {
    model.initialized = false;
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(setSetting).not.toHaveBeenCalled();
    expect(useLineUpStore.getState().stored).toBe(false);
  });

  it("reports a local entry that would not load, and writes nothing: the next start tries again", async () => {
    useLogStore.getState().setEnabled(true);
    useLogStore.getState().clearLogs();
    stored.set(PROVIDER_KEY, 'local_inference');
    const load = vi.spyOn(useProviderStore.getState(), 'load').mockRejectedValue(new Error('disk'));
    try {
      await useLineUpStore.getState().load();
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await settleReports();
    } finally {
      load.mockRestore();
    }
    const warnings = useLogStore.getState().allLogs.filter((l) => l.message.includes('line-up'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ type: 'warning' });
    expect(warnings[0].message).toContain('disk');
    expect(setSetting).not.toHaveBeenCalled();
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'local_inference' });
  });

  it('the first choice on a line-up that is shown but not stored yet stores it', async () => {
    model.scan = new Promise<void>(() => {});
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'local_inference' });
    expect(await useLineUpStore.getState().choose('speech', 'local_inference')).not.toBeNull();
    const chosen = { transcription: 'local_inference', translation: 'bing', speech: 'local_inference', summarisation: null };
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: chosen });
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, unstoredProvider: null, lineUp: chosen });
  });

  it('a first choice whose line-up was not stored leaves the line-up shown and not stored', async () => {
    stored.set(LINEUP_KEY, { version: 3, stages: soniox });
    stored.set(PROVIDER_KEY, 'soniox');
    await useLineUpStore.getState().load();
    setSetting.mockImplementation(async () => ({ success: false }));
    expect(await useLineUpStore.getState().choose('summarisation', 'notes-x')).toBeNull();
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'soniox', lineUp: soniox });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 3, stages: soniox });
  });

  it('refuses a choice while no line-up is shown', async () => {
    expect(await useLineUpStore.getState().choose('speech', 'edge')).toBeNull();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('a choice stores the whole line-up, then the provider that transcribes beside it', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    expect(await useLineUpStore.getState().choose('transcription', 'local_inference')).not.toBeNull();
    // Soniox's translation went with its transcription; its voice stays.
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { transcription: 'local_inference', translation: 'bing', speech: 'soniox', summarisation: null } });
    // For an older version of the app, which opens the stored provider: both keys, the line-up first.
    expect(stored.get(PROVIDER_KEY)).toBe('local_inference');
    expect(setSetting.mock.calls.map(([key]) => key)).toEqual([LINEUP_KEY, PROVIDER_KEY]);
  });

  it('a voice chosen under another provider\'s text is stored as chosen: nothing else moves, and the provider written is still the one that transcribes', async () => {
    stored.set(PROVIDER_KEY, 'openai');
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    expect(await useLineUpStore.getState().choose('speech', 'edge')).toEqual({ lineUp: { ...soniox, speech: 'edge' }, moved: [] });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, speech: 'edge' } });
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
  });

  it("Kizuna AI's Soniox voice stays beside the chosen text side: own-key Soniox for the text, read by the hosted voice, is what is stored", async () => {
    useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null }, stored: true });
    expect(await useLineUpStore.getState().choose('transcription', 'soniox')).toEqual({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, moved: ['translation'] });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, speech: 'kizunaai_soniox' } });
    // The provider written is the one that transcribes.
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
    // And chosen on the speech stage, under own-key Soniox text.
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    expect(await useLineUpStore.getState().choose('speech', 'kizunaai_soniox')).toEqual({ lineUp: { ...soniox, speech: 'kizunaai_soniox' }, moved: [] });
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
  });

  it('a voice that cannot stay beside the chosen text side follows it, and what is stored is what the choice says', async () => {
    voiceNotAlone.on = true;
    useLineUpStore.setState({ lineUp: { transcription: 'kizunaai_soniox', translation: 'kizunaai_soniox', speech: 'kizunaai_soniox', summarisation: null }, stored: true });
    // A voice that only reads its own translation: speech goes to Soniox's voice with the text.
    expect(await useLineUpStore.getState().choose('transcription', 'soniox')).toEqual({ lineUp: soniox, moved: ['translation', 'speech'], followed: { stage: 'speech', from: 'kizunaai_soniox', to: 'soniox' } });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
  });

  it('a choice the composer refuses is stored as chosen', async () => {
    voiceNotTaken.on = true;
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    // Edge under own-key Soniox text that takes no other voice: refused, and still what the user chose.
    expect(await useLineUpStore.getState().choose('speech', 'edge')).toEqual({ lineUp: { ...soniox, speech: 'edge' }, moved: [] });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, speech: 'edge' } });
    expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, speech: 'edge' });
  });

  it('the provider written is the host of what transcribes, also when the choice was of another stage', async () => {
    stored.set(PROVIDER_KEY, 'openai_compatible');
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    expect(await useLineUpStore.getState().choose('summarisation', 'notes-x')).not.toBeNull();
    expect(stored.get(PROVIDER_KEY)).toBe('local_inference');
  });

  // A choice whose line-up did not land is not a choice: neither key is written, and the line-up is what it was.
  it('a choice whose line-up was not stored is undone, and writes neither key', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      if (key === LINEUP_KEY) return { success: false };
      stored.set(key, value);
      return { success: true };
    });
    expect(await useLineUpStore.getState().choose('speech', 'edge')).toBeNull();
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
    expect(stored.has(LINEUP_KEY)).toBe(false);
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
    expect(setSetting).not.toHaveBeenCalledWith(PROVIDER_KEY, expect.anything());
  });

  // A run starting while the line-up is being saved must already run the new line-up.
  it('shows the new line-up before saving it', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    let release!: () => void;
    setSetting.mockImplementation((key: string, value: unknown) => {
      if (key !== LINEUP_KEY) { stored.set(key, value); return Promise.resolve({ success: true }); }
      return new Promise((resolve) => { release = () => { stored.set(key, value); resolve({ success: true }); }; });
    });
    const choosing = useLineUpStore.getState().choose('speech', 'edge');
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'edge' } });
    expect(stored.has(PROVIDER_KEY)).toBe(false);
    release();
    expect(await choosing).not.toBeNull();
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
  });

  // A run that starts while the line-up is being saved froze the new line-up and locks it; a failed save is undone
  // once the run ends, and until then the line-up stays what the run started with.
  it('a choice not stored while a run started is undone when the run ends', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    let fail!: () => void;
    setSetting.mockImplementation((key: string, value: unknown) => {
      if (key !== LINEUP_KEY) { stored.set(key, value); return Promise.resolve({ success: true }); }
      return new Promise((resolve) => { fail = () => resolve({ success: false }); });
    });
    const choosing = useLineUpStore.getState().choose('speech', 'edge');
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    useLineUpStore.getState().setLocked(true);
    fail();
    expect(await choosing).toBeNull();
    // The run goes on with what it started with.
    expect(useLineUpStore.getState().lineUp).toMatchObject({ transcription: 'soniox', speech: 'edge' });
    useLineUpStore.getState().setLocked(false);
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
    expect(setSetting).not.toHaveBeenCalledWith(PROVIDER_KEY, expect.anything());
  });

  // A second choice made while the first is being saved waits for it, so each undo puts back what it replaced.
  it('two choices in a row whose saves both fail leave the line-up as it was', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      if (key === LINEUP_KEY) return { success: false };
      stored.set(key, value);
      return { success: true };
    });
    const first = useLineUpStore.getState().choose('speech', 'edge');
    const second = useLineUpStore.getState().choose('transcription', 'openai');
    expect(await first).toBeNull();
    expect(await second).toBeNull();
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
    expect(setSetting).not.toHaveBeenCalledWith(PROVIDER_KEY, expect.anything());
  });

  it('a second choice is made on top of the first once the first is saved', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    const first = useLineUpStore.getState().choose('speech', 'edge');
    const second = useLineUpStore.getState().choose('translation', 'local_inference');
    expect(await first).not.toBeNull();
    expect(await second).not.toBeNull();
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: useLineUpStore.getState().lineUp });
    expect(useLineUpStore.getState().lineUp).toMatchObject({ translation: 'local_inference', speech: 'edge' });
  });

  it('does not change during a run', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true, locked: true });
    expect(await useLineUpStore.getState().choose('speech', 'edge')).toBeNull();
    expect(setSetting).not.toHaveBeenCalled();
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
  });

  it('notifies subscribers only when the lock changes', () => {
    // `attach()` sets it on every runner state change; an unchanged value must not wake the store's readers.
    const listener = vi.fn();
    const off = useLineUpStore.subscribe(listener);
    useLineUpStore.getState().setLocked(true);
    useLineUpStore.getState().setLocked(true);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it('the development preview runs a provider in memory: nothing is written for a load, the provider alone for a pick, and nothing during a run', async () => {
    stored.set(LINEUP_KEY, { version: 2, stages: soniox });
    expect(runUnstored('openai')).toBe(true);
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'openai' });
    expect(setSetting).not.toHaveBeenCalled();
    expect(runUnstored('gemini', 'pick')).toBe(true);
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith(PROVIDER_KEY, 'gemini'));
    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
    useLineUpStore.getState().setLocked(true);
    expect(runUnstored('openai', 'pick')).toBe(false);
    expect(useLineUpStore.getState().unstoredProvider).toBe('gemini');
  });

  // The local surfaces resolve the stages the session will: before a line-up is stored, those of the one shown.
  it("the local stages are the line-up's that runs: the stored one's, the shown one's while this device runs unstored, none while another provider runs alone", () => {
    const free = { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null };
    const recognitionAlone = { translation: null, speech: null, transcription: 'local' };
    const { result } = renderHook(() => useStoredLocalStages());
    act(() => { useLineUpStore.setState({ lineUp: free, stored: false, unstoredProvider: 'local_inference' }); });
    expect(storedLocalStages()).toEqual(recognitionAlone);
    expect(result.current).toEqual(recognitionAlone);
    act(() => { useLineUpStore.setState({ lineUp: { ...free, translation: 'local_inference' }, stored: true, unstoredProvider: null }); });
    expect(storedLocalStages()).toEqual({ translation: 'local', speech: null });
    expect(result.current).toEqual({ translation: 'local', speech: null });
    act(() => { useLineUpStore.setState({ lineUp: free, stored: false, unstoredProvider: 'openai' }); });
    expect(storedLocalStages()).toBeNull();
    expect(result.current).toBeNull();
  });

  it('reports a change per stage, never content', () => {
    expect(lineUpChangedEvent('speech', soniox, { lineUp: { ...soniox, speech: 'edge' }, moved: ['transcription', 'translation'] }))
      .toEqual({ stage: 'speech', from: 'soniox', to: 'edge', moved: ['transcription', 'translation'], during_session: false });
    // A voice that followed the text side is one of the stages that moved.
    expect(lineUpChangedEvent('transcription', { ...soniox, speech: 'kizunaai_soniox' }, { lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, moved: ['translation', 'speech'], followed: { stage: 'speech', from: 'kizunaai_soniox', to: 'edge' } }))
      .toEqual({ stage: 'transcription', from: 'soniox', to: 'local_inference', moved: ['translation', 'speech'], during_session: false });
  });
});

// Plan 6, Task 4: the setup wizard stores a whole line-up at Finish.
describe('transcription only', () => {
  it('is stored with the line-up, and shown at once', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: true } });
    expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, transcriptionOnly: true });
    expect(await useLineUpStore.getState().setTranscriptionOnly(false)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: false } });
  });

  it('stores a line-up that was shown but not stored yet', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: false, unstoredProvider: 'soniox' });
    expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(true);
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, unstoredProvider: null });
  });

  it('is refused during a run: false, nothing written', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true, locked: true });
    expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(false);
    expect(setSetting).not.toHaveBeenCalled();
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
  });

  it('is refused while no line-up is shown', async () => {
    expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(false);
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('is put back when the write does not land', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    setSetting.mockResolvedValueOnce({ success: false });
    expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(false);
    expect(useLineUpStore.getState().lineUp).toEqual(soniox);
  });

  it('a stored line-up without the field loads with it off, and one with it loads on', async () => {
    stored.set(LINEUP_KEY, { version: 2, stages: soniox });
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState().lineUp?.transcriptionOnly).toBeFalsy();
    useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null });
    stored.set(LINEUP_KEY, { version: 2, stages: { ...soniox, transcriptionOnly: true } });
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState().lineUp?.transcriptionOnly).toBe(true);
  });

  it('a stored flag that is not a boolean is not a line-up this build reads', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    stored.set(LINEUP_KEY, { version: 2, stages: { ...soniox, transcriptionOnly: 'yes' } });
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState().stored).toBe(false);
  });

  // The Translate switch checks the transcriber it shows; a choice still being saved, queued ahead, may change it.
  describe('turning it on checks the transcriber as it runs, and turning it off never does', () => {
    const palabra = { transcription: 'palabraai', translation: 'palabraai', speech: 'palabraai', summarisation: null };
    const storedStages = () => (stored.get(LINEUP_KEY) as { stages: { transcriptionOnly?: boolean } } | undefined)?.stages;

    it('is refused, and nothing written, for a transcriber that cannot transcribe alone', async () => {
      useLineUpStore.setState({ lineUp: palabra, stored: true });
      expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(false);
      expect(setSetting).not.toHaveBeenCalled();
      expect(useLineUpStore.getState().lineUp).toEqual(palabra);
    });

    it('is refused when a choice queued before it leaves a transcriber that cannot transcribe alone', async () => {
      useLineUpStore.setState({ lineUp: soniox, stored: true });
      let release!: () => void;
      setSetting.mockImplementationOnce((key: string, value: unknown) => new Promise((resolve) => {
        release = () => { stored.set(key, value); resolve({ success: true }); };
      }));
      const choosing = useLineUpStore.getState().choose('transcription', 'palabraai');
      const translateOff = useLineUpStore.getState().setTranscriptionOnly(true);
      release();
      expect(await choosing).not.toBeNull();
      expect(await translateOff).toBe(false);
      expect(useLineUpStore.getState().lineUp?.transcription).toBe('palabraai');
      expect(useLineUpStore.getState().lineUp?.transcriptionOnly).toBeFalsy();
      expect(storedStages()?.transcriptionOnly).toBeFalsy();
    });

    it('is turned back off whatever the transcriber', async () => {
      useLineUpStore.setState({ lineUp: { ...palabra, transcriptionOnly: true }, stored: true });
      expect(await useLineUpStore.getState().setTranscriptionOnly(false)).toBe(true);
      expect(storedStages()?.transcriptionOnly).toBe(false);
    });
  });

  it('replace stores it off', async () => {
    useLineUpStore.setState({ lineUp: { ...soniox, transcriptionOnly: true }, stored: true });
    expect(await useLineUpStore.getState().replace({ transcription: 'soniox', translation: 'soniox', speech: 'soniox' })).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: false } });
  });
});

describe('replace (the setup wizard)', () => {
  const openaiLive = { transcription: 'openai_live', translation: 'openai_live', speech: 'openai_live' };

  it('stores the stages, keeps the stored notes choice, and marks the line-up stored', async () => {
    stored.set(LINEUP_KEY, { version: 1, stages: { ...soniox, summarisation: 'notes-x' } });
    useLineUpStore.setState({ lineUp: null, stored: false });
    expect(await useLineUpStore.getState().replace(openaiLive)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...openaiLive, summarisation: 'notes-x', transcriptionOnly: false } });
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: { ...openaiLive, summarisation: 'notes-x' } });
  });

  it('writes the provider that transcribes beside the line-up, after it', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    expect(await useLineUpStore.getState().replace({ transcription: 'local_inference', translation: 'bing', speech: 'edge' })).toBe(true);
    expect(stored.get(PROVIDER_KEY)).toBe('local_inference');
    expect(setSetting.mock.calls.map(([key]) => key)).toEqual([LINEUP_KEY, PROVIDER_KEY]);
    expect(useLineUpStore.getState().unstoredProvider).toBeNull();
  });

  it('writes neither key when the line-up did not land, and what ran before still runs', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    useLineUpStore.setState({ lineUp: soniox, stored: false, unstoredProvider: 'soniox' });
    setSetting.mockImplementation(async () => ({ success: false }));
    expect(await useLineUpStore.getState().replace(openaiLive)).toBe(false);
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'soniox', lineUp: soniox });
    expect(setSetting).not.toHaveBeenCalledWith(PROVIDER_KEY, expect.anything());
  });

  it('is refused during a run, and writes nothing', async () => {
    useLineUpStore.setState({ locked: true });
    expect(await useLineUpStore.getState().replace(openaiLive)).toBe(false);
    expect(setSetting).not.toHaveBeenCalled();
  });

  // A run may start while the stored notes choice is being read: it froze the line-up of before, which stays.
  it('is refused when a run started while it was reading, before anything is shown or written', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    let finishRead!: () => void;
    getSetting.mockImplementationOnce(() => new Promise((resolve) => { finishRead = () => resolve(null); }));
    const replacing = useLineUpStore.getState().replace(openaiLive);
    await vi.waitFor(() => expect(getSetting).toHaveBeenCalled());
    useLineUpStore.getState().setLocked(true);
    finishRead();
    expect(await replacing).toBe(false);
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: soniox });
    expect(setSetting).not.toHaveBeenCalled();
  });

  // A run that starts while the line-up is being written froze the new line-up and locks it; a write that did not
  // land is undone once the run ends, and until then the line-up stays what the run started with.
  it('a line-up not stored while a run started is put back when the run ends', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: false, unstoredProvider: 'soniox' });
    let fail!: () => void;
    setSetting.mockImplementation(() => new Promise((resolve) => { fail = () => resolve({ success: false }); }));
    const replacing = useLineUpStore.getState().replace(openaiLive);
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalled());
    useLineUpStore.getState().setLocked(true);
    fail();
    expect(await replacing).toBe(false);
    // The run goes on with what it started with.
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: openaiLive });
    useLineUpStore.getState().setLocked(false);
    expect(useLineUpStore.getState()).toMatchObject({ stored: false, unstoredProvider: 'soniox', lineUp: soniox });
    expect(setSetting).not.toHaveBeenCalledWith(PROVIDER_KEY, expect.anything());
  });

  it('a line-up not stored is not put back over one that was shown after it', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    let fail!: () => void;
    setSetting.mockImplementation(() => new Promise((resolve) => { fail = () => resolve({ success: false }); }));
    const replacing = useLineUpStore.getState().replace(openaiLive);
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalled());
    useLineUpStore.getState().setLocked(true);
    fail();
    expect(await replacing).toBe(false);
    const later = { ...soniox, speech: 'edge' };
    useLineUpStore.setState({ lineUp: later });
    useLineUpStore.getState().setLocked(false);
    expect(useLineUpStore.getState().lineUp).toBe(later);
  });

  it('says so when the write did not land', async () => {
    setSetting.mockImplementationOnce(async () => ({ success: false }));
    expect(await useLineUpStore.getState().replace(openaiLive)).toBe(false);
    expect(useLineUpStore.getState().stored).toBe(false);
  });

  it('a wizard line-up stays when the local migration finishes later', async () => {
    let finishScan!: () => void;
    model.scan = new Promise<void>((resolve) => { finishScan = resolve; });
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    await useLineUpStore.getState().load();
    expect(await useLineUpStore.getState().replace({ transcription: 'soniox', translation: 'soniox', speech: 'soniox' })).toBe(true);
    finishScan();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: false } });
    expect(useLineUpStore.getState().lineUp).toEqual({ ...soniox, transcriptionOnly: false });
  });
});

// Plan 6 review: a migration write still in flight when the wizard stores its line-up must not end up on top.
describe('replace while the local migration is writing', () => {
  it("the wizard's line-up ends up stored and shown, whatever order the writes resolve in", async () => {
    stored.set(PROVIDER_KEY, 'local_inference');
    useProviderStore.setState({ entries: { local_inference: localEntry } as never });
    let releaseMigration!: () => void;
    setSetting.mockImplementationOnce((key: string, value: unknown) => new Promise((resolve) => {
      releaseMigration = () => { stored.set(key, value); resolve({ success: true }); };
    }));
    await useLineUpStore.getState().load();
    await new Promise((resolve) => { setTimeout(resolve, 0); }); // the scan has ended; the migration's write is held
    expect(typeof releaseMigration).toBe('function');
    const replacing = useLineUpStore.getState().replace({ transcription: 'soniox', translation: 'soniox', speech: 'soniox' });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    releaseMigration();
    expect(await replacing).toBe(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: false } });
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: soniox });
  });
});

// PR review: the migration of a network provider's line-up yields to the wizard as the local one does.
describe('replace while the migration of a network provider is writing', () => {
  it("the wizard's line-up ends up stored and shown", async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    let releaseMigration!: () => void;
    setSetting.mockImplementationOnce((key: string, value: unknown) => new Promise((resolve) => {
      releaseMigration = () => { stored.set(key, value); resolve({ success: true }); };
    }));
    const loading = useLineUpStore.getState().load();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(typeof releaseMigration).toBe('function');
    const local = { transcription: 'local_inference', translation: 'bing', speech: 'edge' };
    const replacing = useLineUpStore.getState().replace(local);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    releaseMigration();
    await loading;
    expect(await replacing).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...local, summarisation: null, transcriptionOnly: false } });
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: { ...local, summarisation: null } });
  });
});

// PR review: the start's read of the line-up can return after the wizard stored one; it then changes nothing.
describe("the start's read returning after the wizard's replace", () => {
  it("leaves the wizard's line-up shown and stored", async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    const older = { version: 1, stages: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null } };
    stored.set(LINEUP_KEY, older);
    let releaseRead!: () => void;
    getSetting.mockImplementationOnce((_key: string, _def: unknown) => new Promise((resolve) => { releaseRead = () => resolve(older); }));
    const loading = useLineUpStore.getState().load();
    const local = { transcription: 'local_inference', translation: 'bing', speech: 'edge' };
    expect(await useLineUpStore.getState().replace(local)).toBe(true);
    releaseRead();
    await loading;
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: { ...local, summarisation: null } });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...local, summarisation: null, transcriptionOnly: false } });
  });
});

// A line-up of two providers is stored, the app is downgraded to 0.51.0 and upgraded again.
describe('a version-2 line-up read by version 0.51.0', () => {
  const STAGE_NAMES = ['transcription', 'translation', 'speech', 'summarisation'] as const;
  type Stages = Record<(typeof STAGE_NAMES)[number], string | null>;
  /** `isStoredLineUp` as version 0.51.0 has it; `known` stands for its catalog. */
  function isStoredLineUpOf051(value: unknown, known: (id: string) => boolean): value is { version: 1; stages: Stages } {
    if (!value || typeof value !== 'object') return false;
    const v = value as { version?: unknown; stages?: Record<string, unknown> };
    if (v.version !== 1 || !v.stages || typeof v.stages !== 'object') return false;
    return STAGE_NAMES.every((s) => v.stages![s] === null || (typeof v.stages![s] === 'string' && (s === 'summarisation' || known(v.stages![s] as string))));
  }
  /** What `load` of version 0.51.0 does with a stored value and its selected provider: which branch it takes. */
  function loadOf051(value: unknown, selected: string | null, runs: (stages: Stages) => string | null): 'used' | 'shown, never overwritten' | 'nothing' | 'migrated' {
    if (isStoredLineUpOf051(value, () => true)) {
      if (!selected || runs(value.stages) === selected) return 'used';
    } else if (value !== null && value !== undefined) {
      return selected ? 'shown, never overwritten' : 'nothing';
    }
    return selected ? 'migrated' : 'nothing';
  }

  it('is not accepted and not overwritten there, and is intact after the upgrade', async () => {
    const mixed = { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null };
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    // Stored by this version: the line-up as version 2.
    setSetting.mockClear();
    expect(await useLineUpStore.getState().replace(mixed)).toBe(true);
    const written = stored.get(LINEUP_KEY);
    expect(written).toEqual({ version: 2, stages: { ...mixed, transcriptionOnly: false } });
    // And the provider that transcribes, which the old version opens.
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');

    // The old version: the value is not a line-up to it, whichever provider it selected; it takes the branch that
    // shows its own values and writes nothing (its migration is the only writer at a start, and it is not reached).
    expect(isStoredLineUpOf051(written, () => true)).toBe(false);
    for (const selected of ['soniox', 'local_inference', 'openai']) {
      expect(loadOf051(written, selected, () => null)).toBe('shown, never overwritten');
    }

    // The upgrade: the mix is read back as stored, whatever provider the old version left selected.
    stored.set(PROVIDER_KEY, 'openai');
    useLineUpStore.setState({ lineUp: null, stored: false, unstoredProvider: null });
    setSetting.mockClear();
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState()).toMatchObject({ stored: true, lineUp: mixed, unstoredProvider: null });
    expect(setSetting).not.toHaveBeenCalled();
  });
});

// A session preset applied: its values are written, then the line-up is read again as a start reads it, as if
// nothing had been stored or run in memory before.
describe('reload (a session preset applied)', () => {
  const openai = { transcription: 'openai', translation: 'openai', speech: 'openai', summarisation: null };
  const mixed = { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null };
  /** Holds every write of the line-up until released; other keys land at once. */
  const holdLineUpWrites = () => {
    const held: Array<() => void> = [];
    setSetting.mockImplementation((key: string, value: unknown) => {
      if (key !== LINEUP_KEY) { stored.set(key, value); return Promise.resolve({ success: true }); }
      return new Promise((resolve) => { held.push(() => { stored.set(key, value); resolve({ success: true }); }); });
    });
    return held;
  };

  it('uses the stored line-up as stored', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    stored.set(PROVIDER_KEY, 'soniox');
    expect(await useLineUpStore.getState().reload()).toBe(true);
    expect(useLineUpStore.getState()).toMatchObject({ lineUp: mixed, stored: true, unstoredProvider: null });
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('works the line-up out again when none is stored', async () => {
    useLineUpStore.setState({ lineUp: openai, stored: true });
    stored.set(LINEUP_KEY, null);
    stored.set(PROVIDER_KEY, 'soniox');
    expect(await useLineUpStore.getState().reload()).toBe(true);
    expect(useLineUpStore.getState()).toMatchObject({ lineUp: soniox, stored: true, unstoredProvider: null });
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
  });

  it('reads the stored line-up over a provider run in memory', async () => {
    runUnstored('openai');
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    expect(await useLineUpStore.getState().reload()).toBe(true);
    expect(useLineUpStore.getState()).toMatchObject({ lineUp: mixed, stored: true, unstoredProvider: null });
  });

  it('changes the line-up shown once, from the old to the new, with no empty state between', async () => {
    useLineUpStore.setState({ lineUp: openai, stored: true });
    stored.set(LINEUP_KEY, null);
    stored.set(PROVIDER_KEY, 'soniox');
    const seen: unknown[] = [];
    const off = useLineUpStore.subscribe((s, before) => { if (s.lineUp !== before.lineUp) seen.push(s.lineUp); });
    await useLineUpStore.getState().reload();
    off();
    expect(seen).toEqual([soniox]);
  });

  it('is refused while locked, and changes nothing', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    const before = useLineUpStore.getState().lineUp;
    useLineUpStore.getState().setLocked(true);
    expect(await useLineUpStore.getState().reload()).toBe(false);
    expect(useLineUpStore.getState().lineUp).toBe(before);
    expect(getSetting).not.toHaveBeenCalled();
  });

  it('is refused while the setup wizard replaces the line-up, and changes nothing', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    const held = holdLineUpWrites();
    const replacing = useLineUpStore.getState().replace({ transcription: 'openai', translation: 'openai', speech: 'openai' });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    const before = useLineUpStore.getState().lineUp;
    try {
      expect(await useLineUpStore.getState().reload()).toBe(false);
      expect(useLineUpStore.getState().lineUp).toBe(before);
    } finally {
      // A replace left hanging would hold off every later load.
      held[0]();
      expect(await replacing).toBe(true);
    }
  });

  it('leaves a stage choice made while it reads in effect, not the line-up it sampled', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    stored.set(PROVIDER_KEY, 'soniox');
    let finishRead!: () => void;
    getSetting.mockImplementationOnce((key: string) => new Promise((resolve) => {
      if (key === LINEUP_KEY) finishRead = () => resolve({ version: 2, stages: mixed });
      else resolve(stored.has(key) ? stored.get(key) : undefined);
    }));
    const reloading = useLineUpStore.getState().reload();
    await vi.waitFor(() => expect(getSetting).toHaveBeenCalledWith(LINEUP_KEY, null));
    // The user picks another speech provider while the reload's read is held.
    await act(async () => { expect(await useLineUpStore.getState().choose('speech', 'edge')).not.toBeNull(); });
    const chosen = useLineUpStore.getState().lineUp;
    finishRead();
    expect(await reloading).toBe(false);
    expect(useLineUpStore.getState().lineUp).toEqual(chosen);
  });

  it('leaves a Translate switch made while it reads in effect, not the line-up it sampled', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    stored.set(PROVIDER_KEY, 'soniox');
    let finishRead!: () => void;
    getSetting.mockImplementationOnce((key: string) => new Promise((resolve) => {
      if (key === LINEUP_KEY) finishRead = () => resolve({ version: 2, stages: mixed });
      else resolve(stored.has(key) ? stored.get(key) : undefined);
    }));
    const reloading = useLineUpStore.getState().reload();
    await vi.waitFor(() => expect(getSetting).toHaveBeenCalledWith(LINEUP_KEY, null));
    await act(async () => { expect(await useLineUpStore.getState().setTranscriptionOnly(true)).toBe(true); });
    const switched = useLineUpStore.getState().lineUp;
    finishRead();
    expect(await reloading).toBe(false);
    expect(useLineUpStore.getState().lineUp).toEqual(switched);
    expect(switched?.transcriptionOnly).toBe(true);
  });

  it('is refused, and changes nothing, when a run starts while it reads', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    stored.set(LINEUP_KEY, { version: 2, stages: mixed });
    let finishRead!: () => void;
    getSetting.mockImplementationOnce(() => new Promise((resolve) => { finishRead = () => resolve({ version: 2, stages: mixed }); }));
    const reloading = useLineUpStore.getState().reload();
    await vi.waitFor(() => expect(getSetting).toHaveBeenCalled());
    useLineUpStore.getState().setLocked(true);
    finishRead();
    expect(await reloading).toBe(false);
    expect(useLineUpStore.getState()).toMatchObject({ lineUp: soniox, stored: true });
  });
});

describe('saved', () => {
  it('resolves at once when nothing is being saved', async () => {
    await expect(useLineUpStore.getState().saved()).resolves.toBeUndefined();
  });

  it('waits for a choice still being saved, the provider written beside it included', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    let release!: () => void;
    setSetting.mockImplementation((key: string, value: unknown) => {
      if (key !== LINEUP_KEY) { stored.set(key, value); return Promise.resolve({ success: true }); }
      return new Promise((resolve) => { release = () => { stored.set(key, value); resolve({ success: true }); }; });
    });
    const choosing = useLineUpStore.getState().choose('speech', 'edge');
    let done = false;
    let saving: Promise<void> | undefined;
    try {
      saving = useLineUpStore.getState().saved().then(() => { done = true; });
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      expect(done).toBe(false);
    } finally {
      // A choice left hanging would hold off every later one.
      release();
    }
    await saving;
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, speech: 'edge' } });
    expect(stored.get(PROVIDER_KEY)).toBe('soniox');
    expect(await choosing).not.toBeNull();
  });

  it('waits for the migration write under way', async () => {
    stored.set(PROVIDER_KEY, 'soniox');
    let release!: () => void;
    setSetting.mockImplementationOnce((key: string, value: unknown) => new Promise((resolve) => {
      release = () => { stored.set(key, value); resolve({ success: true }); };
    }));
    const loading = useLineUpStore.getState().load();
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalled());
    let done = false;
    let saving: Promise<void> | undefined;
    try {
      saving = useLineUpStore.getState().saved().then(() => { done = true; });
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      expect(done).toBe(false);
    } finally {
      release();
    }
    await saving;
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: soniox });
    await loading;
  });
});

// Spec 2026-12-12 per-side Translate §4: each side's Translate setting is its own.
describe('per-side Translate', () => {
  it('flips one side only and writes the per-side field while the sides differ', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    expect(await useLineUpStore.getState().setSideTranslate('speaker', false)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({
      version: 2,
      stages: { ...soniox, transcriptionOnly: false, translateBySide: { speaker: false, participant: true } },
    });
    expect(await useLineUpStore.getState().setSideTranslate('speaker', true)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: false } });
  });

  it('writes transcriptionOnly true only when both sides are off, and false when one turns back on', async () => {
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    await useLineUpStore.getState().setSideTranslate('speaker', false);
    expect(await useLineUpStore.getState().setSideTranslate('participant', false)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({ version: 2, stages: { ...soniox, transcriptionOnly: true } });
    expect(await useLineUpStore.getState().setSideTranslate('participant', true)).toBe(true);
    expect(stored.get(LINEUP_KEY)).toEqual({
      version: 2,
      stages: { ...soniox, transcriptionOnly: false, translateBySide: { speaker: false, participant: true } },
    });
  });

  it('refuses to turn a side off when the transcriber cannot transcribe alone, and is refused during a run', async () => {
    const palabra = { transcription: 'palabraai', translation: 'palabraai', speech: 'palabraai', summarisation: null };
    useLineUpStore.setState({ lineUp: palabra, stored: true });
    expect(await useLineUpStore.getState().setSideTranslate('speaker', false)).toBe(false);
    expect(stored.get(LINEUP_KEY)).toBeUndefined();
    useLineUpStore.setState({ lineUp: soniox, stored: true, locked: true });
    expect(await useLineUpStore.getState().setSideTranslate('speaker', false)).toBe(false);
    expect(stored.get(LINEUP_KEY)).toBeUndefined();
  });

  // Spec §4, §9: an older app reads what this one writes. Its check of a stored line-up (v0.56.0 to v0.58.0's
  // `isStoredLineUp`, which knows no `translateBySide`) is kept here as it was; it reads unknown fields as nothing.
  it('writes a line-up the older check still accepts, in every combination', async () => {
    const STAGES = ['transcription', 'translation', 'speech', 'summarisation'] as const;
    const olderAccepts = (value: unknown): boolean => {
      if (!value || typeof value !== 'object') return false;
      const v = value as { version?: unknown; stages?: Record<string, unknown> };
      if ((v.version !== 1 && v.version !== 2) || !v.stages || typeof v.stages !== 'object') return false;
      if (v.stages.transcriptionOnly !== undefined && typeof v.stages.transcriptionOnly !== 'boolean') return false;
      return STAGES.every((st) => v.stages![st] === null || typeof v.stages![st] === 'string');
    };
    useLineUpStore.setState({ lineUp: soniox, stored: true });
    // Each step and what the older app reads it as: Translate off only when both sides are.
    for (const [side, on, olderOff] of [['speaker', false, false], ['participant', false, true], ['speaker', true, false], ['participant', true, false]] as const) {
      expect(await useLineUpStore.getState().setSideTranslate(side, on)).toBe(true);
      const written = stored.get(LINEUP_KEY) as { stages: { transcriptionOnly?: boolean } };
      expect(olderAccepts(written)).toBe(true);
      expect(written.stages.transcriptionOnly).toBe(olderOff);
    }
  });

  it('rejects a malformed per-side field when loading', async () => {
    stored.set(LINEUP_KEY, { version: 2, stages: { ...soniox, translateBySide: { speaker: 'no', participant: true } } });
    stored.set('settings.common.provider', 'soniox');
    await useLineUpStore.getState().load();
    expect(useLineUpStore.getState().stored).toBe(false);
  });
});
