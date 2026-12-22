import { useTranslation } from 'react-i18next';
import { Check, X } from 'lucide-react';
import { getAppSession } from '../../app/session';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';

/**
 * Holds the speaker's translated speech while `reviewSpeech` is on: the
 * oldest waiting sentence shows what was heard and what will be spoken, and
 * only Send lets its audio play. Skip drops it.
 */
export default function SpeechReviewBar() {
  const { t } = useTranslation();
  const items = useSpeechReviewStore((s) => s.items);
  if (items.length === 0) return null;
  const item = items[0];
  const runner = getAppSession().runner;
  return (
    <section className="speech-review" aria-label={t('simpleConfig.reviewSpeech', 'Review before speaking')} aria-live="polite">
      <div className="speech-review__text">
        <div className="speech-review__heading">
          <span>{t('simpleConfig.reviewSpeechTitle', 'Review before speaking')}</span>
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
      </div>
      <div className="speech-review__actions">
        <button
          type="button"
          className="speech-review__button speech-review__button--send"
          disabled={!item.ready}
          onClick={() => runner.approveSpeech(item.leg, item.ref)}
        >
          <Check size={14} aria-hidden="true" />
          <span className="speech-review__button-label">{t('simpleConfig.reviewSpeechSend', 'Send')}</span>
        </button>
        <button
          type="button"
          className="speech-review__button"
          onClick={() => runner.skipSpeech(item.leg, item.ref)}
        >
          <X size={14} aria-hidden="true" />
          <span className="speech-review__button-label">{t('simpleConfig.reviewSpeechSkip', 'Skip')}</span>
        </button>
      </div>
    </section>
  );
}
