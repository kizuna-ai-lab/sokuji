import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import { getAppSession } from '../../app/session';
import { SpeechReviewActions, type SpeechReviewControls } from '../Conversation/SpeechReviewActions';
import { SpeechReviewState } from '../Conversation/SpeechReviewState';
import { carryReviewFocus, useCarriedReviewFocus } from '../Conversation/reviewFocus';

/** Skip and Send on this page's run. One object: a row re-renders when it changes. */
export const reviewControls: SpeechReviewControls = {
  skip: (item) => getAppSession().runner.skipSpeech(item.leg, item.ref),
  send: (item) => getAppSession().runner.approveSpeech(item.leg, item.ref),
};

/**
 * The oldest sentence of mine waiting for Send (`reviewSpeech`), what was heard and what will be spoken, with its Skip
 * and Send: for the subtitle window, and for the main one while that sentence has no row on screen
 * (`SpeechReviewLine`), so there is always a place to decide.
 */
export default function SpeechReviewBar() {
  const { t } = useTranslation();
  const stateId = useId();
  const items = useSpeechReviewStore((s) => s.items);
  const bar = useRef<HTMLElement>(null);
  const item = items[0];
  useCarriedReviewFocus(bar, item && `${item.leg}:${item.ref}`);
  if (!item) return null;
  return (
    <section ref={bar} tabIndex={-1} className="speech-review" aria-label={t('simpleConfig.reviewSpeech', 'Review before speaking')} aria-live="polite">
      <div className="speech-review__text">
        <div className="speech-review__heading">
          <SpeechReviewState
            mark={item.ready ? 'ready' : 'open'}
            id={stateId}
            label={item.optimizing
              ? t('simpleConfig.reviewSpeechOptimizing', 'Optimizing translation')
              : item.ready
                ? t('simpleConfig.reviewSpeechPending', 'Waiting for your OK')
                : t('simpleConfig.reviewSpeechTranslating', 'Still translating')}
          />
          {items.length > 1 && (
            <span className="speech-review__waiting">
              {t('simpleConfig.reviewSpeechWaiting', '{{count}} waiting', { count: items.length })}
            </span>
          )}
        </div>
        {item.source && (
          <p className="speech-review__row">
            <span className="speech-review__label">{t('simpleConfig.reviewSpeechHeard', 'Heard')}</span>
            <span className="speech-review__words" dir="auto">{item.source}</span>
          </p>
        )}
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
      <SpeechReviewActions controls={reviewControls} reason={stateId} onDecided={carryReviewFocus} />
    </section>
  );
}
