import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../../providers/registry';
import { keyRef, placeOf } from '../keys/types';
import type { AnyProvider } from '../provider/types';
import { TURN_DETECTION_DEFAULTS } from '../turn/turnDetectionSettings';
import { isPresetKey, presetKeys } from './keys';

describe('presetKeys', () => {
  it("holds the fixed keys of spec §4 with the stores' defaults", () => {
    const byKey = new Map(presetKeys().map((k) => [k.key, k.fallback]));
    expect(byKey.get('audio.mode')).toBe('speaker');
    expect(byKey.get('audio.isMonitorMuted')).toBe(true);
    expect(byKey.get('audio.realVoicePassthroughVolume')).toBe(0.2);
    expect(byKey.get('audio.outlet.them.device')).toBeNull();
    expect(byKey.get('audio.outlet.them.channel')).toBe('auto');
    expect(byKey.get('settings.common.provider')).toBe('');
    expect(byKey.get('settings.lineup')).toBeNull();
    expect(byKey.get('settings.common.turnMode')).toBe('auto');
    expect(byKey.get('settings.common.pushKey')).toBe('Space');
    expect(byKey.get('settings.turnDetection.threshold')).toBe(TURN_DETECTION_DEFAULTS.threshold);
    expect(byKey.has('settings.words')).toBe(true);
    expect(byKey.get('settings.sessionBackground')).toBe('');
    expect(byKey.has('audio.webgpuHallucinationFilter')).toBe(true);
  });

  it('never holds a null fallback where the store keeps its memory on null', () => {
    for (const key of ['audio.isRealVoicePassthroughEnabled', 'audio.realVoicePassthroughVolume', 'audio.noiseSuppressionMode', 'audio.otherSide', 'audio.mode'])
      expect(presetKeys().find((k) => k.key === key)?.fallback).not.toBeNull();
  });

  it('gives every string-valued key a string fallback', () => {
    for (const key of ['audio.selectedInputDeviceId', 'audio.selectedMonitorDeviceId', 'audio.selectedParticipantAppKey', 'settings.common.sourceLanguage', 'settings.common.targetLanguage', 'settings.common.pushKey', 'settings.common.turnMode', 'audio.mode', 'audio.otherSide', 'settings.common.provider'])
      expect(typeof presetKeys().find((k) => k.key === key)?.fallback).toBe('string');
    expect(presetKeys().find((k) => k.key === 'audio.outlet.me.device')?.fallback).toBeNull();
  });

  it('marks every provider key with its provider and field, and no fixed key', () => {
    const keys = presetKeys();
    for (const k of keys) {
      if (k.key.startsWith('settings.') && k.owner) {
        expect(k.key).toBe(`settings.${k.owner.provider.settings.key}.${k.owner.field}`);
        expect(k.fallback).toEqual((k.owner.provider.settings.defaults as Record<string, unknown>)[k.owner.field]);
      }
    }
    const refs = PROVIDERS.map((p) => keyRef(placeOf(p)));
    expect(keys.filter((k) => !k.owner && !refs.includes(k.key)).every((k) => !PROVIDERS.some((p) => k.key.startsWith(`settings.${p.settings.key}.`)))).toBe(true);
    expect(keys.some((k) => k.owner)).toBe(true);
  });

  it('holds provider fields from the registry, without credentials or other pages', () => {
    expect(isPresetKey('settings.kizunaSoniox.region')).toBe(true);
    // The saved key in use, by name, and what goes with it.
    expect(isPresetKey('settings.soniox.keyId')).toBe(true);
    expect(isPresetKey('settings.soniox.region')).toBe(true);
    expect(isPresetKey('settings.palabraai.authMode')).toBe(true);
    expect(isPresetKey('settings.volcengineAST2.authMode')).toBe(true);
    expect(isPresetKey('settings.localInference.selections')).toBe(true);
    expect(isPresetKey('settings.openaiText.notesModel')).toBe(true);
    expect(isPresetKey('settings.soniox.apiKey')).toBe(false);
    expect(isPresetKey('settings.compatibleText.baseUrl')).toBe(false);
    expect(isPresetKey('settings.localNative.asrDevice')).toBe(false);
    expect(isPresetKey('settings.localNative.systemPrompt')).toBe(true);
  });

  it("only polishing's service is turned off by a preset that does not hold it", () => {
    expect(presetKeys().filter((k) => k.offWhenAbsent).map((k) => k.key)).toEqual(['settings.common.optimizeSpeechProvider']);
  });

  it('covers a provider added later without touching this module', () => {
    const extra = { ...PROVIDERS[0], id: 'later', settings: { ...PROVIDERS[0].settings, key: 'later', defaults: { speed: 1 } }, credentials: { keys: ['apiKey'] } } as unknown as AnyProvider;
    expect(presetKeys([...PROVIDERS, extra]).some((k) => k.key === 'settings.later.speed' && k.fallback === 1)).toBe(true);
  });

  it('lists a shared provider key once, the first provider winning', () => {
    const mk = (id: string, fallback: number) => ({ ...PROVIDERS[0], id, settings: { ...PROVIDERS[0].settings, key: 'shared', defaults: { speed: fallback } }, credentials: { keys: [] } }) as unknown as AnyProvider;
    const a = mk('a', 1);
    const keys = presetKeys([a, mk('b', 2)]).filter((k) => k.key === 'settings.shared.speed');
    expect(keys).toHaveLength(1);
    expect(keys[0].fallback).toBe(1);
    expect(keys[0].owner?.provider).toBe(a);
  });

  it('lists no key twice', () => {
    const names = presetKeys().map((k) => k.key);
    expect(new Set(names).size).toBe(names.length);
  });

  it('memoizes the default list', () => {
    expect(presetKeys()).toBe(presetKeys());
  });

  it('excludes one-time flags, the dev routing switch and the presets themselves', () => {
    for (const key of ['audio.bothPopoverSeen', 'audio.participantTapAudioSeen', 'settings.notes.explained', 'settings.notes.liveExplained', 'settings.routing.meeting', 'settings.sessionPresets', 'audio.isInputDeviceOn'])
      expect(isPresetKey(key)).toBe(false);
  });
});
