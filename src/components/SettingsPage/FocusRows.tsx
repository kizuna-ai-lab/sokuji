// src/components/SettingsPage/FocusRows.tsx
//
// The Focus view's rows on the Display page (spec 2026-12-09, Settings): the settings table's fields in its order —
// the sides, the head (main window), the big side, the sizes and weight, the colours, dimming, caption mode's lines,
// alignment and fading — then the surface's readings switch, which Focus shares with the other views.
import { useTranslation } from 'react-i18next';
import { FOCUS_RANGES, type FocusAlign, type FocusEmphasis, type FocusHeader, type FocusSurface, type FocusViewSettings, type FocusWeight } from '../../lib/view/focusView';
import { useFocusView, useUpdateFocusView } from '../../stores/focusViewStore';
import type { ReadingLanguage } from '../../lib/reading/types';
import { FocusColourRows, FocusSmallSize } from '../Display/FocusColourRows';
import { SurfaceReadingsRow } from '../Display/DisplaySettingsPopover';
import { ChoiceRow, SideRow, SizeRow, SwitchRow } from './displayRows';

const LINES = [1, 2, 3, 4] as const;

export function FocusRows({ surface, readingTargets }: {
  surface: FocusSurface;
  /** The reading languages the readings switch names; absent or empty, no switch. */
  readingTargets?: ReadonlySet<ReadingLanguage>;
}) {
  const { t } = useTranslation();
  const settings = useFocusView(surface);
  const update = useUpdateFocusView();
  const set = (patch: Partial<FocusViewSettings>) => { void update(surface, patch); };
  const main = surface === 'conversation';

  const heads: ReadonlyArray<{ value: FocusHeader; label: string }> = [
    { value: 'label', label: t('focusView.headers.label', 'One line') },
    { value: 'avatar', label: t('focusView.headers.avatar', 'With avatar') },
    { value: 'time', label: t('focusView.headers.time', 'Time only') },
    { value: 'none', label: t('focusView.headers.none', 'Hidden') },
  ];
  const sides: ReadonlyArray<{ value: FocusEmphasis; label: string }> = [
    { value: 'translation', label: t('focusView.emphasis.translation', 'Translation') },
    { value: 'source', label: t('focusView.emphasis.source', 'Original') },
  ];
  const weights: ReadonlyArray<{ value: FocusWeight; label: string }> = [
    { value: 400, label: t('focusView.weights.regular', 'Regular') },
    { value: 500, label: t('focusView.weights.medium', 'Medium') },
    { value: 700, label: t('focusView.weights.bold', 'Bold') },
  ];
  const aligns: ReadonlyArray<{ value: FocusAlign; label: string }> = [
    { value: 'center', label: t('focusView.align.center', 'Center') },
    { value: 'start', label: t('focusView.align.start', 'Left') },
  ];

  return (
    <>
      <SideRow label={t('settingsPage.display.mineSide', 'What my side shows')} value={settings.mine} onChange={(m) => set({ mine: m })} />
      <SideRow label={t('settingsPage.display.theirsSide', 'What the other side shows')} value={settings.theirs} onChange={(m) => set({ theirs: m })} />
      {main && <ChoiceRow label={t('focusView.header', 'Name and time')} choices={heads} value={settings.header} onChange={(v) => set({ header: v })} />}
      <ChoiceRow label={t('focusView.emphasisRow', 'Big text shows')} choices={sides} value={settings.emphasis} onChange={(v) => set({ emphasis: v })} />
      <SizeRow
        label={t('focusView.size', 'Big text size')}
        smaller={t('focusView.smaller', 'Smaller big text')}
        larger={t('focusView.larger', 'Larger big text')}
        value={settings.size}
        min={FOCUS_RANGES.size.min}
        max={FOCUS_RANGES.size.max}
        step={FOCUS_RANGES.size.step}
        onChange={(n) => set({ size: n })}
      />
      <div className="display-settings-popover display-settings-popover--page">
        <FocusSmallSize surface={surface} inline />
      </div>
      <ChoiceRow label={t('focusView.weight', 'Big text weight')} choices={weights} value={settings.weight} onChange={(v) => set({ weight: v })} />
      <div className="display-settings-popover display-settings-popover--page">
        <FocusColourRows surface={surface} layout="page" smallSize={false} />
      </div>
      <SwitchRow label={t('focusView.dimMine', 'Dim what I said')} checked={settings.dimMine} onChange={(b) => set({ dimMine: b })} />
      {!main && (
        <>
          <ChoiceRow
            label={t('focusView.lines', 'Sentences shown')}
            choices={LINES.map((n) => ({ value: n as number, label: String(n) }))}
            value={settings.lines}
            onChange={(n) => set({ lines: n })}
          />
          <ChoiceRow label={t('focusView.alignRow', 'Alignment')} choices={aligns} value={settings.align} onChange={(v) => set({ align: v })} />
          <SwitchRow label={t('focusView.fadeOlder', 'Fade older sentences')} checked={settings.fadeOlder} onChange={(b) => set({ fadeOlder: b })} />
        </>
      )}
      {readingTargets && readingTargets.size > 0 && (
        <div className="display-settings-popover display-settings-popover--page">
          <SurfaceReadingsRow surface={surface} targets={readingTargets} />
        </div>
      )}
    </>
  );
}
