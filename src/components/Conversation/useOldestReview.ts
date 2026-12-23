import { useEffect, useRef, type RefObject } from 'react';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import { OLDEST_REVIEW } from './SpeechReviewLine';

/**
 * Brings the oldest sentence waiting for Send into view when the hint asks (`viewOldest`). Following stops first, or
 * the next line to arrive would take the reader back to the newest. `on`: the list offers the review in its rows.
 */
export function useOldestReview(ref: RefObject<HTMLElement | null>, pause: () => void, on: boolean): void {
  const asked = useSpeechReviewStore((s) => s.viewOldestAsked);
  const answered = useRef(asked);
  useEffect(() => {
    if (answered.current === asked) return;
    answered.current = asked;
    const list = ref.current;
    const line = on ? list?.querySelector<HTMLElement>(OLDEST_REVIEW) : null;
    if (!list || !line) return;
    const box = list.getBoundingClientRect();
    // The whole row: its words are what the user decides on.
    const row = line.parentElement ?? line;
    // One taller than the list (a long exchange in the Focus view) cannot show its buttons that way: they win.
    const shown = row.getBoundingClientRect().height > box.height ? line : row;
    const { top, bottom } = shown.getBoundingClientRect();
    if (top < box.top || bottom > box.bottom) {
      pause();
      shown.scrollIntoView?.({ block: 'center' });
    }
    line.focus({ preventScroll: true });
    // Already in view, nothing moves: this shows which one it is.
    row.animate?.([{ backgroundColor: 'color-mix(in srgb, currentColor 14%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 900, easing: 'ease-out' });
  }, [asked, on, pause, ref]);
}
