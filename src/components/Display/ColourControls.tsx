import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import ColorPicker from './ColorPicker';

// The colour rows and sliders the gear popover and the settings page draw, in
// every view: Detailed and Compact's colours, and Focus's.

export type ColourSurface = 'subtitle' | 'conversation';
export type ColourRowKey = 'bg' | 'source' | 'translation';

// Eight presets per row, in every row of both surfaces, so the three rows
// line up (the owner's ask, 2026-10-22): with the first chip (the surface's
// fixed default, or the conversation's follow-theme chip) and the custom chip,
// every row is ten. A surface's own fixed default is never also a preset
// here, so the row never folds one away — the subtitle's lists leave out its
// black background and white source text. The count is pinned by the test
// that renders every row.
type SurfacePresets = Readonly<Record<ColourRowKey, readonly string[]>>;
export const PRESETS: Readonly<Record<ColourSurface, SurfacePresets>> = {
  conversation: {
    bg: ['#000000', '#1a1a1a', '#2a2a2a', '#0d2032', '#0f2419', '#fdf6e3', '#e8f0fe', '#FFFFFF'],
    source: ['#FFFFFF', '#E8E8E8', '#FFD27D', '#FFAA66', '#FF6B6B', '#000000', '#003B6F', '#1B5E20'],
    translation: ['#6CC5FF', '#10a37f', '#FFFFFF', '#A8E6CF', '#FFB86C', '#BD93F9', '#000000', '#7B1FA2'],
  },
  subtitle: {
    bg: ['#1a1a1a', '#2a2a2a', '#0d2032', '#0f2419', '#2b1d0e', '#fdf6e3', '#e8f0fe', '#FFFFFF'],
    source: ['#E8E8E8', '#9aa0a6', '#FFD27D', '#FFAA66', '#FF6B6B', '#000000', '#003B6F', '#1B5E20'],
    translation: ['#6CC5FF', '#10a37f', '#FFFFFF', '#A8E6CF', '#FFB86C', '#BD93F9', '#000000', '#7B1FA2'],
  },
};

const PICKER_DEBOUNCE_MS = 150;

/**
 * A row's first chip when the colour can be left unset: the two schemes'
 * colours it is split between (the same colour twice draws it solid), whether
 * it is the choice in force, and the way back to it. `label` names it; absent,
 * "Follow theme".
 */
export interface FollowChip {
  dark: string;
  light: string;
  following: boolean;
  follow: () => Promise<void>;
  label?: string;
}

// ──────────── Sliders ────────────
// Local state during pointer drag so we don't fire the setter (and the async
// persist behind it) for every intermediate value. The store is updated only
// when the user releases the pointer or finishes a keyboard interaction.

export interface RangeRowProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onCommit: (n: number) => unknown;
  /** A settings row: the label alone on the left, the slider and its value on the right. */
  inline?: boolean;
}

export const RangeRow: React.FC<RangeRowProps> = ({ label, min, max, step, value, onCommit, inline }) => {
  const id = useId();
  const [local, setLocal] = useState(value);

  // Sync local state if the bound value changes externally (hydration,
  // someone else's update).
  useEffect(() => {
    setLocal(value);
  }, [value]);

  const commit = useCallback(() => {
    if (local !== value) {
      void onCommit(local);
    }
  }, [local, value, onCommit]);

  const slider = (
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={local}
      onChange={(e) => setLocal(Number(e.target.value))}
      onPointerUp={commit}
      onKeyUp={commit}
    />
  );
  if (inline) {
    return (
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <span className="range">{slider}<output htmlFor={id}>{local}%</output></span>
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={id}>
        {label} ({local}%)
      </label>
      {slider}
    </div>
  );
};

/** Caption mode's background opacity, 0–100 %. */
export const OpacitySlider: React.FC<{
  value: number;
  onCommit: (n: number) => unknown;
  inline?: boolean;
}> = ({ value, onCommit, inline }) => {
  const { t } = useTranslation();
  return (
    <RangeRow
      label={t('subtitle.settings.bgOpacity', 'Background opacity')}
      min={0}
      max={100}
      step={1}
      value={value}
      onCommit={onCommit}
      inline={inline}
    />
  );
};

// ──────────── Reusable row with presets + custom chip ────────────

export interface ColorRowProps {
  labelKey: string;
  labelDefault: string;
  defaultColor: string;
  presets: readonly string[];
  value: string;
  onChange: (s: string) => Promise<void>;
  /** Whether this row's free-choice picker is expanded. */
  pickerOpen: boolean;
  onTogglePicker: () => void;
  /**
   * Given, the first chip is "Follow theme", split between the two schemes'
   * colours, selected while nothing is stored; clicking it clears the stored
   * colour, and `defaultColor` is not drawn. Absent, the first chip is the
   * fixed default.
   */
  follow?: FollowChip;
  /** The settings page: the first chip says what it is ("Follow theme", or "Default"), as the mock draws it. */
  worded?: boolean;
}

export const ColorRow: React.FC<ColorRowProps> = ({
  labelKey,
  labelDefault,
  defaultColor,
  presets,
  value,
  onChange,
  pickerOpen,
  onTogglePicker,
  follow,
  worded = false,
}) => {
  const { t } = useTranslation();
  const valueLower = value.toLowerCase();
  const following = follow?.following ?? false;

  // Without a follow chip, the first chip is this surface's fixed default,
  // and a duplicate of it later in the list is dropped (the lists leave the
  // defaults out, so this never fires; it is the safety net).
  const orderedPresets = useMemo(() => {
    if (follow) return presets;
    const defaultLower = defaultColor.toLowerCase();
    const rest = presets.filter((p) => p.toLowerCase() !== defaultLower);
    return [defaultColor, ...rest] as const;
  }, [defaultColor, presets, follow]);

  // A stored colour that happens to equal a scheme's is a custom colour, not
  // "follow": only the stored value's absence is that.
  const isCustom = !following && !orderedPresets.some((p) => p.toLowerCase() === valueLower);

  // Debounce the high-frequency change events emitted while the user
  // drags inside the picker.
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingPickerWrite = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = null;
  }, []);
  const onPickerChange = useCallback(
    (next: string) => {
      cancelPendingPickerWrite();
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        onChange(next);
      }, PICKER_DEBOUNCE_MS);
    },
    [onChange, cancelPendingPickerWrite],
  );
  useEffect(() => cancelPendingPickerWrite, [cancelPendingPickerWrite]);

  // A preset must supersede a picker write that is still in flight. The picker
  // is inline now, so both controls are on screen together and "drag, then
  // click a preset" is an ordinary sequence — without this the debounce fires
  // afterwards and silently reverts the preset.
  const onPresetClick = useCallback(
    (c: string) => {
      cancelPendingPickerWrite();
      onChange(c);
    },
    [onChange, cancelPendingPickerWrite],
  );
  const onFollowClick = useCallback(() => {
    cancelPendingPickerWrite();
    void follow?.follow();
  }, [follow, cancelPendingPickerWrite]);

  const followLabel = follow?.label ?? t('subtitle.settings.followTheme', 'Follow theme');

  return (
    <div className="field">
      <label>{t(labelKey, labelDefault)}</label>
      <div className="palette">
        {follow && (
          <button
            type="button"
            aria-label={worded ? undefined : followLabel}
            title={followLabel}
            className={`swatch follow${worded ? ' pill' : ''} ${following ? 'selected' : ''}`}
            style={worded ? undefined : { '--follow-dark': follow.dark, '--follow-light': follow.light } as React.CSSProperties}
            onClick={onFollowClick}
          >
            {worded && followLabel}
          </button>
        )}
        {orderedPresets.map((c, i) => {
          // Without a follow chip the first chip is the surface's fixed default: on the page, named so.
          const named = worded && !follow && i === 0;
          return (
            <button
              key={c}
              type="button"
              aria-label={named ? undefined : c}
              title={named ? c : undefined}
              className={`swatch${named ? ' pill' : ''} ${!following && valueLower === c.toLowerCase() ? 'selected' : ''}`}
              style={named ? undefined : { background: c }}
              onClick={() => onPresetClick(c)}
            >
              {named && t('subtitle.settings.defaultColour', 'Default')}
            </button>
          );
        })}
        <button
          type="button"
          className={`swatch custom ${isCustom ? 'selected' : ''}`}
          style={{ background: value }}
          title={t('subtitle.settings.customColor', 'Custom color')}
          aria-label={t('subtitle.settings.customColor', 'Custom color')}
          aria-expanded={pickerOpen}
          onClick={onTogglePicker}
        >
          <Plus size={10} />
        </button>
      </div>
      {pickerOpen && <ColorPicker value={value} onChange={onPickerChange} />}
    </div>
  );
};
