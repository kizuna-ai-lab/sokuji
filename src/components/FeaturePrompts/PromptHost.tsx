// src/components/FeaturePrompts/PromptHost.tsx
//
// The prompts' host (desktop): it gathers the app's state into the prompts' store, which chooses the launch's one
// proactive prompt, and tells the store when History opens. The engine reminder, the card and the beta dialog render
// here.
import React, { useEffect, useMemo, useState } from 'react';
import { useRunPhase } from '../../app/useRun';
import { useAuth } from '../../lib/auth/hooks';
import { describeCause, reportWarning } from '../../lib/diagnostics/report';
import { useLocalEngineFacts } from '../../lib/lineup/useStagesToNative';
import {
  betaOffered,
  hasImportedRecord,
  importAccess,
  liveNotesAccess,
  type ImportAccess,
  type LiveNotesAccess,
} from '../../lib/prompts/access';
import type { PromptEnv } from '../../lib/prompts/coordinator';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useHistoryOpen, useSetupWizardOpen, useShowSettings } from '../../stores/layoutStore';
import { useLineUpStore, useStageProviderId } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import {
  useAuthOverlay,
  useLiveNotesExplained,
  useLiveNotesSetting,
  useSettingsLoaded,
  useSubtitleModeActive,
} from '../../stores/settingsStore';
import { useUpdateDialogOpen } from '../../stores/updateStore';
import { useVbCableStore } from '../../stores/vbCableStore';
import { useTour } from '../Tour/TourProvider';
import LocalEngineDialog from './LocalEngineDialog';
import MobileBetaDialog from './MobileBetaDialog';
import TryFeaturesCard from './TryFeaturesCard';

const PromptHost: React.FC = () => {
  const phase = useRunPhase();
  const { active: tourActive } = useTour();
  const wizardOpen = useSetupWizardOpen();
  const authOverlay = useAuthOverlay();
  const updateDialogOpen = useUpdateDialogOpen();
  const introShowing = useVbCableStore((s) => s.introShowing);
  const showSettings = useShowSettings();
  const historyOpen = useHistoryOpen();
  const subtitleActive = useSubtitleModeActive();
  const settingsLoaded = useSettingsLoaded();
  const liveNotesOn = useLiveNotesSetting();
  const liveNotesExplained = useLiveNotesExplained();
  const lineUp = useLineUpStore((s) => s.lineUp);
  const entries = useProviderStore((s) => s.entries);
  const { isLoaded: authLoaded, isSignedIn, userId } = useAuth();
  const transcription = useStageProviderId('transcription');
  const evaluate = useFeaturePrompts((s) => s.evaluate);
  const markHistoryVisited = useFeaturePrompts((s) => s.markHistoryVisited);
  // The line-up page's notice about the WASM/WebGPU engine, no longer updated where the native one is offered (owner,
  // 2026-12-09): its rule is the reminder's, once the desktop app has said whether the native engine runs here.
  const localEngine = useLocalEngineFacts();

  // Who can use live notes and import: asked again when the line-up, a provider's settings or the sign-in change.
  // The last answer stands while the next is asked, so a prompt on screen does not blink.
  const [access, setAccess] = useState<{ liveNotes: LiveNotesAccess; importAccess: ImportAccess } | null>(null);
  useEffect(() => {
    // Not before the line-up has loaded: an answer for no line-up at all would stand until the next one arrived.
    if (lineUp === null) return;
    let current = true;
    // Fail closed: live notes nobody can tell are usable are offered to no one.
    const liveNotes = liveNotesAccess().catch((error: unknown): LiveNotesAccess => {
      reportWarning('FeaturePrompts', `Could not tell whether live notes can be used: ${describeCause(error)}`, { cause: error, dedupeKey: 'prompts.liveNotesAccess' });
      return 'none';
    });
    void Promise.all([liveNotes, importAccess()]).then(([answer, importing]) => {
      if (current) setAccess({ liveNotes: answer, importAccess: importing });
    });
    return () => { current = false; };
  }, [lineUp, entries, authLoaded, isSignedIn, userId]);

  // Whether History holds an imported record: asked again each time History closes, where an import happens. The
  // answer is kept with the visit it was asked after, so one from before the last close never counts as current.
  const [visit, setVisit] = useState(0);
  const [wasOpen, setWasOpen] = useState(historyOpen);
  if (historyOpen !== wasOpen) {
    setWasOpen(historyOpen);
    // At the close: the answer from before the visit stays current while History is open (its tip and hint need the
    // facts) and is out of date the moment it closes.
    if (!historyOpen) setVisit((v) => v + 1);
  }
  const [importedAnswer, setImportedAnswer] = useState<{ visit: number; value: boolean } | null>(null);
  useEffect(() => {
    if (historyOpen) return;
    let current = true;
    void hasImportedRecord().then((answer) => {
      if (current) setImportedAnswer({ visit, value: answer });
    });
    return () => { current = false; };
  }, [historyOpen, visit]);
  const imported = importedAnswer !== null && importedAnswer.visit === visit ? importedAnswer.value : null;

  useEffect(() => {
    if (historyOpen) markHistoryVisited();
  }, [historyOpen, markHistoryVisited]);

  const env = useMemo<PromptEnv>(() => ({
    // The access answers are only ever asked for a loaded line-up (above).
    ready: settingsLoaded && authLoaded && lineUp !== null && access !== null && imported !== null && localEngine.answered,
    idle: phase === 'idle',
    mainScreen: !showSettings && !historyOpen && !subtitleActive,
    covered: tourActive || wizardOpen || authOverlay !== null || updateDialogOpen || introShowing,
    liveNotes: { on: liveNotesOn, explained: liveNotesExplained, access: access?.liveNotes ?? 'none' },
    importAccess: access?.importAccess ?? { ready: false, missing: 'unchecked' },
    imported: imported ?? false,
    betaOffered: betaOffered(transcription),
    localEngine: localEngine.stages.length > 0,
  }), [
    settingsLoaded, authLoaded, lineUp, access, imported, phase, showSettings, historyOpen, subtitleActive, tourActive,
    wizardOpen, authOverlay, updateDialogOpen, introShowing, liveNotesOn, liveNotesExplained, transcription,
    localEngine.answered, localEngine.stages.length,
  ]);

  useEffect(() => {
    // The intro publishes it before this commit's effects run, which may be after this render read it: the store's
    // word is the latest, so a cover that opened in this very commit is never missed.
    evaluate(env.covered ? env : { ...env, covered: useVbCableStore.getState().introShowing });
  }, [env, evaluate]);

  // Gone (the subtitle takeover): the last state it handed over no longer stands, and nothing is taken meanwhile.
  useEffect(() => () => {
    const last = useFeaturePrompts.getState().env;
    if (last) evaluate({ ...last, ready: false });
  }, [evaluate]);

  return (
    <>
      <LocalEngineDialog />
      <TryFeaturesCard />
      <MobileBetaDialog />
    </>
  );
};

export default PromptHost;
