// src/components/Settings/sections/SpeechOutputSection.tsx
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Info, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import SettingRow from '../shared/SettingRow';
import './LocalSettingsControls.scss';
import { useFilteredDevices } from '../shared/hooks';
import { ownProps, useProviderEntry, useRunPair, useStageProvider } from '../../providers/useProviderEntry';
import { openLocalVoices } from '../../providers/openTtsSlot';
import { getAppAudio } from '../../../lib/audio/appAudio';
import type { OutletName } from '../../../lib/audio/outlets';
import { virtualMicrophoneName } from '../../../lib/audio/virtualSpeaker';
import type { LegName } from '../../../lib/conversation/types';
import { describeCause, reportError } from '../../../lib/diagnostics/report';
import { useAnalytics } from '../../../lib/analytics';
import { usePlan, useStageUnit } from '../../../lib/plan/fromStores';
import { useAudioContext } from '../../../stores/audioStore';
import { providerNameKey } from '../../../providers/nameKey';
import { FIXED_SPEED_RANGE, MAX_SPEED_RANGE, RATE_EPSILON } from '../../../lib/audio/speed/setting';
import { edgeProvider } from '../../../providers/edge/provider';
import { presentProviders } from '../../../providers/registry';
import useSettingsStore, { useKeepReplayAudio, useNavigateToSettings, useOptimizeSpeech, useOptimizeSpeechPrompt, usePlaybackSpeed, useSetAutoMaxSpeed, useSetFixedSpeed, useSetKeepReplayAudio, useSetOptimizeSpeech, useSetOptimizeSpeechPrompt, useSetPlaybackSpeedMode } from '../../../stores/settingsStore';
import { useProviderStore } from '../../../stores/providerStore';
import { DEFAULT_OPTIMIZE_INSTRUCTION } from '../../../lib/textModel/optimize';
import { optimizeModelIdsVersion, optimizeTargetFromStore, subscribeOptimizeModelIds } from '../../../lib/textModel/optimizeTarget';
import { sendsInClear } from '../../../lib/textModel/address';
import { prepareSpeechOptimize } from '../../../app/loadStores';
import { useTurnModeStore } from '../../../stores/turnModeStore';
import { getEnvironment } from '../../../utils/environment';
import { useFaceToFace } from '../../MainPanel/useFaceToFace';
import { useLanguageLabel } from '../../../lib/language/useLanguageLabel';
import VbCableNotice from '../../VbCable/VbCableNotice';
import { OutletSelect } from '../shared/OutletSelect';
import { useHearingRows } from '../../MainPanel/useHearingRows';
import { useVbCablePresence } from '../../../stores/vbCableStore';
import { useSessionSwitches, type SessionSwitch } from '../../SettingsPage/sessionSwitches';
import { usePlaysOn } from '../../SettingsPage/switchNames';

export interface SpeechOutputSectionProps {
  /** A run is live: Translation the other side hears and Translation I hear froze into its shape. */
  isSessionActive: boolean;
  className?: string;
}

/**
 * The voice a spoken row reads in (the `VoiceSummary` of the provider whose
 * unit speaks), as a link to the voice settings on Advanced's Provider tab:
 * the turn-detection summary's pattern (`SpeechSection.tsx`), its `settings_mode_switched`
 * event included when it leaves Simple. Nothing for a provider without one;
 * a summary that renders nothing leaves the link empty, and Settings.scss
 * hides the line. A provider whose voices sit with its engine (`voicesInEngine`)
 * opens them in the line-up's speech card instead (B-20), and so does Edge, whose
 * voices are in that card under its own settings (`edge-voices`, not the
 * `voice-settings` anchor). Usable during a run: it only navigates.
 */
function VoiceLine({ leg, locked }: { leg: LegName; locked: boolean }) {
  const { t } = useTranslation();
  const providers = useMemo(() => presentProviders(), []);
  // The speech unit's provider, with its entry; until the plan is ready, the provider the line-up names for speech,
  // so that its entry loads.
  const speechUnit = useStageUnit('speech');
  const speaking = useStageProvider(providers, 'speech');
  const selection = useProviderEntry(speechUnit?.provider ?? speaking);
  // The voice named is the one for the session's pair, whichever provider speaks.
  const runPair = useRunPair();
  const navigateToSettings = useNavigateToSettings();
  const Summary = selection?.provider.VoiceSummary;
  if (!speechUnit || !selection?.entry || !Summary) return null;

  const openVoices = () => {
    if (selection.provider.voicesInEngine || selection.provider.id === edgeProvider.id) {
      // Its voices are in the line-up's speech card now (B-20), whichever leg asked: this device's, or Edge's.
      openLocalVoices();
      return;
    }
    // One settings page now (no Quick or Advanced layout): the voice settings are reached directly.
    navigateToSettings('voice-settings');
  };

  return (
    <div className="setting-row__voice">
      <span>{t('audioPanel.voiceLine', 'Voice')}</span>
      <button type="button" className="setting-row__voice-link" onClick={openVoices}>
        <Summary {...ownProps(selection, selection.entry, locked, runPair)} leg={leg} />
      </button>
    </div>
  );
}

/**
 * The Speech block (spec 2026-10-10 §1): who hears what, each row with its
 * own output. Every row reads and writes the stores slice 1 taught the
 * model to read, so what the page shows is what the routing does.
 */
const SIGNED_OUT_AUTH = { signedIn: false, getToken: async () => null };

/** How long the optimization prompt waits after the last keystroke before its one storage write. */
export const OPTIMIZE_PROMPT_DEBOUNCE_MS = 600;

const SpeechOutputSection: React.FC<SpeechOutputSectionProps> = ({ isSessionActive, className = '' }) => {
  const { t } = useTranslation();
  const { trackEvent } = useAnalytics();
  const platform = getEnvironment();
  const f2f = useFaceToFace();
  const faceToFace = f2f.active;
  const languageName = useLanguageLabel();
  // The speech unit's rules, as the plan stands: the rows follow a change of the plan or of its provider's settings.
  const speechUnit = useStageUnit('speech');
  const speech = speechUnit?.capabilities.speech ?? 'optional';
  const participantOffered = speechUnit ? speechUnit.capabilities.participantSpeech : true;

  const keepReplayAudio = useKeepReplayAudio();
  const setKeepReplayAudio = useSetKeepReplayAudio();
  const playback = usePlaybackSpeed();
  const playbackAuto = playback.mode === 'auto';
  const setPlaybackSpeedMode = useSetPlaybackSpeedMode();
  const setAutoMaxSpeed = useSetAutoMaxSpeed();
  const setFixedSpeed = useSetFixedSpeed();
  const range = playbackAuto ? MAX_SPEED_RANGE : FIXED_SPEED_RANGE;
  const sliderValue = playbackAuto ? playback.max : playback.fixed;
  const sliderLabel = playbackAuto ? t('audioPanel.speedMax', 'Maximum speed') : t('audioPanel.speedFixedValue', 'Speed');
  // A unit that gets its speech only so fast cannot play a fixed speed above that.
  const speedLimit = speechUnit?.capabilities.speedLimit;
  const limited = !playbackAuto && speedLimit !== undefined && playback.fixed > speedLimit + RATE_EPSILON;
  const speechService = speechUnit ? t(providerNameKey(speechUnit.provider.id), speechUnit.provider.id) : '';
  const turnMode = useTurnModeStore((s) => s.turnMode);
  const {
    audioMonitorDevices, selectedMonitorDevice, selectMonitorDevice,
    realVoicePassthroughVolume, setRealVoicePassthroughVolume,
    refreshDevices, isLoading,
  } = useAudioContext();
  const devices = useFilteredDevices(audioMonitorDevices);
  const reasonId = useId();

  // The rows of what I hear follow the same rules here and in the toolbar's headphones entry.
  const hearing = useHearingRows(isSessionActive);
  // Which legs run, and who hears what: the rows' greyed reasons.
  const { myLegRuns, theirLegRuns, recaptured, otherOn, themOn } = hearing;
  // The switches' rules (on, locked, greyed, the reason) are the one set the drawing and the list read too.
  const { switches } = useSessionSwitches(isSessionActive);
  const optimizeSpeech = useOptimizeSpeech();
  const setOptimizeSpeech = useSetOptimizeSpeech();
  const optimizePrompt = useOptimizeSpeechPrompt();
  const setOptimizePrompt = useSetOptimizeSpeechPrompt();
  // Local draft with debounced persistence: typing never writes chrome.storage.sync per keystroke. `unsavedPrompt`
  // stays true from the first local edit until a save settles with the store holding that value, so a failed save's
  // store rollback never replaces the draft and blur/unmount retries it. Only an in-flight save suppresses store
  // sync, never a historical value set: once settled, external preset changes update the draft normally.
  const [promptDraft, setPromptDraft] = useState(optimizePrompt);
  const promptRef = useRef(promptDraft);
  const promptTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsavedPrompt = useRef(false);
  const promptSaveToken = useRef<object | null>(null);
  const clearPromptTimer = () => {
    if (promptTimer.current !== null) { clearTimeout(promptTimer.current); promptTimer.current = null; }
  };
  const savePrompt = (raw: string) => {
    clearPromptTimer();
    const value = raw.trim() ? raw : DEFAULT_OPTIMIZE_INSTRUCTION;
    // Keep a blank draft visible while the user is still editing; blur normalizes what the textarea displays.
    const token = {};
    promptSaveToken.current = token;
    void setOptimizePrompt(value).then(() => {
      if (promptSaveToken.current !== token) return; // a newer local save owns the draft now
      promptSaveToken.current = null;
      const current = promptRef.current;
      unsavedPrompt.current = useSettingsStore.getState().optimizeSpeechPrompt !== value || (current.trim() ? current : DEFAULT_OPTIMIZE_INSTRUCTION) !== value;
    });
  };
  const savePromptRef = useRef(savePrompt);
  savePromptRef.current = savePrompt;
  useEffect(() => {
    if (unsavedPrompt.current || promptSaveToken.current !== null || promptTimer.current !== null) return;
    if (promptRef.current === optimizePrompt || (promptRef.current.trim() === '' && optimizePrompt === DEFAULT_OPTIMIZE_INSTRUCTION)) return;
    promptRef.current = optimizePrompt;
    setPromptDraft(optimizePrompt);
  }, [optimizePrompt]);
  useEffect(() => () => {
    clearPromptTimer();
    if (unsavedPrompt.current) {
      void setOptimizePrompt(promptRef.current.trim() ? promptRef.current : DEFAULT_OPTIMIZE_INSTRUCTION);
    }
  }, [setOptimizePrompt]);
  const providerEntries = useProviderStore((s) => s.entries);
  const providerModels = useProviderStore((s) => s.models);
  // Text-model entries load lazily; with optimize on, read their saved keys and models before a run starts.
  useEffect(() => {
    if (!optimizeSpeech) return;
    for (const p of presentProviders()) {
      if ((p.id === 'openai_text' || p.id === 'gemini_text' || p.id === 'openai_compatible') && !useProviderStore.getState().entries[p.id]) {
        void useProviderStore.getState().load(p);
      }
    }
  }, [optimizeSpeech]);
  // Same translation-provider priority as `readShapeFromStores` at Start, so the named recipient is the one a run
  // will actually send translations, terms and background to (and recomputed when the plan/line-up changes).
  const planState = usePlan();
  const optimizePreferredIds = useMemo(
    () => planState.state === 'ready' ? planState.plan.units.filter((u) => u.stages.includes('translation')).map((u) => u.provider.id) : [],
    [planState],
  );
  // Recompute whenever `prepareSpeechOptimize` caches fetched model lists (e.g. Automatic resolving after fetch),
  // so the disclosed recipient uses the exact same resolution path and data as Start's `optimizeTargetFromStore`.
  const modelIdsVersion = useSyncExternalStore(subscribeOptimizeModelIds, optimizeModelIdsVersion, optimizeModelIdsVersion);
  const optimizeReviewOn = switches.reviewSpeech.on && !switches.reviewSpeech.dim;
  useEffect(() => {
    if (!optimizeSpeech || !optimizeReviewOn) return;
    // Superseded preparation (credentials/provider change or unmount) is aborted so a stale key's list never overwrites a newer one.
    const controller = new AbortController();
    void prepareSpeechOptimize(SIGNED_OUT_AUTH, undefined, controller.signal);
    return () => { controller.abort(); };
  }, [optimizeSpeech, optimizeReviewOn, providerEntries]);
  const optimizeTarget = useMemo(
    () => optimizeTargetFromStore(SIGNED_OUT_AUTH, providerEntries, providerModels, optimizePreferredIds),
    [providerEntries, providerModels, optimizePreferredIds, modelIdsVersion],
  );
  const optimizeProviderLabel = optimizeTarget?.providerId
    ? t(providerNameKey(optimizeTarget.providerId), optimizeTarget.providerId)
    : optimizeTarget?.service;
  const optimizeRecipient = optimizeTarget
    ? optimizeTarget.baseUrl ? `${optimizeProviderLabel} (${optimizeTarget.baseUrl})` : optimizeProviderLabel
    : '';
  // A row takes a switch's rule: a dim switch greys the row for its reason; a locked one says why in its title.
  const rowSwitch = (sw: SessionSwitch, describedBy?: string) => ({
    checked: sw.on, onChange: sw.flip, disabled: sw.disabled, title: sw.row.title ?? undefined, describedBy,
  });
  const greyedFor = (sw: SessionSwitch) => (sw.row.greyed ?? undefined);
  const vbCable = useVbCablePresence();
  // On Windows the virtual microphone is VB-CABLE, a driver the user installs: while it is
  // missing there is no device to name and nothing for Passthrough to mix into (spec 2026-10-17 §4).
  const hasVirtualBus = platform !== 'web' && vbCable !== 'missing';
  const pushToTranslate = turnMode === 'push-to-translate';

  const blockedWholeSystem = t('audioPanel.blockedWholeSystem', 'All system sound is being captured: these playback options are off, so the translation is not translated again.');
  const lockedByRun = t('audioPanel.rowLockedByRun', 'Fixed for this session; stop it to change.');
  const reviewOn = switches.reviewSpeech.on && !switches.reviewSpeech.dim;
  const optimizeDimReason = reviewOn
    ? undefined
    : t('simpleConfig.optimizeSpeechNeedsReview', 'Turn on Review before speaking to optimize translations before they are spoken. Your setting is kept.');
  const optimizeReasonId = `${reasonId}-optimize`;

  const previewOn = (outlet: OutletName) => {
    void getAppAudio()
      .then((app) => app.earPreview(outlet))
      .catch((error: unknown) => reportError('SpeechOutputSection', `The preview did not play: ${describeCause(error)}`, { cause: error }));
  };

  /** An outlet's device·channel select (spec §1.3), and face-to-face's Preview beside it. */
  const outletSelect = (name: OutletName, rowLabel: string, withPreview: boolean) => (
    <>
      <OutletSelect name={name} label={rowLabel} faceToFace={faceToFace} />
      {withPreview && (
        // Icon-only, as the voice list's and the popover's preview keys are (owner, 2026-10-11); the label is its name and title.
        <button type="button" className="setting-row__preview" aria-label={t('audioPanel.previewRow', { row: rowLabel, defaultValue: 'Preview {{row}}' })} title={t('audioPanel.previewRow', { row: rowLabel, defaultValue: 'Preview {{row}}' })} onClick={() => previewOn(name)}>
          <Play size={13} />
        </button>
      )}
    </>
  );

  // Face-to-face, each row's tooltip says where that language's voice goes.
  const { named, playsOn } = usePlaysOn(faceToFace);
  const playsOnTip = (code: string | null): string | null => (named(code)
    ? t('audioPanel.playsOnTip', 'The {{language}} translation plays here: choose the device and side (left or right) the {{language}} listener wears.', { language: languageName(code) })
    : null);
  const otherLabel = playsOn(f2f.other, t('audioPanel.otherHears', 'Translation the other side hears'));
  const themLabel = playsOn(f2f.me, t('audioPanel.iHear', 'Translation I hear'));
  const meLabel = t('audioPanel.meToo', 'I hear it too');
  // The field is nowrap + ellipsis; its title keeps the full text reachable.
  const virtualMicField = platform === 'extension'
    ? t('audioPanel.virtualMicTabs', 'Virtual microphone · the meeting tab')
    : `${t('audioPanel.virtualMicrophone', 'Virtual microphone')} · ${virtualMicrophoneName()}`;
  const passthroughLabel = t('audioPanel.realVoicePassthrough', 'Passthrough');

  return (
    <div className={`config-section speech-section ${className}`} id="speech-section" data-tour="speech-section">
      {/* The mock's audio page (v18): a plain heading with its hint, then every row in one card, each help written under its label. */}
      <h3 className="settings-subhead">
        <span>{t('audioPanel.speechTitle', 'Speech')}</span>
        <small>{t('audioPanel.speechTooltip', 'Which translations are spoken, to whom, and on which device.')}</small>
        <button
          className="section-refresh-button"
          onClick={() => { void refreshDevices(); }}
          disabled={isLoading}
          title={t('audioPanel.refreshDevices')}
          aria-label={t('audioPanel.refreshDevices')}
        >
          <RefreshCw size={14} className={isLoading ? 'spinning' : ''} />
        </button>
      </h3>

      <div className="speech-card">
      <SettingRow
        id="speech-playback-section"
        layout="inline"
        label={t('audioPanel.defaultPlayback', 'Default playback device')}
        tooltip={t('audioPanel.defaultPlaybackAid', 'Sounds on my side play here unless a row names its own device; a sound whose own device is unplugged plays here too.')}
      >
        <select
          className="select-dropdown"
          aria-label={t('audioPanel.defaultPlayback', 'Default playback device')}
          value={selectedMonitorDevice?.deviceId ?? ''}
          onChange={(e) => {
            const device = devices.find((d) => d.deviceId === e.target.value);
            if (device) {
              selectMonitorDevice(device);
              trackEvent('audio_device_changed', { device_type: 'output', device_name: device.label, change_type: 'selected', during_session: isSessionActive });
            }
          }}
        >
          {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
        </select>
      </SettingRow>

      <p className="speech-section__caption">{t('audioPanel.captionMine', 'What I say, as speech')}</p>
      <SettingRow
        id="speech-other-hears-section"
        layout="inline"
        label={otherLabel}
        tooltip={playsOnTip(f2f.other) ?? (speech === 'always' ? t('audioPanel.otherHearsAlwaysSpeaks', 'This service always speaks.') : speech === 'never' ? t('audioPanel.otherHearsNeverSpeaks', 'This service never speaks.') : t('audioPanel.otherHearsTip', 'What I say, translated and read aloud to the other side. Into the virtual microphone: choose it as the microphone in your meeting app.'))}
        greyed={greyedFor(switches.otherHears)}
        switch={rowSwitch(switches.otherHears)}
        footer={otherOn && (
          <>
            {!faceToFace && vbCable !== 'not-applicable' && <VbCableNotice variant="row" />}
            <VoiceLine leg="speaker" locked={isSessionActive} />
          </>
        )}
      >
        {faceToFace
          ? outletSelect('other', otherLabel, true)
          : hasVirtualBus && (
            <div className="setting-row__field" title={virtualMicField}>
              {platform === 'extension'
                ? virtualMicField
                : <>{t('audioPanel.virtualMicrophone', 'Virtual microphone')}<span className="muted"> · {virtualMicrophoneName()}</span></>}
            </div>
          )}
      </SettingRow>

      <SettingRow
        id="speech-review-section"
        layout="inline"
        label={t('simpleConfig.reviewSpeech', 'Review before speaking')}
        tooltip={t('simpleConfig.reviewSpeechAid', 'Hold my translated speech and show what was heard and what will be spoken. I choose Send or Skip for each sentence before the meeting hears it.')}
        sub
        greyed={greyedFor(switches.reviewSpeech)}
        switch={rowSwitch(switches.reviewSpeech)}
      />

      <SettingRow
        id="speech-optimize-section"
        layout="inline"
        label={t('simpleConfig.optimizeSpeech', 'Optimize translation before speaking')}
        tooltip={t('simpleConfig.optimizeSpeechAid', 'Use your text model to make my translated speech natural and fix obvious word errors before speaking. Needs Review before speaking.')}
        sub
        greyed={optimizeDimReason}
        switch={{
          checked: optimizeSpeech,
          onChange: () => { void setOptimizeSpeech(!optimizeSpeech); },
          disabled: isSessionActive || optimizeDimReason !== undefined,
          title: isSessionActive ? lockedByRun : undefined,
          describedBy: optimizeDimReason ? optimizeReasonId : undefined,
        }}
      />
      {optimizeDimReason && (
        <p className="setting-description setting-row__reason" id={optimizeReasonId}>
          <Info size={14} aria-hidden="true" />
          <span>{optimizeDimReason}</span>
        </p>
      )}
      {optimizeSpeech && !optimizeDimReason && (
        <SettingRow
          id="speech-optimize-prompt-section"
          layout="stacked"
          label={t('simpleConfig.optimizeSpeechPrompt', 'Optimization instructions')}
          tooltip={t('simpleConfig.optimizeSpeechPromptAid', 'How the text model should polish each translation. Leave blank to use the default instruction.')}
          sub
          footer={(
            <>
              <button
                type="button"
                className="vad-settings__restore vad-settings__restore--below"
                disabled={isSessionActive || promptDraft === DEFAULT_OPTIMIZE_INSTRUCTION}
                onClick={() => { promptRef.current = DEFAULT_OPTIMIZE_INSTRUCTION; setPromptDraft(DEFAULT_OPTIMIZE_INSTRUCTION); unsavedPrompt.current = true; savePrompt(DEFAULT_OPTIMIZE_INSTRUCTION); }}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t('simpleConfig.optimizeSpeechResetPrompt', 'Restore default')}</span>
              </button>
              {optimizeTarget ? (
                <p className="setting-description">
                  {t('simpleConfig.optimizeSpeechRecipient', 'What was heard and its translation (plus your terms and background, if set) are sent to {{provider}} ({{model}}) to polish each sentence before you choose Send.', { provider: optimizeRecipient, model: optimizeTarget.model })}
                </p>
              ) : (
                <p className="setting-description">{t('simpleConfig.optimizeSpeechNeedsTextModel', 'Choose or enter a text model in Accounts and keys (OpenAI, Gemini, or a compatible service) to optimize translations.')}</p>
              )}
              {optimizeTarget?.baseUrl && sendsInClear(optimizeTarget.baseUrl) && (
                <div className="validation-message caution">{t('simpleConfig.optimizeSpeechInClear', 'This address uses http://, which is not encrypted: your conversation is sent as plain text. Use it only on a network you trust.')}</div>
              )}
            </>
          )}
        >
          <textarea
            className="system-instructions"
            aria-label={t('simpleConfig.optimizeSpeechPrompt', 'Optimization instructions')}
            rows={4}
            value={promptDraft}
            onChange={(e) => {
              const value = e.target.value;
              promptRef.current = value;
              unsavedPrompt.current = true;
              setPromptDraft(value);
              clearPromptTimer();
              promptTimer.current = setTimeout(() => {
                promptTimer.current = null;
                savePromptRef.current(promptRef.current);
              }, OPTIMIZE_PROMPT_DEBOUNCE_MS);
            }}
            onBlur={() => {
              const value = promptRef.current.trim() ? promptRef.current : DEFAULT_OPTIMIZE_INSTRUCTION;
              if (promptRef.current !== value) { promptRef.current = value; setPromptDraft(value); }
              if (unsavedPrompt.current || useSettingsStore.getState().optimizeSpeechPrompt !== value) savePrompt(value);
            }}
            disabled={isSessionActive}
          />
        </SettingRow>
      )}

      {switches.meToo && (
        <SettingRow
          id="speech-me-too-section"
          layout="inline"
          label={meLabel}
          tooltip={t('audioPanel.meTooTip', 'Also plays the translation the other side hears on my side (the spoken translation, not my own voice).')}
          sub
          greyed={greyedFor(switches.meToo)}
          switch={rowSwitch(switches.meToo, hearing.meDisabled ? reasonId : undefined)}
        >
          {outletSelect('me', meLabel, false)}
        </SettingRow>
      )}

      {switches.passthrough && (
        <SettingRow
          id="speech-passthrough-section"
          layout="inline"
          label={passthroughLabel}
          tooltip={pushToTranslate ? t('audioPanel.passthroughManagedByPushToTranslate') : t('audioPanel.passthroughTip', 'Mixes my own voice, at a lower level, under the translation into the virtual microphone. 60% at most.')}
          sub
          greyed={greyedFor(switches.passthrough)}
          switch={rowSwitch(switches.passthrough)}
        >
          {!pushToTranslate && (
            <div className="setting-row__slider">
              <input
                type="range" min="0" max="0.6" step="0.01"
                aria-label={t('audioPanel.realVoiceVolume', 'Original Audio Volume')}
                value={realVoicePassthroughVolume}
                onChange={(e) => setRealVoicePassthroughVolume(parseFloat(e.target.value))}
                onMouseUp={(e) => trackEvent('ui_interaction', { component: 'SpeechOutputSection', action: 'passthrough_volume_changed', element: 'volume_slider', value: parseFloat((e.target as HTMLInputElement).value) })}
              />
              {/* As Display's background opacity draws it (owner 2026-11-15): the native track, the percent on its right. */}
              <span className="setting-value">{Math.round(realVoicePassthroughVolume * 100)}%</span>
            </div>
          )}
        </SettingRow>
      )}

      <p className="speech-section__caption">{t('audioPanel.captionTheirs', 'What the other side says, as speech')}</p>
      <SettingRow
        id="speech-i-hear-section"
        layout="inline"
        label={themLabel}
        tooltip={playsOnTip(f2f.me) ?? (!participantOffered ? t('audioPanel.iHearNotOffered', "This service does not speak the other side's translation.") : t('audioPanel.iHearTip', 'What the other side says, translated and read aloud to me.'))}
        greyed={greyedFor(switches.iHear)}
        switch={rowSwitch(switches.iHear, recaptured ? reasonId : undefined)}
        footer={themOn && <VoiceLine leg="participant" locked={isSessionActive} />}
      >
        {outletSelect('them', themLabel, faceToFace)}
      </SettingRow>

      {recaptured && (
        <p className="setting-description setting-row__reason" id={reasonId}>
          <Info size={14} aria-hidden="true" />
          <span>{blockedWholeSystem}</span>
        </p>
      )}

      {faceToFace && (
        <p className="setting-description ears-hint">{t('faceToFace.speakersHint', 'Use headphones, one side each. Any speaker lets the microphone pick up the translation and translate it again.')}</p>
      )}

      {/* The playback speed shapes spoken playback: with no leg spoken, there is nothing to set. Same condition as Replay. */}
      <p className="speech-section__caption">{t('audioPanel.captionSpeed', 'Playback speed')}</p>
      <SettingRow
        layout="inline"
        className="setting-row--speed"
        label={t('audioPanel.speed', 'Speed of the translated speech')}
        tooltip={t('audioPanel.speedTip', 'Auto speed: always shortens long pauses; when the translation is more than 2 seconds behind, also speeds up, up to your maximum, at the same pitch, skipping nothing. Fixed speed: plays the whole session at one speed, at the same pitch, with pauses kept.')}
        greyed={(myLegRuns && otherOn) || (theirLegRuns && themOn) ? undefined : t('audioPanel.speedNothingSpoken', 'Nothing is spoken, so there is no speed to set. Your setting is kept.')}
        footer={(
          <>
            <p className="setting-description">
              {playbackAuto
                ? t('audioPanel.speedAutoNote', 'Always shortens long pauses; speeds up while the translation is behind, up to this speed.')
                : t('audioPanel.speedFixedNote', 'The whole session plays at this speed; pauses are kept. 1.0× is normal speed.')}
            </p>
            {limited && (
              <p className="setting-description">
                {t('audioPanel.speedLimited', { service: speechService, max: (speedLimit ?? 1).toFixed(1), defaultValue: '{{service}} sends its translated speech only so fast: fixed speed plays at most {{max}}×.' })}
              </p>
            )}
            {isSessionActive && <p className="setting-description">{lockedByRun}</p>}
          </>
        )}
      >
        <div className="speed-control">
          <div className="speed-choices">
            <button
              type="button"
              className={`option-button ${playbackAuto ? 'active' : ''}`}
              aria-pressed={playbackAuto}
              disabled={isSessionActive}
              title={isSessionActive ? lockedByRun : undefined}
              onClick={() => { if (!playbackAuto) setPlaybackSpeedMode('auto'); }}
            >
              {t('audioPanel.speedAuto', 'Auto speed')}
            </button>
            <button
              type="button"
              className={`option-button ${!playbackAuto ? 'active' : ''}`}
              aria-pressed={!playbackAuto}
              disabled={isSessionActive}
              title={isSessionActive ? lockedByRun : undefined}
              onClick={() => { if (playbackAuto) setPlaybackSpeedMode('fixed'); }}
            >
              {t('audioPanel.speedFixed', 'Fixed speed')}
            </button>
          </div>
          <div className="setting-row__slider">
            <input
              type="range" min={range.min} max={range.max} step={range.step}
              aria-label={sliderLabel}
              title={isSessionActive ? lockedByRun : undefined}
              disabled={isSessionActive}
              value={sliderValue}
              onChange={(e) => (playbackAuto ? setAutoMaxSpeed : setFixedSpeed)(parseFloat(e.target.value))}
            />
            <span className="setting-value">{sliderValue.toFixed(1)}×</span>
          </div>
        </div>
      </SettingRow>

      {/* Replay keeps spoken clips: with no leg spoken, there is nothing to keep (owner, 2026-10-11). */}
      <p className="speech-section__caption">{t('audioPanel.captionReplay', 'Replay')}</p>
      <SettingRow
        layout="inline"
        label={t('audioPanel.keepReplay', 'Keep spoken translations for replay')}
        tooltip={t('audioPanel.keepReplayTip', "Keeps the spoken translations in memory so each message's ▶ works; a long session uses more memory.")}
        greyed={(myLegRuns && otherOn) || (theirLegRuns && themOn) ? undefined : t('audioPanel.keepReplayNothingSpoken', 'Nothing is spoken, so there is nothing to keep. Your setting is kept.')}
        switch={{ checked: keepReplayAudio, onChange: () => setKeepReplayAudio(!keepReplayAudio) }}
      />
      </div>
    </div>
  );
};

export default SpeechOutputSection;
