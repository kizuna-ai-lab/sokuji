import { LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Row } from '../../lib/projection/types';

/**
 * Under a translation that polish rewrites (`optimizeSpeech`): "Polishing" while it runs, then the translation as it
 * came, in small type under the polished one. Nothing when polish kept the words or never ran.
 */
export function PolishLine({ row }: { row: Row }) {
  const { t } = useTranslation();
  if (row.polishing) {
    return (
      <div className="row-polish row-polish--polishing">
        <span className="speech-review__state speech-review__state--polishing">
          <LoaderCircle size={13} aria-hidden="true" />
          <span className="speech-review__state-label">{t('mainPanel.polishing', 'Polishing')}</span>
        </span>
      </div>
    );
  }
  if (row.polishedFrom === undefined) return null;
  return (
    <p className="row-polish row-polish--original">
      <span className="row-polish__label">{t('mainPanel.polishedFrom', 'Original translation')}</span>
      <span className="row-polish__text" dir="auto">{row.polishedFrom}</span>
    </p>
  );
}
