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
import { describeCause, reportWarning } from '../diagnostics/report';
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
  /** True while the auto-created default profile has never been renamed by the user. */
  isDefaultName?: boolean;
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
    ...(typeof r.isDefaultName === 'boolean' ? { isDefaultName: r.isDefaultName } : {}),
  };
}

function parseStoredProfiles(raw: unknown): { activeId: string; profiles: MeetingGlossaryProfile[] } | null {
  if (
    !raw
    || typeof raw !== 'object'
    || (raw as { version?: unknown }).version !== 1
    || !Array.isArray((raw as StoredMeetingProfiles).profiles)
  ) {
    return null;
  }
  const seen = new Set<string>();
  const parsed: MeetingGlossaryProfile[] = [];
  for (const item of (raw as StoredMeetingProfiles).profiles) {
    const profile = normaliseProfile(item);
    if (profile && !seen.has(profile.id)) {
      seen.add(profile.id);
      parsed.push(profile);
    }
  }
  if (parsed.length === 0) return null;
  const storedActiveId = (raw as StoredMeetingProfiles).activeId;
  const active = parsed.find((p) => p.id === storedActiveId) ?? parsed[0];
  return { activeId: active.id, profiles: parsed };
}

function parseLegacyWords(raw: unknown): WordEntry[] {
  if (!raw || typeof raw !== 'object' || (raw as { version?: unknown }).version !== 1) return [];
  return normaliseEntries((raw as StoredWords).entries);
}

/**
 * The name a profile is shown by. The profile every list starts with is stored as "Default" (English, as written
 * before any interface language is known); until the user renames it, the interface shows it in its own language.
 * Once renamed (even back to literal "Default"), `isDefaultName` is cleared to `false` so the chosen name sticks.
 */
export function profileDisplayName(
  profile: { id: string; name: string; isDefaultName?: boolean },
  defaultName: string,
): string {
  const useLocalisedDefault =
    profile.isDefaultName === true
    || (profile.id === DEFAULT_PROFILE_ID && profile.isDefaultName !== false && profile.name === DEFAULT_PROFILE_NAME);
  return useLocalisedDefault ? defaultName : profile.name;
}

function makeDefaultProfile(entries: WordEntry[] = [], background = ''): MeetingGlossaryProfile {
  return {
    id: DEFAULT_PROFILE_ID,
    name: DEFAULT_PROFILE_NAME,
    background,
    entries,
    updatedAt: Date.now(),
    isDefaultName: true,
  };
}

export async function loadWordList(): Promise<WordEntry[]> {
  const value = await ServiceFactory.getSettingsService().getSetting<unknown>(WORDS_KEY, null);
  return parseLegacyWords(value);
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
      ...(typeof p.isDefaultName === 'boolean' ? { isDefaultName: p.isDefaultName } : {}),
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
let writeChain: Promise<void> = Promise.resolve();
let mutationSeq = 0;

function serializeWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task);
  writeChain = run.then(() => undefined, () => undefined);
  return run;
}

function inMemoryProfiles(state: WordListStore): MeetingGlossaryProfile[] {
  const hasActive = state.profiles.some((p) => p.id === state.activeProfileId);
  if (!hasActive) {
    return [makeDefaultProfile(state.entries, state.background), ...state.profiles];
  }
  return state.profiles.map((p) =>
    p.id === state.activeProfileId
      ? { ...p, entries: state.entries, background: state.background }
      : p,
  );
}

async function readFreshProfiles(): Promise<{ activeId: string; profiles: MeetingGlossaryProfile[]; fromStorage: boolean }> {
  const settingsService = ServiceFactory.getSettingsService();
  const raw = await settingsService.getSetting<unknown>(MEETING_PROFILES_KEY, null, { strict: true });
  const parsed = parseStoredProfiles(raw);
  if (parsed) return { ...parsed, fromStorage: true };
  const state = useWordList.getState();
  const profiles = inMemoryProfiles(state);
  const active = profiles.find((p) => p.id === state.activeProfileId) ?? profiles[0];
  return { activeId: active.id, profiles, fromStorage: false };
}

async function ensureHydrated(): Promise<boolean> {
  const state = useWordList.getState();
  if (!state.loaded || inFlightLoad) {
    try {
      await state.load();
    } catch {
      return false;
    }
  }
  return useWordList.getState().loaded;
}

function makeUnsavedProfile(
  name: string,
  seed?: { background?: string; entries?: readonly WordEntry[] },
): MeetingGlossaryProfile {
  return {
    id: makeProfileId(),
    name,
    background: seed?.background ?? '',
    entries: normaliseEntries(seed?.entries ?? []),
    updatedAt: Date.now(),
  };
}

function applyExternalProfiles(raw: unknown): void {
  const parsed = parseStoredProfiles(raw);
  if (!parsed) return;
  const active = parsed.profiles.find((p) => p.id === parsed.activeId) ?? parsed.profiles[0];
  useWordList.setState({
    profiles: parsed.profiles,
    activeProfileId: active.id,
    entries: active.entries,
    background: active.background,
    loaded: true,
  });
}

const attachedChromeStorage = new WeakSet<object>();
let windowStorageSyncAttached = false;

function ensureExternalStorageSync(): void {
  // @ts-ignore - Chrome API is defined in global scope for extensions
  const onChanged = typeof chrome !== 'undefined' ? chrome?.storage?.onChanged : undefined;
  if (onChanged && typeof onChanged.addListener === 'function' && !attachedChromeStorage.has(onChanged)) {
    attachedChromeStorage.add(onChanged);
    onChanged.addListener((changes: Record<string, { newValue?: unknown }>, areaName: string) => {
      if (areaName !== 'local') return;
      const change = changes[MEETING_PROFILES_KEY];
      if (!change || change.newValue === undefined) return;
      applyExternalProfiles(change.newValue);
    });
  }
  if (!windowStorageSyncAttached && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    windowStorageSyncAttached = true;
    window.addEventListener('storage', (e: StorageEvent) => {
      if (e.key !== MEETING_PROFILES_KEY || !e.newValue) return;
      try {
        applyExternalProfiles(JSON.parse(e.newValue));
      } catch {
        // Ignore malformed cross-window payloads.
      }
    });
  }
}

export const useWordList = create<WordListStore>()((set, get) => {
  const commitProfileCreate = async (
    nameBuilder: (baseProfiles: readonly MeetingGlossaryProfile[]) => string,
    seed?: { background?: string; entries?: readonly WordEntry[] },
  ): Promise<ProfileSaveResult> => {
    const mySeq = ++mutationSeq;
    return serializeWrite(async () => {
      if (!(await ensureHydrated())) {
        const fallback = makeUnsavedProfile(nameBuilder(get().profiles), seed);
        return { profile: fallback, saved: false };
      }
      let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
      try {
        fresh = await readFreshProfiles();
      } catch (error) {
        reportWarning('WordList', `Could not read meeting glossaries before creating profile: ${describeCause(error)}`, {
          cause: error,
          dedupeKey: 'wordlist.read-before-write',
        });
        const fallback = makeUnsavedProfile(nameBuilder(get().profiles), seed);
        return { profile: fallback, saved: false };
      }
      const created = makeUnsavedProfile(nameBuilder(fresh.profiles), seed);
      const nextProfiles = [...fresh.profiles, created];
      const saved = await persistProfiles(created.id, nextProfiles);
      if (saved && mySeq === mutationSeq) {
        set({
          profiles: nextProfiles,
          activeProfileId: created.id,
          entries: created.entries,
          background: created.background,
        });
      }
      return { profile: created, saved };
    });
  };

  return {
    profiles: [initialProfile],
    activeProfileId: initialProfile.id,
    entries: [],
    background: '',
    loaded: false,

    load() {
      ensureExternalStorageSync();
      if (inFlightLoad) return inFlightLoad;
      if (get().loaded) return Promise.resolve();
      let current: Promise<void> | null = null;
      const promise = (async () => {
        try {
          const settingsService = ServiceFactory.getSettingsService();
          const storedProfiles = await settingsService.getSetting<unknown>(MEETING_PROFILES_KEY, null, { strict: true });
          const parsed = parseStoredProfiles(storedProfiles);
          if (parsed) {
            const active = parsed.profiles.find((p) => p.id === parsed.activeId) ?? parsed.profiles[0];
            set({
              profiles: parsed.profiles,
              activeProfileId: active.id,
              entries: active.entries,
              background: active.background,
              loaded: true,
            });
            return;
          }

          // Migrate legacy single word list + session background into the Default profile
          // only once the strict read confirms MEETING_PROFILES_KEY is absent.
          const [rawWords, rawBackground] = await Promise.all([
            settingsService.getSetting<unknown>(WORDS_KEY, null, { strict: true }),
            settingsService.getSetting<unknown>(BACKGROUND_KEY, '', { strict: true }),
          ]);
          const entries = parseLegacyWords(rawWords);
          const bg = typeof rawBackground === 'string' ? rawBackground : '';
          const migrated = makeDefaultProfile(entries, bg);
          set({
            profiles: [migrated],
            activeProfileId: migrated.id,
            entries: migrated.entries,
            background: migrated.background,
            loaded: true,
          });
        } catch (error) {
          // Leave loaded: false and do not migrate or overwrite storage so a later call can retry.
          reportWarning('WordList', `Could not load meeting glossaries: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.load',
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
      const kept = normaliseEntries(entries);
      const mySeq = ++mutationSeq;
      const canApplyOptimistically = get().loaded && !inFlightLoad;
      let prevSnapshot: Pick<WordListStore, 'profiles' | 'activeProfileId' | 'entries' | 'background'> | null = null;
      let optimisticActiveId = get().activeProfileId;

      if (canApplyOptimistically) {
        const state = get();
        const base = inMemoryProfiles(state);
        const requestedId = profileId ?? state.activeProfileId;
        const hasTarget = base.some((p) => p.id === requestedId);
        if (profileId && !hasTarget) return Promise.resolve(false);
        prevSnapshot = {
          profiles: state.profiles,
          activeProfileId: state.activeProfileId,
          entries: state.entries,
          background: state.background,
        };
        const targetId = hasTarget ? requestedId : base[0].id;
        optimisticActiveId = profileId ? state.activeProfileId : targetId;
        const now = Date.now();
        const nextProfiles = base.map((p) =>
          p.id === targetId ? { ...p, entries: kept, updatedAt: now } : p,
        );
        const patch: Partial<WordListStore> = { profiles: nextProfiles };
        if (!profileId) {
          patch.activeProfileId = targetId;
          patch.entries = kept;
        } else if (targetId === state.activeProfileId) {
          patch.entries = kept;
        }
        set(patch);
      }

      return serializeWrite(async () => {
        if (!(await ensureHydrated())) return false;
        let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
        try {
          fresh = await readFreshProfiles();
        } catch (error) {
          reportWarning('WordList', `Could not read meeting glossaries before saving entries: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.read-before-write',
          });
          if (prevSnapshot && mySeq === mutationSeq) set(prevSnapshot);
          return false;
        }

        const localState = get();
        const requestedId = profileId ?? (canApplyOptimistically ? optimisticActiveId : localState.activeProfileId);
        const hasTarget = fresh.profiles.some((p) => p.id === requestedId);
        if (profileId && !hasTarget) {
          if (mySeq === mutationSeq) {
            const active = fresh.profiles.find((p) => p.id === localState.activeProfileId)
              ?? fresh.profiles.find((p) => p.id === fresh.activeId)
              ?? fresh.profiles[0];
            set({
              profiles: fresh.profiles,
              activeProfileId: active.id,
              entries: active.entries,
              background: active.background,
            });
          }
          return false;
        }
        const targetId = hasTarget ? requestedId : fresh.profiles[0].id;
        const now = Date.now();
        const nextProfiles = fresh.profiles.map((p) =>
          p.id === targetId ? { ...p, entries: kept, updatedAt: now } : p,
        );
        const desiredActiveId = profileId
          ? (nextProfiles.some((p) => p.id === fresh.activeId) ? fresh.activeId : nextProfiles[0].id)
          : targetId;
        const saved = await persistProfiles(desiredActiveId, nextProfiles);
        if (saved && mySeq === mutationSeq) {
          const active = nextProfiles.find((p) => p.id === (profileId ? localState.activeProfileId : targetId))
            ?? nextProfiles.find((p) => p.id === desiredActiveId)
            ?? nextProfiles[0];
          set({
            profiles: nextProfiles,
            activeProfileId: active.id,
            entries: active.entries,
            background: active.background,
          });
        }
        return saved;
      });
    },

    setBackground(background, profileId) {
      const mySeq = ++mutationSeq;
      const canApplyOptimistically = get().loaded && !inFlightLoad;
      let prevSnapshot: Pick<WordListStore, 'profiles' | 'activeProfileId' | 'entries' | 'background'> | null = null;
      let optimisticActiveId = get().activeProfileId;

      if (canApplyOptimistically) {
        const state = get();
        const base = inMemoryProfiles(state);
        const requestedId = profileId ?? state.activeProfileId;
        const hasTarget = base.some((p) => p.id === requestedId);
        if (profileId && !hasTarget) return Promise.resolve(false);
        prevSnapshot = {
          profiles: state.profiles,
          activeProfileId: state.activeProfileId,
          entries: state.entries,
          background: state.background,
        };
        const targetId = hasTarget ? requestedId : base[0].id;
        optimisticActiveId = profileId ? state.activeProfileId : targetId;
        const now = Date.now();
        const nextProfiles = base.map((p) =>
          p.id === targetId ? { ...p, background, updatedAt: now } : p,
        );
        const patch: Partial<WordListStore> = { profiles: nextProfiles };
        if (!profileId) {
          patch.activeProfileId = targetId;
          patch.background = background;
        } else if (targetId === state.activeProfileId) {
          patch.background = background;
        }
        set(patch);
      }

      return serializeWrite(async () => {
        if (!(await ensureHydrated())) return false;
        let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
        try {
          fresh = await readFreshProfiles();
        } catch (error) {
          reportWarning('WordList', `Could not read meeting glossaries before saving background: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.read-before-write',
          });
          if (prevSnapshot && mySeq === mutationSeq) set(prevSnapshot);
          return false;
        }

        const localState = get();
        const requestedId = profileId ?? (canApplyOptimistically ? optimisticActiveId : localState.activeProfileId);
        const hasTarget = fresh.profiles.some((p) => p.id === requestedId);
        if (profileId && !hasTarget) {
          if (mySeq === mutationSeq) {
            const active = fresh.profiles.find((p) => p.id === localState.activeProfileId)
              ?? fresh.profiles.find((p) => p.id === fresh.activeId)
              ?? fresh.profiles[0];
            set({
              profiles: fresh.profiles,
              activeProfileId: active.id,
              entries: active.entries,
              background: active.background,
            });
          }
          return false;
        }
        const targetId = hasTarget ? requestedId : fresh.profiles[0].id;
        const now = Date.now();
        const nextProfiles = fresh.profiles.map((p) =>
          p.id === targetId ? { ...p, background, updatedAt: now } : p,
        );
        const desiredActiveId = profileId
          ? (nextProfiles.some((p) => p.id === fresh.activeId) ? fresh.activeId : nextProfiles[0].id)
          : targetId;
        const saved = await persistProfiles(desiredActiveId, nextProfiles);
        if (saved && mySeq === mutationSeq) {
          const active = nextProfiles.find((p) => p.id === (profileId ? localState.activeProfileId : targetId))
            ?? nextProfiles.find((p) => p.id === desiredActiveId)
            ?? nextProfiles[0];
          set({
            profiles: nextProfiles,
            activeProfileId: active.id,
            entries: active.entries,
            background: active.background,
          });
        }
        return saved;
      });
    },

    selectProfile(id) {
      const mySeq = ++mutationSeq;
      return serializeWrite(async () => {
        if (!(await ensureHydrated())) return false;
        let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
        try {
          fresh = await readFreshProfiles();
        } catch (error) {
          reportWarning('WordList', `Could not read meeting glossaries before switching profile: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.read-before-write',
          });
          return false;
        }
        const target = fresh.profiles.find((p) => p.id === id);
        if (!target) {
          if (mySeq === mutationSeq) {
            const fallback = fresh.profiles.find((p) => p.id === fresh.activeId) ?? fresh.profiles[0];
            set({
              profiles: fresh.profiles,
              activeProfileId: fallback.id,
              entries: fallback.entries,
              background: fallback.background,
            });
          }
          return false;
        }
        const saved = await persistProfiles(target.id, fresh.profiles);
        if (saved && mySeq === mutationSeq) {
          set({
            profiles: fresh.profiles,
            activeProfileId: target.id,
            entries: target.entries,
            background: target.background,
          });
        }
        return saved;
      });
    },

    createProfile(name, seed) {
      return commitProfileCreate(
        (baseProfiles) => name.trim() || `Meeting ${baseProfiles.length + 1}`,
        seed,
      );
    },

    renameProfile(id, name) {
      const trimmed = name.trim();
      if (!trimmed) return Promise.resolve(false);
      const mySeq = ++mutationSeq;
      return serializeWrite(async () => {
        if (!(await ensureHydrated())) return false;
        let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
        try {
          fresh = await readFreshProfiles();
        } catch (error) {
          reportWarning('WordList', `Could not read meeting glossaries before renaming profile: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.read-before-write',
          });
          return false;
        }
        if (!fresh.profiles.some((p) => p.id === id)) return false;
        const now = Date.now();
        const nextProfiles = fresh.profiles.map((p) =>
          p.id === id ? { ...p, name: trimmed, isDefaultName: false, updatedAt: now } : p,
        );
        const desiredActiveId = nextProfiles.some((p) => p.id === fresh.activeId)
          ? fresh.activeId
          : nextProfiles[0].id;
        const saved = await persistProfiles(desiredActiveId, nextProfiles);
        if (saved && mySeq === mutationSeq) {
          const localActiveId = get().activeProfileId;
          const active = nextProfiles.find((p) => p.id === localActiveId)
            ?? nextProfiles.find((p) => p.id === desiredActiveId)
            ?? nextProfiles[0];
          set({
            profiles: nextProfiles,
            activeProfileId: active.id,
            entries: active.entries,
            background: active.background,
          });
        }
        return saved;
      });
    },

    duplicateProfile(id, name) {
      const mySeq = ++mutationSeq;
      return serializeWrite(async () => {
        if (!(await ensureHydrated())) return null;
        let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
        try {
          fresh = await readFreshProfiles();
        } catch (error) {
          reportWarning('WordList', `Could not read meeting glossaries before duplicating profile: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.read-before-write',
          });
          return null;
        }
        const source = fresh.profiles.find((p) => p.id === id);
        if (!source) return null;
        const created = makeUnsavedProfile(name?.trim() || `${source.name} (Copy)`, {
          background: source.background,
          entries: source.entries,
        });
        const nextProfiles = [...fresh.profiles, created];
        const saved = await persistProfiles(created.id, nextProfiles);
        if (saved && mySeq === mutationSeq) {
          set({
            profiles: nextProfiles,
            activeProfileId: created.id,
            entries: created.entries,
            background: created.background,
          });
        }
        return { profile: created, saved };
      });
    },

    deleteProfile(id) {
      const mySeq = ++mutationSeq;
      return serializeWrite(async () => {
        if (!(await ensureHydrated())) return false;
        let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
        try {
          fresh = await readFreshProfiles();
        } catch (error) {
          reportWarning('WordList', `Could not read meeting glossaries before deleting profile: ${describeCause(error)}`, {
            cause: error,
            dedupeKey: 'wordlist.read-before-write',
          });
          return false;
        }
        if (fresh.profiles.length <= 1) return false;
        const nextProfiles = fresh.profiles.filter((p) => p.id !== id);
        if (nextProfiles.length === fresh.profiles.length) return false;
        const localActiveId = get().activeProfileId;
        const nextActive = nextProfiles.find((p) => p.id === localActiveId)
          ?? nextProfiles.find((p) => p.id === fresh.activeId)
          ?? nextProfiles[0];
        const saved = await persistProfiles(nextActive.id, nextProfiles);
        if (saved && mySeq === mutationSeq) {
          set({
            profiles: nextProfiles,
            activeProfileId: nextActive.id,
            entries: nextActive.entries,
            background: nextActive.background,
          });
        }
        return saved;
      });
    },

    importProfile(payload) {
      return commitProfileCreate(
        (baseProfiles) => text(payload.name) || `Imported Meeting ${baseProfiles.length + 1}`,
        {
          background: typeof payload.background === 'string' ? payload.background : '',
          entries: normaliseEntries(payload.entries ?? []),
        },
      );
    },
  };
});

ensureExternalStorageSync();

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
export function addWords(entries: readonly WordEntry[], profileId?: string): Promise<boolean> {
  const added = normaliseEntries(entries);
  if (added.length === 0) return Promise.resolve(false);
  const mySeq = ++mutationSeq;
  return serializeWrite(async () => {
    if (!(await ensureHydrated())) return false;
    let fresh: Awaited<ReturnType<typeof readFreshProfiles>>;
    try {
      fresh = await readFreshProfiles();
    } catch (error) {
      reportWarning('WordList', `Could not read meeting glossaries before adding words: ${describeCause(error)}`, {
        cause: error,
        dedupeKey: 'wordlist.read-before-write',
      });
      return false;
    }
    const localState = useWordList.getState();
    const requestedId = profileId ?? localState.activeProfileId;
    const target = fresh.profiles.find((p) => p.id === requestedId);
    if (profileId && !target) return false;
    const resolved = target ?? fresh.profiles[0];
    const mergedEntries = added.reduce(merged, resolved.entries);
    const now = Date.now();
    const nextProfiles = fresh.profiles.map((p) =>
      p.id === resolved.id ? { ...p, entries: mergedEntries, updatedAt: now } : p,
    );
    const desiredActiveId = profileId
      ? (nextProfiles.some((p) => p.id === fresh.activeId) ? fresh.activeId : nextProfiles[0].id)
      : resolved.id;
    const saved = await persistProfiles(desiredActiveId, nextProfiles);
    if (saved && mySeq === mutationSeq) {
      const active = nextProfiles.find((p) => p.id === (profileId ? localState.activeProfileId : resolved.id))
        ?? nextProfiles.find((p) => p.id === desiredActiveId)
        ?? nextProfiles[0];
      useWordList.setState({
        profiles: nextProfiles,
        activeProfileId: active.id,
        entries: active.entries,
        background: active.background,
      });
    }
    return saved;
  });
}

/** Adds one entry: appended, or merged into the entry already written that way. */
export function addWord(entry: WordEntry, profileId?: string): Promise<boolean> {
  return addWords([entry], profileId);
}
