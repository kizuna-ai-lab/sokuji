import { useLayoutEffect, useState, type RefObject } from 'react';

/** What the timeline shows across unless it shows the whole. */
export const SPAN_MS = 30_000;
/** A tab narrower than this has the lanes' names above them. */
const NARROW = 600;
/** The column of names beside the lanes; `$lane-name` in Trial.scss. */
const NAME_WIDTH = 140;
/** 30 s are never squeezed into less: the timeline scrolls sideways instead. */
const MIN_TRACK = 600;
/** Before it is measured, and where nothing is laid out. */
const ASSUMED_WIDTH = 900;

export interface Scale {
  narrow: boolean;
  /** How wide one ms is. */
  pxPerMs: number;
  /** How much of the timeline is in view. */
  viewMs: number;
  /** What the lanes are drawn for: at least as much as is in view. */
  drawnMs: number;
}

/** How the timeline of `lengthMs` fits the element it scrolls in. */
export function useTimelineScale(scroller: RefObject<HTMLElement | null>, lengthMs: number, whole: boolean): Scale {
  const [width, setWidth] = useState(ASSUMED_WIDTH);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth > 0) setWidth(el.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scroller]);
  const narrow = width < NARROW;
  const track = width - (narrow ? 0 : NAME_WIDTH);
  // In steps, or the whole would shrink a little on every look at a running try.
  const wholeMs = Math.max(5000, Math.ceil(lengthMs / 5000) * 5000);
  const pxPerMs = whole ? track / wholeMs : Math.max(track, MIN_TRACK) / SPAN_MS;
  const viewMs = track / pxPerMs;
  return { narrow, pxPerMs, viewMs, drawnMs: whole ? wholeMs : Math.max(lengthMs, SPAN_MS, viewMs) };
}
