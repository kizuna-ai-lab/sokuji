// src/components/SettingsPage/DisplayCategory.tsx
//
// "Display": the main window and caption mode keep their own values (design
// B, section 13 point 9). A switch picks the surface, and beside it the view
// (Detailed, Compact, Focus); a preview above the controls shows every change
// at once (ruling 20). The rows are the mock's (v18): each side's four choices
// side by side, A− size A+, and the colour rows inline — Detailed and
// Compact's shared ones, or Focus's own.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CONVERSATION_FONT_SIZE_MAX, CONVERSATION_FONT_SIZE_MIN, useConversationColours, useConversationDisplayStore,
} from '../../stores/conversationDisplayStore';
import { FONT_SIZE_MAX, FONT_SIZE_MIN, useSubtitleStore, type DisplayMode } from '../../stores/subtitleStore';
import { useNewItemHighlightEnabled } from '../../stores/newItemHighlightStore';
import useSettingsStore from '../../stores/settingsStore';
import { useFocusView } from '../../stores/focusViewStore';
import { DISPLAY_VIEWS, type DisplayView } from '../../lib/view/displayView';
import DisplaySettingsPopover from '../Display/DisplaySettingsPopover';
import { useViewLabels } from '../Display/ViewCycleButton';
import { usePlan } from '../../lib/plan/fromStores';
import { transcriptionAccount } from '../../lib/plan/read';
import { useReadingTargets } from '../../lib/reading/useReadingTargets';
import { isElectron } from '../../utils/environment';
import { DisplayPreview, type PreviewValues } from './DisplayPreview';
import { previewLanguages } from './displaySamples';
import { FocusRows } from './FocusRows';
import { SideRow, SizeRow } from './displayRows';
import type { CategoryBodyProps } from './SettingsPage';

type Surface = 'conversation' | 'subtitle';
const STEP = 2;

function useSurface(surface: Surface): PreviewValues & {
  showReadings: boolean;
  setFontSize(n: number): void; setView(v: DisplayView): void; setMine(m: DisplayMode): void; setTheirs(m: DisplayMode): void; min: number; max: number;
} {
  const conv = useConversationDisplayStore();
  // The conversation's colours as it draws them: a colour left unset follows the background and the scheme.
  const drawn = useConversationColours();
  const sub = useSubtitleStore();
  const settings = useSettingsStore();
  const highlight = useNewItemHighlightEnabled();
  if (surface === 'conversation') {
    return {
      fontSize: conv.fontSize, view: conv.view, mine: settings.speakerDisplayMode, theirs: settings.participantDisplayMode,
      bgColor: drawn.bgColor, sourceColor: drawn.sourceTextColor, translationColor: drawn.translationTextColor, showReadings: conv.showReadings,
      setFontSize: (n) => void conv.setFontSize(n), setView: (v) => void conv.setView(v),
      setMine: (m) => void settings.setSpeakerDisplayMode(m), setTheirs: (m) => void settings.setParticipantDisplayMode(m),
      min: CONVERSATION_FONT_SIZE_MIN, max: CONVERSATION_FONT_SIZE_MAX,
    };
  }
  return {
    fontSize: sub.fontSize, view: sub.view, mine: sub.speakerDisplayMode, theirs: sub.participantDisplayMode,
    bgColor: sub.bgColor, sourceColor: sub.sourceTextColor, translationColor: sub.translationTextColor, bgOpacity: sub.bgOpacity,
    highlight, showReadings: sub.showReadings,
    setFontSize: (n) => void sub.setFontSize(n), setView: (v) => void sub.setView(v),
    setMine: (m) => void sub.setSpeakerDisplayMode(m), setTheirs: (m) => void sub.setParticipantDisplayMode(m),
    min: FONT_SIZE_MIN, max: FONT_SIZE_MAX,
  };
}

/** The view the surface shows: a radio group, the arrow keys moving the choice and the focus. */
function ViewChoice({ value, onChange }: { value: DisplayView; onChange: (v: DisplayView) => void }) {
  const { t } = useTranslation();
  const labels = useViewLabels();
  return (
    <div className="settings-seg display-category__views" role="radiogroup" aria-label={t('displayView.menu', 'View')}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (step === undefined) return;
        e.preventDefault();
        const next = DISPLAY_VIEWS[(DISPLAY_VIEWS.indexOf(value) + step + DISPLAY_VIEWS.length) % DISPLAY_VIEWS.length];
        onChange(next);
        e.currentTarget.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)?.focus();
      }}>
      {DISPLAY_VIEWS.map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} data-view={v} tabIndex={value === v ? 0 : -1}
          onClick={() => onChange(v)}>
          {labels[v]}
        </button>
      ))}
    </div>
  );
}

export function DisplayCategory(_props: CategoryBodyProps) {
  const { t, i18n } = useTranslation();
  const [surface, setSurface] = useState<Surface>('conversation');
  const s = useSurface(surface);
  const focus = useFocusView(surface);
  const inFocus = s.view === 'focus';
  // The preview draws the view on screen: under Focus, its own sides, size and, in caption mode, background.
  const values: PreviewValues = inFocus
    ? { ...s, focus, mine: focus.mine, theirs: focus.theirs, fontSize: focus.size, ...(surface === 'subtitle' ? { bgColor: focus.bgColor, bgOpacity: focus.bgOpacity } : {}) }
    : s;
  // Readings follow each surface's own rule: always in the main window; in caption mode on the desktop, not compact.
  const readingTargets = useReadingTargets();
  const readingsHere = surface === 'conversation' || (isElectron() && s.view !== 'compact') ? readingTargets : undefined;
  // The sample speaks the run's pair, the plan's transcription provider's once the plan is ready, as the surfaces
  // do (B-22); a side without a sample takes the interface language.
  const plan = usePlan();
  const pair = plan.state === 'ready' ? transcriptionAccount(plan).pair : null;
  const source = pair?.source ?? null;
  const target = pair?.target ?? null;
  const ui = i18n.resolvedLanguage ?? i18n.language;
  const languages = useMemo(() => previewLanguages(source && target ? { source, target } : null, ui), [source, target, ui]);
  return (
    <div className="display-category">
      <div className="display-category__head">
        <div className="settings-seg display-category__surfaces" role="radiogroup" aria-label={t('settingsPage.display.surface', 'Which display')}
          onKeyDown={(e) => {
            // A radio group: the arrow keys move the choice and the focus; only the chosen one is in the tab order.
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
            e.preventDefault();
            const next: Surface = surface === 'conversation' ? 'subtitle' : 'conversation';
            setSurface(next);
            e.currentTarget.querySelector<HTMLButtonElement>(`[data-surface="${next}"]`)?.focus();
          }}>
          {(['conversation', 'subtitle'] as const).map((id) => (
            <button key={id} type="button" role="radio" aria-checked={surface === id} data-surface={id} tabIndex={surface === id ? 0 : -1}
              onClick={() => setSurface(id)}>
              {id === 'conversation' ? t('settingsPage.display.main', 'Main window') : t('settingsPage.display.captions', 'Caption mode')}
            </button>
          ))}
        </div>
        <ViewChoice value={s.view} onChange={s.setView} />
      </div>
      <DisplayPreview surface={surface} values={values} languages={languages} readings={s.showReadings ? readingsHere : undefined} />
      {!inFocus && <p className="display-category__note">{t('settingsPage.display.shared', 'Detailed and Compact share these settings.')}</p>}
      <div className="display-category__rows">
        {inFocus ? <FocusRows surface={surface} readingTargets={readingsHere} /> : (
          <>
            <SideRow label={t('settingsPage.display.mineSide', 'What my side shows')} value={s.mine} onChange={s.setMine} />
            <SideRow label={t('settingsPage.display.theirsSide', 'What the other side shows')} value={s.theirs} onChange={s.setTheirs} />
            <SizeRow
              label={t('settingsPage.display.fontSize', 'Text size')}
              smaller={t('settingsPage.display.smaller', 'Smaller text')}
              larger={t('settingsPage.display.larger', 'Larger text')}
              value={s.fontSize}
              min={s.min}
              max={s.max}
              step={STEP}
              onChange={s.setFontSize}
            />
            <DisplaySettingsPopover source={surface} readingTargets={readingsHere} layout="page" />
          </>
        )}
      </div>
    </div>
  );
}
