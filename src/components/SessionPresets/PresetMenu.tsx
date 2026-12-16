import { useCallback, useRef, type KeyboardEvent } from 'react';
import { autoUpdate, flip, FloatingPortal, offset, shift, size, useDismiss, useFloating, useInteractions } from '@floating-ui/react';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { usePresetStore, type PresetSurface } from '../../lib/presets/store';
import { summaryOf, useLiveSummary, useSummaryText } from '../../lib/presets/summary';
import '../MainPanel/ModeDevicePopover.scss';
import './SessionPresets.scss';

export interface PresetAction {
  id: string;
  label: string;
  disabled?: boolean;
  /** A line under the label: why it is disabled. */
  note?: string;
  onSelect(): void;
}

export interface PresetMenuProps {
  anchor: HTMLElement;
  placement: 'bottom-end' | 'top-end';
  surface: PresetSurface;
  hint: string | undefined;
  actions: readonly PresetAction[];
  onClose(): void;
}

const ITEMS = '[role="menuitemradio"]:not(:disabled), [role="menuitem"]:not(:disabled)';

/**
 * The presets and what can be done with them, in the mode picker's popover classes: the settings page's title row
 * opens it downward, the main screen's footer button upward.
 */
export function PresetMenu({ anchor, placement, surface, hint, actions, onClose }: PresetMenuProps) {
  const { t } = useTranslation();
  const presets = usePresetStore((s) => s.presets);
  const current = usePresetStore((s) => s.current);
  const summaryText = useSummaryText();
  const live = useLiveSummary();
  const menu = useRef<HTMLDivElement | null>(null);
  const started = useRef(false);

  const { refs, floatingStyles, context } = useFloating({
    open: true,
    onOpenChange: (next) => { if (!next) { anchor.focus(); onClose(); } },
    placement,
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip(),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableWidth, availableHeight, elements }) {
          Object.assign(elements.floating.style, {
            maxHeight: `${Math.max(0, availableHeight)}px`,
            maxWidth: `${Math.max(0, availableWidth)}px`,
          });
        },
      }),
    ],
    elements: { reference: anchor },
  });
  // The anchor toggles the menu itself.
  const dismiss = useDismiss(context, { outsidePress: (event) => !(event.target instanceof Node && anchor.contains(event.target)) });
  const { getFloatingProps } = useInteractions([dismiss]);

  // The focus starts on the current preset (else the first row), as the menu is attached: its portal mounts after this
  // component does, so an effect would find nothing yet.
  const setFloating = refs.setFloating;
  const attach = useCallback((node: HTMLDivElement | null) => {
    menu.current = node;
    setFloating(node);
    if (node && !started.current) {
      started.current = true;
      (node.querySelector<HTMLElement>('[aria-checked="true"]') ?? node.querySelector<HTMLElement>(ITEMS))?.focus();
    }
  }, [setFloating]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []);
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
        : e.key === 'ArrowDown' ? (at + 1) % items.length
          : (at <= 0 ? items.length - 1 : at - 1);
    items[next].focus();
  };

  const choose = (id: string) => {
    anchor.focus();
    onClose();
    void usePresetStore.getState().switchTo(id, surface);
  };

  return (
    <FloatingPortal>
      <div
        ref={attach}
        className="mode-device-popover session-presets__menu"
        style={floatingStyles}
        role="menu"
        aria-label={t('sessionPresets.label', 'Preset')}
        {...getFloatingProps({ onKeyDown })}
      >
        {hint && <div className="session-presets__hint">{hint}</div>}
        <div className="mode-device-popover__scroll">
          {presets.map((p) => {
            const isCurrent = p.id === current;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                tabIndex={-1}
                className={`session-presets__row${isCurrent ? ' session-presets__row--current' : ''}`}
                onClick={() => choose(p.id)}
              >
                <span className="session-presets__check" aria-hidden="true">{isCurrent && <Check size={12} />}</span>
                <span className="session-presets__row-name">{p.name}</span>
                <span className="session-presets__row-summary">{summaryText(isCurrent ? live : summaryOf(p.values))}</span>
              </button>
            );
          })}
        </div>
        <div className="mode-device-popover__divider" role="separator" />
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={a.disabled}
            className="session-presets__action"
            onClick={() => { a.onSelect(); onClose(); }}
          >
            <span>{a.label}</span>
            {a.note && <small>{a.note}</small>}
          </button>
        ))}
      </div>
    </FloatingPortal>
  );
}
