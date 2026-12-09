import { useCallback } from 'react';
import type { FocusSurface } from '../../lib/view/focusView';
import { useConversationDisplayView } from '../../stores/conversationDisplayStore';
import { useFocusView, useUpdateFocusView } from '../../stores/focusViewStore';
import {
  useParticipantDisplayMode,
  useSetParticipantDisplayMode,
  useSetSpeakerDisplayMode,
  useSpeakerDisplayMode,
  type DisplayMode,
} from '../../stores/settingsStore';
import {
  useSetSubtitleParticipantDisplayMode,
  useSetSubtitleSpeakerDisplayMode,
  useSubtitleParticipantDisplayMode,
  useSubtitleSpeakerDisplayMode,
  useSubtitleView,
} from '../../stores/subtitleStore';

export interface SideModes {
  mine: DisplayMode;
  theirs: DisplayMode;
  setMine(mode: DisplayMode): void;
  setTheirs(mode: DisplayMode): void;
}

/**
 * What each side of a surface shows, in the view that surface draws now: the Focus view keeps its own, Detailed and
 * Compact share the surface's (the main window's in settings, caption mode's in its own store). The side buttons, the
 * export menu and the Display settings page all go through here, so they act on the view on screen.
 */
export function useSideModes(surface: FocusSurface): SideModes {
  const focus = useFocusView(surface);
  const updateFocus = useUpdateFocusView();
  const mainView = useConversationDisplayView();
  const captionView = useSubtitleView();
  const main = {
    mine: useSpeakerDisplayMode(),
    theirs: useParticipantDisplayMode(),
    setMine: useSetSpeakerDisplayMode(),
    setTheirs: useSetParticipantDisplayMode(),
  };
  const caption = {
    mine: useSubtitleSpeakerDisplayMode(),
    theirs: useSubtitleParticipantDisplayMode(),
    setMine: useSetSubtitleSpeakerDisplayMode(),
    setTheirs: useSetSubtitleParticipantDisplayMode(),
  };
  const view = surface === 'conversation' ? mainView : captionView;
  const shared = surface === 'conversation' ? main : caption;
  const inFocus = view === 'focus';

  const setFocusMine = useCallback((mode: DisplayMode) => { void updateFocus(surface, { mine: mode }); }, [updateFocus, surface]);
  const setFocusTheirs = useCallback((mode: DisplayMode) => { void updateFocus(surface, { theirs: mode }); }, [updateFocus, surface]);
  const { setMine: setSharedMine, setTheirs: setSharedTheirs } = shared;
  const setMine = useCallback((mode: DisplayMode) => { void setSharedMine(mode); }, [setSharedMine]);
  const setTheirs = useCallback((mode: DisplayMode) => { void setSharedTheirs(mode); }, [setSharedTheirs]);

  return inFocus
    ? { mine: focus.mine, theirs: focus.theirs, setMine: setFocusMine, setTheirs: setFocusTheirs }
    : { mine: shared.mine, theirs: shared.theirs, setMine, setTheirs };
}
