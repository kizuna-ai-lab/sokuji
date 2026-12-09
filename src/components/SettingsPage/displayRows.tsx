// src/components/SettingsPage/displayRows.tsx
//
// The Display page's rows, as the mock draws them (v18): the label on the left, its control on the right — a few
// choices side by side, A− size A+, or a switch. Detailed and Compact's rows and the Focus view's share them.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import type { DisplayMode } from '../../stores/subtitleStore';

/** A few choices side by side, the chosen one pressed. */
export function ChoiceRow<T extends string | number>({ label, choices, value, onChange }: {
  label: string;
  choices: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="display-category__row">
      <span id={id}>{label}</span>
      <span className="settings-seg" role="group" aria-labelledby={id}>
        {choices.map((c) => (
          <button key={c.value} type="button" aria-pressed={value === c.value} onClick={() => onChange(c.value)}>
            {c.label}
          </button>
        ))}
      </span>
    </div>
  );
}

// The mock's order: both, then the translation alone, the original alone, nothing.
const MODES: readonly DisplayMode[] = ['both', 'translation', 'source', 'none'];
const MODE_TITLES: Record<DisplayMode, string> = { both: 'Original and translation', source: 'Original only', translation: 'Translation only', none: 'Nothing' };

/** One side's four choices, side by side. */
export function SideRow({ label, value, onChange }: { label: string; value: DisplayMode; onChange: (m: DisplayMode) => void }) {
  const { t } = useTranslation();
  const choices = MODES.map((m) => ({ value: m, label: t(`settingsPage.display.modes.${m}`, MODE_TITLES[m]) }));
  return <ChoiceRow label={label} choices={choices} value={value} onChange={onChange} />;
}

/** A− size A+, a step at a time within the range. */
export function SizeRow({ label, smaller, larger, value, min, max, step, onChange }: {
  label: string;
  /** The buttons' accessible names. */
  smaller: string;
  larger: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="display-category__row">
      <span>{label}</span>
      <span className="display-category__size">
        <button type="button" aria-label={smaller} disabled={value <= min} onClick={() => onChange(Math.max(min, value - step))}>A−</button>
        <output aria-live="polite">{value}</output>
        <button type="button" aria-label={larger} disabled={value >= max} onClick={() => onChange(Math.min(max, value + step))}>A+</button>
      </span>
    </div>
  );
}

/** A switch, named by its row's label. */
export function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (b: boolean) => void }) {
  return (
    <div className="display-category__row">
      <span>{label}</span>
      <ToggleSwitch checked={checked} onChange={() => onChange(!checked)} label="" ariaLabel={label} />
    </div>
  );
}
