import { ModelField } from '../../components/providers/fields/ModelField';
import { StagePart } from '../../components/providers/stageParts';
import { TR } from '../../lib/lineup/types';
import type { SettingsProps } from '../../lib/provider/types';
import { effectiveTranscribeModel, type GeminiTranscribeSettings as S } from './settings';

/**
 * Gemini Transcribe's own settings: the transcription model, as the session would run it (the same function
 * `build` calls), on the Transcription card.
 */
export function GeminiTranscribeSettingsView({ settings, update, disabled = false, models = [] }: SettingsProps<S>) {
  return (
    <StagePart stages={TR}>
      <ModelField value={effectiveTranscribeModel(settings, models)} models={models} onChange={(model) => update({ model })} disabled={disabled} />
    </StagePart>
  );
}
