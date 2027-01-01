/** What a try sounded like: what was said, quietly, with the translation over it at the times it would have been heard. */
import type { PreviewClip } from '../audio/previewClip';
import { SAMPLE_RATE } from '../contract/adapter';
import type { PlayedClip } from './silentGraph';

/** -14 dB: the recording stays audible without covering the translation. */
const RECORDING_GAIN = 10 ** (-14 / 20);

/** The recording at −14 dB with the clips over it at their times, 24 kHz, clipped to int16's range. Both times are run clock ms. */
export function mixForListening(recording: Int16Array, recordingAtMs: number, clips: readonly PlayedClip[]): PreviewClip {
  const placed = clips.map(({ atMs, pcm }) => ({ from: Math.round(((atMs - recordingAtMs) * SAMPLE_RATE) / 1000), pcm }));
  const length = placed.reduce((end, { from, pcm }) => Math.max(end, from + pcm.length), recording.length);
  const audio = new Float32Array(length);
  for (let i = 0; i < recording.length; i++) audio[i] = recording[i] * RECORDING_GAIN;
  for (const { from, pcm } of placed) {
    // The mix begins with the recording: what played before it is left out.
    for (let i = Math.max(0, -from); i < pcm.length; i++) audio[from + i] += pcm[i];
  }
  // Once, at the end: clips can overlap, and a limit after each would depend on their order.
  for (let i = 0; i < length; i++) audio[i] = Math.max(-32768, Math.min(32767, audio[i])) / 32768;
  return { audio, sampleRate: SAMPLE_RATE };
}
