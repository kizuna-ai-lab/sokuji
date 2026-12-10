// src/lib/notes/speakerLabel.ts
//
// The speaker names the notes calls carry. In a module of its own, importing only types, so the mobile app writes
// notes with the same names as the desktop app (it shares the notes through vendor/sokuji).
import type { HistorySentence, HistorySentenceSide } from '../history/types';

/**
 * How the notes model hears the speakers: by the name the user gave, else by side, numbered when a side has several
 * (in the order they first speak). The side words are the prompt's own ("My side", "Other side").
 */
export function notesSpeakerLabel(sentences: readonly HistorySentence[]): (s: HistorySentence) => string {
  const who = (s: HistorySentence) => s.speakerByUser ?? s.speaker;
  const order: Record<HistorySentenceSide, string[]> = { mine: [], other: [] };
  const names = new Map<string, string>();
  for (const s of sentences) {
    if (!order[s.side].includes(who(s))) order[s.side].push(who(s));
    if (s.speakerName) names.set(`${s.side}\u0000${who(s)}`, s.speakerName);
  }
  return (s) => {
    const name = names.get(`${s.side}\u0000${who(s)}`);
    if (name) return name;
    const side = s.side === 'mine' ? 'My side' : 'Other side';
    return order[s.side].length >= 2 ? `${side} ${order[s.side].indexOf(who(s)) + 1}` : side;
  };
}
