import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSessionLocked } from '../../app/useRun';
import { MAX_PRESETS, usePresetStore, type PresetResult } from '../../lib/presets/store';
import { useLiveSummary, useSummaryText } from '../../lib/presets/summary';
import { PresetMenu, type PresetAction } from './PresetMenu';
import { PresetNamePopover, type PresetPanel } from './PresetNamePopover';
import './SessionPresets.scss';
import { useLockWords } from '../Settings/shared/useLockWords';

/** The preset button in the title row of "Session and audio", "Word list and background" and "Accounts and keys". */
export function PresetTitleControl() {
  const { t } = useTranslation();
  const lockWords = useLockWords();
  const presets = usePresetStore((s) => s.presets);
  const current = usePresetStore((s) => s.current);
  const busy = usePresetStore((s) => s.busy);
  const sessionLocked = useSessionLocked();
  const summaryText = useSummaryText();
  const live = useLiveSummary();
  const button = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [panel, setPanelState] = useState<PresetPanel | null>(null);
  const panelRef = useRef<PresetPanel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const showPanel = (next: PresetPanel | null) => {
    panelRef.current = next;
    setNotice(null);
    setPanelState(next);
  };
  const closePanel = () => { showPanel(null); button.current?.focus(); };

  const disabled = sessionLocked || busy;
  useEffect(() => {
    if (disabled) { setMenuOpen(false); panelRef.current = null; setPanelState(null); setNotice(null); }
  }, [disabled]);

  const currentPreset = presets.find((p) => p.id === current) ?? null;

  // One change at a time: a second Save (or Enter) while the first is being saved would make a second preset.
  const confirming = useRef(false);
  const [pending, setPending] = useState(false);
  const noticeFor = (result: PresetResult) => (result === 'full'
    ? t('sessionPresets.full', { count: MAX_PRESETS, defaultValue: 'You can keep up to {{count}} presets.' })
    : t('history.failed', 'That did not work. Try again.'));
  const confirm = async (name: string) => {
    const submitted = panel;
    if (!submitted || confirming.current) return;
    confirming.current = true;
    setPending(true);
    let result: PresetResult = 'failed';
    try {
      const store = usePresetStore.getState();
      if (submitted.kind === 'new') result = await store.create(name);
      else if (submitted.kind === 'rename') result = await store.rename(submitted.id, name);
      else if (submitted.kind === 'delete') result = await store.remove(submitted.id);
    } catch {
      result = 'failed';
    } finally {
      confirming.current = false;
      setPending(false);
    }
    // A panel opened meanwhile is not this change's: it keeps its name and focus, and its own outcome is its own.
    if (panelRef.current !== submitted) return;
    if (result === 'done') closePanel();
    else setNotice(noticeFor(result));
  };

  const actions: PresetAction[] = [{
    id: 'new',
    label: t('sessionPresets.new', 'New preset…'),
    disabled: presets.length >= MAX_PRESETS,
    note: presets.length >= MAX_PRESETS ? t('sessionPresets.full', { count: MAX_PRESETS, defaultValue: 'You can keep up to {{count}} presets.' }) : undefined,
    onSelect: () => showPanel({ kind: 'new' }),
  }];
  if (currentPreset) {
    actions.push(
      { id: 'rename', label: t('sessionPresets.rename', { name: currentPreset.name, defaultValue: 'Rename “{{name}}”…' }), onSelect: () => showPanel({ kind: 'rename', id: currentPreset.id, name: currentPreset.name }) },
      { id: 'delete', label: t('sessionPresets.delete', { name: currentPreset.name, defaultValue: 'Delete “{{name}}”…' }), onSelect: () => showPanel({ kind: 'delete', id: currentPreset.id, name: currentPreset.name }) },
    );
  }

  const onClick = () => {
    if (presets.length === 0) showPanel(panel ? null : { kind: 'new' });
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
        title={disabled ? lockWords.presets : undefined}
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
          hint={t('sessionPresets.hint', 'The settings of “Session and audio” and “Word list and background”, and the key each service uses, saved as a set and switched with one click. Changes are recorded in the current preset.')}
          actions={actions}
          onClose={() => setMenuOpen(false)}
        />
      )}
      {panel && button.current && <PresetNamePopover anchor={button.current} panel={panel} onConfirm={(name) => void confirm(name)} onClose={closePanel} pending={pending} notice={notice} />}
    </div>
  );
}
