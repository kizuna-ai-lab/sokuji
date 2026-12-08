// src/components/SettingsPage/useFlowFits.ts
//
// Whether the sound drawing has room: its place at least 640 px wide, and not in the extension (owner, 2026-12-08).
// The width is the drawing's place, measured, not the window's form (a narrow-form window wider than about 700 px can
// show it); where it does not fit, the switch list takes its place.
import { useLayoutEffect, useState, type RefObject } from 'react';
import { isExtension } from '../../utils/environment';

export const FLOW_MIN = 640;

export function useFlowFits(place: RefObject<HTMLElement | null>): boolean {
  const measure = () => {
    if (isExtension()) return false;
    const width = place.current?.getBoundingClientRect().width || window.innerWidth;
    return width >= FLOW_MIN;
  };
  const [fits, setFits] = useState(() => !isExtension() && window.innerWidth >= FLOW_MIN);
  useLayoutEffect(() => {
    const update = () => setFits(measure());
    update();
    if (typeof ResizeObserver !== 'undefined' && place.current) {
      const observer = new ResizeObserver(update);
      observer.observe(place.current);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return fits;
}
