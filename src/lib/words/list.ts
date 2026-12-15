// src/lib/words/list.ts
//
// Named meeting glossary & session background profiles (extending spec §9).
// Each profile holds its own name, session background, and word list entries
// (written as, translation, often heard as). The active profile's `entries`
// and `background` are exposed directly on the store so every provider builder,
// session hook, and notes workflow continues to read them seamlessly.
// Legacy single-list storage (`WORDS_KEY` / `BACKGROUND_KEY`) is migrated into
// the Default profile automatically on first load.
import { create } from 'zustand';
import { HEARD_AS_SEPARATOR } from './forService';
import type { WordEntry } from './entry';
import { persistSetting } from '../../services/persistSetting';
import { ServiceFactory } from '../../services/ServiceFactory';

export const WORDS_KEY = 'settings.words';
export const BACKGROUND_KEY = 'settings.sessionBackground';
export const MEETING_PROFILES_KEY = 'settings.meetingGlossaries';

export type { WordEntry } from './entry';

export interface MeetingGlossaryProfile {
  id: string;
  name: string;
  background: string;
  entries: WordEntry[];
  updatedAt: number;
}

interface StoredWords { version: 1; entries: WordEntry[] }

interface StoredMeetingProfiles {
  version: 1;
  activeId: string;
  profiles: MeetingGlossaryProfile[];
}

const DEFAULT_PROFILE_ID = 'default';
const DEFAULT_PROFILE_NAME = 'Default';

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function makeProfileId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `meeting-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** "Often heard as" forms joined, each once. */
function joinHeard(...values: Array<string | undefined>): string {
  const all = values.filter((h): h is string => !!h).flatMap((h) => h.split(HEARD_AS_SEPARATOR).map((x) => x.trim())).filter(Boolean);
  return [...new Set(all)].join(', ');
}

/**
 * The entries as the list keeps them: cells trimmed, an entry with nothing written dropped, empty optional cells
 * left out, and the same written form with the same translation kept once, with the "often heard as" of each. What
 * is typed inside a cell (commas, `=`, line breaks) is kept as typed: each service's sender escapes it for that service.
 */
export function normaliseEntries(raw: unknown): WordEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: WordEntry[] = [];
  const at = new Map<string, number>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const written = text(r.written);
    if (!written) continue;
    const translation = text(r.translation);
    const heardAs = text(r.heardAs);
    const key = JSON.stringify([written, translation]);
    const known = at.get(key);
    if (known !== undefined) {
      const joined = joinHeard(out[known].heardAs, heardAs);
      if (joined) out[known] = { ...out[known], heardAs: joined };
      continue;
    }
    at.set(key, out.length);
    out.push({ written, ...(translation ? { translation } : {}), ...(heardAs ? { heardAs } : {}) });
  }
  return out;
}

function normaliseProfile(raw: unknown): MeetingGlossaryProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = text(r.id);
  const name = text(r.name);
  if (!id || !name) return null;
  return {
    id,
    name,
    background: typeof r.background === 'string' ? r.background : '',
    entries: normaliseEntries(r.entries),
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
}

/**
 * The name a profile is shown by. The profile every list starts with is stored as "Default" (English, as written
 * before any interface language is known); until the user renames it, the interface shows it in its own language.
 */
export function profileDisplayName(profile: { id: string; name: string }, defaultName: string): string {
  return profile.id === DEFAULT_PROFILE_ID && profile.name === DEFAULT_PROFILE_NAME ? defaultName : profile.name;
}

function makeDefaultProfile(entries: WordEntry[] = [], background = ''): MeetingGlossaryProfile {
  return {
    id: DEFAULT_PROFILE_ID,
    name: DEFAULT_PROFILE_NAME,
    background,
    entries,
    updatedAt: Date.now(),
  };
}

export async function loadWordList(): Promise<WordEntry[]> {
  const value = await ServiceFactory.getSettingsService().getSetting<unknown>(WORDS_KEY, null);
  if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== 1) return [];
  return normaliseEntries((value as StoredWords).entries);
}

export function saveWordList(entries: readonly WordEntry[]): Promise<boolean> {
  const value: StoredWords = { version: 1, entries: normaliseEntries(entries) };
  return persistSetting(WORDS_KEY, value);
}

function persistProfiles(activeId: string, profiles: readonly MeetingGlossaryProfile[]): Promise<boolean> {
  const active = profiles.find((p) => p.id === activeId) ?? profiles[0];
  const payload: StoredMeetingProfiles = {
    version: 1,
    activeId: active.id,
    profiles: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      background: p.background,
      entries: normaliseEntries(p.entries),
      updatedAt: p.updatedAt,
    })),
  };
  return persistSetting(MEETING_PROFILES_KEY, payload);
}

export interface ProfileSaveResult {
  profile: MeetingGlossaryProfile;
  saved: boolean;
}

export interface WordListStore {
  profiles: MeetingGlossaryProfile[];
  activeProfileId: string;
  entries: WordEntry[];
  background: string;
  loaded: boolean;
  load(): Promise<void>;
  setEntries(entries: readonly WordEntry[], profileId?: string): Promise<boolean>;
  setBackground(background: string, profileId?: string): Promise<boolean>;
  selectProfile(id: string): Promise<boolean>;
  createProfile(name: string, seed?: { background?: string; entries?: readonly WordEntry[] }): Promise<ProfileSaveResult>;
  renameProfile(id: string, name: string): Promise<boolean>;
  /** A copy of the profile, made active; `name` defaults to the source's stored name with " (Copy)". */
  duplicateProfile(id: string, name?: string): Promise<ProfileSaveResult | null>;
  deleteProfile(id: string): Promise<boolean>;
  importProfile(payload: { name?: string; background?: string; entries?: readonly WordEntry[] }): Promise<ProfileSaveResult>;
}

const initialProfile = makeDefaultProfile();
let inFlightLoad: Promise<void> | null = null;

export const useWordList = create<WordListStore>()((set, get) => {
  const withHydrated = <T,>(fn: () => Promise<T>): Promise<T> => {
    if (!get().loaded || inFlightLoad) {
      return get().load().then(fn);
    }
    return fn();
  };

  return {
    profiles: [initialProfile],
    activeProfileId: initialProfile.id,
    entries: [],
    background: '',
    loaded: false,

    load() {
      if (inFlightLoad) return inFlightLoad;
      if (get().loaded) return Promise.resolve();
      let current: Promise<void> | null = null;
      const promise = (async () => {
        try {
          const settingsService = ServiceFactory.getSettingsService();
          const storedProfiles = await settingsService.getSetting<unknown>(MEETING_PROFILES_KEY, null);
          if (
            storedProfiles &&
            typeof storedProfiles === 'object' &&
            (storedProfiles as { version?: unknown }).version === 1 &&
            Array.isArray((storedProfiles as StoredMeetingProfiles).profiles)
          ) {
            const seen = new Set<string>();
            const parsed: MeetingGlossaryProfile[] = [];
            for (const raw of (storedProfiles as StoredMeetingProfiles).profiles) {
              const profile = normaliseProfile(raw);
              if (profile && !seen.has(profile.id)) {
                seen.add(profile.id);
                parsed.push(profile);
              }
            }
            if (parsed.length > 0) {
              const storedActiveId = (storedProfiles as StoredMeetingProfiles).activeId;
              const active = parsed.find((p) => p.id === storedActiveId) ?? parsed[0];
              set({
                profiles: parsed,
                activeProfileId: active.id,
                entries: active.entries,
                background: active.background,
                loaded: true,
              });
              return;
            }
          }

          // Migrate legacy single word list + session background into the Default profile.
          const [entries, background] = await Promise.all([
            loadWordList(),
            settingsService.getSetting<unknown>(BACKGROUND_KEY, ''),
          ]);
          const bg = typeof background === 'string' ? background : '';
          const migrated = makeDefaultProfile(entries, bg);
          set({
            profiles: [migrated],
            activeProfileId: migrated.id,
            entries: migrated.entries,
            background: migrated.background,
            loaded: true,
          });
        } finally {
          if (inFlightLoad === current) inFlightLoad = null;
        }
      })();
      current = promise;
      inFlightLoad = promise;
      return promise;
    },

    setEntries(entries, profileId) {
      return withHydrated(() => {
        const kept = normaliseEntries(entries);
        const { profiles, activeProfileId } = get();
        const now = Date.now();
        const requestedId = profileId ?? activeProfileId;
        const hasTarget = profiles.some((p) => p.id === requestedId);
        if (profileId && !hasTarget) return Promise.resolve(false);
        const base = hasTarget ? profiles : [makeDefaultProfile(), ...profiles];
        const targetId = hasTarget ? requestedId : base[0].id;
        const nextProfiles = base.map((p) =>
          p.id === targetId ? { ...p, entries: kept, updatedAt: now } : p,
        );
        const nextActiveId = profileId ? activeProfileId : targetId;
        const patch: Partial<WordListStore> = { profiles: nextProfiles };
        if (!profileId) {
          patch.activeProfileId = targetId;
          patch.entries = kept;
        } else if (targetId === activeProfileId) {
          patch.entries = kept;
        }
        set(patch);
        return persistProfiles(nextActiveId, nextProfiles);
      });
    },

    setBackground(background, profileId) {
      return withHydrated(() => {
        const { profiles, activeProfileId } = get();
        const now = Date.now();
        const requestedId = profileId ?? activeProfileId;
        const hasTarget = profiles.some((p) => p.id === requestedId);
        if (profileId && !hasTarget) return Promise.resolve(false);
        const base = hasTarget ? profiles : [makeDefaultProfile(), ...profiles];
        const targetId = hasTarget ? requestedId : base[0].id;
        const nextProfiles = base.map((p) =>
          p.id === targetId ? { ...p, background, updatedAt: now } : p,
        );
        const nextActiveId = profileId ? activeProfileId : targetId;
        const patch: Partial<WordListStore> = { profiles: nextProfiles };
        if (!profileId) {
          patch.activeProfileId = targetId;
          patch.background = background;
        } else if (targetId === activeProfileId) {
          patch.background = background;
        }
        set(patch);
        return persistProfiles(nextActiveId, nextProfiles);
      });
    },

    selectProfile(id) {
      return withHydrated(() => {
        const { profiles } = get();
        const target = profiles.find((p) => p.id === id);
        if (!target) return Promise.resolve(false);
        set({
          activeProfileId: target.id,
          entries: target.entries,
          background: target.background,
        });
        return persistProfiles(target.id, profiles);
      });
    },

    createProfile(name, seed) {
      return withHydrated(async () => {
        const trimmed = name.trim() || `Meeting ${get().profiles.length + 1}`;
        const created: MeetingGlossaryProfile = {
          id: makeProfileId(),
          name: trimmed,
          background: seed?.background ?? '',
          entries: normaliseEntries(seed?.entries ?? []),
          updatedAt: Date.now(),
        };
        const nextProfiles = [...get().profiles, created];
        set({
          profiles: nextProfiles,
          activeProfileId: created.id,
          entries: created.entries,
          background: created.background,
        });
        const saved = await persistProfiles(created.id, nextProfiles);
        return { profile: created, saved };
      });
    },

    renameProfile(id, name) {
      const trimmed = name.trim();
      if (!trimmed) return Promise.resolve(false);
      return withHydrated(() => {
        const { profiles, activeProfileId } = get();
        if (!profiles.some((p) => p.id === id)) return Promise.resolve(false);
        const now = Date.now();
        const nextProfiles = profiles.map((p) =>
          p.id === id ? { ...p, name: trimmed, updatedAt: now } : p,
        );
        set({ profiles: nextProfiles });
        return persistProfiles(activeProfileId, nextProfiles);
      });
    },

    duplicateProfile(id, name) {
      return withHydrated(async () => {
        const source = get().profiles.find((p) => p.id === id);
        if (!source) return null;
        return get().createProfile(name?.trim() || `${source.name} (Copy)`, {
          background: source.background,
          entries: source.entries,
        });
      });
    },

    deleteProfile(id) {
      return withHydrated(() => {
        const { profiles, activeProfileId } = get();
        if (profiles.length <= 1) return Promise.resolve(false);
        const nextProfiles = profiles.filter((p) => p.id !== id);
        if (nextProfiles.length === profiles.length) return Promise.resolve(false);
        const nextActive = nextProfiles.find((p) => p.id === activeProfileId) ?? nextProfiles[0];
        set({
          profiles: nextProfiles,
          activeProfileId: nextActive.id,
          entries: nextActive.entries,
          background: nextActive.background,
        });
        return persistProfiles(nextActive.id, nextProfiles);
      });
    },

    importProfile(payload) {
      return withHydrated(async () => {
        const name = text(payload.name) || `Imported Meeting ${get().profiles.length + 1}`;
        const background = typeof payload.background === 'string' ? payload.background : '';
        const entries = normaliseEntries(payload.entries ?? []);
        return get().createProfile(name, { background, entries });
      });
    },
  };
});

/**
 * One entry into a list: appended, or into the entry already written that way: a translation given replaces the one
 * there (the user's latest word on it), and the "often heard as" forms are joined.
 */
function merged(entries: readonly WordEntry[], added: WordEntry): WordEntry[] {
  const at = entries.findIndex((e) => e.written === added.written);
  if (at < 0) return [...entries, added];
  const known = entries[at];
  const heardAs = joinHeard(known.heardAs, added.heardAs);
  const translation = added.translation || known.translation;
  const one: WordEntry = {
    written: known.written,
    ...(translation ? { translation } : {}),
    ...(heardAs ? { heardAs } : {}),
  };
  return entries.map((e, i) => (i === at ? one : e));
}

/** Adds entries, each appended or merged into the one already written that way, with one write. */
export function addWords(entries: readonly WordEntry[]): Promise<boolean> {
  const added = normaliseEntries(entries);
  if (added.length === 0) return Promise.resolve(false);
  const apply = () => useWordList.getState().setEntries(added.reduce(merged, useWordList.getState().entries));
  if (!useWordList.getState().loaded || inFlightLoad) {
    return useWordList.getState().load().then(apply);
  }
  return apply();
}

/** Adds one entry: appended, or merged into the entry already written that way. */
export function addWord(entry: WordEntry): Promise<boolean> {
  return addWords([entry]);
}
