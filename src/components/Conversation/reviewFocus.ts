import { useEffect, type MouseEvent, type RefObject } from 'react';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';

/**
 * A decision was just made with the keyboard: what shows the next sentence, its row or the bar, takes the focus its
 * button had, so Tab goes on from there. The whole of it, not its Send: a second Enter must not send a sentence not
 * read yet.
 */
let carryFocus = false;

/** After Skip or Send: the queue is already the next one. */
export function carryReviewFocus(e: MouseEvent): void {
  // A key press on a button is a click with no pointer detail.
  carryFocus = e.detail === 0 && useSpeechReviewStore.getState().items.length > 0;
}

/** Takes the focus carried from a decision once `ref` shows the oldest waiting sentence, named by `oldest`. */
export function useCarriedReviewFocus(ref: RefObject<HTMLElement | null>, oldest: string | undefined): void {
  useEffect(() => {
    const el = ref.current;
    // One behind the subtitle takeover has no box: the takeover's bar takes it.
    if (oldest === undefined || !carryFocus || !el || el.checkVisibility?.() === false) return;
    carryFocus = false;
    // The bar stays for the next sentence, and so does the button pressed.
    if (!el.contains(document.activeElement)) el.focus();
  }, [oldest, ref]);
}
