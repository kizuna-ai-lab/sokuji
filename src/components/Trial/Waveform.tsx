import { memo } from 'react';
import { BAR_MS } from './peaks';

/** Bars in one path: while a recording grows only the last path changes. */
const PATH_BARS = 100;
/** Quieter is drawn as silence. */
const FLOOR = 0.005;

/** A bar's half height, of a lane 1 high. Not linear: a quiet voice is still seen, and no recording is scaled to itself, which would make its bars jump as it grows. */
const half = (peak: number): number => (peak < FLOOR ? 0 : Math.min(0.48, 0.48 * peak ** 0.6));

function pathOf(peaks: readonly number[], from: number, to: number, step: number): string {
  let d = '';
  for (let bar = from; bar < to; bar++) {
    let peak = 0;
    for (let i = bar * step; i < Math.min(peaks.length, (bar + 1) * step); i++) peak = Math.max(peak, peaks[i]);
    const y = half(peak);
    if (y > 0) d += `M${bar} ${(0.5 - y).toFixed(3)}h.7v${(2 * y).toFixed(3)}h-.7z`;
  }
  return d;
}

/** Sound in one piece, a picture only: what it means is said by the lane it is in. `step`: how many of the 100 ms one bar shows. */
export const Waveform = memo(function Waveform({ peaks, step, className }: { peaks: readonly number[]; step: number; className: string }) {
  const bars = Math.ceil(peaks.length / step);
  if (bars === 0) return null;
  const paths: string[] = [];
  for (let from = 0; from < bars; from += PATH_BARS) paths.push(pathOf(peaks, from, Math.min(bars, from + PATH_BARS), step));
  return (
    <svg className={`trial-wave ${className}`} viewBox={`0 0 ${bars} 1`} preserveAspectRatio="none" aria-hidden="true"
      style={{ width: `calc(var(--trial-ms) * ${bars * step * BAR_MS})` }}>
      {paths.map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
});
