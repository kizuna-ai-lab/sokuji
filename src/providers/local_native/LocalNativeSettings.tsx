import { useMemo } from 'react';
import { TranslationPromptControl } from '../../components/Settings/sections/LocalSettingsControls';
import { supportsCustomPrompt } from '../../lib/local-inference/native/nativeCatalog';
import { buildDefaultLocalPrompt } from '../../lib/local-inference/prompts';
import type { SettingsProps } from '../../lib/provider/types';
import { TL, TR } from '../../lib/lineup/types';
import { StagePart } from '../../components/providers/stageParts';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { FALLBACK_PAIR, modeOfLegs } from './engineLegs';
import { SpeakerLabels } from './SpeakerLabels';
import type { LocalNativeSettings as S } from './settings';

/**
 * Local Native's `Settings`: speaker labels, and the translation prompt, offered unless the
 * translation model of the direction that runs owns its own prompt (#526). Its models are its
 * `Engine`; its VAD knobs are its `TurnDetection`.
 */
export function LocalNativeSettingsView({ settings, update, disabled = false, pair, legs = [] }: SettingsProps<S>) {
  const source = pair?.source ?? FALLBACK_PAIR.source;
  const target = pair?.target ?? FALLBACK_PAIR.target;
  const mode = modeOfLegs(legs);
  const catalog = useNativeModelStore((s) => s.catalog);
  const statuses = useNativeModelStore((s) => s.statuses);
  // The prompt is offered on the model of each direction that runs (#526): the user's own, the other party's, or in
  // Both either one's, as in Local Inference.
  const promptSupported = useMemo(() => {
    const store = useNativeModelStore.getState();
    const takes = (from: string, to: string) => supportsCustomPrompt(store.resolve(from, to, settings.selections).translation?.modelId ?? '');
    if (mode === 'participant') return takes(target, source);
    if (mode === 'both') return takes(source, target) || takes(target, source);
    return takes(source, target);
  }, [mode, source, target, settings.selections, catalog, statuses]);
  return (
    <>
      <StagePart stages={TR}>
        <SpeakerLabels settings={settings} update={update} disabled={disabled} source={source} target={target} />
      </StagePart>
      <StagePart stages={TL}>
        <TranslationPromptControl
          useTemplateMode={settings.useTemplateMode}
          systemPrompt={settings.systemPrompt}
          participantSystemPrompt={settings.participantSystemPrompt}
          preview={buildDefaultLocalPrompt(source, target)}
          supported={promptSupported}
          disabled={disabled}
          onChange={(patch) => update(patch)}
        />
      </StagePart>
    </>
  );
}
