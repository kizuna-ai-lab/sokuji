import React, { useCallback, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useSubtitleBgOpacity,
  useSubtitleBgColor,
  useSubtitleSourceTextColor,
  useSubtitleTranslationTextColor,
  useSubtitleNewItemHighlightEnabled,
  useSetSubtitleBgOpacity,
  useSetSubtitleBgColor,
  useSetSubtitleSourceTextColor,
  useSetSubtitleTranslationTextColor,
  useSetSubtitleNewItemHighlightEnabled,
  useSubtitleShowReadings,
  useSetSubtitleShowReadings,
  useSubtitleView,
  SUBTITLE_DEFAULT_BG_COLOR,
  SUBTITLE_DEFAULT_SOURCE_TEXT_COLOR,
  SUBTITLE_DEFAULT_TRANSLATION_TEXT_COLOR,
} from '../../stores/subtitleStore';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import { ColorRow, OpacitySlider, PRESETS, type ColourRowKey, type FollowChip } from './ColourControls';
import { FocusColourRows } from './FocusColourRows';
import {
  useConversationDisplayBgColor,
  useConversationDisplaySourceTextColor,
  useConversationDisplayTranslationTextColor,
  useSetConversationDisplayBgColor,
  useSetConversationDisplaySourceTextColor,
  useSetConversationDisplayTranslationTextColor,
  useConversationDisplayShowReadings,
  useSetConversationDisplayShowReadings,
  useConversationDisplayView,
  CONVERSATION_SCHEME_COLOURS,
  resolveConversationColours,
} from '../../stores/conversationDisplayStore';
import { useScheme } from '../../lib/theme/useScheme';
import Button from '../Settings/shared/Button';
import { useAnalytics } from '../../lib/analytics';
import { useLanguageLabel } from '../../lib/language/useLanguageLabel';
import { formatBytes } from '../../lib/local-inference/formatBytes';
import { getJapaneseState, retryJapanese, subscribeJapanese, type JapaneseState } from '../../lib/reading/ja/runtime';
import { READING_SCHEME, type ReadingLanguage } from '../../lib/reading/types';
import './DisplaySettingsPopover.scss';

type Source = 'subtitle' | 'conversation';

export interface DisplaySettingsPopoverProps {
  source: Source;
  /** The reading languages the switch names; absent or empty, no readings row (the subtitle passes them only in Electron while expanded; the overlay never). */
  readingTargets?: ReadonlySet<ReadingLanguage>;
  /**
   * `page`: the settings page's display rows — each control a row, label on
   * the left, caption mode's opacity after the colours. Absent: the floating
   * box the toolbar and the caption bar open.
   */
  layout?: 'popover' | 'page';
}

interface InnerBindings {
  bgOpacity: number | undefined;
  bgColor: string;
  sourceTextColor: string;
  translationTextColor: string;
  // newItemHighlightEnabled is subtitle-only. Conversation-mode bindings
  // leave it undefined so the toggle row is suppressed.
  newItemHighlightEnabled: boolean | undefined;
  setBgOpacity: ((n: number) => Promise<void>) | undefined;
  setBgColor: (s: string) => Promise<void>;
  setSourceTextColor: (s: string) => Promise<void>;
  setTranslationTextColor: (s: string) => Promise<void>;
  setNewItemHighlightEnabled: ((b: boolean) => Promise<void>) | undefined;
  defaultBgColor: string;
  defaultSourceTextColor: string;
  defaultTranslationTextColor: string;
  // The conversation's colours follow the app's scheme until set (spec
  // 2026-10-22 §3): per row, the follow chip. The subtitle, whose defaults
  // are fixed, leaves it undefined and its rows start with `default*Color`.
  follow?: Record<ColourRowKey, FollowChip>;
  showReadings: boolean;
  setShowReadings: (b: boolean) => Promise<void>;
  surface: 'conversation' | 'subtitle';
  /** The surface shows the Focus view: its own colours stand in for these (spec 2026-12-09, toolbar and caption bar). */
  focus: boolean;
}

type BoundProps = Pick<DisplaySettingsPopoverProps, 'readingTargets' | 'layout'>;

const DisplaySettingsPopover: React.FC<DisplaySettingsPopoverProps> = ({ source, readingTargets, layout }) =>
  source === 'subtitle'
    ? <SubtitleBoundPopover readingTargets={readingTargets} layout={layout} />
    : <ConversationBoundPopover readingTargets={readingTargets} layout={layout} />;

export default DisplaySettingsPopover;

// ──────────── Source-bound wrappers ────────────
// Each wrapper subscribes ONLY to its own store. This keeps the rules
// of hooks satisfied: hooks are always called in the same order within
// a given wrapper component.

const SubtitleBoundPopover: React.FC<BoundProps> = ({ readingTargets, layout }) => {
  const bindings: InnerBindings = {
    bgOpacity: useSubtitleBgOpacity(),
    bgColor: useSubtitleBgColor(),
    sourceTextColor: useSubtitleSourceTextColor(),
    translationTextColor: useSubtitleTranslationTextColor(),
    newItemHighlightEnabled: useSubtitleNewItemHighlightEnabled(),
    setBgOpacity: useSetSubtitleBgOpacity(),
    setBgColor: useSetSubtitleBgColor(),
    setSourceTextColor: useSetSubtitleSourceTextColor(),
    setTranslationTextColor: useSetSubtitleTranslationTextColor(),
    setNewItemHighlightEnabled: useSetSubtitleNewItemHighlightEnabled(),
    defaultBgColor: SUBTITLE_DEFAULT_BG_COLOR,
    defaultSourceTextColor: SUBTITLE_DEFAULT_SOURCE_TEXT_COLOR,
    defaultTranslationTextColor: SUBTITLE_DEFAULT_TRANSLATION_TEXT_COLOR,
    showReadings: useSubtitleShowReadings(),
    setShowReadings: useSetSubtitleShowReadings(),
    surface: 'subtitle',
    focus: useSubtitleView() === 'focus',
  };
  return <DisplaySettingsPopoverInner bindings={bindings} readingTargets={readingTargets} layout={layout} />;
};

const ConversationBoundPopover: React.FC<BoundProps> = ({ readingTargets, layout }) => {
  // A colour the user never set is null in the store and follows the scheme
  // (spec 2026-10-22 §3): the rows show what is drawn, and their first chip
  // is that choice, in the scheme's own colour.
  const scheme = useScheme();
  const stored = {
    bgColor: useConversationDisplayBgColor(),
    sourceTextColor: useConversationDisplaySourceTextColor(),
    translationTextColor: useConversationDisplayTranslationTextColor(),
  };
  const drawn = resolveConversationColours(stored, scheme);
  const follow = CONVERSATION_SCHEME_COLOURS[scheme];
  const setBgColor = useSetConversationDisplayBgColor();
  const setSourceTextColor = useSetConversationDisplaySourceTextColor();
  const setTranslationTextColor = useSetConversationDisplayTranslationTextColor();
  const bindings: InnerBindings = {
    bgOpacity: undefined,
    bgColor: drawn.bgColor,
    sourceTextColor: drawn.sourceTextColor,
    translationTextColor: drawn.translationTextColor,
    newItemHighlightEnabled: undefined,
    setBgOpacity: undefined,
    setBgColor,
    setSourceTextColor,
    setTranslationTextColor,
    setNewItemHighlightEnabled: undefined,
    defaultBgColor: follow.bgColor,
    defaultSourceTextColor: follow.sourceTextColor,
    defaultTranslationTextColor: follow.translationTextColor,
    follow: {
      bg: { dark: CONVERSATION_SCHEME_COLOURS.dark.bgColor, light: CONVERSATION_SCHEME_COLOURS.light.bgColor, following: stored.bgColor === null, follow: () => setBgColor(null) },
      source: { dark: CONVERSATION_SCHEME_COLOURS.dark.sourceTextColor, light: CONVERSATION_SCHEME_COLOURS.light.sourceTextColor, following: stored.sourceTextColor === null, follow: () => setSourceTextColor(null) },
      translation: { dark: CONVERSATION_SCHEME_COLOURS.dark.translationTextColor, light: CONVERSATION_SCHEME_COLOURS.light.translationTextColor, following: stored.translationTextColor === null, follow: () => setTranslationTextColor(null) },
    },
    showReadings: useConversationDisplayShowReadings(),
    setShowReadings: useSetConversationDisplayShowReadings(),
    surface: 'conversation',
    focus: useConversationDisplayView() === 'focus',
  };
  return <DisplaySettingsPopoverInner bindings={bindings} readingTargets={readingTargets} layout={layout} />;
};

// ──────────── Pure presentational inner ────────────

const DisplaySettingsPopoverInner: React.FC<BoundProps & { bindings: InnerBindings }> = ({ bindings, readingTargets, layout = 'popover' }) => {
  const { t } = useTranslation();
  const includeOpacity =
    bindings.bgOpacity !== undefined && bindings.setBgOpacity !== undefined;
  const includeHighlightToggle =
    bindings.newItemHighlightEnabled !== undefined &&
    bindings.setNewItemHighlightEnabled !== undefined;

  // Which row (if any) has its custom picker expanded. Held here rather than
  // per-row so opening one collapses the others — three stacked pickers would
  // make the popover taller than most of the surfaces it floats over.
  const [openPicker, setOpenPicker] = useState<string | null>(null);
  const togglePicker = useCallback(
    (key: string) => setOpenPicker((cur) => (cur === key ? null : key)),
    [],
  );

  // Note: role="dialog" + accessible name are intentionally NOT set on this
  // root. They live on the floating wrapper in SubtitleBar / MainPanel via
  // @floating-ui/react's useRole, which also wires aria-haspopup / aria-
  // expanded / aria-controls on the trigger. Keeping the role on a single
  // level avoids duplicate dialog announcements.
  // Esc with a picker open closes the picker and goes no further (the settings page would otherwise close).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || openPicker === null) return;
    e.preventDefault();
    // The focus goes back to the chip that opened the picker, which is about to unmount the focused control.
    const opener = e.currentTarget.querySelector<HTMLButtonElement>('button.swatch.custom[aria-expanded="true"]');
    setOpenPicker(null);
    opener?.focus();
  };

  const page = layout === 'page';
  const readings = readingTargets && readingTargets.size > 0 && <ReadingsRow bindings={bindings} targets={readingTargets} />;

  // Focus has its own colours and size; fading older lines takes the new-text highlight's place there.
  if (bindings.focus) {
    return (
      <div className={`display-settings-popover${page ? ' display-settings-popover--page' : ''}`}>
        <FocusColourRows surface={bindings.surface} layout={layout} />
        {readings}
      </div>
    );
  }

  const opacity = includeOpacity && (
    <OpacitySlider value={bindings.bgOpacity!} onCommit={bindings.setBgOpacity!} inline={page} />
  );

  return (
    <div className={`display-settings-popover${page ? ' display-settings-popover--page' : ''}`} onKeyDown={onKeyDown}>
      {!page && opacity}

      <ColorRow
        labelKey="subtitle.settings.bgColor"
        labelDefault="Display background"
        defaultColor={bindings.defaultBgColor}
        presets={PRESETS[bindings.surface].bg}
        value={bindings.bgColor}
        onChange={bindings.setBgColor}
        pickerOpen={openPicker === 'bg'}
        onTogglePicker={() => togglePicker('bg')}
        follow={bindings.follow?.bg}
        worded={page}
      />
      <ColorRow
        labelKey="subtitle.settings.sourceColor"
        labelDefault="Source text"
        defaultColor={bindings.defaultSourceTextColor}
        presets={PRESETS[bindings.surface].source}
        value={bindings.sourceTextColor}
        onChange={bindings.setSourceTextColor}
        pickerOpen={openPicker === 'source'}
        onTogglePicker={() => togglePicker('source')}
        follow={bindings.follow?.source}
        worded={page}
      />
      <ColorRow
        labelKey="subtitle.settings.translationColor"
        labelDefault="Translation text"
        defaultColor={bindings.defaultTranslationTextColor}
        presets={PRESETS[bindings.surface].translation}
        value={bindings.translationTextColor}
        onChange={bindings.setTranslationTextColor}
        pickerOpen={openPicker === 'translation'}
        onTogglePicker={() => togglePicker('translation')}
        follow={bindings.follow?.translation}
        worded={page}
      />
      {readings}
      {page && opacity}
      {includeHighlightToggle && (
        <div className="field">
          <ToggleSwitch
            checked={bindings.newItemHighlightEnabled!}
            onChange={() =>
              void bindings.setNewItemHighlightEnabled!(
                !bindings.newItemHighlightEnabled,
              )
            }
            label={t(
              'subtitle.settings.newItemHighlight',
              'Highlight newly-arrived text',
            )}
          />
        </div>
      )}
    </div>
  );
};

const SCHEME_FALLBACK = { kana: 'kana', pinyin: 'pinyin', rr: 'romanization', latin: 'Latin letters' } as const;

type ReadingsBindings = Pick<InnerBindings, 'showReadings' | 'setShowReadings' | 'surface'>;

/**
 * A surface's readings switch on its own: the settings page's Focus rows, which draw their colours without the rest
 * of this box. Absent or empty `targets`, nothing.
 */
export const SurfaceReadingsRow: React.FC<{ surface: Source; targets?: ReadonlySet<ReadingLanguage> }> = ({ surface, targets }) => {
  const caption = { showReadings: useSubtitleShowReadings(), setShowReadings: useSetSubtitleShowReadings() };
  const main = { showReadings: useConversationDisplayShowReadings(), setShowReadings: useSetConversationDisplayShowReadings() };
  if (!targets || targets.size === 0) return null;
  return <ReadingsRow bindings={{ ...(surface === 'subtitle' ? caption : main), surface }} targets={targets} />;
};

/** The readings switch (spec 2026-10-15 §5): named by the target's reading language; absent when it has none. */
const ReadingsRow: React.FC<{ bindings: ReadingsBindings; targets: ReadonlySet<ReadingLanguage> }> = ({ bindings, targets }) => {
  const { t } = useTranslation();
  const languageName = useLanguageLabel();
  const { trackEvent } = useAnalytics();
  const japanese = useSyncExternalStore(subscribeJapanese, getJapaneseState);
  const lang = targets.values().next().value;
  if (!lang) return null;
  const scheme = READING_SCHEME[lang];
  const label = t('subtitle.settings.readings', {
    defaultValue: 'Show {{language}} readings ({{scheme}})',
    language: languageName(lang),
    scheme: t(`subtitle.settings.readingScheme.${scheme}`, SCHEME_FALLBACK[scheme]),
  });
  const toggle = () => {
    const next = !bindings.showReadings;
    void bindings.setShowReadings(next);
    trackEvent('readings_changed', { surface: bindings.surface, language: lang, enabled: next });
  };
  return (
    <div className="field readings-field">
      <ToggleSwitch checked={bindings.showReadings} onChange={toggle} label={label} ariaLabel={label} />
      {bindings.showReadings && lang === 'ja' && <JapaneseDictionaryStatus state={japanese} />}
    </div>
  );
};

const JapaneseDictionaryStatus: React.FC<{ state: JapaneseState }> = ({ state }) => {
  const { t } = useTranslation();
  if (state.phase === 'downloading') {
    return (
      <div className="readings-download" role="status">
        <div className="readings-download__bar"><i style={{ width: `${state.total > 0 ? Math.round((state.done / state.total) * 100) : 0}%` }} /></div>
        <div className="readings-download__text">
          {t('subtitle.settings.readingsDownloading', {
            defaultValue: 'Downloading the Japanese readings model {{done}} / {{total}}',
            done: formatBytes(state.done),
            total: formatBytes(state.total),
          })}
        </div>
      </div>
    );
  }
  if (state.phase === 'failed') {
    return (
      <div className="readings-download readings-download--failed" role="alert">
        <span className="readings-download__text">
          {state.cause === 'download'
            ? t('subtitle.settings.readingsDownloadFailed', "Couldn't download the Japanese readings model.")
            : t('subtitle.settings.readingsFailed', "Japanese readings aren't working.")}
        </span>
        <Button variant="secondary" size="sm" onClick={retryJapanese}>{t('common.retry', 'Retry')}</Button>
      </div>
    );
  }
  return null;
};
