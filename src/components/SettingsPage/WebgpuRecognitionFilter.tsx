// The WebGPU recognizers' filter (#968): near-silent segments, Qwen3 decode loops and non-speech-only outputs. Only
// "This device" (WASM/WebGPU) reads it, so it sits in that provider's transcription options, right after its turn
// detection (owner, 2026-12-15), and shows only where that provider transcribes. Stored with the audio settings and
// read when a session starts (`readShapeFromStores`); drawn here rather than in `src/providers/**`, which reads no
// store but its own.
import { useTranslation } from 'react-i18next';
import { useWebgpuHallucinationFilter, useSetWebgpuHallucinationFilter } from '../../stores/audioStore';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';

export function WebgpuRecognitionFilter({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const on = useWebgpuHallucinationFilter();
  const setOn = useSetWebgpuHallucinationFilter();
  return (
    <div className="settings-section" id="webgpu-hallucination-filter-section">
      <h2>{t('settingsPage.audio.webgpuFilterHeading', 'Local recognition filter (WebGPU)')}</h2>
      <ToggleSwitch
        checked={on}
        onChange={() => setOn(!on)}
        disabled={disabled}
        label={t('settingsPage.audio.webgpuFilterLabel', 'Filter silence hallucinations and decode loops')}
      />
      <p className="setting-description">
        {t('settingsPage.audio.webgpuFilterDescription', 'Drops near-silent segments, stops Qwen3 decode loops, and hides non-speech tags for both sides. Turn off if you use a very quiet microphone. Takes effect the next time recognition starts.')}
      </p>
    </div>
  );
}
