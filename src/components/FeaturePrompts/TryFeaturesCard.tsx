// src/components/FeaturePrompts/TryFeaturesCard.tsx
//
// ① Try these features (spec 2026-12-01; desktop): a dialog in the VB-CABLE introduction's manner, once per feature
// batch after an upgrade, on the idle screen, or reopened from Settings → General. One block per feature the user can
// use (`cardItems`), each with its one action, which works for the user who sees it: Set up live notes (or Sign In),
// Import a file (or What import needs). Live notes turn on only through the once-only explanation, shown in their
// block. Any action, Got it, × or the backdrop closes it, and so does a session starting: closed is seen. Under another
// dialog that opened by itself (the update dialog, the VB-CABLE introduction) it hides and waits, still open.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileAudio, NotebookText, Smartphone, type LucideIcon } from 'lucide-react';
import { appTrack } from '../../app/appTrack';
import { useRunPhase, useSessionLocked } from '../../app/useRun';
import { notesServiceOf } from '../../lib/notes/notesService';
import { setNotesSwitch } from '../../lib/notes/notesSwitches';
import { cardItems, type CardItem, type PromptFacts } from '../../lib/prompts/coordinator';
import type { MobilePlatform } from '../../lib/prompts/mobileBeta';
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
import { platformsText } from './platformsText';
import './TryFeaturesCard.scss';

/** The release notes of a version: where "See all updates" leads. */
export const releaseNotesUrl = (version: string) => `https://github.com/kizuna-ai-lab/sokuji/releases/tag/v${version}`;

/** What an item's button does with the card: counts the press, and closes it (storing its batch). */
interface CardActions {
  /** The button was pressed: counted at once, whatever follows. */
  track(action: PromptAction): void;
  close(): void;
}

/** A press that ends the card at once: counted, then closed. */
const pressed = (card: CardActions, action: PromptAction) => {
  card.track(action);
  card.close();
};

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
function LiveNotesBlock({ action, card }: { action: Extract<CardItem, { kind: 'live-notes' }>['action']; card: CardActions }) {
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
          pressed(card, 'sign_in');
        }} />
      </Block>
    );
  }

  const setUp = () => {
    // The press is the click, on every path: a press then Cancel (or Got it) still counts.
    card.track('live_notes');
    const { liveNotes, liveNotesExplained } = useSettingsStore.getState();
    // Already on (reopened from Settings): nothing to flip.
    if (liveNotes) return card.close();
    // Explained before: the explanation is not asked twice.
    if (liveNotesExplained) {
      void setNotesSwitch('live', true, 'try_features');
      return card.close();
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
              card.close();
            }}
          />
        )
        : <Action label={t('prompts.card.setUpLiveNotes', 'Set up live notes')} run={setUp} />}
    </Block>
  );
}

/** Importing a recording: through History for a user who can, else what import needs, in the line-up. */
function ImportBlock({ importAccess, card }: { importAccess: PromptFacts['importAccess']; card: CardActions }) {
  const { t } = useTranslation();
  const text = t('prompts.card.import', 'Import a recording. Turn a recording or video you already have into text, then write notes.');
  if (importAccess.ready) {
    return (
      <Block icon={FileAudio} text={text}>
        <Action label={t('history.file.import', 'Import a file')} run={() => {
          useLayoutStore.getState().openHistory('try_features', { importFile: true });
          pressed(card, 'import');
        }} />
      </Block>
    );
  }
  return (
    <Block icon={FileAudio} text={text} line={fileBlockWords(t, importAccess.missing)}>
      <Action label={t('prompts.importNeeds', 'What import needs')} run={() => {
        useSettingsStore.getState().navigateToSettings('lineup-transcription');
        pressed(card, 'import_needs');
      }} />
    </Block>
  );
}

/** The mobile beta: where it is open, hosted service only; How to join closes the card and opens the join dialog. */
function BetaBlock({ platforms, card }: { platforms: readonly MobilePlatform[]; card: CardActions }) {
  const { t } = useTranslation();
  const openBetaDialog = useFeaturePrompts((s) => s.openBetaDialog);
  return (
    <Block
      icon={Smartphone}
      text={t('prompts.card.beta', 'Sokuji on your phone (beta). Open on {{platforms}}. Kizuna AI hosted service only.', { platforms: platformsText(t, platforms) })}
    >
      <Action label={t('prompts.beta.howToJoin', 'How to join')} run={() => {
        card.track('mobile_beta');
        // Closing stores the platforms this row listed, so the idle hint does not announce them again.
        card.close();
        openBetaDialog();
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
  const busy = useSessionLocked();
  // Open, and drawn only at idle (never one frame into a session, which the effect below then closes it for) and not
  // under another dialog that opened by itself meanwhile, or while a latency trial's try has the app: hidden there,
  // still open, and back when it goes.
  const drawn = isElectron() && card !== null && facts !== null && !busy && !facts.covered;

  // Never during a session: a session started by any route closes an open card at once, counted as closed.
  useEffect(() => {
    if (card !== null && phase !== 'idle') closeCard();
  }, [card, phase, closeCard]);
  useEffect(() => {
    if (drawn) markShown('try_features');
  }, [drawn, markShown]);

  if (!drawn) return null;
  const actions: CardActions = {
    track: (action) => appTrack('prompt_clicked', { prompt: 'try_features', action }),
    close: closeCard,
  };
  const dismiss = () => {
    closeCard();
    appTrack('prompt_dismissed', { prompt: 'try_features' });
  };
  const block = (item: CardItem) => {
    switch (item.kind) {
      // Drawn again when its action changes, so an explanation opened for usable notes never outlives them.
      case 'live-notes': return <LiveNotesBlock key={`live-notes-${item.action}`} action={item.action} card={actions} />;
      case 'import': return <ImportBlock key="import" importAccess={facts.importAccess} card={actions} />;
      case 'beta': return <BetaBlock key="beta" platforms={item.platforms} card={actions} />;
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
