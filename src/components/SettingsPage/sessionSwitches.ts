// src/components/SettingsPage/sessionSwitches.ts
//
// One rule per session switch (owner, 2026-12-08): whether it is on, whether it can be changed, whether it is dimmed,
// the reason shown, and what flipping it does, computed once. The sound drawing's switches, the narrow window's list
// and today's rows (Audio's speech rows, History's notes rows) all read it, so a switch flipped in one place shows the
// same state and the same lock everywhere. The expressions are the rows' own, moved here unchanged.
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnalytics } from '../../lib/analytics';
import { noticeText } from '../../lib/view/noticeText';
import { transcribesAlone } from '../../lib/plan/transcribesAlone';
import { useHearingRows } from '../MainPanel/useHearingRows';
import { useNotesSwitches } from '../History/useNotesSwitches';
import { presentProviders } from '../../providers/registry';
import useAudioStore, { useAudioContext } from '../../stores/audioStore';
import { useLineUpStore, useStageProviderId, useTranslateSide } from '../../stores/lineUpStore';
import type { SideName } from '../../lib/lineup/translateSides';
import { useReviewSpeech, useSetReviewSpeech, useSetTextOnly, useTextOnly } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { useVbCablePresence } from '../../stores/vbCableStore';
import { getEnvironment, isElectron } from '../../utils/environment';
import { useLockWords } from '../Settings/shared/useLockWords';

export type SwitchId = 'translateSpeaker' | 'translateParticipant' | 'otherHears' | 'reviewSpeech' | 'iHear' | 'meToo' | 'passthrough' | 'liveNotes' | 'notesAfter';

/**
 * Each side's Translate switch (spec 2026-12-12 per-side Translate §6.1): my side's on my row, the other side's on
 * theirs. Each changes only its own side.
 */
export type TranslateSwitchId = 'translateSpeaker' | 'translateParticipant';
const TRANSLATE_SWITCH: Readonly<Record<SideName, TranslateSwitchId>> = { speaker: 'translateSpeaker', participant: 'translateParticipant' };

export interface SessionSwitch {
  id: SwitchId;
  /**
   * What the switch shows when it is in effect: the choice as its row computes it (the stored choice, or what it
   * gives with the service's rules and the turn mode, as Passthrough and I hear do). A dim switch keeps it.
   */
  on: boolean;
  /** It cannot be changed now. A dim switch is not changed either (its row is greyed and takes no input). */
  disabled: boolean;
  /** Not in effect now (a side the mode does not use, its side only transcribing, ...); the choice is kept. */
  dim: boolean;
  /** The one reason to show on hover: the dim reason while dim, else why it is locked; null when there is nothing to say. */
  reason: string | null;
  /**
   * Why it cannot be changed, whether or not it is dim, in the sentence's order (the sentence says nothing of a
   * side the mode does not use, and a dim reason must not block it). Null when it can be changed.
   */
  blocked: string | null;
  /** What today's row draws: the greyed reason, or, when not greyed, the title (the session's or the turn mode's lock only). */
  row: { greyed: string | null; title: string | null };
  flip(): void;
}

/** The switches every session page has; the others depend on the platform, the mode and the service. */
export type CoreSwitchId = TranslateSwitchId | 'otherHears' | 'reviewSpeech' | 'iHear';
export type SessionSwitches = Record<CoreSwitchId, SessionSwitch> & Partial<Record<Exclude<SwitchId, CoreSwitchId>, SessionSwitch>>;

type Hearing = ReturnType<typeof useHearingRows>;

/**
 * What stops "I hear" from being changed or heard, in the order the sentence gives it: the session's own lock, the
 * service not speaking the other side, then the whole system being captured. One rule: the lock reason and the
 * drawing's conflict both read it, so they cannot drift.
 */
function hearLock(h: Pick<Hearing, 'themLocked' | 'participantOffered' | 'recaptured'>): 'run' | 'not-offered' | 'whole-system' | null {
  if (h.themLocked) return 'run';
  if (!h.participantOffered) return 'not-offered';
  return h.recaptured ? 'whole-system' : null;
}

/**
 * Whether the other side's voice is captured as the whole system while "I hear" is blocked by exactly that (spec §7.1,
 * owner, 2026-12-08): the lock reason `audioPanel.blockedWholeSystem`. 'blocked-wanted' when hear is what the
 * settings ask for, so the drawing can say it is not in effect yet. During a session the drawing says nothing.
 */
export function wholeSystemConflict(h: Pick<Hearing, 'themLocked' | 'participantOffered' | 'recaptured' | 'wantsHear'>, locked: boolean): 'none' | 'blocked' | 'blocked-wanted' {
  if (locked || hearLock(h) !== 'whole-system') return 'none';
  return h.wantsHear ? 'blocked-wanted' : 'blocked';
}

export function useSessionSwitches(locked: boolean): { switches: SessionSwitches; consent: ReactNode | null } {
  const { t } = useTranslation();
  const { trackEvent } = useAnalytics();
  const platform = getEnvironment();
  const hearing = useHearingRows(locked);
  const { mode, faceToFace, myLegRuns, theirLegRuns, recaptured, otherOn, speech, participantOffered, themOn, themLocked } = hearing;
  const textOnly = useTextOnly();
  const setTextOnly = useSetTextOnly();
  const review = useReviewSpeech();
  const setReview = useSetReviewSpeech();
  // Each side's own Translate setting: each side's switches read only their own (spec 2026-12-12 §6.3).
  const translates: Record<SideName, boolean> = { speaker: useTranslateSide('speaker'), participant: useTranslateSide('participant') };
  const setSideTranslate = useLineUpStore((s) => s.setSideTranslate);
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
  const { fixed: lockedByRun } = useLockWords();
  const needsOtherHears = t('audioPanel.needsOtherHears', 'Nothing to hear while the translation is not spoken. Your setting is kept.');
  const onlyTranscribes = t('audioPanel.onlyTranscribes', 'This side only transcribes.');
  const passthroughManaged = t('audioPanel.passthroughManagedByPushToTranslate');
  const serviceRule = (): string | null => {
    if (speech === 'always') return t('audioPanel.otherHearsAlwaysSpeaks', 'This service always speaks.');
    if (speech === 'never') return t('audioPanel.otherHearsNeverSpeaks', 'This service never speaks.');
    return null;
  };

  /** A switch from its dim reason, its lock (why it cannot change) and the title its row gives a lock. */
  const make = (
    id: SwitchId, on: boolean, disabled: boolean, dim: string | null, lock: string | null, title: string | null, flip: () => void,
  ): SessionSwitch => ({
    id, on, disabled, dim: dim !== null, reason: dim ?? lock, blocked: lock, row: { greyed: dim, title }, flip,
  });

  // Translate, one switch per side (spec 2026-12-12 §6.1): off means that side is only transcribed. Each can always be
  // turned back on outside a session; turning one off needs a way to transcribe alone and no face-to-face. A side the
  // mode does not use is dim, its setting kept.
  const faceToFaceAsked = mode === 'both' && otherSide === 'beside';
  const offReason = faceToFaceAsked ? t('audioPanel.translateNotFaceToFace', 'Not available face to face: no service that transcribes alone supports it yet.')
    // No transcription service is its own reason (the run refuses it the same way); the sentence about a
    // transcriber that cannot work alone would blame a service that is not there.
    : transcriberId === null
      ? noticeText(t, { code: 'lineup_incomplete', params: { stage: 'transcription' }, message: 'The line-up names no provider for transcription.' })
    : !transcriber || !transcribesAlone(transcriber)
      ? t('audioPanel.translateNeedsTranscriber', 'This service translates as soon as it connects, so it cannot transcribe only. Choose a transcriber that can.')
      : null;
  const translateFor = (side: SideName): SessionSwitch => {
    const on = translates[side];
    const reason = locked ? lockedByRun : on ? offReason : null;
    const runs = side === 'speaker' ? myLegRuns : theirLegRuns;
    return make(TRANSLATE_SWITCH[side], on, locked || reason !== null, runs ? null : notInMode, reason, null,
      () => { void setSideTranslate(side, !on); });
  };
  const translateSpeaker = translateFor('speaker');
  const translateParticipant = translateFor('participant');
  const mineOn = translates.speaker;
  const theirsOn = translates.participant;

  // Each speech switch is dim while its own side only transcribes: nothing of it is spoken, and the choice is kept.
  const otherDim = !myLegRuns ? notInMode : !mineOn ? onlyTranscribes : null;
  const otherHears = make('otherHears', otherOn, locked || speech !== 'optional', otherDim,
    locked ? lockedByRun : serviceRule(), locked ? lockedByRun : null, () => setTextOnly(!textOnly));
  // Review before speaking holds my spoken translation until Send: with none spoken there is nothing to review.
  const reviewSpeech = make('reviewSpeech', review, locked, otherDim ?? (!otherOn ? needsOtherHears : null),
    locked ? lockedByRun : null, locked ? lockedByRun : null, () => { void setReview(!review); });

  const extras: Partial<Record<Exclude<SwitchId, CoreSwitchId>, SessionSwitch>> = {};
  if (!faceToFace) {
    const meDisabled = hearing.meDisabled;
    const meDim = !myLegRuns ? notInMode : recaptured ? blockedWholeSystem : !mineOn ? onlyTranscribes : !otherOn ? needsOtherHears : null;
    extras.meToo = make('meToo', hearing.meChecked, meDisabled, meDim, meDisabled ? blockedWholeSystem : null, null, hearing.toggleMe);
    if (hasVirtualBus) {
      // While my side only transcribes, Passthrough stands alone, by its own switch and volume (spec §6.7, owner): it
      // is not dim then, else I would be silent to the meeting. With my side on it still needs the other side hearing.
      const passDim = !myLegRuns ? notInMode : mineOn && !otherOn ? needsOtherHears : null;
      extras.passthrough = make('passthrough', isRealVoicePassthroughEnabled || pushToTranslate, pushToTranslate, passDim,
        pushToTranslate ? passthroughManaged : null, pushToTranslate ? passthroughManaged : null, () => {
          if (pushToTranslate) return;
          toggleRealVoicePassthrough();
          trackEvent('audio_passthrough_toggled', { enabled: !isRealVoicePassthroughEnabled, volume_level: realVoicePassthroughVolume });
        });
    }
  }

  const themDim = !theirLegRuns ? notInMode : recaptured ? blockedWholeSystem : !theirsOn ? onlyTranscribes : null;
  const themDisabled = themLocked || recaptured || !participantOffered || speech !== 'optional';
  const lock = hearLock(hearing);
  const iHear = make('iHear', themOn, themDisabled, themDim,
    lock === 'run' ? lockedByRun
      : lock === 'not-offered' ? t('audioPanel.iHearNotOffered', "This service does not speak the other side's translation.")
        : lock === 'whole-system' ? blockedWholeSystem : serviceRule(),
    themLocked ? lockedByRun : null, hearing.toggleThem);

  // Notes live in History, which stays open in a session: never locked or dim. Only where the notes card is.
  if (isElectron()) {
    extras.liveNotes = { id: 'liveNotes', on: notes.live.on, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: notes.live.flip };
    extras.notesAfter = { id: 'notesAfter', on: notes.after.on, disabled: false, dim: false, reason: null, blocked: null, row: { greyed: null, title: null }, flip: notes.after.flip };
  }

  return { switches: { translateSpeaker, translateParticipant, otherHears, reviewSpeech, iHear, ...extras }, consent: notes.consent };
}
