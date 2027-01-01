import { memo, useCallback, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { Block, Cut, LaneId, Timeline as TrialTimeline } from '../../lib/trial/timeline';
import type { Try } from '../../lib/trial/types';
import { Overview } from './Overview';
import { BAR_MS, heardPeaks } from './peaks';
import { isArrival, isResult, MOMENT_MS, type Item } from './timelineItems';
import type { Scale } from './useTimelineScale';
import { useTrialView } from './useTrial';
import { Waveform } from './Waveform';
import { blockTitle, cutTitle, laneName, seconds } from './words';

/** Room for a number, and for a word, in a block. */
const NUMBER_PX = 28;
const WORD_PX = 32;

const place = (fromMs: number, toMs: number): CSSProperties => ({ left: `calc(var(--trial-ms) * ${fromMs})`, width: `calc(var(--trial-ms) * ${toMs - fromMs})` });

interface BlockButtonProps extends Pick<Block, 'lane' | 'part' | 'original' | 'fromMs' | 'toMs' | 'source' | 'target' | 'tickMs'> {
  id: string;
  released: boolean;
  tunable: boolean;
  /** Where the drawing ends. */
  endMs: number;
  /** Shown inside it, where there is room. */
  shows: 'number' | 'words' | null;
  /** Its sound is drawn under it. */
  overSound: boolean;
  pressed: boolean;
  onPick(id: string): void;
}

/** One block. Its props are plain values, so a running try draws again only what changed. */
const BlockButton = memo(function BlockButton({ id, released, tunable, endMs, shows, overSound, pressed, onPick, ...block }: BlockButtonProps) {
  const { t, i18n } = useTranslation();
  const { lane, fromMs, toMs, source, target, tickMs, original } = block;
  const title = blockTitle(t, i18n.language, block, released);
  const label = [
    title,
    tunable ? t('trial.tunable', 'A setting changes this wait') : '',
    source ?? '',
    target ?? '',
  ].filter((part) => part.trim() !== '').join('. ');
  const look = overSound ? 'sound' : tunable ? 'tunable' : lane === 'heard' ? (original ? 'original' : 'heard') : lane === 'shown' || lane === 'target-text' ? 'text' : 'work';
  let inside: string | null = null;
  if (shows === 'number') inside = seconds(toMs - fromMs, i18n.language);
  else if (shows === 'words') inside = (source ?? target ?? '').trim();
  return (
    <button type="button" className={`trial-block trial-block--${look}`} style={place(fromMs, endMs)}
      aria-label={label} title={title} aria-pressed={pressed} onClick={() => onPick(id)}>
      {inside && <span aria-hidden="true" dir="auto">{inside}</span>}
      {lane === 'service' && tickMs !== undefined && <i className="trial-block__tick" style={{ left: `calc(var(--trial-ms) * ${tickMs - fromMs})` }} />}
    </button>
  );
});

const CutButton = memo(function CutButton({ id, atMs, about, kind, tunable, pressed, onPick }: Pick<Cut, 'atMs' | 'about' | 'kind'> & { id: string; tunable: boolean; pressed: boolean; onPick(id: string): void }) {
  const { t, i18n } = useTranslation();
  const title = cutTitle(t, i18n.language, { atMs, about, kind });
  return (
    <button type="button" className={`trial-cut trial-cut--${kind}${about ? ' trial-cut--about' : ''}${tunable ? ' trial-cut--tunable' : ''}`}
      style={{ left: `calc(var(--trial-ms) * ${atMs})` }} aria-label={title} title={title} aria-pressed={pressed} onClick={() => onPick(id)} />
  );
});

function Lane({ id, name, children }: { id: LaneId | 'before'; name: string; children: ReactNode }) {
  return (
    <div className={`trial-lane trial-lane--${id}`} role="group" aria-label={name}>
      <span className="trial-lane__name" aria-hidden="true">{name}</span>
      <div className="trial-lane__track">{children}</div>
    </div>
  );
}

function Axis({ drawnMs, pxPerMs }: { drawnMs: number; pxPerMs: number }) {
  const { t } = useTranslation();
  const step = [1, 2, 5, 10, 20, 30, 60].find((s) => s * 1000 * pxPerMs >= 44) ?? 60;
  const marks = Array.from({ length: Math.floor((drawnMs - 1) / (step * 1000)) + 1 }, (_, i) => i * step);
  return (
    <div className="trial-lane trial-axis" aria-hidden="true">
      <span className="trial-lane__name" />
      <div className="trial-lane__track">
        {marks.map((s) => <span key={s} style={{ left: `calc(var(--trial-ms) * ${s * 1000})` }}>{s === 0 ? t('trial.seconds', '{{n}} s', { n: 0 }) : s}</span>)}
      </div>
    </div>
  );
}

export interface TimelineProps {
  t: Try;
  /** The recording as bars (`peaksOf`). */
  said: readonly number[];
  timeline: TrialTimeline;
  items: readonly Item[];
  /** The try before it over the same recording, drawn last. */
  before: { t: Try; timeline: TrialTimeline } | null;
  /** How far a running try has come; null: it is over. */
  nowMs: number | null;
  /** How far it goes, or the try before it where that goes further. */
  lengthMs: number;
  scale: Scale;
  /** What `scale` was measured on. */
  scroller: RefObject<HTMLDivElement | null>;
  picked: string | null;
  onPick(key: string): void;
}

/** One try, top to bottom: what was said, who had it, what was heard. */
export function Timeline({ t: shown, said, timeline, items, before, nowMs, lengthMs, scale, scroller, picked, onPick }: TimelineProps) {
  const { t } = useTranslation();
  const { narrow, pxPerMs, viewMs, drawnMs } = scale;
  const whole = scale.zoom === 'whole';
  const { side, plan } = shown;
  const heard = heardPeaks(shown);
  const step = [1, 2, 5, 10, 20].find((s) => s * BAR_MS * pxPerMs >= 1.9) ?? 50;

  // ---- Where it is scrolled to ----

  /** The last place it was put by the code: any other came from the user. */
  const put = useRef(0);
  const following = useRef(true);
  const scrollTo = useCallback((ms: number) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, ms * pxPerMs);
    put.current = el.scrollLeft;
    // The whole has no place: the one the closer look was left at stays.
    if (!whole) useTrialView.setState({ place: { tryId: shown.id, fromMs: el.scrollLeft / pxPerMs } });
  }, [pxPerMs, shown.id, whole, scroller]);
  // Another try starts at its beginning; coming back to the tab, or another width, keeps the place.
  useLayoutEffect(() => {
    const { place: kept } = useTrialView.getState();
    following.current = true;
    scrollTo(kept.tryId === shown.id && !whole ? kept.fromMs : 0);
  }, [shown.id, whole, scrollTo]);
  // A running try is followed, until the user looks at an earlier place.
  useLayoutEffect(() => {
    if (nowMs === null || whole || !following.current) return;
    const ahead = nowMs - viewMs * 0.85;
    if (ahead > 0) scrollTo(ahead);
  }, [nowMs, whole, viewMs, scrollTo]);
  const onScroll = () => {
    const el = scroller.current!;
    if (whole || Math.abs(el.scrollLeft - put.current) < 2) return;
    following.current = el.scrollLeft > put.current;
    useTrialView.setState({ place: { tryId: shown.id, fromMs: el.scrollLeft / pxPerMs } });
  };
  const onGo = useCallback((ms: number) => {
    following.current = false;
    scrollTo(ms - viewMs / 2);
  }, [scrollTo, viewMs]);

  // ---- What is in the lanes ----

  const byLane = useMemo(() => {
    const lanes = new Map<LaneId, Array<Extract<Item, { kind: 'block' }>>>();
    for (const item of items) {
      if (item.kind !== 'block') continue;
      const lane = lanes.get(item.block.lane);
      if (lane) lane.push(item);
      else lanes.set(item.block.lane, [item]);
    }
    return lanes;
  }, [items]);

  const blocksOf = (lane: LaneId) => (byLane.get(lane) ?? []).map(({ key, block, released }, i, all) => {
    const moment = isArrival(block);
    const next = all[i + 1]?.block.fromMs ?? Infinity;
    const endMs = moment ? Math.min(block.fromMs + MOMENT_MS, next) : block.toMs;
    const px = (endMs - block.fromMs) * pxPerMs;
    const shows = moment ? (px >= WORD_PX ? 'words' : null) : !isResult(lane) && px >= NUMBER_PX ? 'number' : null;
    return (
      <BlockButton key={key} id={key} lane={lane} part={block.part} original={block.original} fromMs={block.fromMs} toMs={block.toMs} endMs={endMs}
        source={block.source} target={block.target} tickMs={block.tickMs} released={released} tunable={block.governs !== undefined}
        shows={shows} overSound={lane === 'heard' && heard !== null} pressed={picked === key} onPick={onPick} />
    );
  });

  return (
    <div className={`trial-timeline${narrow ? ' trial-timeline--narrow' : ''}`}>
      {lengthMs > viewMs && <Overview peaks={said} lengthMs={lengthMs} viewMs={viewMs} items={items} onGo={onGo} onPick={onPick} />}
      <div ref={scroller} className="trial-scroll" data-testid="trial-scroll" role="group" aria-label={t('trial.timeline', 'Timeline')} onScroll={onScroll}>
        <div className="trial-grid" style={{ '--trial-ms': `${pxPerMs}px`, '--trial-drawn': `${drawnMs * pxPerMs}px` } as CSSProperties}>
          {timeline.lanes.map((lane) => (
            <Lane key={lane} id={lane} name={laneName(t, lane, side)}>
              {lane === 'speech' && (
                <>
                  {timeline.held.map((h, i) => <span key={i} className="trial-held" style={place(h.startMs, h.endMs)} />)}
                  <Waveform peaks={said} step={step} className="trial-wave--said" />
                  {items.map((item) => item.kind === 'cut' && (
                    <CutButton key={item.key} id={item.key} atMs={item.cut.atMs} about={item.cut.about} kind={item.cut.kind}
                      tunable={item.cut.kind === 'service' && plan.tunes.includes('cut')} pressed={picked === item.key} onPick={onPick} />
                  ))}
                </>
              )}
              {lane === 'heard' && heard && (
                <>
                  <Waveform peaks={heard.translated} step={step} className="trial-wave--heard" />
                  <Waveform peaks={heard.original} step={step} className="trial-wave--original" />
                </>
              )}
              {blocksOf(lane)}
            </Lane>
          ))}
          {before && (
            <Lane id="before" name={laneName(t, 'before', side)}>
              <Before {...before} step={step} />
            </Lane>
          )}
          <Axis drawnMs={drawnMs} pxPerMs={pxPerMs} />
        </div>
      </div>
    </div>
  );
}

/** What was heard, or shown, in the try before: a picture to compare with, which is looked at closely by showing that try. */
function Before({ t: last, timeline, step }: { t: Try; timeline: TrialTimeline; step: number }) {
  const heard = heardPeaks(last);
  if (heard) return <Waveform peaks={heard.translated} step={step} className="trial-wave--before" />;
  const lane = timeline.lanes.includes('heard') ? 'heard' : 'shown';
  return timeline.blocks.filter((b) => b.lane === lane && !b.original).map((b, i) => <span key={i} className="trial-block trial-block--before" style={place(b.fromMs, b.toMs)} />);
}
