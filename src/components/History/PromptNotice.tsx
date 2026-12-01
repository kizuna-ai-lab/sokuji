// src/components/History/PromptNotice.tsx
//
// A prompt in History's notice frame (spec 2026-12-01 ④ the list's tip, ⑦ the record page's hint): its line, an action
// or none, and × to end it. Counted as shown the first time it is drawn in a launch; its × as a dismissal.
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { appTrack } from '../../app/appTrack';
import type { PromptName } from '../../lib/prompts/names';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';

export interface PromptNoticeProps {
  prompt: Extract<PromptName, 'history_tip' | 'record_hint'>;
  text: string;
  action?: { label: string; run(): void };
  /** Ends the prompt for good: the store's action for it. */
  onDismiss(): void;
  className?: string;
}

export const PromptNotice: React.FC<PromptNoticeProps> = ({ prompt, text, action, onDismiss, className }) => {
  const { t } = useTranslation();
  const markShown = useFeaturePrompts((s) => s.markShown);
  useEffect(() => { markShown(prompt); }, [markShown, prompt]);
  const dismiss = t('common.dismiss', 'Dismiss');
  return (
    <div className={`history-notice${className ? ` ${className}` : ''}`} role="status">
      <p>{text}</p>
      {action && (
        <button type="button" className="history-button" onClick={action.run}>{action.label}</button>
      )}
      <button
        type="button"
        className="history-button history-button--quiet history-button--icon"
        aria-label={dismiss}
        title={dismiss}
        onClick={() => { onDismiss(); appTrack('prompt_dismissed', { prompt }); }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
};
