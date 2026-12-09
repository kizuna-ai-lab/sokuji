import { useCallback } from 'react';
import { FOCUS_RANGES, type FocusSurface } from '../../lib/view/focusView';
import {
  CONVERSATION_FONT_SIZE_MAX,
  CONVERSATION_FONT_SIZE_MIN,
  useConversationDisplayFontSize,
  useConversationDisplayView,
  useSetConversationDisplayFontSize,
} from '../../stores/conversationDisplayStore';
import { useFocusView, useUpdateFocusView } from '../../stores/focusViewStore';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  useSetSubtitleFontSize,
  useSubtitleFontSize,
  useSubtitleView,
} from '../../stores/subtitleStore';

export interface ViewSize {
  size: number;
  min: number;
  max: number;
  setSize(n: number): void;
}

/**
 * The text size A− / A+ change on a surface: in Detailed and Compact the size they share, in Focus the big line's.
 */
export function useViewSize(surface: FocusSurface): ViewSize {
  const focus = useFocusView(surface);
  const updateFocus = useUpdateFocusView();
  const mainView = useConversationDisplayView();
  const captionView = useSubtitleView();
  const mainSize = useConversationDisplayFontSize();
  const setMainSize = useSetConversationDisplayFontSize();
  const captionSize = useSubtitleFontSize();
  const setCaptionSize = useSetSubtitleFontSize();
  const inFocus = (surface === 'conversation' ? mainView : captionView) === 'focus';

  const setFocusSize = useCallback((n: number) => { void updateFocus(surface, { size: n }); }, [updateFocus, surface]);
  const setShared = surface === 'conversation' ? setMainSize : setCaptionSize;
  const setSharedSize = useCallback((n: number) => { void setShared(n); }, [setShared]);

  if (inFocus) return { size: focus.size, min: FOCUS_RANGES.size.min, max: FOCUS_RANGES.size.max, setSize: setFocusSize };
  return surface === 'conversation'
    ? { size: mainSize, min: CONVERSATION_FONT_SIZE_MIN, max: CONVERSATION_FONT_SIZE_MAX, setSize: setSharedSize }
    : { size: captionSize, min: FONT_SIZE_MIN, max: FONT_SIZE_MAX, setSize: setSharedSize };
}
