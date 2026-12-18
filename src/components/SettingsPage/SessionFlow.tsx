// src/components/SettingsPage/SessionFlow.tsx
//
// The sound drawing on the session page (owner, 2026-12-08), gathered from the stores: the boxes are the run plan's
// units, as the session will actually run, each row its own side's plan (spec 2026-12-12 per-side Translate §6.1); the parts take their state from the same hooks the Audio rows read
// (`useHearingRows`, the virtual microphone, passthrough), so the drawing and the rows always agree. `SoundFlow` only draws.
// Where the drawing does not fit — its place under 640 px wide, the extension, face to face — the switch list takes its
// place with the same switches (spec §5.6). The switches come from one `useSessionSwitches` call, and so does the notes
// explanation under whichever is shown: each call holds its own consent state.
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { LegName } from '../../lib/conversation/types';
import { RUN_STAGES, type RunStage } from '../../lib/lineup/types';
import { usePlan } from '../../lib/plan/fromStores';
import type { RunPlan } from '../../lib/plan/types';
import { providerNameKey } from '../../providers/nameKey';
import { useAudioContext } from '../../stores/audioStore';
import { useTranslateSide } from '../../stores/lineUpStore';
import { useNavigateToSettings, useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { useVbCablePresence } from '../../stores/vbCableStore';
import { getEnvironment, isElectron } from '../../utils/environment';
import { SoundFlow, type FlowGroup, type FlowRow } from '../Settings/sections/SoundFlow';
import { useHearingRows } from '../MainPanel/useHearingRows';
import { SessionSwitchList } from './SessionSwitchList';
import { useSessionSwitches, wholeSystemConflict } from './sessionSwitches';
import { useFlowFits } from './useFlowFits';

export function SessionFlow({ locked }: { locked: boolean }) {
  const { t } = useTranslation();
  const found = usePlan();
  const hearing = useHearingRows(locked);
  const { switches, consent } = useSessionSwitches(locked);
  const place = useRef<HTMLDivElement>(null);
  const fits = useFlowFits(place);
  const navigateToSettings = useNavigateToSettings();
  const vbCable = useVbCablePresence();
  const { isMicMuted, isParticipantMuted, isRealVoicePassthroughEnabled, realVoicePassthroughVolume } = useAudioContext();
  const notesOn = useSettingsStore((s) => s.liveNotes || s.notesAfterSession);
  const pushToTranslate = useTurnModeStore((s) => s.turnMode) === 'push-to-translate';
  const mineTranslates = useTranslateSide('speaker');
  const theirsTranslates = useTranslateSide('participant');

  // Each row: one group per unit of its side's plan, its provider's name for the hover tip; with no plan (refused, or
  // providers still loading) one per stage, no service named, and with that side only transcribing the transcription
  // alone, as such a run would be: translation and speech are drawn off, and no speech line lights, whatever the
  // speech rows would say. A side the mode does not use has no plan of its own: the plan that runs stands for it when
  // it translates as that side would, else the stages do.
  const groups = useMemo<Readonly<Record<FlowRow, readonly FlowGroup[]>>>(() => {
    const translates: Record<LegName, boolean> = { speaker: mineTranslates, participant: theirsTranslates };
    const planOf = (leg: LegName): RunPlan | null => {
      if (found.state !== 'ready') return null;
      const own = found.legPlans[leg];
      if (own) return own;
      return found.plan.units.some((u) => u.stages.includes('translation')) === translates[leg] ? found.plan : null;
    };
    const groupsOf = (leg: LegName): readonly FlowGroup[] => {
      const plan = planOf(leg);
      if (plan) {
        return plan.units.map((unit) => ({
          stages: unit.stages, service: t(providerNameKey(unit.provider.id), unit.provider.id),
        }));
      }
      const stages: readonly RunStage[] = translates[leg] ? RUN_STAGES : ['transcription'];
      return stages.map((stage) => ({ stages: [stage], service: null }));
    };
    return { mine: groupsOf('speaker'), theirs: groupsOf('participant') };
  }, [found, mineTranslates, theirsTranslates, t]);

  // On Windows the virtual microphone is VB-CABLE, a driver the user installs: while it is missing there is no device
  // to name and nothing for Passthrough to mix into (spec 2026-10-17 §4).
  const virtualBus = getEnvironment() !== 'web' && vbCable !== 'missing';
  const drawing = (
    <SoundFlow
      mine={hearing.myLegRuns}
      theirs={hearing.theirLegRuns}
      micOn={!isMicMuted}
      theirInputOn={!isParticipantMuted}
      groups={groups}
      otherHears={hearing.otherOn}
      meToo={hearing.meChecked}
      iHear={hearing.themOn}
      passthroughOn={virtualBus && (isRealVoicePassthroughEnabled || pushToTranslate)}
      passthroughPercent={Math.round(realVoicePassthroughVolume * 100)}
      virtualBus={virtualBus}
      conflict={wholeSystemConflict(hearing, locked)}
      // The notes card exists only in Electron, so the box and its way in appear only there (spec §5.6).
      notes={isElectron() ? { on: notesOn } : undefined}
      switches={switches}
      onGo={navigateToSettings}
    />
  );
  return (
    <div ref={place} className="session-flow">
      {fits && !hearing.faceToFace ? drawing : <SessionSwitchList switches={switches} faceToFace={hearing.faceToFace} />}
      {consent}
    </div>
  );
}
