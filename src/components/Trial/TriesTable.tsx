/** The kept tries beside each other: what changed from one to the next, and what it did. */
import { Trash2 } from 'lucide-react';
import { Fragment, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { getAppTrial } from '../../app/trial';
import { RUN_STAGES } from '../../lib/lineup/types';
import { changesBetween } from '../../lib/trial/changes';
import { numbersOf, type Numbers } from '../../lib/trial/numbers';
import type { Timeline } from '../../lib/trial/timeline';
import type { Recording, Try, TryPlan } from '../../lib/trial/types';
import { leadOf } from './lead';
import { Actions, type KeptFocus } from './TrialControls';
import { forgetTries, letterOf, numberOf, timelineOf, useTrialState } from './useTrial';
import { seconds, serviceName, valueName } from './words';

const POLISH = 'shared.optimizeSpeechProvider';
const SPEED_MODE = 'playbackSpeedMode';

/** What `now` ran with that `last`, the try before it, did not. */
function changesOf(t: TFunction, language: string, last: Try, { side, plan: now }: Try): string[] {
  const was = last.plan;
  const out: string[] = [];
  if (side !== last.side) out.push(side === 'speaker' ? t('trial.side.mine', 'What I say') : t('trial.side.theirs', 'What the other side says'));

  const ran = RUN_STAGES.filter((stage) => now.stages[stage] !== '');
  const moved = ran.filter((stage) => now.stages[stage] !== was.stages[stage]);
  const nameAt = (stage: (typeof RUN_STAGES)[number]) => serviceName(t, now.stages[stage].split(':')[0]);
  if (moved.length === ran.length && new Set(moved.map(nameAt)).size === 1) out.push(t('trial.tries.service', 'Service: {{name}}', { name: nameAt(moved[0]) }));
  else for (const stage of moved) out.push(t('trial.tries.value', '{{setting}}: {{value}}', { setting: t(`settingsPage.lineup.stages.${stage}`), value: nameAt(stage) }));

  if (now.turnMode !== was.turnMode) {
    out.push(now.turnMode === 'auto' ? t('settings.auto', 'Auto') : now.turnMode === 'push-to-talk' ? t('settings.pushToTalk', 'Push-to-Talk') : t('settings.pushToTranslate', 'Push-to-Translate'));
  }
  if (now.speaks !== was.speaks && !moved.includes('speech')) out.push(now.speaks ? t('trial.tries.spoken', 'Spoken') : t('trial.tries.textOnly', 'Text only'));
  if (now.settings[SPEED_MODE] !== was.settings[SPEED_MODE]) out.push(now.settings[SPEED_MODE] === 'auto' ? t('audioPanel.speedAuto', 'Auto speed') : t('audioPanel.speedFixed', 'Fixed speed'));

  const { named, other } = changesBetween(was, now);
  for (const { id, to, described } of named) {
    out.push(t('trial.tries.value', '{{setting}}: {{value}}', { setting: t(described.labelKey), value: valueName(t, language, described.values, to, id === POLISH) }));
  }
  if (other) out.push(t('trial.tries.otherSettings', 'Other settings'));
  return out;
}

interface Row {
  own: Try;
  /** The try before it. */
  last: Try | null;
  letter: string;
  numbers: Numbers;
  /** It was cut short: the try before it of the same recording, as far as both ran, where that is less than one of them has. */
  beside: { id: number; numbers: Numbers; /** How long that stretch is, as the timeline counts it. */ firstMs: number; cutsOwn: boolean } | null;
}

/** How far along the timeline a try ran; one that ended by itself has nothing more to come. */
const ranTo = (t: Try): number => (t.end === 'quiet' ? Infinity : t.ranMs + t.chunkMs);
const goesPast = (timeline: Timeline, ms: number): boolean => timeline.blocks.some((b) => b.toMs > ms);

/** A finished try always has its full numbers. Only one that was cut short is compared over a shared stretch; a failed one is not compared. */
function rowOf(own: Try, i: number, tries: readonly Try[], recording: Recording): Row {
  const letter = letterOf(own.recordingId);
  const timeline = timelineOf(own, recording);
  const last = tries[i - 1] ?? null;
  const before = own.end === 'quiet' || own.end === 'failed' ? undefined
    : tries.slice(0, i).filter((t) => t.recordingId === own.recordingId && t.end !== 'failed').pop();
  if (before) {
    const its = timelineOf(before, recording);
    const untilMs = Math.min(ranTo(own), ranTo(before));
    const cutsOwn = goesPast(timeline, untilMs);
    if (cutsOwn || goesPast(its, untilMs)) return { own, last, letter, numbers: numbersOf(timeline, untilMs), beside: { id: before.id, numbers: numbersOf(its, untilMs), firstMs: untilMs - leadOf(timeline), cutsOwn } };
  }
  return { own, last, letter, numbers: numbersOf(timeline), beside: null };
}

const cuts = (plan: TryPlan) => !plan.streams;

export function TriesTable({ shownId, onShow, focus }: { shownId: number | null; onShow(tryId: number): void; focus: KeptFocus }) {
  const { t, i18n } = useTranslation();
  const { phase, tries, recordings } = useTrialState();
  const idle = phase === 'idle';
  const rows = useMemo(() => tries.flatMap((own, i) => {
    const recording = recordings.find((r: Recording) => r.id === own.recordingId);
    return recording ? [rowOf(own, i, tries, recording)] : [];
  }).reverse(), [tries, recordings]);

  const some = { cuts: tries.some(({ plan }) => cuts(plan)), streams: tries.some(({ plan }) => plan.streams), held: rows.some((r) => r.numbers.afterReleaseMs !== null) };
  const sides = new Set(tries.map((own) => own.side));
  const time = (ms: number | null): ReactNode => (ms === null ? '–' : t('trial.seconds', '{{n}} s', { n: seconds(ms, i18n.language) }));
  const doubt = ({ disturbed, end }: Try) => (disturbed ? t('trial.tries.disturbed', 'Disturbed')
    : end === 'quiet' ? null : end === 'stopped' ? t('trial.tries.stopped', 'Stopped early') : t('trial.tries.unfinished', 'Not finished'));

  /** Try, recording, and the numbers: without what changed. */
  const columns = 5 + Number(some.cuts) + Number(some.held);
  /** `whole`: it ended by itself, so that its end is known. */
  const figures = (plan: TryPlan, numbers: Numbers, whole: boolean) => (
    <>
      {some.cuts && <td>{cuts(plan) ? numbers.cuts : '–'}</td>}
      <td>{time(numbers.firstMs)}</td>
      <td>
        {plan.streams && some.cuts && numbers.longestGapMs !== null ? t('trial.tries.gapOf', 'silent for {{n}} s', { n: seconds(numbers.longestGapMs, i18n.language) })
          : plan.streams ? time(numbers.longestGapMs)
          : numbers.about && numbers.averageMs !== null ? t('trial.tries.about', 'about {{n}} s', { n: seconds(numbers.averageMs, i18n.language) })
          : time(numbers.averageMs)}
      </td>
      {some.held && <td>{time(numbers.afterReleaseMs)}</td>}
      <td>{time(whole ? numbers.afterStopMs : null)}</td>
    </>
  );

  return (
    <section className="trial-tries" aria-label={t('trial.tries.title', 'Tries')}>
      <div className="trial-tries__head">
        <h3 className="trial-title">{t('trial.tries.title', 'Tries')}</h3>
        <Actions focus={{ arrive: () => {}, leave: focus.leave }}>
          <button type="button" className="trial-btn" disabled={!idle} title={t('trial.tries.deleteWhat', 'Deletes the recordings and every try')}
            onClick={() => { getAppTrial().clear(); forgetTries(); }}>
            <Trash2 size={14} aria-hidden="true" />{t('trial.tries.delete', 'Delete')}
          </button>
        </Actions>
      </div>
      {rows.length > 0 && (
        // It scrolls sideways in a narrow window, also by the keyboard.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <div className="trial-tries__scroll" role="group" aria-label={t('trial.tries.title', 'Tries')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{t('trial.tries.try', 'Try')}</th>
                <th scope="col">{t('trial.tries.recording', 'Recording')}</th>
                <th scope="col" className="trial-tries__changed">{t('trial.tries.changed', 'What changed')}</th>
                {some.cuts && <th scope="col">{t('trial.tries.cuts', 'Cuts')}</th>}
                <th scope="col">{t('trial.tries.first', 'First translation')}</th>
                <th scope="col">{some.cuts ? t('trial.tries.average', 'Average') : t('trial.tries.gap', 'Longest silence')}</th>
                {some.held && <th scope="col">{t('trial.tries.afterRelease', 'After you let go')}</th>}
                <th scope="col">{sides.size > 1 ? t('trial.tries.afterStop', 'After the speech') : sides.has('participant') ? t('trial.tries.afterStopTheirs', 'After they stop') : t('trial.tries.afterStopMine', 'After you stop')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ own, last, letter, numbers, beside }) => {
                const changes = last && changesOf(t, i18n.language, last, own);
                const changed = !changes ? '–' : changes.length > 0 ? changes.join(t('trial.numbers.separator', ', ')) : t('trial.tries.nothing', 'Nothing');
                const first = beside && t('trial.seconds', '{{n}} s', { n: seconds(beside.firstMs, i18n.language) });
                const mark = doubt(own);
                const show = () => { if (idle) onShow(own.id); };
                return (
                  <Fragment key={own.id}>
                    <tr className={own.id === shownId ? 'is-shown' : undefined} onClick={show}>
                      <td>
                        <button type="button" className="trial-link" aria-pressed={own.id === shownId} disabled={!idle}>{t('trial.tries.nth', 'Try {{n}}', { n: numberOf(own.id) })}</button>
                        {mark && <span className="trial-tries__mark">{mark}</span>}
                        {beside?.cutsOwn && <span className="trial-tries__mark">{t('trial.tries.stretch', 'first {{time}}', { time: first })}</span>}
                      </td>
                      <td>{letter}</td>
                      <td className="trial-tries__changed">{changed}</td>
                      {figures(own.plan, numbers, own.end === 'quiet')}
                    </tr>
                    {/* In a narrow window there is no room for it beside the numbers. */}
                    {changes && (
                      <tr className={`trial-tries__below${own.id === shownId ? ' is-shown' : ''}`} onClick={show}><td colSpan={columns}>{changed}</td></tr>
                    )}
                    {beside && (
                      <tr className="trial-tries__beside">
                        <td colSpan={2}>{t('trial.tries.beside', 'Try {{n}} over the same first {{time}}', { n: numberOf(beside.id), time: first })}</td>
                        <td className="trial-tries__changed" />
                        {figures(tries.find(({ id }) => id === beside.id)!.plan, beside.numbers, false)}
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
