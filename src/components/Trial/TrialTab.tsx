/**
 * The Trial tab of Session and audio: say something once, and see on one timeline where the time went. It shows what
 * the page's trial holds (`useTrial.ts`) and keeps nothing itself, so another tab can be opened meanwhile.
 */
import { ZoomIn, ZoomOut } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { realClock } from '../../lib/contract/clock';
import { numbersOf } from '../../lib/trial/numbers';
import type { Timeline as TrialTimeline } from '../../lib/trial/timeline';
import type { Try } from '../../lib/trial/types';
import { BlockDetail } from './BlockDetail';
import { ListenButton, ListenNotes, useListen } from './Listen';
import { leadOf, without } from './lead';
import { NextStep, useNextStep } from './NextStep';
import { Timeline } from './Timeline';
import { BAR_MS, peaksOf } from './peaks';
import { endOf, itemsOf } from './timelineItems';
import { TriesTable } from './TriesTable';
import { Note, TrialControls, useKeptFocus } from './TrialControls';
import { TrialNotice } from './TrialNotice';
import { numberOf, timelineOf, tryBefore, useShownTry, useTrialNow, useTrialSide, useTrialState, useTrialView } from './useTrial';
import { useTimelineScale } from './useTimelineScale';
import { seconds } from './words';
import './Trial.scss';

export function TrialTab() {
  const { t } = useTranslation();
  const shown = useShownTry();
  const { tries, recording, failure } = useTrialState();
  const next = useNextStep();
  const focus = useKeptFocus();
  const newest = tries[tries.length - 1]?.id;
  const show = (tryId: number) => {
    useTrialView.setState({ shown: { tryId, newest: newest! } });
    // The table can be a page below it.
    document.querySelector('.trial-try')?.scrollIntoView?.({ block: 'nearest' });
  };
  return (
    <div className="config-section trial-tab" id="trial-section">
      <p className="settings-page__intro">{t('trial.intro', 'Record something once and see where the delay comes from. Then change a setting and run the same recording again.')}</p>
      <TrialControls focus={focus} main={next === null || next.kind === 'none'} />
      {failure && <TrialNotice notice={failure} />}
      {/* No component is given the recording itself: React's development build reads every sample of a changed prop. */}
      {shown && <TryView t={shown.t} running={shown.running} timeline={timelineOf(shown.t, shown.recording)} said={peaksOf(shown.recording)} />}
      {next && <NextStep key={next.t.id} next={next} other={shown?.t.id !== next.t.id} focus={focus} />}
      {(tries.length > 0 || recording) && <TriesTable shownId={shown?.t.id ?? null} onShow={show} focus={focus} />}
      <Cost />
      <p className="trial-foot">{t('trial.foot', 'Nobody in a meeting hears a trial. The recording stays in memory and is gone when the app closes. The delay your meeting app adds is not measured here.')}</p>
    </div>
  );
}

/** What a try costs, where a service is paid for: said before the first one, and as long as it is so. */
function Cost() {
  const { t } = useTranslation();
  const billed = useTrialNow(useTrialSide().side)?.billed ?? 'no';
  if (billed === 'no') return null;
  return (
    <p className="trial-foot">{billed === 'twice'
      ? t('trial.cost.twice', 'Each try is billed like a session of the same length, once for each side: both are connected.')
      : t('trial.cost.once', 'Each try is billed like a session of the same length.')}</p>
  );
}

/** One try: its numbers, its timeline, and what was picked on it. */
function TryView({ t: shown, running, timeline: whole, said: recorded }: { t: Try; running: boolean; timeline: TrialTimeline; said: readonly number[] }) {
  const { t } = useTranslation();
  const { tries, recordings } = useTrialState();
  const picked = useTrialView((s) => s.picked);
  const scroller = useRef<HTMLDivElement>(null);
  // From here on 0 is where the speech begins.
  const leadMs = useMemo(() => leadOf(whole), [whole]);
  const timeline = useMemo(() => without(leadMs, whole), [leadMs, whole]);
  const said = useMemo(() => recorded.slice(leadMs / BAR_MS), [leadMs, recorded]);
  const items = useMemo(() => itemsOf(timeline, leadMs), [timeline, leadMs]);
  const last = tryBefore(shown, tries);
  const lastRecording = last && recordings.find((r) => r.id === last.recordingId);
  const before = useMemo(() => (last && lastRecording ? { t: last, timeline: without(leadMs, timelineOf(last, lastRecording)) } : null), [last, lastRecording, leadMs]);
  const recordingMs = said.length * BAR_MS;
  const lengthMs = Math.max(running ? timeline.lengthMs : endOf(timeline, recordingMs), before ? endOf(before.timeline, recordingMs) : 0);
  const scale = useTimelineScale(scroller, lengthMs, running, useTrialView((s) => (s.zoom?.tryId === shown.id ? s.zoom.to : null)));
  const { other } = scale;
  const key = picked?.tryId === shown.id ? picked.key : null;
  const item = items.find((i) => i.key === key) ?? null;
  const pick = useMemo(() => (next: string) => useTrialView.setState({ picked: { tryId: shown.id, key: next } }), [shown.id]);
  const sound = useListen(shown, leadMs);
  // A try in which nothing was heard has nothing to hear.
  const listen = !running && shown.played?.length ? sound : null;
  return (
    <section className="trial-try">
      <div className="trial-head">
        {listen && <ListenButton listen={listen} />}
        <p className="trial-head__numbers" data-testid="trial-numbers">
          <strong>{running ? t('trial.numbers.soFar', 'So far:') : tries.length > 1 ? t('trial.numbers.try', 'Try {{n}}:', { n: numberOf(shown.id) }) : t('trial.numbers.this', 'This try:')}</strong>{' '}
          <NumbersLine timeline={timeline} t={shown} running={running} />
        </p>
        {other && (
          <button type="button" className="trial-btn" onClick={() => useTrialView.setState({ zoom: { tryId: shown.id, to: other } })}>
            {other === 'near' ? <ZoomIn size={14} aria-hidden="true" /> : <ZoomOut size={14} aria-hidden="true" />}
            {other === 'near' ? t('trial.zoomIn', 'Zoom in') : t('trial.zoomOut', 'Zoom out')}
          </button>
        )}
      </div>
      {!running && <Doubts t={shown} />}
      {!running && <ListenNotes t={shown} listen={listen} />}
      <Timeline t={shown} leadMs={leadMs} said={said} timeline={timeline} items={items} before={before}
        lengthMs={lengthMs} scale={scale} scroller={scroller}
        nowMs={running ? realClock.now() - shown.startedAt + shown.chunkMs - leadMs : null} picked={key} onPick={pick} listen={listen} />
      <Legend timeline={timeline} t={shown} />
      <BlockDetail t={shown} timeline={timeline} item={item} listen={listen} />
    </section>
  );
}

function NumbersLine({ timeline, t: { side, end }, running }: { timeline: TrialTimeline; t: Try; running: boolean }) {
  const { t, i18n } = useTranslation();
  const numbers = useMemo(() => numbersOf(timeline), [timeline]);
  const heard = timeline.lanes.includes('heard');
  const mine = side === 'speaker';
  const n = (ms: number) => seconds(ms, i18n.language);
  const { firstMs, averageMs, about, longestGapMs, afterReleaseMs, afterStopMs } = numbers;
  const said: string[] = [];
  if (firstMs !== null) said.push(heard ? t('trial.numbers.firstSound', 'first sound after {{n}} s', { n: n(firstMs) }) : t('trial.numbers.firstText', 'first text shown after {{n}} s', { n: n(firstMs) }));
  if (averageMs !== null) {
    if (heard) said.push(about ? t('trial.numbers.averageAbout', 'about {{n}} s on average until heard', { n: n(averageMs) }) : t('trial.numbers.average', '{{n}} s on average until heard', { n: n(averageMs) }));
    else said.push(about ? t('trial.numbers.averageShownAbout', 'about {{n}} s on average until shown', { n: n(averageMs) }) : t('trial.numbers.averageShown', '{{n}} s on average until shown', { n: n(averageMs) }));
  }
  if (longestGapMs !== null) said.push(t('trial.numbers.gap', 'longest silence in between {{n}} s', { n: n(longestGapMs) }));
  if (afterReleaseMs !== null) said.push(t('trial.numbers.afterRelease', '{{n}} s after you let go', { n: n(afterReleaseMs) }));
  // Of a try that was cut short it would only say when.
  if (afterStopMs !== null && !running && end === 'quiet') said.push(mine ? t('trial.numbers.afterStopMine', '{{n}} s more after you stop', { n: n(afterStopMs) }) : t('trial.numbers.afterStopTheirs', '{{n}} s more after they stop', { n: n(afterStopMs) }));
  if (said.length > 0) return <>{said.join(t('trial.numbers.separator', ', '))}</>;
  if (running) return <>{t('trial.numbers.nothingYet', 'nothing translated yet')}</>;
  return <>{heard ? t('trial.numbers.noneHeard', 'No translation was heard, so there are no numbers.') : t('trial.numbers.noneShown', 'No translation was shown, so there are no numbers.')}</>;
}

/** What makes a finished try's numbers doubtful, or why it ended early. */
function Doubts({ t: shown }: { t: Try }) {
  const { t } = useTranslation();
  return (
    <>
      {shown.notice && <TrialNotice notice={shown.notice} />}
      {shown.end === 'failed' && !shown.notice && <Note tone="error">{t('trial.end.failed', 'The connection ended before the try was over. What came until then is shown.')}</Note>}
      {shown.end === 'limit' && <Note tone="reason">{t('trial.end.limit', 'Not finished: two minutes after the recording the translation was still going on.')}</Note>}
      {shown.disturbed === 'late' && <Note tone="reason">{t('trial.disturbed.late', 'Disturbed: this computer was busy, so the times may be wrong. Try again.')}</Note>}
      {shown.disturbed === 'reconnect' && <Note tone="reason">{t('trial.disturbed.reconnect', 'Disturbed: the connection dropped and came back, so the times may be wrong. Try again.')}</Note>}
    </>
  );
}

/** The colours and lines in words, those that are there. */
function Legend({ timeline: { blocks, cuts, held }, t: { plan } }: { timeline: TrialTimeline; t: Try }) {
  const { t } = useTranslation();
  const exact = cuts.some((c) => c.kind === 'service' && !c.about);
  const about = cuts.some((c) => c.kind === 'service' && c.about);
  const tunableCut = plan.tunes.includes('cut') ? ' trial-legend__line--tunable' : '';
  return (
    <ul className="trial-legend">
      {blocks.some((b) => b.governs) && <li><i className="trial-legend__box trial-legend__box--tunable" aria-hidden="true" />{t('trial.tunable', 'A setting changes this wait')}</li>}
      {exact && <li><i className={`trial-legend__line${tunableCut}`} aria-hidden="true" />{t('trial.legend.cut', 'The service cut here')}</li>}
      {about && <li><i className={`trial-legend__line trial-legend__line--about${tunableCut}`} aria-hidden="true" />{t('trial.legend.cutAbout', 'The service cut about here')}</li>}
      {cuts.some((c) => c.kind === 'release') && <li><i className="trial-legend__line trial-legend__line--release" aria-hidden="true" />{t('trial.legend.release', 'You let go')}</li>}
      {held.length > 0 && <li><i className="trial-legend__box trial-legend__box--held" aria-hidden="true" />{t('trial.legend.held', 'You were holding')}</li>}
      {blocks.some((b) => b.original) && <li><i className="trial-legend__box trial-legend__box--original" aria-hidden="true" />{t('trial.legend.original', 'Your own voice, not translated')}</li>}
    </ul>
  );
}
