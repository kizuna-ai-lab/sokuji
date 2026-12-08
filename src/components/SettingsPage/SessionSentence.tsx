// src/components/SettingsPage/SessionSentence.tsx
//
// The sentence at the top of "Session and audio": the languages and who hears and who reads, in words. It sits above
// the two tabs because it belongs to both (owner, 2026-12-08); the Line-up tab's speech stage reads the same choices.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { presentProviders } from '../../providers/registry';
import { useMode } from '../../stores/audioStore';
import { useTranscriptionOnly } from '../../stores/lineUpStore';
import { useNavigateToSettings, useTextOnly } from '../../stores/settingsStore';
import { ProviderLanguages } from '../providers/ProviderLanguages';
import type { ReceiveChoice } from '../providers/LanguagePairSection';
import { useHearingRows } from '../MainPanel/useHearingRows';
import { wholeSystemConflict } from './SessionFlow';
import { useSessionSwitches } from './sessionSwitches';

/**
 * Who hears and who reads (owner, 2026-11-18, design 1): the sentence's words are the audio page's two switches, by
 * the same rules (useHearingRows); the speech stage is used only while a running leg is read aloud.
 */
export function useReceiveChoices(locked: boolean) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const hearing = useHearingRows(locked);

  // What each hear-or-read word shows and why it cannot be changed: the Audio page's switches, by one rule
  // (`useSessionSwitches`).
  const { switches } = useSessionSwitches(locked);
  const other = switches.otherHears!;
  const them = switches.iHear!;
  const theirs: ReceiveChoice = {
    hears: other.on,
    onChange: (hears) => { if (hears !== other.on) other.flip(); },
    blocked: other.blocked,
  };
  const mine: ReceiveChoice = {
    hears: them.on,
    onChange: (hears) => { if (hears !== them.on) them.flip(); },
    blocked: them.blocked,
    // The greyed word is fixed where it comes from: the other side's source (spec §7.1, owner, 2026-12-08).
    go: wholeSystemConflict(hearing, locked) === 'none' ? undefined : {
      label: t('settingsPage.flow.changeTheirAudio', "Change the other side's audio"),
      onGo: () => navigateToSettings('participant-source'),
    },
  };
  const openAudio = (side: 'theirs' | 'mine') => navigateToSettings(side === 'mine' ? 'speech-i-hear' : 'speech-other-hears');
  return { hearing, theirs, mine, openAudio };
}

export function SessionSentence({ locked }: { locked: boolean }) {
  const providers = useMemo(() => presentProviders(), []);
  const mode = useMode();
  const textOnly = useTextOnly();
  // Translate off: the sentence keeps only who speaks what (owner, 2026-12-08).
  const transcriptionOnly = useTranscriptionOnly();
  const { theirs, mine, openAudio } = useReceiveChoices(locked);
  // The box the sentence's styles are scoped to (SettingsPage.scss `.session-sentence`).
  return (
    <div className="session-sentence">
      <ProviderLanguages
        providers={providers}
        disabled={locked}
        sentence={{ mode, textOnly, transcriptionOnly }}
        heading={false}
        receive={{ theirs, mine, onOpenAudio: openAudio }}
      />
    </div>
  );
}
