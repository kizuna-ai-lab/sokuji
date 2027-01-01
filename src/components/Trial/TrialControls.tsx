import { Check, CircleAlert, Loader, Mic, Repeat, Square } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { getAppTrial, type TrialRefusal } from '../../app/trial';
import { realClock } from '../../lib/contract/clock';
import type { LegName } from '../../lib/conversation/types';
import { SAMPLE_RATE } from '../../lib/contract/adapter';
import { MAX_RECORDING_MS } from '../../lib/trial/recording';
import { usePushKeyLabel } from '../../lib/turn/usePushKeyLabel';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { usePushToTalk } from '../MainPanel/panel/usePushToTalk';
import { TrialNotice } from './TrialNotice';
import { useTrialRefusal, useTrialSide, useTrialState } from './useTrial';
import { seconds } from './words';

/** The last of a recording, which is counted down. */
const COUNTDOWN_MS = 15_000;

/** Records, runs the recording again, and says what the trial is doing or why it cannot. */
export function TrialControls({ focus, main }: { focus: KeptFocus; /** Whether the button to press next is here, and not in the next step. */ main: boolean }) {
  const { phase, recording, problem } = useTrialState();
  const { side, choice, pick } = useTrialSide();
  return (
    <div className="trial-controls">
      {phase === 'idle' && choice && <SideChoice side={side} onPick={pick} />}
      {phase === 'idle' ? <Ready side={side} recordingMs={recording?.side === side ? (recording.pcm.length * 1000) / SAMPLE_RATE : null} focus={focus} main={main} /> : <Busy phase={phase} focus={focus} />}
      {problem && <Problem problem={problem} />}
    </div>
  );
}

export interface KeptFocus {
  arrive(actions: RefObject<HTMLElement | null>): void;
  leave(actions: RefObject<HTMLElement | null>): void;
}

/** The buttons of a trial that runs replace those of one that does not, and back: the focus goes from the ones to the others. */
export function useKeptFocus(): KeptFocus {
  const had = useRef(false);
  // Only ever remembers: StrictMode also runs this once for the buttons that came, which may still wait for the focus.
  const leave = useCallback((actions: RefObject<HTMLElement | null>) => { if (actions.current?.contains(document.activeElement)) had.current = true; }, []);
  const arrive = useCallback((actions: RefObject<HTMLElement | null>) => {
    if (!had.current) return;
    // The user went on to something else meanwhile.
    if (document.activeElement && document.activeElement !== document.body) { had.current = false; return; }
    const to = actions.current?.querySelector<HTMLElement>('.trial-btn--main:enabled') ?? actions.current?.querySelector<HTMLElement>('button:enabled');
    // While the last run lets go nothing can be pressed: the focus waits for the first that can.
    if (!to) return;
    had.current = false;
    to.focus({ preventScroll: true });
  }, []);
  return useMemo(() => ({ arrive, leave }), [arrive, leave]);
}

export function Actions({ focus, children }: { focus: KeptFocus; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // After every render: the buttons may not be enabled in the first.
  useLayoutEffect(() => focus.arrive(ref));
  // Runs before the buttons are taken out.
  useLayoutEffect(() => () => focus.leave(ref), [focus]);
  return <div ref={ref} className="trial-actions">{children}</div>;
}

function SideChoice({ side, onPick }: { side: LegName; onPick(side: LegName): void }) {
  const { t } = useTranslation();
  const name = t('trial.side.label', 'What to record');
  return (
    <div className="settings-field">
      <span className="settings-field__label">{name}</span>
      <span className="settings-seg" role="group" aria-label={name}>
        {(['speaker', 'participant'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} onClick={() => onPick(s)}>
            {s === 'speaker' ? t('trial.side.mine', 'What I say') : t('trial.side.theirs', 'What the other side says')}
          </button>
        ))}
      </span>
    </div>
  );
}

/** These two are about the kept recording: a new one can still be made. */
export const onlyAboutRecording = ({ code }: TrialRefusal): boolean => code === 'needs-presses' || code === 'stale-recording';

export function AgainButton({ main, disabled }: { main: boolean; disabled: boolean }) {
  const { t } = useTranslation();
  return (
    <button type="button" className={`trial-btn${main ? ' trial-btn--main' : ''}`} disabled={disabled} onClick={() => void getAppTrial().again()}>
      <Repeat size={14} aria-hidden="true" />{t('trial.again', 'Try again, same recording')}
    </button>
  );
}

/** Nothing runs: the two ways to begin. `recordingMs`: how long the recording to run again is; null: there is none of this side. */
function Ready({ side, recordingMs, focus, main }: { side: LegName; recordingMs: number | null; focus: KeptFocus; main: boolean }) {
  const { t, i18n } = useTranslation();
  const trial = getAppTrial();
  const refusal = useTrialRefusal(side);
  const onlyAgain = refusal !== null && onlyAboutRecording(refusal);
  const held = useTurnModeStore((s) => s.turnMode !== 'auto') && side === 'speaker';
  return (
    <>
      <Actions focus={focus}>
        {recordingMs !== null && (
          <AgainButton main={main} disabled={refusal !== null} />
        )}
        <button type="button" className={`trial-btn${recordingMs === null ? ' trial-btn--main' : ''}`} disabled={refusal !== null && !onlyAgain} onClick={() => void trial.record(side)}>
          <Mic size={14} aria-hidden="true" />{recordingMs === null ? t('trial.record', 'Record') : t('trial.recordAgain', 'Record again')}
        </button>
      </Actions>
      {refusal && <Refusal refusal={refusal} side={side} />}
      {(!refusal || onlyAgain) && (
        <p className="trial-hint">
          {recordingMs !== null && !refusal && `${t('trial.hint.again', 'Trying again takes about {{n}} s: the recording runs at its own speed, and then the rest of the translation is waited for.', { n: seconds(recordingMs, i18n.language, 0) })} `}
          {(recordingMs === null || onlyAgain) && `${t('trial.hint.record', 'Up to 5 minutes. One minute is usually enough.')} ${side === 'speaker' ? t('trial.hint.mine', 'Say it the way you would in a meeting.') : ''} `}
          {side === 'participant' && (recordingMs === null || onlyAgain) && t('trial.hint.theirs', 'Something has to be playing on the other side: a call, or a video in that language.')}
          {held && (recordingMs === null || onlyAgain) && t('trial.hint.held', 'You hold a key or a button while you speak, as in a session.')}
        </p>
      )}
    </>
  );
}

function Refusal({ refusal, side }: { refusal: TrialRefusal; side: LegName }) {
  const { t } = useTranslation();
  const { tries } = useTrialState();
  if (refusal.code === 'start') return <TrialNotice notice={refusal.notice} tone="reason" />;
  const mine = side === 'speaker';
  const words = (): string => {
    switch (refusal.code) {
      case 'session': return `${t('trial.refusal.session', 'A session is running. End it to try something here.')}${tries.length > 0 ? ` ${t('trial.refusal.sessionTries', 'Earlier tries can still be looked at.')}` : ''}`;
      case 'muted': return mine
        ? t('trial.refusal.mutedMine', 'Your microphone is muted in this app. Turn it on to record.')
        : t('trial.refusal.mutedTheirs', "The other side's audio is muted in this app. Turn it on to record.");
      case 'transcribes-only': return t('trial.refusal.transcribesOnly', 'This side is only transcribed. Turn Translate on to measure its delay.');
      case 'face-to-face': return t('trial.refusal.faceToFace', 'A trial does not work face to face. Set "Other side" to "In a meeting" to use it.');
      case 'needs-presses': return t('trial.refusal.needsPresses', 'This recording was made without holding a key, and the speech mode now needs one. Record again to try this mode.');
      case 'stale-recording': switch (refusal.changed) {
        case 'language': return t('trial.refusal.staleLanguage', 'The spoken language changed since this recording. Record again in the new one.');
        case 'source': return mine
          ? t('trial.refusal.staleMicrophone', 'You chose another microphone since this recording. Record again to try with it.')
          : t('trial.refusal.staleSource', "You chose another source for the other side since this recording. Record again to try with it.");
        case 'noise-suppression': return t('trial.refusal.staleNoise', 'You changed noise suppression since this recording. Record again to try with it.');
        case 'echo-cancellation': return t('trial.refusal.staleEcho', 'You changed echo cancellation since this recording. Record again to try with it.');
      }
    }
  };
  return <Note tone="reason">{words()}</Note>;
}

function Problem({ problem }: { problem: 'nothing-heard' | 'too-short' | 'no-press' }) {
  const { t } = useTranslation();
  const mine = getAppTrial().attempt()?.side !== 'participant';
  const words = {
    'nothing-heard': mine
      ? t('trial.problem.nothingHeardMine', 'We did not hear anything, so there is nothing to show. Check your microphone and record again.')
      : t('trial.problem.nothingHeardTheirs', 'We did not hear the other side, so there is nothing to show. Something has to be playing: a call, or a video in that language.'),
    'too-short': mine
      ? t('trial.problem.tooShortMine', 'The recording was shorter than 2 seconds. Say a sentence or two.')
      : t('trial.problem.tooShortTheirs', 'The recording was shorter than 2 seconds. Let the other side say a sentence or two.'),
    'no-press': t('trial.problem.noPress', 'You did not hold the button or the key while you spoke, so nothing was sent. Hold it and speak.'),
  };
  return <Note tone="error">{words[problem]}</Note>;
}

export function Note({ tone, children }: { tone: 'error' | 'reason'; children: ReactNode }) {
  return <div className={`trial-note trial-note--${tone}`} role="status"><CircleAlert size={14} aria-hidden="true" /><span>{children}</span></div>;
}

/** A try runs: what it does now, how long it still takes, and the ways to end it. */
function Busy({ phase, focus }: { phase: 'connecting' | 'recording' | 'replaying' | 'finishing'; focus: KeptFocus }) {
  const { t } = useTranslation();
  const trial = getAppTrial();
  const closing = useStore(trial.runner.state, (s) => s.phase === 'stopping');
  const attempt = trial.attempt();
  const mine = attempt?.side !== 'participant';
  const held = useTurnModeStore((s) => s.turnMode !== 'auto') && mine;
  return (
    <>
      <Actions focus={focus}>
        {phase === 'recording' && <HoldButton />}
        {phase === 'recording'
          ? <button type="button" className="trial-btn trial-btn--main" onClick={() => trial.finishRecording()}><Check size={14} aria-hidden="true" />{mine ? t('trial.finish', 'I have finished speaking') : t('trial.finishTheirs', 'Stop recording')}</button>
          // Not `disabled` while it closes: a disabled button loses the focus at once.
          : <button type="button" className="trial-btn" aria-disabled={closing || undefined} onClick={() => { if (!closing) void trial.stop(); }}><Square size={14} aria-hidden="true" />{phase === 'connecting' ? t('trial.cancel', 'Cancel') : t('trial.stop', 'Stop here')}</button>}
      </Actions>
      <p className="trial-status">
        {phase === 'recording' ? <i className="trial-status__recording" aria-hidden="true" /> : <Loader size={14} className="trial-status__busy" aria-hidden="true" />}
        <span role="status">
          {phase === 'connecting' && (attempt?.replay ? t('trial.status.connectingReplay', 'Connecting, to run the recording again.')
            : mine ? t('trial.status.connectingMine', 'Connecting. Wait a moment before you speak.')
            : t('trial.status.connectingTheirs', 'Connecting. Get a call, or a video in that language, ready to play.'))}
          {phase === 'recording' && (held ? t('trial.status.recordingHeld', 'Recording. Hold the button or the key while you speak.')
            : mine ? t('trial.status.recordingMine', 'Recording. Speak now.')
            : t('trial.status.recordingTheirs', 'Recording the other side. Something has to be playing: a call, or a video in that language.'))}
          {phase === 'replaying' && t('trial.status.replaying', 'Running the recording again.')}
          {phase === 'finishing' && (closing ? t('trial.status.closing', 'Closing the connection.') : t('trial.status.finishing', 'The recording is over. Waiting for the rest of the translation.'))}
        </span>
        {(phase === 'recording' || phase === 'replaying') && <Left phase={phase} />}
      </p>
    </>
  );
}

/** How far it is, told apart from the status: a screen reader is not read a clock. */
function Left({ phase }: { phase: 'recording' | 'replaying' }) {
  const { t, i18n } = useTranslation();
  const trial = getAppTrial();
  // The page's trial runs on the real clock.
  const look = () => {
    const { live, recording } = trial.state.getState();
    return { spentMs: live ? realClock.now() - live.startedAt + live.chunkMs : 0, lengthMs: recording ? (recording.pcm.length * 1000) / SAMPLE_RATE : 0 };
  };
  const [{ spentMs, lengthMs }, setLooked] = useState(look);
  useEffect(() => {
    const id = setInterval(() => setLooked(look()), 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trial]);
  const whole = (ms: number) => seconds(Math.ceil(Math.max(0, ms) / 1000) * 1000, i18n.language, 0);
  if (phase === 'replaying') return <span className="trial-status__time">{t('trial.status.left', 'About {{n}} s left.', { n: whole(lengthMs - spentMs) })}</span>;
  const left = MAX_RECORDING_MS - spentMs;
  return left <= COUNTDOWN_MS
    ? <span className="trial-status__time trial-status__time--soon">{t('trial.status.stopsIn', 'The recording stops in {{n}} s.', { n: whole(left) })}</span>
    : <span className="trial-status__time">{t('trial.seconds', '{{n}} s', { n: seconds(Math.floor(spentMs / 1000) * 1000, i18n.language, 0) })}</span>;
}

/** In a push mode, the hold: on the button, or on the user's push key while it is there. */
function HoldButton() {
  const { t } = useTranslation();
  const trial = getAppTrial();
  const key = usePushKeyLabel();
  const enabled = useTurnModeStore((s) => s.turnMode !== 'auto') && trial.state.getState().live?.side !== 'participant';
  const { held, press, release } = usePushToTalk({ enabled, press: trial.press, release: trial.release, inSettings: true });
  if (!enabled) return null;
  return (
    <button type="button" className={`trial-btn trial-btn--hold${held ? ' is-held' : ''}`}
      onPointerDown={(e) => {
        if (e.button > 0) return;
        // Let go anywhere, it is still let go of.
        e.currentTarget.setPointerCapture?.(e.pointerId);
        press();
      }}
      onPointerUp={release} onPointerCancel={release}>
      <Mic size={14} aria-hidden="true" />{held ? t('trial.hold.release', 'Let go to send') : t('trial.hold.hold', 'Hold to speak, or hold {{key}}', { key })}
    </button>
  );
}
