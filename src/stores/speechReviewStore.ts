import { create } from 'zustand';
import type { SegmentId } from '../lib/conversation/types';
import type { SpeechReviewItem } from '../lib/session/ports';
import type { SpeechOutcome } from '../lib/session/speechOutcomes';

/**
 * What a sentence's row shows: `ready` and `open`, the oldest waiting one, whose translation Send may or may not let
 * out yet; `behind`, one waiting for those before it; else what became of its speech.
 */
export type SpeechReviewMark = 'ready' | 'open' | 'behind' | SpeechOutcome;

interface SpeechReviewState {
  /** The speaker's translated sentences whose audio waits for the user's Send or Skip, oldest first. */
  items: readonly SpeechReviewItem[];
  /** The marks of `items`, by segment: a row reads its own without searching them. */
  waiting: ReadonlyMap<SegmentId, SpeechReviewMark>;
  /** What became of the sentences decided. Kept past the run, as their rows are; the ids are unique per run. */
  outcomes: ReadonlyMap<SegmentId, SpeechOutcome>;
  /** Bumped to ask the conversation on screen to show the oldest waiting sentence. */
  viewOldestAsked: number;
  update(items: readonly SpeechReviewItem[]): void;
  outcome(id: SegmentId, outcome: SpeechOutcome): void;
  viewOldest(): void;
  /** Nothing waits any more. */
  clear(): void;
}

const NONE: ReadonlyMap<SegmentId, SpeechReviewMark> = new Map();

function marksOf(items: readonly SpeechReviewItem[]): ReadonlyMap<SegmentId, SpeechReviewMark> {
  const marks = new Map<SegmentId, SpeechReviewMark>();
  items.forEach((item, i) => {
    if (item.id !== undefined) marks.set(item.id, i > 0 ? 'behind' : item.ready ? 'ready' : 'open');
  });
  return marks;
}

/**
 * Outgoing speech under review (`reviewSpeech`). Ephemeral: the run fills it through its port, and clears what waits
 * when it ends.
 */
export const useSpeechReviewStore = create<SpeechReviewState>()((set) => ({
  items: [],
  waiting: NONE,
  outcomes: new Map(),
  viewOldestAsked: 0,
  update: (items) => set({ items, waiting: marksOf(items) }),
  outcome: (id, outcome) => set((s) => ({ outcomes: new Map(s.outcomes).set(id, outcome) })),
  viewOldest: () => set((s) => ({ viewOldestAsked: s.viewOldestAsked + 1 })),
  clear: () => set({ items: [], waiting: NONE }),
}));

/** The mark of a sentence's row; undefined for one never under review. A sentence waiting again reads as waiting. */
export const useSpeechReviewMark = (id: SegmentId): SpeechReviewMark | undefined =>
  useSpeechReviewStore((s) => s.waiting.get(id) ?? s.outcomes.get(id));
