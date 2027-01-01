/**
 * MainPanel on the app session, since plan 1e-3b-2's switch (built by plan
 * 1e-3b-1): the conversation from the root's view and karaoke, the run's
 * controls, the toolbar with the export menu, the footers over the run's
 * state.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Captions, MessageSquare } from 'lucide-react';
import { appTrack } from '../../app/appTrack';
import { getAppSession, type AppSession, type LoadedAudio } from '../../app/session';
import { useRunState, useSessionLocked } from '../../app/useRun';
import { isDevelopment } from '../../config/analytics';
import { useAnalytics } from '../../lib/analytics';
import type { LegName } from '../../lib/conversation/types';
import { describeCause, reportError, reportWarning } from '../../lib/diagnostics/report';
import { useStageUnit } from '../../lib/plan/fromStores';
import { usePresetStore } from '../../lib/presets/store';
import { BALANCE_BELOW_FLOOR, NO_MICROPHONE } from '../../lib/session/shape';
import { ORG_BALANCE_HELD, ORG_INSUFFICIENT_BALANCE } from '../../lib/session/orgNotice';
import { BILLING_ORG_PATH, BILLING_PATH, openSitePage } from '../../lib/auth/openSitePage';
import { refreshSession } from '../../lib/auth/refreshSession';
import type { RunEnd, RunState } from '../../lib/session/types';
import { displayItems, lineRows, shownWhenTranscribing, type DisplayItem, type NoticeEntry } from '../../lib/view/filter';
import { focusItems, focusShownWhenTranscribing, type FocusItem } from '../../lib/view/focus';
import { transcribedOnly } from '../../lib/session/conversationSet';
import { actionLabel, signedInTarget, type NoticeActionSpec } from '../../lib/view/noticeActions';
import { currentAuth } from '../../app/currentAuth';
import { isPanelNoteId, noticeActionSpec, panelNoteEntries, panelNoteOf } from '../../lib/view/panelNotes';
import {
  useIsMicMuted,
  useMode,
  useParticipantSources,
  useSelectedParticipantSource,
  useSetMode,
  useBothPopoverSeen,
  useSetBothPopoverSeen,
  type AudioMode,
} from '../../stores/audioStore';
import { useCleanupAudioSystemListeners, useInitAudioSystemListeners } from '../../stores/audioSystemStore';
import { useConversationDisplayShowReadings, useConversationDisplayStore, useConversationColours } from '../../stores/conversationDisplayStore';
import { usePanelNotes, usePanelNotesStore, type PanelNote } from '../../stores/panelNotesStore';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useOpenHistory } from '../../stores/layoutStore';
import {
  useKeepReplayAudio,
  useNavigateToSettings,
  useSetAuthOverlay,
  useSubtitleModeActive,
} from '../../stores/settingsStore';
import { useSetSubtitleEntryHint } from '../../stores/subtitleStore';
import { useNewItemHighlightEnabled } from '../../stores/newItemHighlightStore';
import { useCleanupUpdateListeners, useInitUpdateListeners } from '../../stores/updateStore';
import { getEnvironment, isElectron, isExtension } from '../../utils/environment';
import { useReadingTargets } from '../../lib/reading/useReadingTargets';
import { ConversationList, type NoticeAction } from '../Conversation/ConversationList';
import { FocusList } from '../Focus/FocusList';
import { focusColours } from '../Focus/focusColours';
import { useSideModes } from '../Display/useSideModes';
import { useFocusView } from '../../stores/focusViewStore';
import { SystemRow } from '../Conversation/SystemRow';
import { useConversationExporter } from '../Conversation/useConversationExporter';
import { useReadable } from '../Conversation/useReadable';
import { useVisibleEntries } from '../Conversation/useVisibleEntries';
import { echoSource, useEchoNotice } from '../EchoNotice/useEchoNotice';
import WarningModal from '../Settings/shared/WarningModal';
import { openTtsSlot } from '../providers/openTtsSlot';
import { Banners } from '../Banner/useBanners';
import IdleHint from '../FeaturePrompts/IdleHint';
import UpdateDialog from '../UpdateDialog/UpdateDialog';
import ModeDevicePopover from './ModeDevicePopover';
import { PanelFooter } from './panel/PanelFooter';
import { PresetFooterButton } from './panel/PresetFooterButton';
import { earsLegend, useFaceToFace, voicedEars } from './useFaceToFace';
import PanelToolbar from './panel/PanelToolbar';
import { replayBlocked } from './panel/replayGate';
import { useSessionClock } from './panel/sessionClock';
import TypedText from './panel/TypedText';
import SpeechReviewBar, { reviewControls } from './SpeechReviewBar';
import SpeechReviewHint from './SpeechReviewHint';
import { useHidden } from './useHidden';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import { usePermissionWarning } from './panel/usePermissionWarning';
import { usePushToTalk } from './panel/usePushToTalk';
import { useScreenContext } from './panel/useScreenContext';
import { InputWaveforms, OutputWaveform } from './panel/Waveforms';
import { SourcePicker } from '../ScreenContext/SourcePicker';
import { StatusLine } from './StatusLine';
import { useStatusLine } from './useStatusLine';
import { toneOf } from '../../lib/view/tone';
import { useLiveNotesShows } from '../../lib/notes/live/livePanel';
import './MainPanel.scss';

/** The status-line codes that say the balance keeps Start from starting (counted as `start_blocked`). */
const BALANCE_BLOCKS: ReadonlySet<string> = new Set([BALANCE_BELOW_FLOOR, 'insufficient_balance', ORG_INSUFFICIENT_BALANCE, ORG_BALANCE_HELD]);

/**
 * The page's playback and capture, once loaded (as the preview's own effect
 * did). A failed load is asked for again on each phase change until one
 * lands: a start retries the load itself (`session.audio()`), and the panel
 * picks up what it loaded.
 */
function useLoadedAudio(session: AppSession, phase: RunState['phase']): LoadedAudio | null {
  const [audio, setAudio] = useState<LoadedAudio | null>(null);
  const loaded = audio !== null;
  useEffect(() => {
    if (loaded) return;
    let live = true;
    session.audio().then(
      (next) => { if (live) setAudio(next); },
      (error: unknown) => reportError('MainPanel', `The playback did not load: ${describeCause(error)}`, { cause: error, dedupeKey: 'panel:audio' }),
    );
    return () => { live = false; };
  }, [session, phase, loaded]);
  return audio;
}

/**
 * The development test tone (1e-3 ruling 16): a press plays it, a second
 * press stops it — a playing tone ends (`stopPreview`), and one still
 * decoding never plays (its press's signal aborts). Development builds only.
 */
function useTestTone(audio: LoadedAudio | null): { playing: boolean; toggle(): void } | undefined {
  const [playing, setPlaying] = useState(false);
  // The press in flight; a second press aborts it.
  const press = useRef<AbortController | null>(null);
  const toggle = useCallback(() => {
    if (!audio) return;
    const current = press.current;
    if (current) {
      current.abort();
      press.current = null;
      audio.playback.stopPreview();
      setPlaying(false);
      return;
    }
    const mine = new AbortController();
    press.current = mine;
    setPlaying(true);
    audio.testTone(mine.signal)
      .catch((error: unknown) => reportError('MainPanel', `The test tone did not play: ${describeCause(error)}`, { cause: error }))
      .finally(() => {
        if (press.current !== mine) return;
        press.current = null;
        setPlaying(false);
      });
  }, [audio]);
  return isDevelopment() ? { playing, toggle } : undefined;
}

/** Today's update and audio-system listener inits (pre-switch MainPanel.tsx:1111-1125), verbatim. */
function useUpdateAndAudioSystemListeners(): void {
  // Initialize auto-update listeners
  const initUpdateListeners = useInitUpdateListeners();
  const cleanupUpdateListeners = useCleanupUpdateListeners();
  useEffect(() => {
    initUpdateListeners();
    return () => cleanupUpdateListeners();
  }, [initUpdateListeners, cleanupUpdateListeners]);

  // Initialize virtual audio device status listeners (e.g. missing pactl on Linux)
  const initAudioSystemListeners = useInitAudioSystemListeners();
  const cleanupAudioSystemListeners = useCleanupAudioSystemListeners();
  useEffect(() => {
    initAudioSystemListeners();
    return () => cleanupAudioSystemListeners();
  }, [initAudioSystemListeners, cleanupAudioSystemListeners]);
}

export interface MainPanelProps {
  /** The live notes, drawn in the conversation's area beside the conversation (owner, 2026-11-18). */
  liveNotes?: ReactNode;
}

export default function MainPanel({ liveNotes }: MainPanelProps) {
  const { t } = useTranslation();
  // The notes alone in the area hide the conversation, kept as it was (livePanel.ts); only where there are notes to show.
  const areaShows = useLiveNotesShows();
  const { trackEvent } = useAnalytics();
  const session = getAppSession();
  const { runner } = session;
  const run = useRunState();
  // A try of the latency trial locks the settings as a run does; what this panel shows stays the session's.
  const locked = useSessionLocked();
  const viewState = useReadable(session.view);
  const { lit, replaying } = useReadable(session.karaoke);
  const subtitle = useReadable(session.subtitle);
  const exporter = useConversationExporter(viewState);
  const audio = useLoadedAudio(session, run.phase);

  // A run that only transcribed left no translations: a leg set to translations shows the original. It is the run
  // on screen that says so, not the Translate switch now, so a past run keeps its text (owner, 2026-12-08).
  const transcribesOnly = transcribedOnly(viewState.info);
  // In a mixed run (spec 2026-12-12 per-side Translate), each side by its own fact.
  const speakerTranscribedOnly = transcribedOnly(viewState.info, 'speaker');
  const participantTranscribedOnly = transcribedOnly(viewState.info, 'participant');
  // Each view's own modes: the Focus view keeps its own, Detailed and Compact share the main window's.
  const sideModes = useSideModes('conversation');
  const speakerMode = shownWhenTranscribing(sideModes.mine, speakerTranscribedOnly);
  const participantMode = shownWhenTranscribing(sideModes.theirs, participantTranscribedOnly);
  const keepReplayAudio = useKeepReplayAudio();
  const navigateToSettings = useNavigateToSettings();
  const setAuthOverlay = useSetAuthOverlay();
  const openHistory = useOpenHistory();
  const notes = usePanelNotes();
  const subtitleModeActive = useSubtitleModeActive();
  const mode = useMode();
  const setMode = useSetMode();
  const bothPopoverSeen = useBothPopoverSeen();
  const setBothPopoverSeen = useSetBothPopoverSeen();
  const micMuted = useIsMicMuted();
  const participantSources = useParticipantSources();
  const participantSource = useSelectedParticipantSource();
  // The unit that transcribes, once the plan is ready: whether typed text reaches it.
  const transcription = useStageUnit('transcription');
  // Face-to-face and whether each leg is voiced, from one source: the replay gate, the strip and the tags.
  const f2f = useFaceToFace();
  const ears = earsLegend(f2f);
  const display = useConversationDisplayStore();
  const focusView = useFocusView('conversation');
  const inFocus = display.view === 'focus';
  // The user's colours where set, the scheme's otherwise (spec 2026-10-22 §3).
  const colours = useConversationColours();
  const showReadings = useConversationDisplayShowReadings();
  const newItemHighlightEnabled = useNewItemHighlightEnabled();
  const readingTargets = useReadingTargets();

  // The conversation, then the panel notes after it (spec 2026-10-05 §5), through the display filter,
  // reusing unchanged lines (ruling 14).
  // A transient notice or note leaves the panel once its time is up; the export keeps the notices.
  const entries = useMemo(() => (notes.length === 0 ? viewState.entries : [...viewState.entries, ...panelNoteEntries(notes)]), [viewState.entries, notes]);
  const shown = useVisibleEntries(entries);
  const takeover = subtitleModeActive && isExtension();
  const previous = useRef<readonly DisplayItem[]>([]);
  const previousFocus = useRef<readonly FocusItem[]>([]);
  // Only the view on screen is built: the Focus view groups by exchange, the others flatten into rows.
  const drawn = useMemo(() => {
    if (inFocus) return previous.current;
    const next = displayItems(shown, { speaker: speakerMode, participant: participantMode }, previous.current);
    previous.current = next;
    return next;
  }, [inFocus, shown, speakerMode, participantMode]);
  const focusDrawn = useMemo(() => {
    if (!inFocus) return previousFocus.current;
    const next = focusItems(shown, {
      speaker: focusShownWhenTranscribing(speakerMode, speakerTranscribedOnly),
      participant: focusShownWhenTranscribing(participantMode, participantTranscribedOnly),
    }, previousFocus.current);
    previousFocus.current = next;
    return next;
  }, [inFocus, shown, speakerMode, participantMode, speakerTranscribedOnly, participantTranscribedOnly]);
  // The oldest sentence waiting for Send has its buttons in its row, when that row is on screen: a side filter, the
  // notes alone in the area, the subtitle takeover or a side panel over the narrow layout can leave it out, and the bar
  // has them then.
  const areaRef = useRef<HTMLDivElement>(null);
  const areaHidden = useHidden(areaRef);
  const oldestReview = useSpeechReviewStore((s) => s.items[0]?.id);
  const reviewInRow = useMemo(() => {
    if (oldestReview === undefined || takeover || areaHidden || (Boolean(liveNotes) && !areaShows.conversation)) return false;
    return inFocus
      ? focusDrawn.some((item) => item.kind === 'exchange' && item.lines.some((l) => l.side === 'translation' && l.rows.some((r) => r.segmentId === oldestReview)))
      : drawn.some((item) => item.kind === 'row' && lineRows(item).some((r) => r.segmentId === oldestReview));
  }, [oldestReview, takeover, areaHidden, liveNotes, areaShows.conversation, inFocus, focusDrawn, drawn]);
  // Clear dismisses the status line's last-end entry too. The end stays on the runner, which the
  // subtitle surfaces read, so the panel keeps the end it cleared, by
  // reference: a later end is another object and draws again.
  const [dismissedEnd, setDismissedEnd] = useState<RunEnd | null>(null);
  const segments = useMemo(() => new Map(viewState.legs.flatMap((leg) => leg.segments.map((s) => [s.id, s] as const))), [viewState.legs]);
  // A replay slot only on a leg that is voiced, by the run's own rule (`speakFor`,
  // the same the ear tags read): mine under Translation the other side hears, the
  // other person's under its provider's flag, then face-to-face (ruling P7) or the
  // switch and a source that will not recapture it (ruling 7, completed).
  const speakerVoiced = f2f.speaks.speaker;
  const participantVoiced = f2f.speaks.participant;
  const replayLegs = useMemo(
    () => new Set<LegName>(keepReplayAudio ? [...(speakerVoiced ? ['speaker' as const] : []), ...(participantVoiced ? ['participant' as const] : [])] : []),
    [keepReplayAudio, speakerVoiced, participantVoiced],
  );
  const participantNoticeCodes = useMemo(
    () => viewState.legs.find((leg) => leg.leg === 'participant')?.notices.flatMap((n) => (n.code ? [n.code] : [])) ?? [],
    [viewState.legs],
  );
  const blocked = replayBlocked({ run, platform: getEnvironment(), participantSourceId: participantSource?.deviceId, participantNoticeCodes, faceToFace: f2f.active })
    ? t('mainPanel.replayBlockedWholeSystem', "Replay is off while Other's audio captures all system sound: it would be translated again.")
    : null;

  const permission = usePermissionWarning(run, viewState.legs);
  const openWarning = permission.open;
  // One table of actions (spec 2026-10-05 §6); the panel owns the handlers.
  // `trackEvent` is a new function on every render: read through a ref, so that the callbacks below keep their identity
  // (ConversationList's per-notice cache keys off `noticeAction`).
  const trackRef = useRef(trackEvent);
  useEffect(() => { trackRef.current = trackEvent; });
  const runNoticeAction = useCallback((spec: NoticeActionSpec, from: 'status_line' | 'notice') => {
    switch (spec.kind) {
      case 'settings': navigateToSettings(spec.target); return;
      case 'top-up':
        // Straight to the billing page, signed in (the owner's call, 2026-11-23): it used to open the account
        // popover, where Top up had to be clicked a second time.
        trackRef.current('top_up_clicked', { source: from });
        // An organization's owner lands on the organization's wallet.
        openSitePage(spec.subject === 'organization' ? BILLING_ORG_PATH : BILLING_PATH, {
          signedIn: currentAuth()?.signedIn === true,
          onSessionExpired: () => {
            trackRef.current('session_expired_detected', { source: 'one_time_token' });
            // As the popover does: the session is re-checked, so nothing goes on claiming to be signed in.
            refreshSession();
            setAuthOverlay('sign-in', 'session_expired');
          },
        }).catch((e: unknown) => reportWarning('MainPanel', 'Could not open the billing page.', { cause: e }));
        return;
      case 'sign-in': {
        // Signed out: the sign-in itself. Signed in and still refused: the account row of the provider it is about.
        const row = signedInTarget(spec, currentAuth()?.signedIn === true);
        if (row) navigateToSettings(row);
        else setAuthOverlay('sign-in');
        return;
      }
      case 'system-settings': openWarning(spec.pane === 'screen-recording' ? 'screen-recording-denied' : 'audio-capture-denied'); return;
      case 'show-in-folder': if (isElectron()) void window.electron.invoke('open-directory', spec.dir); return;
      case 'engine-slot': openTtsSlot(spec.leg); return;
      case 'windows-settings': if (isElectron()) void window.electron.invoke('open-windows-settings', spec.page); return;
      case 'open-history':
        // The saved row's only action: History at its record, and the row ends (spec 2026-12-01 ③).
        appTrack('prompt_clicked', { prompt: 'saved_to_history', action: 'open_record' });
        openHistory('saved_row', { recordId: spec.recordId });
        // The row goes as with its ×: the prompt's note for this record, not other notes that open History.
        for (const note of usePanelNotesStore.getState().notes) {
          if (note.prompt === 'saved_to_history' && note.action?.kind === 'open-history' && note.action.recordId === spec.recordId) {
            usePanelNotesStore.getState().remove(note.id);
          }
        }
        useFeaturePrompts.getState().endSavedRow();
        return;
      default: { const _exhaustive: never = spec; return _exhaustive; }
    }
  }, [navigateToSettings, setAuthOverlay, openWarning, openHistory]);
  // A prompt's row taken away by its ×: the prompt ends with it.
  const dismissPromptNote = useCallback((noteId: string, prompt: NonNullable<PanelNote['prompt']>) => {
    usePanelNotesStore.getState().remove(noteId);
    useFeaturePrompts.getState().endSavedRow();
    appTrack('prompt_dismissed', { prompt });
  }, []);
  // The store actions and `open` are stable for the panel's life; `t` and the notes are not — a
  // language bundle arriving swaps `t` (`i18n`'s `bindI18nStore: 'added'`), and a note added or
  // cleared swaps `notes`. ConversationList's per-notice cache keys off this callback's identity,
  // so either change invalidates and rebuilds it rather than serving stale text (ruling 14).
  // Between rebuilds the cache is never pruned: one entry per notice drawn — a page's worth. An id
  // always names the same action: a leg's notice ids are unique per run, a note's per page.
  // A panel note carries its own action; an L1 notice's follows its code. A prompt's note also has its ×.
  const noticeAction = useCallback((notice: NoticeEntry): NoticeAction | null => {
    const spec = noticeActionSpec(notice, notes);
    if (!spec) return null;
    const { key, fallback } = actionLabel(spec);
    const action: NoticeAction = { label: t(key, fallback), run: () => runNoticeAction(spec, 'notice') };
    const note = panelNoteOf(notice, notes);
    if (note?.prompt) {
      const { id, prompt } = note;
      action.dismiss = { label: t('common.dismiss', 'Dismiss'), run: () => dismissPromptNote(id, prompt) };
    }
    return action;
  }, [t, notes, runNoticeAction, dismissPromptNote]);

  // The start gate both surfaces read (the subtitle session), in words.
  const idle = subtitle.idle;
  const missingDevice = idle.kind === 'unready' && idle.code === NO_MICROPHONE ? 'speaker' as const : null;
  // A preset being switched to: Start is off until its settings are all applied (`session.start` waits too).
  const presetBusy = usePresetStore((s) => s.busy);
  const presetCount = usePresetStore((s) => s.presets.length);

  const speakerLive = run.phase === 'running' && run.legs.speaker === 'live';
  const ptt = usePushToTalk({ enabled: speakerLive && subtitle.holdToTalk, press: runner.press, release: runner.release });
  const duration = useSessionClock(run);
  // The stored settings are the run's: they are locked while it is live.
  const canSendText = speakerLive && transcription !== null && transcription.capabilities.textInput;

  // Mode picker: the active segment toggles its device popover; another segment switches the mode while nothing runs.
  const [popover, setPopover] = useState<HTMLElement | null>(null);
  const onModeSegment = useCallback((target: AudioMode, el: HTMLElement) => {
    if (target === mode) {
      // Opening Both's popover by hand is seeing it: a later switch back does not open it again.
      if (target === 'both' && f2f.offered && !popover) setBothPopoverSeen(true);
      setPopover((open) => (open ? null : el));
      return;
    }
    if (!locked) setMode(target);
    // The first pick of Both opens its popover once, so face-to-face is not left to be found.
    if (!locked && target === 'both' && f2f.offered && !bothPopoverSeen) {
      setBothPopoverSeen(true);
      setPopover(el);
      return;
    }
    setPopover(null);
  }, [mode, popover, locked, setMode, f2f.offered, bothPopoverSeen, setBothPopoverSeen]);

  const { notice: echo, dismiss: dismissEcho } = useEchoNotice(
    useMemo(() => (audio ? echoSource(audio.capture.echo) : null), [audio]),
    (state) => {
      reportWarning('MainPanel', `Echo detected: ${state.cause} (lag ${Math.round(state.lagMs)}ms, rho ${state.rho.toFixed(2)}, level ${Math.round(state.probeDb)} dBFS, echo ${Math.round(state.echoDb)} dBFS)`, { dedupeKey: 'echo' });
      trackEvent('echo_detected', {
        cause: state.cause,
        lag_ms: Math.round(state.lagMs),
        probe_db: Math.round(state.probeDb),
        echo_db: Math.round(state.echoDb),
      });
    },
  );
  const setEntryHint = useSetSubtitleEntryHint();
  const status = useStatusLine({ run, idle, canStart: subtitle.canStart, dismissedEnd, echo });
  const onStatusAction = useCallback((spec: NoticeActionSpec) => runNoticeAction(spec, 'status_line'), [runNoticeAction]);
  // The Start button is disabled while the balance blocks it, so no click says the user wanted to start: the line
  // that tells them why is counted instead, once each time it begins.
  const blockedBy = status?.words.kind === 'notice' && BALANCE_BLOCKS.has(status.words.code) ? status.words.code : null;
  const blockedKey = blockedBy ? status?.key : undefined;
  // Keyed on the line, not the code: the line going away and coming back is counted again.
  const countedBlock = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (countedBlock.current === blockedKey) return;
    countedBlock.current = blockedKey;
    if (blockedBy) trackRef.current('start_blocked', { reason: blockedBy });
  }, [blockedKey, blockedBy]);
  const onDismissStatus = useCallback((what: 'echo' | 'subtitle-entry') => {
    if (what === 'echo') dismissEcho(); else setEntryHint(null);
  }, [dismissEcho, setEntryHint]);
  const testTone = useTestTone(audio);   // dev only: { playing, toggle } | undefined
  useUpdateAndAudioSystemListeners();    // today's two listener inits, pre-switch MainPanel.tsx:1111-1125
  // The source picker the session asks before a run, and the chip while one holds a source (spec 2026-10-22).
  const screenContext = useScreenContext(session);

  // What the list draws counts (`shown`: the conversation and the notes after the transient rule, before a side filter, which can hide rows the user brings back), so an expired note never leaves Clear on over an empty list; a failed start's line counts too: after one it is all there is, and Clear takes it away.
  const hasConversation = shown.length > 0 || (status?.key.startsWith('last-end:') ?? false);
  // The extension overlay draws L1 only: while it runs, the notes show under the panel's placeholder (Ruling 8).
  const overlayNotes = useMemo(
    () => (takeover ? shown.filter((e): e is NoticeEntry => e.kind === 'notice' && isPanelNoteId(e.id)) : []),
    [takeover, shown],
  );
  const onClear = useCallback(() => {
    runner.clear();
    usePanelNotesStore.getState().clear();
    const now = runner.state.getState();
    if (now.phase === 'idle' && now.lastEnd) setDismissedEnd(now.lastEnd);
  }, [runner]);
  // Out of render (review Minor 8): the first call wires an AnalyserNode into the graph.
  const outputMeter = useMemo(() => audio?.playback.meter('virtual') ?? null, [audio]);
  const footer = (site: 'basic' | 'advanced') => (
    <PanelFooter
      site={site} run={run} mode={mode} missingDevice={missingDevice}
      locked={locked} canStart={subtitle.canStart && !presetBusy}
      holdToTalk={speakerLive && subtitle.holdToTalk} held={ptt.held} micMuted={micMuted}
      pair={subtitle.pair} duration={duration} faceToFace={f2f.active} faceToFaceOffered={f2f.offered} ears={ears}
      // Ruling 11: `session.start` is the one start every surface calls — never a start while the gate is shut, the button is off then; this also holds for a click that beat its render (as the takeover's Start).
      onStart={() => void session.start('button')}
      onStop={() => void runner.stop('button')}
      onPress={ptt.press} onRelease={ptt.release}
      onModeSegment={onModeSegment} onLanguages={() => navigateToSettings('languages')}
      testTone={site === 'advanced' ? testTone : undefined}
      waveforms={site === 'advanced' ? { input: <InputWaveforms active={run.phase !== 'idle'} mode={mode} levels={audio?.capture.levels ?? null} />, output: <OutputWaveform active={run.phase !== 'idle'} meter={outputMeter} /> } : undefined}
      // The name only in the advanced layout of the desktop app: the side panel is as narrow as the basic footer.
      screenContext={screenContext.chip && { ...screenContext.chip, iconOnly: site === 'basic' || isExtension() }}
      preparing={screenContext.preparing}
      preset={presetCount >= 2 ? <PresetFooterButton locked={locked} /> : null}
    />
  );

  const emptyState = <><MessageSquare size={32} /><p>{t('simplePanel.startToBegin', 'Click Start to begin real-time translation')}</p></>;

  return (
    <div className="main-panel-wrapper" style={{ '--conversation-bg-color': colours.bgColor, '--conversation-source-color': colours.sourceTextColor, '--conversation-translation-color': colours.translationTextColor } as CSSProperties}>
      <Banners />
      <UpdateDialog />
      <div className="main-panel">
        {(!takeover || run.phase !== 'idle' || hasConversation) && (
          <PanelToolbar
            legs={subtitle.legs} exporter={exporter} hasConversation={hasConversation} onClear={onClear}
            transcribesOnly={transcribesOnly}
            transcribedOnlySides={viewState.info?.transcribedOnlySides}
          />
        )}
        {/* The conversation and the live notes share the area between the toolbar and the footer (owner, 2026-11-18): side
            by side, or either alone, from the toolbar's switch. */}
        <div className="conversation-area" ref={areaRef}>
          <div className="conversation-column" hidden={Boolean(liveNotes) && !areaShows.conversation}>
            {takeover ? (
              <div className="conversation-display" data-tone={toneOf(colours.bgColor)}>
                <div className="empty-state">
                  <Captions size={32} /><p>{t('mainPanel.subtitleTakeover', 'Translations are showing in the subtitle overlay')}</p>
                  {overlayNotes.length > 0 && (
                    <div className="conversation-list">
                      {overlayNotes.map((note) => <SystemRow key={note.id} notice={note} action={noticeAction(note)} />)}
                    </div>
                  )}
                </div>
              </div>
            ) : inFocus ? (
              <FocusList
                tone={toneOf(colours.bgColor)}
                readings={showReadings ? readingTargets : undefined}
                items={focusDrawn} lit={lit}
                settings={focusView}
                // Unset, the big line follows the scheme the background reads as, as an unset translation colour does.
                bigColor={focusColours('conversation', focusView, colours.bgColor).big}
                noticeAction={noticeAction}
                review={reviewControls}
                empty={emptyState}
              />
            ) : (
              <ConversationList
                // The conversation keeps the user's colours in both app themes, and a colour never set follows the scheme; its palette follows them (spec §3).
                tone={toneOf(colours.bgColor)}
                readings={showReadings ? readingTargets : undefined}
                items={drawn} lit={lit} replaying={replaying} replayLegs={replayLegs}
                canReplay={(id) => { const s = segments.get(id); return !!s?.final && s.speech.some((e) => e.pcm.length > 0); }}
                onReplay={(leg, ids) => {
                  if (!audio) return;
                  // The replay that is playing: its button stops it (today's toggle, pre-switch MainPanel.tsx:3543-3551).
                  if (replaying !== null && ids.includes(replaying)) { audio.playback.stopReplay(); return; }
                  // A joined line plays the sentences that are done; one still being said is not yet replayable.
                  const line = ids.map((id) => segments.get(id)).filter((s): s is NonNullable<typeof s> => s?.final === true);
                  if (line.length > 0) audio.playback.replay(leg, line);
                }}
                replayBlocked={blocked} noticeAction={noticeAction}
                ears={voicedEars(f2f)}
                compact={display.compactMode} fontSize={display.fontSize}
                newItemHighlightEnabled={newItemHighlightEnabled}
                review={reviewControls}
                empty={emptyState}
              />
            )}
          </div>
          {liveNotes}
        </div>
        {canSendText && <TypedText onSend={(text) => runner.sendText(text)} />}
        {reviewInRow ? <SpeechReviewHint /> : <SpeechReviewBar />}
        {/* The idle screen's one-line hint (desktop): in the footer's flow, above the status line, never over the list. */}
        <IdleHint />
        {status && <StatusLine entry={status} onAction={onStatusAction} onDismiss={onDismissStatus} />}
        {/* One settings page, no Quick or Advanced layout: everyone gets the full footer (settings page plan, ruling 4). */}
        {footer('advanced')}
      </div>
      <WarningModal
        isOpen={permission.warning !== null}
        onClose={permission.close}
        type={permission.warning}
        note={permission.warning === 'screen-recording-denied' && participantSources.length > 1
          ? t('audioPanel.screenRecordingHasAlternative', 'You can avoid this permission entirely: pick a specific application as the participant source instead. Applications only appear in that list while they are playing audio.')
          : null}
      />
      {popover && <ModeDevicePopover mode={mode} open anchorEl={popover} onClose={() => setPopover(null)} locked={locked} />}
      <SourcePicker {...screenContext.picker} />
    </div>
  );
}
