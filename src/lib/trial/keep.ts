/** What a trial keeps in memory: so many tries, the recordings they ran over, and so much sound. */
import type { Recording, TrialState, Try } from './types';

const MAX_TRIES = 10;
const MAX_SOUND_BYTES = 100 * 1024 * 1024;

const playedBytes = (t: Try) => (t.played ?? []).reduce((bytes, { pcm }) => bytes + pcm.byteLength, 0);

/**
 * The latest tries and the recordings they need, both oldest first. With too much sound the oldest tries lose what was
 * heard and keep the rest. When the recordings alone are still too much, the oldest go, each with its tries, which
 * nothing could draw without it. `recording`, the one in use, always stays.
 */
export function keepWithin(tries: readonly Try[], recordings: readonly Recording[], recording: Recording | null): Pick<TrialState, 'tries' | 'recordings'> {
  let keptTries = tries.slice(-MAX_TRIES);
  let keptRecordings = recordings.filter((r) => r === recording || keptTries.some((t) => t.recordingId === r.id));
  let bytes = keptTries.reduce((sum, t) => sum + playedBytes(t), 0) + keptRecordings.reduce((sum, r) => sum + r.pcm.byteLength, 0);

  keptTries = keptTries.map((t) => {
    const own = playedBytes(t);
    if (bytes <= MAX_SOUND_BYTES || own === 0) return t;
    bytes -= own;
    return { ...t, played: null };
  });
  while (bytes > MAX_SOUND_BYTES) {
    const oldest = keptTries.find((t) => t.recordingId !== recording?.id);
    if (!oldest) break;
    const gone = keptRecordings.find((r) => r.id === oldest.recordingId);
    bytes -= gone?.pcm.byteLength ?? 0;
    keptRecordings = keptRecordings.filter((r) => r !== gone);
    keptTries = keptTries.filter((t) => t.recordingId !== oldest.recordingId);
  }
  return { tries: keptTries, recordings: keptRecordings };
}
