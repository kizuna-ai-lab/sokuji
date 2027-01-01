/** After a try: the one change worth making, and then the same recording again. */
import { ArrowRight, Mic, Settings2, Undo2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { getAppTrial } from '../../app/trial';
import { applySetting } from '../../lib/trial/applySetting';
import type { TunableSetting } from '../../lib/trial/sharedSettings';
import { ranWith, suggest, type Hint } from '../../lib/trial/suggest';
import type { Timeline } from '../../lib/trial/timeline';
import type { Try } from '../../lib/trial/types';
import { useNavigateToSettings } from '../../stores/settingsStore';
import { Actions, AgainButton, onlyAboutRecording, useKeptFocus, type KeptFocus } from './TrialControls';
import { hintAfter, keepHint, timelineOf, useHeld, useTrialNow, useTrialRefusal, useTrialState, useTrialView } from './useTrial';
import { laneName, seconds, valueName } from './words';

export type Next = { t: Try } & (
  | { kind: 'applied'; setting: TunableSetting; to: TunableSetting['value']; undo(): void }
  /** What would run now is not what the try ran, so that it says nothing of it. */
  | { kind: 'changed' }
  | { kind: 'hint'; hint: Hint });

/** What to do after the newest try of the recording in use; null without one, or when it tells nothing. */
export function useNextStep(): Next | null {
  const { phase, tries, recordings, recording } = useTrialState();
  const t = useMemo(() => tries.filter((other) => other.recordingId === recording?.id).pop() ?? null, [tries, recording]);
  const now = useTrialNow(t?.side ?? 'speaker');
  const applied = useTrialView((s) => s.applied);
  const hint = useMemo(() => {
    if (!t || !now || !recording) return null;
    const earlier = tries.filter((other) => other.id < t.id).flatMap((other) => {
      const own = recordings.find((r) => r.id === other.recordingId);
      return own ? [{ try: other, timeline: timelineOf(other, own), hint: hintAfter(other.id) }] : [];
    });
    return suggest({ current: t, timeline: timelineOf(t, recording), earlier, settings: now.settings });
  }, [t, now, recording, tries, recordings]);
  const differs = t !== null && now !== null && (!ranWith(t, now.settings)
    || Object.entries(now.stages).some(([stage, unit]) => t.plan.stages[stage as keyof Try['plan']['stages']] !== unit)
    // The other side holds no key.
    || (t.side === 'speaker' && now.turnMode !== t.plan.turnMode));
  useEffect(() => { if (t && hint && !differs) keepHint(t.id, hint); }, [t, hint, differs]);

  if (phase !== 'idle' || !t) return null;
  if (applied?.tryId === t.id && applied.stands()) return { t, kind: 'applied', setting: applied.setting, to: applied.to, undo: applied.undo };
  if (!now || t.disturbed || t.end === 'failed') return null;
  if (differs) return { t, kind: 'changed' };
  return hint && { t, kind: 'hint', hint };
}

/** `other`: another try is on screen, so this one is named. */
export function NextStep({ next, other, focus }: { next: Next; other: boolean; focus: KeptFocus }) {
  const { t, i18n } = useTranslation();
  const held = useHeld();
  const { t: shown } = next;
  const refusal = useTrialRefusal(shown.side);
  const section = useRef<HTMLElement>(null);
  // From a hint's buttons the focus goes to those after it, here; once this is gone, to those at the top.
  const own = useKeptFocus();
  useLayoutEffect(() => () => focus.leave(section), [focus]);
  const title = other ? t('trial.next.titleOf', 'Next step after try {{n}}', { n: shown.id }) : t('trial.next.title', 'Next step');
  return (
    <section ref={section} className="trial-next" aria-label={title}>
      <h3 className="trial-title">{title}</h3>
      {next.kind === 'hint' && <HintStep key="hint" t={shown} hint={next.hint} focus={own} held={held !== null} blocked={refusal !== null && !onlyAboutRecording(refusal)} again={refusal === null} />}
      {next.kind !== 'hint' && (
        <div className="trial-next__row" key="after">
          <p role="status">
            {next.kind === 'changed' ? t('trial.next.changed', 'The settings have changed since this try.') : (
              <><strong>{t(next.setting.labelKey)}</strong> {next.to === '' ? t('trial.next.turnedOff', 'Turned off.') : t('trial.next.applied', 'Changed to {{value}}.', { value: valueName(t, i18n.language, next.setting.values, next.to) })}</>
            )}
          </p>
          <Actions focus={own}>
            <AgainButton main disabled={refusal !== null} />
            {next.kind === 'applied' && (
              <button type="button" className="trial-btn" disabled={held !== null} onClick={() => { next.undo(); useTrialView.setState({ applied: null }); }}>
                <Undo2 size={14} aria-hidden="true" />{t('trial.next.undo', 'Undo')}
              </button>
            )}
          </Actions>
        </div>
      )}
    </section>
  );
}

interface HintStepProps {
  t: Try;
  hint: Hint;
  focus: KeptFocus;
  /** A session or a try runs: no setting is changed. */
  held: boolean;
  /** Nothing can be recorded. */
  blocked: boolean;
  /** The recording can be run again. */
  again: boolean;
}

function HintStep({ t: shown, hint, focus, held, blocked, again }: HintStepProps) {
  const { t, i18n } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const { recording } = useTrialState();
  if (!recording) return null;
  const { about, why } = wordsOf(t, i18n.language, hint, shown, timelineOf(shown, recording));
  const open = (target: string) => (
    <button type="button" className="trial-btn" onClick={() => navigateToSettings(target)}>
      <Settings2 size={14} aria-hidden="true" />{t('trial.next.open', 'Open the setting')}
    </button>
  );
  return (
    <div className="trial-next__row">
      <p>{about && <strong>{about}</strong>} {why}</p>
      <Actions focus={focus}>
        {hint.kind === 'setting' && (
          <>
            <button type="button" className="trial-btn trial-btn--main" disabled={held}
              onClick={() => useTrialView.setState({ applied: { tryId: shown.id, setting: hint.setting, to: hint.to, ...applySetting(hint.setting, hint.to) } })}>
              <ArrowRight size={14} aria-hidden="true" />
              {hint.to === '' ? t('trial.next.turnOff', 'Turn off') : t('trial.next.change', 'Change to {{value}}', { value: valueName(t, i18n.language, hint.setting.values, hint.to) })}
            </button>
            {open(hint.setting.target)}
          </>
        )}
        {hint.kind === 'speak' && (
          <button type="button" className="trial-btn trial-btn--main" disabled={blocked} onClick={() => void getAppTrial().record(shown.side)}>
            <Mic size={14} aria-hidden="true" />{t('trial.recordAgain', 'Record again')}
          </button>
        )}
        {hint.kind === 'other-service' && (
          <>
            {open(hint.stage === 'all' ? 'lineup' : `lineup-${hint.stage}-part`)}
            <AgainButton main={false} disabled={!again} />
          </>
        )}
      </Actions>
    </div>
  );
}

/** What a hint is about, and why: how long the wait was, and what shortening it costs. */
function wordsOf(t: TFunction, language: string, hint: Hint, { side }: Try, { lanes }: Timeline): { about: string | null; why: string } {
  const mine = side === 'speaker';
  const n = hint.meanMs === null ? '' : seconds(hint.meanMs, language);
  if (hint.kind === 'setting') {
    const about = t(hint.setting.labelKey);
    if (hint.purpose === 'whole-sentences') return { about, why: t('trial.next.whole', 'A sentence was cut in the middle, so its translation may be broken in two. Cutting less readily keeps sentences whole, but the delay may grow.') };
    switch (hint.setting.governs) {
      case 'wait': return { about, why: t('trial.next.wait', 'The translation was there and waited {{n}} s on average for more words. A shorter wait speaks sooner, but may sound choppier.', { n }) };
      case 'speed': return { about, why: t('trial.next.speed', 'A sentence waited {{n}} s on average for the one before it. Playing faster shortens this, but sounds more hurried.', { n }) };
      case 'polish': return { about, why: t('trial.next.polish', 'Polishing took {{n}} s on average. Without it the translation comes sooner, but may read less naturally.', { n }) };
      default: return { about, why: t('trial.next.cut', 'It took {{n}} s on average to decide that a sentence was over. Deciding sooner shortens the delay, but may cut a sentence in two.', { n }) };
    }
  }
  if (hint.kind === 'other-service') {
    const lane = ({ transcription: 'recognise', translation: lanes.includes('understand') ? 'understand' : 'translate', speech: 'voice', all: 'service' } as const)[hint.stage];
    return { about: laneName(t, lane, side), why: t('trial.next.service', 'This took {{n}} s on average. Another model or service may be faster. Choose one and run the same recording again.', { n }) };
  }
  if (hint.why === 'let-go-sooner') return { about: null, why: t('trial.next.letGo', 'You held on for {{n}} s on average after you had finished speaking. Let go as soon as you finish.', { n }) };
  if (hint.meanMs !== null) {
    return { about: null, why: mine
      ? t('trial.next.queueMine', 'A sentence waited {{n}} s on average for the one before it. Say it in shorter sentences and record again.', { n })
      : t('trial.next.queueTheirs', 'A sentence waited {{n}} s on average for the one before it. If the other side can speak in shorter sentences, record again.', { n }) };
  }
  return { about: null, why: mine
    ? t('trial.next.leftMine', 'No setting here is likely to shorten the delay further. Say it in shorter sentences and record again, or try another model or service with the same recording.')
    : t('trial.next.leftTheirs', 'No setting here is likely to shorten the delay further. Record again when the other side speaks in shorter sentences, or try another model or service with the same recording.') };
}
