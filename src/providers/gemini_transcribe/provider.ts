import { GeminiIcon } from '../../components/Icons/ProviderIcons';
import { TR } from '../../lib/lineup/types';
import { sameStages } from '../../lib/plan/types';
import type { Provider } from '../../lib/provider/types';
import { GEMINI_KEY_STORED_AT } from '../geminiKey';
import { createGeminiTranscribeAdapter } from './adapter';
import { checkGeminiTranscribe } from './check';
import { buildGeminiTranscribe, describeGeminiTranscribe, type GeminiTranscribeConfig } from './config';
import { GeminiTranscribeSettingsView } from './GeminiTranscribeSettings';
import { geminiTranscribeLanguages } from './languages';
import {
  GEMINI_TRANSCRIBE_DEFAULTS, geminiCredentials, migrateGeminiTranscribeSettings,
  type GeminiCredentials, type GeminiTranscribeSettings,
} from './settings';

const adapter = createGeminiTranscribeAdapter();

/**
 * Gemini's live transcription with the user's own key: one unit that transcribes alone, whatever service translates
 * it. It shares Gemini Live's key (one Gemini row in Accounts and keys) and is offered wherever Gemini Live is.
 */
export const geminiTranscribeProvider: Provider<GeminiTranscribeSettings, GeminiCredentials, GeminiTranscribeConfig> & { id: 'gemini_transcribe' } = {
  id: 'gemini_transcribe',
  kind: 'own-key',
  platforms: ['electron', 'extension', 'web'],
  icon: GeminiIcon,
  guideUrl: 'https://sokuji.kizuna.ai/docs/tutorials/gemini-setup',

  settings: { key: 'geminiTranscribe', defaults: GEMINI_TRANSCRIBE_DEFAULTS, migrate: migrateGeminiTranscribeSettings },
  Settings: GeminiTranscribeSettingsView,
  settingsStages: [TR],

  credentials: { ...geminiCredentials, storedAt: GEMINI_KEY_STORED_AT },
  check: checkGeminiTranscribe,
  // The model list reads the key alone.
  checkReads: [],

  languages: geminiTranscribeLanguages,

  units: [{
    id: 'transcription',
    occupies: (_s, want) => (sameStages(TR, want) ? TR : null),
    capabilities: () => ({ speech: 'never', turns: ['auto', 'manual'], boundaries: 'provider', textInput: false, faceToFace: false, participantSpeech: true }),
    build: buildGeminiTranscribe,
    describe: describeGeminiTranscribe,
    start: adapter.start,
  }],
};
