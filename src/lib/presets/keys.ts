/**
 * What a session preset holds: the settings of the two pages "Session and audio" (the line-up page) and "Word list
 * and background", and which saved key each service uses (its name in the vault, never the key), with the settings that
 * go with that key. Each key carries the value the app uses when nothing is stored, read the way
 * its store reads it, so a preset can say "this key was never set" without a null that means something else.
 *
 * `classified.test.ts` scans the code for storage keys and fails on one that is neither held here nor excluded
 * below, so a control added to either page cannot silently stay out of presets.
 */
import { OUTLET_NAMES } from '../audio/outlets';
import { keyRef, placeOf } from '../keys/types';
import type { AnyProvider } from '../provider/types';
import { DEFAULT_PUSH_KEY } from '../turn/pushKey';
import { LEGACY_TURN_DETECTION_FIELDS, TURN_DETECTION_DEFAULTS, TURN_DETECTION_PREFIX } from '../turn/turnDetectionSettings';
import { BACKGROUND_KEY, WORDS_KEY } from '../words/list';
import { PROVIDERS } from '../../providers/registry';
import { AUDIO_SETTING_DEFAULTS, outletKey, STORAGE_KEYS } from '../../stores/audioStore';
import { LINEUP_KEY, PROVIDER_KEY } from '../../stores/lineUpStore';
import { PAIR_KEYS } from '../../stores/providerStore';
import { PARTICIPANT_SPEECH } from '../../stores/routingStore';
import { defaultCommonSettings } from '../../stores/settingsStore';
import { PUSH_KEY, TURN_MODE_KEY } from '../../stores/turnModeStore';

export interface PresetKey {
  key: string;
  /**
   * The value the app uses when nothing is stored. A string key has a string fallback, so Electron's `getSetting` returns it raw.
   * Undefined: a preset made while nothing is stored does not hold the key.
   */
  fallback: unknown;
  /** Set on provider keys: the value is read through the provider's own `migrate`. */
  owner?: { provider: AnyProvider; field: string };
  /**
   * Set where a preset made before the setting existed must not keep the one in effect: a switch to it applies `fallback`.
   * For what sends the words to one more service, which such a preset never asked for.
   */
  offWhenAbsent?: true;
}

/** Provider fields drawn on other pages (Engines, Accounts), by provider id: not in a preset. */
export const OTHER_PAGE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  local_native: ['asrDevice', 'translationDevice', 'ttsDevice', 'ttsVoice', 'liveText', 'removeFillers'],
};

const c = defaultCommonSettings;
const a = AUDIO_SETTING_DEFAULTS;

function fixedKeys(): PresetKey[] {
  const keys: PresetKey[] = [
    { key: STORAGE_KEYS.MODE, fallback: a.mode },
    { key: STORAGE_KEYS.OTHER_SIDE, fallback: a.otherSide },
    { key: PAIR_KEYS.source, fallback: '' },
    { key: PAIR_KEYS.target, fallback: '' },
    // Both readers take '' as nothing stored: the settings store falls to OpenAI, the line-up store works nothing out.
    { key: LINEUP_KEY, fallback: null },
    { key: PROVIDER_KEY, fallback: '' },
    { key: 'settings.common.textOnly', fallback: c.textOnly },
    { key: 'settings.common.reviewSpeech', fallback: c.reviewSpeech },
    { key: 'settings.common.optimizeSpeechProvider', fallback: c.optimizeSpeechProvider, offWhenAbsent: true },
    { key: 'settings.common.optimizeSpeechPrompt', fallback: c.optimizeSpeechPrompt },
    { key: PARTICIPANT_SPEECH, fallback: null },
    { key: TURN_MODE_KEY, fallback: 'auto' },
    { key: PUSH_KEY, fallback: DEFAULT_PUSH_KEY },
  ];
  for (const field of Object.keys(LEGACY_TURN_DETECTION_FIELDS) as (keyof typeof TURN_DETECTION_DEFAULTS)[])
    keys.push({ key: `${TURN_DETECTION_PREFIX}.${field}`, fallback: TURN_DETECTION_DEFAULTS[field] });
  keys.push(
    { key: 'settings.notes.live', fallback: c.liveNotes },
    { key: 'settings.notes.afterSession', fallback: c.notesAfterSession },
    { key: STORAGE_KEYS.SELECTED_INPUT_DEVICE_ID, fallback: '' },
    { key: STORAGE_KEYS.SELECTED_MONITOR_DEVICE_ID, fallback: '' },
    { key: STORAGE_KEYS.SELECTED_PARTICIPANT_APP_KEY, fallback: '' },
  );
  for (const name of OUTLET_NAMES) {
    // `setOutletDevice` writes null for the default device.
    keys.push({ key: outletKey(name, 'device'), fallback: null }, { key: outletKey(name, 'channel'), fallback: 'auto' });
  }
  keys.push(
    { key: STORAGE_KEYS.IS_MIC_MUTED, fallback: a.isMicMuted },
    { key: STORAGE_KEYS.IS_PARTICIPANT_MUTED, fallback: a.isParticipantMuted },
    { key: STORAGE_KEYS.IS_MONITOR_MUTED, fallback: a.isMonitorMuted },
    { key: STORAGE_KEYS.NOISE_SUPPRESSION_MODE, fallback: a.noiseSuppressionMode },
    { key: STORAGE_KEYS.ECHO_CANCELLATION_MODE, fallback: a.echoCancellationMode },
    { key: STORAGE_KEYS.IS_REAL_VOICE_PASSTHROUGH_ENABLED, fallback: a.isRealVoicePassthroughEnabled },
    { key: STORAGE_KEYS.REAL_VOICE_PASSTHROUGH_VOLUME, fallback: a.realVoicePassthroughVolume },
    // On the line-up page's transcription card.
    { key: STORAGE_KEYS.WEBGPU_HALLUCINATION_FILTER, fallback: a.webgpuHallucinationFilter },
    { key: 'settings.common.playbackSpeedMode', fallback: c.playbackSpeedMode },
    { key: 'settings.common.autoMaxSpeed', fallback: c.autoMaxSpeed },
    { key: 'settings.common.fixedSpeed', fallback: c.fixedSpeed },
    { key: 'settings.common.keepReplayAudio', fallback: c.keepReplayAudio },
    { key: WORDS_KEY, fallback: null },
    { key: BACKGROUND_KEY, fallback: '' },
  );
  return keys;
}

function providerKeys(providers: readonly AnyProvider[]): PresetKey[] {
  const keys: PresetKey[] = [];
  for (const p of providers) {
    // Which of its saved keys is in use: chosen on Accounts, for this preset.
    if (p.credentials.keys.length > 0) keys.push({ key: keyRef(placeOf(p)), fallback: undefined });
    const defaults = p.settings.defaults as Record<string, unknown>;
    for (const field of Object.keys(defaults)) {
      if (OTHER_PAGE_FIELDS[p.id]?.includes(field) || p.credentials.keys.includes(field)) continue;
      keys.push({ key: `settings.${p.settings.key}.${field}`, fallback: defaults[field], owner: { provider: p, field } });
    }
  }
  return keys;
}

let memo: readonly PresetKey[] | undefined;

/** Every key a preset holds, in a stable order. A key two providers share is listed once, for the first. */
export function presetKeys(providers?: readonly AnyProvider[]): readonly PresetKey[] {
  if (!providers && memo) return memo;
  const seen = new Set<string>();
  const keys = [...fixedKeys(), ...providerKeys(providers ?? PROVIDERS)].filter((k) => !seen.has(k.key) && !!seen.add(k.key));
  if (!providers) memo = keys;
  return keys;
}

export function isPresetKey(key: string): boolean {
  return presetKeys().some((k) => k.key === key);
}

/** Storage keys on neither page, one group per reason. The classification test fails on a key named in `src` that is in none of these or in the preset. */
export const PRESET_EXCLUDED_KEYS: ReadonlySet<string> = new Set<string>([
  // One-time flags: what the user has been shown, not a setting.
  'audio.bothPopoverSeen',
  'audio.participantTapAudioSeen',
  'settings.notes.explained',
  'settings.notes.liveExplained',
  // Legacy keys: read once to migrate to the keys above, then cleared.
  'audio.isNoiseSuppressEnabled',
  'audio.isInputDeviceOn',
  'audio.isMonitorDeviceOn',
  'audio.isSystemAudioCaptureEnabled',
  // Development: a routing switch that only a development build shows.
  'settings.routing.meeting',
  // This device only: a cache of what the service holds for this device.
  'soniox.voiceOnlyLease',
  // The presets themselves.
  'settings.sessionPresets',
  // Not a setting: the newest notes prompts the backend published, kept for the next launch.
  'settings.notes.prompts',
  // Not a storage key: the name `SettingsService` dedupes its read warnings under.
  'settings.get',
  // General and Display pages.
  'settings.common.uiLanguage',
  'settings.common.uiMode',
  'settings.common.theme',
  'settings.common.diagnosticLogs',
  'settings.common.shareUsageData',
  'settings.common.autoSaveOnStop',
  'settings.common.segmentationMode',
  'settings.common.sentenceSegmentationChunkSentences',
  'settings.common.segmentationSourcePause',
  'settings.common.segmentationTranslationPause',
  'settings.common.speakerDisplayMode',
  'settings.common.participantDisplayMode',
]);

/** Whole stores of other pages, by key prefix. */
export const PRESET_EXCLUDED_PREFIXES: readonly string[] = [
  'settings.common.subtitle.', // subtitle window
  'settings.common.conversationDisplay.', // conversation display
  'settings.common.focusView.', // focus view
  'settings.common.newItemHighlight', // new-item highlight
  'settings.setup', // setup wizard
  'settings.tour', // guided tour
  'prompts.', // feature prompts
  'audio.vbCable', // VB-Cable intro
];
