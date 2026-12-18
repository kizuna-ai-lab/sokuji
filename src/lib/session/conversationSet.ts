import type { Conversation } from '../conversation/Conversation';
import type { Leg, LegName } from '../conversation/types';
import { describeCause, reportError } from '../diagnostics/report';
import type { StageIds } from '../lineup/types';

const ORDER: readonly LegName[] = ['speaker', 'participant'];

/** Which provider and models a conversation's run used: what its export says about itself (plan 1d-3). */
export interface ConversationInfo {
  /** The transcription provider's id: the run's one provider where one id is asked for. */
  provider: string;
  /** The line-up id that served each stage, as the run's shape froze it. */
  stages: StageIds;
  models: { asrModel?: string; translationModel?: string; ttsModel?: string };
  /** When the run started (ms since the epoch): the session start an export names. */
  startedAt: number;
  /**
   * The sides the run only transcribed while the other side translated (spec 2026-12-12 per-side Translate §8): set
   * only for such a mixed run, never empty. Absent: every side as `stages` says.
   */
  transcribedOnlySides?: readonly LegName[];
}

/**
 * Whether the run that produced this conversation only transcribed: its frozen stages leave translation out. Fixed
 * when the run started, so it holds after the run stops and whatever the Translate switches say now; false before any
 * run has put a conversation up (owner, 2026-12-08). `stageIdsFor` is the only place a run's translation stage is
 * null (a line-up with Translate off), so this reads that line-up's flag as the run froze it.
 *
 * Asked about one side (`leg`), also whether that side alone only transcribed in a mixed run
 * (`transcribedOnlySides`). Asked about none, whether the whole run did: a mixed run did not.
 */
export function transcribedOnly(info: Pick<ConversationInfo, 'stages' | 'transcribedOnlySides'> | null, leg?: LegName): boolean {
  if (info === null) return false;
  if (info.stages.translation === null) return true;
  return leg !== undefined && info.transcribedOnlySides?.includes(leg) === true;
}

/** Why the conversation emptied: `clear()` was called, or a new run replaced it. */
export type ConversationResetReason = 'clear' | 'restart';

/**
 * The conversation: the legs of the last run, held until the next start
 * replaces them or `clear()` empties them (spec: "The conversation outlives
 * the run"). Export, replay, auto-save and the surfaces read this, never a run.
 */
export class ConversationSet {
  private legs = new Map<LegName, Conversation>();
  private unsubscribes: Array<() => void> = [];
  private readonly listeners = new Set<() => void>();
  private readonly resetListeners = new Set<(reason: ConversationResetReason) => void>();
  private cached: readonly Leg[] = [];
  private stale = true;
  private current: ConversationInfo | null = null;

  get(leg: LegName): Conversation | undefined {
    return this.legs.get(leg);
  }

  get info(): ConversationInfo | null {
    return this.current;
  }

  /** A new run's legs take the place of the last run's. */
  replace(next: ReadonlyMap<LegName, Conversation>, info: ConversationInfo | null = null): void {
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    this.legs = new Map(next);
    this.current = info;
    this.unsubscribes = [...this.legs.values()].map((c) => c.subscribe(() => this.changed()));
    this.changed();
    this.reset('restart');
  }

  /** Every leg's snapshot, speaker first; the same array until a leg changes. */
  snapshot(): readonly Leg[] {
    if (this.stale) {
      this.cached = ORDER.flatMap((leg) => {
        const conversation = this.legs.get(leg);
        return conversation ? [conversation.snapshot()] : [];
      });
      this.stale = false;
    }
    return this.cached;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Told when the conversation empties (LAN caption sharing mirrors it, spec 2026-10-04 §3.1). */
  onReset(listener: (reason: ConversationResetReason) => void): () => void {
    this.resetListeners.add(listener);
    return () => { this.resetListeners.delete(listener); };
  }

  clear(): void {
    for (const conversation of this.legs.values()) conversation.clear();
    this.reset('clear');
  }

  private reset(reason: ConversationResetReason): void {
    for (const listener of this.resetListeners) {
      try {
        listener(reason);
      } catch (error) {
        reportError('SessionRunner', `A conversation reset listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'reset-listener' });
      }
    }
  }

  private changed(): void {
    this.stale = true;
    // Each listener is isolated: a throw is reported, never allowed to skip
    // notifying a later listener (F2).
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        reportError('SessionRunner', `A conversation subscriber threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'subscriber' });
      }
    }
  }
}
