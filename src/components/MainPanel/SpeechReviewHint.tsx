import { useTranslation } from 'react-i18next';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';

/** How many sentences wait for Send, and the way to the oldest: its row in the conversation has the buttons. */
export default function SpeechReviewHint() {
  const { t } = useTranslation();
  const count = useSpeechReviewStore((s) => s.items.length);
  const viewOldest = useSpeechReviewStore((s) => s.viewOldest);
  if (count === 0) return null;
  return (
    <section className="speech-review speech-review--hint" aria-label={t('simpleConfig.reviewSpeech', 'Review before speaking')}>
      <span role="status">{t('simpleConfig.reviewSpeechWaiting', '{{count}} waiting', { count })}</span>
      <button type="button" className="speech-review__view" onClick={viewOldest}>
        {t('simpleConfig.reviewSpeechViewOldest', 'View the oldest')}
      </button>
    </section>
  );
}
