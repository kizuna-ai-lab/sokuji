// src/lib/prompts/coordinator.ts
//
// The rules of the prompts, pure: which prompt wants to show, which one takes the launch's single proactive slot,
// and what the card lists. The store (`stores/featurePromptsStore.ts`) feeds them the app's state and the flags.
import type { ImportAccess, LiveNotesAccess } from './access';
import { FEATURE_BATCH } from './batch';
import type { MobilePlatform } from './mobileBeta';

/** ③ shows for the first five saves. */
export const SAVED_ROW_LIMIT = 5;
/** ③ follows a session of at least a minute. */
export const SAVED_ROW_MIN_MS = 60_000;

/** What is stored of the prompts: one settings key each (`PROMPT_KEYS`). */
export interface PromptFlags {
  /** The version of the first launch that ran the prompts; null before it. */
  firstSeenVersion: string | null;
  /** The batch of the last card closed. */
  batchSeen: string | null;
  liveNotesIdleDismissed: boolean;
  savedRowCount: number;
  savedRowDismissed: boolean;
  historyVisited: boolean;
  historyTipDismissed: boolean;
  /** The open platforms, sorted, when the beta was last dismissed. */
  betaPlatformsDismissed: MobilePlatform[] | null;
  recordHintDismissed: boolean;
  /** The reminder that the WASM/WebGPU engine is no longer updated was closed, either way. */
  localEngineDismissed: boolean;
}

/** Nothing stored yet. */
export const DEFAULT_FLAGS: PromptFlags = {
  firstSeenVersion: null,
  batchSeen: null,
  liveNotesIdleDismissed: false,
  savedRowCount: 0,
  savedRowDismissed: false,
  historyVisited: false,
  historyTipDismissed: false,
  betaPlatformsDismissed: null,
  recordHintDismissed: false,
  localEngineDismissed: false,
};

/**
 * Every prompt ended: the value for flags that could not be read, so that unreadable flags show nothing. ⑥ still
 * wants a platform set other than the one stored here: the store also takes no platforms then.
 */
export const SEEN_FLAGS: PromptFlags = {
  firstSeenVersion: null,
  batchSeen: FEATURE_BATCH,
  liveNotesIdleDismissed: true,
  savedRowCount: SAVED_ROW_LIMIT,
  savedRowDismissed: true,
  historyVisited: true,
  historyTipDismissed: true,
  betaPlatformsDismissed: ['android', 'ios'],
  recordHintDismissed: true,
  localEngineDismissed: true,
};

/** The app's state as the prompt host reads it. */
export interface PromptEnv {
  /** The settings and the sign-in are loaded, and every rule below has answered. */
  ready: boolean;
  /** Nothing occupies the app: no session, and no try of the latency trial. */
  idle: boolean;
  /** The conversation is on screen: no Settings page, no History, no subtitle mode. */
  mainScreen: boolean;
  /** The tour, the setup wizard, the sign-in, the update dialog or the VB-CABLE introduction is open. */
  covered: boolean;
  liveNotes: { on: boolean; explained: boolean; access: LiveNotesAccess };
  importAccess: ImportAccess;
  /** History holds an imported record. */
  imported: boolean;
  /** The line-up transcribes with Kizuna AI's hosted service, in a Kizuna AI build. */
  betaOffered: boolean;
  /**
   * The line-up has stages on the WASM/WebGPU engine that the switch to the native one would move (`stagesToNative`):
   * the line-up page's notice shows. Never where the native engine is not offered or cannot run on this computer.
   */
  localEngine: boolean;
}

/** All the rules read: the app's state, this launch's card, the flags and the open beta platforms. */
export interface PromptFacts extends PromptEnv {
  /** Not a fresh install's first launch. */
  cardLaunch: boolean;
  flags: PromptFlags;
  platforms: readonly MobilePlatform[];
}

/** The prompts that take the launch's slot: ③ and ⑦ answer the user's own action and never do. */
export type ProactivePrompt = 'local_engine' | 'try_features' | 'live_notes_idle' | 'mobile_beta_hint' | 'history_dot';

/**
 * The engine reminder → ① → ② → ⑥ → ④-dot. The reminder that the WASM/WebGPU engine is no longer updated comes first:
 * it is about what the user runs today (owner, 2026-12-09).
 */
export const PROACTIVE_ORDER: readonly ProactivePrompt[] = ['local_engine', 'try_features', 'live_notes_idle', 'mobile_beta_hint', 'history_dot'];

export type CardItem =
  | { kind: 'live-notes'; action: 'set-up' | 'sign-in' }
  | { kind: 'import'; action: 'import' | 'needs' }
  | { kind: 'beta'; platforms: readonly MobilePlatform[] };

/** A set of platforms as it is stored and compared: known names only, each once, sorted. */
export function sortedPlatforms(platforms: readonly unknown[]): MobilePlatform[] {
  return [...new Set(platforms.filter((p): p is MobilePlatform => p === 'android' || p === 'ios'))].sort();
}

/**
 * The card's items, by the can-use rules: live notes for a user who can use them or is a sign-in away, import with
 * its action or with what it needs, the beta where it is offered and a platform is open. The proactive card leaves
 * out what the user already adopted (live notes on or once turned on, a recording imported); reopened, it lists them.
 */
export function cardItems(f: PromptFacts, reopened: boolean): CardItem[] {
  const items: CardItem[] = [];
  const { on, explained, access } = f.liveNotes;
  if (access !== 'none' && (reopened || (!on && !explained))) items.push({ kind: 'live-notes', action: access === 'ready' ? 'set-up' : 'sign-in' });
  if (reopened || !f.imported) items.push({ kind: 'import', action: f.importAccess.ready ? 'import' : 'needs' });
  if (f.betaOffered && f.platforms.length > 0) items.push({ kind: 'beta', platforms: f.platforms });
  return items;
}

/** Whether a proactive prompt's own conditions hold; the slot and the screen are `takeSlot`'s and `showing`'s. */
export function wants(p: ProactivePrompt, f: PromptFacts): boolean {
  switch (p) {
    case 'local_engine':
      return f.localEngine && !f.flags.localEngineDismissed;
    case 'try_features':
      return f.cardLaunch && f.flags.batchSeen !== FEATURE_BATCH && cardItems(f, false).length > 0;
    case 'live_notes_idle':
      return !f.liveNotes.on && !f.liveNotes.explained && f.liveNotes.access !== 'none' && !f.flags.liveNotesIdleDismissed;
    case 'mobile_beta_hint': {
      const dismissed = f.flags.betaPlatformsDismissed;
      return f.betaOffered && f.platforms.length > 0 && f.flags.batchSeen === FEATURE_BATCH
        && (dismissed === null || sortedPlatforms(f.platforms).some((p) => !sortedPlatforms(dismissed).includes(p)));
    }
    case 'history_dot':
      return !f.flags.historyVisited;
  }
}

/**
 * The launch's slot: kept once taken, else the first prompt in `PROACTIVE_ORDER` that wants to show. A prompt that
 * draws on the screen takes it only at a quiet moment (idle, on the main screen, nothing over it), and meanwhile no
 * later prompt takes it; the History dot only marks a button and needs no quiet.
 */
export function takeSlot(slot: ProactivePrompt | null, f: PromptFacts): ProactivePrompt | null {
  if (slot !== null) return slot;
  const first = PROACTIVE_ORDER.find((p) => wants(p, f));
  if (first === undefined) return null;
  return first === 'history_dot' || (f.idle && f.mainScreen && !f.covered) ? first : null;
}

/**
 * Whether a slot-holding hint or the dot shows now: the hints only while idle and with nothing over the screen (a tour,
 * wizard, sign-in, update dialog or intro hides them, and they return when it clears); the dot marks a button and
 * needs neither. The card's own state is the store's.
 */
export function showing(p: Exclude<ProactivePrompt, 'try_features'>, slot: ProactivePrompt | null, f: PromptFacts): boolean {
  return slot === p && wants(p, f) && (p === 'history_dot' || (f.idle && !f.covered));
}

/** Whether this user ran the app before this launch: a setup record existed, or the tour record was migrated. */
export function upgradedBefore(setup: unknown, tour: { method?: string } | null): boolean {
  return (setup !== null && setup !== undefined) || tour?.method === 'migrated';
}
