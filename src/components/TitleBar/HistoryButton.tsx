// The title bar's way into History: the desktop only, where sessions are kept. Until History is first opened it may
// wear a dot, when that is the launch's one proactive prompt (spec 2026-12-01 ④); the dot's reason is the button's name.
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { History } from 'lucide-react';
import { isElectron } from '../../utils/environment';
import { appTrack } from '../../app/appTrack';
import { showing } from '../../lib/prompts/coordinator';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useHistoryOpen, useOpenHistory, useSetHistoryOpen } from '../../stores/layoutStore';

const HistoryButton: React.FC = () => {
  const { t } = useTranslation();
  const open = useHistoryOpen();
  const setOpen = useSetHistoryOpen();
  const openHistory = useOpenHistory();
  const facts = useFeaturePrompts((s) => s.facts);
  const slot = useFeaturePrompts((s) => s.slot);
  const markShown = useFeaturePrompts((s) => s.markShown);
  const desktop = isElectron();
  const dot = desktop && facts !== null && showing('history_dot', slot, facts);
  useEffect(() => { if (dot) markShown('history_dot'); }, [dot, markShown]);
  if (!desktop) return null;
  const label = t('history.title', 'History');
  const name = dot ? t('prompts.historyDot', 'History — open it to write notes or import a recording') : label;
  return (
    <button
      type="button"
      className={`title-bar__action title-bar__history ${open ? 'is-active' : ''}`}
      onClick={() => {
        if (dot) appTrack('prompt_clicked', { prompt: 'history_dot', action: 'open_history' });
        if (open) setOpen(false); else openHistory('title_bar');
      }}
      title={name}
      aria-label={name}
    >
      <History size={14} />
      <span className="title-bar__action-label">{label}</span>
      {dot && <span className="history-button__dot" aria-hidden="true" />}
    </button>
  );
};

export default HistoryButton;
