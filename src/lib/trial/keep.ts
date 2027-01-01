/** What a trial keeps in memory: so many tries, and so much sound. */
import type { Recording, Try } from './types';

const MAX_TRIES = 10;
const MAX_SOUND_BYTES = 100 * 1024 * 1024;

const soundOf = (t: Try) => (t.played ?? []).reduce((bytes, { pcm }) => bytes + pcm.byteLength, 0);

/** The latest tries. With too much sound, the oldest lose theirs and keep the rest; the recording counts, and always stays. */
export function keepTries(tries: readonly Try[], recording: Recording | null): readonly Try[] {
  const kept = tries.slice(-MAX_TRIES);
  let bytes = kept.reduce((sum, t) => sum + soundOf(t), recording?.pcm.byteLength ?? 0);
  return kept.map((t) => {
    const own = soundOf(t);
    if (bytes <= MAX_SOUND_BYTES || own === 0) return t;
    bytes -= own;
    return { ...t, played: null };
  });
}
