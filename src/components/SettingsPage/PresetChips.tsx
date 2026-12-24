import { useTranslation } from 'react-i18next';

/** Preset names, one chip each: they are the user's text and can hold any separator. Past `max`, "+n" stands for the rest. */
export function PresetChips({ names, max = names.length }: { names: readonly string[]; max?: number }) {
  const { t } = useTranslation();
  const rest = names.length - max;
  return (
    <>
      {names.slice(0, max).map((name, i) => <span className="accounts-row__chip preset-chip" key={i} title={name}>{name}</span>)}
      {rest > 0 && (
        <span className="accounts-row__chip" role="img" aria-label={names.join(', ')} title={names.join('\n')}>
          {t('settingsPage.accounts.keys.more', '+{{count}}', { count: rest })}
        </span>
      )}
    </>
  );
}
