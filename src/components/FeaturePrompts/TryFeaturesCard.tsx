// src/components/FeaturePrompts/TryFeaturesCard.tsx
//
// ① Try these features (spec 2026-12-01; desktop): a dialog in the VB-CABLE introduction's manner, once per feature
// batch after an upgrade, on the idle screen, or reopened from Settings → General. One block per feature the user can
// use (`cardItems`), each with its one action, which works for the user who sees it: Set up live notes (or Sign In),
// Import a file (or What import needs). Live notes turn on only through the once-only explanation, shown in their
// block. Any action, Got it, × or the backdrop closes it, and so does a session starting: closed is seen.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileAudio, NotebookText, type LucideIcon } from 'lucide-react';
import { appTrack } from '../../app/appTrack';
import { useRunPhase } from '../../app/useRun';
import { notesServiceOf } from '../../lib/notes/notesService';
import { setNotesSwitch } from '../../lib/notes/notesSwitches';
import { cardItems, type CardItem, type PromptFacts } from '../../lib/prompts/coordinator';
import type { PromptAction } from '../../lib/prompts/names';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import useSettingsStore from '../../stores/settingsStore';
import { isElectron } from '../../utils/environment';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { fileBlockWords } from '../History/FileJobs';
import { NotesConsent } from '../History/NotesConsent';
import { notesServiceLine } from '../History/notesExplain';
import Modal from '../Modal/Modal';
import './TryFeaturesCard.scss';

/** The release notes of a version: where "See all updates" leads. */
export const releaseNotesUrl = (version: string) => `https://github.com/kizuna-ai-lab/sokuji/releases/tag/v${version}`;

/** An item's action taken: the card closes (stores its batch), counted with what was done. */
type Done = (action: PromptAction) => void;

interface BlockProps {
  icon: LucideIcon;
  text: string;
  /** A second line: who writes live notes, or what import needs. */
  line?: string;
  children: React.ReactNode;
}

/** One feature: its icon, its words, and its action (or, for live notes, the explanation in the action's place). */
function Block({ icon: Icon, text, line, children }: BlockProps) {
  return (
    <li className="try-features__item">
      <Icon size={16} aria-hidden="true" className="try-features__icon" />
      <div className="try-features__content">
        <p>{text}</p>
        {line && <p className="try-features__line">{line}</p>}
        {children}
      </div>
    </li>
  );
}

/** The one button of a block. */
function Action({ label, run }: { label: string; run(): void }) {
  return (
    <div className="try-features__actions">
      <button type="button" className="try-features__btn" onClick={run}>{label}</button>
    </div>
  );
}

/** Live notes: Set up live notes for usable notes, Sign In while Kizuna AI's wait for one. */
function LiveNotesBlock({ action, done }: { action: Extract<CardItem, { kind: 'live-notes' }>['action']; done: Done }) {
  const { t } = useTranslation();
  const service = useLineUpStore((s) => notesServiceOf(s.lineUp));
  const [explaining, setExplaining] = useState(false);
  const text = t('prompts.card.liveNotes', "Live notes. While you meet, the right side notes the key points, decisions and to-dos; they're saved to History afterwards.");
  const line = notesServiceLine(t, service) || undefined;

  if (action === 'sign-in') {
    return (
      <Block icon={NotebookText} text={text} line={line}>
        <Action label={t('common.signIn', 'Sign In')} run={() => {
          useSettingsStore.getState().setAuthOverlay('sign-in');
          done('sign_in');
        }} />
      </Block>
    );
  }

  const setUp = () => {
    const { liveNotes, liveNotesExplained } = useSettingsStore.getState();
    // Already on (reopened from Settings): nothing to flip.
    if (liveNotes) return done('live_notes');
    // Explained before: the explanation is not asked twice.
    if (liveNotesExplained) {
      void setNotesSwitch('live', true, 'try_features');
      return done('live_notes');
    }
    setExplaining(true);
  };
  return (
    <Block icon={NotebookText} text={text} line={line}>
      {explaining
        ? (
          <NotesConsent
            which="live"
            onCancel={() => setExplaining(false)}
            onConfirm={() => {
              void setNotesSwitch('live', true, 'try_features');
              done('live_notes');
            }}
          />
        )
        : <Action label={t('prompts.card.setUpLiveNotes', 'Set up live notes')} run={setUp} />}
    </Block>
  );
}

/** Importing a recording: through History for a user who can, else what import needs, in the line-up. */
function ImportBlock({ importAccess, done }: { importAccess: PromptFacts['importAccess']; done: Done }) {
  const { t } = useTranslation();
  const text = t('prompts.card.import', 'Import a recording. Turn a recording or video you already have into text, then write notes.');
  if (importAccess.ready) {
    return (
      <Block icon={FileAudio} text={text}>
        <Action label={t('history.file.import', 'Import a file')} run={() => {
          useLayoutStore.getState().openHistory('try_features', { importFile: true });
          done('import');
        }} />
      </Block>
    );
  }
  return (
    <Block icon={FileAudio} text={text} line={fileBlockWords(t, importAccess.missing)}>
      <Action label={t('prompts.importNeeds', 'What import needs')} run={() => {
        useSettingsStore.getState().navigateToSettings('lineup-transcription');
        done('import_needs');
      }} />
    </Block>
  );
}

const TryFeaturesCard: React.FC = () => {
  const { t } = useTranslation();
  const card = useFeaturePrompts((s) => s.card);
  const facts = useFeaturePrompts((s) => s.facts);
  const version = useFeaturePrompts((s) => s.version);
  const closeCard = useFeaturePrompts((s) => s.closeCard);
  const markShown = useFeaturePrompts((s) => s.markShown);
  const phase = useRunPhase();
  const open = isElectron() && card !== null && facts !== null;

  // Never during a session: a session started by any route closes an open card at once, counted as closed.
  useEffect(() => {
    if (card !== null && phase !== 'idle') closeCard();
  }, [card, phase, closeCard]);
  useEffect(() => {
    if (open) markShown('try_features');
  }, [open, markShown]);

  if (!open) return null;
  const done: Done = (action) => {
    closeCard();
    appTrack('prompt_clicked', { prompt: 'try_features', action });
  };
  const dismiss = () => {
    closeCard();
    appTrack('prompt_dismissed', { prompt: 'try_features' });
  };
  const block = (item: CardItem) => {
    switch (item.kind) {
      // Drawn again when its action changes, so an explanation opened for usable notes never outlives them.
      case 'live-notes': return <LiveNotesBlock key={`live-notes-${item.action}`} action={item.action} done={done} />;
      case 'import': return <ImportBlock key="import" importAccess={facts.importAccess} done={done} />;
      // The mobile beta's row comes with its join dialog.
      case 'beta': return null;
    }
  };

  return (
    <Modal isOpen onClose={dismiss} title={t('prompts.card.title', 'Try these features')}>
      <div className="try-features">
        <p className="try-features__subtitle">
          {t('prompts.card.subtitle', 'Reopen any time in Settings → General · Sokuji {{version}}', { version })}
        </p>
        <ul className="try-features__items">{cardItems(facts, card === 'reopened').map(block)}</ul>
        <div className="try-features__footer">
          <button type="button" className="try-features__btn try-features__btn--quiet" onClick={() => {
            openExternalUrl(releaseNotesUrl(version));
            appTrack('prompt_clicked', { prompt: 'try_features', action: 'see_all' });
          }}>
            {t('prompts.card.seeAll', 'See all updates')}<ExternalLink size={12} aria-hidden="true" />
          </button>
          <button type="button" className="try-features__btn try-features__btn--primary" onClick={dismiss}>
            {t('history.gotIt', 'Got it')}
          </button>
        </div>
      </div>
    </Modal>
  );
};

export default TryFeaturesCard;
