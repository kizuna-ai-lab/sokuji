import ToggleSwitch from '../Settings/shared/ToggleSwitch';

/**
 * A provider setting that is on or off, drawn as the General page draws one: a switch named for the
 * setting, not an Enabled / Disabled pair (owner, 2026-12-09).
 */
export function OnOffSwitch({ label, value, onChange, disabled = false, title }: {
  /** The setting's name, the switch's accessible name. */
  label: string;
  value: boolean;
  onChange(value: boolean): void;
  disabled?: boolean;
  title?: string;
}) {
  return <ToggleSwitch checked={value} onChange={() => onChange(!value)} label="" ariaLabel={label} disabled={disabled} title={title} />;
}
