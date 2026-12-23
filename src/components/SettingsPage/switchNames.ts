// src/components/SettingsPage/switchNames.ts
//
// What each session switch is called, in one place: the drawing, the narrow window's list and today's rows name them
// alike.
import { useTranslation } from 'react-i18next';
import { useLanguageLabel } from '../../lib/language/useLanguageLabel';
import { AUTO } from '../../lib/provider/languages';
import type { SwitchId } from './sessionSwitches';

export function useSwitchNames(): Record<SwitchId, string> {
  const { t } = useTranslation();
  return {
    // Each side's Translate switch stands in its own side's row or group, which says whose it is.
    translateSpeaker: t('settingsPage.audio.flow.translate', 'Translate'),
    translateParticipant: t('settingsPage.audio.flow.translate', 'Translate'),
    otherHears: t('settingsPage.audio.flow.switchOtherHears', 'The other side hears'),
    reviewSpeech: t('simpleConfig.reviewSpeech', 'Review before speaking'),
    iHear: t('settingsPage.audio.flow.switchIHear', 'I hear'),
    meToo: t('audioPanel.meToo', 'I hear it too'),
    passthrough: t('audioPanel.realVoicePassthrough', 'Passthrough'),
    liveNotes: t('settingsPage.audio.flow.switchLive', 'Live'),
    notesAfter: t('settingsPage.audio.flow.switchAfter', 'After'),
  };
}

/**
 * Face to face, a row picks where one language's translation plays — the adapter routes by the translation's
 * language — so it is named by that language. An auto source names no language (Both refuses it at start anyway):
 * the generic name stays. `named` says whether a code is named so. `languageName` is returned for a reader that
 * must redraw when the language labels change.
 */
export function usePlaysOn(faceToFace: boolean) {
  const { t } = useTranslation();
  const languageName = useLanguageLabel();
  const named = (code: string | null): code is string => faceToFace && code !== null && code !== AUTO;
  const playsOn = (code: string | null, fallback: string) => (named(code)
    ? t('audioPanel.playsOn', '{{language}} translation plays on', { language: languageName(code) })
    : fallback);
  return { named, playsOn, languageName };
}
