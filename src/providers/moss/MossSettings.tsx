// MOSS's options, in the line-up's speech card when MOSS speaks: the model, then a voice for each language that is
// read aloud. The voices come from MOSS with the user's key; a sample is MOSS's own recording and costs nothing.
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StagePart } from '../../components/providers/stageParts';
import { useRunPair } from '../../components/providers/useProviderEntry';
import { VoicePreviewContext } from '../../components/providers/VoicePreviewContext';
import { languageNameFor } from '../../components/Settings/engine/languageName';
import VoiceLibrarySection, { type VoiceEntry } from '../../components/Settings/sections/VoiceLibrarySection';
import { SP } from '../../lib/lineup/types';
import type { SettingsProps } from '../../lib/provider/types';
import { previewClip } from '../../lib/tts/clip';
import { getCachedPreview, previewCacheKey, setCachedPreview } from '../../lib/tts/previewCache';
import type { VoiceLibraryCapability } from '../../types/VoiceLibrary';
import { useProviderStore } from '../../stores/providerStore';
import { mossBase } from './languages';
import { DEFAULT_VOICES, MOSS_MODELS, STAND_IN_LANGUAGE, mossVoiceFor, type MossModel, type MossSettings, type MossVoiceChoice } from './settings';
import { useMossVoices } from './useMossVoices';
import { mossSampleUrl } from './wire';

const CAPABILITY: VoiceLibraryCapability = { importModes: [], facetFilter: true };

interface VoiceRowProps {
  label: string;
  /** As voices are kept (`mossBase`). */
  language: string;
  apiKey: string;
  choice: MossVoiceChoice;
  choose(voice: MossVoiceChoice): void;
  disabled: boolean;
}

function VoiceRow({ label, language, apiKey, choice, choose, disabled }: VoiceRowProps) {
  const { t } = useTranslation();
  const { voices, standIn, loading, failed, refresh } = useMossVoices(apiKey, language);
  const entries = useMemo(() => voices.map((v): VoiceEntry => ({
    id: v.id, label: v.name, group: v.own ? 'custom' : 'builtin', removable: false,
    previewable: v.sample !== null && mossSampleUrl(v.sample) !== null, meta: { facets: v.facets },
  })), [voices]);

  const preview = useCallback(async (id: string, signal?: AbortSignal) => {
    const voice = voices.find((v) => v.id === id);
    const url = voice?.sample ? mossSampleUrl(voice.sample) : null;
    if (!voice || url === null) return null;
    const cacheKey = previewCacheKey('moss', id, '', 1);
    const cached = getCachedPreview(cacheKey);
    if (cached) return cached;
    const clip = await previewClip({ url, name: voice.name, scope: 'MOSS' }, signal);
    if (clip) setCachedPreview(cacheKey, clip);
    return clip;
  }, [voices]);

  // Only a voice known to be an English one: the account's own is not, and one the list lacks may be the account's.
  const englishChosen = choice.id === DEFAULT_VOICES[STAND_IN_LANGUAGE].id || voices.some((v) => !v.own && v.id === choice.id);
  const notes = [
    standIn && englishChosen && t('settingsPage.lineup.moss.standIn', 'MOSS has no voices made for this language, so an English voice reads it and the accent may be off.'),
    failed && t('settingsPage.lineup.moss.voicesFailed', 'Some voices could not be loaded. Press the refresh button in the voice list to try again.'),
  ].filter(Boolean).join(' ');

  return (
    <VoiceLibrarySection
      label={label}
      voices={entries}
      selectedId={choice.id}
      // A voice the list does not hold (yet, or any more) stays the choice, by the name it was chosen with.
      noneLabel={choice.name}
      onSelect={(id) => { const voice = voices.find((v) => v.id === id); if (voice) choose({ id, name: voice.name }); }}
      onDelete={async () => undefined}
      onPreview={preview}
      onRefresh={apiKey === '' ? undefined : refresh}
      refreshing={loading}
      capability={CAPABILITY}
      isSessionActive={disabled}
      note={notes || undefined}
    />
  );
}

/** Exported as `MossSettingsView`: `MossSettings` names the settings this component edits (`./settings`). */
export function MossSettingsView({ settings, update, disabled = false, pair: ownPair, legs: givenLegs, participantSpeaks, preview, account }: SettingsProps<MossSettings>) {
  const { t } = useTranslation();
  const storeLegs = useProviderStore((s) => s.legs);
  const storeParticipantSpeech = useProviderStore((s) => s.speech.participantSpeech);
  const legs = givenLegs ?? storeLegs;
  // The session's pair, the transcription provider's: the voices are for the languages that will be spoken.
  const runPair = useRunPair();
  const pair = runPair ?? ownPair;
  const apiKey = (account?.credentials.apiKey ?? '').trim();

  const rows: Array<{ language: string; label: string }> = [];
  const add = (code: string, who: string) => {
    const language = mossBase(code);
    if (language !== null) rows.push({ language, label: t('settingsPage.lineup.edgeVoices.voiceFor', '{{who}} ({{language}})', { who, language: languageNameFor(code) }) });
  };
  if (pair && legs.includes('speaker')) add(pair.target, t('audioPanel.otherHears', 'Translation the other side hears'));
  if (pair && legs.includes('participant') && (participantSpeaks ?? storeParticipantSpeech)) add(pair.source, t('audioPanel.iHear', 'Translation I hear'));

  return (
    <StagePart stages={SP}>
      <VoicePreviewContext.Provider value={preview ?? null}>
        <div className="settings-section" id="voice-settings-section">
          <div className="setting-item">
            <label className="setting-label" htmlFor="moss-model">{t('settings.model', 'Model')}</label>
            <select id="moss-model" className="select-dropdown" value={settings.model} disabled={disabled} onChange={(e) => update({ model: e.target.value as MossModel })}>
              {MOSS_MODELS.map(({ id, name }, i) => (
                <option key={id} value={id}>{i === 0 ? t('settingsPage.lineup.moss.faster', '{{model}} (faster)', { model: name }) : name}</option>
              ))}
            </select>
          </div>
          {rows.map(({ language, label }) => (
            <VoiceRow key={label} label={label} language={language} apiKey={apiKey} choice={mossVoiceFor(settings.voices, language)} disabled={disabled}
              choose={(voice) => update({ voices: { ...settings.voices, [language]: voice } })} />
          ))}
          <div className="setting-description">
            {t('settingsPage.lineup.moss.distance', "MOSS's servers are in China. The farther away you are, the later the voice starts; in Europe and the Americas it may be clearly late.")}
          </div>
        </div>
      </VoicePreviewContext.Provider>
    </StagePart>
  );
}
