import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LegName } from '../conversation/types';
import { shapeWith, stubProvider, transcribingPlan } from '../plan/testing';
import { wholePlan } from '../plan/wholeUnit';
import type { LatencySetting, UnitCapabilities } from '../run/types';
import type { RunShape } from '../session/types';
import { TURN_DETECTION_DEFAULTS } from '../turn/turnDetectionSettings';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSmartTurnStore } from '../../stores/smartTurnStore';
import { polishes, settingId, tunableSettings } from './sharedSettings';

const own = (key: string, more: Partial<LatencySetting> = {}): LatencySetting => ({
  key, governs: 'cut', faster: 'lower', values: { kind: 'range', min: 0, max: 10, step: 1, unit: 's' }, suggest: true, target: 't', labelKey: 'l', ...more,
});

/** A run over one service whose unit can do `caps`. */
function shape(caps: Partial<UnitCapabilities> = {}, more: Partial<RunShape> = {}, settings: unknown = { pause: 5, hold: 6, think: { level: 'low' }, gather: 2 }): RunShape {
  const provider = stubProvider('svc', {});
  const [unit] = provider.units;
  const of = unit.capabilities.bind(unit);
  const p = { ...provider, units: [{ ...unit, capabilities: (s: unknown) => ({ ...of(s), ...caps }) }] } as typeof provider;
  return shapeWith(p, {
    settings, pair: { source: 'en', target: 'ja' }, legs: ['speaker', 'participant'], turnMode: 'auto', textOnly: false, participantSpeech: true, keepReplayAudio: false,
    shared: { pauses: { sourceSeconds: 1, translationSeconds: 1 }, segmentation: { mode: 'off', sentencesPerRow: 1 }, reversed: () => false }, auth: {} as never, ...more,
  });
}
const ids = (s: RunShape, side: LegName = 'speaker') => tunableSettings(s, side).map(settingId);
const found = (s: RunShape, id: string) => tunableSettings(s, 'speaker').find((x) => settingId(x) === id);

beforeEach(() => {
  useSettingsStore.setState({ optimizeSpeechProvider: '' });
  useSmartTurnStore.setState({ phase: 'ready' });
});

describe('tunableSettings', () => {
  it('a unit’s own settings with their values, then the shared ones', () => {
    const s = shape({ latencySettings: [own('pause'), own('gather', { governs: 'wait' }), own('think', { governs: 'translate', member: 'level', values: { kind: 'choice', slowToFast: ['high', 'low'] } })] });
    expect(tunableSettings(s, 'speaker').map((x) => [settingId(x), x.value, x.stage, x.owner])).toEqual([
      ['svc.pause', 5, 'transcription', { kind: 'provider', id: 'svc' }],
      ['svc.gather', 2, 'speech', { kind: 'provider', id: 'svc' }],
      ['svc.think', 'low', 'translation', { kind: 'provider', id: 'svc' }],
      ['autoMaxSpeed', 1.5, 'speech', { kind: 'playback' }],
    ]);
  });

  it('under a held key: only the cuts that still work there, and only on the side that holds it', () => {
    const s = shape({ latencySettings: [own('pause'), own('hold', { whileHeld: 'inside' })], appCuts: () => true }, { turnMode: 'push-to-talk' });
    expect(ids(s)).toEqual(['svc.hold', 'autoMaxSpeed']);
    expect(ids(s, 'participant')).toEqual(['svc.pause', 'svc.hold', 'turnDetection.minSilence', 'autoMaxSpeed']);
  });

  it('a unit is told the models its own check listed', () => {
    const models = [{ id: 'm' }] as never;
    useProviderStore.setState({ models: { svc: models } });
    const s = shape();
    const capabilities = vi.spyOn(s.plan.units[0].unit, 'capabilities');
    tunableSettings(s, 'speaker');
    expect(capabilities).toHaveBeenCalledWith(expect.anything(), models);
  });

  it('a side that does not speak: neither the speed nor a voice’s wait', () => {
    const s = shape({ latencySettings: [own('pause'), own('gather', { governs: 'wait' })] }, { textOnly: true, participantSpeech: false });
    expect(ids(s)).toEqual(['svc.pause']);
    expect(ids(s, 'participant')).toEqual(['svc.pause']);
  });

  it('a side that only transcribes: its cuts alone', () => {
    const s = shape({ latencySettings: [own('pause'), own('think', { governs: 'translate', member: 'level' })] });
    const alone = transcribingPlan({ ...s.plan.units[0], stages: ['transcription'] });
    expect(ids({ ...s, legPlans: { speaker: alone, participant: s.plan } })).toEqual(['svc.pause']);
  });

  describe('speed', () => {
    const speed = (caps: Partial<UnitCapabilities>, mode: 'auto' | 'fixed', value = { max: 1.5, fixed: 1 }) => {
      const s = shape(caps);
      return tunableSettings({ ...s, shared: { ...s.shared, speed: { mode, ...value } } }, 'speaker').find((x) => x.governs === 'speed');
    };
    it('the value of the mode in use, up to the unit’s limit', () => {
      expect(speed({}, 'auto')).toMatchObject({ key: 'autoMaxSpeed', value: 1.5, faster: 'higher', values: { min: 1.1, max: 2, step: 0.1 }, labelKey: 'audioPanel.speedMax' });
      expect(speed({}, 'fixed')).toMatchObject({ key: 'fixedSpeed', value: 1, values: { min: 0.5, max: 2 }, labelKey: 'audioPanel.speedFixedValue' });
      expect(speed({ speedLimit: 1.6 }, 'auto')).toMatchObject({ values: { max: 1.6 } });
      expect(speed({ speedLimit: 1.6 }, 'fixed')).toMatchObject({ values: { max: 1.6 } });
    });
    it('none where the sound comes in real time', () => {
      expect(speed({ speedLimit: 1 }, 'auto')).toBeUndefined();
      expect(speed({ speedLimit: 1 }, 'fixed')).toBeUndefined();
    });
  });

  describe('turn detection', () => {
    const with_ = (td: Partial<typeof TURN_DETECTION_DEFAULTS>) => {
      const s = shape({ appCuts: () => true });
      return ids({ ...s, shared: { ...s.shared, turnDetection: { ...TURN_DETECTION_DEFAULTS, ...td } } }).filter((id) => id.startsWith('turnDetection'));
    };
    it('the silence, or in smart mode the check', () => {
      expect(with_({})).toEqual(['turnDetection.minSilence']);
      expect(with_({ endOfTurn: 'smart' })).toEqual(['turnDetection.smartTurnCheckAfter']);
    });
    it('smart without its model, or without room for it, runs as normal', () => {
      expect(with_({ endOfTurn: 'smart', minSilence: 0.25 })).toEqual(['turnDetection.minSilence']);
      useSmartTurnStore.setState({ phase: 'missing' });
      expect(with_({ endOfTurn: 'smart' })).toEqual(['turnDetection.minSilence']);
    });
    it('the check stays 0.2 s under the silence', () => {
      const s = shape({ appCuts: () => true });
      const at = { ...s, shared: { ...s.shared, turnDetection: { ...TURN_DETECTION_DEFAULTS, endOfTurn: 'smart' as const, minSilence: 0.5 } } };
      expect(found(at, 'turnDetection.smartTurnCheckAfter')).toMatchObject({ value: 0.3, values: { min: 0.03, max: 0.3 }, owner: { kind: 'turn-detection' }, stage: 'transcription' });
    });
    it('asked for the direction this side speaks', () => {
      const appCuts = vi.fn((direction: { source: string }) => direction.source === 'en');
      const s = shape({ appCuts }, { lineUpStored: true });
      expect(ids(s)).toContain('turnDetection.minSilence');
      expect(ids(s, 'participant')).not.toContain('turnDetection.minSilence');
      expect(appCuts.mock.calls[1]).toMatchObject([{ source: 'ja', target: 'en' }, { lineUp: s.lineUp }]);
    });
    it('none where the service cuts', () => {
      expect(ids(shape())).toEqual(['autoMaxSpeed']);
    });
  });

  describe('polish', () => {
    const polished = (more: Partial<RunShape> = {}) => {
      const s = shape({}, { optimizeSpeech: true, optimizeModel: {} as never, ...more });
      const [unit] = wholePlan(stubProvider('svc')).units;
      const text = { ...unit, stages: ['transcription', 'translation'] as const };
      const voice = { ...wholePlan(stubProvider('voice')).units[0], stages: ['speech'] as const };
      return { ...s, accounts: { ...s.accounts, voice: { settings: {}, credentials: {} } }, plan: { units: [text, voice], byStage: { transcription: text, translation: text, speech: voice } } } as RunShape;
    };
    it('off is its one faster place, for my side only', () => {
      useSettingsStore.setState({ optimizeSpeechProvider: 'some_model' });
      expect(found(polished(), 'optimizeSpeechProvider')).toMatchObject({
        key: 'optimizeSpeechProvider', governs: 'polish', value: 'some_model', values: { kind: 'choice', slowToFast: ['some_model', ''] }, owner: { kind: 'polish' }, stage: 'translation', suggest: true,
      });
      expect(ids(polished())).toContain('optimizeSpeechProvider');
      expect(ids(polished(), 'participant')).not.toContain('optimizeSpeechProvider');
    });
    it('not while nothing is polished', () => {
      expect(polishes(polished(), 'speaker')).toBe(true);
      expect(polishes(polished({ optimizeModel: undefined }), 'speaker')).toBe(false);
      expect(polishes(polished({ optimizeSpeech: false }), 'speaker')).toBe(false);
      // One unit does it all: no text passes between two.
      expect(polishes(shape({}, { optimizeSpeech: true, optimizeModel: {} as never }), 'speaker')).toBe(false);
    });
  });
});
