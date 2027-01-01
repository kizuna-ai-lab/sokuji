import { afterEach, describe, it, expect, vi } from 'vitest';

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
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: { getSettingsService: () => ({ getSetting, setSetting }) },
}));

import { GeminiIcon } from '../../components/Icons/ProviderIcons';
import { createVirtualClock } from '../../lib/contract/clock';
import { recordEvents } from '../../lib/contract/events';
import { planOf } from '../../lib/plan/testing';
import { contextsFor } from '../../lib/session/shape';
import type { ModelOption } from '../../lib/run/types';
import type { RunShape } from '../../lib/session/types';
import { useProviderStore } from '../../stores/providerStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { PROVIDERS } from '../registry';
import { checkGemini } from './check';
import { buildGemini, describeGemini, type GeminiConfig } from './config';
import { GeminiSettingsView } from './GeminiSettings';
import { GeminiTurnDetectionControls, GeminiTurnDetectionHelp, GeminiTurnDetectionSummary } from './GeminiTurnDetection';
import { geminiProvider } from './provider';
import { GEMINI_DEFAULTS, GEMINI_LEGACY_KEYS, geminiCredentials, geminiLanguages, migrateGeminiSettings, type GeminiSettings } from './settings';
import { AUTO_CTX, configFor, DIALOGUE, KEY, SHARED, TRANSLATE } from './testing';

const [whole] = geminiProvider.units;

afterEach(() => {
  vi.unstubAllGlobals();
  stored.clear();
  getSetting.mockClear();
  setSetting.mockClear();
  runsOn(null);
  useProviderStore.setState({ entries: {}, intent: undefined });
});

describe('the Gemini definition', () => {
  it('is Gemini with your own key, on every platform, under its old id and slice', () => {
    expect(geminiProvider).toMatchObject({
      id: 'gemini',
      kind: 'own-key',
      platforms: ['electron', 'extension', 'web'],
      icon: GeminiIcon,
      guideUrl: 'https://sokuji.kizuna.ai/docs/tutorials/gemini-setup',
      settings: { key: 'gemini', defaults: GEMINI_DEFAULTS, legacyKeys: GEMINI_LEGACY_KEYS, migrate: migrateGeminiSettings },
      Settings: GeminiSettingsView,
      TurnDetection: { Summary: GeminiTurnDetectionSummary, Controls: GeminiTurnDetectionControls, Help: GeminiTurnDetectionHelp },
      credentials: geminiCredentials,
      check: checkGemini,
      languages: geminiLanguages,
    });
    expect(geminiProvider.units.map((u) => u.id)).toEqual(['whole']);
    expect(whole.build(AUTO_CTX, GEMINI_DEFAULTS, SHARED)).toEqual(buildGemini(AUTO_CTX, GEMINI_DEFAULTS, SHARED));
    expect(whole.describe).toBe(describeGemini);
    expect(geminiProvider).not.toHaveProperty('flagged');
  });

  it('speaks optionally, cuts on silence (parity), offers both turn modes, and needs no session hook', () => {
    expect(whole.capabilities(GEMINI_DEFAULTS).speech).toBe('optional');
    expect(whole.capabilities(GEMINI_DEFAULTS).boundaries).toBe('silence');
    expect(whole.capabilities(GEMINI_DEFAULTS).turns).toEqual(['auto', 'manual']);
    expect(geminiProvider.session).toBeUndefined();
  });

  it('declares a speed limit of 1: fixed speed plays its speech at most as fast as it arrives', () => {
    expect(whole.capabilities(GEMINI_DEFAULTS).speedLimit).toBe(1);
  });

  it('takes typed text on a dialogue model, and none on Live Translate, which ignores it — no model chosen reads as Live Translate', () => {
    expect(whole.capabilities({ ...GEMINI_DEFAULTS, model: DIALOGUE }).textInput).toBe(true);
    expect(whole.capabilities({ ...GEMINI_DEFAULTS, model: TRANSLATE }).textInput).toBe(false);
    expect(whole.capabilities({ ...GEMINI_DEFAULTS, model: '' }).textInput).toBe(false);
  });

  it('a dialogue model does not stream, Live Translate does', () => {
    for (const [model, streams] of [[DIALOGUE, false], [TRANSLATE, true], ['', true]] as const) {
      const caps = whole.capabilities({ ...GEMINI_DEFAULTS, model });
      expect(caps.streams).toBe(streams);
      expect(caps.boundaries).toBe('silence');
    }
  });

  it('a saved model the key does not list: what it streams and is tuned by are those of the model that runs', () => {
    const only = (id: string) => [{ id, label: id }] as unknown as readonly ModelOption[];
    const dialogue = whole.capabilities({ ...GEMINI_DEFAULTS, model: '' }, only(DIALOGUE));
    expect([dialogue.streams, dialogue.latencySettings?.length]).toEqual([false, 2]);
    const translate = whole.capabilities({ ...GEMINI_DEFAULTS, model: DIALOGUE }, only(TRANSLATE));
    expect([translate.streams, translate.latencySettings?.length]).toEqual([true, 0]);
  });

  it('sits after LocalInference (ruling 6)', () => {
    // Bing, an online translator that is no whole session, sits between them.
    expect(PROVIDERS.slice(0, 7).map((p) => p.id)).toEqual(['kizunaai_soniox', 'kizunaai_qwen', 'local_native', 'local_inference', 'bing', 'edge', 'gemini']);
  });

  it("lets the participant speak when its switch is on, voiced in its own voice (ruling 5; the participant voice, 2026-10-12)", () => {
    expect(whole.capabilities(GEMINI_DEFAULTS).participantSpeech).toBe(true);
    const shape = { plan: planOf(geminiProvider), accounts: { [geminiProvider.id]: { settings: undefined, credentials: {} } }, pair: { source: 'en', target: 'ja' }, legs: ['speaker', 'participant'], textOnly: false, participantSpeech: true, turnMode: 'auto' } as unknown as RunShape;
    const participant = contextsFor(shape).participant!;
    expect(participant).toEqual({ direction: { source: 'ja', target: 'en' }, speech: true, turns: 'auto' });
    expect(contextsFor({ ...shape, participantSpeech: false }).participant!.speech).toBe(false);
    // A dialogue model's voice, the participant's default: Live Translate, the default when listed, speaks in the speaker's own (Gemini/AST2 follow-up, ruling 3).
    expect((whole.build(participant, { ...GEMINI_DEFAULTS, model: DIALOGUE }, SHARED) as GeminiConfig).voice).toBe('Puck');
  });

  it('a start whose signal already aborted opens no socket', async () => {
    const opened = vi.fn();
    vi.stubGlobal('WebSocket', opened);
    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(whole.start!(
      { context: AUTO_CTX, config: configFor(DIALOGUE), credentials: KEY, clock: createVirtualClock(0), signal: controller.signal },
      recordEvents().events,
    )).rejects.toBe(reason);
    expect(opened).not.toHaveBeenCalled();
  });

  it("loads an old profile: the global prompt it edited and Electron's max tokens stored as a string, writing nothing back (rulings 4, 10)", async () => {
    stored.set('settings.common.useTemplateMode', false);
    stored.set('settings.common.systemInstructions', 'Translate plainly.');
    stored.set('settings.gemini.maxTokens', '2048');
    await useProviderStore.getState().load(geminiProvider);
    expect(useProviderStore.getState().entries.gemini.settings as GeminiSettings).toMatchObject({ useTemplateMode: false, systemInstructions: 'Translate plainly.', maxTokens: 2048 });
    // Nothing written back (choice 1): not the global copy, and not Gemini's own keys either.
    expect(setSetting.mock.calls.filter(([key]) => String(key).startsWith('settings.common.'))).toEqual([]);
    expect(setSetting).not.toHaveBeenCalled();

    // Once edited in Gemini's own Settings, its own value wins over the global copy. (`load` skips a provider already loaded: start from an empty store.)
    stored.set('settings.gemini.systemInstructions', 'Mine.');
    useProviderStore.setState({ entries: {}, intent: undefined });
    await useProviderStore.getState().load(geminiProvider);
    expect((useProviderStore.getState().entries.gemini.settings as GeminiSettings).systemInstructions).toBe('Mine.');
  });
});
