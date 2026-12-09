import { useTranslation } from 'react-i18next';
import { Captions, ChevronsDownUp, ChevronsUpDown, type LucideIcon } from 'lucide-react';
import { nextView, type DisplayView } from '../../lib/view/displayView';
import type { FocusSurface } from '../../lib/view/focusView';
import { useConversationDisplayView, useSetConversationDisplayView } from '../../stores/conversationDisplayStore';
import { useSetSubtitleView, useSubtitleView } from '../../stores/subtitleStore';

const ICONS: Readonly<Record<DisplayView, LucideIcon>> = {
  expanded: ChevronsDownUp,
  compact: ChevronsUpDown,
  focus: Captions,
};

/** A view's name, as every surface shows it. */
export function useViewLabels(): Readonly<Record<DisplayView, string>> {
  const { t } = useTranslation();
  return {
    expanded: t('displayView.expanded', 'Detailed'),
    compact: t('displayView.compact', 'Compact'),
    focus: t('displayView.focus', 'Focus'),
  };
}

/** A surface's view and its setter. */
export function useSurfaceView(surface: FocusSurface): [DisplayView, (v: DisplayView) => Promise<void>] {
  const mainView = useConversationDisplayView();
  const setMainView = useSetConversationDisplayView();
  const captionView = useSubtitleView();
  const setCaptionView = useSetSubtitleView();
  return surface === 'conversation' ? [mainView, setMainView] : [captionView, setCaptionView];
}

export interface ViewCycleButtonProps {
  surface: FocusSurface;
  /** The toolbar's own button class. */
  className: string;
}

/**
 * The view button: it shows the current view's icon, and each click goes to the next view (Detailed, Compact, Focus,
 * then Detailed again). Its name says both the view in use and the one a click goes to, as the icon alone cannot.
 */
export function ViewCycleButton({ surface, className }: ViewCycleButtonProps) {
  const { t } = useTranslation();
  const labels = useViewLabels();
  const [view, setView] = useSurfaceView(surface);
  const next = nextView(view);
  const Icon = ICONS[view];
  const name = t('displayView.cycle', 'View: {{view}} (click for {{next}})', { view: labels[view], next: labels[next] });

  return (
    <button type="button" className={className} onClick={() => void setView(next)} title={name} aria-label={name}>
      <Icon size={14} aria-hidden="true" />
    </button>
  );
}
