// src/components/SettingsPage/SessionAudioCategory.tsx
//
// "Session and audio" (owner, 2026-12-08): the translation mode once, the sentence, then the Line-up, Audio and Trial tabs.
// Only the active tab's panel is mounted.
import { useEffect, useRef, useState } from 'react';
import { useMode, useReadParticipantSources } from '../../stores/audioStore';
import { choiceShown } from '../FaceToFace/choiceShown';
import OtherSideChoice from '../FaceToFace/OtherSideChoice';
import { useFaceToFace } from '../MainPanel/useFaceToFace';
import { useNavigateToSettings, useSettingsNavigationTarget } from '../../stores/settingsStore';
import { TrialTab } from '../Trial/TrialTab';
import { useLeaveEndsTrial } from '../Trial/useTrial';
import { AudioModeSwitch } from './AudioModeSwitch';
import { AudioCategory } from './DeviceCategories';
import { LineUpCategory } from './LineUpCategory';
import { SessionFlow } from './SessionFlow';
import { SessionSentence } from './SessionSentence';
import { SessionTabs } from './SessionTabs';
import { targetToCategory, type SessionTab } from './categories';
import type { CategoryBodyProps } from './SettingsPage';

// Where the other person is, right under the mode it belongs to (owner, 2026-12-08); the Audio tab keeps its own, the
// same setting. Its own component so the stores it follows (devices, outlets, routing) re-render it, not the whole page.
function SessionOtherSide({ locked }: { locked: boolean }) {
  const mode = useMode();
  const f2f = useFaceToFace();
  return choiceShown(mode, f2f) ? <OtherSideChoice locked={locked} className="session-other-side" /> : null;
}

export function SessionAudioCategory({ locked, openedBy }: CategoryBodyProps) {
  // A try goes on behind another tab, and ends when this category is left.
  useLeaveEndsTrial();
  const navTarget = useSettingsNavigationTarget();
  const [tab, setTab] = useState<SessionTab>(() => targetToCategory(navTarget ?? openedBy ?? '').tab ?? 'lineup');
  // A target brings its own tab before the page looks for its element (150 ms later); one with no tab (the sentence)
  // leaves the user's pick where it is.
  useEffect(() => {
    if (!navTarget) return;
    const named = targetToCategory(navTarget).tab;
    if (named) setTab(named);
  }, [navTarget]);
  // The user's own pick ends a way in still under way, as the page's own category pick does: left set, the same target
  // sent again before its highlight ran out would change nothing, and its tab would not come back.
  const navigateToSettings = useNavigateToSettings();
  const pickTab = (next: SessionTab) => {
    setTab(next);
    if (navTarget) navigateToSettings(null);
  };

  // An application started after start-up is missing from the source picker, so the list is read again whenever the
  // Audio tab is shown: once per switch to it (a jump from the Line-up tab included), and once for a `participant-source`
  // jump that lands while it is already shown. Not on every render.
  const readParticipantSources = useReadParticipantSources();
  const last = useRef<{ tab: SessionTab | null; target: string | null }>({ tab: null, target: null });
  useEffect(() => {
    const before = last.current;
    last.current = { tab, target: navTarget };
    if (tab !== 'audio') return;
    if (before.tab !== 'audio' || (navTarget === 'participant-source' && before.target !== navTarget)) void readParticipantSources();
  }, [tab, navTarget, readParticipantSources]);

  return (
    <>
      <AudioModeSwitch locked={locked} />
      <SessionOtherSide locked={locked} />
      <SessionSentence locked={locked} />
      {/* Where the sound goes: it belongs to both tabs, so it sits above them. */}
      <SessionFlow locked={locked} />
      <SessionTabs tab={tab} onTab={pickTab} />
      <div role="tabpanel" id="session-panel" aria-labelledby={`session-tab-${tab}`}>
        {tab === 'lineup' && <LineUpCategory locked={locked} />}
        {tab === 'audio' && <AudioCategory locked={locked} />}
        {tab === 'trial' && <TrialTab />}
      </div>
    </>
  );
}
