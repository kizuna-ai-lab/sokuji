import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { occupied } from '../../../app/occupied';

/** Why settings are locked, in words: the same locks hold during a session and while a latency trial runs, and each text names the one it is. */
export function useLockWords() {
  const { t } = useTranslation();
  const byTrial = useSyncExternalStore(occupied.subscribe, occupied.get) === 'trial';
  if (byTrial) {
    return {
      byTrial,
      fixed: t('trial.locked.fixed', 'Fixed while a trial runs.'),
      mode: t('trial.locked.mode', 'Mode is locked while a trial runs.'),
      presets: t('trial.locked.presets', "Presets can't be switched while a trial runs."),
      /** Null: each voice list has its own words for a session. */
      voice: t('trial.locked.voice', 'A trial is using this voice. End the trial before you delete it.') as string | null,
      category: {
        open: t('trial.locked.open', 'Changeable while a trial runs'),
        locked: t('trial.locked.all', 'Locked while a trial runs'),
        partly: t('trial.locked.partly', 'Partly locked while a trial runs'),
      },
    };
  }
  return {
    byTrial,
    fixed: t('audioPanel.rowLockedByRun', 'Fixed for this session; stop it to change.'),
    mode: t('modePicker.switchDisabled', 'Mode is locked during a session.'),
    presets: t('sessionPresets.locked', "Presets can't be switched during a session."),
    voice: null,
    category: {
      open: t('settingsPage.changeable', 'Changeable during a session'),
      locked: t('settingsPage.lockedNote', 'Locked during a session'),
      partly: t('settingsPage.partlyLocked', 'Partly locked during a session'),
    },
  };
}
