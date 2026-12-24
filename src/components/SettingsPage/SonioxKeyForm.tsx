// src/components/SettingsPage/SonioxKeyForm.tsx
//
// Soniox's own key on the accounts page. A Soniox key belongs to one region's project and works there only, and
// nobody should have to know which region theirs came from: a pasted key is tried in every region (B-11). The row
// says only which region the key belongs to — no list of regions, no word about the others — the region follows the
// key, and one key is kept (B-39, the owner, 2026-11-17).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { KeyInput, KeyResult } from '../../app/apiKeys';
import { usePresetStore } from '../../lib/presets/store';
import type { AnyProvider } from '../../lib/provider/types';
import { asSonioxRegion, SONIOX_REGION_LABELS, SONIOX_REGIONS, type SonioxRegion } from '../../lib/soniox/regions';
import { noticeText } from '../../lib/view/noticeText';
import { regionsAccepting, type KeyRegions } from '../../providers/soniox/keyRegion';
import { SONIOX_KEY_FIELD, type SonioxSettings } from '../../providers/soniox/settings';
import { useProviderStore } from '../../stores/providerStore';

type Outcome =
  | { kind: 'switched'; region: SonioxRegion }
  | { kind: 'refused' }
  | { kind: 'unreachable'; region: SonioxRegion };

export function SonioxKeyForm({ provider, disabled, blank = false, prefers, detect, onSave, onRemove, onCheck }: {
  provider: AnyProvider;
  disabled: boolean;
  /** Stands for another key: starts empty, and is empty again once one is stored. Otherwise it shows the key in use. */
  blank?: boolean;
  /** The region of the key it stands in for: kept when no region can be asked, and first when several accept the key. */
  prefers?: SonioxRegion;
  /** Which regions accept a key; the regions themselves are asked unless a test says otherwise. */
  detect?: (key: string) => Promise<KeyRegions>;
  /** Stores the key with its region. */
  onSave(input: KeyInput): Promise<KeyResult>;
  onRemove?(): void;
  /** Checks the key in use, once one is stored. */
  onCheck(): Promise<void>;
}) {
  const { t } = useTranslation();
  const entry = useProviderStore((s) => s.entries[provider.id]);
  const readiness = useProviderStore((s) => s.readiness[provider.id]);
  const settings = entry?.settings as SonioxSettings | undefined;
  const credentials = (blank ? {} : entry?.credentials ?? {}) as Record<string, string>;
  const selected = asSonioxRegion(settings?.region);
  const keyOf = (r: SonioxRegion) => (credentials[SONIOX_KEY_FIELD[r]] ?? '').trim();
  // The key shown: the selected region's; failing that, one an older version kept for another region.
  const keyRegion = keyOf(selected) ? selected : SONIOX_REGIONS.find((r) => keyOf(r) !== '');
  /** What was typed and is not stored yet. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  if (!entry || !settings) return null;
  const draft = typed ?? (keyRegion ? keyOf(keyRegion) : '');
  // What it says about a region is over once another one is selected.
  const said = outcome && 'region' in outcome && outcome.region !== selected ? null : outcome;
  const label = (r: SonioxRegion) => SONIOX_REGION_LABELS[r];

  /** Stores and then checks; what was typed stays when it was not stored. */
  const store = async (input: KeyInput): Promise<boolean> => {
    if (await onSave(input) !== 'done') return false;
    setTyped(null);
    return true;
  };

  const save = async () => {
    const key = draft.trim();
    if (!key || disabled || busy) return;
    const { current: preset } = usePresetStore.getState();
    setBusy(true);
    setOutcome(null);
    try {
      const { accepted, unreachable } = await (detect ?? ((k) => regionsAccepting(k, settings)))(key);
      // A region changed meanwhile is not the one this save placed the key against: nothing is stored. (Nor is it once a
      // session started: `onSave` refuses.)
      const regionNow = asSonioxRegion((useProviderStore.getState().entries[provider.id]?.settings as SonioxSettings | undefined)?.region);
      if (regionNow !== selected) return;
      // Nor is another preset the one the key was entered for.
      if (usePresetStore.getState().current !== preset) return;
      // Kept where it is accepted, the selected region first; asked nowhere, kept for the selected region, and no other
      // region's key goes for a key nothing vouched for.
      const first = prefers ?? selected;
      const region = accepted.includes(first) ? first : accepted[0];
      if (!region) {
        if (unreachable.length === 0) { setOutcome({ kind: 'refused' }); return; }
        if (!await store({ values: { [SONIOX_KEY_FIELD[first]]: key }, with: { region: first } })) return;
        setOutcome({ kind: 'unreachable', region: first });
      } else {
        // The key works in its own region only: the region follows it (a Soniox voice may be asked about first), and no
        // other region's key is kept with it. Declined, nothing is stored.
        const values = Object.fromEntries(SONIOX_REGIONS.map((r) => [SONIOX_KEY_FIELD[r], r === region ? key : '']));
        if (!await store({ values, with: { region } })) return;
        if (region !== selected) setOutcome({ kind: 'switched', region });
      }
      await onCheck();
    } finally {
      setBusy(false);
    }
  };

  // The key an older version kept for another region: the same key, with its region.
  const switchTo = async (to: SonioxRegion) => {
    if (await store({ values: { ...credentials }, with: { region: to } })) await onCheck();
  };

  // What the key's check found: only the selected region's key is checked; one kept elsewhere is only saved.
  const keyState = (r: SonioxRegion) => {
    if (r !== selected) return t('settingsPage.accounts.soniox.stateSaved', 'Key saved');
    if (readiness?.state === 'ready') return t('settingsPage.accounts.soniox.stateWorks', 'Key works');
    if (readiness?.state === 'not-ready' && readiness.code === 'auth') return t('settingsPage.accounts.soniox.stateRefused', 'Key refused');
    return t('settingsPage.accounts.soniox.stateUnverified', 'Key saved, not verified yet');
  };

  return (
    <div className="soniox-key">
      <div className="api-key-input-group">
        <input type="password" className="api-key-input" value={draft} disabled={disabled}
          aria-label={t('setup.credentials.apiKey', 'API Key')} placeholder={t('providers.soniox.apiKeyPlaceholder', 'Soniox API key')}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }} />
        <button type="button" className="validate-button" disabled={disabled || busy || draft.trim() === ''} onClick={() => void save()}>
          {busy ? <span className="spinner" aria-hidden="true" /> : t('settingsPage.accounts.soniox.save', 'Save and find its region')}
        </button>
      </div>
      {keyRegion && !busy && (
        <p className={`soniox-key__line${keyRegion === selected && readiness?.state === 'ready' ? ' is-ok' : ''}`}>
          <span>
            {keyState(keyRegion)}
            {' · '}
            {t('settingsPage.accounts.soniox.belongsTo', 'Belongs to {{region}}', { region: label(keyRegion) })}
          </span>
          {onRemove && (
            <button type="button" className="soniox-key__remove" disabled={disabled} onClick={() => { setTyped(null); setOutcome(null); onRemove(); }}
              aria-label={t('settingsPage.accounts.soniox.removeFor', 'Remove the key for {{region}}', { region: label(keyRegion) })}>
              {t('settingsPage.accounts.soniox.remove', 'Remove')}
            </button>
          )}
          {keyRegion !== selected && (
            <button type="button" className="model-row__btn model-row__btn--primary" disabled={disabled} onClick={() => void switchTo(keyRegion)}>
              {t('settingsPage.accounts.soniox.switchTo', 'Switch to {{region}}', { region: label(keyRegion) })}
            </button>
          )}
        </p>
      )}
      {busy && <p className="soniox-key__note">{t('settingsPage.accounts.soniox.finding', 'Finding the region of this key…')}</p>}
      {said && (
        <p className={`soniox-key__note${said.kind === 'refused' ? ' is-error' : ''}`} role="status">
          {said.kind === 'switched' ? t('settingsPage.accounts.soniox.switched', 'Switched to {{region}}: this key works there only.', { region: label(said.region) })
            : said.kind === 'unreachable' ? t('settingsPage.accounts.soniox.unreachable', 'Could not ask Soniox which region this key belongs to; saved for {{region}}, the region selected now.', { region: label(said.region) })
              : t('settingsPage.accounts.soniox.refused', 'No Soniox region accepts this key. Check that it is a Soniox API key.')}
        </p>
      )}
      {readiness?.state === 'not-ready' && keyOf(selected) !== '' && (
        <div className="validation-message error">{noticeText(t, { code: readiness.code, params: readiness.params, message: readiness.reason })}</div>
      )}
    </div>
  );
}
