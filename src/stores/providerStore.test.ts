import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AnyProvider, CheckContext, LanguageContext, LanguageOption, MigrationInputs } from '../lib/provider/types';

const { stored, getSetting, setSetting } = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    getSetting: vi.fn(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def)),
    setSetting: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value);
      return { success: true };
    }),
  };
});
vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting, setSetting, removeSettings: async () => ({ success: true }) }) },
}));

import { identityWire } from '../lib/language/wire';
import { setVaultBackend } from '../services/vault/backend';
import { memoryBackend } from '../services/vault/memoryBackend';
import { setRef } from './keyStore';
import { useProviderStore, PAIR_FIELDS, NO_MODELS, readStoredSettings, UNKNOWN } from './providerStore';
import { openaiProvider } from '../providers/openai/provider';
import { FAKE_WHOLE } from '../providers/fake/provider';
import { wholeUnitOf } from '../lib/plan/wholeUnit';
import { stubProvider } from '../lib/plan/testing';

const opt = (value: string): LanguageOption => ({ value });

interface ProbeSettings { region: 'us' | 'eu'; count: number; on: boolean }
/** Turning `on` stops offering fr, as a model choice can narrow a provider's languages. */
const langs = (s: ProbeSettings) => [opt('en'), opt('ja'), ...(s.on ? [] : [opt('fr')])];

const probe = stubProvider('probe', {
  speech: 'never',
  kind: 'own-key',
  settings: { key: 'probe', defaults: { region: 'us', count: 1, on: false } satisfies ProbeSettings },
  credentials: {
    keys: ['apiKey', 'apiKeyEu'],
    fields: (s: ProbeSettings) => [{ key: s.region === 'eu' ? 'apiKeyEu' : 'apiKey', labelKey: 'k', secret: true }],
    read: () => ({}),
  },
  languages: {
    sources: (s: ProbeSettings) => langs(s),
    targets: (source: string, s: ProbeSettings) => langs(s).filter((o) => o.value !== source),
    wire: identityWire(),
  },
});

/** Offers en and de only: a pair the probe keeps, it cannot. */
const narrow = {
  ...probe,
  id: 'narrow',
  settings: { key: 'narrow', defaults: { region: 'us', count: 1, on: false } },
  languages: {
    sources: () => [opt('en'), opt('de')],
    targets: (source: string) => [opt('en'), opt('de')].filter((o) => o.value !== source),
    wire: probe.languages.wire,
  },
} as unknown as AnyProvider;

const entry = () => useProviderStore.getState().entries.probe;

let vault: ReturnType<typeof memoryBackend>;
beforeEach(() => {
  setVaultBackend((vault = memoryBackend()));
  stored.clear();
  getSetting.mockClear();
  setSetting.mockClear();
  useProviderStore.setState({ entries: {}, intent: undefined });
});

describe('load', () => {
  it("reads each settings field at settings.<key>.<field>, with that field's default", async () => {
    stored.set('settings.probe.count', 7);
    await useProviderStore.getState().load(probe);
    expect(getSetting).toHaveBeenCalledWith('settings.probe.count', 1);
    expect(getSetting).toHaveBeenCalledWith('settings.probe.on', false);
    expect(entry().settings).toEqual({ region: 'us', count: 7, on: false });
  });

  it('runs migrate over what was stored', async () => {
    const migrating = {
      ...probe,
      settings: { ...probe.settings, migrate: (s: Record<string, unknown>) => ({ ...s, count: Number(s.count) * 10 }) },
    } as AnyProvider;
    stored.set('settings.probe.count', 2);
    await useProviderStore.getState().load(migrating);
    expect(entry().settings).toMatchObject({ count: 20 });
  });

  it('reads credentials as strings under their own keys, apart from the settings', async () => {
    stored.set('settings.probe.apiKey', 'sk-1');
    await useProviderStore.getState().load(probe);
    expect(entry().credentials).toEqual({ apiKey: 'sk-1', apiKeyEu: '' });
    expect(entry().settings).not.toHaveProperty('apiKey');
  });

  it('reads the one pair at settings.common.*, and shows it where the provider offers it', async () => {
    stored.set('settings.common.sourceLanguage', 'ja');
    stored.set('settings.common.targetLanguage', 'en');
    await useProviderStore.getState().load(probe);
    expect(entry().pair).toEqual({ source: 'ja', target: 'en' });
    expect(getSetting).not.toHaveBeenCalledWith('settings.probe.sourceLanguage', expect.anything());
  });

  it("starts from the provider's initial, then its first options, when nothing was picked", async () => {
    await useProviderStore.getState().load(probe);
    expect(entry().pair).toEqual({ source: 'en', target: 'ja' });
    expect(useProviderStore.getState().intent).toBeNull();
  });

  it('does not overwrite a provider that is already loaded', async () => {
    await useProviderStore.getState().load(probe);
    setSetting.mockImplementationOnce(async () => ({ success: true }));
    useProviderStore.getState().updateSettings(probe, { count: 5 });
    await useProviderStore.getState().load(probe);
    expect(entry().settings).toMatchObject({ count: 5 });
  });

  it('reads each legacy key with no default — absent as undefined — and hands them and the credentials to migrate', async () => {
    const migrate = vi.fn((stored: Record<string, unknown>) => stored);
    const p = {
      ...probe,
      settings: { ...probe.settings, legacyKeys: ['turnDetectionMode', 'on'], migrate },
    } as unknown as AnyProvider;
    stored.set('settings.probe.turnDetectionMode', 'Semantic');
    stored.set('settings.probe.apiKey', 'k1');
    await useProviderStore.getState().load(p);
    expect(getSetting).toHaveBeenCalledWith('settings.probe.turnDetectionMode', undefined);
    expect(migrate).toHaveBeenCalledWith(
      { region: 'us', count: 1, on: false },
      { legacy: { turnDetectionMode: 'Semantic', on: undefined }, credentials: { apiKey: 'k1', apiKeyEu: '' } },
    );
  });

  it('tells a field stored as its default from a field never stored', async () => {
    const migrate = vi.fn((stored: Record<string, unknown>, _inputs: MigrationInputs) => stored);
    const p = { ...probe, settings: { ...probe.settings, legacyKeys: ['on'], migrate } } as unknown as AnyProvider;
    stored.set('settings.probe.on', false);
    await useProviderStore.getState().load(p);
    expect(migrate.mock.calls[0][1]).toMatchObject({ legacy: { on: false } });
  });

  it('reads a legacy key that names a whole storage key at that key, under that name (Stage 2 Gemini, choice 1)', async () => {
    const migrate = vi.fn((s: Record<string, unknown>, _inputs: MigrationInputs) => s);
    const p = { ...probe, settings: { ...probe.settings, legacyKeys: ['settings.common.systemInstructions', 'on'], migrate } } as unknown as AnyProvider;
    stored.set('settings.common.systemInstructions', 'global');
    await useProviderStore.getState().load(p);
    expect(getSetting).toHaveBeenCalledWith('settings.common.systemInstructions', undefined);
    expect(getSetting).not.toHaveBeenCalledWith('settings.probe.settings.common.systemInstructions', undefined);
    expect(migrate.mock.calls[0][1]).toMatchObject({ legacy: { 'settings.common.systemInstructions': 'global', on: undefined } });
    // Read, never written, moved or blanked: load writes nothing, and the global stays where it was.
    expect(setSetting).not.toHaveBeenCalled();
    expect(stored.get('settings.common.systemInstructions')).toBe('global');
  });

  describe('initial', () => {
    const withInitial = {
      ...probe,
      languages: { ...probe.languages, initial: () => ({ source: 'ja', target: 'en' }) },
    } as unknown as AnyProvider;

    it("starts from the provider's initial pair when nothing is stored", async () => {
      await useProviderStore.getState().load(withInitial);
      expect(entry().pair).toEqual({ source: 'ja', target: 'en' });
    });

    it('prefers a stored pair to the initial one', async () => {
      stored.set('settings.common.sourceLanguage', 'en');
      stored.set('settings.common.targetLanguage', 'fr');
      await useProviderStore.getState().load(withInitial);
      expect(entry().pair).toEqual({ source: 'en', target: 'fr' });
    });

    it('repairs an initial pair the provider does not offer', async () => {
      const withBadInitial = {
        ...probe,
        languages: { ...probe.languages, initial: () => ({ source: 'xx', target: 'en' }) },
      } as unknown as AnyProvider;
      await useProviderStore.getState().load(withBadInitial);
      expect(entry().pair).toEqual({ source: 'en', target: 'ja' });
    });
  });
});

describe('writes', () => {
  it('merges a settings patch and persists each patched field', async () => {
    await useProviderStore.getState().load(probe);
    useProviderStore.getState().updateSettings(probe, { count: 3 });
    expect(entry().settings).toEqual({ region: 'us', count: 3, on: false });
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.probe.count', 3));
  });

  it('saves a credential under its key without touching the settings', async () => {
    await useProviderStore.getState().load(probe);
    useProviderStore.getState().setCredential(probe, 'apiKeyEu', 'eu-1');
    expect(entry().credentials.apiKeyEu).toBe('eu-1');
    expect(entry().settings).toEqual({ region: 'us', count: 1, on: false });
    expect(await useProviderStore.getState().flush()).toBe(true);
    // In the vault, never among the settings.
    expect(vault.document.keys).toEqual([{ id: stored.get('settings.probe.keyId'), place: 'probe', values: { apiKey: '', apiKeyEu: 'eu-1' }, with: {} }]);
    expect([...stored.values()]).not.toContain('eu-1');
  });

  it('saves a new pair', async () => {
    await useProviderStore.getState().load(probe);
    useProviderStore.getState().setPair(probe, { source: 'ja', target: 'en' });
    expect(entry().pair).toEqual({ source: 'ja', target: 'en' });
    await vi.waitFor(() => {
      expect(setSetting).toHaveBeenCalledWith('settings.common.sourceLanguage', 'ja');
      expect(setSetting).toHaveBeenCalledWith('settings.common.targetLanguage', 'en');
    });
  });

  it('refuses a credential key the provider does not declare', async () => {
    await useProviderStore.getState().load(probe);
    expect(() => useProviderStore.getState().setCredential(probe, 'count', 'x')).toThrow(
      'Provider "probe" has no credential "count"',
    );
    expect(entry().credentials).toEqual({ apiKey: '', apiKeyEu: '' });
    expect(setSetting).not.toHaveBeenCalledWith('settings.probe.count', 'x');
  });

  it('refuses writes to a provider that is not loaded', () => {
    expect(() => useProviderStore.getState().updateSettings(probe, { count: 2 })).toThrow('Provider "probe" is not loaded');
    expect(() => useProviderStore.getState().setCredential(probe, 'apiKey', 'x')).toThrow('Provider "probe" is not loaded');
    expect(() => useProviderStore.getState().setPair(probe, { source: 'en', target: 'ja' })).toThrow('Provider "probe" is not loaded');
  });
});

describe('the language context (Stage 2 Volcengine AST2, choice 1)', () => {
  /** Speaking offers en and ja; text also ko — Doubao AST 2.0's shape. */
  const offered = (context?: LanguageContext) => [opt('en'), opt('ja'), ...(context?.speech ? [] : [opt('ko')])];
  const moody = {
    ...probe,
    id: 'moody',
    units: [wholeUnitOf(FAKE_WHOLE)],
    // Its check reads the pair, so a pair the context moves forgets its answer.
    checkReadsDirection: true,
    settings: { key: 'moody', defaults: probe.settings.defaults },
    languages: {
      sources: (_s: ProbeSettings, context?: LanguageContext) => offered(context),
      targets: (source: string, _s: ProbeSettings, context?: LanguageContext) => offered(context).filter((o) => o.value !== source),
    },
  } as unknown as AnyProvider;
  const moodyEntry = () => useProviderStore.getState().entries.moody;
  const speaking = { textOnly: false, participantSpeech: false };
  const textOnly = { textOnly: true, participantSpeech: false };
  const pairWrites = () => setSetting.mock.calls.filter(([key]) => /Language$/.test(String(key)));

  beforeEach(() => {
    useProviderStore.setState({ legs: ['speaker'], speech: speaking, speakers: {}, readiness: {} });
    stored.set('settings.common.sourceLanguage', 'ko');
    stored.set('settings.common.targetLanguage', 'en');
  });
  const intent = () => useProviderStore.getState().intent;

  it("derives the pair a speaking run can start from a text-only one, keeping the user's as stored, writing nothing", async () => {
    await useProviderStore.getState().load(moody);
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    expect(intent()).toEqual({ source: 'ko', target: 'en' });
    expect(pairWrites()).toEqual([]);
  });

  it("brings the stored pair back when the run stops speaking, and drops it from the entry: it is the pair again", async () => {
    await useProviderStore.getState().load(moody);
    useProviderStore.getState().setSpeech(textOnly);
    expect(moodyEntry().pair).toEqual({ source: 'ko', target: 'en' });
    expect(intent()).toEqual({ source: 'ko', target: 'en' });
    useProviderStore.getState().setSpeech(speaking);
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    // Narrowed away again, the user's pair is kept beside it, so the next text-only run gets it back.
    expect(intent()).toEqual({ source: 'ko', target: 'en' });
    useProviderStore.getState().setSpeech(textOnly);
    expect(moodyEntry().pair).toEqual({ source: 'ko', target: 'en' });
    expect(pairWrites()).toEqual([]);
  });

  it('reads who speaks from the plan where the plan says: a provider read by a voice that never speaks is in a run that does not speak', async () => {
    await useProviderStore.getState().load(moody);
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    useProviderStore.getState().setSpeakers({ moody: { speech: 'never', participantSpeech: true } });
    expect(moodyEntry().pair).toEqual({ source: 'ko', target: 'en' });
    // Its own rule again once the plan names no speaker for it; the same rules change nothing.
    const before = useProviderStore.getState().entries;
    useProviderStore.getState().setSpeakers({ moody: { speech: 'never', participantSpeech: true } });
    expect(useProviderStore.getState().entries).toBe(before);
    useProviderStore.getState().setSpeakers({});
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    expect(pairWrites()).toEqual([]);
  });

  it('reads the legs as part of the context: a participant-only run with its switch off does not speak', async () => {
    await useProviderStore.getState().load(moody);
    useProviderStore.getState().setLegs(['participant']);
    expect(moodyEntry().pair).toEqual({ source: 'ko', target: 'en' });
    useProviderStore.getState().setSpeech({ textOnly: false, participantSpeech: true });
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
  });

  it('derives the same pair whichever lands first, the load or the inputs', async () => {
    useProviderStore.getState().setSpeech(textOnly);
    await useProviderStore.getState().load(moody);
    expect(moodyEntry().pair).toEqual({ source: 'ko', target: 'en' });
    useProviderStore.setState({ entries: {} });
    useProviderStore.getState().setSpeech(speaking);
    await useProviderStore.getState().load(moody);
    // The load derives from the inputs already kept: what a speaking run can start, the user's pair beside it.
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    expect(intent()).toEqual({ source: 'ko', target: 'en' });
    useProviderStore.getState().setSpeech(textOnly);
    expect(moodyEntry().pair).toEqual({ source: 'ko', target: 'en' });
  });

  it('keeps a pick as picked — one the context cannot run stays stored for the one that can — and persists it', async () => {
    stored.clear();
    await useProviderStore.getState().load(moody);
    useProviderStore.getState().setPair(moody, { source: 'ko', target: 'ja' });
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    expect(intent()).toEqual({ source: 'ko', target: 'ja' });
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.common.sourceLanguage', 'ko'));
    // A pick the context runs is the pair, and nothing is kept beside it.
    useProviderStore.getState().setPair(moody, { source: 'ja', target: 'en' });
    expect(moodyEntry().pair).toEqual({ source: 'ja', target: 'en' });
    expect(intent()).toEqual({ source: 'ja', target: 'en' });
  });

  it('persists a pick from the stored pair, not the shown one: picking the pair on show replaces the one kept', async () => {
    await useProviderStore.getState().load(moody);
    // Speaking shows en → ja while ko → en is kept; the wizard's Finish applies the shown pair.
    useProviderStore.getState().setPair(moody, { source: 'en', target: 'ja' });
    expect(intent()).toEqual({ source: 'en', target: 'ja' });
    await vi.waitFor(() => {
      expect(stored.get('settings.common.sourceLanguage')).toBe('en');
      expect(stored.get('settings.common.targetLanguage')).toBe('ja');
    });
  });

  it("keeps the stored pair across a settings edit, writing only the settings", async () => {
    await useProviderStore.getState().load(moody);
    useProviderStore.getState().updateSettings(moody, { count: 2 });
    expect(intent()).toEqual({ source: 'ko', target: 'en' });
    expect(moodyEntry().pair).toEqual({ source: 'en', target: 'ja' });
    await vi.waitFor(() => expect(setSetting).toHaveBeenCalledWith('settings.moody.count', 2));
    expect(pairWrites()).toEqual([]);
  });

  it("forgets the readiness of a provider whose pair moved, and only that one's; the same inputs change nothing", async () => {
    await useProviderStore.getState().load(moody);
    await useProviderStore.getState().load(probe);
    const ready = { state: 'ready' as const, models: [] };
    useProviderStore.setState({ readiness: { moody: ready, probe: ready } });
    const entries = useProviderStore.getState().entries;
    // appShape's whole-store listeners call it on every settings, routing or audio change: the same inputs wake no reader.
    const listener = vi.fn();
    const off = useProviderStore.subscribe(listener);
    useProviderStore.getState().setSpeech(speaking);
    off();
    expect(listener).not.toHaveBeenCalled();
    expect(useProviderStore.getState().entries).toBe(entries);
    useProviderStore.getState().setSpeech(textOnly);
    expect(useProviderStore.getState().readiness.moody).toEqual({ state: 'unknown' });
    expect(useProviderStore.getState().readiness.probe).toBe(ready);
  });

  it('keeps the readiness of a provider whose check does not read the pair when the context moves its pair', async () => {
    const plain = { ...moody, checkReadsDirection: undefined } as unknown as AnyProvider;
    await useProviderStore.getState().load(plain);
    const ready = { state: 'ready' as const, models: [] };
    useProviderStore.setState({ readiness: { moody: ready } });
    useProviderStore.getState().setSpeech(speaking);
    const before = moodyEntry().pair;
    useProviderStore.getState().setSpeech(textOnly);
    expect(moodyEntry().pair).not.toEqual(before);
    expect(useProviderStore.getState().readiness.moody).toBe(ready);
  });
});

describe('the global pair (unified language codes)', () => {
  const pairOf = (id: string) => useProviderStore.getState().entries[id].pair;

  it('keeps the pair across providers; a side one lacks takes its first option and nothing is written', async () => {
    stored.set('settings.common.sourceLanguage', 'ja');
    stored.set('settings.common.targetLanguage', 'fr');
    await useProviderStore.getState().load(probe);
    await useProviderStore.getState().load(narrow);
    setSetting.mockClear();
    expect(pairOf('probe')).toEqual({ source: 'ja', target: 'fr' });
    expect(pairOf('narrow')).toEqual({ source: 'en', target: 'de' });
    expect(pairOf('probe')).toEqual({ source: 'ja', target: 'fr' });
    expect(setSetting).not.toHaveBeenCalledWith('settings.common.sourceLanguage', expect.anything());
    expect(setSetting).not.toHaveBeenCalledWith('settings.common.targetLanguage', expect.anything());
  });

  it('writes a pick, both sides as shown, and every loaded provider follows it, forgetting the readiness of one whose check reads the pair', async () => {
    stored.set('settings.common.sourceLanguage', 'ja');
    stored.set('settings.common.targetLanguage', 'fr');
    await useProviderStore.getState().load({ ...probe, checkReadsDirection: true } as unknown as AnyProvider);
    await useProviderStore.getState().load(narrow);
    expect(pairOf('probe')).toEqual({ source: 'ja', target: 'fr' });
    useProviderStore.setState({ readiness: { ...useProviderStore.getState().readiness, probe: { state: 'ready', models: [] } } });
    useProviderStore.getState().setPair(narrow, { source: 'de', target: 'en' });
    expect(stored.get('settings.common.sourceLanguage')).toBe('de');
    expect(stored.get('settings.common.targetLanguage')).toBe('en');
    expect(pairOf('probe')).toEqual({ source: 'en', target: 'ja' });
    expect(useProviderStore.getState().readiness.probe).toEqual({ state: 'unknown' });
  });

  it('writes no pair when a settings edit narrows the offer, and brings it back when the edit is undone', async () => {
    stored.set('settings.common.sourceLanguage', 'ja');
    stored.set('settings.common.targetLanguage', 'fr');
    await useProviderStore.getState().load(probe);
    setSetting.mockClear();
    useProviderStore.getState().updateSettings(probe, { on: true });
    expect(pairOf('probe')).toEqual({ source: 'ja', target: 'en' });
    expect(setSetting).not.toHaveBeenCalledWith('settings.common.targetLanguage', expect.anything());
    useProviderStore.getState().updateSettings(probe, { on: false });
    expect(pairOf('probe')).toEqual({ source: 'ja', target: 'fr' });
  });

  it('shows a stored code no provider offers as the first options, and keeps it stored', async () => {
    stored.set('settings.common.sourceLanguage', 'zh+en');
    stored.set('settings.common.targetLanguage', 'zh+en');
    await useProviderStore.getState().load(narrow);
    expect(pairOf('narrow')).toEqual({ source: 'en', target: 'de' });
    expect(useProviderStore.getState().intent).toEqual({ source: 'zh+en', target: 'zh+en' });
  });
});

describe('refreshReadiness', () => {
  const auth = { signedIn: false, getToken: async () => null };

  it('asks check about the pair, and forgets readiness when the pair changes, for a check that reads it', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, check, checkReadsDirection: true } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    await useProviderStore.getState().refreshReadiness(p, auth);
    expect(check.mock.calls[0][2]).toMatchObject({ pair: useProviderStore.getState().entries[p.id].pair });
    useProviderStore.getState().setPair(p, { source: 'ja', target: 'en' });
    expect(useProviderStore.getState().readiness[p.id]).toEqual({ state: 'unknown' });
  });

  it('keeps readiness through a pick, and checks nothing again, for a check that does not read the pair', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, check };
    await useProviderStore.getState().load(p);
    await useProviderStore.getState().refreshReadiness(p, auth);
    const ready = useProviderStore.getState().readiness[p.id];
    useProviderStore.getState().setPair(p, { source: 'ja', target: 'en' });
    expect(useProviderStore.getState().readiness[p.id]).toBe(ready);
    await useProviderStore.getState().refreshReadiness(p, auth);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("checks the inputs it is given — a run's shape — instead of the live entry", async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, check };
    await useProviderStore.getState().load(p);
    const from = { settings: { ...p.settings.defaults, marker: 1 }, credentials: {}, pair: { source: 'en', target: 'ja' }, legs: ['speaker', 'participant'] as const };
    await useProviderStore.getState().refreshReadiness(p, auth, from);
    expect(check.mock.calls[0][1]).toBe(from.settings);
    expect(check.mock.calls[0][2]).toMatchObject({ pair: from.pair, legs: from.legs });
  });
});

describe('the stages a provider serves in each leg (per-side Translate)', () => {
  const auth = { signedIn: false, getToken: async () => null };
  const legStagesAsked = (check: { mock: { calls: unknown[][] } }) => check.mock.calls.map((call) => (call[2] as CheckContext).legStages);
  const mixed = { speaker: ['transcription'] as const, participant: ['transcription', 'translation', 'speech'] as const };

  beforeEach(() => { useProviderStore.setState({ stages: {}, legStages: {}, readiness: {} }); });

  it("reach the check: the store's for the live entry, the run's own for a run's shape, none while the legs run one plan", async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'legged', kind: 'local', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    await useProviderStore.getState().refreshReadiness(p, auth);
    useProviderStore.getState().setLegStages({ legged: mixed });
    await useProviderStore.getState().refreshReadiness(p, auth);
    const from = { ...useProviderStore.getState().entries.legged, legs: ['speaker', 'participant'] as const, legStages: { speaker: mixed.participant, participant: mixed.speaker } };
    await useProviderStore.getState().refreshReadiness(p, auth, from);
    expect(legStagesAsked(check)).toEqual([undefined, mixed, { speaker: mixed.participant, participant: mixed.speaker }]);
    expect(check.mock.calls[0][2]).not.toHaveProperty('legStages');
  });

  it('a change of them forgets the readiness; the same ones change nothing', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'legged', kind: 'local', check } as unknown as AnyProvider;
    const other = { ...probe, id: 'other', kind: 'local', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    await useProviderStore.getState().load(other);
    await useProviderStore.getState().refreshReadiness(p, auth);
    await useProviderStore.getState().refreshReadiness(other, auth);
    const ready = useProviderStore.getState().readiness;

    useProviderStore.getState().setLegStages({ legged: mixed });
    expect(useProviderStore.getState().readiness.legged).toEqual({ state: 'unknown' });
    expect(useProviderStore.getState().readiness.other).toBe(ready.other);

    await useProviderStore.getState().refreshReadiness(p, auth);
    const again = useProviderStore.getState();
    useProviderStore.getState().setLegStages({ legged: { speaker: ['transcription'], participant: ['transcription', 'translation', 'speech'] } });
    expect(useProviderStore.getState()).toBe(again);

    useProviderStore.getState().setLegStages({});
    expect(useProviderStore.getState().readiness.legged).toEqual({ state: 'unknown' });
  });

  it('key a kept answer: a ready answer for one plan per run is not served for different plans per leg', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'kept2', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    useProviderStore.getState().setCredential(p, 'apiKey', 'k');
    await useProviderStore.getState().refreshReadiness(p, auth);
    useProviderStore.getState().setLegStages({ kept2: mixed });
    await useProviderStore.getState().refreshReadiness(p, auth);
    await useProviderStore.getState().refreshReadiness(p, auth);
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe('the stages a provider serves in the plan', () => {
  const auth = { signedIn: false, getToken: async () => null };
  const stagesAsked = (check: { mock: { calls: unknown[][] } }) => check.mock.calls.map((call) => (call[2] as CheckContext).stages);

  beforeEach(() => { useProviderStore.setState({ stages: {}, readiness: {} }); });

  it("reach the check: the store's for the live entry, the run's own for a run's shape, none when it serves all it can", async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'staged', kind: 'local', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    await useProviderStore.getState().refreshReadiness(p, auth);
    useProviderStore.getState().setStages({ staged: ['speech'] });
    await useProviderStore.getState().refreshReadiness(p, auth);
    const from = { ...useProviderStore.getState().entries.staged, legs: ['speaker'] as const, stages: ['transcription', 'translation'] as const };
    await useProviderStore.getState().refreshReadiness(p, auth, from);
    expect(stagesAsked(check)).toEqual([undefined, ['speech'], ['transcription', 'translation']]);
    expect(check.mock.calls[0][2]).not.toHaveProperty('stages');
  });

  it('a change of them forgets the readiness, as an edit does; the same stages change nothing', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'staged', kind: 'local', check } as unknown as AnyProvider;
    const other = { ...probe, id: 'other', kind: 'local', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    await useProviderStore.getState().load(other);
    await useProviderStore.getState().refreshReadiness(p, auth);
    await useProviderStore.getState().refreshReadiness(other, auth);
    const ready = useProviderStore.getState().readiness;
    expect(ready.staged).toMatchObject({ state: 'ready' });

    useProviderStore.getState().setStages({ staged: ['speech'] });
    expect(useProviderStore.getState().readiness.staged).toEqual({ state: 'unknown' });
    // Another provider's answer stands.
    expect(useProviderStore.getState().readiness.other).toBe(ready.other);

    await useProviderStore.getState().refreshReadiness(p, auth);
    const again = useProviderStore.getState();
    useProviderStore.getState().setStages({ staged: ['speech'] });
    expect(useProviderStore.getState()).toBe(again);

    // Back to all it can serve: forgotten again.
    useProviderStore.getState().setStages({});
    expect(useProviderStore.getState().readiness.staged).toEqual({ state: 'unknown' });
  });

  it('the check is told the stages and nothing of the line-up that gave them: no ids', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'staged', kind: 'local', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    useProviderStore.getState().setStages({ staged: ['transcription', 'translation'] });
    await useProviderStore.getState().refreshReadiness(p, auth);
    expect(check.mock.calls[0][2]).not.toHaveProperty('stageIds');
    expect(useProviderStore.getState()).not.toHaveProperty('stageIds');
  });

  it('key a kept answer: a ready answer for every stage is not served for a part of them', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    const p = { ...probe, id: 'kept', check } as unknown as AnyProvider;
    await useProviderStore.getState().load(p);
    useProviderStore.getState().setCredential(p, 'apiKey', 'k');
    await useProviderStore.getState().refreshReadiness(p, auth);
    await useProviderStore.getState().refreshReadiness(p, auth);
    // The same inputs: served from the kept answer.
    expect(check).toHaveBeenCalledTimes(1);
    useProviderStore.getState().setStages({ kept: ['transcription', 'translation'] });
    await useProviderStore.getState().refreshReadiness(p, auth);
    expect(check).toHaveBeenCalledTimes(2);
    await useProviderStore.getState().refreshReadiness(p, auth);
    expect(check).toHaveBeenCalledTimes(2);
    expect(stagesAsked(check)).toEqual([undefined, ['transcription', 'translation']]);
  });
});

describe('the pair a provider is checked for when another provider transcribes', () => {
  const auth = { signedIn: false, getToken: async () => null };
  const pairsAsked = (check: { mock: { calls: unknown[][] } }) => check.mock.calls.map((call) => (call[2] as CheckContext).pair);

  beforeEach(() => { useProviderStore.setState({ stages: {}, readiness: {} }); });

  it('is the pair of the provider that transcribes, which Start runs, where that pair is not the one picked', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    // The one that transcribes offers en and de only; the one that translates offers more.
    const heard = { ...narrow, id: 'heard' } as unknown as AnyProvider;
    const translator = { ...probe, id: 'translator', kind: 'local', checkReadsDirection: true, check } as unknown as AnyProvider;
    await useProviderStore.getState().load(heard);
    await useProviderStore.getState().load(translator);
    useProviderStore.getState().setPair(translator, { source: 'en', target: 'ja' });
    expect(useProviderStore.getState().entries.heard.pair).toEqual({ source: 'en', target: 'de' });
    useProviderStore.getState().setStages({ heard: ['transcription'], translator: ['translation', 'speech'] });
    await useProviderStore.getState().refreshReadiness(translator, auth);
    expect(pairsAsked(check)).toEqual([{ source: 'en', target: 'de' }]);
    // The line-up page reads the same pair for what each local card needs (owner, 2026-11-28).
    expect(useProviderStore.getState().checkedPair('translator')).toEqual({ source: 'en', target: 'de' });
    expect(useProviderStore.getState().checkedPair('heard')).toEqual({ source: 'en', target: 'de' });
    expect(useProviderStore.getState().checkedPair('nobody')).toBeUndefined();
  });

  it('is the pair as picked, not the nearest its own lists offer, and a new pick forgets its answer though its own pair did not move', async () => {
    const check = vi.fn(async (_k: unknown, _s: unknown, _ctx: CheckContext) => ({ ok: true as const }));
    // It offers en and de only; the provider that transcribes offers more.
    const translator = { ...narrow, id: 'translator', kind: 'local', checkReadsDirection: true, check } as unknown as AnyProvider;
    await useProviderStore.getState().load(probe);
    await useProviderStore.getState().load(translator);
    useProviderStore.getState().setPair(probe, { source: 'en', target: 'ja' });
    expect(useProviderStore.getState().entries.translator.pair).toEqual({ source: 'en', target: 'de' });

    // Serving every stage it can, it is checked for its own pair.
    await useProviderStore.getState().refreshReadiness(translator, auth);
    // It only translates: the pair is the one picked, which the provider that transcribes runs.
    useProviderStore.getState().setStages({ translator: ['translation', 'speech'] });
    await useProviderStore.getState().refreshReadiness(translator, auth);
    expect(pairsAsked(check)).toEqual([{ source: 'en', target: 'de' }, { source: 'en', target: 'ja' }]);
    expect(useProviderStore.getState().readiness.translator).toMatchObject({ state: 'ready' });

    // Another pick that leaves its own pair where it was: the answer was about the other pair.
    useProviderStore.getState().setPair(probe, { source: 'en', target: 'fr' });
    expect(useProviderStore.getState().entries.translator.pair).toEqual({ source: 'en', target: 'de' });
    expect(useProviderStore.getState().readiness.translator).toEqual({ state: 'unknown' });
    await useProviderStore.getState().refreshReadiness(translator, auth);
    expect(pairsAsked(check)[2]).toEqual({ source: 'en', target: 'fr' });

    // It transcribes again: its own pair.
    useProviderStore.getState().setStages({ translator: ['transcription', 'translation'] });
    await useProviderStore.getState().refreshReadiness(translator, auth);
    expect(pairsAsked(check)[3]).toEqual({ source: 'en', target: 'de' });
  });
});

describe('flush', () => {
  const landNow = async (key: string, value: unknown) => {
    stored.set(key, value);
    return { success: true };
  };
  // The store keeps what did not land across tests (beforeEach resets its
  // state, not its write ledger): put storage back and drain it.
  afterEach(async () => {
    setSetting.mockImplementation(landNow);
    await useProviderStore.getState().flush();
  });

  /** Holds every write until released; `ok: false` refuses it as a full quota would. */
  const holdWrites = () => {
    const held: Array<{ key: string; release: (ok: boolean) => void }> = [];
    setSetting.mockImplementation((key: string, value: unknown) => new Promise<{ success: boolean; error?: string }>((resolve) => {
      held.push({ key, release: (ok) => {
        if (ok) stored.set(key, value);
        resolve(ok ? { success: true } : { success: false, error: 'QuotaExceededError' });
      } });
    }));
    return held;
  };

  it('resolves true at once when nothing is being written', async () => {
    await expect(useProviderStore.getState().flush()).resolves.toBe(true);
  });

  it('waits for every write the store started, and resolves true once all landed', async () => {
    await useProviderStore.getState().load(probe);
    const held = holdWrites();
    useProviderStore.getState().updateSettings(probe, { region: 'eu' });
    useProviderStore.getState().updateSettings(probe, { count: 2 });
    let answer: boolean | undefined;
    const flushed = useProviderStore.getState().flush().then((ok) => { answer = ok; });
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    const early = answer;
    // Released before any assertion: a held write would hold the drain in afterEach.
    for (const write of held.splice(0)) write.release(true);
    await flushed;
    expect(early).toBeUndefined();
    expect(answer).toBe(true);
    expect(stored.get('settings.probe.region')).toBe('eu');
    expect(stored.get('settings.probe.count')).toBe(2);
  });

  it('resolves false when a write did not land, and writes that value again on the next flush', async () => {
    await useProviderStore.getState().load(probe);
    setSetting.mockImplementationOnce(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().updateSettings(probe, { count: 5 });
    await expect(useProviderStore.getState().flush()).resolves.toBe(false);
    expect(stored.has('settings.probe.count')).toBe(false);
    // Storage is back: the value the user left is written, nothing else.
    await expect(useProviderStore.getState().flush()).resolves.toBe(true);
    expect(stored.get('settings.probe.count')).toBe(5);
  });

  it('resolves false again when the value written again is refused again', async () => {
    await useProviderStore.getState().load(probe);
    // Storage refuses every write until afterEach puts it back.
    setSetting.mockImplementation(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().updateSettings(probe, { count: 5 });
    await expect(useProviderStore.getState().flush()).resolves.toBe(false);
    await expect(useProviderStore.getState().flush()).resolves.toBe(false);
    expect(stored.has('settings.probe.count')).toBe(false);
  });

  it('never writes again a value a newer write of the same key replaced', async () => {
    await useProviderStore.getState().load(probe);
    setSetting.mockImplementationOnce(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().updateSettings(probe, { count: 6 });
    await useProviderStore.getState().flush();
    useProviderStore.getState().updateSettings(probe, { count: 7 });
    setSetting.mockClear();
    await expect(useProviderStore.getState().flush()).resolves.toBe(true);
    expect(setSetting).not.toHaveBeenCalledWith('settings.probe.count', 6);
    expect(stored.get('settings.probe.count')).toBe(7);
  });

  it('never writes again a value whose write failed after a newer write of its key began', async () => {
    await useProviderStore.getState().load(probe);
    const held = holdWrites();
    useProviderStore.getState().updateSettings(probe, { count: 6 });
    useProviderStore.getState().updateSettings(probe, { count: 7 });
    held[1].release(true); // the newer write lands first
    held[0].release(false); // then the older one fails
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    setSetting.mockImplementation(landNow);
    setSetting.mockClear();
    await expect(useProviderStore.getState().flush()).resolves.toBe(true);
    expect(setSetting).not.toHaveBeenCalled();
    expect(stored.get('settings.probe.count')).toBe(7);
  });

  it("flush(p) answers for p's own settings only: another provider's refused value does not fail it", async () => {
    const other = { ...probe, id: 'other', settings: { ...probe.settings, key: 'other' } } as unknown as AnyProvider;
    await useProviderStore.getState().load(probe);
    await useProviderStore.getState().load(other);
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      if (key.startsWith('settings.other.')) return { success: false, error: 'QuotaExceededError' };
      stored.set(key, value);
      return { success: true };
    });
    useProviderStore.getState().updateSettings(other, { count: 99 });
    useProviderStore.getState().updateSettings(probe, { count: 5 });
    await useProviderStore.getState().flush();
    setSetting.mockClear();
    await expect(useProviderStore.getState().flush(probe)).resolves.toBe(true);
    // The other provider's value is neither written again nor answered for…
    expect(setSetting).not.toHaveBeenCalledWith('settings.other.count', expect.anything());
    expect(stored.get('settings.probe.count')).toBe(5);
    // …but a flush of every key still sees it.
    await expect(useProviderStore.getState().flush()).resolves.toBe(false);
  });

  it('lands the last of several quick edits of a key', async () => {
    await useProviderStore.getState().load(probe);
    for (const v of ['a', 'ab', 'abc']) useProviderStore.getState().setCredential(probe, 'apiKey', v);
    await expect(useProviderStore.getState().flush(probe, ['apiKey'])).resolves.toBe(true);
    expect(vault.document.keys).toEqual([expect.objectContaining({ values: { apiKey: 'abc', apiKeyEu: '' } })]);
  });

  it('answers for a key the vault did not take, and stores it again', async () => {
    await useProviderStore.getState().load(probe);
    const write = vault.write;
    vault.write = async () => { throw new Error('denied'); };
    useProviderStore.getState().setCredential(probe, 'apiKey', 'k-1');
    await expect(useProviderStore.getState().flush(probe, ['apiKey'])).resolves.toBe(false);
    await expect(useProviderStore.getState().flush(probe, ['count'])).resolves.toBe(true);
    expect(entry().credentials.apiKey).toBe('k-1');
    vault.write = write;
    await expect(useProviderStore.getState().flush(probe, ['apiKey'])).resolves.toBe(true);
    expect(vault.document.keys).toHaveLength(1);
  });

  it('answers for the choice of the key as for the key', async () => {
    await useProviderStore.getState().load(probe);
    setSetting.mockImplementation(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().setCredential(probe, 'apiKey', 'k-1');
    await expect(useProviderStore.getState().flush(probe, ['apiKey'])).resolves.toBe(false);
  });

  it('removes a key whose last value is cleared', async () => {
    await useProviderStore.getState().load(probe);
    useProviderStore.getState().setCredential(probe, 'apiKey', 'k-1');
    useProviderStore.getState().setCredential(probe, 'apiKey', '');
    await expect(useProviderStore.getState().flush(probe)).resolves.toBe(true);
    expect(vault.document.keys).toEqual([]);
    expect(stored.get('settings.probe.keyId')).toBe('');
  });

  it('flush(p, PAIR_FIELDS) answers for the two global keys: a refused pick fails it', async () => {
    await useProviderStore.getState().load(probe);
    setSetting.mockImplementation(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().setPair(probe, { source: 'ja', target: 'en' });
    await expect(useProviderStore.getState().flush(probe, PAIR_FIELDS)).resolves.toBe(false);
    await expect(useProviderStore.getState().flush(probe, ['apiKey'])).resolves.toBe(true);
  });

  it("flush(p, fields) answers for those fields only: p's other refused value does not fail it", async () => {
    await useProviderStore.getState().load(probe);
    setSetting.mockImplementation(async (key: string, value: unknown) => {
      if (key === 'settings.probe.count') return { success: false, error: 'QuotaExceededError' };
      stored.set(key, value);
      return { success: true };
    });
    useProviderStore.getState().updateSettings(probe, { count: 9 });
    useProviderStore.getState().setCredential(probe, 'apiKey', 'k-1');
    await useProviderStore.getState().flush();
    setSetting.mockClear();
    await expect(useProviderStore.getState().flush(probe, ['apiKey'])).resolves.toBe(true);
    // The field this caller did not write is neither written again nor answered for…
    expect(setSetting).not.toHaveBeenCalledWith('settings.probe.count', expect.anything());
    // …but a flush of all of p's keys still sees it.
    await expect(useProviderStore.getState().flush(probe)).resolves.toBe(false);
  });
});

// A session preset applied: its values are written, then every loaded entry reads storage again.
describe('while the system has not answered for the keys', () => {
  it('the settings are read all the same: a preset is made and switched without them', async () => {
    setVaultBackend({ ...memoryBackend(), read: () => new Promise<never>(() => {}) });
    stored.set('settings.probe.count', 7);
    expect(await readStoredSettings(probe as AnyProvider, { strict: true })).toMatchObject({ count: 7 });
  });
});

describe('reload', () => {
  const voiced = stubProvider('x', {
    speech: 'never',
    kind: 'own-key',
    settings: { key: 'x', defaults: { voice: 'a' } },
    credentials: { keys: ['apiKey'], fields: () => [{ key: 'apiKey', labelKey: 'k', secret: true }], read: () => ({}) },
    languages: {
      sources: () => [opt('en'), opt('ja'), opt('fr')],
      targets: (source: string) => [opt('en'), opt('ja'), opt('fr')].filter((o) => o.value !== source),
      wire: identityWire(),
    },
  });
  const xEntry = () => useProviderStore.getState().entries.x;
  const landNow = async (key: string, value: unknown) => {
    stored.set(key, value);
    return { success: true };
  };

  beforeEach(() => {
    stored.set('settings.x.voice', 'a');
    stored.set('settings.common.sourceLanguage', 'en');
    stored.set('settings.common.targetLanguage', 'ja');
    stored.set('settings.x.apiKey', 'k');
  });
  // The store keeps what did not land across tests: put storage back and drain it.
  afterEach(async () => {
    getSetting.mockImplementation(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def));
    setSetting.mockImplementation(landNow);
    await useProviderStore.getState().flush();
  });

  it('reads settings and the pair again over a loaded entry, with the key its place names', async () => {
    await useProviderStore.getState().load(voiced);
    useProviderStore.setState({ readiness: { x: { state: 'ready', models: NO_MODELS } } });
    stored.set('settings.x.voice', 'b');
    stored.set('settings.common.targetLanguage', 'fr');
    // The key named did not change; a plain one an older version stored is not read again.
    stored.set('settings.x.apiKey', 'other');
    await useProviderStore.getState().reload();
    expect(xEntry().settings).toMatchObject({ voice: 'b' });
    expect(useProviderStore.getState().intent).toEqual({ source: 'en', target: 'fr' });
    expect(xEntry().pair).toEqual({ source: 'en', target: 'fr' });
    expect(xEntry().credentials).toEqual({ apiKey: 'k' });
    expect(useProviderStore.getState().readiness.x).toEqual(UNKNOWN);
  });

  it('reads no pick when no pair is stored', async () => {
    await useProviderStore.getState().load(voiced);
    stored.delete('settings.common.sourceLanguage');
    stored.delete('settings.common.targetLanguage');
    await useProviderStore.getState().reload();
    expect(useProviderStore.getState().intent).toBeNull();
  });

  it('does not write anything', async () => {
    await useProviderStore.getState().load(voiced);
    stored.set('settings.x.voice', 'b');
    setSetting.mockClear();
    await useProviderStore.getState().reload();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('a flush after reload does not write back an old failed value', async () => {
    await useProviderStore.getState().load(voiced);
    setSetting.mockImplementation(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().updateSettings(voiced, { voice: 'z' });
    await expect(useProviderStore.getState().flush()).resolves.toBe(false);
    setSetting.mockImplementation(landNow);
    // The preset's value, written by the switch.
    stored.set('settings.x.voice', 'b');
    await useProviderStore.getState().reload();
    setSetting.mockClear();
    await expect(useProviderStore.getState().flush()).resolves.toBe(true);
    expect(setSetting).not.toHaveBeenCalledWith('settings.x.voice', expect.anything());
    expect(stored.get('settings.x.voice')).toBe('b');
    expect(xEntry().settings).toMatchObject({ voice: 'b' });
  });

  // The settings controls stay enabled while a preset is applied: what is edited meanwhile is newer than the read.
  it('keeps a setting edited, and a pair picked, while it reads storage', async () => {
    await useProviderStore.getState().load(voiced);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let sampled = false;
    // Each read takes what storage holds when it is asked, and answers once the gate opens.
    getSetting.mockImplementation(async (key: string, def: unknown) => {
      const value = stored.has(key) ? stored.get(key) : def;
      if (key === 'settings.x.voice') sampled = true;
      await gate;
      return value;
    });
    stored.set('settings.x.voice', 'b');
    const reloading = useProviderStore.getState().reload();
    await vi.waitFor(() => expect(sampled).toBe(true));
    useProviderStore.getState().updateSettings(voiced, { voice: 'c' });
    useProviderStore.getState().setPair(voiced, { source: 'ja', target: 'fr' });
    open();
    await reloading;
    expect(xEntry().settings).toMatchObject({ voice: 'c' });
    expect(stored.get('settings.x.voice')).toBe('c');
    expect(useProviderStore.getState().intent).toEqual({ source: 'ja', target: 'fr' });
    expect(xEntry().pair).toEqual({ source: 'ja', target: 'fr' });
  });

  it('answers with an error and keeps what is shown when a read fails', async () => {
    await useProviderStore.getState().load(voiced);
    const intentBefore = useProviderStore.getState().intent;
    stored.set('settings.x.voice', 'b');
    getSetting.mockImplementation(async (key: string, def: unknown) => {
      if (key === 'settings.x.voice') throw new Error('disk');
      return stored.has(key) ? stored.get(key) : def;
    });
    try {
      await expect(useProviderStore.getState().reload()).rejects.toThrow('disk');
    } finally {
      getSetting.mockImplementation(async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def));
    }
    expect(xEntry().settings).toMatchObject({ voice: 'a' });
    expect(useProviderStore.getState().intent).toEqual(intentBefore);
  });

  it('a load that began reading before a reload lands the values stored after it', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let first = true;
    // The first read of the voice answers what was stored before the switch, and only once the gate opens.
    getSetting.mockImplementation(async (key: string, def: unknown) => {
      if (key === 'settings.x.voice' && first) {
        first = false;
        await gate;
        return 'a';
      }
      return stored.has(key) ? stored.get(key) : def;
    });
    const landed: unknown[] = [];
    const off = useProviderStore.subscribe((s) => {
      const voice = (s.entries.x?.settings as { voice?: unknown } | undefined)?.voice;
      if (voice !== undefined) landed.push(voice);
    });
    const loading = useProviderStore.getState().load(voiced);
    stored.set('settings.x.voice', 'b');
    const reloading = useProviderStore.getState().reload();
    open();
    await Promise.all([loading, reloading]);
    off();
    expect(xEntry().settings).toMatchObject({ voice: 'b' });
    // Never the value from before the switch, not even until the reload's own read lands.
    expect(landed).not.toContain('a');
  });

  const twoKeys = () => setVaultBackend(memoryBackend({ version: 1, migrated: {}, keys: ['one', 'two', 'three'].map((id) => ({ id, place: 'x', values: { apiKey: `k-${id}` }, with: {} })) }));

  it('a flush after reload does not name the key again whose choice failed before', async () => {
    twoKeys();
    stored.delete('settings.x.apiKey');
    stored.set('settings.x.keyId', 'one');
    await useProviderStore.getState().load(voiced);
    setSetting.mockImplementation(async () => ({ success: false, error: 'QuotaExceededError' }));
    useProviderStore.getState().setCredential(voiced, 'apiKey', '');
    await expect(useProviderStore.getState().flush()).resolves.toBe(false);
    setSetting.mockImplementation(landNow);
    stored.set('settings.x.keyId', 'two');
    await useProviderStore.getState().reload();
    await useProviderStore.getState().flush();
    expect(stored.get('settings.x.keyId')).toBe('two');
    expect(xEntry().credentials).toEqual({ apiKey: 'k-two' });
  });

  it('keeps a key chosen while it reads storage', async () => {
    twoKeys();
    stored.delete('settings.x.apiKey');
    stored.set('settings.x.keyId', 'one');
    await useProviderStore.getState().load(voiced);
    stored.set('settings.x.keyId', 'two');
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let sampled = false;
    getSetting.mockImplementation(async (key: string, def: unknown) => {
      const value = stored.has(key) ? stored.get(key) : def;
      if (key === 'settings.x.keyId') sampled = true;
      await gate;
      return value;
    });
    const reloading = useProviderStore.getState().reload();
    await vi.waitFor(() => expect(sampled).toBe(true));
    await setRef('x', 'three');
    open();
    await reloading;
    expect(xEntry().credentials).toEqual({ apiKey: 'k-three' });
    expect(stored.get('settings.x.keyId')).toBe('three');
  });

  it('readStoredSettings answers the migrated settings and sets nothing', async () => {
    // The old global value; OpenAI never stored its own.
    stored.set('settings.common.systemInstructions', 'Be brief');
    setSetting.mockClear();
    expect((await readStoredSettings(openaiProvider as AnyProvider)).systemInstructions).toBe('Be brief');
    expect(useProviderStore.getState().entries.openai).toBeUndefined();
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('readStoredSettings asked strict reads every key strictly, so a read that fails rejects', async () => {
    getSetting.mockClear();
    await readStoredSettings(openaiProvider as AnyProvider, { strict: true });
    expect(getSetting.mock.calls.length).toBeGreaterThan(0);
    const optionsOf = (call: unknown[]) => call[2] as { strict?: boolean } | undefined;
    expect(getSetting.mock.calls.every((call) => optionsOf(call)?.strict === true)).toBe(true);
  });
});

describe('loadedProvider', () => {
  it('answers the definition an entry was loaded from', async () => {
    const { loadedProvider } = await import('./providerStore');
    await useProviderStore.getState().load(probe);
    expect(loadedProvider('probe')).toBe(probe);
    expect(loadedProvider('never-loaded')).toBeUndefined();
  });
});
