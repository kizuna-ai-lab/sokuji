import { useState } from 'react';
import { autoUpdate, flip, FloatingPortal, offset, shift, useDismiss, useFloating, useInteractions } from '@floating-ui/react';
import { useTranslation } from 'react-i18next';
import { cleanName } from '../../lib/presets/values';
import '../MainPanel/ModeDevicePopover.scss';
import './SessionPresets.scss';

export const NAME_MAX_LENGTH = 40;

export type PresetPanel =
  | { kind: 'new' }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'delete'; id: string; name: string };

interface Props {
  anchor: HTMLElement;
  panel: PresetPanel;
  /** The name to save (new, rename) or nothing (delete). */
  onConfirm(name: string): void;
  /** A change confirmed here is being saved: it cannot be confirmed again. */
  pending?: boolean;
  /** Why the last confirmation did not go through, shown while the panel stays open. */
  notice?: string | null;
  onClose(): void;
}

// Stable, so a re-render (a keystroke) does not take the focus again.
const focusOnAttach = (el: HTMLElement | null) => el?.focus();
const focusFieldOnAttach = (el: HTMLInputElement | null) => { el?.focus(); el?.select(); };

/** The name field of a new or renamed preset, or the question before a delete. */
export function PresetNamePopover({ anchor, panel, onConfirm, onClose, pending = false, notice = null }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState(panel.kind === 'rename' ? panel.name : '');
  const clean = cleanName(name);

  const { refs, floatingStyles, context } = useFloating({
    open: true,
    onOpenChange: (next) => { if (!next) onClose(); },
    placement: 'bottom-end',
    whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    elements: { reference: anchor },
  });
  const dismiss = useDismiss(context);
  const { getFloatingProps } = useInteractions([dismiss]);

  const save = () => { if (clean !== null) onConfirm(clean); };

  if (panel.kind === 'delete') {
    return (
      <FloatingPortal>
        <div
          ref={refs.setFloating}
          className="mode-device-popover session-presets__panel"
          style={floatingStyles}
          role="alertdialog"
          aria-label={t('sessionPresets.delete', { name: panel.name, defaultValue: 'Delete “{{name}}”…' })}
          {...getFloatingProps()}
        >
          <p>{t('sessionPresets.deleteConfirm', { name: panel.name, defaultValue: 'Delete “{{name}}”? The current settings stay as they are.' })}</p>
          {notice && <p className="session-presets__panel-note" role="alert">{notice}</p>}
          <div className="session-presets__panel-actions">
            <button type="button" className="session-presets__danger" disabled={pending} onClick={() => onConfirm('')}>
              {t('sessionPresets.deleteAction', 'Delete')}
            </button>
            <button type="button" ref={focusOnAttach} onClick={onClose}>{t('sessionPresets.cancel', 'Cancel')}</button>
          </div>
        </div>
      </FloatingPortal>
    );
  }

  return (
    <FloatingPortal>
      <div
        ref={refs.setFloating}
        className="mode-device-popover session-presets__panel"
        style={floatingStyles}
        role="dialog"
        aria-label={t('sessionPresets.name', 'Name')}
        {...getFloatingProps()}
      >
        <label className="session-presets__field">
          <span>{t('sessionPresets.name', 'Name')}</span>
          <input
            ref={focusFieldOnAttach}
            type="text"
            value={name}
            maxLength={NAME_MAX_LENGTH}
            onChange={(e) => setName(e.target.value)}
            // The Enter that accepts an input method's candidate (Japanese, Chinese) is the input method's, not a save.
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); save(); } }}
          />
        </label>
        {panel.kind === 'new' && <p className="session-presets__panel-note">{t('sessionPresets.newHint', 'Copies the current settings; later changes on these two pages are recorded in the new preset.')}</p>}
        {notice && <p className="session-presets__panel-note" role="alert">{notice}</p>}
        <div className="session-presets__panel-actions">
          <button type="button" disabled={clean === null || pending} onClick={save}>{t('sessionPresets.save', 'Save')}</button>
          <button type="button" onClick={onClose}>{t('sessionPresets.cancel', 'Cancel')}</button>
        </div>
      </div>
    </FloatingPortal>
  );
}
