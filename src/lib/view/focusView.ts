/**
 * The Focus view's settings, as each surface stores them (`settings.common.focusView.main` / `.caption`): one language
 * drawn big, the other small and light. Pure: the shape, the per-surface defaults, the ranges, and the clamp that
 * turns whatever was stored into a complete, valid object.
 */
import type { DisplayMode } from '../../stores/subtitleStore';

/** The main window (`conversation`) or caption mode (`subtitle`), as in the Display settings page. */
export type FocusSurface = 'conversation' | 'subtitle';
/** What the main window draws above each exchange. */
export type FocusHeader = 'label' | 'none' | 'avatar' | 'time';
export type FocusEmphasis = 'translation' | 'source';
export type FocusWeight = 400 | 500 | 700;
export type FocusAlign = 'center' | 'start';

export interface FocusViewSettings {
  mine: DisplayMode;
  theirs: DisplayMode;
  /** Main window only. */
  header: FocusHeader;
  /** Which side is drawn big. */
  emphasis: FocusEmphasis;
  /** The big line, in px. */
  size: number;
  /** The small line, in % of `size`. */
  smallScale: number;
  /** The big line; the small line is always 400. */
  weight: FocusWeight;
  /** null: the theme's translation colour (main window) or white (caption mode). */
  bigColor: string | null;
  /** null: the big colour, muted toward the background. */
  smallColor: string | null;
  /** My side's exchanges drawn at reduced opacity. */
  dimMine: boolean;
  /** Caption mode only: how many exchanges are shown. */
  lines: number;
  /** Caption mode only. */
  align: FocusAlign;
  /** Caption mode only: every exchange but the newest is faded. */
  fadeOlder: boolean;
  /** Caption mode only: the bar's background. */
  bgColor: string;
  /** Caption mode only, 0–100. */
  bgOpacity: number;
}

const SHARED: FocusViewSettings = {
  mine: 'both',
  theirs: 'both',
  header: 'label',
  emphasis: 'translation',
  size: 22,
  smallScale: 70,
  weight: 500,
  bigColor: null,
  smallColor: null,
  dimMine: false,
  lines: 2,
  align: 'center',
  fadeOlder: true,
  bgColor: '#000000',
  bgOpacity: 80,
};

export const FOCUS_DEFAULTS: Readonly<Record<FocusSurface, Readonly<FocusViewSettings>>> = Object.freeze({
  conversation: Object.freeze({ ...SHARED }),
  subtitle: Object.freeze({ ...SHARED, size: 32, smallScale: 65 }),
});

/** Caption mode's big colour until one is set. */
export const FOCUS_CAPTION_COLOR = '#ffffff';
/** An unset small colour: the big colour at this share (%) over the background. */
export const FOCUS_SMALL_MIX = 58;

export const FOCUS_RANGES = {
  size: { min: 12, max: 64, step: 2 },
  smallScale: { min: 40, max: 100, step: 5 },
  lines: { min: 1, max: 4 },
  bgOpacity: { min: 0, max: 100 },
} as const;

export const FOCUS_STORAGE_KEY: Readonly<Record<FocusSurface, string>> = Object.freeze({
  conversation: 'settings.common.focusView.main',
  subtitle: 'settings.common.focusView.caption',
});

const MODES: readonly DisplayMode[] = ['both', 'translation', 'source', 'none'];
const HEADERS: readonly FocusHeader[] = ['label', 'none', 'avatar', 'time'];
const EMPHASES: readonly FocusEmphasis[] = ['translation', 'source'];
const WEIGHTS: readonly FocusWeight[] = [400, 500, 700];
const ALIGNS: readonly FocusAlign[] = ['center', 'start'];
const HEX = /^#[0-9a-f]{6}$/i;

function oneOf<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/** A finite number, clamped to [min, max] and rounded to a whole number (or to `step`, when given). */
function inRange(v: unknown, range: { min: number; max: number }, fallback: number, step?: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const unit = step ?? 1;
  const rounded = Math.round(v / unit) * unit;
  return Math.min(range.max, Math.max(range.min, rounded));
}

function colourOrNull(v: unknown, fallback: string | null): string | null {
  if (v === null) return null;
  return typeof v === 'string' && HEX.test(v) ? v : fallback;
}

/**
 * Whatever was stored, as a complete and valid settings object: each field is kept when valid (numbers clamped to
 * range), else taken from the surface's defaults. Fields this version does not know are dropped.
 */
export function clampFocusView(raw: unknown, surface: FocusSurface): FocusViewSettings {
  const d = FOCUS_DEFAULTS[surface];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...d };
  const r = raw as Record<string, unknown>;
  return {
    mine: oneOf(r.mine, MODES, d.mine),
    theirs: oneOf(r.theirs, MODES, d.theirs),
    header: oneOf(r.header, HEADERS, d.header),
    emphasis: oneOf(r.emphasis, EMPHASES, d.emphasis),
    size: inRange(r.size, FOCUS_RANGES.size, d.size),
    smallScale: inRange(r.smallScale, FOCUS_RANGES.smallScale, d.smallScale, FOCUS_RANGES.smallScale.step),
    weight: oneOf(r.weight, WEIGHTS, d.weight),
    bigColor: colourOrNull(r.bigColor, d.bigColor),
    smallColor: colourOrNull(r.smallColor, d.smallColor),
    dimMine: typeof r.dimMine === 'boolean' ? r.dimMine : d.dimMine,
    lines: inRange(r.lines, FOCUS_RANGES.lines, d.lines),
    align: oneOf(r.align, ALIGNS, d.align),
    fadeOlder: typeof r.fadeOlder === 'boolean' ? r.fadeOlder : d.fadeOlder,
    bgColor: typeof r.bgColor === 'string' && HEX.test(r.bgColor) ? r.bgColor : d.bgColor,
    bgOpacity: inRange(r.bgOpacity, FOCUS_RANGES.bgOpacity, d.bgOpacity),
  };
}
