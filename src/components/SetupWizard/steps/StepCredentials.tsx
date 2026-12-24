import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { isExtension } from '../../../utils/environment';
import { openExternalUrl } from '../../../utils/openExternalUrl';
import { useAuth, useUser } from '../../../lib/auth/hooks';
import { useSetAuthOverlay } from '../../../stores/settingsStore';
import { useProviderStore } from '../../../stores/providerStore';
import { useAuthContext } from '../../providers/useAuthContext';
import { readCredentials, isMissing } from '../../../lib/provider/credentials';
import { noticeText } from '../../../lib/view/noticeText';
import { describeCause } from '../../../lib/diagnostics/describeCause';
import { legsFor } from '../../../lib/session/appShape';
import { getScenario } from '../../../lib/setup/scenarios';
import { wizardProvider } from '../providerPaths';
import { CredentialChoiceControl } from '../../providers/CredentialChoiceControl';
import Button from '../../Settings/shared/Button';
import FormInput from '../../Settings/shared/FormInput';
import StatusMessage from '../../Settings/shared/StatusMessage';
import type { SetupAction, SetupDraft } from '../setupDraft';

interface Props { draft: SetupDraft; dispatch: React.Dispatch<SetupAction> }

const StepCredentials: React.FC<Props> = ({ draft, dispatch }) => {
  const { t } = useTranslation();
  const { isSignedIn } = useAuth();
  const { user } = useUser();
  const setAuthOverlay = useSetAuthOverlay();

  // "Later" has to LEAVE the step. It reads as a button and sits beside one, so
  // a version that only set a flag looked broken — the warning it raised is on
  // the summary, a step the user only reaches by moving on (feedback 2026-08-25).
  const skipAndContinue = (keepExisting: boolean) => {
    dispatch({ type: 'skipCredentials', keepExisting });
    dispatch({ type: 'next' });
  };
  const skipButton = (keepExisting: boolean) => (
    <Button variant="ghost" onClick={() => skipAndContinue(keepExisting)}>
      {t('setup.skipForNow', 'Skip for now')}
    </Button>
  );

  if (draft.providerPath === 'offline') {
    return (
      <section className="setup-step">
        <h2>{t('setup.steps.credentials.offlineTitle', 'Nothing to enter')}</h2>
        <StatusMessage variant="info">
          <span className="setup-notice-line">{t('setup.credentials.offlineNotice', 'The recognition model is downloaded after setup, from Settings → Local models and storage. Translation uses Bing and speech uses Edge: nothing to download and no account; the text to translate and the translation to speak are sent to Microsoft.')}</span>
          <span className="setup-notice-line">{t('setup.credentials.offlineHardware', 'Sokuji runs well with a GPU and enough VRAM; on CPU alone it is noticeably slower.')}</span>
        </StatusMessage>
      </section>
    );
  }

  if (draft.providerPath === 'managed') {
    // Verification is what releases the trial credit, and it happens in the
    // user's inbox — outside the app, after the account exists. A plain
    // "signed in, carry on" would send them to Start with a dead balance.
    const verified = user?.emailVerified !== false;
    return (
      <section className="setup-step">
        <h2>{t('setup.steps.credentials.managedTitle', 'Your Kizuna AI account')}</h2>
        {isSignedIn ? (
          verified
            ? <StatusMessage variant="success">{t('setup.credentials.signedIn', 'Signed in. You can continue.')}</StatusMessage>
            : <StatusMessage variant="warning">{t('setup.credentials.verifyEmail', 'Signed in. Open the link we emailed you to verify your address — the trial credit lands once you do.')}</StatusMessage>
        ) : (
          <>
            <p>{t('setup.credentials.managedDesc', 'Sign up with your email address and verify it from your inbox; verified accounts get a trial credit. After that you top up your balance and pay only for what you use.')}</p>
            <div className="setup-actions">
              <Button variant="primary" onClick={() => setAuthOverlay('sign-in')}>{t('setup.credentials.signIn', 'Sign in')}</Button>
              <Button variant="secondary" onClick={() => setAuthOverlay('sign-up')}>{t('setup.credentials.createAccount', 'Create account')}</Button>
              {/* The managed path has nothing on file to keep: its key is the
                  account's, and the summary derives pending from sign-in. */}
              {skipButton(false)}
            </div>
            {draft.credentialsPending && <StatusMessage variant="warning">{t('setup.credentials.pendingSignIn', 'You can sign in later from the account button. Start stays locked until then.')}</StatusMessage>}
          </>
        )}
      </section>
    );
  }

  return <OwnKeyCredentials draft={draft} dispatch={dispatch} skipButton={skipButton} />;
};

/** The own-key path (F12): the chosen provider's credential fields and its own check over the draft's values, written only at Finish (choice 11). */
const OwnKeyCredentials: React.FC<Props & { skipButton(keepExisting: boolean): React.ReactNode }> = ({ draft, dispatch, skipButton }) => {
  const { t } = useTranslation();
  const auth = useAuthContext();
  const p = wizardProvider(draft.provider);
  const entry = useProviderStore((s) => (p ? s.entries[p.id] : undefined));
  const [validating, setValidating] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => { if (p && !entry) void useProviderStore.getState().load(p); }, [p, entry]);
  useEffect(() => () => inFlight.current?.abort(), []);
  if (!p || !entry) return <section className="setup-step"><h2>{t('setup.steps.credentials.ownKeyTitle', 'Your API key')}</h2></section>;

  const saved = entry.credentials;
  // The credential choice (F4): the one the user picked here, else the saved
  // one. Its fields show, and the check reads them, as Settings' form does;
  // nothing is written before Finish (Stage 2 Volcengine AST2, ruling 1).
  const choice = p.credentials.choice;
  const chosen = choice
    ? (draft.credentialChoice?.setting === choice.setting ? draft.credentialChoice.value : String((entry.settings as Record<string, unknown>)[choice.setting] ?? ''))
    : undefined;
  const settings = choice ? { ...(entry.settings as Record<string, unknown>), [choice.setting]: chosen } : entry.settings;
  const fields = p.credentials.fields(settings);
  // As before, over the saved values instead of the old slice (the re-run's rules, feedback 2026-08-25).
  const keyOnFile = draft.credentialsValidated && fields.some((f) => !draft.credentials[f.key] && !saved[f.key]);
  const keptOnSkip = draft.credentialsValidated && fields.length > 0 && fields.every((f) => !!saved[f.key]);

  const validate = async () => {
    inFlight.current?.abort();
    const mine = new AbortController();
    inFlight.current = mine;
    setMessage(null);
    // The draft overlays what is saved; nothing is written.
    const credentials = readCredentials(p, settings, { ...saved, ...draft.credentials }, auth);
    if (isMissing(credentials)) {
      setMessage({ ok: false, text: noticeText(t, { code: credentials.code ?? 'credentials_missing', params: credentials.params, message: credentials.missing }) });
      return;
    }
    setValidating(true);
    try {
      const legs = legsFor(getScenario(draft.scenario!).mode);
      const result = await p.check(credentials, settings, { pair: entry.pair, legs, signal: mine.signal });
      if (mine.signal.aborted) return;
      if (result.ok) {
        dispatch({ type: 'credentialsValidated' });
        setMessage({ ok: true, text: t('setup.credentials.valid', 'Key accepted.') });
      } else {
        setMessage({ ok: false, text: noticeText(t, { code: result.code, params: result.params, message: result.reason }) });
      }
    } catch (error) {
      // It could not find out (offline, a timeout): say why, judge no key.
      if (!mine.signal.aborted) setMessage({ ok: false, text: describeCause(error) });
    } finally {
      if (inFlight.current === mine) setValidating(false);
    }
  };

  const tutorialUrl = p.guideUrl;
  // Today's markup (`StepCredentials.tsx:124-164`), with the saved values in place of the old slice and the definition's guide.
  return (
    <section className="setup-step">
      <h2>{t('setup.steps.credentials.ownKeyTitle', 'Your API key')}</h2>
      <p>{isExtension()
        ? t('setup.credentials.ownKeyDescExtension', 'This key is stored in your browser and, when Chrome sync is on, in your Google account. The app calls the provider straight from here; the key never reaches Kizuna AI. You pay the provider for what you use.')
        : t('setup.credentials.ownKeyDesc', 'This key is stored on this device only, and the app calls the provider straight from here — it never reaches Kizuna AI. You pay the provider for what you use.')}</p>
      <CredentialPrefill draft={draft} dispatch={dispatch} slice={saved} fieldKeys={fields.map((f) => f.key)} />
      {choice && chosen !== undefined && (
        <div className="credential-choice-group">
          <CredentialChoiceControl
            options={choice.options}
            value={chosen}
            onChange={(value) => {
              // A check in flight was about the other fields.
              inFlight.current?.abort();
              setMessage(null);
              dispatch({ type: 'setCredentialChoice', setting: choice.setting, value });
            }}
            disabled={validating}
          />
        </div>
      )}
      {fields.map((f) => (
        <label key={f.key} className="setup-field">
          <span>{t(f.labelKey, f.key)}</span>
          <FormInput
            type={f.secret ? 'password' : 'text'}
            value={draft.credentials[f.key] ?? ''}
            placeholder={f.placeholderKey ? t(f.placeholderKey, '') : ''}
            onChange={(e) => {
              // An edit while a check is in flight must not let its answer
              // land for a key it never checked (risk b): abort it first.
              inFlight.current?.abort();
              dispatch({ type: 'setCredential', key: f.key, value: e.target.value });
            }}
            status={keyOnFile ? null : draft.credentialsValidated ? 'valid' : message && !message.ok ? 'invalid' : null}
          />
        </label>
      ))}
      {/* One key for the three OpenAI providers (Plan 4): the user should know it before typing it. */}
      {p.credentials.storedAt && (
        <p className="setup-step__note">{t('setup.credentials.openaiOneKey', 'This one key serves OpenAI Realtime, Translate and Live.')}</p>
      )}
      {keyOnFile && (
        <StatusMessage variant="info">
          {t('setup.credentials.onFile', 'A key is already saved — leave this blank to keep it.')}
        </StatusMessage>
      )}
      {tutorialUrl && (
        <a
          className="setup-link"
          href={tutorialUrl}
          onClick={(e) => { e.preventDefault(); openExternalUrl(tutorialUrl); }}
        >
          <ExternalLink size={12} />
          {t('setup.credentials.guide', 'How to get this key')}
        </a>
      )}
      <div className="setup-actions">
        <Button variant="primary" onClick={validate} loading={validating} disabled={validating || fields.some((f) => !draft.credentials[f.key])}>
          {t('setup.credentials.validate', 'Validate')}
        </Button>
        {skipButton(keptOnSkip)}
      </div>
      {message && <StatusMessage variant={message.ok ? 'success' : 'error'}>{message.text}</StatusMessage>}
      {draft.credentialsPending && <StatusMessage variant="warning">{t('setup.credentials.pendingKey', 'You can add the key later in Settings → Accounts and keys. Start stays locked until it validates.')}</StatusMessage>}
    </section>
  );
};

/** Mirrors the keys already in settings into the draft, once per provider.
 *  A re-run used to show empty boxes over a working key, which reads as "you
 *  never set one up" — the one thing the re-run must not claim (feedback
 *  2026-08-25). Its own component so the effect can sit above the early
 *  returns for the managed/offline paths without breaking the rules of hooks. */
const CredentialPrefill: React.FC<{
  draft: SetupDraft;
  dispatch: React.Dispatch<SetupAction>;
  slice: Record<string, unknown>;
  fieldKeys: readonly string[];
}> = ({ draft, dispatch, slice, fieldKeys }) => {
  const touched = Object.keys(draft.credentials).length > 0;
  const saved = JSON.stringify(fieldKeys.map((k) => (typeof slice?.[k] === 'string' ? slice[k] : '')));
  useEffect(() => {
    // Only while the draft is untouched for this provider: a switch of path or
    // provider clears `credentials`, which re-arms this for the new one, and a
    // keystroke (or an explicit clear, which leaves the key present but empty)
    // must never be overwritten by what is still in settings.
    if (touched) return;
    const values = JSON.parse(saved) as string[];
    const credentials: Record<string, string> = {};
    fieldKeys.forEach((k, i) => { if (values[i]) credentials[k] = values[i]; });
    if (Object.keys(credentials).length > 0) dispatch({ type: 'prefillCredentials', credentials });
    // fieldKeys is a fresh array every render; `saved` carries both it and the
    // values it resolved to, as a stable string.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched, saved, dispatch]);
  return null;
};

export default StepCredentials;
