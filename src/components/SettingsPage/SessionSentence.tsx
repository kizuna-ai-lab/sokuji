// src/components/SettingsPage/SessionSentence.tsx
//
// The sentence at the top of "Session and audio": the languages and who hears and who reads, in words. It sits above
// the two tabs because it belongs to both (owner, 2026-12-08); the Line-up tab's speech stage reads the same choices.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { presentProviders } from '../../providers/registry';
import { useMode } from '../../stores/audioStore';
import { useNavigateToSettings, useSetTextOnly, useTextOnly } from '../../stores/settingsStore';
import { ProviderLanguages } from '../providers/ProviderLanguages';
import type { ReceiveChoice } from '../providers/LanguagePairSection';
import { useHearingRows } from '../MainPanel/useHearingRows';

/**
 * Who hears and who reads (owner, 2026-11-18, design 1): the sentence's words are the audio page's two switches, by
 * the same rules (useHearingRows); the speech stage is used only while a running leg is read aloud.
 */
export function useReceiveChoices(locked: boolean) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const setTextOnly = useSetTextOnly();
  const hearing = useHearingRows(locked);

  // Why a hear-or-read word cannot be changed now: the Audio page's reasons, by useHearingRows' rules.
  const lockedByRun = () => t('audioPanel.rowLockedByRun', 'Fixed for this session; stop it to change.');
  const serviceRule = (): string | null => {
    if (hearing.speech === 'always') return t('audioPanel.otherHearsAlwaysSpeaks', 'This service always speaks.');
    if (hearing.speech === 'never') return t('audioPanel.otherHearsNeverSpeaks', 'This service never speaks.');
    return null;
  };
  const theirsBlocked = (): string | null => {
    if (locked) return lockedByRun();
    return serviceRule();
  };
  const mineBlocked = (): string | null => {
    if (hearing.themLocked) return lockedByRun();
    if (!hearing.participantOffered) return t('audioPanel.iHearNotOffered', "This service does not speak the other side's translation.");
    if (hearing.recaptured) return t('audioPanel.blockedWholeSystem', 'All system sound is being captured: these playback options are off, so the translation is not translated again.');
    return serviceRule();
  };
  const theirs: ReceiveChoice = {
    hears: hearing.otherOn,
    onChange: (hears) => { if (hears !== hearing.otherOn) setTextOnly(!hears); },
    blocked: theirsBlocked(),
  };
  const mine: ReceiveChoice = {
    hears: hearing.themOn,
    onChange: (hears) => { if (hears !== hearing.themOn) hearing.toggleThem(); },
    blocked: mineBlocked(),
  };
  const openAudio = (side: 'theirs' | 'mine') => navigateToSettings(side === 'mine' ? 'speech-i-hear' : 'speech-other-hears');
  return { hearing, theirs, mine, openAudio };
}

export function SessionSentence({ locked }: { locked: boolean }) {
  const providers = useMemo(() => presentProviders(), []);
  const mode = useMode();
  const textOnly = useTextOnly();
  const { theirs, mine, openAudio } = useReceiveChoices(locked);
  return (
    <ProviderLanguages
      providers={providers}
      disabled={locked}
      sentence={{ mode, textOnly }}
      heading={false}
      receive={{ theirs, mine, onOpenAudio: openAudio }}
    />
  );
}
