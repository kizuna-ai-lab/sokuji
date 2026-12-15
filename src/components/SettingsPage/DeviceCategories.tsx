// src/components/SettingsPage/DeviceCategories.tsx
//
// "Local models and storage" and the Audio tab: today's sections, as they are (providers
// and stages design, rulings 14 and 16).
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { presentProviders } from '../../providers/registry';
import { useMode, useWebgpuHallucinationFilter, useSetWebgpuHallucinationFilter } from '../../stores/audioStore';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import { useProviderStore } from '../../stores/providerStore';
import { useModelStore } from '../../stores/modelStore';
import { describeCause, reportWarning } from '../../lib/diagnostics/report';
import { LOCAL_INFERENCE_DEFAULTS, type LocalInferenceSettings } from '../../providers/localInference/settings';
import { ModelsPage } from './ModelsPage';
import AudioDeviceSection from '../Settings/sections/AudioDeviceSection';
import SpeechOutputSection from '../Settings/sections/SpeechOutputSection';
import SystemAudioSection from '../Settings/sections/SystemAudioSection';
import type { CategoryBodyProps } from './SettingsPage';

/** Every downloaded model in one place: the local provider's storage page, the readings dictionary with it. */
export function ModelsCategory({ locked }: CategoryBodyProps) {
  const local = useMemo(() => presentProviders().find((p) => p.id === 'local_inference'), []);
  const entry = useProviderStore((s) => s.entries.local_inference);
  // The pair a session runs, which its check asks about: the transcriber's where another provider transcribes (PR review).
  const checked = useProviderStore((s) => s.checkedPair('local_inference'));
  useEffect(() => {
    if (local && !entry) void useProviderStore.getState().load(local);
  }, [local, entry]);
  // What is on disk is known only after a scan, which otherwise runs only while the local provider is selected.
  useEffect(() => {
    if (useModelStore.getState().initialized) return;
    useModelStore.getState().initialize().catch((error: unknown) =>
      reportWarning('ModelsCategory', `Scanning the downloaded models failed: ${describeCause(error)}`, { cause: error }));
  }, []);
  const settings = (entry?.settings as LocalInferenceSettings | undefined) ?? LOCAL_INFERENCE_DEFAULTS;
  const pair = checked ?? entry?.pair ?? { source: 'en', target: 'ja' };
  return <ModelsPage locked={locked} settings={settings} pair={pair} />;
}

/** The Audio tab: its intro, then microphone, speech, the other side's audio — today's hierarchy and locks. The mode
 *  switch is above the tabs now, once for the page (owner, 2026-12-08). */
export function AudioCategory({ locked }: CategoryBodyProps) {
  const { t } = useTranslation();
  const mode = useMode();
  const webgpuHallucinationFilter = useWebgpuHallucinationFilter();
  const setWebgpuHallucinationFilter = useSetWebgpuHallucinationFilter();
  const lockMic = locked && mode === 'participant';
  const lockParticipant = mode === 'speaker';
  return (
    <>
      <p className="settings-page__intro">{t('settingsPage.intro.audio', "Microphone, speech and the other side's audio. Everything except \"Translation the other side hears\" can be changed during a session.")}</p>
      <AudioDeviceSection isSessionActive={locked} isLocked={lockMic} />
      <SpeechOutputSection isSessionActive={locked} />
      <SystemAudioSection isSessionActive={locked} isLocked={lockParticipant} />
      <div className="config-section webgpu-hallucination-filter-section" id="webgpu-hallucination-filter-section">
        <h3 className="settings-subhead">
          <span>{t('settingsPage.audio.webgpuFilterHeading', 'Local recognition filter (WebGPU)')}</span>
          <small>{t('settingsPage.audio.webgpuFilterHint', 'Browser and extension local recognition only — not Local Native or cloud providers')}</small>
        </h3>
        <ToggleSwitch
          checked={webgpuHallucinationFilter}
          onChange={() => setWebgpuHallucinationFilter(!webgpuHallucinationFilter)}
          label={t('settingsPage.audio.webgpuFilterLabel', 'Filter silence hallucinations and decode loops')}
        />
        <p className="setting-description">
          {t('settingsPage.audio.webgpuFilterDescription', 'Drops near-silent segments, stops Qwen3 decode loops, and hides non-speech tags for both sides. Turn off if you use a very quiet microphone. Takes effect the next time recognition starts.')}
        </p>
      </div>
    </>
  );
}
