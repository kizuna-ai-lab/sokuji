/** What the user has to know about where the keys are kept: they cannot be read now, a change was not
 * stored, or nothing protects them. What the system refused it is asked again about only after a restart. */
import { useTranslation } from 'react-i18next';
import { retryKeys } from '../../lib/keys/migrate';
import { PROVIDERS } from '../../providers/registry';
import { useKeyStore } from '../../stores/keyStore';

/** The system asks again about its keychain only in a new run of the app. */
function restart(): void {
  void window.electron?.invoke('relaunch-app').catch(() => {});
}

export function VaultNotice() {
  const { t } = useTranslation();
  const state = useKeyStore((s) => s.state);
  const refusedBySystem = useKeyStore((s) => s.refusedBySystem);
  const protection = useKeyStore((s) => s.protection);
  const unsaved = useKeyStore((s) => s.unsaved);
  const unreadable = state === 'unreadable';
  if (!unreadable && !unsaved && !(state === 'ok' && protection === 'none')) return null;
  // Asked again, the system would answer as it did: only a restart asks it.
  const restarts = refusedBySystem && typeof window.electron?.invoke === 'function';
  return (
    <div className="accounts-vault" role="status">
      <p className="accounts-vault__text">
        {unsaved
          ? refusedBySystem
            ? t('settingsPage.accounts.vaultUnsavedRefused', "Your last change to the keys could not be saved: the system's keychain is locked or refused. If you close Sokuji now, it is lost.")
            : t('settingsPage.accounts.vaultUnsaved', 'Your last change to the keys could not be saved. If you close Sokuji now, it is lost.')
          : unreadable
            ? refusedBySystem
              ? t('settingsPage.accounts.vaultUnreadable', "Your saved keys could not be read: the system's keychain is locked or refused. They are still there.")
              : t('settingsPage.accounts.vaultUnreadableOther', 'Your saved keys could not be read. They are still there.')
            : t('settingsPage.accounts.vaultUnprotected', 'This computer has no keyring, so the keys saved here are not protected by the system.')}
        {(unsaved || unreadable) && restarts && ` ${t('settingsPage.accounts.vaultAskedAtRestart', 'The system is asked again when Sokuji restarts.')}`}
      </p>
      {(unsaved || unreadable) && (restarts
        ? (
          <button type="button" className="accounts-row__toggle" onClick={restart}>
            {t('settingsPage.accounts.vaultRestart', 'Restart Sokuji')}
          </button>
        ) : (
          <button type="button" className="accounts-row__toggle" onClick={() => void retryKeys(PROVIDERS)}>
            {t('settingsPage.accounts.vaultRetry', 'Try again')}
          </button>
        ))}
    </div>
  );
}
