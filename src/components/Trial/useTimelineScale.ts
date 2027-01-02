import { useLayoutEffect, useState, type RefObject } from 'react';

/** The most the timeline shows across unless it shows the whole. */
const SPAN_MS = 30_000;
/** What a try shorter than that is looked at closely by. */
const CLOSE_MS = 10_000;
/** A tab narrower than this has the lanes' names above them. */
const NARROW = 600;
/** The column of names beside the lanes; `$lane-name` in Trial.scss. */
const NAME_WIDTH = 140;
/** The near scale is never squeezed into less: the timeline scrolls sideways instead. */
const MIN_TRACK = 600;
/** Before it is measured, and where nothing is laid out. */
const ASSUMED_WIDTH = 900;
/** A scale this little larger shows nothing more. */
const WORTH_ZOOMING = 1.15;
/** A running try fills these one after the other, or its scale would change with every look at it. */
const STEPS_MS = [10_000, 15_000, 20_000, 30_000, 60_000, 120_000, 300_000];

/** The whole at once, or a part of it at a readable scale. */
export type Zoom = 'whole' | 'near';

export interface Scale {
  narrow: boolean;
  zoom: Zoom;
  /** The other zoom, where it shows something else. */
  other: Zoom | null;
  /** How wide one ms is. */
  pxPerMs: number;
  /** How much of the timeline is in view. */
  viewMs: number;
  /** What the lanes are drawn for: at least as much as is in view. */
  drawnMs: number;
}

/** The whole, with a little room after the last sound. */
function wholeOf(lengthMs: number, running: boolean): number {
  if (running) return STEPS_MS.find((step) => step >= lengthMs) ?? Math.ceil(lengthMs / 60_000) * 60_000;
  return Math.max(3000, Math.ceil((lengthMs * 1.02) / 1000) * 1000);
}

/** How a timeline of `lengthMs` fits `width` px. `picked`: the zoom the user chose; null: a long try near, a short one whole. */
export function scaleOf(width: number, lengthMs: number, running: boolean, picked: Zoom | null): Scale {
  const narrow = width < NARROW;
  const track = width - (narrow ? 0 : NAME_WIDTH);
  const wholeMs = wholeOf(lengthMs, running);
  const fit = track / wholeMs;
  const readable = Math.max(track, MIN_TRACK) / SPAN_MS;
  const long = readable > fit * WORTH_ZOOMING;
  const near = long ? readable : Math.max(track, MIN_TRACK) / CLOSE_MS;
  const zooms = near > fit * WORTH_ZOOMING;
  const zoom = !zooms ? 'whole' : picked ?? (long ? 'near' : 'whole');
  const pxPerMs = zoom === 'near' ? near : fit;
  const viewMs = track / pxPerMs;
  return { narrow, zoom, other: !zooms ? null : zoom === 'near' ? 'whole' : 'near', pxPerMs, viewMs, drawnMs: Math.max(wholeMs, viewMs) };
}

export function useTimelineScale(scroller: RefObject<HTMLElement | null>, lengthMs: number, running: boolean, picked: Zoom | null): Scale {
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
  return scaleOf(width, lengthMs, running, picked);
}
