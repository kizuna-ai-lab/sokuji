import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { currentAuth } from '../../app/currentAuth';
import { BILLING_ORG_PATH, BILLING_PATH, openSitePage } from '../../lib/auth/openSitePage';
import { refreshSession } from '../../lib/auth/refreshSession';
import { reportWarning } from '../../lib/diagnostics/report';
import { actionForCode, actionLabel, signedInTarget, type NoticeActionSpec } from '../../lib/view/noticeActions';
import { noticeText, type NoticeWords } from '../../lib/view/noticeText';
import { useNavigateToSettings, useSetAuthOverlay } from '../../stores/settingsStore';
import { isElectron } from '../../utils/environment';
import { openTtsSlot } from '../providers/openTtsSlot';

/** A notice of a run, or why one cannot start, in the words and with the way out the conversation page gives it. */
export function TrialNotice({ notice, tone = 'error' }: { notice: NoticeWords; tone?: 'error' | 'reason' }) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const setAuthOverlay = useSetAuthOverlay();
  const run = (spec: NoticeActionSpec): (() => void) | null => {
    switch (spec.kind) {
      case 'settings': return () => navigateToSettings(spec.target);
      case 'engine-slot': return () => openTtsSlot(spec.leg);
      case 'sign-in': return () => {
        const row = signedInTarget(spec, currentAuth()?.signedIn === true);
        if (row) navigateToSettings(row);
        else setAuthOverlay('sign-in');
      };
      case 'top-up': return () => {
        openSitePage(spec.subject === 'organization' ? BILLING_ORG_PATH : BILLING_PATH, {
          signedIn: currentAuth()?.signedIn === true,
          onSessionExpired: () => {
            refreshSession();
            setAuthOverlay('sign-in', 'session_expired');
          },
        }).catch((e: unknown) => reportWarning('TrialNotice', 'Could not open the billing page.', { cause: e }));
      };
      case 'windows-settings': return isElectron() ? () => { void window.electron.invoke('open-windows-settings', spec.page); } : null;
      // The permission's own dialog belongs to the conversation page; the notice's words say where to go.
      default: return null;
    }
  };
  const spec = actionForCode(notice.code, notice.params);
  const act = spec && run(spec);
  const label = spec && actionLabel(spec);
  return (
    <div className={`trial-note trial-note--${tone}`} role="status">
      <CircleAlert size={14} aria-hidden="true" />
      <span>{noticeText(t, notice)}</span>
      {act && label && <button type="button" className="trial-link" onClick={act}>{t(label.key, label.fallback)}</button>}
    </div>
  );
}
