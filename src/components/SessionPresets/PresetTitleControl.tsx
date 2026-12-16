import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSessionLocked } from '../../app/useRun';
import { MAX_PRESETS, usePresetStore } from '../../lib/presets/store';
import { useLiveSummary, useSummaryText } from '../../lib/presets/summary';
import { PresetMenu, type PresetAction } from './PresetMenu';
import { PresetNamePopover, type PresetPanel } from './PresetNamePopover';
import './SessionPresets.scss';

/** The preset button in the title row of "Session and audio" and "Word list and background". */
export function PresetTitleControl() {
  const { t } = useTranslation();
  const presets = usePresetStore((s) => s.presets);
  const current = usePresetStore((s) => s.current);
  const busy = usePresetStore((s) => s.busy);
  const sessionLocked = useSessionLocked();
  const summaryText = useSummaryText();
  const live = useLiveSummary();
  const button = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [panel, setPanel] = useState<PresetPanel | null>(null);

  const disabled = sessionLocked || busy;
  useEffect(() => {
    if (disabled) { setMenuOpen(false); setPanel(null); }
  }, [disabled]);

  const currentPreset = presets.find((p) => p.id === current) ?? null;
  const closePanel = () => { setPanel(null); button.current?.focus(); };

  // One change at a time: a second Save (or Enter) while the first is being saved would make a second preset.
  const confirming = useRef(false);
  const [pending, setPending] = useState(false);
  const confirm = async (name: string) => {
    if (confirming.current) return;
    confirming.current = true;
    setPending(true);
    try {
      const store = usePresetStore.getState();
      if (panel?.kind === 'new') await store.create(name);
      else if (panel?.kind === 'rename' && currentPreset) await store.rename(currentPreset.id, name);
      else if (panel?.kind === 'delete' && currentPreset) await store.remove(currentPreset.id);
    } finally {
      confirming.current = false;
      setPending(false);
    }
    closePanel();
  };

  const actions: PresetAction[] = [{
    id: 'new',
    label: t('sessionPresets.new', 'New preset…'),
    disabled: presets.length >= MAX_PRESETS,
    note: presets.length >= MAX_PRESETS ? t('sessionPresets.full', { count: MAX_PRESETS, defaultValue: 'You can keep up to {{count}} presets.' }) : undefined,
    onSelect: () => setPanel({ kind: 'new' }),
  }];
  if (currentPreset) {
    actions.push(
      { id: 'rename', label: t('sessionPresets.rename', { name: currentPreset.name, defaultValue: 'Rename “{{name}}”…' }), onSelect: () => setPanel({ kind: 'rename', name: currentPreset.name }) },
      { id: 'delete', label: t('sessionPresets.delete', { name: currentPreset.name, defaultValue: 'Delete “{{name}}”…' }), onSelect: () => setPanel({ kind: 'delete', name: currentPreset.name }) },
    );
  }

  const onClick = () => {
    if (presets.length === 0) setPanel(panel ? null : { kind: 'new' });
    else setMenuOpen((open) => !open);
  };

  return (
    <div id="session-presets-section" className={`session-presets${presets.length === 0 ? ' session-presets--empty' : ''}`}>
      <button
        ref={button}
        type="button"
        className={`session-presets__button${presets.length === 0 ? ' session-presets__button--empty' : ''}`}
        aria-haspopup={presets.length === 0 ? 'dialog' : 'menu'}
        aria-expanded={presets.length === 0 ? panel !== null : menuOpen}
        disabled={disabled}
        title={disabled ? t('sessionPresets.locked', "Presets can't be switched during a session.") : undefined}
        onClick={onClick}
      >
        {presets.length === 0 ? t('sessionPresets.saveAs', '+ Save as preset…') : currentPreset ? (
          <>
            <span className="session-presets__label">{t('sessionPresets.label', 'Preset')}</span>
            <span className="session-presets__name">{currentPreset.name}</span>
            <span className="session-presets__summary">{summaryText(live)}</span>
          </>
        ) : <span className="session-presets__name">{t('sessionPresets.none', 'Current settings (not in a preset)')}</span>}
        {presets.length > 0 && <ChevronDown size={12} aria-hidden="true" />}
      </button>
      {menuOpen && button.current && (
        <PresetMenu
          anchor={button.current}
          placement="bottom-end"
          surface="settings"
          hint={t('sessionPresets.hint', "This page's and “Word list and background”'s settings, saved as a set and switched with one click. Changes are recorded in the current preset.")}
          actions={actions}
          onClose={() => setMenuOpen(false)}
        />
      )}
      {panel && button.current && <PresetNamePopover anchor={button.current} panel={panel} onConfirm={(name) => void confirm(name)} onClose={closePanel} pending={pending} />}
    </div>
  );
}
