/**
 * Language-agnostic ASR hallucination guard helpers for local WebGPU speech
 * recognizers (used by `SegmentInbox` and the WebGPU ASR workers):
 *
 *   1. Audio-level silence gate (`computeAudioEnergy` / `isSilentAudio`):
 *      Applied in `SegmentInbox` right before `decode()` is called, so every
 *      segment-based WebGPU recognizer skips near-silent ambient hum without
 *      running GPU inference while still acknowledging the segment.
 *
 *   2. Non-speech-only output filter (`isAsrHallucination`):
 *      Drops outputs consisting solely of recognized non-speech stage cues
 *      (`[music]`, `(applause)`, `♪ ... ♪`, `[BLANK_AUDIO]`, `[音楽]`, `（笑）`,
 *      `【拍手】`), punctuation, or whitespace. Never rewrites spoken words and
 *      never drops backchannels (e.g. `ええええ`, `mmmm`, `eeeee`).
 */

/** Hard RMS floor below which an audio segment is treated as silence (~ -50.5 dBFS). */
export const MIN_SPEECH_RMS = 0.003;
/** Hard peak floor below which an audio segment is treated as silence (~ -38.4 dBFS). */
export const MIN_SPEECH_PEAK = 0.012;

export interface AudioEnergy {
  rms: number;
  peak: number;
}

/** Computes RMS amplitude and peak absolute sample magnitude for a mono Float32 PCM buffer. */
export function computeAudioEnergy(audio: Float32Array): AudioEnergy {
  if (audio.length === 0) return { rms: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < audio.length; i++) {
    const v = audio[i];
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
    sumSq += v * v;
  }
  return { rms: Math.sqrt(sumSq / audio.length), peak };
}

/**
 * True when an audio segment is effectively silence / ambient hiss: both its
 * RMS and peak fall below quiet-speaker floors (preserving real quiet speakers
 * around -40 dBFS while blocking mic noise floor / muted-mic hum).
 */
export function isSilentAudio(energy: AudioEnergy): boolean {
  return energy.rms < MIN_SPEECH_RMS && energy.peak < MIN_SPEECH_PEAK;
}

/**
 * Recognized non-speech stage cues emitted by ASR models (`♪ ... ♪`, `[MUSIC]`,
 * `(applause)`, `[BLANK_AUDIO]`, `[音楽]`, `（笑）`, `【拍手】`, etc.). Arbitrary
 * parenthetical speech such as `(see section 2)` is intentionally preserved.
 */
const NON_SPEECH_CUE =
  '(?:blank[_\\s-]?audio|music|applause|laughter|laughing|chuckles?|sighs?|silence|inaudible|noise|coughs?|cheering|音楽|拍手|笑い?|無音|雑音)';
const NON_SPEECH_TAG_RE = new RegExp(
  `(?:♪[^♪]*♪|[\\[\\(（【]\\s*${NON_SPEECH_CUE}(?:\\s+${NON_SPEECH_CUE})*\\s*[\\]\\)）】])`,
  'giu',
);

/**
 * Returns true when an ASR transcript contains no actual speech (empty,
 * whitespace, punctuation only, or recognized non-speech stage tags only).
 * Never drops real words or single-letter backchannels (`ええええ`, `mmmm`).
 */
export function isAsrHallucination(text: string): boolean {
  const stripped = text
    .normalize('NFC')
    .replace(NON_SPEECH_TAG_RE, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
  return stripped.length === 0;
}

/**
 * True when an ASR output should be emitted to the host. When `filterHallucinations`
 * is enabled, outputs containing only recognized non-speech tags or punctuation are
 * suppressed; when disabled, any non-empty output is kept as-is.
 */
export function shouldKeepAsrText(text: string, filterHallucinations = true): boolean {
  if (!text.trim()) return false;
  return !filterHallucinations || !isAsrHallucination(text);
}
