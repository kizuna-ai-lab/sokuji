/** What the user has to know about where the keys are kept: they cannot be read now, or nothing protects them. */
import { useTranslation } from 'react-i18next';
import { retryVault, useKeyStore } from '../../stores/keyStore';

export function VaultNotice() {
  const { t } = useTranslation();
  const state = useKeyStore((s) => s.state);
  const protection = useKeyStore((s) => s.protection);
  const unreadable = state === 'unreadable';
  if (!unreadable && !(state === 'ok' && protection === 'none')) return null;
  return (
    <div className="accounts-vault" role="status">
      <p className="accounts-vault__text">
        {unreadable
          ? t('settingsPage.accounts.vaultUnreadable', "Your saved keys could not be read: the system's keychain is locked or refused. They are still there.")
          : t('settingsPage.accounts.vaultUnprotected', 'This computer has no keyring, so the keys saved here are not protected by the system.')}
      </p>
      {unreadable && (
        <button type="button" className="accounts-row__toggle" onClick={() => void retryVault()}>
          {t('settingsPage.accounts.vaultRetry', 'Try again')}
        </button>
      )}
    </div>
  );
}
