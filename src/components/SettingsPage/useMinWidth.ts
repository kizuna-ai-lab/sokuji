// src/components/SettingsPage/useMinWidth.ts
//
// Whether a place has at least `min` px of width, measured on the element (the window's width until it is measured),
// never in the extension: the one rule behind the page's wide form (`useWideForm`) and the sound drawing (`useFlowFits`).
import { useLayoutEffect, useState, type RefObject } from 'react';
import { isExtension } from '../../utils/environment';

export function useMinWidth(root: RefObject<HTMLElement | null>, min: number): boolean {
  const measure = () => {
    if (isExtension()) return false;
    const width = root.current?.getBoundingClientRect().width || window.innerWidth;
    return width >= min;
  };
  const [wide, setWide] = useState(() => !isExtension() && window.innerWidth >= min);
  useLayoutEffect(() => {
    const update = () => setWide(measure());
    update();
    if (typeof ResizeObserver !== 'undefined' && root.current) {
      const observer = new ResizeObserver(update);
      observer.observe(root.current);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return wide;
}
