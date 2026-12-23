/** What the user has to know about where the keys are kept: they cannot be read now, a change was not
 * stored, or nothing protects them. */
import { useTranslation } from 'react-i18next';
import { retryKeys } from '../../lib/keys/migrate';
import { PROVIDERS } from '../../providers/registry';
import { landVault, useKeyStore } from '../../stores/keyStore';

export function VaultNotice() {
  const { t } = useTranslation();
  const state = useKeyStore((s) => s.state);
  const refusedBySystem = useKeyStore((s) => s.refusedBySystem);
  const protection = useKeyStore((s) => s.protection);
  const unsaved = useKeyStore((s) => s.unsaved);
  const unreadable = state === 'unreadable';
  if (!unreadable && !unsaved && !(state === 'ok' && protection === 'none')) return null;
  return (
    <div className="accounts-vault" role="status">
      <p className="accounts-vault__text">
        {unsaved
          ? t('settingsPage.accounts.vaultUnsaved', 'Your last change to the keys could not be saved. If you close Sokuji now, it is lost.')
          : unreadable
            ? refusedBySystem
              ? t('settingsPage.accounts.vaultUnreadable', "Your saved keys could not be read: the system's keychain is locked or refused. They are still there.")
              : t('settingsPage.accounts.vaultUnreadableOther', 'Your saved keys could not be read. They are still there.')
            : t('settingsPage.accounts.vaultUnprotected', 'This computer has no keyring, so the keys saved here are not protected by the system.')}
      </p>
      {(unsaved || unreadable) && (
        <button type="button" className="accounts-row__toggle" onClick={() => void (unsaved ? landVault() : retryKeys(PROVIDERS))}>
          {t('settingsPage.accounts.vaultRetry', 'Try again')}
        </button>
      )}
    </div>
  );
}
