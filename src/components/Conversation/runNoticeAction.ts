import { currentAuth } from '../../app/currentAuth';
import type { AnalyticsEvents } from '../../lib/analytics';
import { BILLING_ORG_PATH, BILLING_PATH, openSitePage } from '../../lib/auth/openSitePage';
import { refreshSession } from '../../lib/auth/refreshSession';
import { reportWarning } from '../../lib/diagnostics/report';
import { signedInTarget, type NoticeActionSpec } from '../../lib/view/noticeActions';
import type { useSetAuthOverlay } from '../../stores/settingsStore';
import { isElectron } from '../../utils/environment';
import { openTtsSlot } from '../providers/openTtsSlot';

/** What a notice offers that works from any page; the rest opens something the conversation page holds. */
export type PageFreeAction = Exclude<NoticeActionSpec, { kind: 'system-settings' | 'open-history' }>;

export interface NoticeActionDeps {
  /** Where the button was, for the analytics. */
  from: 'status_line' | 'notice';
  /** Who reports a failure. */
  reporter: string;
  navigateToSettings(target: string): void;
  setAuthOverlay: ReturnType<typeof useSetAuthOverlay>;
  trackEvent<T extends keyof AnalyticsEvents>(name: T, properties: AnalyticsEvents[T]): void;
}

export function runNoticeAction(spec: PageFreeAction, { from, reporter, navigateToSettings, setAuthOverlay, trackEvent }: NoticeActionDeps): void {
  switch (spec.kind) {
    case 'settings': navigateToSettings(spec.target); return;
    case 'top-up':
      // Straight to the billing page, signed in (the owner's call, 2026-11-23): it used to open the account
      // popover, where Top up had to be clicked a second time.
      trackEvent('top_up_clicked', { source: from });
      // An organization's owner lands on the organization's wallet.
      openSitePage(spec.subject === 'organization' ? BILLING_ORG_PATH : BILLING_PATH, {
        signedIn: currentAuth()?.signedIn === true,
        onSessionExpired: () => {
          trackEvent('session_expired_detected', { source: 'one_time_token' });
          // As the popover does: the session is re-checked, so nothing goes on claiming to be signed in.
          refreshSession();
          setAuthOverlay('sign-in', 'session_expired');
        },
      }).catch((e: unknown) => reportWarning(reporter, 'Could not open the billing page.', { cause: e }));
      return;
    case 'sign-in': {
      // Signed out: the sign-in itself. Signed in and still refused: the account row of the provider it is about.
      const row = signedInTarget(spec, currentAuth()?.signedIn === true);
      if (row) navigateToSettings(row);
      else setAuthOverlay('sign-in');
      return;
    }
    case 'show-in-folder': if (isElectron()) void window.electron.invoke('open-directory', spec.dir); return;
    case 'engine-slot': openTtsSlot(spec.leg); return;
    case 'windows-settings': if (isElectron()) void window.electron.invoke('open-windows-settings', spec.page); return;
    default: { const _exhaustive: never = spec; return _exhaustive; }
  }
}
