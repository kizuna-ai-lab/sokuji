// src/components/SettingsPage/SessionFlow.tsx
//
// The sound drawing on the session page (owner, 2026-12-08), gathered from the stores: the boxes are the run plan's
// units, as the session will actually run; the parts take their state from the same hooks the Audio rows read
// (`useHearingRows`, the virtual microphone, passthrough), so the drawing and the rows always agree. `SoundFlow` only draws.
// Where the drawing does not fit — its place under 640 px wide, the extension, face to face — the switch list takes its
// place with the same switches (spec §5.6). The switches come from one `useSessionSwitches` call, and so does the notes
// explanation under whichever is shown: each call holds its own consent state.
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { RUN_STAGES } from '../../lib/lineup/types';
import { usePlan } from '../../lib/plan/fromStores';
import { providerNameKey } from '../../providers/nameKey';
import { useAudioContext } from '../../stores/audioStore';
import { useNavigateToSettings, useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { useVbCablePresence } from '../../stores/vbCableStore';
import { getEnvironment, isElectron } from '../../utils/environment';
import { SoundFlow, type FlowGroup } from '../Settings/sections/SoundFlow';
import { useHearingRows } from '../MainPanel/useHearingRows';
import { SessionSwitchList } from './SessionSwitchList';
import { useSessionSwitches } from './sessionSwitches';
import { useFlowFits } from './useFlowFits';

/**
 * Whether the other side's voice is captured as the whole system while "I hear" is blocked by exactly that (spec §7.1,
 * owner, 2026-12-08): the same conditions as the sentence's lock reason `audioPanel.blockedWholeSystem`. 'blocked-wanted'
 * when hear is what the settings ask for, so the drawing can say it is not in effect yet.
 */
export function wholeSystemConflict(h: ReturnType<typeof useHearingRows>, locked: boolean): 'none' | 'blocked' | 'blocked-wanted' {
  if (locked || h.themLocked || !h.participantOffered || !h.recaptured) return 'none';
  return h.wantsHear ? 'blocked-wanted' : 'blocked';
}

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

  // One group per unit of the plan, its provider's name for the hover tip; with no plan (refused, or providers still
  // loading) one per stage, no service named.
  const groups = useMemo<readonly FlowGroup[]>(() => (
    found.state === 'ready'
      ? found.plan.units.map((unit) => ({ stages: unit.stages, service: t(providerNameKey(unit.provider.id), unit.provider.id) }))
      : RUN_STAGES.map((stage) => ({ stages: [stage], service: null }))
  ), [found, t]);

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
