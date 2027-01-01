import { GeminiIcon } from '../../components/Icons/ProviderIcons';
import { GEMINI_KEY_STORED_AT } from '../geminiKey';
import { wholeUnitOf } from '../../lib/plan/wholeUnit';
import type { Provider } from '../../lib/provider/types';
import type { ModelOption } from '../../lib/run/types';
import { createGeminiAdapter } from './adapter';
import { checkGemini } from './check';
import { buildGemini, describeGemini, type GeminiConfig } from './config';
import { GeminiSettingsView, GeminiVoiceSummary } from './GeminiSettings';
import { GeminiTurnDetectionControls, GeminiTurnDetectionHelp, GeminiTurnDetectionSummary } from './GeminiTurnDetection';
import { ALL_STAGES, SP, TL } from '../../lib/lineup/types';
import {
  GEMINI_DEFAULTS,
  GEMINI_LEGACY_KEYS,
  GEMINI_VAD_SILENCE_RANGE,
  geminiCredentials,
  geminiLanguages,
  migrateGeminiSettings,
  effectiveGeminiModel,
  offersTranslate,
  type GeminiCredentials,
  type GeminiSettings,
} from './settings';

const adapter = createGeminiAdapter();

/** Whether the model that would run is Live Translate: a saved one that the key does not list runs as the default. */
const runsTranslate = (s: GeminiSettings, models: readonly ModelOption[]) => offersTranslate({ model: effectiveGeminiModel(s, models) });

/**
 * Google Gemini with the user's own key (Stage 2 Gemini): the Live API's
 * dialogue models and Live Translate, one socket per leg. The old enum's
 * id and slice (controller ruling 2 of the foundation), so a stored
 * selection and settings carry over; its system instructions are its own,
 * read from the old global copy until edited here (ruling 4). Released
 * between LocalInference and Soniox, unflagged (ruling 6). The extension's
 * CSP already lists its origin (survey §3.7.6): no manifest change.
 */
export const geminiProvider: Provider<GeminiSettings, GeminiCredentials, GeminiConfig> & { id: 'gemini' } = {
  id: 'gemini',
  kind: 'own-key',
  platforms: ['electron', 'extension', 'web'],
  icon: GeminiIcon,
  // Today's TUTORIAL_URLS value, as a literal (no import from src/services).
  guideUrl: 'https://sokuji.kizuna.ai/docs/tutorials/gemini-setup',

  settings: { key: 'gemini', defaults: GEMINI_DEFAULTS, legacyKeys: GEMINI_LEGACY_KEYS, migrate: migrateGeminiSettings },
  Settings: GeminiSettingsView,
  // The model on every stage, the instructions and model configuration on translation, the voices on speech (mock v19).
  settingsStages: [ALL_STAGES, TL, SP],
  // The one voice, under each spoken Speech row.
  VoiceSummary: GeminiVoiceSummary,
  // The server's activity-detection knobs: summarized in the Speech section under Auto, drawn on Advanced's Provider tab.
  TurnDetection: { Summary: GeminiTurnDetectionSummary, Controls: GeminiTurnDetectionControls, Help: GeminiTurnDetectionHelp },

  // One Gemini key for Gemini Live and Gemini's text models, kept where it always was (spec 2026-11-22 §2).
  credentials: { ...geminiCredentials, storedAt: GEMINI_KEY_STORED_AT },
  check: checkGemini,
  // The model list reads the key alone.
  checkReads: [],

  languages: geminiLanguages,

  endToEnd: true,
  units: [wholeUnitOf<GeminiSettings, GeminiCredentials, GeminiConfig>({
    speech: 'optional',
    // Fixed speed plays this service's speech at most 1×: its engine takes no speed.
    speedLimit: 1,
    // The dialogue models answer typed text; Live Translate ignores it (the owner's live test, 2026-09-30), so it offers
    // none, the box hidden as on every other continuous interpreter. No model chosen reads as Live Translate, as the offer does.
    textInput: (s) => !offersTranslate(s),
    // Parity with the old offer (pause, not Auto): a dialogue turn ends at turnComplete, Live Translate on our own timers.
    boundaries: () => 'silence',
    // `boundaries` answers alike for every model; only Live Translate really never cuts.
    streams: runsTranslate,
    turns: () => ['auto', 'manual'],
    // Live Translate is sent the same knobs, but ends no turn by them.
    latencySettings: (s, models) => (runsTranslate(s, models) ? [] : [
      {
        key: 'vadSilenceDurationMs', governs: 'cut', faster: 'lower', values: { kind: 'range', ...GEMINI_VAD_SILENCE_RANGE, unit: 'ms' },
        suggest: true, target: 'turn-detection-tuning', labelKey: 'settings.vadSilenceDuration',
      },
      {
        key: 'vadEndSensitivity', governs: 'cut', faster: 'higher', values: { kind: 'choice', slowToFast: ['low', 'high'] },
        suggest: true, target: 'turn-detection-tuning', labelKey: 'settings.endOfSpeechSensitivity',
      },
    ]),

    build: buildGemini,
    describe: describeGemini,
    start: adapter.start,
  })],
};
