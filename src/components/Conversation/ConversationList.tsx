import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, User, Users, VolumeX } from 'lucide-react';
import type { Ear } from '../MainPanel/useFaceToFace';
import type { LegName, SegmentId } from '../../lib/conversation/types';
import type { DisplayItem, NoticeEntry } from '../../lib/view/filter';
import { playedChars, runsOf, runText, segmentsOf } from '../../lib/view/lines';
import { useDraftSettle } from '../../lib/view/useDraftSettle';
import { personShade } from '../../lib/view/people';
import { readingLanguage } from '../../lib/reading/languages';
import type { ReadingLanguage } from '../../lib/reading/types';
import { useReading } from '../../lib/reading/useReading';
import { formatClock } from '../../lib/view/focus';
import { RubyText } from './RubyText';
import { PlainText } from './PlainText';
import { settledChars } from '../../lib/view/stable';
import { SystemRow, type NoticeAction } from './SystemRow';
import { useFollowLatest } from './useFollowLatest';
import { useOldestReview } from './useOldestReview';
import { SpeechReviewLine } from './SpeechReviewLine';
import { PolishLine } from './PolishLine';
import type { SpeechReviewControls } from './SpeechReviewActions';
import { FollowDock } from './FollowDock';
import '../MainPanel/MainPanel.scss';
import '../MainPanel/ConversationRow.scss';
import '../../styles/karaoke.scss';
import '../../styles/tentative.scss';
import type { Tone } from '../../lib/view/tone';

export type { NoticeAction } from './SystemRow';

export interface ConversationListProps {
  items: readonly DisplayItem[];
  /** Characters spoken so far, per segment (karaoke). */
  lit: ReadonlyMap<SegmentId, number>;
  /** The segment a replay is playing, if any. */
  replaying: SegmentId | null;
  /** Legs whose translation rows carry a replay slot. */
  replayLegs: ReadonlySet<LegName>;
  /** The segment kept pcm to replay. */
  canReplay(segmentId: SegmentId): boolean;
  /** Replays a line: its segments, in order (several where an exchange's sentences are joined into one line). */
  onReplay(leg: LegName, segmentIds: readonly SegmentId[]): void;
  /** Set while replay is gated session-wide (plan 1e-3b-1 ruling 15): every slot is disabled and shows this as its title. */
  replayBlocked?: string | null;
  /** Face-to-face (slice 3): the ear each voiced leg's translation plays in; a voiced leg on a centred outlet is 'centre'; a leg with no entry is never voiced. Absent or null: no ear tags. */
  ears?: Readonly<Partial<Record<LegName, Ear | 'centre'>>> | null;
  /** The action a notice's bubble offers, if any (plan 1e-3b-1 ruling 13). */
  noticeAction?(notice: NoticeEntry): NoticeAction | null;
  /** The reading languages to annotate (spec 2026-10-15 §1); absent or empty, none. */
  readings?: ReadonlySet<ReadingLanguage>;
  compact: boolean;
  /** In px: the display's `--conversation-font-size`. */
  fontSize: number;
  /** Shown when there is nothing to draw. */
  empty: ReactNode;
  /** "Highlight newly-arrived text" (newItemHighlightStore): the settle glow and the arrival highlight; default on. */
  newItemHighlightEnabled?: boolean;
  /** Speech reviewed before it plays is decided, and marked, in its row (the main window). Absent: the surface has the bar. */
  review?: SpeechReviewControls;
  /** Under a polished translation, "Polishing" and the translation as it came (`PolishLine`); default on. Captions show neither. */
  polishLines?: boolean;
  /**
   * The tone of the surface's background, when this list IS the user-coloured
   * surface (the conversation panel). Left unset by a list drawn inside a
   * surface that already carries `data-tone` (the subtitle view). Never read
   * from a store here: the owner knows which colours it is painted in.
   */
  tone?: Tone;
}

type RowItem = Extract<DisplayItem, { kind: 'row' }>;

/** The row's translation language: the detected one, else the leg's target. Exact app codes, as the adapter compares them. */
function rowLanguageOf(item: RowItem): string {
  return item.row.language || item.languages.target;
}

/** The other side of a face-to-face pair. */
function otherLeg(leg: LegName): LegName {
  return leg === 'speaker' ? 'participant' : 'speaker';
}

/** A translation into the leg's own source (a code-switched line): the adapter hands it to the other leg's voice, into that ear. */
function spokenAbroad(item: RowItem): boolean {
  const language = rowLanguageOf(item);
  return language !== item.languages.target && language === item.languages.source;
}

/**
 * A translation's ear: its leg's when it is in the leg's target language; the other leg's when it is in the
 * leg's source and that leg is voiced (the adapter routes by the translation's language); 'muted' otherwise — a
 * third language, or a code-switched line with nobody to read it. Exact app codes, as the adapter compares them
 * (variants such as zh-Hans and zh-Hant are peers). It states what the adapter will speak, not that audio played:
 * a degraded TTS is not reflected. Null on a leg that is never voiced, unless the other leg reads the row:
 * nothing on it plays, so nothing on it is "not played" either.
 */
function earTagOf(item: RowItem, ears: Readonly<Partial<Record<LegName, Ear | 'centre'>>>): Ear | 'centre' | 'muted' | null {
  const own = ears[item.leg];
  if (rowLanguageOf(item) === item.languages.target) return own ?? null;
  const other = ears[otherLeg(item.leg)];
  if (spokenAbroad(item) && other) return other;
  return own ? 'muted' : null;
}

export function ConversationList({
  items, lit, replaying, replayLegs, canReplay, onReplay, replayBlocked, noticeAction, ears, readings, compact, fontSize, empty, newItemHighlightEnabled = true, review, polishLines = true, tone,
}: ConversationListProps) {
  const display = useRef<HTMLDivElement>(null);
  // The newest line stays in view while the reader is at the bottom; reading back
  // stops that, and the row below the list brings them back.
  const { docked, resume, pause } = useFollowLatest(display, items, items.length === 0);
  useOldestReview(display, pause, review !== undefined);

  // One stable callback identity for RowBubble's memo, whatever identity `onReplay` holds this render.
  const onReplayRef = useRef(onReplay);
  onReplayRef.current = onReplay;
  const replay = useCallback((leg: LegName, segmentIds: readonly SegmentId[]) => onReplayRef.current(leg, segmentIds), []);

  // A notice's action keeps its identity while `noticeAction` does (plan 1e-3b-1 ruling 14).
  const actions = useRef<{ from: ConversationListProps['noticeAction']; byId: Map<string, NoticeAction | null> }>({ from: undefined, byId: new Map() });
  if (actions.current.from !== noticeAction) actions.current = { from: noticeAction, byId: new Map() };
  const actionFor = (notice: NoticeEntry): NoticeAction | null => {
    const { byId } = actions.current;
    if (!byId.has(notice.id)) byId.set(notice.id, noticeAction?.(notice) ?? null);
    return byId.get(notice.id)!;
  };

  return (
    <>
      <div className="conversation-display" ref={display} data-tone={tone} style={{ '--conversation-font-size': `${fontSize}px` } as CSSProperties}>
        {items.length === 0 ? (
          <div className="empty-state">{empty}</div>
        ) : (
          <div className="conversation-list">
            {items.map((item) => {
              if (item.kind === 'notice') {
                return <SystemRow key={item.notice.id} notice={item.notice} action={actionFor(item.notice)} />;
              }
              const ear = ears && !compact && item.row.side === 'translation' && item.endsSegment
                ? earTagOf(item, ears)
                : null;
              // The slot is decided here, session-wide, so a row without one never
              // re-renders for a replay-state change (plan 1e-3b-1 ruling 14). A
              // translation face-to-face does not play has no audio, so no slot either. One read
              // abroad has its audio on this row, in the other leg's voice: the slot follows that leg.
              const abroad = ear !== null && ear !== 'muted' && spokenAbroad(item);
              const voiceLeg = abroad ? otherLeg(item.leg) : item.leg;
              const slot = !compact && item.row.side === 'translation' && item.endsSegment && replayLegs.has(voiceLeg) && ear !== 'muted';
              // Coloured by the listener: the voice's other side — a speaker-leg translation is heard by the other
              // person, unless it was read abroad, into the speaker's own language, so by the speaker.
              const listener = otherLeg(voiceLeg);
              // A joined line's segments: its replay plays them all, and a replay or karaoke on any is the line's.
              const ids = item.rows ? segmentsOf(item.rows) : [item.row.segmentId];
              const replayingHere = replaying !== null && ids.includes(replaying);
              // Live speech can be in another sentence of a line being replayed; one line has one boundary, and the
              // replay, which the user asked for, has it.
              const heard = replayingHere ? ids.filter((id) => id === replaying && lit.has(id)) : ids.filter((id) => lit.has(id));
              const upTo = item.rows
                ? (heard.length > 0 ? playedChars(item.rows, new Map(heard.map((id) => [id, lit.get(id)!]))) : undefined)
                : lit.get(item.row.segmentId);
              const rowLanguage = item.row.language || (item.row.side === 'translation' ? item.languages.target : item.languages.source);
              const rowReading = readings && readings.size > 0 ? readingLanguage(rowLanguage) : null;
              const readingLang = readings && readings.size > 0 && rowReading && readings.has(rowReading) ? rowReading : null;
              return (
                <RowBubble
                  key={item.row.key}
                  item={item}
                  upTo={upTo}
                  replaySlot={slot}
                  canReplay={slot && ids.some((id) => canReplay(id))}
                  replayingThis={slot && replayingHere}
                  replayingOther={slot && replaying !== null && !replayingHere}
                  blocked={slot ? replayBlocked ?? null : null}
                  onReplay={replay}
                  ear={ear}
                  listener={listener}
                  compact={compact}
                  readingLang={readingLang}
                  holdTail={!item.row.final && item.endsSegment}
                  highlightEnabled={newItemHighlightEnabled}
                  review={item.row.side === 'translation' && item.endsSegment ? review : undefined}
                  polishLines={polishLines}
                />
              );
            })}
          </div>
        )}
      </div>
      {/* Docked below the list, not floating over it (spec 2026-10-05 goal 4): it takes its
          own height from the bottom, so the line being read does not move. */}
      {docked && <FollowDock onClick={resume} />}
    </>
  );
}

interface RowBubbleProps {
  item: RowItem;
  /** Characters [0, upTo) of the row's segment are spoken (of a joined line's text); undefined when karaoke is not on it. */
  upTo: number | undefined;
  replaySlot: boolean;
  canReplay: boolean;
  replayingThis: boolean;
  replayingOther: boolean;
  blocked: string | null;
  onReplay(leg: LegName, segmentIds: readonly SegmentId[]): void;
  ear: Ear | 'centre' | 'muted' | null;
  /** Who hears the ear tag's translation: the colour of the tag. */
  listener: LegName;
  compact: boolean;
  /** The row's reading language when it gets readings, else null. */
  readingLang: ReadingLanguage | null;
  /** The row is still growing: the last reading may change (R11). */
  holdTail: boolean;
  /** The shared "Highlight newly-arrived text" switch: when off, no settle glow (the suffix morph still runs). */
  highlightEnabled: boolean;
  /** The row carries its sentence's review line, if it has one. */
  review: SpeechReviewControls | undefined;
  polishLines: boolean;
}

const DRAFT_HEIGHT_HOLD_MS = 360;
const DRAFT_HEIGHT_RELEASE_MS = 220;

const RowBubble = memo(function RowBubble({ item, upTo, replaySlot, canReplay, replayingThis, replayingOther, blocked, onReplay, ear, listener, compact, readingLang, holdTail, highlightEnabled, review, polishLines }: RowBubbleProps) {
  const { t } = useTranslation();
  const { row, leg, languages } = item;
  const isTranslation = row.side === 'translation';
  const isDraft = isTranslation && !row.final;
  // A detected language wins; otherwise the leg's pair, frozen at start (spec: "The language pair belongs to the leg").
  const lang = row.language || (isTranslation ? languages.target : languages.source);
  const scopeName = item.person !== undefined
    ? t('mainPanel.displayMode.person', { defaultValue: 'Speaker {{n}}', n: item.person })
    : t(
      leg === 'speaker' ? 'mainPanel.displayMode.speaker' : 'mainPanel.displayMode.participant',
      leg === 'speaker' ? 'Me' : 'Other',
    );
  // Rows tile the segment's text untrimmed; a bubble shows it trimmed, and karaoke counts from the trimmed start.
  const text = row.text.trim();
  const lead = row.text.length - row.text.trimStart().length;
  const played = upTo === undefined ? 0 : Math.min(text.length, Math.max(0, upTo - row.start - lead));
  // Settled characters of the trimmed text; a row with no stableEnd is settled whole.
  const stable = settledChars(row, lead, text.length);
  const pieces = useReading(text, readingLang, holdTail);
  const segmentId = row.segmentId;
  const rows = item.rows;

  // Open → closed motion: when an open translation closes, only the changed suffix morphs in, and a draft
  // that wrapped to more lines holds its height briefly instead of jumping up.
  const settled = useDraftSettle(isTranslation, isDraft, text);
  const textElRef = useRef<HTMLSpanElement>(null);
  const draftFloorRef = useRef(0);

  // The height the open translation has just before it closes, never the largest it reached: a draft that
  // grew tall and then got shorter (the window widened) must not leave a gap when it settles. Text changes
  // re-measure on render; layout-only changes (window resize) come through the ResizeObserver.
  useLayoutEffect(() => {
    if (isTranslation && isDraft && textElRef.current) draftFloorRef.current = textElRef.current.offsetHeight;
  }, [isDraft, isTranslation, text]);

  useLayoutEffect(() => {
    const el = textElRef.current;
    if (!el || !isTranslation || !isDraft || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      draftFloorRef.current = el.offsetHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isDraft, isTranslation]);

  // Anti-shrink height floor: if a multi-line draft tightens into fewer lines on finalize, hold its height
  // briefly while the reader's eye finishes settling, then release smoothly. Depends only on the open/closed
  // state, so a later text update during the hold does not end it early; under reduced motion there is no hold.
  useLayoutEffect(() => {
    const el = textElRef.current;
    if (!el || !isTranslation || isDraft) return;
    const floor = draftFloorRef.current;
    draftFloorRef.current = 0;
    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion || floor <= 0 || el.offsetHeight >= floor) return;

    el.style.minHeight = `${floor}px`;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const holdTimer = setTimeout(() => {
      el.style.minHeight = '0px';
      releaseTimer = setTimeout(() => { el.style.minHeight = ''; }, DRAFT_HEIGHT_RELEASE_MS);
    }, DRAFT_HEIGHT_HOLD_MS);
    return () => {
      clearTimeout(holdTimer);
      if (releaseTimer !== undefined) clearTimeout(releaseTimer);
      el.style.minHeight = '';
    };
  }, [isDraft, isTranslation]);

  // The tint marks only the row that holds the karaoke boundary — not every
  // row of a segment lit is on, or a row karaoke has already passed.
  const isPlayingRow = upTo !== undefined && ((upTo >= row.start && upTo < row.end) || (item.endsSegment && upTo >= row.end));
  // Playback starting during the settle ends its glow and morph for good: once the playing tint
  // and karaoke leave, neither may start again from its first frame and then vanish when it ends.
  const [playedDuringSettle, setPlayedDuringSettle] = useState(false);
  if (!settled && playedDuringSettle) setPlayedDuringSettle(false);
  else if (settled && isPlayingRow && !playedDuringSettle) setPlayedDuringSettle(true);

  const notPlayed = t(
    'faceToFace.notPlayed',
    'Not played: this translation is in {{language}}, not {{target}}, so it is read to no one.',
    { language: lang.toUpperCase(), target: languages.target.toUpperCase() },
  );

  return (
    <div className={`conversation-row source-${leg} ${item.header ? 'with-header' : 'grouped'} ${compact ? 'compact' : 'expanded'}`}>
      {!compact && item.header && (
        <div className="row-header">
          <div className={`row-avatar avatar-${leg}${item.person !== undefined ? ` person-shade-${personShade(item.person)}` : ''}`}>
            {/* The digit repeats the name beside it ("Speaker 2"): read once, there. */}
            {item.person !== undefined
              ? <span className="row-avatar__number" aria-hidden="true">{item.person}</span>
              : leg === 'speaker' ? <User size={12} /> : <Users size={12} />}
          </div>
          <div className="row-name">
            <span className="row-name-text">{scopeName}</span>
            <span className="row-time">{formatClock(item.t)}</span>
          </div>
        </div>
      )}
      <div className={`row-body${isPlayingRow ? ' playing' : ''}${settled && highlightEnabled && !playedDuringSettle ? ' is-settled' : ''}`}>
        {compact && item.header && (
          <span className={`row-role-dot source-${leg}`} role="img" aria-label={scopeName} />
        )}
        {!compact && (
          <span className={`lang-badge ${isTranslation ? 'tr' : 'src'} source-${leg}`}>{lang.toUpperCase()}</span>
        )}
        <span ref={textElRef} className={`row-text ${isTranslation ? 'tr' : 'src'}`} dir="auto">
          {/* One inline flow, so a surface can lay the row out as a box and pin its tail (the subtitle list, #652). */}
          <span className="row-text__flow">
            {pieces ? (
              <RubyText pieces={pieces} played={played} stable={stable} />
            ) : played <= 0 && !playedDuringSettle && settled?.changed && stable >= text.length ? (
              <>
                {settled.prefix > 0 && <span>{text.slice(0, settled.prefix)}</span>}
                <span className="row-text__morph">{text.slice(settled.prefix)}</span>
              </>
            ) : (
              <PlainText text={text} played={played} stable={stable} />
            )}
          </span>
        </span>
        {ear === 'muted' && (
          <span
            className="ear-tag ear-tag--muted"
            role="img"
            aria-label={notPlayed}
            title={notPlayed}
          >
            <VolumeX size={10} aria-hidden="true" />
          </span>
        )}
        {(ear === 'left' || ear === 'right') && (
          <span
            className={`ear-tag ear-tag--${ear} listener-${listener}`}
            title={ear === 'left' ? t('faceToFace.playedLeft', 'Played in the left ear') : t('faceToFace.playedRight', 'Played in the right ear')}
          >
            {ear === 'left' ? t('faceToFace.earLeft', 'L') : t('faceToFace.earRight', 'R')}
          </span>
        )}
        {replaySlot && (
          // The slot's presence depends on the session-wide setting only, never on
          // whether this segment kept pcm, so no row reflows when its audio lands
          // (RowBubble's own rule). One replay plays at a time.
          <button
            type="button"
            className={`row-play-btn ${replayingThis ? 'playing' : ''}`}
            onClick={canReplay && blocked === null ? () => onReplay(leg, rows ? segmentsOf(rows) : [segmentId]) : undefined}
            disabled={!canReplay || replayingOther || blocked !== null}
            aria-label={blocked ?? t('mainPanel.playItemAudio', "Play this item's audio")}
            title={blocked ?? t('mainPanel.playItemAudio', "Play this item's audio")}
          >
            <Play size={10} />
          </button>
        )}
      </div>
      {/* Polish, under the segment's last row: before review, which speaks what polish wrote. */}
      {polishLines && (rows ?? [item.row]).filter((r) => r.polishing || r.polishedFrom !== undefined).map((r) => (
        <PolishLine key={r.key} row={r} />
      ))}
      {/* One line per sentence, keyed by it even while it is the only one: its controls, and the focus on them, stay
          when another joins. Under a joined line each has its words, as the Focus view's exchange has. */}
      {review && (rows ? runsOf(rows) : [[item.row]]).map((run) => (
        <SpeechReviewLine key={run[0].segmentId} id={run[0].segmentId} controls={review} text={rows ? runText(run).text : undefined} />
      ))}
    </div>
  );
});
