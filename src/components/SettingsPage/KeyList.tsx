// src/components/SettingsPage/KeyList.tsx
//
// The saved keys of one account (spec 2026-12-24 §5). With nothing to choose between, the field as it always was; else
// one line per key, with the presets that use it, and a field for another.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { addKey, chooseKey, fitsSettings, isOnlyKey, presetsUsing, removeKey, replaceKey, saveKey, type KeyInput, type KeyResult } from '../../app/apiKeys';
import { entryLabel } from '../../lib/keys/mask';
import { placeOf, type KeyEntry } from '../../lib/keys/types';
import { usePresetStore } from '../../lib/presets/store';
import { requestSiteAccess } from '../../lib/provider/siteAccess';
import type { AnyProvider } from '../../lib/provider/types';
import { noticeText } from '../../lib/view/noticeText';
import { entriesOf, useKeyStore } from '../../stores/keyStore';
import { useProviderStore } from '../../stores/providerStore';
import { isExtension } from '../../utils/environment';
import { PresetChips } from './PresetChips';
import './KeyList.scss';

export interface KeyForm {
  /** What the form stands for: the key in use, one to add, or what comes in place of `entry`. */
  kind: 'inUse' | 'another' | 'replace';
  entry?: KeyEntry;
  disabled: boolean;
  onSave(input: KeyInput): Promise<KeyResult>;
  /** Asks before it removes the key in use; absent when there is none to remove. */
  onRemove?(): void;
  /** Checks the key in use, where what was saved is that key. */
  onCheck(): Promise<void>;
}

export function KeyList({ provider, name, disabled, detail, switchTo, renderForm, formRemoves = false, onCheck }: {
  provider: AnyProvider;
  /** The account's name, for the list's. */
  name: string;
  disabled: boolean;
  /** What else tells a key apart: a Soniox key's region. */
  detail?(entry: KeyEntry): string;
  /** Names the way back to the settings of the key in use, once others were chosen on their own: its region. */
  switchTo?(entry: KeyEntry): string;
  renderForm(form: KeyForm): ReactNode;
  /** The form of the key in use has a Remove of its own. */
  formRemoves?: boolean;
  onCheck(): Promise<void>;
}) {
  const { t } = useTranslation();
  const group = useId();
  const place = placeOf(provider);
  const document = useKeyStore((s) => s.document);
  const refs = useKeyStore((s) => s.refs);
  const presets = usePresetStore((s) => s.presets);
  const current = usePresetStore((s) => s.current);
  const busy = usePresetStore((s) => s.busy);
  const readiness = useProviderStore((s) => s.readiness[provider.id]);
  const settings = useProviderStore((s) => s.entries[provider.id]?.settings);
  const [panel, setPanel] = useState<{ kind: 'replace' | 'remove'; id: string } | null>(null);

  const off = disabled || busy;
  const keys = entriesOf(place, document);
  const inUse = keys.find((k) => k.id === refs[place]);
  const label = (entry: KeyEntry) => entryLabel(provider, entry);
  const namesOf = (id: string) => presetsUsing(place, id, { presets, current }, refs).map((p) => p.name);

  const remove = async (id: string) => { if (await removeKey(provider, id) !== 'locked') setPanel(null); };
  const confirmRemoval = (entry: KeyEntry) => (
    <RemovePanel title={t('settingsPage.accounts.keys.removeFor', 'Remove {{key}}', { key: label(entry) })}
      names={namesOf(entry.id)} disabled={off} onRemove={() => void remove(entry.id)} onCancel={() => setPanel(null)} />
  );
  const asked = (kind: 'replace' | 'remove', entry: KeyEntry) => panel?.kind === kind && panel.id === entry.id;

  if (keys.length === 0 || isOnlyKey(place, presets, { document, refs })) {
    return (
      <div className="key-list__only">
        {renderForm({
          kind: 'inUse', disabled: off, onCheck, onSave: (input) => saveKey(provider, input),
          onRemove: inUse && (() => setPanel({ kind: 'remove', id: inUse.id })),
        })}
        {inUse && !formRemoves && <KeyAction kind="remove" label={label(inUse)} disabled={off} onClick={() => setPanel({ kind: 'remove', id: inUse.id })} />}
        {inUse && asked('remove', inUse) && confirmRemoval(inUse)}
      </div>
    );
  }

  /** The browser asks for the provider's sites on the press itself, so this comes before anything is awaited. Refused, the check says so. */
  const askSites = (sites: readonly string[]) => requestSiteAccess(sites).catch(() => false);
  const choose = async (id: string) => {
    if (provider.sites) await askSites(provider.sites);
    if (await chooseKey(provider, id) === 'done') await onCheck();
  };
  const askAgain = async () => {
    if (provider.sites) await askSites(provider.sites);
    await onCheck();
  };
  const replaceForm = (entry: KeyEntry) => {
    const names = namesOf(entry.id);
    return (
      <Panel role="group" title={t('settingsPage.accounts.keys.replaceFor', 'Replace {{key}}', { key: label(entry) })} onCancel={() => setPanel(null)}>
        {names.length > 0 && <Names note={t('settingsPage.accounts.keys.replaceNote', 'These presets will use the new key:')} names={names} />}
        {renderForm({
          kind: 'replace', entry, disabled: off,
          onSave: async (input) => {
            const result = await replaceKey(provider, entry.id, input);
            if (result === 'done') setPanel(null);
            return result;
          },
          onCheck: async () => { if (entry === inUse) await onCheck(); },
        })}
        <button type="button" className="key-list__button" onClick={() => setPanel(null)}>{t('sessionPresets.cancel', 'Cancel')}</button>
      </Panel>
    );
  };

  return (
    <div className="key-list">
      <div role="radiogroup" aria-label={name}>
        {keys.map((entry) => {
          const names = namesOf(entry.id);
          const used = entry === inUse;
          const more = detail?.(entry);
          return (
            <div className="key-list__key" key={entry.id}>
              <div className="key-list__line">
                <label className="key-list__choice">
                  <input type="radio" name={group} checked={used} disabled={off} onChange={() => void choose(entry.id)} />
                  <bdi className="key-mask">{label(entry)}</bdi>
                  {more && <span className="key-list__detail">{more}</span>}
                </label>
                {names.length > 0 ? (
                  <span className="key-list__used" role="group" aria-label={t('settingsPage.accounts.keys.usedBy', 'Used by')}>
                    <PresetChips names={names} max={2} />
                  </span>
                ) : !used && <span className="key-list__used key-list__used--none">{t('settingsPage.accounts.keys.unused', 'Not used')}</span>}
                <span className="key-list__actions">
                  <KeyAction kind="replace" label={label(entry)} disabled={off} onClick={() => setPanel({ kind: 'replace', id: entry.id })} />
                  <KeyAction kind="remove" label={label(entry)} disabled={off} onClick={() => setPanel({ kind: 'remove', id: entry.id })} />
                </span>
              </div>
              {used && switchTo && !fitsSettings(provider, entry, settings) && (
                <button type="button" className="key-list__button" disabled={off} onClick={() => void choose(entry.id)}>{switchTo(entry)}</button>
              )}
              {used && readiness?.state === 'not-ready' && (
                <div className="validation-message error">{noticeText(t, { code: readiness.code, params: readiness.params, message: readiness.reason })}</div>
              )}
              {used && readiness?.state === 'not-ready' && readiness.code === 'site_access' && (
                <button type="button" className="key-list__button" disabled={off} onClick={() => void askAgain()}>{t('simpleSettings.validate')}</button>
              )}
              {asked('replace', entry) && replaceForm(entry)}
              {asked('remove', entry) && confirmRemoval(entry)}
            </div>
          );
        })}
      </div>
      <div className="key-list__another">
        <p className="key-list__title">{t('settingsPage.accounts.keys.another', 'Another key')}</p>
        {renderForm({ kind: 'another', disabled: off, onSave: (input) => addKey(provider, input), onCheck })}
      </div>
    </div>
  );
}

function KeyAction({ kind, label, disabled, onClick }: { kind: 'replace' | 'remove'; label: string; disabled: boolean; onClick(): void }) {
  const { t } = useTranslation();
  const [text, name] = kind === 'replace'
    ? [t('settingsPage.accounts.keys.replace', 'Replace'), t('settingsPage.accounts.keys.replaceFor', 'Replace {{key}}', { key: label })]
    : [t('settingsPage.accounts.keys.remove', 'Remove'), t('settingsPage.accounts.keys.removeFor', 'Remove {{key}}', { key: label })];
  return <button type="button" className={`key-list__action key-list__action--${kind}`} disabled={disabled} aria-label={name} onClick={onClick}>{text}</button>;
}

/** Every preset by name, not cut short: this is what the change reaches. */
function Names({ note, names }: { note: string; names: readonly string[] }) {
  return <p className="key-list__names"><span>{note}</span> <PresetChips names={names} /></p>;
}

/** What opens under a key: focus goes in, and back to where it came from when that is still there. */
function Panel({ role, title, showTitle = false, onCancel, children }: { role: 'group' | 'alertdialog'; title: string; showTitle?: boolean; onCancel(): void; children: ReactNode }) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const from = globalThis.document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('input, button')?.focus();
    return () => { if (from?.isConnected) from.focus(); };
  }, []);
  return (
    <div className="key-list__panel" ref={box} role={role} {...(showTitle ? { 'aria-labelledby': titleId } : { 'aria-label': title })}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); onCancel(); } }}>
      {showTitle && <p className="key-list__title" id={titleId}>{title}</p>}
      {children}
    </div>
  );
}

function RemovePanel({ title, names, disabled, onRemove, onCancel }: {
  title: string; names: readonly string[]; disabled: boolean; onRemove(): void; onCancel(): void;
}) {
  const { t } = useTranslation();
  return (
    <Panel role="alertdialog" title={title} showTitle onCancel={onCancel}>
      {names.length > 0 && <Names note={t('settingsPage.accounts.keys.removeNote', 'These presets will need a key:')} names={names} />}
      {isExtension() && <p className="key-list__note">{t('settingsPage.accounts.keys.removeSynced', 'It is also removed from your other computers.')}</p>}
      <div className="key-list__buttons">
        <button type="button" className="key-list__button" onClick={onCancel}>{t('sessionPresets.cancel', 'Cancel')}</button>
        <button type="button" className="key-list__button key-list__button--danger" disabled={disabled} onClick={onRemove}>{t('settingsPage.accounts.keys.remove', 'Remove')}</button>
      </div>
    </Panel>
  );
}
