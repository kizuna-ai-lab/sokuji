import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerPresentProviders } from '../plan/present';
import { PROVIDERS, presentProviders } from '../../providers/registry';
import { openaiTextProvider } from '../../providers/openai_text/provider';
import { sonioxProvider } from '../../providers/soniox/provider';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnDetectionStore } from '../../stores/turnDetectionStore';
import { TURN_DETECTION_DEFAULTS } from '../turn/turnDetectionSettings';
import { applySetting } from './applySetting';
import type { TunableSetting } from './sharedSettings';

const setting = (key: string, owner: TunableSetting['owner'], value: TunableSetting['value'], more: Partial<TunableSetting> = {}): TunableSetting => ({
  key, owner, value, governs: 'cut', faster: 'lower', values: { kind: 'range', min: 0, max: 1, step: 1, unit: '' }, suggest: true, target: 't', labelKey: 'l', stage: 'speech', ...more,
});
const settingsOf = (id: string) => useProviderStore.getState().entries[id]?.settings as Record<string, unknown>;

const stored = { providers: useProviderStore.getState(), settings: useSettingsStore.getState() };
beforeEach(async () => {
  // The text models are offered on the desktop only.
  registerPresentProviders(() => PROVIDERS);
  await useProviderStore.getState().load(sonioxProvider);
  await useProviderStore.getState().load(openaiTextProvider);
});
afterEach(() => {
  registerPresentProviders(presentProviders);
  useProviderStore.setState(stored.providers, true);
  useSettingsStore.setState(stored.settings, true);
  useTurnDetectionStore.setState({ settings: TURN_DETECTION_DEFAULTS });
});

describe('applySetting writes through the store that owns it, and undoes it', () => {
  it('a provider’s setting', () => {
    const before = settingsOf('soniox');
    const { undo } = applySetting(setting('speechWaitMs', { kind: 'provider', id: 'soniox' }, 400), 300);
    expect(settingsOf('soniox')).toEqual({ ...before, speechWaitMs: 300 });
    undo();
    expect(settingsOf('soniox')).toEqual(before);
  });

  it('a member of one, beside what else it holds', () => {
    const before = settingsOf('openai_text').translationReasoning as object;
    const { undo } = applySetting(setting('translationReasoning', { kind: 'provider', id: 'openai_text' }, 'lowest', { member: 'level' }), 'low');
    expect(settingsOf('openai_text').translationReasoning).toEqual({ ...before, level: 'low' });
    undo();
    expect(settingsOf('openai_text').translationReasoning).toEqual(before);
  });

  it('turn detection, the speed of both modes, and polish', () => {
    useSettingsStore.setState({ autoMaxSpeed: 1.5, fixedSpeed: 1, optimizeSpeechProvider: 'openai_text' });
    const cases = [
      [setting('minSilence', { kind: 'turn-detection' }, 1.4), 0.75, () => useTurnDetectionStore.getState().settings.minSilence],
      [setting('autoMaxSpeed', { kind: 'playback' }, 1.5), 1.8, () => useSettingsStore.getState().autoMaxSpeed],
      [setting('fixedSpeed', { kind: 'playback' }, 1), 1.3, () => useSettingsStore.getState().fixedSpeed],
      [setting('optimizeSpeechProvider', { kind: 'polish' }, 'openai_text'), '', () => useSettingsStore.getState().optimizeSpeechProvider],
    ] as const;
    for (const [s, to, read] of cases) {
      const { undo } = applySetting(s, to);
      expect(read()).toBe(to);
      undo();
      expect(read()).toBe(s.value);
    }
  });

  it('stands while the value is the one it wrote, and not where it wrote nothing new', () => {
    const { stands, undo } = applySetting(setting('speechWaitMs', { kind: 'provider', id: 'soniox' }, 400), 300);
    expect(stands()).toBe(true);
    useProviderStore.getState().updateSettings(sonioxProvider, { speechWaitMs: 700 });
    expect(stands()).toBe(false);
    useProviderStore.getState().updateSettings(sonioxProvider, { speechWaitMs: 300 });
    undo();
    expect(stands()).toBe(false);
    const same = Number(settingsOf('soniox').speechWaitMs);
    expect(applySetting(setting('speechWaitMs', { kind: 'provider', id: 'soniox' }, same), same).stands()).toBe(false);
  });

  it('undo leaves a value the user has changed since', () => {
    const { undo } = applySetting(setting('speechWaitMs', { kind: 'provider', id: 'soniox' }, 400), 300);
    useProviderStore.getState().updateSettings(sonioxProvider, { speechWaitMs: 700 });
    undo();
    expect(settingsOf('soniox').speechWaitMs).toBe(700);
  });

  it('undo restores what was stored, not what the try ran with, and does so once', () => {
    useProviderStore.getState().updateSettings(sonioxProvider, { speechWaitMs: 500 });
    const { undo } = applySetting(setting('speechWaitMs', { kind: 'provider', id: 'soniox' }, 400), 300);
    undo();
    expect(settingsOf('soniox').speechWaitMs).toBe(500);
    useProviderStore.getState().updateSettings(sonioxProvider, { speechWaitMs: 300 });
    undo();
    expect(settingsOf('soniox').speechWaitMs).toBe(300);
  });

  it('a provider that is not loaded: nothing is written', () => {
    const before = useProviderStore.getState().entries;
    const { undo } = applySetting(setting('pauseMs', { kind: 'provider', id: 'qwen_livetranslate' }, 2500), 1500);
    undo();
    expect(useProviderStore.getState().entries).toBe(before);
  });
});
