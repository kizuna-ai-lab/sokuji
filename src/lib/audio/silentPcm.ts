/** RMS, as a share of full scale, below which a clip is a stream's silence and not speech: OpenAI Translate's measured noise floor (`QUIET_RMS`). */
const SILENCE_RMS = 0.002;

/** Whether a clip of translated speech holds only the silence a stream sends between its words. */
export function isSilentPcm(pcm: Int16Array): boolean {
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, pcm.length)) / 32768 < SILENCE_RMS;
}
