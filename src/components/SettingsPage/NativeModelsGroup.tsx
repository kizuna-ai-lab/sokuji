// src/components/SettingsPage/NativeModelsGroup.tsx
//
// The native engine's model library, on Local models and storage (#578 ruling 27): the engine's own card when it needs an
// action, then each stage's models under the anchors an engine slot's "Browse library…" goes to. It is the body of the
// page's first tab; the page decides whether Local Native is offered at all.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { appVoicePreview } from '../../app/voicePreview';
import { VoicePreviewContext } from '../providers/VoicePreviewContext';
import { EngineSection } from '../Settings/sections/EngineSection';
import { NativeModelManagementSection } from '../Settings/sections/NativeModelManagementSection';
import type { NativeEngineSettings } from '../Settings/engine/useNativeEngineAdapter';
import { presentProviders } from '../../providers/registry';
import { useProviderStore } from '../../stores/providerStore';
import { useTranslateSide } from '../../stores/lineUpStore';
import { runningTranslate } from '../../lib/lineup/translateSides';
import { useNativeModelStatuses, useNativeModelStore } from '../../stores/nativeModelStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { LOCAL_NATIVE_DEFAULTS, type LocalNativeSettings } from '../../providers/local_native/settings';
import { modeOfLegs } from '../../providers/local_native/engineLegs';
import { directionKey, splitDirection, type Stage } from '../../lib/local-inference/selection/types';
import { languageNameFor } from '../Settings/engine/languageName';

const STAGES: readonly Stage[] = ['asr', 'translation', 'tts'];
/** The anchor of a stage's native models: `categories.ts` knows it as a navigation target. */
export const nativeAnchor = (stage: Stage) => `native-models-${stage}`;

export function NativeModelsGroup({ locked }: { locked: boolean }) {
  const { t } = useTranslation();
  const native = useMemo(() => presentProviders().find((p) => p.id === 'local_native'), []);
  const entry = useProviderStore((s) => s.entries.local_native);
  // The pair a session runs, which its check asks about: the transcriber's where another provider transcribes (PR review).
  const checked = useProviderStore((s) => s.checkedPair('local_native'));
  const legs = useProviderStore((s) => s.legs);
  const mineTranslates = useTranslateSide('speaker');
  const theirsTranslates = useTranslateSide('participant');
  useEffect(() => {
    if (native && !entry) void useProviderStore.getState().load(native);
  }, [native, entry]);
  // The library lists what the engine reports, so the engine is started here: nothing else does it for a person who
  // has not chosen the native engine in the line-up (its readiness check starts it only then). Again when the engine
  // finishes installing, which is when its first start can succeed. Both are no-ops while it is running or starting.
  const bundleStatus = useNativeModelStore((s) => s.bundleStatus);
  useEffect(() => {
    if (native) void useNativeModelStore.getState().ensureCatalog();
  }, [native, bundleStatus]);
  // A download finishing only installs the model: using it is the user's choice, made in the line-up, so the page says
  // where, rather than changing a session's configuration for them.
  const statuses = useNativeModelStatuses();
  const before = useRef(statuses);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    const was = before.current;
    before.current = statuses;
    if (Object.keys(statuses).some((id) => was[id] === 'downloading' && statuses[id] === 'ready')) setFinished(true);
  }, [statuses]);
  // The direction a slot's "Browse library…" asked for, taken by this visit (the next one opens on the session's own):
  // read once into this page's state and cleared from the store when the page opens — not on leaving, which under
  // StrictMode (development: mounted, unmounted and mounted again) forgot it before it was shown.
  const [libraryDirection, setLibraryDirection] = useState(() => useNativeModelStore.getState().libraryDirection);
  useEffect(() => { useNativeModelStore.getState().setLibraryDirection(null); }, []);
  if (!native) return null;
  const settings = (entry?.settings as LocalNativeSettings | undefined) ?? LOCAL_NATIVE_DEFAULTS;
  const pair = checked ?? entry?.pair ?? { source: 'en', target: 'ja' };
  const forward = directionKey(pair.source, pair.target);
  // The direction a session runs, as the line-up's slots show it: the other side's where it alone is translated (it
  // alone runs, or my side only transcribes, spec 2026-12-12 §7.3), the forward pair otherwise. Its lists and In use
  // follow it.
  const mode = modeOfLegs(legs);
  const theirsAlone = mode === 'participant' || runningTranslate(mode, { speaker: mineTranslates, participant: theirsTranslates }).servesOnly === 'participant';
  const own = theirsAlone ? directionKey(pair.target, pair.source) : forward;
  const opened = libraryDirection && libraryDirection !== own ? libraryDirection : undefined;
  const shown = opened ?? own;
  const direction = shown !== forward ? shown : undefined;
  const names = (dir: string) => {
    const [from, to] = splitDirection(dir);
    return { from: languageNameFor(from), to: languageNameFor(to) };
  };
  const update = (patch: Partial<NativeEngineSettings>) => useProviderStore.getState().updateSettings(native, patch as Partial<LocalNativeSettings>);
  // Until Local Native's settings have loaded the lists show its defaults: no edit is taken then (the store has nothing
  // to write to, and an edit built from the defaults would replace the stored picks).
  const unloaded = !entry;
  return (
    <VoicePreviewContext.Provider value={appVoicePreview}>
      {/* Anchored for the `native-engine` target: a notice that the engine is missing or old lands on its card. */}
      <EngineSection isSessionActive={locked} anchorId="native-engine-section" />
      {opened && (
        <div className="models-page__notice" role="status">
          <span>{t('models.page.otherDirection', 'Showing the models for {{from}} → {{to}}, the direction you came from.', names(opened))}</span>
          <button type="button" className="models-page__link" onClick={() => setLibraryDirection(null)}>
            {t('models.page.showDirection', 'Show {{from}} → {{to}}', names(own))}
          </button>
        </div>
      )}
      {finished && (
        <div className="models-page__notice" role="status">
          <span>{t('models.page.downloadedChoose', 'Downloaded. Choose it in “Session and audio” to use it in a session.')}</span>
          <button type="button" className="models-page__link" onClick={() => useSettingsStore.getState().navigateToSettings('lineup')}>
            {t('models.page.goChoose', 'Choose')}
          </button>
          <button type="button" className="models-page__link" onClick={() => setFinished(false)}>{t('models.page.dismiss', 'Dismiss')}</button>
        </div>
      )}
      {STAGES.map((stage) => (
        <NativeModelManagementSection key={stage} stageFilter={stage} anchorId={`${nativeAnchor(stage)}-section`}
          direction={direction} settings={settings} update={update} pair={pair} isSessionActive={locked || unloaded} />
      ))}
    </VoicePreviewContext.Provider>
  );
}
