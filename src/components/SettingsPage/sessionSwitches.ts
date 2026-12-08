// src/components/SettingsPage/sessionSwitches.ts
//
// One rule per session switch (owner, 2026-12-08): whether it is on, whether it can be changed, whether it is dimmed,
// the reason shown, and what flipping it does, computed once. The sound drawing's switches, the narrow window's list
// and today's rows (Audio's speech rows, History's notes rows) all read it, so a switch flipped in one place shows the
// same state and the same lock everywhere. The expressions are the rows' own, moved here unchanged.
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnalytics } from '../../lib/analytics';
import { transcribesAlone } from '../../lib/plan/transcribesAlone';
import { useHearingRows } from '../MainPanel/useHearingRows';
import { useNotesSwitches } from '../History/useNotesSwitches';
import { presentProviders } from '../../providers/registry';
import useAudioStore, { useAudioContext } from '../../stores/audioStore';
import { useLineUpStore, useStageProviderId, useTranscriptionOnly } from '../../stores/lineUpStore';
import { useSetTextOnly, useTextOnly } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { useVbCablePresence } from '../../stores/vbCableStore';
import { getEnvironment, isElectron } from '../../utils/environment';

export type SwitchId = 'translate' | 'otherHears' | 'iHear' | 'meToo' | 'passthrough' | 'liveNotes' | 'notesAfter';

export interface SessionSwitch {
  id: SwitchId;
  /** The stored choice. A dim switch keeps it: the choice is kept but not in effect. */
  on: boolean;
  /** It cannot be changed now. A dim switch is not changed either (its row is greyed and takes no input). */
  disabled: boolean;
  /** Not in effect now (a side the mode does not use, transcription only, ...); the choice is kept. */
  dim: boolean;
  /** Why: the dim reason while dim, else why it is locked; null when there is nothing to say. */
  reason: string | null;
  /**
   * Why the sentence's hear-or-read word cannot be changed (the sentence says nothing of a side the mode does not
   * use): the lock's reason alone, by the sentence's order, even where `reason` is a dim one. Null when it can be.
   */
  blocked: string | null;
  flip(): void;
}

export function useSessionSwitches(locked: boolean): { switches: Partial<Record<SwitchId, SessionSwitch>>; consent: ReactNode | null } {
  const { t } = useTranslation();
  const { trackEvent } = useAnalytics();
  const platform = getEnvironment();
  const hearing = useHearingRows(locked);
  const { mode, faceToFace, myLegRuns, theirLegRuns, recaptured, otherOn, speech, participantOffered, themOn, themLocked } = hearing;
  const textOnly = useTextOnly();
  const setTextOnly = useSetTextOnly();
  const transcriptionOnly = useTranscriptionOnly();
  const setTranscriptionOnly = useLineUpStore((s) => s.setTranscriptionOnly);
  const otherSide = useAudioStore((s) => s.otherSide);
  const { isRealVoicePassthroughEnabled, realVoicePassthroughVolume, toggleRealVoicePassthrough } = useAudioContext();
  const pushToTranslate = useTurnModeStore((s) => s.turnMode) === 'push-to-translate';
  const vbCable = useVbCablePresence();
  // On Windows the virtual microphone is VB-CABLE, a driver the user installs: while it is missing there is nothing
  // for Passthrough to mix into (spec 2026-10-17 §4).
  const hasVirtualBus = platform !== 'web' && vbCable !== 'missing';
  const providers = useMemo(() => presentProviders(), []);
  const transcriberId = useStageProviderId('transcription');
  const transcriber = transcriberId === null ? undefined : providers.find((p) => p.id === transcriberId);
  const notes = useNotesSwitches();

  const modeName = mode === 'speaker' ? t('modePicker.modeYou', 'Me') : mode === 'participant' ? t('modePicker.modeParticipants', 'Other') : t('modePicker.modeBoth', 'Both');
  const notInMode = t('audioPanel.lockedByMode', { mode: modeName, defaultValue: 'Not in "{{mode}}" mode. Your setting is kept.' });
  const blockedWholeSystem = t('audioPanel.blockedWholeSystem', 'All system sound is being captured: these playback options are off, so the translation is not translated again.');
  const lockedByRun = t('audioPanel.rowLockedByRun', 'Fixed for this session; stop it to change.');
  const needsOtherHears = t('audioPanel.needsOtherHears', 'Nothing to hear while the translation is not spoken. Your setting is kept.');
  const onlyTranscribes = t('audioPanel.onlyTranscribes', 'This session only transcribes.');
  const passthroughManaged = t('audioPanel.passthroughManagedByPushToTranslate');
  const serviceRule = (): string | null => {
    if (speech === 'always') return t('audioPanel.otherHearsAlwaysSpeaks', 'This service always speaks.');
    if (speech === 'never') return t('audioPanel.otherHearsNeverSpeaks', 'This service never speaks.');
    return null;
  };

  const switches: Partial<Record<SwitchId, SessionSwitch>> = {};

  // Translate: off means transcribe only (spec §8). It can always be turned back on outside a session; turning it off
  // needs a way to transcribe alone and no face-to-face.
  const translateOn = !transcriptionOnly;
  const faceToFaceAsked = mode === 'both' && otherSide === 'beside';
  const translateReason = locked
    ? lockedByRun
    : !translateOn ? null
      : faceToFaceAsked ? t('audioPanel.translateNotFaceToFace', 'Not available face to face: no service that transcribes alone supports it yet.')
        : !transcriber || !transcribesAlone(transcriber)
          ? t('audioPanel.translateNeedsTranscriber', 'This service translates as soon as it connects, so it cannot transcribe only. Choose a transcriber that can.')
          : null;
  switches.translate = {
    id: 'translate', on: translateOn, disabled: locked || translateReason !== null, dim: false,
    reason: translateReason, blocked: translateReason,
    flip: () => { void setTranscriptionOnly(translateOn); },
  };

  // Each speech switch is dim with transcription only: nothing is spoken, and the choice is kept.
  const otherDim = !myLegRuns ? notInMode : transcriptionOnly ? onlyTranscribes : null;
  switches.otherHears = {
    id: 'otherHears', on: otherOn, disabled: locked || speech !== 'optional', dim: otherDim !== null,
    reason: otherDim ?? (locked ? lockedByRun : null),
    blocked: locked ? lockedByRun : serviceRule(),
    flip: () => setTextOnly(!textOnly),
  };

  if (!faceToFace) {
    const meDisabled = hearing.meDisabled;
    const meDim = !myLegRuns ? notInMode : recaptured ? blockedWholeSystem : transcriptionOnly ? onlyTranscribes : !otherOn ? needsOtherHears : null;
    switches.meToo = {
      id: 'meToo', on: hearing.meChecked, disabled: meDisabled, dim: meDim !== null,
      reason: meDim, blocked: meDisabled ? blockedWholeSystem : null,
      flip: hearing.toggleMe,
    };
    if (hasVirtualBus) {
      const passDim = !myLegRuns ? notInMode : transcriptionOnly ? onlyTranscribes : !otherOn ? needsOtherHears : null;
      switches.passthrough = {
        id: 'passthrough', on: isRealVoicePassthroughEnabled || pushToTranslate, disabled: pushToTranslate, dim: passDim !== null,
        reason: passDim ?? (pushToTranslate ? passthroughManaged : null),
        blocked: pushToTranslate ? passthroughManaged : null,
        flip: () => {
          if (pushToTranslate) return;
          toggleRealVoicePassthrough();
          trackEvent('audio_passthrough_toggled', { enabled: !isRealVoicePassthroughEnabled, volume_level: realVoicePassthroughVolume });
        },
      };
    }
  }

  const themDim = !theirLegRuns ? notInMode : recaptured ? blockedWholeSystem : transcriptionOnly ? onlyTranscribes : null;
  const themDisabled = themLocked || recaptured || !participantOffered || speech !== 'optional';
  switches.iHear = {
    id: 'iHear', on: themOn, disabled: themDisabled, dim: themDim !== null,
    reason: themDim ?? (themLocked ? lockedByRun : null),
    blocked: themLocked ? lockedByRun
      : !participantOffered ? t('audioPanel.iHearNotOffered', "This service does not speak the other side's translation.")
        : recaptured ? blockedWholeSystem : serviceRule(),
    flip: hearing.toggleThem,
  };

  // Notes live in History, which stays open in a session: never locked or dim. Only where the notes card is.
  if (isElectron()) {
    switches.liveNotes = { id: 'liveNotes', on: notes.live.on, disabled: false, dim: false, reason: null, blocked: null, flip: notes.live.flip };
    switches.notesAfter = { id: 'notesAfter', on: notes.after.on, disabled: false, dim: false, reason: null, blocked: null, flip: notes.after.flip };
  }

  return { switches, consent: notes.consent };
}
