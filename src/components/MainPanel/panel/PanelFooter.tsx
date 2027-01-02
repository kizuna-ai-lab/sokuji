import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Zap, Mic, Loader, Wrench, Headphones, ArrowLeft, ArrowRight, ArrowRightLeft, type LucideIcon } from 'lucide-react';
import ModePicker from '../ModePicker';
import SessionCountdown from '../SessionCountdown';
import { useLanguageLabel } from '../../../lib/language/useLanguageLabel';
import { usePushKeyLabel } from '../../../lib/turn/usePushKeyLabel';
import { ScreenContextChip, type ScreenContextChipProps } from './ScreenContextChip';
import { startLabel } from './startLabel';
import type { RunState } from '../../../lib/session/types';
import type { AudioMode } from '../../../stores/audioStore';
import type { EarsLegendEntry } from '../useFaceToFace';
import type { LanguagePair } from '../../../lib/run/types';
import { LanguagePairText } from '../../LanguagePairText/LanguagePairText';
import { parseCode } from '../../../lib/language/code';
import { pairDirection } from '../../../lib/language/pairDirection';

export interface PanelFooterProps {
  site: 'basic' | 'advanced';
  run: RunState;
  mode: AudioMode;
  /** Today's amber segment: 'speaker' when the speaker's leg has no microphone. */
  missingDevice: 'speaker' | null;
  /** The mode cannot be switched: a run is live, or a try of the latency trial is. Absent: as the run says. */
  locked?: boolean;
  canStart: boolean;
  /** A run is live under manual turns with the speaker leg live: the hold button shows. */
  holdToTalk: boolean;
  held: boolean;
  micMuted: boolean;
  pair: LanguagePair | null;
  duration: string | null;
  onStart(): void;
  onStop(): void;
  onPress(): void;
  onRelease(): void;
  onModeSegment(target: AudioMode, el: HTMLElement): void;
  onLanguages(): void;
  /** Development builds: the test tone. */
  testTone?: { playing: boolean; toggle(): void };
  /** Both runs face-to-face (Text Only or not): the mode picker tags it. */
  faceToFace?: boolean;
  /** The provider offers face-to-face: Both's tooltip says so. */
  faceToFaceOffered?: boolean;
  /** Face-to-face's ears strip: one entry per voiced leg, with its ear (when the outlet has one) and device. Absent or null: nothing plays in an ear. */
  ears?: EarsLegendEntry[] | null;
  /** The advanced footer's input strips and output strip. */
  waveforms?: { input: ReactNode; output: ReactNode };
  /** The screen-context chip while a run holds a source (spec 2026-10-22 §3.4): after the input strips in advanced, after the mode picker in basic, always icon-only there. Absent or null: none. */
  screenContext?: ScreenContextChipProps | null;
  /** A chosen screen area is checked for its first frame before the run starts: Start shows its spinner, off (a click would only be the same start). */
  preparing?: boolean;
  /** The preset button (two or more presets): first in the advanced footer's metadata, and the footer takes its two-row layout below 1030px (950px without it, MainPanel.scss). Absent or null: none. */
  preset?: ReactNode;
}

/**
 * The basic status footer and the advanced control footer, today's markup
 * verbatim (`MainPanel.tsx:4672-4766` basic, `4768-4907` advanced) over the
 * runner's own `RunState` instead of the old session booleans (1e-3 ruling
 * 16): a `stopping` run shows the same Stop variant as `running`, disabled,
 * never a disabled Start. The push-to-talk "Release" state, the mode
 * popover and the language-pair navigation are the caller's (Task 12) —
 * this component only renders what it is handed. And a leased run's
 * countdown beside the session clock (Stage 2 Kizuna Soniox). Why Start is
 * off, and a reconnecting leg's words, are the status line's (spec 2026-10-05
 * §3), not this footer's: the button carries no reason, the dot only pulses.
 * Face-to-face's ears are a strip of their own directly above it (board 2), so
 * the footer's row never grows with them and Start/Stop stays on screen.
 */
export function PanelFooter(props: PanelFooterProps) {
  return (
    <>
      {props.ears && <EarsLegend ears={props.ears} />}
      <ControlFooter {...props} />
    </>
  );
}

/** One entry per voiced leg, coloured by the person: the ear (when its outlet has one), the language and the device it plays on. */
function EarsLegend({ ears }: { ears: EarsLegendEntry[] }) {
  const { t } = useTranslation();
  const label = useLanguageLabel();
  return (
    <div className="ears-legend">
      <Headphones size={14} aria-hidden="true" />
      {ears.map((entry) => (
        <span key={entry.who} className={`ears-legend__ear ears-legend__ear--${entry.who}`}>
          {/* The ring letter is decoration: the ear's name is read instead, once. */}
          {entry.ear && <b aria-hidden="true">{entry.ear === 'left' ? t('faceToFace.earLeft', 'L') : t('faceToFace.earRight', 'R')}</b>}
          {entry.ear && <span className="ears-legend__ear-name">{entry.ear === 'left' ? t('faceToFace.leftEar', 'Left ear') : t('faceToFace.rightEar', 'Right ear')}</span>}
          <span className="ears-legend__ear-words">
            {entry.who === 'me'
              ? t('faceToFace.legendMe', '{{language}} · me', { language: label(entry.lang) })
              : t('faceToFace.legendOther', '{{language}} · other person', { language: label(entry.lang) })}
          </span>
          {entry.device && <span className="ears-legend__device">{entry.device}</span>}
        </span>
      ))}
    </div>
  );
}

/** The control footer's own row: the mode picker, Start/Stop and the metadata. */
function ControlFooter(props: PanelFooterProps) {
  const { t } = useTranslation();
  const pushKeyName = usePushKeyLabel();
  const label = useLanguageLabel();
  const {
    site,
    run,
    mode,
    missingDevice,
    canStart,
    holdToTalk,
    held,
    micMuted,
    pair,
    duration,
    onStart,
    onStop,
    onPress,
    onRelease,
    onModeSegment,
    onLanguages,
    testTone,
    waveforms,
    faceToFace,
    faceToFaceOffered,
    screenContext,
    preset,
  } = props;

  let holdLabel = t('mainPanel.pushToTalk', { key: pushKeyName });
  if (held) holdLabel = t('mainPanel.release');
  else if (micMuted) holdLabel = t('mainPanel.inputDeviceOff');
  const isIdle = run.phase === 'idle';
  const modeLocked = props.locked ?? !isIdle;
  // Checking a chosen screen area before the run starts reads as starting, with nothing to cancel yet.
  const isChecking = isIdle && !!props.preparing;
  const isStarting = run.phase === 'starting' || isChecking;
  const isRunning = run.phase === 'running';
  const isRunningOrStopping = run.phase === 'running' || run.phase === 'stopping';
  const isReconnecting = run.phase === 'running' && Object.values(run.legs).includes('reconnecting');
  // The waiting label is one word (`startLabel`), and below 768 px no label shows at all: the reason goes here.
  const startingTitle = isChecking
    ? undefined
    : run.phase === 'starting' && run.step === 'waiting'
      ? t('mainPanel.waitingForPreviousSessionTitle', 'Waiting for the previous session to end. Click to cancel.')
      : t('mainPanel.clickToCancel', 'Click to cancel');
  // The generic starting word while the screen is checked: the runner has not begun.
  const startingRun: RunState = isChecking ? { phase: 'starting', participantSpeech: false, step: 'checking' } : run;

  const statusDotClass = `status-dot ${isReconnecting ? 'reconnecting' : isRunning ? 'active' : ''}`;
  // A bidirectional pair (`zh+en`) is both ends at once: name it once, not `X → X`. Otherwise my language stays first, as
  // the pair is chosen, and the arrow points the way the mode translates (owner, 2026-11-18): "Other" translates the other
  // side into mine, "Both" (face to face too) each way.
  let arrow: LucideIcon = ArrowRight;
  let arrowSaid = t('common.translatedInto', 'translated into');
  const direction = pairDirection(mode, !!faceToFace);
  if (direction === 'from') {
    arrow = ArrowLeft;
    arrowSaid = t('common.translatedFrom', 'translated from');
  } else if (direction === 'both') {
    arrow = ArrowRightLeft;
    arrowSaid = t('common.translatedBothWays', 'translated both ways');
  }
  let pairShown: ReactNode = null;
  if (pair && pair.source === pair.target) {
    // A bidirectional pair names its two languages each way, with the drawn arrow too (review); one language, once.
    const both = parseCode(pair.source);
    pairShown = both?.kind === 'pair'
      ? <LanguagePairText left={label(both.a)} arrow={ArrowRightLeft} label={t('common.translatedBothWays', 'translated both ways')} right={label(both.b)} />
      : label(pair.source);
  } else if (pair) {
    pairShown = <LanguagePairText left={label(pair.source)} arrow={arrow} label={arrowSaid} right={label(pair.target)} />;
  }
  // The full text for the advanced footer's title: its pair gives way with "…" in a narrow row. A bidirectional pair
  // is translated both ways whatever the mode, as it is drawn.
  let pairText = '';
  if (pair && pair.source === pair.target) {
    const both = parseCode(pair.source);
    pairText = both?.kind === 'pair' ? `${label(both.a)} ${t('common.translatedBothWays', 'translated both ways')} ${label(both.b)}` : label(pair.source);
  } else if (pair) {
    pairText = `${label(pair.source)} ${arrowSaid} ${label(pair.target)}`;
  }
  const handleActionClick = isIdle ? onStart : onStop;
  const actionDisabled = (isIdle && !canStart) || run.phase === 'stopping' || isChecking;

  if (site === 'basic') {
    return (
      <div className="control-footer basic">
        <span className={statusDotClass} />
        <ModePicker
          mode={mode}
          locked={modeLocked}
          missingDeviceForMode={missingDevice}
          onSegmentClick={onModeSegment}
          faceToFace={faceToFace}
          faceToFaceOffered={faceToFaceOffered}
        />
        {/* The basic footer has room for the eye and the dot only; the card names it. */}
        {screenContext && <ScreenContextChip {...screenContext} iconOnly />}

        <span className="footer-spacer" />

        <div className="action-cluster">
          {holdToTalk && (
            <button
              className={`push-to-talk-btn ${held ? 'recording' : ''}`}
              onMouseDown={onPress}
              onMouseUp={onRelease}
              onTouchStart={onPress}
              onTouchEnd={onRelease}
            >
              <Mic size={12} />
              <span className="btn-text">{held ? t('simplePanel.release', 'Release') : t('simplePanel.holdToSpeak', 'Hold')}</span>
            </button>
          )}
          <button
            data-tour="main-action"
            className={`main-action-btn ${isRunningOrStopping ? 'stop' : 'start'}`}
            onClick={handleActionClick}
            disabled={actionDisabled}
            title={isStarting ? startingTitle : undefined}
          >
            {isStarting ? (
              <>
                <Loader className="spinning" size={16} />
                <span className="btn-text">{startLabel(t, startingRun, 'basic')}</span>
              </>
            ) : isRunningOrStopping ? (
              <>
                <span className="stop-icon">■</span>
                <span className="btn-text">{t('simplePanel.stop', 'Stop')}</span>
              </>
            ) : (
              <>
                <span className="play-icon">▶</span>
                <span className="btn-text">{t('simplePanel.start', 'Start')}</span>
              </>
            )}
          </button>
        </div>

        <span className="footer-spacer" />

        <div className="footer-metadata">
          <span
            className="language-pair clickable"
            onClick={onLanguages}
            title={t('simplePanel.clickToConfigLanguages', 'Click to configure languages')}
          >
            {pairShown}
          </span>
          {isRunning && duration && (
            <span className="session-duration">{duration}</span>
          )}
          {run.phase === 'running' && run.budget && <SessionCountdown budget={run.budget} />}
        </div>
      </div>
    );
  }

  return (
    <div className={`control-footer advanced${preset ? ' control-footer--preset' : ''}`}>
      <span className={statusDotClass} />

      <ModePicker
        mode={mode}
        locked={modeLocked}
        missingDeviceForMode={missingDevice}
        onSegmentClick={onModeSegment}
        faceToFace={faceToFace}
        faceToFaceOffered={faceToFaceOffered}
      />

      {/* Input waveforms (mic + system), when the caller has them (Task 12). */}
      {waveforms?.input}
      {screenContext && <ScreenContextChip {...screenContext} />}

      <span className="footer-spacer" />

      <div className="action-cluster">
        {holdToTalk && (
          <button
            className={`push-to-talk-button ${held ? 'recording' : ''}`}
            onMouseDown={onPress}
            onMouseUp={onRelease}
            disabled={micMuted}
          >
            <Mic size={14} />
            <span>
              {holdLabel}
            </span>
          </button>
        )}
        <button
          data-tour="main-action"
          className={`session-button ${isRunningOrStopping ? 'active' : ''}`}
          onClick={handleActionClick}
          disabled={actionDisabled}
          title={isStarting ? startingTitle : undefined}
        >
          {isStarting ? (
            <>
              <Loader size={14} className="spinner" />
              <span>{startLabel(t, startingRun, 'advanced')}</span>
            </>
          ) : isRunningOrStopping ? (
            <>
              <X size={14} />
              <span>{t('mainPanel.endSession')}</span>
            </>
          ) : (
            <>
              <Zap size={14} />
              <span>{t('mainPanel.startSession')}</span>
            </>
          )}
        </button>

        {testTone && (
          <button
            className={`debug-button ${testTone.playing ? 'active' : ''}`}
            onClick={testTone.toggle}
          >
            <Wrench size={14} />
            <span>{testTone.playing ? t('mainPanel.stopDebug') : t('mainPanel.debug')}</span>
          </button>
        )}
      </div>

      <span className="footer-spacer" />

      {waveforms?.output}

      <div className="footer-metadata">
        {preset}
        <span
          className="language-pair clickable"
          onClick={onLanguages}
          title={pairText ? `${pairText} · ${t('simplePanel.clickToConfigLanguages', 'Click to configure languages')}` : t('simplePanel.clickToConfigLanguages', 'Click to configure languages')}
        >
          {pairShown}
        </span>
        {isRunning && duration && (
          <span className="session-duration">{duration}</span>
        )}
        {run.phase === 'running' && run.budget && <SessionCountdown budget={run.budget} />}
      </div>
    </div>
  );
}
