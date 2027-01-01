/** The kept tries beside each other: what changed from one to the next, and what it did. */
import { Trash2 } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { getAppTrial } from '../../app/trial';
import { RUN_STAGES } from '../../lib/lineup/types';
import { numbersOf } from '../../lib/trial/numbers';
import type { Recording, Try, TryPlan } from '../../lib/trial/types';
import { Actions, type KeptFocus } from './TrialControls';
import { letterOf, resetTrialView, timelineOf, useTrialState } from './useTrial';
import { seconds, serviceName, valueName } from './words';

const POLISH = 'optimizeSpeechProvider';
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

  const value = (setting: string, text: string) => out.push(t('trial.tries.value', '{{setting}}: {{value}}', { setting, value: text }));
  for (const [id, to] of Object.entries(now.settings)) {
    const named = now.described?.[id];
    // The settings another service brought with it are no changes of their own.
    if (to === was.settings[id] || !named || (!(id in was.settings) && moved.length > 0 && id !== POLISH)) continue;
    value(t(named.labelKey), valueName(t, language, named.values, to, id === POLISH));
  }
  if (was.polish && !now.polish) value(t('settingsPage.lineup.stages.optimize', 'Polish'), t('common.off', 'Off'));
  // Another service has others anyway.
  if (moved.length === 0 && now.rest !== was.rest) out.push(t('trial.tries.otherSettings', 'Other settings'));
  return out;
}

/**
 * How far along the timeline the tries of each recording can be compared, where one of them was cut short. A try that
 * ended by itself has nothing more to come, and does not limit a slower one.
 */
function sharedStretches(tries: readonly Try[]): ReadonlyMap<number, number> {
  const out = new Map<number, number>();
  for (const t of tries) {
    if (t.end === 'quiet' || tries.filter((other) => other.recordingId === t.recordingId).length < 2) continue;
    out.set(t.recordingId, Math.min(out.get(t.recordingId) ?? Infinity, t.ranMs + t.chunkMs));
  }
  return out;
}

const cuts = (plan: TryPlan) => !plan.streams;

export function TriesTable({ shownId, onShow, focus }: { shownId: number | null; onShow(tryId: number): void; focus: KeptFocus }) {
  const { t, i18n } = useTranslation();
  const { phase, tries, recordings } = useTrialState();
  const idle = phase === 'idle';
  const until = useMemo(() => sharedStretches(tries), [tries]);
  const rows = useMemo(() => tries.flatMap((own, i) => {
    const recording = recordings.find((r: Recording) => r.id === own.recordingId);
    if (!recording) return [];
    const timeline = timelineOf(own, recording);
    const untilMs = until.get(own.recordingId) ?? Infinity;
    const numbers = numbersOf(timeline, untilMs);
    // Where the stretch ends before the translation does, nobody knows how long it goes on.
    const within = timeline.blocks.every((b) => b.toMs <= untilMs);
    return [{ own, within, last: tries[i - 1] ?? null, letter: letterOf(own.recordingId), numbers, afterStopMs: within && own.end === 'quiet' ? numbers.afterStopMs : null }];
  }).reverse(), [tries, recordings, until]);

  const some = { cuts: tries.some(({ plan }) => cuts(plan)), streams: tries.some(({ plan }) => plan.streams), held: rows.some((r) => r.numbers.afterReleaseMs !== null) };
  const sides = new Set(tries.map((own) => own.side));
  const time = (ms: number | null): ReactNode => (ms === null ? '–' : t('trial.seconds', '{{n}} s', { n: seconds(ms, i18n.language) }));
  const doubt = ({ disturbed, end }: Try) => (disturbed ? t('trial.tries.disturbed', 'Disturbed')
    : end === 'quiet' ? null : end === 'stopped' ? t('trial.tries.stopped', 'Stopped early') : t('trial.tries.unfinished', 'Not finished'));

  return (
    <section className="trial-tries" aria-label={t('trial.tries.title', 'Tries')}>
      <div className="trial-tries__head">
        <h3 className="trial-title">{t('trial.tries.title', 'Tries')}</h3>
        <Actions focus={{ arrive: () => {}, leave: focus.leave }}>
          <button type="button" className="trial-btn" disabled={!idle} title={t('trial.tries.deleteWhat', 'Deletes the recordings and every try')}
            onClick={() => { getAppTrial().clear(); resetTrialView(); }}>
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
                <th scope="col">{t('trial.tries.changed', 'What changed')}</th>
                {some.cuts && <th scope="col">{t('trial.tries.cuts', 'Cuts')}</th>}
                <th scope="col">{t('trial.tries.first', 'First')}</th>
                <th scope="col">{some.cuts ? t('trial.tries.average', 'Average') : t('trial.tries.gap', 'Longest silence')}</th>
                {some.held && <th scope="col">{t('trial.tries.afterRelease', 'After you let go')}</th>}
                <th scope="col">{sides.size > 1 ? t('trial.tries.afterStop', 'After the speech') : sides.has('participant') ? t('trial.tries.afterStopTheirs', 'After they stop') : t('trial.tries.afterStopMine', 'After you stop')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ own, last, letter, numbers, afterStopMs }) => {
                const changes = last && changesOf(t, i18n.language, last, own);
                const mark = doubt(own);
                return (
                  <tr key={own.id} className={own.id === shownId ? 'is-shown' : undefined} onClick={() => { if (idle) onShow(own.id); }}>
                    <td>
                      <button type="button" className="trial-link" aria-pressed={own.id === shownId} disabled={!idle}>{t('trial.tries.nth', 'Try {{n}}', { n: own.id })}</button>
                      {mark && <span className="trial-tries__mark">{mark}</span>}
                    </td>
                    <td>{letter}</td>
                    <td className="trial-tries__changed">{!changes ? '–' : changes.length > 0 ? changes.join(t('trial.numbers.separator', ', ')) : t('trial.tries.nothing', 'Nothing')}</td>
                    {some.cuts && <td>{cuts(own.plan) ? numbers.cuts : '–'}</td>}
                    <td>{time(numbers.firstMs)}</td>
                    <td>
                      {own.plan.streams && some.cuts && numbers.longestGapMs !== null ? t('trial.tries.gapOf', 'silent for {{n}} s', { n: seconds(numbers.longestGapMs, i18n.language) })
                        : own.plan.streams ? time(numbers.longestGapMs)
                        : numbers.about && numbers.averageMs !== null ? t('trial.tries.about', 'about {{n}} s', { n: seconds(numbers.averageMs, i18n.language) })
                        : time(numbers.averageMs)}
                    </td>
                    {some.held && <td>{time(numbers.afterReleaseMs)}</td>}
                    <td>{time(afterStopMs)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {[...until].filter(([recordingId]) => rows.some((r) => r.own.recordingId === recordingId && !r.within)).map(([recordingId, ms]) => (
        <p key={recordingId} className="trial-hint">{t('trial.tries.shared', 'One try was cut short, so those of recording {{letter}} are compared over the first {{n}} s.', { letter: letterOf(recordingId), n: seconds(ms, i18n.language) })}</p>
      ))}
    </section>
  );
}
