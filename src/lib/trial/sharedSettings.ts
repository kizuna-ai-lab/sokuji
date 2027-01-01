/**
 * The settings in effect that change the delay of one side of a run, with their values: each unit's own, as its
 * capabilities list them, then those no service owns (turn detection, the speed of playback, polish), listed here once.
 */
import { FIXED_SPEED_RANGE, MAX_SPEED_RANGE, SPEED_DEFAULTS } from '../audio/speed/setting';
import type { LegName } from '../conversation/types';
import type { RunStage } from '../lineup/types';
import { accountOf, capabilitiesOf, legTranslates, planForLeg, unitFor } from '../plan/read';
import type { LatencyGoverns, LatencySetting } from '../run/types';
import { legSpeaks } from '../session/shape';
import type { RunShape } from '../session/types';
import { optimizesOn } from '../textModel/optimizeScope';
import { effectiveCheckAfter } from '../turn/smartTurn';
import { TURN_DETECTION_DEFAULTS, TURN_DETECTION_RANGES } from '../turn/turnDetectionSettings';
import { localModels } from '../../stores/localModels';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSmartTurnStore } from '../../stores/smartTurnStore';

export interface TunableSetting extends LatencySetting {
  /** Who stores it. */
  owner: { kind: 'provider'; id: string } | { kind: 'turn-detection' } | { kind: 'playback' } | { kind: 'polish' };
  value: string | number | boolean;
  stage: RunStage;
}

/** The stage whose unit a setting of each kind acts in. */
const STAGE: Readonly<Record<LatencyGoverns, RunStage>> = { cut: 'transcription', wait: 'speech', speed: 'speech', translate: 'translation', polish: 'translation' };

/** What a try records a setting's value under. */
export function settingId({ owner, key }: Pick<TunableSetting, 'owner' | 'key'>): string {
  if (owner.kind === 'provider') return `${owner.id}.${key}`;
  return owner.kind === 'turn-detection' ? `turnDetection.${key}` : key;
}

/** Whether this side's translation is polished: the conditions of the run's own optimizer, which takes the user's side only. */
export function polishes(shape: RunShape, side: LegName): boolean {
  return side === 'speaker' && legTranslates(shape, side) && shape.optimizeSpeech === true && shape.optimizeModel !== undefined && optimizesOn(planForLeg(shape, side));
}

/** The value as it is stored: of a setting stored as an object, its member. */
export function valueIn(settings: unknown, { key, member }: Pick<LatencySetting, 'key' | 'member'>): TunableSetting['value'] | undefined {
  const stored = (settings as Record<string, unknown> | undefined)?.[key];
  const value = member === undefined ? stored : (stored as Record<string, unknown> | undefined)?.[member];
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
}

export function tunableSettings(shape: RunShape, side: LegName): readonly TunableSetting[] {
  const plan = planForLeg(shape, side);
  const translates = legTranslates(shape, side);
  const voice = capabilitiesOf(shape, 'speech', side);
  const speaks = translates && legSpeaks(voice, side, shape);
  const held = side === 'speaker' && shape.turnMode !== 'auto';
  const inEffect = ({ governs, whileHeld }: LatencySetting): boolean => {
    if (governs === 'cut') return !held || whileHeld !== undefined;
    return STAGE[governs] === 'speech' ? speaks : translates;
  };

  // What the run's own check listed, as its builders are told.
  const { models } = useProviderStore.getState();
  const out: TunableSetting[] = [];
  for (const { provider, unit, stages } of plan.units) {
    const own = accountOf(shape, provider).settings;
    for (const setting of unit.capabilities(own, models[provider.id] ?? []).latencySettings ?? []) {
      const stage = STAGE[setting.governs];
      const value = valueIn(own, setting);
      if (value !== undefined && stages.includes(stage) && inEffect(setting)) out.push({ ...setting, owner: { kind: 'provider', id: provider.id }, value, stage });
    }
  }
  for (const setting of [turnDetection(shape, side), speaks ? speedOf(shape, voice.speedLimit) : null, polishes(shape, side) ? polish() : null]) {
    if (setting && inEffect(setting)) out.push(setting);
  }
  return out;
}

/** What ends a turn where this device recognises the speech and the model leaves that to the app. */
function turnDetection(shape: RunShape, side: LegName): TunableSetting | null {
  const { provider, unit } = unitFor(planForLeg(shape, side), 'transcription');
  const { source, target } = shape.pair;
  const direction = side === 'speaker' ? { source, target } : { source: target, target: source };
  const cuts = unit.capabilities(accountOf(shape, provider).settings).appCuts?.(direction, { ...(shape.lineUpStored ? { lineUp: shape.lineUp } : {}), localModels });
  if (!cuts) return null;
  const td = shape.shared.turnDetection ?? TURN_DETECTION_DEFAULTS;
  const common = { governs: 'cut', faster: 'lower', suggest: true, target: 'turn-detection-tuning', owner: { kind: 'turn-detection' }, stage: 'transcription' } as const;
  // Smart without its model, or with no room under the silence, runs as normal: then the silence decides.
  const phase = useSmartTurnStore.getState().phase;
  const checkAfter = td.endOfTurn === 'smart' && (phase === 'ready' || phase === 'unknown') ? effectiveCheckAfter(td.smartTurnCheckAfter, td.minSilence) : null;
  if (checkAfter !== null) {
    const range = TURN_DETECTION_RANGES.smartTurnCheckAfter;
    const max = effectiveCheckAfter(range.max, td.minSilence) ?? range.max;
    return { ...common, key: 'smartTurnCheckAfter', value: td.smartTurnCheckAfter, values: { kind: 'range', ...range, max, unit: 's' }, labelKey: 'settings.smartTurnCheckAfter' };
  }
  return { ...common, key: 'minSilence', value: td.minSilence, values: { kind: 'range', ...TURN_DETECTION_RANGES.minSilence, unit: 's' }, labelKey: 'settings.vadMinSilenceDuration' };
}

/** The speed of the mode in use, no faster than the sound comes; null where it comes in real time, and there is nothing to play faster. */
function speedOf(shape: RunShape, limit: number | undefined): TunableSetting | null {
  const speed = shape.shared.speed ?? SPEED_DEFAULTS;
  const auto = speed.mode === 'auto';
  const range = auto ? MAX_SPEED_RANGE : FIXED_SPEED_RANGE;
  const max = Math.min(range.max, limit ?? range.max);
  if (limit === 1 || max <= range.min) return null;
  return {
    key: auto ? 'autoMaxSpeed' : 'fixedSpeed', value: auto ? speed.max : speed.fixed, governs: 'speed', faster: 'higher',
    values: { kind: 'range', ...range, max, unit: 'x' }, suggest: true, target: 'speech-speed',
    labelKey: auto ? 'audioPanel.speedMax' : 'audioPanel.speedFixedValue', owner: { kind: 'playback' }, stage: 'speech',
  };
}

/** Polish has one faster place: off. Which text model is faster, nothing here can say. */
function polish(): TunableSetting | null {
  const value = useSettingsStore.getState().optimizeSpeechProvider;
  if (value === '') return null;
  return {
    key: 'optimizeSpeechProvider', value, governs: 'polish', faster: 'lower', values: { kind: 'choice', slowToFast: [value, ''] },
    suggest: true, target: 'lineup-optimize', labelKey: 'settingsPage.lineup.stages.optimize', owner: { kind: 'polish' }, stage: 'translation',
  };
}
