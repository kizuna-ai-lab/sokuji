/** Where a recording has sound: what the timeline draws as said, and its numbers count from. */
import { SAMPLE_RATE } from '../contract/adapter';

const FRAME_MS = 20;
const FRAME = (SAMPLE_RATE * FRAME_MS) / 1000;
/** -45 dBFS, as the RMS of 16-bit samples: nothing below it is speech, however quiet the room. */
const MIN_LEVEL = 32768 * 10 ** (-45 / 20);
/**
 * The recording's own background: the level its quietest tenth stays under,
 * and how far above it sound begins. Not a larger share: dense speech has
 * little background, and the level would come from the speech itself and
 * lose its quieter words.
 */
const BACKGROUND_PERCENTILE = 0.1;
const ABOVE_BACKGROUND = 3;
/** A shorter gap is inside a word or between two. */
const MIN_GAP_MS = 200;
/** A shorter sound is a click. */
const MIN_SPAN_MS = 60;

/** A stretch with sound, in ms from the recording's start. */
export interface Span {
  startMs: number;
  endMs: number;
}

function frameLevels(pcm: Int16Array): Float64Array {
  const levels = new Float64Array(Math.ceil(pcm.length / FRAME));
  for (let f = 0; f < levels.length; f++) {
    const from = f * FRAME;
    const to = Math.min(pcm.length, from + FRAME);
    let sum = 0;
    for (let i = from; i < to; i++) sum += pcm[i] * pcm[i];
    levels[f] = Math.sqrt(sum / (to - from));
  }
  return levels;
}

/** Where there is sound: 20 ms frames over a level taken from the recording, gaps under 200 ms closed, then spans under 60 ms dropped. */
export function soundSpans(pcm: Int16Array): Span[] {
  const levels = frameLevels(pcm);
  if (levels.length === 0) return [];
  const background = levels.slice().sort()[Math.floor(levels.length * BACKGROUND_PERCENTILE)];
  const level = Math.max(MIN_LEVEL, background * ABOVE_BACKGROUND);
  const durationMs = (pcm.length * 1000) / SAMPLE_RATE;

  const spans: Span[] = [];
  levels.forEach((rms, f) => {
    if (rms <= level) return;
    const startMs = f * FRAME_MS;
    const endMs = Math.min(durationMs, startMs + FRAME_MS);
    const last = spans[spans.length - 1];
    if (last && startMs - last.endMs < MIN_GAP_MS) last.endMs = endMs;
    else spans.push({ startMs, endMs });
  });
  return spans.filter((s) => s.endMs - s.startMs >= MIN_SPAN_MS);
}
