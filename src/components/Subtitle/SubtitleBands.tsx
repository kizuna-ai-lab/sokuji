import { useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { LegName, SegmentId } from '../../lib/conversation/types';
import type { Entry } from '../../lib/projection/types';
import { buildBands, type BandPiece } from '../../lib/subtitle/bands';
import { displayItems, type LegFilters } from '../../lib/view/filter';
import { noticeText } from '../../lib/view/noticeText';
import { personShade } from '../../lib/view/people';
import { useDraftSettle } from '../../lib/view/useDraftSettle';
import type { ReadingLanguage } from '../../lib/reading/types';
import type { DisplayView } from '../../lib/view/displayView';
import { FOCUS_DEFAULTS, type FocusViewSettings } from '../../lib/view/focusView';
import { ConversationList, type ConversationListProps } from '../Conversation/ConversationList';
import { FocusCaptions } from '../Focus/FocusCaptions';
import { useVisibleEntries } from '../Conversation/useVisibleEntries';
import './SubtitleStream.scss';
import '../../styles/karaoke.scss';
import '../../styles/tentative.scss';

export interface SubtitleBodyProps {
  entries: readonly Entry[];
  /** Characters spoken so far, per segment. */
  lit: ReadonlyMap<SegmentId, number>;
  /** Which view draws the captions. */
  view: DisplayView;
  /** The Focus view's settings; its defaults when absent. */
  focus?: FocusViewSettings;
  fontSize: number;
  /** The subtitle's own display modes (independent of the panel's). */
  filters: LegFilters;
  sourceTextColor?: string;
  translationTextColor?: string;
  newItemHighlightEnabled: boolean;
  /** Panel notes (spec 2026-10-05 §5): after the entries in the expanded list and the Focus view, never in the bands, which read L1 as the exports do (Ruling 8). */
  notes?: readonly Entry[];
  /** The action a system row in the expanded list offers, if any. */
  noticeAction?: ConversationListProps['noticeAction'];
  /** The reading languages to annotate in the expanded list; the bands never draw readings (spec R6). */
  readings?: ReadonlySet<ReadingLanguage>;
}

const NO_REPLAY: ReadonlySet<LegName> = new Set();
const cannotReplay = () => false;
const noReplay = () => {};

/**
 * The subtitle's body: compact bands (four flowing lines); expanded, the
 * panel's own list with the subtitle's filters and no replay; or the Focus
 * view's newest exchanges. The font size and the two text colours are
 * published under today's names for the first two (`--subtitle-*` for the
 * bands, `--conversation-*` for the list); Focus has its own.
 */
export function SubtitleBody(props: SubtitleBodyProps) {
  const { lit, view, fontSize, filters, sourceTextColor, translationTextColor, notes, noticeAction, readings } = props;
  const compact = view === 'compact';
  // The panel notes join the expanded list and the Focus view, not the bands (the same merge MainPanel does).
  const listed = useMemo(
    () => (compact || !notes || notes.length === 0 ? props.entries : [...props.entries, ...notes]),
    [compact, notes, props.entries],
  );
  // A transient notice (a microphone switch) or note leaves the subtitle once its time is up.
  const entries = useVisibleEntries(listed);
  const style: CSSProperties & Record<string, string> = {
    fontSize: `${fontSize}px`,
    '--conversation-font-size': `${fontSize}px`,
  };
  if (sourceTextColor) {
    style['--subtitle-source-color'] = sourceTextColor;
    style['--conversation-source-color'] = sourceTextColor;
  }
  if (translationTextColor) {
    style['--subtitle-translation-color'] = translationTextColor;
    style['--conversation-translation-color'] = translationTextColor;
  }
  const items = useMemo(() => (view === 'expanded' ? displayItems(entries, filters) : []), [view, entries, filters]);
  return (
    <div className={`subtitle-stream ${view}`} style={view === 'focus' ? undefined : style}>
      {view === 'compact' ? (
        <SubtitleBands entries={entries} lit={lit} filters={filters} newItemHighlightEnabled={props.newItemHighlightEnabled} />
      ) : view === 'focus' ? (
        <FocusCaptions entries={entries} lit={lit} filters={filters} settings={props.focus ?? FOCUS_DEFAULTS.subtitle} readings={readings} noticeAction={noticeAction} />
      ) : (
        <ConversationList
          items={items}
          lit={lit}
          replaying={null}
          replayLegs={NO_REPLAY}
          canReplay={cannotReplay}
          onReplay={noReplay}
          noticeAction={noticeAction}
          readings={readings}
          compact={false}
          fontSize={fontSize}
          newItemHighlightEnabled={props.newItemHighlightEnabled}
          // Captions are read at a glance: the polished words only, never their state or what they replaced.
          polishLines={false}
          empty={null}
        />
      )}
    </div>
  );
}

function SubtitleBands({ entries, lit, filters, newItemHighlightEnabled }: Pick<SubtitleBodyProps, 'entries' | 'lit' | 'filters' | 'newItemHighlightEnabled'>) {
  const { t } = useTranslation();
  const bands = useMemo(() => buildBands(entries, filters, (notice) => noticeText(t, notice)), [entries, filters, t]);

  // A stretch is highlighted once, on the first draw after it arrives; what was
  // there at the first draw never is. Keyed by segment — rows re-cut, segments
  // do not — and segment ids carry the session, so the map never collides.
  const seen = useRef(new Map<string, 'existing' | 'new'>());
  const firstDraw = useRef(true);
  const stateOf = (id: string) => seen.current.get(id) ?? (firstDraw.current ? 'existing' : 'new');
  useLayoutEffect(() => {
    for (const band of bands) {
      for (const piece of band.pieces) {
        const id = piece.segmentId ?? piece.key;
        if (!seen.current.has(id)) seen.current.set(id, firstDraw.current ? 'existing' : 'new');
      }
    }
    firstDraw.current = false;
  });

  return (
    <>
      {bands.map((band) => (
        <div key={band.id} className={`subtitle-stream__line subtitle-stream__line--${band.side} subtitle-stream__line--${band.leg}`}>
          <p dir="auto">
            {runsOf(band.pieces).map((run) => (
              <Run
                key={run.key}
                run={run}
                lit={lit}
                isNew={newItemHighlightEnabled && stateOf(run.key) === 'new'}
                isTranslation={band.side === 'translation'}
                newItemHighlightEnabled={newItemHighlightEnabled}
                mark={run.mark && run.person !== undefined ? t('mainPanel.displayMode.person', { defaultValue: 'Speaker {{n}}', n: run.person }) : null}
              />
            ))}
          </p>
        </div>
      ))}
    </>
  );
}

/** One segment's consecutive pieces (a notice is a run of its own). */
interface RunOf {
  /** The segment id, or the (single) piece's key for a notice. */
  key: string;
  segmentId?: SegmentId;
  before: string;
  pieces: BandPiece[];
  /** The run's person and whether a dot goes before it (`buildBands`). */
  person?: number;
  mark: boolean;
}

/**
 * Groups a band's flat pieces into runs: consecutive pieces of one segment
 * join into a single run (so a re-cut segment draws one item, not one per
 * row); a notice, which carries no segment id, is always its own run.
 */
function runsOf(pieces: readonly BandPiece[]): RunOf[] {
  const runs: RunOf[] = [];
  for (const piece of pieces) {
    const last = runs[runs.length - 1];
    if (last && piece.segmentId !== undefined && last.segmentId === piece.segmentId) {
      last.pieces.push(piece);
    } else {
      runs.push({ key: piece.segmentId ?? piece.key, segmentId: piece.segmentId, before: piece.before, pieces: [piece], person: piece.person, mark: piece.mark === true });
    }
  }
  return runs;
}

function Run({
  run,
  lit,
  isNew,
  isTranslation,
  newItemHighlightEnabled,
  mark,
}: {
  run: RunOf;
  lit: ReadonlyMap<SegmentId, number>;
  isNew: boolean;
  isTranslation: boolean;
  newItemHighlightEnabled: boolean;
  mark: string | null;
}) {
  const isDraft = isTranslation && run.pieces.some((p) => p.draft === true);
  const fullText = run.pieces.map((p) => p.text).join('');
  const settled = useDraftSettle(isTranslation, isDraft, fullText);

  // One light per line: a run that arrived with the arrival highlight keeps it (it is never cut short or
  // replayed); a run already on screen before that highlight began glows once when it settles, and only
  // while the shared switch is on. The text morph is not the glow and runs either way.
  const className = [
    'subtitle-stream__item',
    isNew ? 'subtitle-stream__item--new' : '',
    settled && newItemHighlightEnabled && !isNew ? 'subtitle-stream__item--settled' : '',
  ].filter(Boolean).join(' ');
  const upTo = run.segmentId === undefined ? undefined : lit.get(run.segmentId);
  return (
    <span className={className} data-segment={run.segmentId}>
      {run.before}
      {mark !== null && run.person !== undefined && (
        <span className={`subtitle-stream__person person-shade-${personShade(run.person)}`} role="img" aria-label={mark}>{run.person}</span>
      )}
      {settled?.changed && upTo === undefined ? (
        <>
          {settled.prefix > 0 && <span>{fullText.slice(0, settled.prefix)}</span>}
          <span className="subtitle-stream__morph">{fullText.slice(settled.prefix)}</span>
        </>
      ) : (
        run.pieces.map((piece) => <Stretch key={piece.key} piece={piece} upTo={upTo} />)
      )}
    </span>
  );
}

function Stretch({ piece, upTo }: { piece: BandPiece; upTo: number | undefined }) {
  const len = piece.text.length;
  const played = upTo === undefined || piece.start === undefined ? 0 : Math.min(len, Math.max(0, upTo - piece.start));
  // Settled characters; a piece with no stableEnd is settled whole. The played part wins over the grey tail.
  const stable = piece.stableEnd === undefined ? len : Math.min(len, Math.max(0, piece.stableEnd - (piece.start ?? 0)));
  const settledEnd = Math.max(stable, played);
  if (played <= 0 && settledEnd >= len) return <span>{piece.text}</span>;
  if (played >= len) return <span className="karaoke-played">{piece.text}</span>;
  return (
    <>
      {played > 0 && <span className="karaoke-played">{piece.text.slice(0, played)}</span>}
      {settledEnd > played && <span>{piece.text.slice(played, settledEnd)}</span>}
      {settledEnd < len && <span className="text-tentative">{piece.text.slice(settledEnd)}</span>}
    </>
  );
}
