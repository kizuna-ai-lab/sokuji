// src/components/SettingsPage/OptimizeSpeech.tsx
//
// "Optimize translation before speaking", in the line-up's Translation card (owner, 2026-12-28): it changes the
// translation, before any speech is made from it. It runs only while my translated speech is reviewed, so with Review
// before speaking off it is greyed, says so and leads there. The text model that polishes need not be the service that
// translates, so it is on the card itself and not among that service's options.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Info, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { prepareSpeechOptimize } from '../../app/loadStores';
import { usePlan } from '../../lib/plan/fromStores';
import { sendsInClear } from '../../lib/textModel/address';
import { DEFAULT_OPTIMIZE_INSTRUCTION } from '../../lib/textModel/optimize';
import { optimizeModelIdsVersion, optimizeTargetFromStore, subscribeOptimizeModelIds } from '../../lib/textModel/optimizeTarget';
import { providerNameKey } from '../../providers/nameKey';
import { presentProviders } from '../../providers/registry';
import { useProviderStore } from '../../stores/providerStore';
import useSettingsStore, { useNavigateToSettings, useOptimizeSpeech, useOptimizeSpeechPrompt, useSetOptimizeSpeech, useSetOptimizeSpeechPrompt } from '../../stores/settingsStore';
import SettingRow from '../Settings/shared/SettingRow';
import '../Settings/sections/LocalSettingsControls.scss';
import { useSessionSwitches } from './sessionSwitches';

const SIGNED_OUT_AUTH = { signedIn: false, getToken: async () => null };

/** How long the optimization prompt waits after the last keystroke before its one storage write. */
export const OPTIMIZE_PROMPT_DEBOUNCE_MS = 600;

export function OptimizeSpeech({ locked }: { locked: boolean }) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const { switches } = useSessionSwitches(locked);
  const optimizeSpeech = useOptimizeSpeech();
  const setOptimizeSpeech = useSetOptimizeSpeech();
  const optimizePrompt = useOptimizeSpeechPrompt();
  const setOptimizePrompt = useSetOptimizeSpeechPrompt();
  // Local draft with debounced persistence: typing never writes chrome.storage.sync per keystroke. `unsavedPrompt`
  // stays true from the first local edit until a save settles with the store holding that value, so a failed save's
  // store rollback never replaces the draft and blur/unmount retries it. Only an in-flight save suppresses store
  // sync, never a historical value set: once settled, external preset changes update the draft normally.
  const [promptDraft, setPromptDraft] = useState(optimizePrompt);
  const promptRef = useRef(promptDraft);
  const promptTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsavedPrompt = useRef(false);
  const promptSaveToken = useRef<object | null>(null);
  const clearPromptTimer = () => {
    if (promptTimer.current !== null) { clearTimeout(promptTimer.current); promptTimer.current = null; }
  };
  const savePrompt = (raw: string) => {
    clearPromptTimer();
    const value = raw.trim() ? raw : DEFAULT_OPTIMIZE_INSTRUCTION;
    // Keep a blank draft visible while the user is still editing; blur normalizes what the textarea displays.
    const token = {};
    promptSaveToken.current = token;
    void setOptimizePrompt(value).then(() => {
      if (promptSaveToken.current !== token) return; // a newer local save owns the draft now
      promptSaveToken.current = null;
      const current = promptRef.current;
      unsavedPrompt.current = useSettingsStore.getState().optimizeSpeechPrompt !== value || (current.trim() ? current : DEFAULT_OPTIMIZE_INSTRUCTION) !== value;
    });
  };
  const savePromptRef = useRef(savePrompt);
  savePromptRef.current = savePrompt;
  useEffect(() => {
    if (unsavedPrompt.current || promptSaveToken.current !== null || promptTimer.current !== null) return;
    if (promptRef.current === optimizePrompt || (promptRef.current.trim() === '' && optimizePrompt === DEFAULT_OPTIMIZE_INSTRUCTION)) return;
    promptRef.current = optimizePrompt;
    setPromptDraft(optimizePrompt);
  }, [optimizePrompt]);
  useEffect(() => () => {
    clearPromptTimer();
    if (unsavedPrompt.current) {
      void setOptimizePrompt(promptRef.current.trim() ? promptRef.current : DEFAULT_OPTIMIZE_INSTRUCTION);
    }
  }, [setOptimizePrompt]);
  const providerEntries = useProviderStore((s) => s.entries);
  const providerModels = useProviderStore((s) => s.models);
  // Text-model entries load lazily; with optimize on, read their saved keys and models before a run starts.
  useEffect(() => {
    if (!optimizeSpeech) return;
    for (const p of presentProviders()) {
      if ((p.id === 'openai_text' || p.id === 'gemini_text' || p.id === 'openai_compatible') && !useProviderStore.getState().entries[p.id]) {
        void useProviderStore.getState().load(p);
      }
    }
  }, [optimizeSpeech]);
  // Same translation-provider priority as `readShapeFromStores` at Start, so the named recipient is the one a run
  // will actually send translations, terms and background to (and recomputed when the plan/line-up changes).
  const planState = usePlan();
  const optimizePreferredIds = useMemo(
    () => planState.state === 'ready' ? planState.plan.units.filter((u) => u.stages.includes('translation')).map((u) => u.provider.id) : [],
    [planState],
  );
  // Recompute whenever `prepareSpeechOptimize` caches fetched model lists (e.g. Automatic resolving after fetch),
  // so the disclosed recipient uses the exact same resolution path and data as Start's `optimizeTargetFromStore`.
  const modelIdsVersion = useSyncExternalStore(subscribeOptimizeModelIds, optimizeModelIdsVersion, optimizeModelIdsVersion);
  const optimizeReviewOn = switches.reviewSpeech.on && !switches.reviewSpeech.dim;
  useEffect(() => {
    if (!optimizeSpeech || !optimizeReviewOn) return;
    // Superseded preparation (credentials/provider change or unmount) is aborted so a stale key's list never overwrites a newer one.
    const controller = new AbortController();
    void prepareSpeechOptimize(SIGNED_OUT_AUTH, undefined, controller.signal);
    return () => { controller.abort(); };
  }, [optimizeSpeech, optimizeReviewOn, providerEntries]);
  const optimizeTarget = useMemo(
    () => optimizeTargetFromStore(SIGNED_OUT_AUTH, providerEntries, providerModels, optimizePreferredIds),
    [providerEntries, providerModels, optimizePreferredIds, modelIdsVersion],
  );
  const optimizeProviderLabel = optimizeTarget?.providerId
    ? t(providerNameKey(optimizeTarget.providerId), optimizeTarget.providerId)
    : optimizeTarget?.service;
  const optimizeRecipient = optimizeTarget
    ? optimizeTarget.baseUrl ? `${optimizeProviderLabel} (${optimizeTarget.baseUrl})` : optimizeProviderLabel
    : '';
  // One service translating and speaking over one connection gives no translation to polish first: a run skips it there.
  const oneService = planState.state === 'ready' && planState.plan.byStage.speech !== undefined
    && planState.plan.byStage.speech === planState.plan.byStage.translation;
  const review = switches.reviewSpeech;
  const optimizeDimReason = oneService
    ? t('simpleConfig.optimizeSpeechOneService', 'This service translates and speaks in one step, so its translation cannot be optimized before it is spoken. Choose separate services for translation and speech. Your setting is kept.')
    : optimizeReviewOn ? undefined
      // Review itself may be unavailable (nothing of mine is spoken): its own reason, not "turn it on".
      : review.dim && review.row.greyed ? review.row.greyed
        : t('simpleConfig.optimizeSpeechNeedsReview', 'Turn on Review before speaking to optimize translations before they are spoken. Your setting is kept.');
  const optimizeReasonId = useId();
  const lockedByRun = t('audioPanel.rowLockedByRun', 'Fixed for this session; stop it to change.');

  return (
    <div className="lineup-optimize">
      <SettingRow
        id="speech-optimize-section"
        layout="inline"
        label={t('simpleConfig.optimizeSpeech', 'Optimize translation before speaking')}
        tooltip={t('simpleConfig.optimizeSpeechAid', 'Use your text model to make my translated speech natural and fix obvious word errors before speaking. Needs Review before speaking.')}
        greyed={optimizeDimReason}
        switch={{
          checked: optimizeSpeech,
          onChange: () => { void setOptimizeSpeech(!optimizeSpeech); },
          disabled: locked || optimizeDimReason !== undefined,
          title: locked ? lockedByRun : undefined,
          describedBy: optimizeDimReason ? optimizeReasonId : undefined,
        }}
      />
      {optimizeDimReason && (
        <p className="setting-description setting-row__reason" id={optimizeReasonId}>
          <Info size={14} aria-hidden="true" />
          <span>
            {optimizeDimReason}
            {!oneService && (
              <> <button type="button" className="lineup-optimize__link" onClick={() => navigateToSettings('speech-review')}>{t('simpleConfig.reviewSpeech', 'Review before speaking')}</button></>
            )}
          </span>
        </p>
      )}
      {optimizeSpeech && !optimizeDimReason && (
        <SettingRow
          id="speech-optimize-prompt-section"
          layout="stacked"
          label={t('simpleConfig.optimizeSpeechPrompt', 'Optimization instructions')}
          tooltip={t('simpleConfig.optimizeSpeechPromptAid', 'How the text model should polish each translation. Leave blank to use the default instruction.')}
            footer={(
            <>
              <button
                type="button"
                className="vad-settings__restore vad-settings__restore--below"
                disabled={locked || promptDraft === DEFAULT_OPTIMIZE_INSTRUCTION}
                onClick={() => { promptRef.current = DEFAULT_OPTIMIZE_INSTRUCTION; setPromptDraft(DEFAULT_OPTIMIZE_INSTRUCTION); unsavedPrompt.current = true; savePrompt(DEFAULT_OPTIMIZE_INSTRUCTION); }}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t('simpleConfig.optimizeSpeechResetPrompt', 'Restore default')}</span>
              </button>
              {optimizeTarget ? (
                <p className="setting-description">
                  {t('simpleConfig.optimizeSpeechRecipient', 'What was heard and its translation (plus your terms and background, if set) are sent to {{provider}} ({{model}}) to polish each sentence before you choose Send.', { provider: optimizeRecipient, model: optimizeTarget.model })}
                </p>
              ) : (
                <p className="setting-description">{t('simpleConfig.optimizeSpeechNeedsTextModel', 'Choose or enter a text model in Accounts and keys (OpenAI, Gemini, or a compatible service) to optimize translations.')}</p>
              )}
              {optimizeTarget?.baseUrl && sendsInClear(optimizeTarget.baseUrl) && (
                <div className="validation-message caution">{t('simpleConfig.optimizeSpeechInClear', 'This address uses http://, which is not encrypted: your conversation is sent as plain text. Use it only on a network you trust.')}</div>
              )}
            </>
          )}
        >
          <textarea
            className="system-instructions"
            aria-label={t('simpleConfig.optimizeSpeechPrompt', 'Optimization instructions')}
            rows={4}
            value={promptDraft}
            onChange={(e) => {
              const value = e.target.value;
              promptRef.current = value;
              unsavedPrompt.current = true;
              setPromptDraft(value);
              clearPromptTimer();
              promptTimer.current = setTimeout(() => {
                promptTimer.current = null;
                savePromptRef.current(promptRef.current);
              }, OPTIMIZE_PROMPT_DEBOUNCE_MS);
            }}
            onBlur={() => {
              const value = promptRef.current.trim() ? promptRef.current : DEFAULT_OPTIMIZE_INSTRUCTION;
              if (promptRef.current !== value) { promptRef.current = value; setPromptDraft(value); }
              if (unsavedPrompt.current || useSettingsStore.getState().optimizeSpeechPrompt !== value) savePrompt(value);
            }}
            disabled={locked}
          />
        </SettingRow>
      )}
    </div>
  );
}
