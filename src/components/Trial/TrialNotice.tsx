import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAnalytics } from '../../lib/analytics';
import { actionForCode, actionLabel } from '../../lib/view/noticeActions';
import { noticeText, type NoticeWords } from '../../lib/view/noticeText';
import { useNavigateToSettings, useSetAuthOverlay } from '../../stores/settingsStore';
import { isElectron } from '../../utils/environment';
import { runNoticeAction } from '../Conversation/runNoticeAction';

/** A notice of a run, or why one cannot start, in the words and with the way out the conversation page gives it. */
export function TrialNotice({ notice, tone = 'error' }: { notice: NoticeWords; tone?: 'error' | 'reason' }) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const setAuthOverlay = useSetAuthOverlay();
  const { trackEvent } = useAnalytics();
  const spec = actionForCode(notice.code, notice.params);
  // A permission's own dialog and the record in History belong to the conversation page; the words say where to go.
  const here = spec && spec.kind !== 'system-settings' && spec.kind !== 'open-history' && (spec.kind !== 'windows-settings' || isElectron()) ? spec : null;
  const label = here && actionLabel(here);
  return (
    <div className={`trial-note trial-note--${tone}`} role="status">
      <CircleAlert size={14} aria-hidden="true" />
      <span>{noticeText(t, notice)}</span>
      {here && label && (
        <button type="button" className="trial-link" onClick={() => runNoticeAction(here, { from: 'notice', reporter: 'TrialNotice', navigateToSettings, setAuthOverlay, trackEvent })}>
          {t(label.key, label.fallback)}
        </button>
      )}
    </div>
  );
}
