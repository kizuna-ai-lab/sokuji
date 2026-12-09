import { CONVERSATION_SCHEME_COLOURS, useConversationColours } from '../../stores/conversationDisplayStore';
import { useFocusView } from '../../stores/focusViewStore';
import { FOCUS_CAPTION_COLOR, FOCUS_SMALL_MIX, type FocusSurface, type FocusViewSettings } from '../../lib/view/focusView';
import { toneOf } from '../../lib/view/tone';
import { mixHex } from '../../utils/color';

export interface FocusColours {
  big: string;
  /** No big colour stored: the main window follows its scheme, caption mode draws white. */
  bigFollows: boolean;
  small: string;
  smallAuto: boolean;
  background: string;
}

/**
 * The colours the Focus view draws. The main window's big line, unset,
 * follows the scheme its background reads as, as an unset translation colour
 * does; caption mode's colours are its own. `mainBackground` is the main
 * window's background as drawn (caption mode has its own in `settings`).
 */
export function focusColours(surface: FocusSurface, settings: FocusViewSettings, mainBackground: string): FocusColours {
  const background = surface === 'conversation' ? mainBackground : settings.bgColor;
  const unsetBig = surface === 'conversation'
    ? CONVERSATION_SCHEME_COLOURS[toneOf(background)].translationTextColor
    : FOCUS_CAPTION_COLOR;
  const big = settings.bigColor ?? unsetBig;
  return {
    big,
    bigFollows: settings.bigColor === null,
    small: settings.smallColor ?? mixHex(big, background, FOCUS_SMALL_MIX),
    smallAuto: settings.smallColor === null,
    background,
  };
}

export function useFocusColours(surface: FocusSurface): FocusColours {
  const settings = useFocusView(surface);
  const main = useConversationColours();
  return focusColours(surface, settings, main.bgColor);
}
