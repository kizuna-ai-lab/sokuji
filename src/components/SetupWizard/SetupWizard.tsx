// src/components/SetupWizard/SetupWizard.tsx
//
// First-run setup (spec §1). Six steps over one draft; nothing is written until
// Finish. `variant="first-run"` fills the window in place of MainLayout;
// `variant="rerun"` is an overlay Help opens over the running app.
import React, { useEffect, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFloating, useDismiss, useRole, useInteractions, FloatingFocusManager } from '@floating-ui/react';
import { X } from 'lucide-react';
import { useAuth } from '../../lib/auth/hooks';
import { useAnalytics } from '../../lib/analytics';
import { useAuthOverlay } from '../../stores/settingsStore';
import { useProviderStore } from '../../stores/providerStore';
import { providerIdFromStored } from '../../lib/session/storedSettings';
import { useSetupRecord, SetupPersistError } from '../../stores/setupStore';
import { getScenario } from '../../lib/setup/scenarios';
import { buildTourCtx } from '../Tour/tourContext';
import { useTour } from '../Tour/TourProvider';
import { isElectron, isExtension, isLinux, isMacOS, isWindows } from '../../utils/environment';
import { initialDraft, draftFromRecord, setupReducer, canAdvance, LAST_STEP } from './setupDraft';
import type { SetupDraft } from './setupDraft';
import { useApplySetup } from './useApplySetup';
import { lineUpOf, offersRecord, pathOf, providerFits, rerunProvider } from './providerPaths';
import { useLineUpStore } from '../../stores/lineUpStore';
import { belongsTo, optionFor } from '../../lib/lineup/catalog';
import type { ProviderPath, ScenarioId } from '../../lib/setup/types';
import type { ProviderType } from '../../types/Provider';
import StepLanguage from './steps/StepLanguage';
import StepScenario from './steps/StepScenario';
import StepProviderPath from './steps/StepProviderPath';
import StepCredentials from './steps/StepCredentials';
import StepLanguagePair from './steps/StepLanguagePair';
import StepFinish from './steps/StepFinish';
import Button from '../Settings/shared/Button';
import './SetupWizard.scss';

const STEP_IDS = ['language', 'scenario', 'path', 'credentials', 'language-pair', 'finish'] as const;

interface SetupWizardProps {
  variant: 'first-run' | 'rerun';
  onClose?: () => void;
}

/** The line-up Finish writes for a provider, as the completion event reports it. */
function stagesOf(provider: string): { transcription: string; translation: string; speech: string } {
  const lineUp = lineUpOf(provider);
  return { transcription: lineUp.transcription ?? '', translation: lineUp.translation ?? '', speech: lineUp.speech ?? '' };
}

/**
 * The provider and path of the stored line-up; 'not-offered' when the wizard cannot offer it for the stored scenario
 * (no one provider's own line-up is it, the wizard has no card for it, or its card is greyed for that scenario); null when no
 * line-up is stored.
 */
function lineUpInUse(scenario: ScenarioId | null): { provider: string; providerPath: ProviderPath } | 'not-offered' | null {
  const { lineUp, stored } = useLineUpStore.getState();
  if (!stored || !lineUp) return null;
  const host = optionFor(lineUp, 'transcription')?.host ?? null;
  const provider = host !== null && belongsTo(lineUp, host) ? rerunProvider(host) : null;
  const providerPath = provider !== null ? pathOf(provider) : null;
  if (provider === null || !providerPath) return 'not-offered';
  if (scenario && !providerFits(provider as ProviderType, scenario)) return 'not-offered';
  return { provider, providerPath };
}

const SetupWizard: React.FC<SetupWizardProps> = ({ variant, onClose }) => {
  const { t } = useTranslation();
  const { isSignedIn } = useAuth();
  const { trackEvent } = useAnalytics();
  const record = useSetupRecord();
  const authOverlay = useAuthOverlay();
  const apply = useApplySetup();
  const { start: startTour } = useTour();

  const [draft, dispatch] = useReducer(setupReducer, undefined, (): SetupDraft => {
    if (variant !== 'rerun' || !record) return initialDraft();
    // A re-run starts from the line-up in use (Plan 6, ruling 3): a stored line-up the wizard can offer chooses the
    // provider and its path; one it cannot offer starts the wizard from its default; none at all leaves the record.
    const inUse = lineUpInUse(record.scenario as ScenarioId | null);
    if (inUse === 'not-offered') return initialDraft();
    const from = inUse ? { ...record, ...inUse } : { ...record, provider: rerunProvider(record.provider) };
    if (!offersRecord(from)) return initialDraft();
    // A saved key counts as validated when the provider's last readiness answer was ready.
    const id = providerIdFromStored(from.provider);
    const ready = id !== null && useProviderStore.getState().readiness[id]?.state === 'ready';
    return draftFromRecord(from, { credentialsAlreadyValid: ready });
  });
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  // trackEvent is a fresh closure every render (useAnalytics is not memoized),
  // so it cannot sit in an effect's dependency array without refiring on every
  // keystroke that re-renders the frame (e.g. typing a credential). Read the
  // latest one through a ref instead, keeping the step-tracking effect's own
  // deps down to the one thing that should actually retrigger it: the step.
  const trackRef = useRef(trackEvent);
  useEffect(() => { trackRef.current = trackEvent; });

  const lastStepRef = useRef(-1);
  useEffect(() => {
    if (lastStepRef.current === -1) {
      trackRef.current('setup_started', { variant });
    }
    if (draft.step !== lastStepRef.current) {
      trackRef.current('setup_step_viewed', { step: draft.step, step_id: STEP_IDS[draft.step] });
    }
    lastStepRef.current = draft.step;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.step]);

  const advance = canAdvance(draft, { isSignedIn });

  // Same rule as StepFinish's pending line: on the managed path the draft's
  // "Skip for now" flag is stale the moment the user signs in from the overlay.
  const credentialsPending = draft.providerPath === 'managed' ? !isSignedIn : draft.credentialsPending;

  const finish = async () => {
    setFinishing(true);
    setFinishError(null);
    try {
      await apply(draft);
      // Hand off to the tour before the wizard unmounts. The ctx is seeded from
      // the draft, not the stores: only the draft knows whether the user
      // actually supplied a key or pressed "Skip for now". The provider path is
      // not passed — buildTourCtx derives it from the provider, which on this
      // path is the one the draft just wrote.
      if (variant === 'first-run') {
        const preset = getScenario(draft.scenario!);
        startTour(buildTourCtx({
          record: { scenario: draft.scenario },
          provider: draft.provider!,
          mode: preset.mode, textOnly: preset.textOnly, isSignedIn,
          apiKeyValid: draft.providerPath === 'own-key' ? !draft.credentialsPending : null,
          env: { isElectron: isElectron(), isExtension: isExtension(), isLinux: isLinux(), isMacOS: isMacOS(), isWindows: isWindows() },
        }));
      }
      trackEvent('setup_completed', {
        scenario: draft.scenario ?? '', provider_path: draft.providerPath ?? '', provider: draft.provider ?? '',
        source_language: draft.sourceLanguage ?? '', target_language: draft.targetLanguage ?? '',
        credentials_pending: credentialsPending,
        // The line-up Finish wrote (Plan 6): provider ids per stage, nothing typed.
        stages: stagesOf(draft.provider ?? ''),
      });
      onClose?.();
    } catch (err) {
      console.error('[SetupWizard] Finish failed:', err);
      // A failed write is the one failure with copy of its own; everything else
      // reaching here is a store/provider error whose message is the best
      // description available.
      setFinishError(
        err instanceof SetupPersistError
          ? t('setup.steps.finish.persistFailed', 'Could not save your setup. Please try again.')
          : err instanceof Error ? err.message : String(err),
      );
    } finally {
      setFinishing(false);
    }
  };

  const close = () => {
    // Finish is already writing settings and the record; abandoning halfway
    // would leave the app in a state neither the wizard nor the user chose.
    if (finishing) return;
    trackEvent('setup_abandoned', { step: draft.step });
    onClose?.();
  };

  // Only the rerun overlay is modal, and only it needs the machinery: it sits
  // over a running app, so Tab must not walk the app behind it and Escape has
  // to work before the user has tabbed in (a React onKeyDown on the card is
  // dead while focus is on <body>, which is where Help leaves it). Keeping
  // `open` false on first run also keeps useDismiss from turning a stray
  // Escape into a setup_abandoned event that closes nothing.
  const isModal = variant === 'rerun';
  const { refs, context } = useFloating({
    open: isModal,
    onOpenChange: (isOpen) => { if (!isOpen) close(); },
  });
  // AuthOverlay is a sibling of MainLayout in Home, not inside this component's
  // React tree and not in a shared FloatingTree — its own Escape handler is
  // document-level, same as this one. Without this guard, Escape aimed at the
  // sign-in form opened from step 3 also runs this wizard's close(), emitting
  // a spurious setup_abandoned and discarding the draft.
  const dismiss = useDismiss(context, { escapeKey: authOverlay === null, outsidePress: false });
  const role = useRole(context, { role: 'dialog' });
  const { getFloatingProps } = useInteractions([dismiss, role]);

  const card = (
    <div
      ref={refs.setFloating}
      className="setup-wizard__card"
      role="dialog"
      aria-modal={isModal}
      aria-labelledby="setup-wizard-title"
      tabIndex={-1}
      {...(isModal ? getFloatingProps() : {})}
    >
      <header className="setup-wizard__header">
        <h1 id="setup-wizard-title">{t('setup.title', 'Set up Sokuji')}</h1>
        <span className="setup-wizard__progress" aria-live="polite">
          {t('setup.stepOf', 'Step {{current}} of {{total}}', { current: draft.step + 1, total: LAST_STEP + 1 })}
        </span>
        {onClose && (
          <button type="button" className="setup-wizard__close" onClick={close} aria-label={t('setup.close', 'Close')}>
            <X size={16} />
          </button>
        )}
      </header>

      <main className="setup-wizard__body">
        {draft.step === 0 && <StepLanguage />}
        {draft.step === 1 && <StepScenario draft={draft} dispatch={dispatch} />}
        {draft.step === 2 && <StepProviderPath draft={draft} dispatch={dispatch} />}
        {draft.step === 3 && <StepCredentials draft={draft} dispatch={dispatch} />}
        {draft.step === 4 && <StepLanguagePair draft={draft} dispatch={dispatch} />}
        {draft.step === 5 && <StepFinish draft={draft} isSignedIn={isSignedIn} error={finishError} />}
      </main>

      <footer className="setup-wizard__footer">
        {draft.step > 0 && (
          <Button variant="secondary" onClick={() => dispatch({ type: 'back' })} disabled={finishing}>
            {t('setup.back', 'Back')}
          </Button>
        )}
        <span className="setup-wizard__spacer" />
        {draft.step < LAST_STEP ? (
          <Button variant="primary" onClick={() => dispatch({ type: 'next' })} disabled={!advance}>
            {t('setup.next', 'Next')}
          </Button>
        ) : (
          <Button variant="primary" onClick={finish} loading={finishing} disabled={finishing}>
            {t('setup.finish', 'Finish')}
          </Button>
        )}
      </footer>
    </div>
  );

  return (
    <div className={`setup-wizard setup-wizard--${variant}`}>
      {isModal
        ? (
          <FloatingFocusManager context={context} modal returnFocus initialFocus={refs.floating}>
            {card}
          </FloatingFocusManager>
        )
        : card}
    </div>
  );
};

export default SetupWizard;
