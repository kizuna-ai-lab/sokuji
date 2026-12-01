// src/components/History/NotesConsent.tsx
//
// The once-only explanation before a notes switch is first turned on (ruling 37): what is sent where, for the notes
// service the line-up chose, then Cancel or Turn on. The one step every way of turning notes on goes through: the
// switches in "History and notes", the feature card and the idle hint. It turns nothing on itself: `onConfirm` does.
import { useTranslation } from 'react-i18next';
import { notesServiceOf } from '../../lib/notes/notesService';
import { useLineUpStore } from '../../stores/lineUpStore';
import { notesExplanation } from './notesExplain';
import '../SettingsPage/SettingsPage.scss';

export interface NotesConsentProps {
  /** The switch asked for: the notes after the session, or the live notes during it. */
  which: 'after' | 'live';
  onCancel(): void;
  onConfirm(): void;
}

export function NotesConsent({ which, onCancel, onConfirm }: NotesConsentProps) {
  const { t } = useTranslation();
  // Always a service (owner, 2026-11-17: no "None" in the line-up).
  const service = useLineUpStore((s) => notesServiceOf(s.lineUp));
  const title = which === 'live'
    ? t('history.liveExplainTitle', 'Before live notes are written')
    : t('history.notesExplainTitle', 'Before notes are written');
  return (
    <div className="history-category__explain" role="group" aria-label={title}>
      <strong>{title}</strong>
      <p>{notesExplanation(t, service, which)}</p>
      <div className="history-category__explain-actions">
        <button type="button" className="model-row__btn" onClick={onCancel}>{t('history.cancel', 'Cancel')}</button>
        <button type="button" className="model-row__btn model-row__btn--primary" onClick={onConfirm}>{t('history.notesTurnOn', 'Turn on')}</button>
      </div>
    </div>
  );
}

export default NotesConsent;
