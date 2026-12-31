/**
 * MOSS (MOSI's speech synthesis) as a provider of its own: with the user's own key, straight from this computer to
 * MOSS. Its one unit speaks what another provider's unit translated; it never runs a session whole.
 */
import { MossIcon } from '../../components/Icons/ProviderIcons';
import { SP } from '../../lib/lineup/types';
import type { CredentialsMissing, Provider } from '../../lib/provider/types';
import { checkMoss } from './check';
import { mossWire } from './languages';
import { MossSettingsView } from './MossSettings';
import { MossVoiceSummary } from './MossVoiceSummary';
import { migrateMossSettings, MOSS_DEFAULTS, type MossCredentials, type MossSettings } from './settings';
import type { MossSpeechConfig } from './speech';
import { mossSpeechUnit } from './unit';
import { MOSS_SITES } from './wire';

const options = mossWire.codes.map((value) => ({ value }));

export const mossProvider: Provider<MossSettings, MossCredentials, MossSpeechConfig> & { id: 'moss' } = {
  id: 'moss',
  kind: 'own-key',
  platforms: ['electron', 'extension'],
  icon: MossIcon,
  sites: MOSS_SITES,

  settings: { key: 'moss', defaults: MOSS_DEFAULTS, migrate: migrateMossSettings },
  Settings: MossSettingsView,
  settingsStages: [SP],
  VoiceSummary: MossVoiceSummary,

  credentials: {
    keys: ['apiKey'],
    fields: () => [{ key: 'apiKey', labelKey: 'setup.credentials.apiKey', secret: true, placeholderKey: 'simpleSettings.apiKeyPlaceholder' }],
    read: (values): MossCredentials | CredentialsMissing => {
      // Trimmed: a pasted trailing newline is no valid token.
      const apiKey = (values.apiKey ?? '').trim();
      return apiKey ? { apiKey } : { missing: 'Enter your MOSS API key.' };
    },
  },
  check: checkMoss,
  // The key alone: another voice or model is not another answer.
  checkReads: [],

  languages: {
    sources: () => options,
    targets: (source) => options.filter((o) => o.value !== source),
    wire: mossWire,
  },

  units: [mossSpeechUnit],
};
