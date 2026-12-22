import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, X } from 'lucide-react';
import type { SpeechReviewItem } from '../../lib/session/ports';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import '../MainPanel/MainPanel.scss';

/** What Skip and Send do. The surface gives it: this list is also drawn where no session is (the overlay's page). */
export interface SpeechReviewControls {
  skip(item: SpeechReviewItem): void;
  send(item: SpeechReviewItem): void;
}

/** Skip and Send for the oldest sentence waiting: in its row, and in the bar where no row is on screen. */
export function SpeechReviewActions({ controls, onDecided }: { controls: SpeechReviewControls; onDecided?(e: MouseEvent): void }) {
  const { t } = useTranslation();
  const item = useSpeechReviewStore((s) => s.items[0]);
  if (!item) return null;
  return (
    <div className="speech-review__actions">
      <button
        type="button"
        className="speech-review__button"
        onClick={(e) => { controls.skip(item); onDecided?.(e); }}
      >
        <X size={14} aria-hidden="true" />
        <span className="speech-review__button-label">{t('simpleConfig.reviewSpeechSkip', 'Skip')}</span>
      </button>
      <button
        type="button"
        className="speech-review__button speech-review__button--send"
        disabled={!item.ready}
        onClick={(e) => { controls.send(item); onDecided?.(e); }}
      >
        <Check size={14} aria-hidden="true" />
        <span className="speech-review__button-label">{t('simpleConfig.reviewSpeechSend', 'Send')}</span>
      </button>
    </div>
  );
}
