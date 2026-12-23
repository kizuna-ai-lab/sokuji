import { useEffect, useState, type RefObject } from 'react';

/** Whether the element has no box: a style sheet hides it, as the narrow layout does the conversation under a side panel. */
export function useHidden(ref: RefObject<HTMLElement | null>): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setHidden(entry.contentRect.width === 0 && entry.contentRect.height === 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return hidden;
}
