import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FOCUS_CAPTION_COLOR, FOCUS_DEFAULTS, FOCUS_RANGES, FOCUS_SMALL_MIX, type FocusSurface, type FocusViewSettings } from '../../lib/view/focusView';
import { useFocusView, useUpdateFocusView } from '../../stores/focusViewStore';
import { CONVERSATION_SCHEME_COLOURS } from '../../stores/conversationDisplayStore';
import { useFocusColours } from '../Focus/focusColours';
import { mixHex } from '../../utils/color';
import { ColorRow, OpacitySlider, PRESETS, RangeRow, type FollowChip } from './ColourControls';

export interface FocusColourRowsProps {
  surface: FocusSurface;
  /** `page`: the settings page's rows (worded first chips, sliders with their value on the right). */
  layout: 'popover' | 'page';
  /** The small-size slider; the settings page draws its own beside the big size. Default on. */
  smallSize?: boolean;
}

/**
 * The Focus view's colours (spec 2026-12-09, Settings): the big colour, the
 * small colour and the small size, and in caption mode its background and
 * opacity. Each colour row starts with the chip that leaves the colour unset:
 * "Follow theme" for the main window's big colour, "Default" (white) for
 * caption mode's, "Auto (big colour, lighter)" for the small colour.
 */
export function FocusColourRows({ surface, layout, smallSize = true }: FocusColourRowsProps): React.JSX.Element {
  const { t } = useTranslation();
  const settings = useFocusView(surface);
  const update = useUpdateFocusView();
  const colours = useFocusColours(surface);
  const page = layout === 'page';
  const main = surface === 'conversation';

  // One picker open at a time, as in the Detailed and Compact rows.
  const [openPicker, setOpenPicker] = useState<string | null>(null);
  const togglePicker = (key: string) => setOpenPicker((cur) => (cur === key ? null : key));

  const set = useCallback(
    async (patch: Partial<FocusViewSettings>) => { await update(surface, patch); },
    [update, surface],
  );

  const bigFollow: FollowChip = main
    ? {
      dark: CONVERSATION_SCHEME_COLOURS.dark.translationTextColor,
      light: CONVERSATION_SCHEME_COLOURS.light.translationTextColor,
      following: colours.bigFollows,
      follow: () => set({ bigColor: null }),
    }
    : {
      dark: FOCUS_CAPTION_COLOR,
      light: FOCUS_CAPTION_COLOR,
      following: colours.bigFollows,
      follow: () => set({ bigColor: null }),
      label: t('subtitle.settings.defaultColour', 'Default'),
    };
  const auto = mixHex(colours.big, colours.background, FOCUS_SMALL_MIX);
  const smallFollow: FollowChip = {
    dark: auto,
    light: auto,
    following: colours.smallAuto,
    follow: () => set({ smallColor: null }),
    label: t('focusView.autoColour', 'Auto (big colour, lighter)'),
  };

  // Esc with a picker open closes the picker and goes no further (the popover or the page would otherwise close).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || openPicker === null) return;
    e.preventDefault();
    const opener = e.currentTarget.querySelector<HTMLButtonElement>('button.swatch.custom[aria-expanded="true"]');
    setOpenPicker(null);
    opener?.focus();
  };

  const opacity = !main && (
    <OpacitySlider value={settings.bgOpacity} onCommit={(n) => set({ bgOpacity: n })} inline={page} />
  );

  return (
    <div className="focus-colour-rows" onKeyDown={onKeyDown}>
      <ColorRow
        labelKey="focusView.bigColor"
        labelDefault="Big text"
        defaultColor={colours.big}
        // Caption mode's list is the one without white, so its rows keep eight presets beside the white "Default".
        presets={main ? PRESETS.conversation.translation : PRESETS.subtitle.source}
        value={colours.big}
        onChange={(c) => set({ bigColor: c })}
        pickerOpen={openPicker === 'big'}
        onTogglePicker={() => togglePicker('big')}
        follow={bigFollow}
        worded={page}
      />
      <ColorRow
        labelKey="focusView.smallColor"
        labelDefault="Small text"
        defaultColor={colours.small}
        presets={PRESETS[surface].source}
        value={colours.small}
        onChange={(c) => set({ smallColor: c })}
        pickerOpen={openPicker === 'small'}
        onTogglePicker={() => togglePicker('small')}
        follow={smallFollow}
        worded={page}
      />
      {smallSize && <FocusSmallSize surface={surface} inline={page} />}
      {!main && (
        <ColorRow
          labelKey="subtitle.settings.bgColor"
          labelDefault="Display background"
          defaultColor={FOCUS_DEFAULTS.subtitle.bgColor}
          presets={PRESETS.subtitle.bg}
          value={settings.bgColor}
          onChange={(c) => set({ bgColor: c })}
          pickerOpen={openPicker === 'bg'}
          onTogglePicker={() => togglePicker('bg')}
          worded={page}
        />
      )}
      {opacity}
    </div>
  );
}

/** The small line's size, relative to the big line's: 40–100 %, in steps of 5. */
export function FocusSmallSize({ surface, inline }: { surface: FocusSurface; inline?: boolean }): React.JSX.Element {
  const { t } = useTranslation();
  const settings = useFocusView(surface);
  const update = useUpdateFocusView();
  return (
    <RangeRow
      label={t('focusView.smallScale', 'Small text size')}
      min={FOCUS_RANGES.smallScale.min}
      max={FOCUS_RANGES.smallScale.max}
      step={FOCUS_RANGES.smallScale.step}
      value={settings.smallScale}
      onCommit={(n) => update(surface, { smallScale: n })}
      inline={inline}
    />
  );
}
