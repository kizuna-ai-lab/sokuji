import { CheckCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { KeyInput, KeyResult } from '../../app/apiKeys';
import type { AnyProvider, CredentialValues } from '../../lib/provider/types';
import { requestSiteAccess } from '../../lib/provider/siteAccess';
import type { Readiness } from '../../stores/providerStore';
import { maskKey } from '../../lib/keys/mask';
import { noticeText } from '../../lib/view/noticeText';
import { CredentialChoiceControl } from './CredentialChoiceControl';

interface CredentialFormProps {
  provider: AnyProvider;
  /** The provider's settings in effect: what its credential choice says, until another is picked here. */
  settings: unknown;
  /** The key the form stands for; empty for another one. */
  saved: CredentialValues;
  /** What the check found about `saved`. */
  readiness: Readiness;
  /** Stands for a key that is not saved yet: what it shows is stored even when nothing was typed over it. */
  fresh?: boolean;
  /** The key that is to go: a field of it that is not shown says which it is by its mask, and stays unless something is typed there. */
  replaces?: CredentialValues;
  /** Stores what is shown: on Enter or the button, never while typing. */
  onSave(input: KeyInput): Promise<KeyResult>;
  /** Checks the key in use, after it was stored or when nothing was changed. Absent: no button — a local provider checks itself. */
  onCheck?(): void;
  /** What is shown while it is not what is saved; null once it is, or when the form goes. Not stored. */
  onDraft?(values: CredentialValues | null): void;
  disabled?: boolean;
}

/**
 * Any provider's credential inputs, drawn from its `credentials.fields`, with one button beside the last one that
 * stores and checks the key. The markup is ProviderSection's multi-field credential groups; a credential choice (F4) is
 * its Palabra group's segmented control above them (`CredentialChoiceControl`), stored with the key it goes with.
 */
export function CredentialForm({ provider, settings, saved, readiness, fresh = false, replaces, onSave, onCheck, onDraft, disabled }: CredentialFormProps) {
  const { t } = useTranslation();
  const cautionId = useId();
  /** What was typed and picked over the saved key, not stored yet. */
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** What was saved is not stored yet: the key is in use for now, so nothing differs from it, but pressing again has to store it. */
  const [failed, setFailed] = useState(false);

  const { choice } = provider.credentials;
  const inEffect = choice ? String((settings as Record<string, unknown>)[choice.setting] ?? '') : '';
  const chosen = picked ?? inEffect;
  const fields = provider.credentials.fields((choice ? { ...(settings as Record<string, unknown>), [choice.setting]: chosen } : settings) as never);
  const valueOf = (key: string) => typed[key] ?? saved[key] ?? replaces?.[key] ?? '';
  /** A secret that stays as it is and is not shown. */
  const hidden = (key: string) => typed[key] === undefined && saved[key] === undefined && (replaces?.[key] ?? '') !== '';
  const values = Object.fromEntries(fields.map((f) => [f.key, valueOf(f.key)]));
  const same = replaces && chosen === inEffect && fields.every((f) => valueOf(f.key) === (replaces[f.key] ?? ''));
  const changed = fresh || chosen !== inEffect || fields.some((f) => valueOf(f.key) !== (saved[f.key] ?? ''));
  const caution = provider.credentials.caution?.({ ...saved, ...values }) ?? null;
  const drafts = useRef(onDraft);
  drafts.current = onDraft;
  const draft = changed ? JSON.stringify(values) : null;
  useEffect(() => { drafts.current?.(draft === null ? null : JSON.parse(draft) as CredentialValues); }, [draft]);
  useEffect(() => () => drafts.current?.(null), []);

  const checking = readiness.state === 'checking';
  const blocked = disabled || checking || saving || (same && !failed) || fields.some((f) => !f.optional && !values[f.key].trim());
  // An answer is about the saved key, not about what is typed over it.
  const status = changed ? '' : readiness.state === 'ready' ? 'valid' : readiness.state === 'not-ready' ? 'invalid' : '';

  const submit = async () => {
    if (blocked || !onCheck) return;
    // Asked before anything is awaited: the browser only asks on the press itself. Whatever the answer, the key is kept
    // and checked; without leave the check says so.
    if (provider.sites) {
      setSaving(true);
      try {
        await requestSiteAccess(provider.sites);
      } catch {
        // The browser would not ask (the press was spent): the check finds the leave missing and says it.
      } finally {
        setSaving(false);
      }
    }
    if (changed || failed) {
      setSaving(true);
      try {
        // Not stored: what was typed stays.
        const result = await onSave({ values, ...(choice ? { with: { [choice.setting]: chosen } } : {}) });
        // Refused meanwhile (a session, a preset being applied): still not stored.
        setFailed((before) => result === 'failed' || (before && result !== 'done'));
        if (result !== 'done') return;
        setTyped({});
        setPicked(null);
      } finally {
        setSaving(false);
      }
    }
    onCheck();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };

  const check = onCheck && (
    <button type="button" className="validate-button" onClick={() => void submit()} disabled={blocked} title={t('simpleSettings.validate')}>
      {checking || saving ? <span className="spinner" /> : readiness.state === 'ready' && !changed ? <CheckCircle size={16} /> : t('simpleSettings.validate')}
    </button>
  );

  const form = (
    <>
      {fields.length === 0 ? (
        check && <div className="api-key-input-group">{check}</div>
      ) : (
        fields.map((f, i) => (
          <div className="api-key-input-group" key={f.key}>
            <input
              type={f.secret ? 'password' : 'text'}
              value={hidden(f.key) ? '' : values[f.key]}
              onChange={(e) => { const { value } = e.target; setTyped((now) => ({ ...now, [f.key]: value })); }}
              onKeyDown={onKeyDown}
              placeholder={hidden(f.key) ? maskKey(values[f.key]) : t(f.placeholderKey ?? f.labelKey, f.key)}
              aria-label={t(f.labelKey, f.key)}
              aria-describedby={caution ? cautionId : undefined}
              className={`api-key-input ${status}`.trim()}
              disabled={disabled}
            />
            {i === fields.length - 1 && check}
          </div>
        ))
      )}
      {/* A polite live region kept in place while empty, so the caution is heard when typing brings it; it lays out no box. */}
      <div className="credential-caution" id={cautionId} role="status">
        {caution && <div className="validation-message caution">{t(caution)}</div>}
      </div>
      {!changed && readiness.state === 'not-ready' && (
        <div className="validation-message error">{noticeText(t, { code: readiness.code, params: readiness.params, message: readiness.reason })}</div>
      )}
    </>
  );
  if (!choice) return form;
  return (
    <div className="credential-choice-group">
      <CredentialChoiceControl options={choice.options} value={chosen} onChange={setPicked} disabled={disabled} />
      {form}
    </div>
  );
}
