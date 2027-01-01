import { KizunaAIIcon } from '../../components/Icons/ProviderIcons';
import { SP, TL, TR } from '../../lib/lineup/types';
import { wholeUnitOf } from '../../lib/plan/wholeUnit';
import type { Provider } from '../../lib/provider/types';
import { createLocalNativeAdapter, type LocalNativeCredentials } from './adapter';
import { checkLocalNative } from './check';
import { admitLocalNative, buildLocalNative, describeLocalNative, type LocalNativeConfig } from './config';
import { LocalNativeEngine } from './LocalNativeEngine';
import { LocalNativeSettingsView } from './LocalNativeSettings';
import { LocalNativeTurnDetectionControls, LocalNativeTurnDetectionHelp, LocalNativeTurnDetectionSummary } from './LocalNativeTurnDetection';
import { LOCAL_NATIVE_DEFAULTS, localNativeLanguages, migrateLocalNativeSettings, type LocalNativeSettings } from './settings';
import { admitNativeSpeech, areNativeSpeechConfigs, nativeSpeechUnit } from './speechUnit';
import { admitNativeTranscription, areNativeTranscriptionConfigs, nativeTranscriptionUnit } from './transcriptionUnit';
import { admitNativeTranslation, areNativeTranslationConfigs, nativeTranslationUnit } from './translationUnit';

const adapter = createLocalNativeAdapter();

/**
 * Local Native's definition: LocalInference's sibling on the engine the Electron app runs, offered like any other provider
 * (it was flagged while it was tested; the owner opened it, 2026-11-27).
 * A line-up all on it runs its whole session; any other stage of it combines with another provider's (#578 ruling 17).
 */
export const localNativeProvider: Provider<LocalNativeSettings, LocalNativeCredentials, LocalNativeConfig> & { id: 'local_native' } = {
  id: 'local_native',
  kind: 'local',
  platforms: ['electron'],
  icon: KizunaAIIcon,
  guideUrl: 'https://sokuji.kizuna.ai/docs/tutorials/local-native-setup',

  settings: { key: 'localNative', defaults: LOCAL_NATIVE_DEFAULTS, migrate: migrateLocalNativeSettings },
  Settings: LocalNativeSettingsView,
  // The engine's three slots and the translation prompt; the VAD is its turn detection.
  settingsStages: [TR, TL, SP],
  Engine: LocalNativeEngine,
  TurnDetection: { Summary: LocalNativeTurnDetectionSummary, Controls: LocalNativeTurnDetectionControls, Help: LocalNativeTurnDetectionHelp },

  credentials: { keys: [], fields: () => [], read: () => ({}) },
  check: (_k, s, ctx) => checkLocalNative(s, ctx),
  // Its models are per direction and its gate reads the audio mode: a pick or a mode switch is a new answer.
  checkReadsDirection: true,
  // Its check reads this device's native facts: a download, a delete or the engine's lifecycle can change its answer.
  watchReadiness: (onChange, _local, native) => native.watch(onChange),
  languages: localNativeLanguages,

  units: [
    wholeUnitOf<LocalNativeSettings, LocalNativeCredentials, LocalNativeConfig>({
      speech: 'optional',
      textInput: () => true,
      boundaries: () => 'provider',
      turns: () => ['auto', 'manual'],
      // Whatever model the engine runs, the app's detector feeds it.
      appCuts: () => true,
      build: buildLocalNative,
      describe: describeLocalNative,
      start: adapter.start,
    }),
    nativeTranscriptionUnit,
    nativeTranslationUnit,
    nativeSpeechUnit,
  ],

  // Each unit admits one or both legs, told by its configs' shape; nothing shared is read (#578 rulings 4, 25).
  session: {
    admit: (configs) => {
      if (areNativeSpeechConfigs(configs)) return admitNativeSpeech(configs);
      if (areNativeTranslationConfigs(configs)) return admitNativeTranslation(configs);
      if (areNativeTranscriptionConfigs(configs)) return admitNativeTranscription(configs);
      return admitLocalNative(configs);
    },
  },
};
