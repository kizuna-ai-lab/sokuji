// src/lib/view/useDraftSettle.ts
//
// The moment an open translation segment closes (the adapter's `final`), for the conversation list and the
// subtitle bands: whether its text changed on closing and, if it did, how much of its start stayed. Both
// surfaces morph only the changed suffix and glow once, then go back to their ordinary rendering.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { commonWordPrefix } from './textTransition';

export interface DraftSettle {
  /** Characters of the closed text that the open text already showed (0 when unchanged). */
  prefix: number;
  /** The text changed on closing: only then is there a suffix to morph. */
  changed: boolean;
}

/** How long a settle lasts: past the suffix morph (220 ms) and the glow (1200 ms) both surfaces run. */
export const DRAFT_SETTLE_MS = 1400;

/**
 * The settle of a translation that was open and has just closed, or null. Set in a layout effect, so the frame
 * that shows the closed text already carries it, and cleared after `DRAFT_SETTLE_MS`, so karaoke, readings and
 * the tentative tail render as they always do afterwards. `active` is false for a source row, which never settles.
 */
export function useDraftSettle(active: boolean, open: boolean, text: string): DraftSettle | null {
  const [settle, setSettle] = useState<DraftSettle | null>(null);
  const before = useRef({ open, text });

  useLayoutEffect(() => {
    const prev = before.current;
    before.current = { open, text };
    if (!active) return;
    if (open) {
      setSettle(null);
      return;
    }
    if (!prev.open) {
      // A later update of the final text stops only the suffix morph; the settle (and its glow) runs on.
      if (prev.text !== text) setSettle((s) => (s && s.changed ? { ...s, changed: false } : s));
      return;
    }
    const changed = prev.text !== text;
    setSettle({ prefix: changed ? commonWordPrefix(prev.text, text) : 0, changed });
  }, [active, open, text]);

  useEffect(() => {
    if (!settle) return;
    const timer = setTimeout(() => setSettle(null), DRAFT_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settle]);

  return settle;
}
