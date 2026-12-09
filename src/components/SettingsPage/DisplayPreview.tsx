// src/components/SettingsPage/DisplayPreview.tsx
//
// A fixed sample conversation drawn with one surface's values, in that
// surface's own markup: the main window's rows (avatar and name, a language
// badge, the text), and caption mode's floating box over another window — the
// same rows when expanded, the four bands when compact; in the Focus view, its
// blocks (FocusExchange), caption mode's the last few. Sample text in the
// user's languages (displaySamples.ts), never the user's content (the mock's
// display page, v18; B-22).
import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { User, Users } from 'lucide-react';
import type { DisplayMode } from '../../stores/subtitleStore';
import type { DisplayView } from '../../lib/view/displayView';
import { FOCUS_CAPTION_COLOR, type FocusViewSettings } from '../../lib/view/focusView';
import type { FocusBlock } from '../../lib/view/focus';
import { FocusExchange } from '../Focus/FocusExchange';
import { focusStyle } from '../Focus/FocusList';
import { focusColours } from '../Focus/focusColours';
import { CONVERSATION_SCHEME_COLOURS } from '../../stores/conversationDisplayStore';
import { getHighlightOverlayForBg } from '../Subtitle/useSubtitleChrome';
import { readingLanguage } from '../../lib/reading/languages';
import { useReading } from '../../lib/reading/useReading';
import type { ReadingLanguage } from '../../lib/reading/types';
import { SAMPLE_LINES, badgeCode, type PreviewLanguages } from './displaySamples';
import '../MainPanel/ConversationRow.scss';
import '../Subtitle/SubtitleStream.scss';

export interface PreviewValues {
  fontSize: number;
  view: DisplayView;
  /** The surface's Focus settings, drawn when `view` is `focus`. */
  focus?: FocusViewSettings;
  mine: DisplayMode;
  theirs: DisplayMode;
  bgColor?: string;
  sourceColor?: string;
  translationColor?: string;
  /** Caption mode only, 0–100. */
  bgOpacity?: number;
  /** Caption mode only: the newest text lit as it arrives. */
  highlight?: boolean;
}

type Leg = 'speaker' | 'participant';
interface Sample {
  leg: Leg;
  time: string;
  source: { lang: string; text: string };
  translation: { lang: string; text: string };
}

/** The three lines, both sides of each: I ask in my language, they answer in theirs, I ask again. */
function samplesIn({ mine, theirs }: PreviewLanguages): readonly Sample[] {
  const m = SAMPLE_LINES[mine];
  const o = SAMPLE_LINES[theirs];
  return [
    { leg: 'speaker', time: '10:02', source: { lang: mine, text: m[0] }, translation: { lang: theirs, text: o[0] } },
    { leg: 'participant', time: '10:02', source: { lang: theirs, text: o[1] }, translation: { lang: mine, text: m[1] } },
    { leg: 'speaker', time: '10:03', source: { lang: mine, text: m[2] }, translation: { lang: theirs, text: o[2] } },
  ];
}

const shows = (mode: DisplayMode, side: 'source' | 'translation') => mode === 'both' || mode === side;

/** A line, with its readings when they are on for its language, read as the conversation's rows read theirs. */
function Text({ text, lang, readings }: { text: string; lang: string; readings?: ReadonlySet<ReadingLanguage> }) {
  const own = readingLanguage(lang);
  const pieces = useReading(text, own && readings?.has(own) ? own : null, false);
  if (!pieces) return <>{text}</>;
  return (
    <>
      {pieces.map((piece, i) => piece.reading === undefined
        ? <Fragment key={i}>{piece.text}</Fragment>
        : <ruby key={i}>{piece.text}<rt aria-hidden="true">{piece.reading}</rt></ruby>)}
    </>
  );
}

function Rows({ v, samples, readings }: { v: PreviewValues; samples: readonly Sample[]; readings?: ReadonlySet<ReadingLanguage> }) {
  const { t } = useTranslation();
  const compact = v.view === 'compact';
  return (
    <>
      {samples.map((row, i) => {
        const mode = row.leg === 'speaker' ? v.mine : v.theirs;
        if (mode === 'none') return null;
        const name = t(row.leg === 'speaker' ? 'mainPanel.displayMode.speaker' : 'mainPanel.displayMode.participant', row.leg === 'speaker' ? 'Me' : 'Other');
        const sides = (['source', 'translation'] as const).filter((side) => shows(mode, side));
        return (
          <div key={i} className={`conversation-row source-${row.leg} with-header ${compact ? 'compact' : 'expanded'}`}>
            {!compact && (
              <div className="row-header">
                <div className={`row-avatar avatar-${row.leg}`}>{row.leg === 'speaker' ? <User size={12} /> : <Users size={12} />}</div>
                <div className="row-name"><span className="row-name-text">{name}</span><span className="row-time">{row.time}</span></div>
              </div>
            )}
            {sides.map((side, j) => (
              <div key={side} className="row-body">
                {compact && j === 0 && <span className={`row-role-dot source-${row.leg}`} role="img" aria-label={name} />}
                {!compact && <span className={`lang-badge ${side === 'translation' ? 'tr' : 'src'} source-${row.leg}`}>{badgeCode(row[side].lang)}</span>}
                <span className={`row-text ${side === 'translation' ? 'tr' : 'src'}`}><Text text={row[side].text} lang={row[side].lang} readings={readings} /></span>
              </div>
            ))}
          </div>
        );
      })}
    </>
  );
}

/**
 * Caption mode, compact: up to four bands, each leg's source and translation. A band shows its leg's latest
 * sentence alone, so it reads whole on one line at the default size (the real bands flow and keep the newest).
 */
function Bands({ v, samples }: { v: PreviewValues; samples: readonly Sample[] }) {
  const newest = samples.length - 1;
  const latest = (leg: Leg) => samples.reduce((at, row, i) => (row.leg === leg ? i : at), -1);
  const bands = (['speaker', 'participant'] as const).flatMap((leg) => {
    const mode = leg === 'speaker' ? v.mine : v.theirs;
    return (['source', 'translation'] as const).filter((side) => shows(mode, side)).map((side) => ({ leg, side }));
  });
  return (
    <div className="subtitle-stream compact" style={{ height: `calc(${bands.length * 1.4}em + ${Math.max(0, bands.length - 1) * 8 + 18}px)` }}>
      {bands.map(({ leg, side }) => (
        <div key={`${leg}-${side}`} className={`subtitle-stream__line subtitle-stream__line--${side} subtitle-stream__line--${leg}`}>
          <p>
            {samples.map((row, i) => i !== latest(leg) ? null : (
              <span key={i} className={`subtitle-stream__item${v.highlight && i === newest ? ' subtitle-stream__item--lit' : ''}`}>
                {row[side].text}
              </span>
            ))}
          </p>
        </div>
      ))}
    </div>
  );
}

/** The samples as Focus blocks: each exchange's shown sides, final, at its sample time. */
function sampleBlocks(v: PreviewValues, samples: readonly Sample[]): FocusBlock[] {
  return samples.flatMap((row, i): FocusBlock[] => {
    const mode = row.leg === 'speaker' ? v.mine : v.theirs;
    const sides = (['source', 'translation'] as const).filter((side) => shows(mode, side));
    if (sides.length === 0) return [];
    const [hours, minutes] = row.time.split(':').map(Number);
    return [{
      kind: 'exchange',
      key: `sample:${i}`,
      leg: row.leg,
      t: new Date(2000, 0, 1, hours, minutes).getTime(),
      mode,
      lines: sides.map((side) => {
        const { text, lang } = row[side];
        return {
          side,
          text,
          language: lang,
          final: true,
          rows: [{ key: `sample:${i}:${side}`, segmentId: `sample:${i}`, side, start: 0, end: text.length, text, final: true, language: lang }],
        };
      }),
    }];
  });
}

/**
 * The Focus view: the main window's blocks with their heads, or caption mode's newest `lines` under its own
 * classes, pinned to the bottom, older ones faded. The box is as tall as those lines at the chosen sizes.
 */
function Focus({ caption, v, focus, samples, readings }: {
  caption: boolean;
  v: PreviewValues;
  focus: FocusViewSettings;
  samples: readonly Sample[];
  readings?: ReadonlySet<ReadingLanguage>;
}) {
  const all = sampleBlocks(v, samples);
  if (!caption) {
    const big = focusColours('conversation', focus, v.bgColor ?? CONVERSATION_SCHEME_COLOURS.dark.bgColor).big;
    return (
      <div className="display-preview__rows focus-display" style={focusStyle(focus, big)}>
        {all.map((block) => (
          <FocusExchange key={block.key} block={block} emphasis={focus.emphasis} header={focus.header} played={0}
            readings={readings} dim={focus.dimMine && block.leg === 'speaker'} />
        ))}
      </div>
    );
  }
  const shown = all.slice(-focus.lines);
  const last = shown.length - 1;
  const style: CSSProperties & Record<string, string> = {
    ...(focusStyle(focus, focus.bigColor ?? FOCUS_CAPTION_COLOR) as Record<string, string>),
    height: `min(240px, calc(${shown.length} * (var(--focus-size) * 1.35 * (1 + var(--focus-small)) + 4px) + ${Math.max(0, last) * 8 + 20}px))`,
  };
  return (
    <div className={`focus-cap focus-cap--${focus.align}`} style={style}>
      <div className="focus-cap__stack">
        {shown.map((block, i) => (
          <FocusExchange key={block.key} block={block} emphasis={focus.emphasis} header="none" played={0} readings={readings}
            older={focus.fadeOlder && i !== last} dim={focus.dimMine && block.leg === 'speaker'} newest={i === last} />
        ))}
      </div>
    </div>
  );
}

export function DisplayPreview({ surface, values: v, languages, readings }: {
  surface: 'conversation' | 'subtitle';
  values: PreviewValues;
  /** The sample's two languages: mine and the other side's. */
  languages: PreviewLanguages;
  /** The reading languages to draw (the switch is on and this surface shows them); none when absent. */
  readings?: ReadonlySet<ReadingLanguage>;
}) {
  const { t } = useTranslation();
  const samples = useMemo(() => samplesIn(languages), [languages]);
  const caption = surface === 'subtitle';
  const empty = v.mine === 'none' && v.theirs === 'none';
  const opacity = caption && v.bgOpacity !== undefined ? v.bgOpacity : 100;
  const style: CSSProperties & Record<string, string | number> = { fontSize: v.fontSize, '--conversation-font-size': `${v.fontSize}px` };
  if (v.sourceColor) { style['--conversation-source-color'] = v.sourceColor; style['--subtitle-source-color'] = v.sourceColor; }
  if (v.translationColor) { style['--conversation-translation-color'] = v.translationColor; style['--subtitle-translation-color'] = v.translationColor; }
  if (v.bgColor) {
    style.background = caption ? `color-mix(in srgb, ${v.bgColor} ${opacity}%, transparent)` : v.bgColor;
    if (caption) style['--subtitle-highlight-overlay'] = getHighlightOverlayForBg(v.bgColor);
  }
  let body: ReactNode;
  if (empty) body = <div className="display-preview__empty">{t('settingsPage.display.empty', 'Nothing shows here now: both sides are set to “Nothing”.')}</div>;
  else if (v.view === 'focus' && v.focus) body = <Focus caption={caption} v={v} focus={v.focus} samples={samples} readings={readings} />;
  else if (caption && v.view === 'compact') body = <Bands v={v} samples={samples} />;
  else body = <div className="display-preview__rows"><Rows v={v} samples={samples} readings={readings} /></div>;
  const surfaceBox = <div className="display-preview__surface" style={style}>{body}</div>;
  return (
    <div
      className={`display-preview display-preview--${surface}`}
      data-testid="display-preview"
      data-font-size={v.fontSize}
    >
      <span className="display-preview__tag">
        {caption
          ? t('settingsPage.display.previewCaptions', 'Preview: caption mode, over another window')
          : t('settingsPage.display.previewMain', 'Preview: the conversation in the main window')}
      </span>
      {caption ? <div className="display-preview__backdrop">{surfaceBox}</div> : surfaceBox}
    </div>
  );
}
