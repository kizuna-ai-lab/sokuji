// src/stores/featurePromptsStore.ts
//
// The prompts' state (spec 2026-12-01): the stored flags, this launch's one proactive slot, and the facts every prompt
// reads. `PromptHost` hands it the app's state; each prompt reads it and calls its actions. Every action changes memory
// first and then writes: a write that fails still ends the prompt for this launch.
import { create } from 'zustand';
import { appTrack } from '../app/appTrack';
import { describeCause, reportWarning } from '../lib/diagnostics/report';
import { FEATURE_BATCH } from '../lib/prompts/batch';
import {
  DEFAULT_FLAGS,
  SAVED_ROW_LIMIT,
  SEEN_FLAGS,
  cardItems,
  sortedPlatforms,
  takeSlot,
  type ProactivePrompt,
  type PromptEnv,
  type PromptFacts,
  type PromptFlags,
} from '../lib/prompts/coordinator';
import { mobileBetaOnce, type MobilePlatform } from '../lib/prompts/mobileBeta';
import type { PromptName } from '../lib/prompts/names';
import { ServiceFactory } from '../services/ServiceFactory';
import { persistSetting } from '../services/persistSetting';
import { isKizunaAIEnabled } from '../utils/environment';

/** The settings key of each flag. */
export const PROMPT_KEYS = {
  firstSeenVersion: 'prompts.firstSeenVersion',
  batchSeen: 'prompts.batchSeen',
  liveNotesIdleDismissed: 'prompts.liveNotesIdleDismissed',
  savedRowCount: 'prompts.savedRowCount',
  savedRowDismissed: 'prompts.savedRowDismissed',
  historyVisited: 'prompts.historyVisited',
  historyTipDismissed: 'prompts.historyTipDismissed',
  betaPlatformsDismissed: 'prompts.betaPlatformsDismissed',
  recordHintDismissed: 'prompts.recordHintDismissed',
  localEngineDismissed: 'prompts.localEngineDismissed',
} as const satisfies Record<keyof PromptFlags, string>;

export interface FeaturePromptsState {
  /** The flags have been read (or failed to be, and every prompt counts as ended). */
  loaded: boolean;
  /** This launch's version, as `load` was given it. */
  version: string;
  /** Not a fresh install's first launch: the card may show. */
  cardLaunch: boolean;
  flags: PromptFlags;
  /** The mobile beta's open platforms; none until known, and none in a community build. */
  platforms: readonly MobilePlatform[];
  platformsKnown: boolean;
  /** The app's state, from `PromptHost`; null before its first word. */
  env: PromptEnv | null;
  /** What the rules read: null until loaded, the host ready, and the platforms known where the beta is offered. */
  facts: PromptFacts | null;
  /** The launch's proactive prompt: kept once taken. */
  slot: ProactivePrompt | null;
  /** The card on screen: the launch's proactive one, or reopened from Settings. */
  card: 'proactive' | 'reopened' | null;
  betaDialog: boolean;
  /** The prompts `prompt_shown` was sent for this launch. */
  shown: ReadonlySet<PromptName>;
  load(o: { version: string; upgraded: boolean }): Promise<void>;
  evaluate(env: PromptEnv): void;
  closeCard(): void;
  reopenCard(): void;
  openBetaDialog(): void;
  closeBetaDialog(): void;
  dismissLiveNotesIdle(): void;
  markHistoryVisited(): void;
  dismissHistoryTip(): void;
  dismissBetaHint(platforms: readonly MobilePlatform[]): void;
  dismissRecordHint(): void;
  /** Ends the reminder that the WASM/WebGPU engine is no longer updated, however it was closed. */
  dismissLocalEngine(): void;
  /** Counts a showing of ③ and says whether it may show: false once dismissed or shown five times. */
  takeSavedRow(): boolean;
  endSavedRow(): void;
  /** Sends `prompt_shown` the first time a prompt shows in this launch. */
  markShown(prompt: PromptName): void;
}

/** `patch` applied, with the facts and the slot worked out again; the slot turning into the card opens it. */
function settled(s: FeaturePromptsState, patch: Partial<FeaturePromptsState>): Partial<FeaturePromptsState> {
  const next = { ...s, ...patch };
  const { env } = next;
  const facts: PromptFacts | null = next.loaded && env?.ready && (next.platformsKnown || !env.betaOffered)
    ? { ...env, cardLaunch: next.cardLaunch, flags: next.flags, platforms: next.platforms }
    : null;
  const slot = facts ? takeSlot(next.slot, facts) : next.slot;
  const card = slot === 'try_features' && next.slot !== 'try_features' ? next.card ?? 'proactive' : next.card;
  return { ...patch, facts, slot, card };
}

/**
 * The flags as read, with what changed in memory while the reads were out kept: a flag already true stays true and the
 * larger showing count stands, so a History visit during startup is not overwritten by the stored `false`.
 */
function merged(read: PromptFlags, memory: PromptFlags): PromptFlags {
  const next: PromptFlags = { ...read, savedRowCount: Math.max(read.savedRowCount, memory.savedRowCount) };
  for (const key of ['liveNotesIdleDismissed', 'savedRowDismissed', 'historyVisited', 'historyTipDismissed', 'recordHintDismissed', 'localEngineDismissed'] as const) {
    if (memory[key]) next[key] = true;
  }
  return next;
}

const isString = (value: unknown): value is string => typeof value === 'string' && value !== '';

export const useFeaturePrompts = create<FeaturePromptsState>()((set, get) => {
  /** One flag changed in memory, then written. */
  const end = <K extends keyof PromptFlags>(key: K, value: PromptFlags[K]) => {
    set((s) => settled(s, { flags: { ...s.flags, [key]: value } }));
    void persistSetting(PROMPT_KEYS[key], value);
  };

  return {
    loaded: false,
    version: '',
    cardLaunch: false,
    flags: DEFAULT_FLAGS,
    platforms: [],
    platformsKnown: false,
    env: null,
    facts: null,
    slot: null,
    card: null,
    betaDialog: false,
    shown: new Set(),

    load: async ({ version, upgraded }) => {
      const service = ServiceFactory.getSettingsService();
      // Strict: storage that cannot be read rejects rather than passing for "nothing seen".
      const read = (key: keyof PromptFlags, fallback: unknown) => service.getSetting<unknown>(PROMPT_KEYS[key], fallback, { strict: true });
      let flags: PromptFlags;
      try {
        // Strings read with a string default, so the service hands them back as stored.
        const [firstSeenVersion, batchSeen, liveNotesIdleDismissed, savedRowCount, savedRowDismissed, historyVisited, historyTipDismissed, betaPlatformsDismissed, recordHintDismissed, localEngineDismissed] = await Promise.all([
          read('firstSeenVersion', ''),
          read('batchSeen', ''),
          read('liveNotesIdleDismissed', false),
          read('savedRowCount', 0),
          read('savedRowDismissed', false),
          read('historyVisited', false),
          read('historyTipDismissed', false),
          read('betaPlatformsDismissed', null),
          read('recordHintDismissed', false),
          read('localEngineDismissed', false),
        ]);
        flags = {
          firstSeenVersion: isString(firstSeenVersion) ? firstSeenVersion : null,
          batchSeen: isString(batchSeen) ? batchSeen : null,
          liveNotesIdleDismissed: liveNotesIdleDismissed === true,
          savedRowCount: typeof savedRowCount === 'number' && Number.isInteger(savedRowCount) && savedRowCount >= 0 ? savedRowCount : 0,
          savedRowDismissed: savedRowDismissed === true,
          historyVisited: historyVisited === true,
          historyTipDismissed: historyTipDismissed === true,
          betaPlatformsDismissed: Array.isArray(betaPlatformsDismissed) ? sortedPlatforms(betaPlatformsDismissed) : null,
          recordHintDismissed: recordHintDismissed === true,
          localEngineDismissed: localEngineDismissed === true,
        };
      } catch (error) {
        // Fail closed: unreadable flags end every prompt for this launch, and with no platforms no beta hint wants
        // a set other than the one stored. Nothing is written.
        reportWarning('FeaturePrompts', `Could not read which prompts were seen, so none shows this launch: ${describeCause(error)}`, { cause: error });
        set((s) => settled(s, { loaded: true, version, cardLaunch: false, flags: SEEN_FLAGS, platforms: [], platformsKnown: true }));
        return;
      }
      // A fresh install sees the card from its next launch on; an upgrader on this one.
      const firstLaunch = flags.firstSeenVersion === null;
      if (firstLaunch) flags = { ...flags, firstSeenVersion: version };
      const kizuna = isKizunaAIEnabled();
      set((s) => settled(s, { loaded: true, version, cardLaunch: firstLaunch ? upgraded : true, flags: merged(flags, s.flags), ...(kizuna ? {} : { platforms: [], platformsKnown: true }) }));
      if (firstLaunch) void persistSetting(PROMPT_KEYS.firstSeenVersion, version);
      if (!kizuna) return;
      const platforms = await mobileBetaOnce();
      set((s) => settled(s, { platforms, platformsKnown: true }));
    },

    evaluate: (env) => set((s) => settled(s, { env })),

    closeCard: () => {
      const { card, facts, env, cardLaunch, flags, platforms } = get();
      // No card open: nothing was shown, so nothing is marked seen.
      if (card === null) return;
      // The card stores its batch however it closes, and the platforms of a beta row it listed. The host may be gone
      // (the subtitle takeover: no facts), so the items then come from its last state, ready or not.
      const listed = facts ?? (env !== null ? { ...env, cardLaunch, flags, platforms } : null);
      const beta = listed !== null ? cardItems(listed, card === 'reopened').find((i) => i.kind === 'beta') : undefined;
      const betaPlatformsDismissed = beta ? sortedPlatforms(beta.platforms) : flags.betaPlatformsDismissed;
      set((s) => settled(s, { card: null, flags: { ...s.flags, batchSeen: FEATURE_BATCH, betaPlatformsDismissed } }));
      void persistSetting(PROMPT_KEYS.batchSeen, FEATURE_BATCH);
      if (beta) void persistSetting(PROMPT_KEYS.betaPlatformsDismissed, betaPlatformsDismissed);
    },

    reopenCard: () => set({ card: 'reopened' }),
    openBetaDialog: () => set({ betaDialog: true }),
    closeBetaDialog: () => set({ betaDialog: false }),

    dismissLiveNotesIdle: () => end('liveNotesIdleDismissed', true),
    markHistoryVisited: () => {
      if (!get().flags.historyVisited) end('historyVisited', true);
    },
    dismissHistoryTip: () => end('historyTipDismissed', true),
    dismissBetaHint: (platforms) => end('betaPlatformsDismissed', sortedPlatforms(platforms)),
    dismissRecordHint: () => end('recordHintDismissed', true),
    dismissLocalEngine: () => end('localEngineDismissed', true),

    takeSavedRow: () => {
      const { loaded, flags } = get();
      if (!loaded || flags.savedRowDismissed || flags.savedRowCount >= SAVED_ROW_LIMIT) return false;
      end('savedRowCount', flags.savedRowCount + 1);
      return true;
    },
    endSavedRow: () => end('savedRowDismissed', true),

    markShown: (prompt) => {
      const { shown } = get();
      if (shown.has(prompt)) return;
      set({ shown: new Set([...shown, prompt]) });
      appTrack('prompt_shown', { prompt });
    },
  };
});
