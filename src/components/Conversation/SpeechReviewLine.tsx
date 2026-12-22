import { useEffect, useId, useRef, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { SegmentId } from '../../lib/conversation/types';
import { useSpeechReviewMark, useSpeechReviewStore } from '../../stores/speechReviewStore';
import { SpeechReviewActions, type SpeechReviewControls } from './SpeechReviewActions';
import { SpeechReviewState } from './SpeechReviewState';

/** What the list looks for to show the oldest waiting sentence (`useOldestReview`). */
export const OLDEST_REVIEW = '[data-review-oldest]';

/**
 * A decision was just made with the keyboard: the next sentence's line takes the focus its button had, so Tab goes on
 * from there. The line, not its Send: a second Enter must not send a sentence not read yet.
 */
let carryFocus = false;

/**
 * Under a sentence of mine whose speech is reviewed before it plays (`reviewSpeech`): Skip and Send on the oldest one
 * waiting, and on every other its place in line or what became of its speech. Nothing on a sentence never reviewed.
 */
export function SpeechReviewLine({ id, controls, text }: {
  id: SegmentId;
  controls: SpeechReviewControls;
  /** The sentence, where the line is under several (the Focus view's exchange): which one it is about. */
  text?: string;
}) {
  const { t } = useTranslation();
  const mark = useSpeechReviewMark(id);
  const labelId = useId();
  const line = useRef<HTMLDivElement>(null);
  const oldest = mark === 'ready' || mark === 'open';
  useEffect(() => {
    if (!oldest || !carryFocus) return;
    carryFocus = false;
    line.current?.focus();
  }, [oldest]);
  if (mark === undefined) return null;
  const label = {
    ready: () => t('simpleConfig.reviewSpeechPending', 'Waiting for your OK'),
    open: () => t('simpleConfig.reviewSpeechTranslating', 'Still translating'),
    behind: () => t('simpleConfig.reviewSpeechBehind', 'Waiting for the sentence before'),
    // Also while it plays: nothing here says when that starts.
    queued: () => t('simpleConfig.reviewSpeechSent', 'Sent'),
    played: () => t('simpleConfig.reviewSpeechPlayed', 'Played'),
    partial: () => t('simpleConfig.reviewSpeechPartial', 'Some of the speech was not played'),
    unsent: () => t('simpleConfig.reviewSpeechUnsent', 'Not sent'),
  }[mark]();
  const decided = (e: MouseEvent) => {
    // A key press on a button is a click with no pointer detail.
    const more = useSpeechReviewStore.getState().items.length > 0;
    carryFocus = e.detail === 0 && more;
  };
  return (
    <div
      ref={line}
      className={`row-review row-review--${mark}`}
      {...(oldest ? { 'data-review-oldest': '', role: 'group', 'aria-label': label, tabIndex: -1 } : {})}
    >
      {text !== undefined && <span className="row-review__text" dir="auto">{text}</span>}
      <div className="row-review__decide">
        <SpeechReviewState mark={mark} label={label} id={labelId} />
        {oldest && <SpeechReviewActions controls={controls} reason={labelId} onDecided={decided} />}
      </div>
    </div>
  );
}
