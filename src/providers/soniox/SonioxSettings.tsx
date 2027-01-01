import type { ComponentType } from 'react';
import { CircleHelp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { VoicePreviewContext } from '../../components/providers/VoicePreviewContext';
import Tooltip from '../../components/Tooltip/Tooltip';
import { TrialLink } from '../../components/Trial/TrialLink';
import { useAnalytics } from '../../lib/analytics';
import type { SettingsProps } from '../../lib/provider/types';
import { regionOptionLabel, useRegionLatencies } from '../../components/Region/regionLatency';
import { requestRegionChange } from '../../lib/region/regionChange';
import { asSonioxRegion, SONIOX_REGION_LABELS, SONIOX_REGIONS } from '../../lib/soniox/regions';
import { SonioxVoiceField, useByokVoiceSource, type VoiceSourceHook } from './SonioxVoiceField';
import { SPEECH_WAIT_MS, sonioxSharedBoth, type SonioxSettings as S } from './settings';
import { ALL_STAGES, SP, TR, TR_TL } from '../../lib/lineup/types';
import { translateSidesOf } from '../../lib/lineup/translateSides';
import { StagePart } from '../../components/providers/stageParts';
import { OnOffSwitch } from '../../components/providers/OnOffSwitch';
import { useLineUpStore } from '../../stores/lineUpStore';

const helpIcon = <CircleHelp className="tooltip-trigger" size={14} style={{ marginLeft: '8px' }} />;

export interface SonioxSettingsFlavour {
  /** The provider this view belongs to: the region change path keys its question and "chose manually" on it. */
  providerId: 'soniox' | 'kizunaai_soniox';
  /** Kizuna Soniox (Plan B): the managed copy — the region tooltip, the split's cost note, the voice library's variant. */
  managed: boolean;
  useVoiceSource: VoiceSourceHook;
}

/**
 * Soniox's own settings (D18), today's `renderSonioxSettings`
 * (`ProviderSpecificSettings.tsx:1721-2019`) recomposed from shared
 * fields: region, the voice library (previewing through the host's route,
 * ruling 6), TTS speed, vocabulary, background, Both mode's
 * shared-session choice and, below it, agent text, which split Both locks
 * off. The endpoint knobs are its `TurnDetection`. A
 * factory, so the managed twin reuses it with its own voice source (choice 12).
 */
export function createSonioxSettingsView({ providerId, managed, useVoiceSource }: SonioxSettingsFlavour): ComponentType<SettingsProps<S>> {
  return function SonioxSettingsView({ settings, update, disabled = false, pair, account, legs, participantSpeaks, faceToFace, preview }: SettingsProps<S>) {
    const { t } = useTranslation();
    const { trackEvent } = useAnalytics();
    const region = asSonioxRegion(settings.region);
    const latencies = useRegionLatencies('soniox', !disabled);
    const inBoth = legs?.length === 2;
    // Transcribing for another service's translation (the stored line-up says so): each direction has a session of
    // its own whatever the setting says, so the shared-session choice is not drawn and Both reads as split.
    const alone = useLineUpStore((st) => st.stored && st.lineUp !== null && st.lineUp.transcription === providerId && st.lineUp.translation !== providerId);
    const sidesDiffer = useLineUpStore((st) => {
      const sides = translateSidesOf(st.stored ? st.lineUp : null);
      return sides.speaker !== sides.participant;
    });
    const shared = !alone && sonioxSharedBoth(faceToFace === true, settings);
    // Split Both asks for no agent text (`startSplit`), so the setting shows off there.
    const splitBoth = inBoth && !shared;
    const agentTextOn = !splitBoth && settings.agentText;
    const agentTextHelp = t('settings.sonioxAgentTextTooltip', 'Tells the recognition service what is about to be read aloud, so it recognizes replies better and leaves the read-aloud out of the transcript if your speakers reach the microphone. When speech plays on this computer, this adds a small charge.');
    // The managed copy states what split costs as the help's last paragraph, not a block of its own.
    const sharedSessionHelp = [
      t('settings.sonioxSharedSessionTooltip', 'Both mode can run on one shared Soniox session or a separate session per direction.\n\nEnabled: a single session translates both sides with automatic speaker separation — lower cost and latency.\n\nDisabled: a separate session per direction — more reliable when both people talk at once, but about twice the cost.\n\nOnly affects Both mode.'),
      ...(managed ? [t('settings.sonioxSharedSessionManagedCost', 'Kizuna AI supports both. Disabled runs two sessions at once — about twice the cost per minute, so your session allowance runs out in about half the time and a higher balance is needed to start.')] : []),
    ].join('\n\n');
    const splitBothReason = t('settings.sonioxAgentTextSplitBoth', 'Off in two-way mode with separate sessions: there it did not keep the read-aloud out of recognition and made it harder to recognize someone talking over it. Your setting is kept.');
    // Only the other side's leg numbers its people, and face-to-face never shows them.
    const labelsPeople = !faceToFace && legs?.includes('participant') === true;
    const sharedName = t('settings.sonioxSharedSession', 'Shared session in Both mode');
    const agentTextName = t('settings.sonioxAgentText', 'Use the read-aloud text to improve recognition');
    // One socket for both sides detects for the other side, who has no key: on there, whatever is stored. Sides that
    // differ in Translate have a socket each (`sidesDiffer` in the config), so the key's side keeps its choice.
    const heldEndpointsLocked = (faceToFace === true || inBoth) && shared && !sidesDiffer;
    const heldEndpointsName = t('settings.sonioxHeldEndpoints', 'Split sentences automatically while the key is held');
    const waitName = t('settings.sonioxSpeechWait', 'Wait before speaking');
    const labelsName = t('settings.sonioxSpeakerLabels', 'Speaker labels');
    return (
      <VoicePreviewContext.Provider value={preview ?? null}>
        {/* Each part names the stages it acts on, for the line-up page's stage cards (mock v19). */}
        <StagePart stages={ALL_STAGES}>
        <div className="settings-section" id="soniox-region-section">
          <h2>
            {t('settings.sonioxRegion', 'Region')}
            <Tooltip
              content={managed
                ? t('settings.sonioxRegionTooltip', 'Soniox runs a separate deployment per region. Your audio is processed in the region you pick. Applies from the next session.')
                : t('settings.sonioxRegionTooltipOwnKey', 'Soniox runs a separate deployment per region, and each one is a separate Soniox project with its own API key. Your audio is processed in the region you pick. Applies from the next session.')}
              position="top"
            >
              {helpIcon}
            </Tooltip>
          </h2>
          <div className="setting-item">
            <select
              id="soniox-region-select"
              className="select-dropdown"
              aria-label={t('settings.sonioxRegion', 'Region')}
              value={region}
              disabled={disabled}
              onChange={(e) => { void requestRegionChange({ providerId, to: e.target.value, origin: 'select', auth: account?.auth, track: (ev) => trackEvent('region_recommendation', ev) }); }}
            >
              {SONIOX_REGIONS.map((r) => <option key={r} value={r}>{regionOptionLabel(t, SONIOX_REGION_LABELS[r], latencies?.[r])}</option>)}
            </select>
          </div>
        </div>

        </StagePart>

        <StagePart stages={SP}>
        <SonioxVoiceField settings={settings} update={update} disabled={disabled} target={pair?.target ?? 'en'} pairSource={pair?.source} participantSpeaks={participantSpeaks} account={account} managed={managed} useVoiceSource={useVoiceSource} />

        <div className="settings-section" id="soniox-speech-wait-section">
          <div className="setting-item">
            <div className="setting-label">
              <span>
                {waitName}
                <Tooltip content={t('settings.sonioxSpeechWaitTooltip', 'The translation arrives a few words at a time. Words that do not yet end a sentence wait up to this long for more before they are read aloud.\n\nShorter: the voice starts sooner but may sound choppier. Longer: smoother, but later.\n\nA finished sentence is read at once. Applies from the next session.')} position="top">{helpIcon}</Tooltip>
                {' '}<TrialLink />
              </span>
              <span className="setting-value">{`${(settings.speechWaitMs / 1000).toFixed(1)} s`}</span>
            </div>
            <input
              aria-label={waitName}
              type="range" min={SPEECH_WAIT_MS.min} max={SPEECH_WAIT_MS.max} step="100"
              value={settings.speechWaitMs}
              onChange={(e) => update({ speechWaitMs: parseInt(e.target.value, 10) })}
              className="slider" disabled={disabled}
            />
          </div>
        </div>

        </StagePart>

        <StagePart stages={TR_TL}>

        {!alone && (
        <div className="settings-section" id="soniox-settings-section">
          <h2>
            {sharedName}
            <Tooltip content={sharedSessionHelp} position="top">{helpIcon}</Tooltip>
          </h2>
          <div className="setting-item">
            {/* On/off as a switch, as on the General page (owner, 2026-12-09). Only Both mode shares a session: outside it
                the choice is shown, inert (the old lock, `ProviderSpecificSettings.tsx:1741`). */}
            <OnOffSwitch label={sharedName} value={shared} onChange={(bothModeSharedSession) => update({ bothModeSharedSession })} disabled={disabled || !inBoth || faceToFace} />
          </div>
          {faceToFace && (
            <div className="setting-item">
              <div className="setting-description">
                {t('settings.sonioxSharedSessionFaceToFace', 'Face-to-face always uses one shared session: both people speak into the same microphone.')}
              </div>
            </div>
          )}
        </div>
        )}

        {/* Agent text (spec 2026-11-05 §4.4), read at Start. Split Both sends none (§4.1): there it shows off and locked, the stored value kept. */}
        </StagePart>

        <StagePart stages={TR}>
        <div className="settings-section" id="soniox-agent-text-section">
          <h2>
            {agentTextName}
            <Tooltip content={[agentTextHelp, ...(splitBoth ? [splitBothReason] : [])].join('\n')} position="top">{helpIcon}</Tooltip>
          </h2>
          <div className="setting-item">
            <OnOffSwitch label={agentTextName} value={agentTextOn} onChange={(agentText) => update({ agentText })} disabled={disabled || splitBoth} title={splitBoth ? splitBothReason : undefined} />
          </div>
        </div>

        {labelsPeople && (
          <div className="settings-section" id="soniox-speaker-labels-section">
            <h2>
              {labelsName}
              <Tooltip content={t('settings.sonioxSpeakerLabelsTooltip', "Numbers the other side's people — Speaker 1, Speaker 2… — once more than one voice is heard.\n\nIt can mistake one person for several. Disabled: no numbers are shown.\n\nApplies from the next session.")} position="top">{helpIcon}</Tooltip>
            </h2>
            <div className="setting-item">
              <OnOffSwitch label={labelsName} value={settings.speakerLabels} onChange={(speakerLabels) => update({ speakerLabels })} disabled={disabled} />
            </div>
          </div>
        )}

        {/* Last of its stage: the endpoint tuning it speaks of is drawn right below. */}
        <div className="settings-section" id="soniox-held-endpoints-section">
          <h2>
            {heldEndpointsName}
            <Tooltip content={t('settings.sonioxHeldEndpointsTooltip', 'For Push-to-Talk and Push-to-Translate.\n\nDisabled: your sentence ends when you release the key, or after 1.2 seconds of quiet, so a short pause does not cut it.\n\nEnabled: a pause also ends the sentence, as in Auto, following the endpoint tuning below. The translation may come sooner, but a sentence can be cut in the middle.\n\nApplies from the next session.')} position="top">{helpIcon}</Tooltip>
          </h2>
          <div className="setting-item">
            <OnOffSwitch label={heldEndpointsName} value={heldEndpointsLocked || settings.endpointsWhileHeld} onChange={(endpointsWhileHeld) => update({ endpointsWhileHeld })} disabled={disabled || heldEndpointsLocked} />
          </div>
          {heldEndpointsLocked && (
            <div className="setting-item">
              <div className="setting-description">
                {t('settings.sonioxHeldEndpointsShared', "With one shared session this is always on: the other side's speech needs it on the same connection. Your setting is kept.")}
              </div>
            </div>
          )}
        </div>
        </StagePart>
      </VoicePreviewContext.Provider>
    );
  };
}

/** An own key's settings. */
export const SonioxSettingsView = createSonioxSettingsView({ providerId: 'soniox', managed: false, useVoiceSource: useByokVoiceSource });
