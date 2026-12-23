import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Send, SkipForward } from 'lucide-react';
import type { SpeechReviewItem } from '../../lib/session/ports';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import '../MainPanel/MainPanel.scss';

/** What Skip and Send do. The surface gives it: this list is also drawn where no session is (the overlay's page). */
export interface SpeechReviewControls {
  skip(item: SpeechReviewItem): void;
  send(item: SpeechReviewItem): void;
}

/** Skip and Send for the oldest sentence waiting: in its row, and in the bar where no row is on screen. */
export function SpeechReviewActions({ controls, reason, onDecided }: {
  controls: SpeechReviewControls;
  /** The id of the words that say why Send is off while the translation is still written. */
  reason: string;
  onDecided?(e: MouseEvent): void;
}) {
  const { t } = useTranslation();
  const item = useSpeechReviewStore((s) => s.items[0]);
  if (!item) return null;
  const skip = t('simpleConfig.reviewSpeechSkip', 'Skip');
  const send = t('simpleConfig.reviewSpeechSend', 'Send');
  return (
    <div className="speech-review__actions">
      <button
        type="button"
        className="speech-review__button"
        title={skip}
        onClick={(e) => { controls.skip(item); onDecided?.(e); }}
      >
        <SkipForward size={14} aria-hidden="true" />
        <span className="speech-review__button-label">{skip}</span>
      </button>
      <button
        type="button"
        className="speech-review__button speech-review__button--send"
        title={send}
        aria-describedby={item.ready ? undefined : reason}
        disabled={!item.ready}
        onClick={(e) => { controls.send(item); onDecided?.(e); }}
      >
        <Send size={14} aria-hidden="true" />
        <span className="speech-review__button-label">{send}</span>
      </button>
    </div>
  );
}
