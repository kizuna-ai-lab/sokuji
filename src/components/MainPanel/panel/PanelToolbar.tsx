import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AArrowDown, AArrowUp, Columns2, MessageSquareText, NotebookText, Rows2, Settings, Trash2 } from 'lucide-react';
import {
  useFloating,
  autoUpdate,
  offset,
  flip,
  shift,
  size,
  useClick,
  useDismiss,
  useRole,
  useInteractions,
  FloatingPortal,
} from '@floating-ui/react';
import DisplayModeButton from '../DisplayModeButton';
import { ExportMenuButton } from '../ExportButton';
import DisplaySettingsPopover from '../../Display/DisplaySettingsPopover';
import { useSideModes } from '../../Display/useSideModes';
import { useViewSize } from '../../Display/useViewSize';
import { ViewCycleButton } from '../../Display/ViewCycleButton';
import CaptionShareButton from '../../CaptionShare/CaptionShareButton';
import { HearingButton } from '../HearingButton';
import { useReadingTargets } from '../../../lib/reading/useReadingTargets';
import { isElectron } from '../../../utils/environment';
import { useLiveNotes } from '../../../lib/notes/live/liveStore';
import { NEXT_LAYOUT, useLiveNotesLayout, useLiveNotesPresent } from '../../../lib/notes/live/livePanel';
import { useNarrowWindow } from '../../../lib/notes/live/useNarrowWindow';
import { shownWhenTranscribing, type SideFilter } from '../../../lib/view/filter';
import { focusShownWhenTranscribing } from '../../../lib/view/focus';
import { useConversationDisplayView } from '../../../stores/conversationDisplayStore';
import type { LegName } from '../../../lib/conversation/types';
import type { Exporter } from '../../../lib/export/exporter';

export interface PanelToolbarProps {
  /** The subtitle session's legs — intent and conversation already merged (Task 7). */
  legs: readonly LegName[];
  exporter: Exporter;
  hasConversation: boolean;
  onClear(): void;
  /**
   * The conversation on screen is of a run that only transcribed (`transcribedOnly`, as `MainPanel` reads it): a leg
   * set to translations shows the original there, and the display-mode buttons and the export menu say so.
   */
  transcribesOnly?: boolean;
  /** The sides a mixed run on screen only transcribed (`ConversationInfo.transcribedOnlySides`): each as above, alone. */
  transcribedOnlySides?: readonly LegName[];
}

/**
 * The conversation toolbar: display-mode buttons, font size, compact,
 * export and clear, plus the display-settings popover. Today's markup
 * (`MainPanel.tsx:4472-4583`) verbatim, with `legs` replacing the old
 * `effectiveMode || items.length > 0` condition (ruling 12) and the export
 * menu now over an `Exporter` instead of the raw item list.
 */
const PanelToolbar: React.FC<PanelToolbarProps> = ({
  legs, exporter, hasConversation, onClear, transcribesOnly = false, transcribedOnlySides,
}) => {
  const { t } = useTranslation();
  const readingTargets = useReadingTargets();

  // What the rows show, not the stored modes: a button says what its leg shows, a click moves on from that and is
  // stored as usual, and the export menu starts from it. Merely showing never changes what is stored.
  // The modes of the view on screen: the Focus view keeps its own, Detailed and Compact share the main window's.
  // A side that only transcribed shows its original as `MainPanel` draws it: the list turns translations into the
  // original, and Focus (one big line) also turns both into it.
  const sideModes = useSideModes('conversation');
  const inFocus = useConversationDisplayView() === 'focus';
  const shownFor = (mode: SideFilter, only: boolean): SideFilter => {
    const listed = shownWhenTranscribing(mode, only);
    return inFocus ? focusShownWhenTranscribing(listed, only) : listed;
  };
  const speakerDisplayMode = shownFor(sideModes.mine, transcribesOnly || transcribedOnlySides?.includes('speaker') === true);
  const participantDisplayMode = shownFor(sideModes.theirs, transcribesOnly || transcribedOnlySides?.includes('participant') === true);
  const setSpeakerDisplayMode = sideModes.setMine;
  const setParticipantDisplayMode = sideModes.setTheirs;

  // A− / A+ change the view on screen's size: the one Detailed and Compact share, or Focus's big line.
  const viewSize = useViewSize('conversation');

  // Display settings popover (conversation-toolbar ⚙)
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);
  const displayPopoverFloating = useFloating({
    open: displayPopoverOpen,
    onOpenChange: setDisplayPopoverOpen,
    placement: 'bottom-end',
    // Re-position and re-clamp while open — without this a window resize
    // leaves flip/shift/size results stale (same as ModeDevicePopover).
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip(),
      shift({ padding: 8 }),
      // Clamp to the viewport so a short window scrolls the popover instead
      // of cutting it off — same pattern as ModeDevicePopover.
      size({
        padding: 8,
        apply({ availableHeight, elements }) {
          Object.assign(elements.floating.style, {
            maxHeight: `${Math.max(0, availableHeight)}px`,
          });
        },
      }),
    ],
  });
  // useRole wires aria-haspopup / aria-expanded / aria-controls on the
  // trigger button and role="dialog" / aria-modal on the floating wrapper.
  const displayPopoverInteractions = useInteractions([
    useClick(displayPopoverFloating.context),
    useDismiss(displayPopoverFloating.context),
    useRole(displayPopoverFloating.context, { role: 'dialog' }),
  ]);

  const liveNotesPresent = useLiveNotesPresent();
  const liveNotesLayout = useLiveNotesLayout((x) => x.layout);
  const setLiveNotesLayout = useLiveNotesLayout((x) => x.setLayout);
  const liveNotesRunning = useLiveNotes((x) => x.running);
  // What a click does, going round side by side, the notes alone, the conversation alone (owner, 2026-11-18); hidden
  // while the session runs, it says the notes are still being written.
  let liveNotesSwitchTitle = t('liveNotes.show', 'Show live notes');
  if (liveNotesLayout === 'both') liveNotesSwitchTitle = t('liveNotes.showAlone', 'Show only the live notes');
  else if (liveNotesLayout === 'notes') liveNotesSwitchTitle = t('liveNotes.hide', 'Hide live notes');
  else if (liveNotesRunning) liveNotesSwitchTitle = t('liveNotes.showWriting', 'Show live notes (still being written)');
  // The icon draws what the area shows, one for each layout (owner, 2026-11-18): two columns, or two rows in a narrow
  // window where the notes are above the conversation (MainPanel); the notes alone; the conversation alone.
  const narrowWindow = useNarrowWindow();
  let liveNotesIcon = narrowWindow ? <Rows2 size={14} aria-hidden="true" /> : <Columns2 size={14} aria-hidden="true" />;
  if (liveNotesLayout === 'notes') liveNotesIcon = <NotebookText size={14} aria-hidden="true" />;
  else if (liveNotesLayout === 'conversation') liveNotesIcon = <MessageSquareText size={14} aria-hidden="true" />;

  return (
    <>
      <div className="conversation-toolbar">
        {/*
          `legs` already merges the audio mode's intent with the
          conversation's (ruling 12, Task 7's `PanelToolbarProps.legs`
          comment above): a display-mode button shows for a channel that
          prop names, with no separate "items exist" fallback here — the
          channel stays visible after the run ends as long as the merged
          legs still name it, so users can still reconfigure display of
          historical conversation. Previously: speaker button always showed
          (wrong in participant-only mode) and participant button was
          late-binding on items (no preconfig before the first translation
          arrived).
        */}
        {legs.includes('speaker') && (
          <DisplayModeButton
            scope="speaker"
            value={speakerDisplayMode}
            onChange={setSpeakerDisplayMode}
          />
        )}
        {legs.includes('participant') && (
          <DisplayModeButton
            scope="participant"
            value={participantDisplayMode}
            onChange={setParticipantDisplayMode}
          />
        )}
        <button
          className="font-size-btn"
          onClick={() => viewSize.setSize(Math.max(viewSize.min, viewSize.size - 2))}
          disabled={viewSize.size <= viewSize.min}
          title={t('mainPanel.decreaseFontSize', 'Decrease font size')}
          aria-label={t('mainPanel.decreaseFontSize', 'Decrease font size')}
          type="button"
        >
          <AArrowDown size={14} />
        </button>
        <button
          className="font-size-btn"
          onClick={() => viewSize.setSize(Math.min(viewSize.max, viewSize.size + 2))}
          disabled={viewSize.size >= viewSize.max}
          title={t('mainPanel.increaseFontSize', 'Increase font size')}
          aria-label={t('mainPanel.increaseFontSize', 'Increase font size')}
          type="button"
        >
          <AArrowUp size={14} />
        </button>
        <ViewCycleButton surface="conversation" className="font-size-btn" />
        {/* Export */}
        {/* The export menu holds its own scope over the `Exporter`, seeded
            from the modes the rows show — not a pre-filtered item
            list. Handing it one would narrow the file with no way for the
            user to widen it back — and would drag the unrelated
            basic/advanced uiMode filter into the export as well. */}
        {/* On the desktop export lives in History; the extension keeps the menu here. */}
        {!isElectron() && (
          <ExportMenuButton
            exporter={exporter}
            speakerMode={speakerDisplayMode}
            participantMode={participantDisplayMode}
          />
        )}
        {/* What I hear, without opening the settings: hidden face to face and when nothing applies. */}
        <HearingButton />
        {/* LAN caption sharing (spec 2026-10-04 §7.1): the desktop app only. */}
        {isElectron() && <CaptionShareButton />}
        {/* The live notes in the conversation's area are shown beside it, alone or hidden here, the switch staying while
            they are hidden; hiding does not stop them (owner and design review, 2026-11-17 and 2026-11-18; B-30, B-40). A
            feature's button, so third from the end: the display settings and the clear button end the toolbar (owner, 2026-11-27). */}
        {liveNotesPresent && (
          <button
            className="font-size-btn live-notes-switch"
            onClick={() => setLiveNotesLayout(NEXT_LAYOUT[liveNotesLayout])}
            title={liveNotesSwitchTitle}
            aria-label={t('liveNotes.title', 'Live notes')}
            aria-pressed={liveNotesLayout !== 'conversation'}
            aria-controls="live-notes-panel"
            type="button"
          >
            {liveNotesIcon}
          </button>
        )}
        <button
          className="font-size-btn"
          ref={displayPopoverFloating.refs.setReference}
          {...displayPopoverInteractions.getReferenceProps()}
          title={t('mainPanel.displaySettings', 'Display settings')}
          aria-label={t('mainPanel.displaySettings', 'Display settings')}
          type="button"
        >
          <Settings size={14} />
        </button>
        <button
          className="clear-conversation-btn"
          onClick={onClear}
          disabled={!hasConversation}
          title={t('mainPanel.clearConversation', 'Clear conversation')}
          aria-label={t('mainPanel.clearConversation', 'Clear conversation')}
          type="button"
        >
          <Trash2 size={14} />
        </button>
      </div>
      {displayPopoverOpen && (
        <FloatingPortal>
          <div
            ref={displayPopoverFloating.refs.setFloating}
            className="display-popover-floating"
            style={displayPopoverFloating.floatingStyles}
            aria-label={t('mainPanel.displaySettings', 'Display settings')}
            {...displayPopoverInteractions.getFloatingProps()}
          >
            <DisplaySettingsPopover source="conversation" readingTargets={readingTargets} />
          </div>
        </FloatingPortal>
      )}
    </>
  );
};

export default PanelToolbar;
