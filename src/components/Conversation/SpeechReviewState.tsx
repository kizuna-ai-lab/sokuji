import { Clock, LoaderCircle, Send, TriangleAlert, Volume2, VolumeX } from 'lucide-react';
import type { SpeechReviewMark } from '../../stores/speechReviewStore';

const ICONS = {
  ready: Clock,
  open: LoaderCircle,
  behind: Clock,
  queued: Send,
  played: Volume2,
  partial: TriangleAlert,
  unsent: VolumeX,
} as const;

/** Where a reviewed sentence stands, in words with an icon. Plain text, never a badge: it must not look pressable. */
export function SpeechReviewState({ mark, label, id, live }: {
  mark: SpeechReviewMark;
  label: string;
  id?: string;
  /** Read out when it changes: a row still waiting. The bar is read out whole. */
  live?: boolean;
}) {
  const Icon = ICONS[mark];
  return (
    <span className={`speech-review__state speech-review__state--${mark}`}>
      <Icon size={13} aria-hidden="true" />
      <span id={id} className="speech-review__state-label" aria-live={live ? 'polite' : undefined}>{label}</span>
    </span>
  );
}
