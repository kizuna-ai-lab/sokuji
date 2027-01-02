// src/components/SettingsPage/OptimizeSpeech.tsx
//
// Polishing a translation, on the line-up between Translation and Speech (owner, 2026-12-28): the step after
// translation, so captions, records and speech all have the polished words. No session needs it, so it is not drawn
// as a stage while off: one line that adds it. Added, it is a card with a service, model and instructions of its own;
// removed, those are kept. Review before speaking has nothing to do with it, and it never holds back Start: whatever
// it lacks, the translation is used as it is.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight, CircleHelp, Info, Plus, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { prepareSpeechOptimize } from '../../app/loadStores';
import { usePlan } from '../../lib/plan/fromStores';
import { usePresetStore } from '../../lib/presets/store';
import { onThisComputer, sendsInClear } from '../../lib/textModel/address';
import { DEFAULT_OPTIMIZE_INSTRUCTION } from '../../lib/textModel/optimize';
import { KIZUNA_INSTRUCTION_CHARS, KIZUNA_POLISH } from '../../lib/textModel/kizunaPolish';
import { optimizeBlockedBy } from '../../lib/textModel/optimizeScope';
import { listedModelsVersion, subscribeListedModels } from '../../lib/textModel/listedModels';
import { optimizeTargetFromStore, TEXT_MODEL_IDS } from '../../lib/textModel/optimizeTarget';
import type { TextModelSettings } from '../../lib/textModel/unit';
import { providerNameKey } from '../../providers/nameKey';
import { presentProviders } from '../../providers/registry';
import { useProviderStore } from '../../stores/providerStore';
import useSettingsStore, { useNavigateToSettings, useOptimizeSpeechPrompt, useOptimizeSpeechProvider, useSetOptimizeSpeechPrompt, useSetOptimizeSpeechProvider } from '../../stores/settingsStore';
import { supportsBaseSelect } from '../../utils/supportsBaseSelect';
import { KizunaOpenAIIcon } from '../Icons/ProviderIcons';
import { ProviderOption } from '../providers/ProviderOption';
import { TextModelSettingsView } from '../providers/TextModelSettings';
import { useAuthContext } from '../providers/useAuthContext';
import Tooltip from '../Tooltip/Tooltip';
import { TrialLink } from '../Trial/TrialLink';
import '../Settings/sections/LocalSettingsControls.scss';
import { providerTarget } from './accountRows';
import { credentialsMissing } from './listedFor';
import { useSessionSwitches } from './sessionSwitches';
import { useLockWords } from '../Settings/shared/useLockWords';

const SIGNED_OUT_AUTH = { signedIn: false, getToken: async () => null };

/** How long the optimization prompt waits after the last keystroke before its one storage write. */
export const OPTIMIZE_PROMPT_DEBOUNCE_MS = 600;

export function OptimizeSpeech({ locked }: { locked: boolean }) {
  const { t } = useTranslation();
  const navigateToSettings = useNavigateToSettings();
  const auth = useAuthContext();
  const { switches } = useSessionSwitches(locked);
  const providerId = useOptimizeSpeechProvider();
  const setProviderId = useSetOptimizeSpeechProvider();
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
  // A draft whose save failed belongs to the preset it was typed in: a switch to another drops it, so that it is not
  // saved into that one. Only a switch (`busy`) restores settings; making or deleting a preset keeps them, and the draft.
  useEffect(() => usePresetStore.subscribe((now, before) => {
    if (!now.busy || now.current === before.current) return;
    clearPromptTimer();
    promptSaveToken.current = null;
    unsavedPrompt.current = false;
    promptRef.current = useSettingsStore.getState().optimizeSpeechPrompt;
    setPromptDraft(promptRef.current);
  }), []);
  useEffect(() => () => {
    clearPromptTimer();
    if (unsavedPrompt.current) {
      void setOptimizePrompt(promptRef.current.trim() ? promptRef.current : DEFAULT_OPTIMIZE_INSTRUCTION);
    }
  }, [setOptimizePrompt]);
  const providerEntries = useProviderStore((s) => s.entries);
  // The one rule a start and its preparation follow too: a translation they never optimize has its switch greyed.
  const planState = usePlan();
  const blocked = planState.state === 'ready' ? optimizeBlockedBy(planState.plan) : null;
  const offered = presentProviders().filter((p) => TEXT_MODEL_IDS[p.id] !== undefined);
  // Kizuna AI is no provider with an entry of its own: a sign-in is all it needs, and it chooses the model.
  const kizunaOffered = presentProviders().some((p) => p.kind === 'managed');
  const kizuna = providerId === KIZUNA_POLISH && kizunaOffered;
  const provider = offered.find((p) => p.id === providerId);
  const entry = providerEntries[providerId];
  // Its entry loads lazily: read its key and models before a run starts.
  useEffect(() => {
    if (provider && !blocked && !useProviderStore.getState().entries[provider.id]) void useProviderStore.getState().load(provider);
  }, [provider, blocked]);
  // Recompute whenever a service's model list comes, from `prepareSpeechOptimize` or the options below,
  // so the disclosed recipient uses the exact same resolution path and data as Start's `optimizeTargetFromStore`.
  const modelIdsVersion = useSyncExternalStore(subscribeListedModels, listedModelsVersion, listedModelsVersion);
  // Nothing of mine is translated: the reason the switch that speaks it gives for the same thing. Spoken or not, it is polished.
  const { otherHears } = switches;
  const notTranslated = otherHears.dim ? otherHears.row.greyed : undefined;
  useEffect(() => {
    if (!provider || notTranslated || blocked) return;
    // Superseded preparation (credentials/provider change or unmount) is aborted so a stale key's list never overwrites a newer one.
    const controller = new AbortController();
    void prepareSpeechOptimize(SIGNED_OUT_AUTH, undefined, controller.signal);
    return () => { controller.abort(); };
  }, [provider, notTranslated, blocked, entry]);
  const optimizeTarget = useMemo(
    () => optimizeTargetFromStore(SIGNED_OUT_AUTH, providerEntries, providerId),
    [providerEntries, providerId, modelIdsVersion],
  );
  const nameOf = (id: string) => (id === KIZUNA_POLISH ? 'Kizuna AI' : t(providerNameKey(id), id));
  const recipient = optimizeTarget?.baseUrl ? `${nameOf(providerId)} (${optimizeTarget.baseUrl})` : nameOf(providerId);
  const reason = blocked === 'one_service'
    ? t('simpleConfig.optimizeSpeechOneService', 'This service translates and speaks in one step, so its translation cannot be optimized. Choose separate services for translation and speech. Your setting is kept.')
    : blocked === 'text_model'
    ? t('simpleConfig.optimizeSpeechTextModel', 'This translation service is a text model itself, so its translation does not need a second pass. Your setting is kept.')
    : notTranslated;
  // What adding it chooses: the first service set up in Accounts and keys, else Kizuna AI, or the first there is, which
  // says what it needs.
  const firstChoice = offered.find((p) => providerEntries[p.id] && !credentialsMissing(p, false))?.id
    ?? (kizunaOffered ? KIZUNA_POLISH : offered[0]?.id);
  // This device translates, and polishing would send the words off it: said before it is added.
  const goesTo = kizuna ? providerId : provider?.id ?? firstChoice;
  const leavesDevice = planState.state === 'ready' && planState.plan.byStage.translation?.provider.kind === 'local'
    && !(goesTo && TEXT_MODEL_IDS[goesTo] === 'compatible' && onThisComputer(String(providerEntries[goesTo]?.credentials.baseUrl ?? '')));
  const leavesDeviceNote = leavesDevice && (
    <p className="lineup-optimize__note">
      <Info size={14} aria-hidden="true" />
      <span>{t('simpleConfig.optimizeSpeechLeavesDevice', 'Translation runs on this device. With this on, what was heard and its translation leave this computer for the text-model service.')}</span>
    </p>
  );
  const [rich] = useState(() => supportsBaseSelect());
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  // Adding or removing it replaces the control that had the focus: the one in its place takes it.
  const moveFocus = useRef(false);
  const selectRef = useRef<HTMLSelectElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (selectRef.current ?? addRef.current)?.focus();
  }, [providerId]);
  const choose = (id: string) => {
    // A compatible service has no model of its own accord: its options open, to name one.
    setOptionsOpen(TEXT_MODEL_IDS[id] === 'compatible');
    void setProviderId(id);
  };
  const reasonId = useId();
  const title = t('settingsPage.lineup.stages.optimize', 'Polish');
  const { fixed } = useLockWords();
  const lockedByRun = locked ? fixed : undefined;

  if (!provider && !kizuna) {
    // Where it could not run there is nothing to add.
    if (blocked || notTranslated || !firstChoice) return null;
    return (
      <div className="lineup-optimize-add" id="lineup-optimize-section">
        <button type="button" ref={addRef} disabled={locked} title={lockedByRun} onClick={() => { moveFocus.current = true; choose(firstChoice); }}>
          <Plus size={14} aria-hidden="true" />
          <span>{t('simpleConfig.optimizeSpeechAdd', 'Polish translation (optional)')}</span>
        </button>
        {leavesDeviceNote}
      </div>
    );
  }
  const chosenId = provider?.id ?? KIZUNA_POLISH;
  // Still loading (or its check failed offline) is no signed-out answer (`useAuthContext`).
  const signInLoading = auth.loaded === false;
  const needsSignIn = kizunaOffered && !signInLoading && !auth.signedIn ? { needs: t('settingsPage.lineup.needsSignIn', 'needs a sign-in') } : {};
  return (
    <div className={`lineup-stage lineup-optimize${blocked || notTranslated ? ' is-dim' : ''}`} id="lineup-optimize-section">
      <div className="lineup-stage__row">
        <div className="lineup-stage__head">
          <span className="lineup-stage__name">{title}</span>
          <Tooltip content={t('simpleConfig.optimizeSpeechAid', 'Use your text model to make my translations natural and fix obvious word errors.')} position="top">
            <CircleHelp className="tooltip-trigger" size={14} />
          </Tooltip>
          <em className="lineup-stage__state is-unused">{t('simpleConfig.optimizeSpeechOptional', 'Optional')}</em>
          <TrialLink />
        </div>
        <div className="lineup-optimize__choice">
          <select ref={selectRef} className="select-dropdown provider-select" value={chosenId} disabled={locked || Boolean(blocked || notTranslated)} title={lockedByRun}
            aria-label={title} aria-describedby={reason ? reasonId : undefined} onChange={(e) => choose(e.target.value)}>
            {rich && <button type="button"><selectedcontent /></button>}
            {kizunaOffered && <ProviderOption model={{ id: KIZUNA_POLISH, name: nameOf(KIZUNA_POLISH), icon: KizunaOpenAIIcon, ...needsSignIn }} rich={rich} />}
            {offered.map((p) => <ProviderOption key={p.id} model={{ id: p.id, name: nameOf(p.id), icon: p.icon }} rich={rich} />)}
          </select>
          <button type="button" className="lineup-optimize__remove" disabled={locked} title={lockedByRun ?? t('settingsPage.wordList.remove', 'Remove')}
            aria-label={`${t('settingsPage.wordList.remove', 'Remove')}: ${title}`} onClick={() => { moveFocus.current = true; void setProviderId(''); }}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      {reason && (
        <p className="lineup-optimize__note" id={reasonId}>
          <Info size={14} aria-hidden="true" />
          <span>{reason}</span>
        </p>
      )}
      {!blocked && !notTranslated && (
        <>
          {leavesDeviceNote}
          {kizuna && signInLoading ? (
            <p className="lineup-optimize__note">
              <Info size={14} aria-hidden="true" />
              <span>{t('update.checking', 'Checking...')}</span>
            </p>
          ) : kizuna && !auth.signedIn ? (
            <p className="lineup-optimize__note">
              <Info size={14} aria-hidden="true" />
              <span>{t('simpleConfig.optimizeSpeechKizunaSignIn', 'Sign in to have Kizuna AI polish translations. Until then they are used as they are.')}</span>
            </p>
          ) : kizuna || optimizeTarget ? (
            <>
              <p className="lineup-optimize__note">
                {kizuna || !optimizeTarget
                  ? t('simpleConfig.optimizeSpeechKizunaRecipient', 'What was heard and its translation (plus your terms and background, if set) go through Kizuna AI’s server to OpenAI to polish each sentence. Kizuna AI keeps none of it. It is paid from your balance, usually a few cents an hour. In regions OpenAI does not support, Cloudflare may process the text.')
                  : t('simpleConfig.optimizeSpeechRecipient', 'What was heard and its translation (plus your terms and background, if set) are sent to {{provider}} ({{model}}) to polish each sentence.', { provider: recipient, model: optimizeTarget.model })}
              </p>
              {otherHears.on && (
                <p className="lineup-optimize__note">
                  <Info size={14} aria-hidden="true" />
                  <span>{t('simpleConfig.optimizeSpeechDelay', 'Polishing makes speech start a little later, usually a second or two.')}</span>
                </p>
              )}
            </>
          ) : (
            <p className="lineup-optimize__note">
              <Info size={14} aria-hidden="true" />
              <span>
                {t('simpleConfig.optimizeSpeechNeedsTextModel', 'Not ready yet, so translations are used as they are. It needs a key or address, and a model chosen in the options below.')}
                {' '}<button type="button" className="lineup-optimize__link" onClick={() => navigateToSettings(providerTarget(chosenId))}>{t('settingsPage.categories.accounts', 'Accounts and keys')}</button>
              </span>
            </p>
          )}
          {optimizeTarget?.baseUrl && sendsInClear(optimizeTarget.baseUrl) && (
            <div className="validation-message caution">{t('simpleConfig.optimizeSpeechInClear', 'This address uses http://, which is not encrypted: your conversation is sent as plain text. Use it only on a network you trust.')}</div>
          )}
          <p className="lineup-optimize__note">{t('simpleConfig.optimizeSpeechScope', 'Captions, records and speech all use the polished translation. In the conversation and in records, the original translation stays below it in small text.')}</p>
          {provider && entry && (
            <div className="lineup-stage__options" id="lineup-options-optimize">
              <button type="button" className="lineup-options__fold" aria-expanded={optionsOpen} onClick={() => setOptionsOpen(!optionsOpen)}>
                {optionsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {t('settingsPage.lineup.options', '{{provider}} options', { provider: nameOf(provider.id) })}
              </button>
              {optionsOpen && (
                <div className="lineup-stage__options-body">
                  <TextModelSettingsView key={provider.id} service={TEXT_MODEL_IDS[provider.id]!} stage="optimize" settings={entry.settings as TextModelSettings}
                    update={(patch) => useProviderStore.getState().updateSettings(provider, patch)} disabled={locked}
                    account={{ credentials: entry.credentials, auth: SIGNED_OUT_AUTH }} />
                </div>
              )}
            </div>
          )}
          <div className="lineup-stage__options" id="lineup-optimize-prompt">
            <button type="button" className="lineup-options__fold" aria-expanded={promptOpen} onClick={() => setPromptOpen(!promptOpen)}>
              {promptOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {t('simpleConfig.optimizeSpeechPrompt', 'Optimization instructions')}
            </button>
            {promptOpen && (
              <div className="lineup-optimize__prompt">
                <p className="lineup-optimize__note">{t('simpleConfig.optimizeSpeechPromptAid', 'How the text model should polish each translation. Leave blank to use the default instruction.')}</p>
                {kizuna && promptDraft.trim().length > KIZUNA_INSTRUCTION_CHARS && (
                  <div className="validation-message caution">{t('simpleConfig.optimizeSpeechKizunaTooLong', 'Kizuna AI takes instructions of up to {{limit}} characters. With longer ones, translations are used as they are.', { limit: KIZUNA_INSTRUCTION_CHARS })}</div>
                )}
                <textarea
                  className="system-instructions"
                  aria-label={t('simpleConfig.optimizeSpeechPrompt', 'Optimization instructions')}
                  rows={6}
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
                <button
                  type="button"
                  className="vad-settings__restore vad-settings__restore--below"
                  disabled={locked || promptDraft === DEFAULT_OPTIMIZE_INSTRUCTION}
                  onClick={() => { promptRef.current = DEFAULT_OPTIMIZE_INSTRUCTION; setPromptDraft(DEFAULT_OPTIMIZE_INSTRUCTION); unsavedPrompt.current = true; savePrompt(DEFAULT_OPTIMIZE_INSTRUCTION); }}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>{t('simpleConfig.optimizeSpeechResetPrompt', 'Restore default')}</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
