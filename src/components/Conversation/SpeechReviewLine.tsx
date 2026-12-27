import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SegmentId } from '../../lib/conversation/types';
import { useSpeechReviewMark, useSpeechReviewStore } from '../../stores/speechReviewStore';
import { SpeechReviewActions, type SpeechReviewControls } from './SpeechReviewActions';
import { SpeechReviewState } from './SpeechReviewState';
import { carryReviewFocus, useCarriedReviewFocus } from './reviewFocus';

/** What the list looks for to show the oldest waiting sentence (`useOldestReview`). */
export const OLDEST_REVIEW = '[data-review-oldest]';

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
  const item = useSpeechReviewStore((s) => s.items.find((entry) => entry.id === id));
  const optimizing = item?.optimizing === true;
  const showOptimized = item !== undefined && !item.optimizing
    && (item.optimized === true || item.originalTranslation !== undefined);
  const labelId = useId();
  const line = useRef<HTMLDivElement>(null);
  const oldest = mark === 'ready' || mark === 'open';
  useCarriedReviewFocus(line, oldest ? id : undefined);
  if (mark === undefined) return null;
  const label = {
    ready: () => t('simpleConfig.reviewSpeechPending', 'Waiting for your OK'),
    open: () => optimizing
      ? t('simpleConfig.reviewSpeechOptimizing', 'Optimizing translation')
      : t('simpleConfig.reviewSpeechTranslating', 'Still translating'),
    behind: () => t('simpleConfig.reviewSpeechBehind', 'Waiting for the sentence before'),
    // Also while it plays: nothing here says when that starts.
    queued: () => t('simpleConfig.reviewSpeechSent', 'Sent'),
    played: () => t('simpleConfig.reviewSpeechPlayed', 'Played'),
    partial: () => t('simpleConfig.reviewSpeechPartial', 'Some of the speech was not played'),
    unsent: () => t('simpleConfig.reviewSpeechUnsent', 'Not sent'),
  }[mark]();
  return (
    <div
      ref={line}
      className={`row-review row-review--${mark}`}
      {...(oldest ? { 'data-review-oldest': '', role: 'group', 'aria-label': label, tabIndex: -1 } : {})}
    >
      {showOptimized ? (
        <div className="row-review__speech">
          <p className="speech-review__row">
            <span className="speech-review__label">{t('simpleConfig.reviewSpeechWillSpeak', 'Will be spoken')}</span>
            <span className="speech-review__words" dir="auto">{item.translation}</span>
          </p>
          {item.originalTranslation !== undefined && (
            <p className="speech-review__row">
              <span className="speech-review__label">{t('simpleConfig.reviewSpeechOriginal', 'Original translation')}</span>
              <span className="speech-review__words" dir="auto">{item.originalTranslation}</span>
            </p>
          )}
        </div>
      ) : text !== undefined && <span className="row-review__text" dir="auto">{text}</span>}
      <div className="row-review__decide">
        <SpeechReviewState mark={mark} label={label} id={labelId} live={oldest || mark === 'behind'} />
        {oldest && <SpeechReviewActions controls={controls} reason={labelId} onDecided={carryReviewFocus} />}
      </div>
    </div>
  );
}
