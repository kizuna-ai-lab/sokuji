import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { usePresetStore } from '../../../lib/presets/store';
import { useNavigateToSettings } from '../../../stores/settingsStore';
import { PresetMenu, type PresetAction } from '../../SessionPresets/PresetMenu';
import '../../SessionPresets/SessionPresets.scss';
import { useLockWords } from '../../Settings/shared/useLockWords';

/** The main screen's footer button (shown with two or more presets): the current preset's name; its menu opens upward. */
export function PresetFooterButton({ locked }: { locked: boolean }) {
  const { t } = useTranslation();
  const lockWords = useLockWords();
  const navigateToSettings = useNavigateToSettings();
  const presets = usePresetStore((s) => s.presets);
  const current = usePresetStore((s) => s.current);
  const busy = usePresetStore((s) => s.busy);
  const button = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);

  const disabled = locked || busy;
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const name = presets.find((p) => p.id === current)?.name ?? t('sessionPresets.footerNone', 'Presets');
  const actions: PresetAction[] = [{
    id: 'manage',
    label: t('sessionPresets.manage', 'Manage presets…'),
    onSelect: () => navigateToSettings('session-presets'),
  }];

  return (
    <>
      <button
        ref={button}
        type="button"
        className="preset-footer-button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? lockWords.presets : name}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="preset-footer-button__name">{name}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && button.current && (
        <PresetMenu
          anchor={button.current}
          placement="top-end"
          surface="footer"
          hint={undefined}
          actions={actions}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
