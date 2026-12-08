import { useCallback, useRef, type KeyboardEvent } from 'react';

/**
 * The keys of a row of tabs: arrows move to the next or previous (wrapping), Home and End to the first and last;
 * the tab reached takes focus and is selected. `ref(index)` goes on each tab's button, `onKeyDown` on its key handler.
 */
export function useTabKeys(count: number, select: (index: number) => void) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = useCallback((e: KeyboardEvent, index: number) => {
    let next: number;
    switch (e.key) {
      case 'ArrowRight': next = (index + 1) % count; break;
      case 'ArrowLeft': next = (index - 1 + count) % count; break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      default: return;
    }
    e.preventDefault();
    const tab = refs.current[next];
    if (tab) {
      tab.focus();
      select(next);
    }
  }, [count, select]);

  const ref = useCallback((index: number) => (el: HTMLButtonElement | null) => { refs.current[index] = el; }, []);
  return { ref, onKeyDown };
}
