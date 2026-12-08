// src/components/Settings/sections/flowParts.tsx
//
// The sound drawing's pieces that stand on their own: the geometry its boxes share, text squeezed to its room, and the
// box that holds one or more stages of the run plan (a unit that does several is one box with a divider per stage).
import { Fragment, useId, useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { RUN_STAGES, type RunStage } from '../../../lib/lineup/types';

/** The stages one unit of the run plan serves, and the service that does it (its display name, for the hover tip). */
export interface FlowGroup { stages: readonly RunStage[]; service: string | null }

export const BOX_H = 34;
/** The stage slots along a row (spec §6.6's geometry). */
export const SLOT: Readonly<Record<RunStage, readonly [number, number]>> = { transcription: [128, 188], translation: [238, 298], speech: [348, 416] };
/** Where the stages' parts of a merged box meet: the middle of the 50-unit gaps the switches sit in. */
export const DIVIDER_X = [213, 323] as const;

export type BoxState = 'on' | 'off' | 'warn';

/** A piece of a side's row: the stages one box holds, and the group that runs them (none: no unit runs them). */
export interface Piece { stages: RunStage[]; group: FlowGroup | null }

/** Text centred at x (or ending there), never wider than `max`. */
export function FitText({ x, y, max, className, anchor = 'middle', hidden, children }: { x: number; y: number; max: number; className?: string; anchor?: 'middle' | 'end'; hidden?: boolean; children: string }) {
  const ref = useRef<SVGTextElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.getComputedTextLength !== 'function') return;
    el.removeAttribute('textLength');
    el.removeAttribute('lengthAdjust');
    if (el.getComputedTextLength() > max) {
      el.setAttribute('textLength', String(max));
      el.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  }, [children, max]);
  return <text ref={ref} className={className} x={x} y={y} textAnchor={anchor} fill="currentColor" aria-hidden={hidden || undefined}>{children}</text>;
}

/**
 * A box holding one or more stages: its outline, each stage's part filled on or off by itself, a divider between parts.
 * A merged box names each part by its stage (`names`), where that stage's own box would (spec §6.6), clear of the
 * switch on the divider; its whole name ("Transcribe + translate") is only in its tips. A box of one stage shows
 * `label`. `wrap` gives each stage's name its way in, so a name, not the box, is what a pointer finds.
 */
export function StageBox({ piece, x0, x1, y, label, names, state, partOn, switchAt, wrap = (_stage, name) => name }: { piece: Piece; x0: number; x1: number; y: number; label: string; names: Record<RunStage, string>; state: BoxState; partOn: (stage: RunStage) => boolean; switchAt: ReadonlyArray<number | null>; wrap?: (stage: RunStage, name: ReactElement) => ReactNode }) {
  const clip = `sound-flow-clip-${useId().replace(/:/g, '')}`;
  const merged = piece.stages.length > 1;
  // A part runs from the previous divider (or the box's edge) to the next (or the box's other edge).
  const edges = [x0, ...piece.stages.slice(0, -1).map((stage) => DIVIDER_X[RUN_STAGES.indexOf(stage)]), x1];
  return (
    <g className={`sound-flow__box is-${state}${merged ? ' is-merged' : ''}`} data-flow-stages={piece.stages.join(' ')}>
      <rect x={x0} y={y} width={x1 - x0} height={BOX_H} rx={6} fill="none" stroke="currentColor" />
      {merged && (
        <>
          <clipPath id={clip}><rect x={x0} y={y} width={x1 - x0} height={BOX_H} rx={6} /></clipPath>
          {piece.stages.map((stage, i) => (
            <path key={stage} className={`sound-flow__part ${partOn(stage) ? 'is-on' : 'is-off'}`} clipPath={`url(#${clip})`}
              d={`M${edges[i]} ${y}H${edges[i + 1]}V${y + BOX_H}H${edges[i]}Z`} />
          ))}
          {/* A divider a switch sits on is drawn in two, above and below the switch, so it does not show through a dim one. */}
          {edges.slice(1, -1).map((edge) => switchAt.includes(edge) ? (
            <Fragment key={edge}>
              <line className="sound-flow__divider" x1={edge} x2={edge} y1={y} y2={y + BOX_H / 2 - 10} />
              <line className="sound-flow__divider" x1={edge} x2={edge} y1={y + BOX_H / 2 + 10} y2={y + BOX_H} />
            </Fragment>
          ) : <line key={edge} className="sound-flow__divider" x1={edge} x2={edge} y1={y} y2={y + BOX_H} />)}
          {piece.stages.map((stage) => {
            const [s0, s1] = SLOT[stage];
            return (
              <Fragment key={`name-${stage}`}>
                {wrap(stage, (
                  <FitText className={`sound-flow__part-name ${partOn(stage) ? 'is-on' : 'is-off'}`} x={(s0 + s1) / 2} y={y + BOX_H / 2 + 4} max={s1 - s0 - 8}>
                    {names[stage]}
                  </FitText>
                ))}
              </Fragment>
            );
          })}
        </>
      )}
      {!merged && wrap(piece.stages[0], <FitText x={(x0 + x1) / 2} y={y + BOX_H / 2 + 4} max={x1 - x0 - 8}>{label}</FitText>)}
    </g>
  );
}
