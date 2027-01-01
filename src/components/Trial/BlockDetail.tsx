import { Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LatencyGoverns } from '../../lib/run/types';
import type { Timeline } from '../../lib/trial/timeline';
import type { Try } from '../../lib/trial/types';
import { useNavigateToSettings } from '../../stores/settingsStore';
import { isResult, type Item } from './timelineItems';
import { settingBehind } from './useTrial';
import { blockReason, blockTitle, cutReason, cutTitle } from './words';

/** The line under the timeline: what the picked block or cut is, its two texts, and the setting that changes it. */
export function BlockDetail({ t: shown, timeline, item }: { t: Try; timeline: Timeline; item: Item | null }) {
  const { t, i18n } = useTranslation();
  if (!item) {
    return (
      <div className="trial-detail" data-testid="trial-detail">
        <p className="trial-detail__why">
          {timeline.kind === 'stream' && `${t('trial.detail.stream', 'This service translates while you speak and never cuts, so there are no cut lines and no queue.')} `}
          {t('trial.detail.none', 'Click a block or a line to see what it is, and whether a setting changes it.')}
        </p>
      </div>
    );
  }
  let title: string;
  let why: string | null;
  let texts: { source?: string; target?: string } | undefined;
  let governs: LatencyGoverns | null;
  let release = false;
  if (item.kind === 'cut') {
    const { cut } = item;
    title = cutTitle(t, i18n.language, cut);
    why = cutReason(t, cut);
    texts = timeline.rows.find((row) => row.ref === cut.row);
    governs = cut.kind === 'service' && shown.plan.tunes.includes('cut') ? 'cut' : null;
  } else {
    const { block, released } = item;
    title = blockTitle(t, i18n.language, block, released);
    why = blockReason(t, block, released);
    texts = block;
    governs = block.governs ?? null;
    release = released && block.part === 'cut-wait';
  }
  return (
    <div className="trial-detail" data-testid="trial-detail" aria-live="polite">
      <p className="trial-detail__title">{title}</p>
      {why && <p className="trial-detail__why">{why}</p>}
      {texts?.source?.trim() && <p className="trial-detail__text" dir="auto">{texts.source.trim()}</p>}
      {texts?.target?.trim() && <p className="trial-detail__text" dir="auto">{texts.target.trim()}</p>}
      {governs
        ? <SettingLink t={shown} governs={governs} release={release} />
        : item.kind === 'block' && !isResult(item.block.lane) && <p className="trial-detail__why">{t('trial.detail.fixed', 'No setting changes this. Another model or service may be faster.')}</p>}
    </div>
  );
}

function SettingLink({ t: shown, governs, release }: { t: Try; governs: LatencyGoverns; release: boolean }) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const setting = settingBehind(shown, governs, release);
  if (!setting) return <p className="trial-detail__why">{t('trial.detail.settingGone', 'A setting changed this in that try. The services chosen now do not use it.')}</p>;
  return (
    <button type="button" className="trial-link" onClick={() => navigateToSettings(setting.target)}>
      <Settings2 size={14} aria-hidden="true" />
      {t('trial.detail.openSetting', 'Open the setting: {{setting}}', { setting: t(setting.labelKey) })}
    </button>
  );
}
