import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { usePushKeyLabel } from '../../lib/turn/usePushKeyLabel';
import type { TFunction } from 'i18next';
import type { SegmentId } from '../../lib/conversation/types';
import type { Entry } from '../../lib/projection/types';
import { baseLang } from '../../lib/segmentation/sentenceEnd';
import type { SubtitleIdleModel, SubtitleSession } from '../../lib/subtitle/session';
import { settingsTargetForCode } from '../../lib/view/noticeTargets';
import { shownWhenTranscribing } from '../../lib/view/filter';
import { focusShownWhenTranscribing } from '../../lib/view/focus';
import { noticeText } from '../../lib/view/noticeText';
import { useSubtitleSettings, useSubtitleShowReadings } from '../../stores/subtitleStore';
import { useNewItemHighlightEnabled } from '../../stores/newItemHighlightStore';
import type { ReadingLanguage } from '../../lib/reading/types';
import type { ConversationListProps } from '../Conversation/ConversationList';
import { useSideModes } from '../Display/useSideModes';
import { useFocusView } from '../../stores/focusViewStore';
import SubtitleBar from './SubtitleBar';
import { SubtitleBody } from './SubtitleBands';
import SubtitleIdle from './SubtitleIdle';
import type { SubtitleIdleState } from './subtitleIdleState';
import { useSubtitleChrome, type SubtitleSurfaceKind } from './useSubtitleChrome';
import './SubtitleApp.scss';

/** What a subtitle surface draws: the conversation's entries (the overlay gets their tail), karaoke, and the run. */
export interface SubtitleModel {
  entries: readonly Entry[];
  lit: ReadonlyMap<SegmentId, number>;
  /** Null on the overlay until the side panel has sent one. */
  session: SubtitleSession | null;
  /** The Electron takeover's panel notes (spec 2026-10-05 §5): drawn in the expanded list only, never in the bands (Ruling 8). */
  notes?: readonly Entry[];
}

export interface SubtitleControls {
  exit(): void;
  clear(): void;
  press(): void;
  release(): void;
  /** The Electron takeover starts and stops the run itself; the overlay does not. */
  start?(): void;
  stop?(): void;
  /** Leaves subtitle mode and opens a Settings section — the Electron takeover; the overlay has no Settings to open. */
  openSettings?(target: string): void;
}

/** Two letters of the pair's base language (`baseLang`): Gemini's `cmn-CN` reads ZH, not CM (Stage 2 Gemini, choice 9). */
function languageCodeShort(code: string | undefined): string {
  return code ? baseLang(code).slice(0, 2).toUpperCase() : '?';
}

function idleState(idle: SubtitleIdleModel | undefined, t: TFunction): SubtitleIdleState {
  if (!idle) return { kind: 'ended' };
  // An uncoded reason stays as it is — `noticeText` returns the message.
  // The code goes with it: a pending one draws as progress (`SubtitleIdle`).
  if (idle.kind === 'unready') return { kind: 'unready', message: noticeText(t, idle), target: settingsTargetForCode(idle.code, idle.params), ...(idle.code ? { code: idle.code } : {}) };
  if (idle.kind === 'failed') {
    // start_failed's own message is already "the session didn't start:
    // <detail>" (NOTICE_WORDS); noticeText would wrap it a second time
    // ("Failed to start: The session didn't start: …"). Every other failed
    // code still goes through noticeText for its words.
    const message = idle.notice.code === 'start_failed' ? idle.notice.message : noticeText(t, idle.notice);
    return { kind: 'failed', message };
  }
  return idle;
}

const noop = () => {};

/**
 * The subtitle surface over the new model (spec: "The two subtitle surfaces
 * are not the same thing"): the Electron takeover draws it from the runner in
 * its own window, the extension overlay from its wire. The old subtitle
 * window's layout, class for class.
 */
export function SubtitleView({ surface, model, controls, statusLine, noticeAction, readingTargets, reviewBar }: {
  surface: SubtitleSurfaceKind;
  model: SubtitleModel;
  controls: SubtitleControls;
  /** The Electron takeover's status line (spec 2026-10-05 §7), in the expanded view only; the overlay has none. */
  statusLine?: ReactNode;
  /** The action a system row in the expanded list offers, if any: the Electron takeover's. */
  noticeAction?: ConversationListProps['noticeAction'];
  /** The reading languages, from the Electron host only; the overlay passes none (it must not import the provider store). */
  readingTargets?: ReadonlySet<ReadingLanguage>;
  /** The Electron takeover's review-before-speaking bar, so held speech always has Send/Skip controls. */
  reviewBar?: ReactNode;
}) {
  const { t } = useTranslation();
  const pushKeyName = usePushKeyLabel();
  // The overlay's hold-to-talk control lives in the bar (follow-up D) and
  // must keep the bar visible for as long as a turn is held, even past the
  // bar's own idle auto-hide.
  const [holdHeld, setHoldHeld] = useState(false);
  const chrome = useSubtitleChrome({ surface, onExit: controls.exit, forceVisible: holdHeld });
  const subtitle = useSubtitleSettings();
  const showReadings = useSubtitleShowReadings();
  // A transcription-only session has no translations: a leg set to translations shows the original (owner, 2026-12-08).
  const transcribesOnly = model.session?.transcribesOnly === true;
  // A mixed run's side that only transcribed (spec 2026-12-12 per-side Translate) shows the same, alone.
  const transcribedOnlySides = model.session?.transcribedOnlySides;
  const speakerOnly = transcribesOnly || transcribedOnlySides?.includes('speaker') === true;
  const participantOnly = transcribesOnly || transcribedOnlySides?.includes('participant') === true;
  // The modes of the view on screen: the Focus view keeps its own, Detailed and Compact share caption mode's.
  const sideModes = useSideModes('subtitle');
  const speaker = shownWhenTranscribing(sideModes.mine, speakerOnly);
  const participant = shownWhenTranscribing(sideModes.theirs, participantOnly);
  const focus = useFocusView('subtitle');
  const newItemHighlightEnabled = useNewItemHighlightEnabled();
  const inFocus = subtitle.view === 'focus';
  const filters = useMemo(() => (inFocus
    ? { speaker: focusShownWhenTranscribing(speaker, speakerOnly), participant: focusShownWhenTranscribing(participant, participantOnly) }
    : { speaker, participant }), [inFocus, speaker, participant, speakerOnly, participantOnly]);
  const { entries, lit, session, notes } = model;
  const running = session?.phase === 'running';

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const elapsedMs = running && session.since !== null ? Math.max(0, now - session.since) : 0;

  // A leg's display-mode button shows when the conversation has that leg:
  // the session's legs already carry the audio mode's intent as well as the
  // conversation on screen (plan 1e-3b-1 ruling 12), or an entry already
  // drawn for it.
  const legs = session?.legs ?? [];
  const speakerActive = legs.includes('speaker') || entries.some((e) => e.leg === 'speaker');
  const participantActive = legs.includes('participant') || entries.some((e) => e.leg === 'participant');
  const { start, stop } = controls;
  // The overlay's push-to-talk control, in the bar (follow-up D): a live run,
  // under a manual turn mode with a speaker leg (session.holdToTalk), and
  // only on the overlay surface — the Electron takeover shows the Space hint
  // instead (below).
  const showHoldToTalk = running && surface === 'extension-overlay' && session?.holdToTalk === true;

  return (
    <div ref={chrome.rootRef} {...chrome.rootProps}>
      <SubtitleBar
        sessionElapsedMs={elapsedMs}
        sourceLanguageCode={languageCodeShort(session?.pair?.source)}
        targetLanguageCode={languageCodeShort(session?.pair?.target)}
        onClearConversation={controls.clear}
        speakerActive={speakerActive}
        participantActive={participantActive}
        transcribesOnly={transcribesOnly}
        transcribedOnlySides={transcribedOnlySides}
        surface={surface}
        readingTargets={readingTargets}
        onExit={controls.exit}
        sessionControl={surface === 'electron' && start && stop ? {
          isSessionActive: running,
          isInitializing: session?.phase === 'starting',
          canStart: session?.canStart ?? false,
          onStart: start,
          onStop: stop,
        } : undefined}
        holdToTalk={showHoldToTalk ? { onPress: controls.press, onRelease: controls.release, onHeldChange: setHoldHeld } : undefined}
      />
      {running ? (
        surface === 'electron' && session.holdToTalk && entries.length === 0 ? (
          // The takeover is the same window, and the panel's push key works in it; on the overlay the key is the meeting's.
          <div className="subtitle-ptt-hint">
            <p>{t('subtitle.pttHint', 'Press {{key}} to speak', { key: pushKeyName })}</p>
          </div>
        ) : (
          <SubtitleBody
            entries={entries}
            lit={lit}
            view={subtitle.view}
            focus={focus}
            fontSize={subtitle.fontSize}
            filters={filters}
            sourceTextColor={subtitle.sourceTextColor}
            translationTextColor={subtitle.translationTextColor}
            newItemHighlightEnabled={newItemHighlightEnabled}
            notes={notes}
            noticeAction={noticeAction}
            readings={surface === 'electron' && showReadings ? readingTargets : undefined}
          />
        )
      ) : (
        <SubtitleIdle
          state={idleState(session?.idle, t)}
          onStart={start ?? noop}
          onReturn={controls.exit}
          allowSessionControl={surface === 'electron'}
          canStart={session?.canStart ?? false}
          onOpenSettings={controls.openSettings}
        />
      )}
      {reviewBar}
      {/* The line belongs to the expanded view (spec 2026-10-05 §7); the compact bands and the Focus view carry none. */}
      {running && surface === 'electron' && subtitle.view === 'expanded' && statusLine}
      {chrome.resizeHandles}
    </div>
  );
}
