// src/components/SettingsPage/WordsCategory.tsx
//
// "Word list and background" (spec §9) with named meeting glossary profiles:
// users can create, switch, rename, duplicate, delete, import, and export separate
// glossary + session background profiles. The active profile's entries and session
// background are sent to each service at the start of a session in the field it has
// for them. A small table says which services use which column. Locked during a
// session, like the line-up: what is sent is read at the start.
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Download, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { addWords, normaliseEntries, profileDisplayName, useWordList, type WordEntry } from '../../lib/words/list';
import { WORD_LIMITS } from '../../lib/words/forService';
import { TEXT_MODEL_PROVIDERS } from '../../lib/textModel/ids';
import FormInput from '../Settings/shared/FormInput';
import type { CategoryBodyProps } from './SettingsPage';
import './WordsCategory.scss';

/** The services' own names: brands, not words to translate. "This device" is the local engines. */
const SERVICE_NAMES: Readonly<Record<string, string>> = {
  soniox: 'Soniox', openai: 'OpenAI Realtime', qwen_livetranslate: 'Qwen LiveTranslate', volcengine_ast2: 'Doubao AST 2.0', gemini: 'Gemini Live',
};

interface Draft { written: string; translation: string; heardAs: string }
const toDraft = (e: WordEntry): Draft => ({ written: e.written, translation: e.translation ?? '', heardAs: e.heardAs ?? '' });

/**
 * Pasted lines, one entry each:
 * - `written`
 * - `written = translation`
 * - `written = translation | heardAs1, heardAs2`
 * - `written | heardAs1, heardAs2`
 */
export function parsePasted(text: string): WordEntry[] {
  return normaliseEntries(text.split('\n').map((rawLine) => {
    const line = rawLine.trim();
    if (!line) return { written: '' };
    const pipe = line.indexOf('|');
    const main = pipe < 0 ? line : line.slice(0, pipe);
    const heardAs = pipe < 0 ? undefined : line.slice(pipe + 1);
    const eq = main.indexOf('=');
    if (eq < 0) return { written: main, ...(heardAs ? { heardAs } : {}) };
    return {
      written: main.slice(0, eq),
      translation: main.slice(eq + 1),
      ...(heardAs ? { heardAs } : {}),
    };
  }));
}

function parseImportedGlossary(raw: string): { name?: string; background?: string; entries: WordEntry[] } {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid JSON glossary object');
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.entries)) {
    throw new Error('Missing or invalid entries array');
  }
  if (record.name !== undefined && typeof record.name !== 'string') {
    throw new Error('Invalid profile name');
  }
  if (record.background !== undefined && typeof record.background !== 'string') {
    throw new Error('Invalid session background');
  }
  const validatedEntries: WordEntry[] = record.entries.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('Invalid glossary entry');
    }
    const entry = row as Record<string, unknown>;
    if (typeof entry.written !== 'string' || entry.written.trim().length === 0) {
      throw new Error('Invalid glossary entry written field');
    }
    if (entry.translation !== undefined && typeof entry.translation !== 'string') {
      throw new Error('Invalid glossary entry translation field');
    }
    let heardAs: string | undefined;
    if (entry.heardAs !== undefined) {
      if (typeof entry.heardAs === 'string') {
        heardAs = entry.heardAs;
      } else if (Array.isArray(entry.heardAs) && entry.heardAs.every((h) => typeof h === 'string')) {
        heardAs = entry.heardAs.join(', ');
      } else {
        throw new Error('Invalid glossary entry heardAs field');
      }
    }
    return {
      written: entry.written,
      ...(entry.translation !== undefined ? { translation: entry.translation } : {}),
      ...(heardAs !== undefined ? { heardAs } : {}),
    };
  });
  return {
    name: record.name,
    background: record.background,
    entries: normaliseEntries(validatedEntries),
  };
}

export function WordsCategory({ locked }: CategoryBodyProps) {
  const { t } = useTranslation();
  const profiles = useWordList((s) => s.profiles);
  const activeProfileId = useWordList((s) => s.activeProfileId);
  const entries = useWordList((s) => s.entries);
  const background = useWordList((s) => s.background);
  const loaded = useWordList((s) => s.loaded);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  const defaultName = t('settingsPage.wordList.profile.defaultName', 'Default');
  const nameOf = (p: { id: string; name: string; isDefaultName?: boolean }) => profileDisplayName(p, defaultName);

  const [rows, setRows] = useState<Draft[]>(() => entries.map(toDraft));
  const [backgroundDraft, setBackgroundDraft] = useState(background);
  const [pasted, setPasted] = useState('');
  const [nameModalMode, setNameModalMode] = useState<'create' | 'rename' | null>(null);
  const [profileNameInput, setProfileNameInput] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const draftProfileIdRef = useRef(activeProfileId);

  useEffect(() => { if (!loaded) void useWordList.getState().load().catch(() => {}); }, [loaded]);
  // What is stored, when it changes outside this page (a name added from the notes), once loaded, or on profile switch;
  // a row still being filled in (nothing written yet) stays while what is stored is what the rows make.
  useEffect(() => {
    const switched = draftProfileIdRef.current !== activeProfileId;
    draftProfileIdRef.current = activeProfileId;
    setRows((now) => (!switched && JSON.stringify(normaliseEntries(now)) === JSON.stringify(entries) ? now : entries.map(toDraft)));
  }, [entries, activeProfileId]);
  useEffect(() => { setBackgroundDraft(background); }, [background, activeProfileId]);
  // A pending delete belongs to the profile it was asked for, and nothing is deleted during a session.
  useEffect(() => { setConfirmingDelete(false); }, [activeProfileId, locked]);

  const flushCurrentEdits = async (
    ownerProfileId = draftProfileIdRef.current,
    draftEntries: Draft[] = rows,
    draftBg: string = backgroundDraft,
  ) => {
    const state = useWordList.getState();
    if (!state.loaded) return;
    const target = state.profiles.find((p) => p.id === ownerProfileId);
    if (!target) return;
    const currentEntries = ownerProfileId === state.activeProfileId ? state.entries : target.entries;
    if (JSON.stringify(normaliseEntries(draftEntries)) !== JSON.stringify(currentEntries)) {
      await state.setEntries(draftEntries, ownerProfileId);
    }
    const fresh = useWordList.getState();
    const freshTarget = fresh.profiles.find((p) => p.id === ownerProfileId);
    if (!freshTarget) return;
    const currentBackground = ownerProfileId === fresh.activeProfileId ? fresh.background : freshTarget.background;
    if (draftBg !== currentBackground) {
      await fresh.setBackground(draftBg, ownerProfileId);
    }
  };

  const save = (next: Draft[]) => {
    setRows(next);
    const ownerProfileId = draftProfileIdRef.current;
    const state = useWordList.getState();
    const target = state.profiles.find((p) => p.id === ownerProfileId);
    const currentEntries = ownerProfileId === state.activeProfileId ? state.entries : (target?.entries ?? state.entries);
    // Leaving a cell that changed nothing writes nothing.
    if (JSON.stringify(normaliseEntries(next)) === JSON.stringify(currentEntries)) return;
    void state.setEntries(next, ownerProfileId);
  };
  const edit = (i: number, field: keyof Draft, value: string) => setRows(rows.map((r, k) => (k === i ? { ...r, [field]: value } : r)));
  const addPasted = async () => {
    await addWords(parsePasted(pasted));
    setPasted('');
  };

  const handleSelectProfile = async (nextId: string) => {
    if (nextId === activeProfileId) return;
    await flushCurrentEdits();
    await useWordList.getState().selectProfile(nextId);
    setNameModalMode(null);
    setStatusMsg(null);
  };

  const openCreateProfile = () => {
    setConfirmingDelete(false);
    setProfileNameInput('');
    setNameModalMode('create');
    setStatusMsg(null);
  };

  const openRenameProfile = () => {
    setConfirmingDelete(false);
    setProfileNameInput(activeProfile ? nameOf(activeProfile) : '');
    setNameModalMode('rename');
    setStatusMsg(null);
  };

  const saveFailedMsg = () => ({
    kind: 'err' as const,
    text: t('settings.failedToSaveSettings', 'Failed to save settings'),
  });

  const submitProfileName = async () => {
    const trimmed = profileNameInput.trim();
    if (!trimmed) return;
    const ownerProfileId = draftProfileIdRef.current;
    await flushCurrentEdits(ownerProfileId);
    if (nameModalMode === 'create') {
      const { saved } = await useWordList.getState().createProfile(trimmed);
      setStatusMsg(saved
        ? {
          kind: 'ok',
          text: t('settingsPage.wordList.profile.created', 'Created profile "{{name}}".', { name: trimmed }),
        }
        : saveFailedMsg());
      if (!saved) return;
    } else if (nameModalMode === 'rename' && activeProfile) {
      const saved = await useWordList.getState().renameProfile(activeProfile.id, trimmed);
      setStatusMsg(saved
        ? {
          kind: 'ok',
          text: t('settingsPage.wordList.profile.renamed', 'Renamed to "{{name}}".', { name: trimmed }),
        }
        : saveFailedMsg());
      if (!saved) return;
    }
    setNameModalMode(null);
    setProfileNameInput('');
  };

  const handleDuplicate = async () => {
    if (!activeProfile) return;
    const ownerProfileId = draftProfileIdRef.current;
    await flushCurrentEdits(ownerProfileId);
    const result = await useWordList.getState().duplicateProfile(activeProfile.id, `${nameOf(activeProfile)} (Copy)`);
    setStatusMsg(result?.saved
      ? {
        kind: 'ok',
        text: t('settingsPage.wordList.profile.duplicated', 'Duplicated as "{{name}}".', { name: nameOf(result.profile) }),
      }
      : saveFailedMsg());
  };

  /** Deleting takes the profile's words and background with it, so it is asked for and then confirmed. */
  const handleDelete = async () => {
    if (!activeProfile || profiles.length <= 1) return;
    setConfirmingDelete(false);
    const deletedName = nameOf(activeProfile);
    const ok = await useWordList.getState().deleteProfile(activeProfile.id);
    setStatusMsg(ok
      ? {
        kind: 'ok',
        text: t('settingsPage.wordList.profile.deleted', 'Deleted "{{name}}".', { name: deletedName }),
      }
      : saveFailedMsg());
  };

  const handleExport = async () => {
    const wasLoaded = useWordList.getState().loaded;
    try {
      await useWordList.getState().load();
    } catch {
      // Handled by !loaded check below.
    }
    if (!useWordList.getState().loaded) {
      setStatusMsg(saveFailedMsg());
      return;
    }
    if (wasLoaded) {
      await flushCurrentEdits(draftProfileIdRef.current);
    }
    const state = useWordList.getState();
    const targetId = wasLoaded ? draftProfileIdRef.current : state.activeProfileId;
    const fresh = state.profiles.find((p) => p.id === targetId)
      ?? state.profiles.find((p) => p.id === state.activeProfileId)
      ?? state.profiles[0];
    if (!fresh) return;
    const payload = {
      name: nameOf(fresh),
      background: fresh.background,
      entries: fresh.entries,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = nameOf(fresh).toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, '-').replace(/^-|-$/g, '') || 'meeting-glossary';
    a.download = `${slug}.json`;
    a.click();
    // Revoked a moment later: some browsers start reading the blob only after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ownerProfileId = draftProfileIdRef.current;
    const snapshotRows = rows;
    const snapshotBg = backgroundDraft;
    try {
      const raw = await file.text();
      const parsed = parseImportedGlossary(raw);
      await flushCurrentEdits(ownerProfileId, snapshotRows, snapshotBg);
      const fallbackName = file.name.replace(/\.json$/i, '');
      const { profile: created, saved } = await useWordList.getState().importProfile({
        name: parsed.name?.trim() || fallbackName,
        background: parsed.background,
        entries: parsed.entries,
      });
      setStatusMsg(saved
        ? {
          kind: 'ok',
          text: t('settingsPage.wordList.profile.imported', 'Imported "{{name}}" ({{count}}).', {
            name: created.name,
            count: created.entries.length,
          }),
        }
        : saveFailedMsg());
    } catch {
      setStatusMsg({
        kind: 'err',
        text: t('settingsPage.wordList.profile.importError', 'Could not import file. Expected a valid JSON glossary file.'),
      });
    }
  };

  const byModel = t('settingsPage.wordList.byModel', 'Depends on model');
  const columnName: Record<string, string> = {
    terms: t('settingsPage.wordList.written', 'Written as'),
    translations: t('settingsPage.wordList.translation', 'Translation'),
    heardAs: t('settingsPage.wordList.heardAs', 'Often heard as'),
    background: t('settingsPage.wordList.background', 'Session background'),
  };

  return (
    <div className="settings-category words-category">
      <div className="words-category__profiles">
        <div className="words-category__profiles-head">
          <label htmlFor="meeting-profile-select" className="words-category__profiles-label">
            {t('settingsPage.wordList.profile.label', 'Glossary profile')}
          </label>
          <select
            id="meeting-profile-select"
            className="words-category__profile-select"
            value={activeProfileId}
            disabled={locked}
            onChange={(e) => void handleSelectProfile(e.target.value)}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {nameOf(p)} ({p.id === activeProfileId ? entries.length : p.entries.length})
              </option>
            ))}
          </select>
        </div>

        <div className="words-category__profile-actions">
          <button type="button" className="model-row__btn" disabled={locked} onClick={openCreateProfile}>
            <Plus size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.new', 'New')}
          </button>
          <button type="button" className="model-row__btn" disabled={locked} onClick={openRenameProfile}>
            <Pencil size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.rename', 'Rename')}
          </button>
          <button type="button" className="model-row__btn" disabled={locked} onClick={() => void handleDuplicate()}>
            <Copy size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.duplicate', 'Duplicate')}
          </button>
          <button
            type="button"
            className="model-row__btn"
            disabled={locked || profiles.length <= 1}
            aria-expanded={confirmingDelete}
            onClick={() => { setNameModalMode(null); setStatusMsg(null); setConfirmingDelete(true); }}
          >
            <Trash2 size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.delete', 'Delete')}
          </button>
          <button type="button" className="model-row__btn" disabled={locked} onClick={() => fileInputRef.current?.click()}>
            <Upload size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.import', 'Import')}
          </button>
          <button type="button" className="model-row__btn" onClick={() => void handleExport()}>
            <Download size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.export', 'Export')}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => void handleImportFile(e)}
          />
        </div>

        {nameModalMode && (
          <div className="words-category__profile-editor">
            <FormInput
              aria-label={
                nameModalMode === 'create'
                  ? t('settingsPage.wordList.profile.newAria', 'New glossary profile name')
                  : t('settingsPage.wordList.profile.renameAria', 'Rename glossary profile')
              }
              placeholder={t('settingsPage.wordList.profile.namePlaceholder', 'e.g. Weekly sync')}
              value={profileNameInput}
              disabled={locked}
              autoFocus
              onChange={(e) => setProfileNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitProfileName();
                if (e.key === 'Escape') setNameModalMode(null);
              }}
            />
            <button type="button" className="model-row__btn" disabled={locked || !profileNameInput.trim()} onClick={() => void submitProfileName()}>
              <Check size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.save', 'Save')}
            </button>
            <button type="button" className="model-row__btn" onClick={() => setNameModalMode(null)}>
              <X size={13} aria-hidden="true" /> {t('common.cancel', 'Cancel')}
            </button>
          </div>
        )}

        {confirmingDelete && activeProfile && (
          <div className="words-category__profile-editor words-category__profile-confirm" role="alert">
            <span className="words-category__profile-confirm-text">
              {t('settingsPage.wordList.profile.confirmDelete', 'Delete "{{name}}"? Its words and background cannot be brought back.', { name: nameOf(activeProfile) })}
            </span>
            <button type="button" className="model-row__btn words-category__profile-confirm-delete" disabled={locked} onClick={() => void handleDelete()}>
              <Trash2 size={13} aria-hidden="true" /> {t('settingsPage.wordList.profile.delete', 'Delete')}
            </button>
            <button type="button" className="model-row__btn" onClick={() => setConfirmingDelete(false)}>
              <X size={13} aria-hidden="true" /> {t('common.cancel', 'Cancel')}
            </button>
          </div>
        )}

        {statusMsg && (
          <div className={`words-category__status words-category__status--${statusMsg.kind}`}>
            {statusMsg.text}
          </div>
        )}
      </div>

      <p className="words-category__hint">
        {t('settingsPage.wordList.hint', 'Names and terms for every service, sent at the start of each session. Each service gets the columns it has a place for.')}
      </p>

      <table className="words-category__table">
        <thead>
          <tr>
            <th scope="col">{columnName.terms}</th>
            <th scope="col">{columnName.translations}</th>
            <th scope="col">{columnName.heardAs}</th>
            <th scope="col"><span className="visually-hidden">{t('settingsPage.wordList.remove', 'Remove')}</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {(['written', 'translation', 'heardAs'] as const).map((field) => (
                <td key={field}>
                  <FormInput
                    aria-label={`${field === 'written' ? columnName.terms : field === 'translation' ? columnName.translations : columnName.heardAs} ${i + 1}`}
                    value={r[field]} disabled={locked} spellCheck={false}
                    onChange={(e) => edit(i, field, e.target.value)} onBlur={() => save(rows)}
                  />
                </td>
              ))}
              <td>
                <button type="button" className="model-row__btn" disabled={locked} aria-label={`${t('settingsPage.wordList.remove', 'Remove')} ${i + 1}`}
                  onClick={() => save(rows.filter((_, k) => k !== i))}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="model-row__btn words-category__add" disabled={locked}
        onClick={() => setRows([...rows, { written: '', translation: '', heardAs: '' }])}>
        <Plus size={14} aria-hidden="true" /> {t('settingsPage.wordList.addRow', 'Add a row')}
      </button>

      <div className="words-category__paste">
        <label htmlFor="words-paste">{t('settingsPage.wordList.paste', 'Paste several: one per line, "written" or "written = translation"')}</label>
        <textarea id="words-paste" rows={3} value={pasted} disabled={locked} spellCheck={false} onChange={(e) => setPasted(e.target.value)} />
        <button type="button" className="model-row__btn" disabled={locked || !pasted.trim()} onClick={() => void addPasted()}>
          {t('settingsPage.wordList.addPasted', 'Add these')}
        </button>
      </div>

      <div className="words-category__background">
        <label htmlFor="words-background">{columnName.background}</label>
        <small>{t('settingsPage.wordList.backgroundHint', 'What the session is about: an agenda, a topic, who takes part.')}</small>
        <textarea id="words-background" rows={4} value={backgroundDraft} disabled={locked}
          onChange={(e) => setBackgroundDraft(e.target.value)} onBlur={() => void useWordList.getState().setBackground(backgroundDraft, draftProfileIdRef.current)} />
      </div>

      <table className="words-category__usage">
        <caption>{t('settingsPage.wordList.usage', 'Which services use what')}</caption>
        <thead>
          <tr><th scope="col">{t('settingsPage.wordList.service', 'Service')}</th>{Object.values(columnName).map((c) => <th scope="col" key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {Object.entries(WORD_LIMITS).map(([id, limit]) => (
            <tr key={id}>
              <th scope="row">{SERVICE_NAMES[id] ?? (id === 'text_model'
                // One row for the three text models: each by its own name.
                ? TEXT_MODEL_PROVIDERS.map((p) => t(`providers.${p}.name`, p)).join(', ')
                : t('settingsPage.wordList.thisDevice', 'This device'))}</th>
              {(['terms', 'translations', 'heardAs', 'background'] as const).map((c) => (
                <td key={c}>{!limit.columns.includes(c) ? '—' : limit.byModel?.includes(c) ? byModel : '✓'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <small className="words-category__others">
        {t('settingsPage.wordList.byModelNote', 'Depends on model: Gemini Live takes the terms with gemini-3.8-live only; this device reads the list with its large language model translators only.')}
      </small>
      <small className="words-category__others">
        {t('settingsPage.wordList.others', 'OpenAI Translate, OpenAI Live and Palabra have no place for a word list; they get none.')}
      </small>
    </div>
  );
}
