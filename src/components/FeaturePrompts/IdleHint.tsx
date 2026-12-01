// src/components/FeaturePrompts/IdleHint.tsx
//
// The idle screen's hint (spec 2026-12-01; desktop): one slim row in the footer's flow, above the status line, while
// the launch's slot is the hint's and no session runs. It is gone during a session and back at the next idle moment,
// until it is used or dismissed, and it never covers the conversation: the list above gives up the row's height.
//
// ② live notes, before a meeting: its button follows the sign-in. Sign In while Kizuna AI's notes wait for one;
// otherwise Turn on live notes, which puts the once-only explanation in the row's place, and only its Turn on turns
// them on.
//
// ⑥ the mobile beta, when a platform newly opens (hosted service only): How to join opens the join dialog; either
// button stores the open set, so the same set is announced once.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NotebookText, Smartphone, X, type LucideIcon } from 'lucide-react';
import { appTrack } from '../../app/appTrack';
import { setNotesSwitch } from '../../lib/notes/notesSwitches';
import type { LiveNotesAccess } from '../../lib/prompts/access';
import { showing, type PromptFacts, type ProactivePrompt } from '../../lib/prompts/coordinator';
import type { MobilePlatform } from '../../lib/prompts/mobileBeta';
import type { PromptName } from '../../lib/prompts/names';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { useSetAuthOverlay } from '../../stores/settingsStore';
import { isElectron } from '../../utils/environment';
import { NotesConsent } from '../History/NotesConsent';
import { platformsText } from './platformsText';
import './IdleHint.scss';

/** What the hint draws now, with what it needs: one prompt at most, the launch's slot being one. */
type Shown =
  | { prompt: Extract<PromptName, 'live_notes_idle'>; access: Exclude<LiveNotesAccess, 'none'> }
  | { prompt: Extract<PromptName, 'mobile_beta_hint'>; platforms: readonly MobilePlatform[] };

function shownNow(slot: ProactivePrompt | null, facts: PromptFacts | null): Shown | null {
  if (facts === null) return null;
  // `showing` already wants live notes someone can use or sign in for; the access test narrows it.
  const { access } = facts.liveNotes;
  if (showing('live_notes_idle', slot, facts) && access !== 'none') return { prompt: 'live_notes_idle', access };
  if (showing('mobile_beta_hint', slot, facts)) return { prompt: 'mobile_beta_hint', platforms: facts.platforms };
  return null;
}

interface HintRowProps {
  prompt: Shown['prompt'];
  icon: LucideIcon;
  text: string;
  /** The one button: it works for the user who sees it. */
  action: { label: string; run(): void };
  /** Ends the prompt for good: the store's action for it. */
  onDismiss(): void;
}

/** The row: its icon and words, the one action, and × to end it. */
function HintRow({ prompt, icon: Icon, text, action, onDismiss }: HintRowProps) {
  const { t } = useTranslation();
  const dismiss = t('common.dismiss', 'Dismiss');
  return (
    <div className="prompt-hint" role="region" aria-label={text}>
      <Icon size={14} aria-hidden="true" />
      <span className="prompt-hint__text">{text}</span>
      <button type="button" className="prompt-hint__action" onClick={action.run}>{action.label}</button>
      <button
        type="button"
        className="prompt-hint__dismiss"
        aria-label={dismiss}
        title={dismiss}
        onClick={() => { onDismiss(); appTrack('prompt_dismissed', { prompt }); }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** ②: drawn again when the access changes, so an explanation opened for usable notes never outlives them. */
function LiveNotesHint({ access }: { access: Exclude<LiveNotesAccess, 'none'> }) {
  const { t } = useTranslation();
  const setAuthOverlay = useSetAuthOverlay();
  const dismissLiveNotesIdle = useFeaturePrompts((s) => s.dismissLiveNotesIdle);
  const [explaining, setExplaining] = useState(false);

  if (explaining) {
    return (
      <div className="prompt-hint prompt-hint--consent">
        <NotesConsent
          which="live"
          onCancel={() => setExplaining(false)}
          onConfirm={() => {
            setExplaining(false);
            void setNotesSwitch('live', true, 'idle_prompt');
          }}
        />
      </div>
    );
  }

  const action = access === 'sign-in'
    ? {
      label: t('common.signIn', 'Sign In'),
      run: () => {
        appTrack('prompt_clicked', { prompt: 'live_notes_idle', action: 'sign_in' });
        setAuthOverlay('sign-in');
      },
    }
    : {
      label: t('prompts.liveNotesIdle.turnOn', 'Turn on live notes'),
      run: () => {
        appTrack('prompt_clicked', { prompt: 'live_notes_idle', action: 'turn_on' });
        setExplaining(true);
      },
    };
  return (
    <HintRow
      prompt="live_notes_idle"
      icon={NotebookText}
      text={t('prompts.liveNotesIdle.text', 'About to meet? Turn on live notes and the key points, decisions and to-dos are noted as you talk.')}
      action={action}
      onDismiss={dismissLiveNotesIdle}
    />
  );
}

/** ⑥: a platform of the mobile beta newly open (hosted service only); How to join stores the set and opens the dialog. */
function BetaHint({ platforms }: { platforms: readonly MobilePlatform[] }) {
  const { t } = useTranslation();
  const dismissBetaHint = useFeaturePrompts((s) => s.dismissBetaHint);
  const openBetaDialog = useFeaturePrompts((s) => s.openBetaDialog);
  return (
    <HintRow
      prompt="mobile_beta_hint"
      icon={Smartphone}
      text={t('prompts.betaHint', 'Sokuji for {{platforms}} is open for testing (Kizuna AI hosted service only).', { platforms: platformsText(t, platforms) })}
      action={{
        label: t('prompts.beta.howToJoin', 'How to join'),
        run: () => {
          appTrack('prompt_clicked', { prompt: 'mobile_beta_hint', action: 'how_to_join' });
          dismissBetaHint(platforms);
          openBetaDialog();
        },
      }}
      onDismiss={() => dismissBetaHint(platforms)}
    />
  );
}

const IdleHint: React.FC = () => {
  const facts = useFeaturePrompts((s) => s.facts);
  const slot = useFeaturePrompts((s) => s.slot);
  const markShown = useFeaturePrompts((s) => s.markShown);
  const shown = isElectron() ? shownNow(slot, facts) : null;
  const prompt = shown?.prompt ?? null;
  useEffect(() => { if (prompt !== null) markShown(prompt); }, [prompt, markShown]);
  if (shown === null) return null;
  if (shown.prompt === 'mobile_beta_hint') return <BetaHint platforms={shown.platforms} />;
  return <LiveNotesHint key={shown.access} access={shown.access} />;
};

export default IdleHint;
