import { create } from 'zustand';
import type { SpeechReviewItem } from '../lib/session/ports';

interface SpeechReviewState {
  /** The speaker's translated sentences whose audio waits for the user's Send or Skip. */
  items: readonly SpeechReviewItem[];
  update(items: readonly SpeechReviewItem[]): void;
  clear(): void;
}

/**
 * Outgoing speech held for review (`reviewSpeech`). Ephemeral: the run fills
 * it through its port and clears it when the run ends.
 */
export const useSpeechReviewStore = create<SpeechReviewState>()((set) => ({
  items: [],
  update: (items) => set({ items }),
  clear: () => set({ items: [] }),
}));
