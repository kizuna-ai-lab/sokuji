import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Captions, Check, ChevronsDownUp, ChevronsUpDown, type LucideIcon } from 'lucide-react';
import {
  autoUpdate, flip, FloatingPortal, offset, shift, size, useDismiss, useFloating, useInteractions,
} from '@floating-ui/react';
import { DISPLAY_VIEWS, type DisplayView } from '../../lib/view/displayView';
import type { FocusSurface } from '../../lib/view/focusView';
import { useConversationDisplayView, useSetConversationDisplayView } from '../../stores/conversationDisplayStore';
import { useSetSubtitleView, useSubtitleView } from '../../stores/subtitleStore';
import { ChildWindowPopover, useChildPopoverToggle } from '../Subtitle/ChildWindowPopover';
import './ViewMenuButton.scss';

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

export interface ViewMenuButtonProps {
  surface: FocusSurface;
  /** The toolbar's own button class. */
  className: string;
  /**
   * Where the menu opens: in the window (default), or in its own window for the desktop caption bar, whose window is
   * too short to hold it (as the export menu and the settings popover there).
   */
  popoverHost?: 'floating' | 'child-window';
}

/**
 * The view button: it shows the current view's icon and opens a menu of the three views, the current one checked.
 * A menu, not a cycling button: with three views the next one cannot be read from the icon.
 */
export function ViewMenuButton({ surface, className, popoverHost = 'floating' }: ViewMenuButtonProps) {
  const { t } = useTranslation();
  const labels = useViewLabels();
  const [view, setView] = useSurfaceView(surface);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const child = useChildPopoverToggle();
  const childHosted = popoverHost === 'child-window';
  const open = childHosted ? child.open : floatingOpen;
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const { refs, floatingStyles, context } = useFloating({
    open: floatingOpen,
    onOpenChange: setFloatingOpen,
    placement: 'bottom-end',
    middleware: [
      offset(4),
      flip(),
      shift({ padding: 8 }),
      // The extension's caption overlay can be shorter than the menu: held to the room there is, it scrolls inside
      // instead of running past the frame's edge (as the settings popover there).
      size({
        padding: 8,
        apply({ availableHeight, elements }) {
          Object.assign(elements.floating.style, { maxHeight: `${Math.max(0, availableHeight)}px`, overflowY: 'auto' });
        },
      }),
    ],
    whileElementsMounted: autoUpdate,
    strategy: 'fixed',
  });
  // Outside presses close it; the keys are this component's own (below).
  const dismiss = useDismiss(context, { escapeKey: false });
  const { getFloatingProps } = useInteractions([dismiss]);

  const close = (refocus: boolean) => {
    if (childHosted) child.onClose('action');
    else setFloatingOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const toggle = () => {
    if (childHosted) child.toggle();
    else setFloatingOpen((o) => !o);
  };
  const choose = (next: DisplayView) => {
    void setView(next);
    close(true);
  };

  // Opened, the focus goes to the view in use, so Enter keeps it and the arrows move from it. In its own window the
  // menu stays mounted, and the window is shown and focused (its host's effect, which runs first) before this one: it
  // is focused here. The floating menu's portal is attached after the render that opens it: its item takes the focus
  // when it mounts.
  const focusOnMount = useRef(false);
  useEffect(() => {
    focusOnMount.current = open;
    if (!open) return;
    const current = itemRefs.current[DISPLAY_VIEWS.indexOf(view)];
    if (current?.isConnected) {
      focusOnMount.current = false;
      current.focus();
    }
  }, [open, view]);
  const itemRef = (i: number, current: boolean) => (el: HTMLButtonElement | null) => {
    itemRefs.current[i] = el;
    if (el && current && focusOnMount.current) {
      focusOnMount.current = false;
      el.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = itemRefs.current.findIndex((el) => el === e.target);
    const n = DISPLAY_VIEWS.length;
    const move = (i: number) => { e.preventDefault(); itemRefs.current[(i + n) % n]?.focus(); };
    switch (e.key) {
      case 'ArrowDown': move(at + 1); break;
      case 'ArrowUp': move(at < 0 ? n - 1 : at - 1); break;
      case 'Home': move(0); break;
      case 'End': move(n - 1); break;
      case 'Enter':
      case ' ':
        if (at >= 0) { e.preventDefault(); choose(DISPLAY_VIEWS[at]); }
        break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'Tab': close(false); break;
    }
  };

  const Icon = ICONS[view];
  const name = t('displayView.button', 'View: {{view}}', { view: labels[view] });
  const menuName = t('displayView.menu', 'View');

  const menu = (
    <div
      role="menu"
      aria-label={menuName}
      className="view-menu"
      {...(childHosted
        ? { onKeyDown }
        : { ref: refs.setFloating, style: floatingStyles, ...getFloatingProps({ onKeyDown }) })}
    >
      {DISPLAY_VIEWS.map((v, i) => {
        const ItemIcon = ICONS[v];
        return (
          <button
            key={v}
            ref={itemRef(i, v === view)}
            type="button"
            role="menuitemradio"
            aria-checked={v === view}
            tabIndex={v === view ? 0 : -1}
            className="view-menu__item"
            onClick={() => choose(v)}
          >
            <ItemIcon size={14} aria-hidden="true" />
            <span>{labels[v]}</span>
            <span className="view-menu__check" aria-hidden="true">{v === view && <Check size={14} />}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      <button
        ref={(el) => { buttonRef.current = el; if (!childHosted) refs.setReference(el); }}
        type="button"
        className={className}
        onClick={toggle}
        title={name}
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Icon size={14} aria-hidden="true" />
      </button>
      {childHosted ? (
        <ChildWindowPopover open={child.open} onClose={child.onClose} anchorEl={buttonRef.current} width={180} height={124}>
          {menu}
        </ChildWindowPopover>
      ) : (
        floatingOpen && <FloatingPortal>{menu}</FloatingPortal>
      )}
    </>
  );
}
