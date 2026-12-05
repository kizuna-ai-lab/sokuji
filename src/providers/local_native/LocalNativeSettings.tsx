import { useMemo } from 'react';
import { TranslationPromptControl } from '../../components/Settings/sections/LocalSettingsControls';
import { supportsCustomPrompt } from '../../lib/local-inference/native/nativeCatalog';
import { buildDefaultLocalPrompt } from '../../lib/local-inference/prompts';
import type { SettingsProps } from '../../lib/provider/types';
import { TL } from '../../lib/lineup/types';
import { StagePart } from '../../components/providers/stageParts';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { FALLBACK_PAIR, modeOfLegs } from './engineLegs';
import type { LocalNativeSettings as S } from './settings';

/**
 * Local Native's `Settings`: the translation prompt, offered unless the
 * translation model of the direction that runs owns its own prompt (#526). Its models are its
 * `Engine`; its VAD knobs are its `TurnDetection`.
 */
export function LocalNativeSettingsView({ settings, update, disabled = false, pair, legs = [] }: SettingsProps<S>) {
  const source = pair?.source ?? FALLBACK_PAIR.source;
  const target = pair?.target ?? FALLBACK_PAIR.target;
  const mode = modeOfLegs(legs);
  const catalog = useNativeModelStore((s) => s.catalog);
  const statuses = useNativeModelStore((s) => s.statuses);
  // Local Native runs one side at a time (#578 ruling 4): the prompt matters to the direction that runs.
  const running = useMemo(
    () => (mode === 'participant'
      ? useNativeModelStore.getState().resolve(target, source, settings.selections)
      : useNativeModelStore.getState().resolve(source, target, settings.selections)),
    [mode, source, target, settings.selections, catalog, statuses],
  );
  const promptSupported = supportsCustomPrompt(running.translation?.modelId ?? '');
  return (
    <>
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
