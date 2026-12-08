// src/components/MainPanel/useHearingRows.ts
//
// The state of the two rows of what I hear — "Translation I hear" and "I hear
// it too" — computed once for the speech section and the toolbar's headphones
// entry, so both follow the same rules (providers and stages design, ruling 19).
import { useRunParticipantSpeech } from '../../app/useRun';
import { useStageUnit } from '../../lib/plan/fromStores';
import { heardFromStores } from '../../lib/session/appShape';
import { useAudioContext, useMode, useParticipantCaptureWidened, useSelectedParticipantSource } from '../../stores/audioStore';
import { useRoutingStore } from '../../stores/routingStore';
import { useTextOnly } from '../../stores/settingsStore';
import { useFaceToFace } from './useFaceToFace';

export function useHearingRows(isSessionActive: boolean) {
  const mode = useMode();
  const f2f = useFaceToFace();
  const faceToFace = f2f.active;
  // The speech unit's rules, as the plan stands: they follow a change of the plan or of its provider's settings.
  const speechUnit = useStageUnit('speech');
  const speech = speechUnit?.capabilities.speech ?? 'optional';
  const participantOffered = speechUnit ? speechUnit.capabilities.participantSpeech : true;
  const textOnly = useTextOnly();
  const participantSpeech = useRoutingStore((s) => s.participantSpeech);
  const setParticipantSpeech = useRoutingStore((s) => s.setParticipantSpeech);
  const { isMonitorMuted, setMonitorMuted } = useAudioContext();
  // Subscribed so the blocked state follows a capture that widens mid-run, and the source `heardFromStores` reads.
  useParticipantCaptureWidened();
  useSelectedParticipantSource();
  const myLegRuns = mode !== 'participant';
  const theirLegRuns = mode !== 'speaker';
  const heard = heardFromStores(faceToFace);
  const recaptured = theirLegRuns && !faceToFace && !heard;
  const otherOn = speech === 'always' ? true : speech === 'never' ? false : !textOnly;
  const runSpeech = useRunParticipantSpeech();
  const themLocked = isSessionActive && runSpeech !== true;
  // What "I hear" would be without the whole-system capture: the drawing says "not in effect yet" while the capture
  // blocks it, because it takes effect once an application is the source (owner, 2026-12-08).
  const wantsHear = runSpeech !== false && participantOffered && speech !== 'never' && (speech === 'always' || (participantSpeech ?? faceToFace));
  const themOn = wantsHear && !recaptured;
  const meChecked = !isMonitorMuted && !(recaptured && mode === 'both');
  const meDisabled = recaptured && mode === 'both';
  return {
    mode, faceToFace, f2f, myLegRuns, theirLegRuns, recaptured, otherOn, speech, participantOffered,
    themOn, wantsHear, themLocked, meChecked, meDisabled,
    toggleThem: () => setParticipantSpeech(!(participantSpeech ?? faceToFace)),
    toggleMe: () => setMonitorMuted(!isMonitorMuted),
  };
}
