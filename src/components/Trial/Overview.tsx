import { useTranslation } from 'react-i18next';
import type { CSSProperties } from 'react';
import { longestWaits, type Item } from './timelineItems';
import { Waveform } from './Waveform';
import { blockTitle, seconds } from './words';
import { useTrialView } from './useTrial';

interface OverviewProps {
  peaks: readonly number[];
  lengthMs: number;
  viewMs: number;
  items: readonly Item[];
  /** Puts this place in the middle of the timeline. */
  onGo(ms: number): void;
  onPick(key: string): void;
}

/** About as many bars as the strip has room for. */
const BARS = 300;
/** Marks nearer than this share of the strip to the one before it have no room for their number. */
const ROOM = 0.1;

/** The whole of a long recording in one strip: where the timeline is in it, and where the waits were longest. */
export function Overview({ peaks, lengthMs, viewMs, items, onGo, onPick }: OverviewProps) {
  const { t, i18n } = useTranslation();
  const fromMs = useTrialView((s) => s.place.fromMs);
  const at = (ms: number) => `${(Math.min(ms, lengthMs) / lengthMs) * 100}%`;
  const middle = Math.round(Math.min(lengthMs, fromMs + viewMs / 2));
  let numberedMs = -Infinity;
  return (
    <div className="trial-overview">
      {/* The strip is as wide as the recording is long, whatever its width: one ms is a share of it. */}
      <div className="trial-overview__sound" style={{ '--trial-ms': `${100 / lengthMs}%` } as CSSProperties}>
        <Waveform peaks={peaks} step={Math.max(1, Math.ceil(peaks.length / BARS))} className="trial-wave--said" />
      </div>
      {/* A running try is drawn further than it has come: what is in view may go on past the strip, the box may not. */}
      <span className="trial-overview__view" aria-hidden="true" style={{ left: at(fromMs), width: at(Math.min(viewMs, Math.max(0, lengthMs - fromMs))) }} />
      <input type="range" className="trial-overview__place" min={0} max={Math.round(lengthMs)} step={1000} value={middle}
        aria-label={t('trial.overview.place', 'Place in the recording')}
        aria-valuetext={t('trial.overview.at', 'At {{at}} s', { at: seconds(middle, i18n.language, 0) })}
        onChange={(e) => onGo(Number(e.target.value))} />
      {longestWaits(items, 3).map(({ key, block, released }) => {
        const label = t('trial.overview.wait', 'Go to one of the longest waits. {{what}}', { what: blockTitle(t, i18n.language, block, released) });
        const middleMs = (block.fromMs + block.toMs) / 2;
        const numbered = middleMs - numberedMs >= lengthMs * ROOM;
        if (numbered) numberedMs = middleMs;
        return (
          <button key={key} type="button" className={`trial-overview__wait${block.governs ? ' trial-overview__wait--tunable' : ''}${numbered ? '' : ' trial-overview__wait--plain'}`}
            style={{ left: at(middleMs) }} aria-label={label} title={label}
            onClick={() => { onGo(middleMs); onPick(key); }}>
            {numbered && <span aria-hidden="true">{t('trial.seconds', '{{n}} s', { n: seconds(block.toMs - block.fromMs, i18n.language) })}</span>}
          </button>
        );
      })}
    </div>
  );
}
