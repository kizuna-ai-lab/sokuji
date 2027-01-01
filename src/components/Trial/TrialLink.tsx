import { Timer } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigateToSettings } from '../../stores/settingsStore';
import './TrialLink.scss';

/** Beside the settings that decide the delay: the way to the Trial tab, where their effect can be seen. */
export function TrialLink() {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  return (
    <button type="button" className="trial-way" onClick={() => navigateToSettings('trial')}
      title={t('trial.link.what', 'Trial: see where the delay comes from')} aria-label={t('trial.link.what', 'Trial: see where the delay comes from')}>
      <Timer size={12} aria-hidden="true" />{t('trial.title', 'Trial')}
    </button>
  );
}
