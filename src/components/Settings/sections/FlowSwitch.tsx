// src/components/Settings/sections/FlowSwitch.tsx
//
// One session switch drawn on the sound drawing's line (spec §6.6, owner 2026-12-08): a pill 26 × 14 centred at
// (x, y). It shows what the switch's row shows: a dim switch (the choice kept but not in effect) reads off at about
// 45 % and takes no input, as its greyed row does; a locked one adds a lock. The reason is the hover tip and is linked
// with aria-describedby. Its events stop here: the drawing's boxes take you to a setting, a switch changes one. A name
// drawn beside it (the notes box's Live and After) is part of it, so clicking the name flips it, as a label does.
import { useId, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { SessionSwitch } from '../../SettingsPage/sessionSwitches';

interface FlowSwitchProps {
  sw: SessionSwitch;
  x: number;
  y: number;
  /** The one copy a keyboard and a screen reader reach; a mirror (Translate's second row) is only for a pointer. */
  focusable: boolean;
  /** The switch's name. */
  label: string;
  /** The hover tip when there is no reason (default: the name; the state is aria-checked's). */
  tip?: string;
  /** Hovering a pair's either copy lights both. */
  hover?: boolean;
  onHover?: (on: boolean) => void;
  /**
   * Where a locked switch's lock goes: above the pill (default); on the line right of it where above would leave the
   * drawing (Passthrough's line runs along its top edge); or right of it inside a box, where above would cross the
   * box's top stroke.
   */
  lockSide?: 'above' | 'right' | 'inside';
  /**
   * The switch sits inside a filled box, where no line runs under it: it draws no page-coloured rect (that would show
   * as a patch on the box's tint), only an unpainted one for the pointer to land on.
   */
  inBox?: boolean;
  /** Drawn with the switch, in its coordinates (the pill centred at 0, 0): a name beside it. */
  children?: ReactNode;
}

/** The lock's place from the pill's centre, and how far right the line breaks under it. */
const LOCK = { above: { x: 9, y: -15, right: 16 }, right: { x: 22, y: -0.5, right: 28 }, inside: { x: 19, y: -0.5, right: 22.5 } } as const;

export function FlowSwitch({ sw, x, y, focusable, label, tip, hover, onHover, lockSide = 'above', inBox = false, children }: FlowSwitchProps) {
  const reasonId = useId();
  // What its row shows: a dim switch is off whatever the kept choice is, and nothing flips it.
  const checked = sw.on && !sw.dim;
  const inert = sw.disabled || sw.dim;
  const flip = () => { if (!inert) sw.flip(); };
  const title = sw.reason ?? tip ?? label;
  const classes = ['sound-flow__switch', checked ? 'is-on' : 'is-off', sw.dim && 'is-dim', sw.disabled && 'is-locked', hover && 'is-hover']
    .filter(Boolean).join(' ');
  const onClick = (e: MouseEvent) => { e.stopPropagation(); flip(); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    flip();
  };
  return (
    <g className={classes} data-switch={sw.id} transform={`translate(${x} ${y})`}
      {...(focusable
        ? { role: 'switch', 'aria-label': label, 'aria-checked': checked, 'aria-disabled': inert, 'aria-describedby': sw.reason ? reasonId : undefined, tabIndex: 0, onKeyDown }
        : { 'aria-hidden': true })}
      onClick={onClick} onMouseEnter={() => onHover?.(true)} onMouseLeave={() => onHover?.(false)}>
      <title>{title}</title>
      {focusable && sw.reason && <desc id={reasonId}>{sw.reason}</desc>}
      {/* Breaks the line under the pill (and a lock beside it), and is what a pointer lands on; in a box, only the latter. */}
      <rect className={inBox ? 'sound-flow__switch-hit' : 'sound-flow__switch-bg'} x={-16} y={-10} width={16 + (sw.disabled ? LOCK[lockSide].right : 16)} height={20} rx={5} />
      <rect className="sound-flow__switch-ring" x={-14} y={-8} width={28} height={16} rx={8} />
      <rect className="sound-flow__switch-track" x={-13} y={-7} width={26} height={14} rx={7} />
      <circle className="sound-flow__switch-knob" cx={checked ? 6 : -6} cy={0} r={5} />
      {children}
      {sw.disabled && (
        <g className="sound-flow__lock" aria-hidden="true" transform={`translate(${LOCK[lockSide].x} ${LOCK[lockSide].y})`}>
          <path d="M-2.5 0V-1.5a2.5 2.5 0 0 1 5 0V0" fill="none" strokeWidth={1.2} />
          <rect x={-3.5} y={0} width={7} height={5} rx={1} />
        </g>
      )}
    </g>
  );
}
