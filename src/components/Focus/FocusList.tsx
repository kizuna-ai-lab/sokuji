import { useRef, type CSSProperties, type ReactNode } from 'react';
import type { SegmentId } from '../../lib/conversation/types';
import type { ReadingLanguage } from '../../lib/reading/types';
import { playedChars, type FocusItem } from '../../lib/view/focus';
import type { NoticeEntry } from '../../lib/view/filter';
import type { FocusViewSettings } from '../../lib/view/focusView';
import type { Tone } from '../../lib/view/tone';
import { FollowDock } from '../Conversation/FollowDock';
import { SystemRow, type NoticeAction } from '../Conversation/SystemRow';
import { useFollowLatest } from '../Conversation/useFollowLatest';
import type { SpeechReviewControls } from '../Conversation/SpeechReviewActions';
import { useOldestReview } from '../Conversation/useOldestReview';
import { FocusExchange } from './FocusExchange';
import '../MainPanel/MainPanel.scss';
import './Focus.scss';

export interface FocusListProps {
  items: readonly FocusItem[];
  /** Characters spoken so far, per segment (karaoke). */
  lit: ReadonlyMap<SegmentId, number>;
  settings: FocusViewSettings;
  /** The reading languages to annotate, on the big line; absent or empty, none. */
  readings?: ReadonlySet<ReadingLanguage>;
  /** The action a notice's row offers, if any. */
  noticeAction?(notice: NoticeEntry): NoticeAction | null;
  /** The big line's colour as drawn: the user's, or the theme's translation colour. */
  bigColor: string;
  /** The tone of the panel's background (see ConversationList). */
  tone?: Tone;
  /** Speech reviewed before it plays is decided under its exchange (see ConversationList). */
  review?: SpeechReviewControls;
  /** Shown when there is nothing to draw. */
  empty: ReactNode;
}

/** The style a Focus surface sets on its container: the sizes and colours its blocks read. */
export function focusStyle(settings: FocusViewSettings, bigColor: string): CSSProperties {
  return {
    '--focus-size': `${settings.size}px`,
    '--focus-small': String(settings.smallScale / 100),
    '--focus-weight': String(settings.weight),
    '--focus-big-color': bigColor,
    ...(settings.smallColor ? { '--focus-small-color': settings.smallColor } : {}),
    // A still-changing tail is drawn at this strength of the line's colour: the small line is already light.
    '--tentative-strength': '75%',
  } as CSSProperties;
}

/**
 * The main window in the Focus view: the whole conversation, one block per exchange, scrolled and followed as the
 * Detailed and Compact list is (`useFollowLatest`, the dock), notices drawn as the system rows they are there.
 */
export function FocusList({ items, lit, settings, readings, noticeAction, bigColor, tone, review, empty }: FocusListProps) {
  const display = useRef<HTMLDivElement>(null);
  const { docked, resume, pause } = useFollowLatest(display, items, items.length === 0);
  useOldestReview(display, pause, review !== undefined);

  // A notice's action keeps its identity while `noticeAction` does, as in ConversationList.
  const actions = useRef<{ from: FocusListProps['noticeAction']; byId: Map<string, NoticeAction | null> }>({ from: undefined, byId: new Map() });
  if (actions.current.from !== noticeAction) actions.current = { from: noticeAction, byId: new Map() };
  const actionFor = (notice: NoticeEntry): NoticeAction | null => {
    const { byId } = actions.current;
    if (!byId.has(notice.id)) byId.set(notice.id, noticeAction?.(notice) ?? null);
    return byId.get(notice.id)!;
  };

  return (
    <>
      <div className="conversation-display focus-display" ref={display} data-tone={tone} style={focusStyle(settings, bigColor)}>
        {items.length === 0 ? (
          <div className="empty-state">{empty}</div>
        ) : (
          <div className="conversation-list focus-list">
            {items.map((item) => {
              if (item.kind === 'notice') {
                return <SystemRow key={item.notice.id} notice={item.notice} action={actionFor(item.notice)} />;
              }
              const translation = item.lines.find((l) => l.side === 'translation');
              return (
                <FocusExchange
                  key={item.key}
                  block={item}
                  emphasis={settings.emphasis}
                  header={settings.header}
                  played={translation ? playedChars(translation.rows, lit) : 0}
                  readings={readings}
                  dim={settings.dimMine && item.leg === 'speaker'}
                  review={review}
                  polishLines
                />
              );
            })}
          </div>
        )}
      </div>
      {docked && <FollowDock onClick={resume} />}
    </>
  );
}
