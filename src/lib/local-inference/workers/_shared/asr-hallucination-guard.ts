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
 * Recognized non-speech stage cues emitted by ASR models (`[MUSIC]`, `(applause)`,
 * `[BLANK_AUDIO]`, `[音楽]`, `（笑）`, `【拍手】`, etc.). Arbitrary parenthetical
 * speech such as `(see section 2)` is intentionally preserved. Musical notes
 * (`♪ ... ♪`) are a cue only when they hold nothing or cue words only, so lyrics
 * such as `♪ 愛してる ♪` are kept as speech.
 */
const NON_SPEECH_CUE_WORDS = [
  'blankaudio', 'blank audio', 'blank_audio', 'blank-audio',
  'music', 'applause', 'laughter', 'laughing', 'chuckle', 'chuckles',
  'sigh', 'sighs', 'silence', 'inaudible', 'noise', 'cough', 'coughs',
  'cheering', '音楽', '拍手', '笑', '笑い', '無音', '雑音',
] as const;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Longest first, so an alternation prefers the whole phrase over one of its prefixes.
const NON_SPEECH_CUE = `(?:${[...new Set(NON_SPEECH_CUE_WORDS)].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})`;
const NON_SPEECH_TAG_RE = new RegExp(
  `(?:♪\\s*(?:${NON_SPEECH_CUE}(?:\\s+${NON_SPEECH_CUE})*\\s*)?♪|[\\[\\(（【]\\s*${NON_SPEECH_CUE}(?:\\s+${NON_SPEECH_CUE})*\\s*[\\]\\)）】])`,
  'giu',
);

/** Opening marks of a stage tag; `♪` opens and closes its own tag. */
const NON_SPEECH_OPENERS = ['[', '(', '（', '【', '♪'] as const;
const CUE_WORDS_LOWER = NON_SPEECH_CUE_WORDS.map((word) => word.toLowerCase());

/** Whether `content` is zero or more cue words (whitespace-separated), the last of them possibly only started. */
function isCueWordsOrPrefix(content: string): boolean {
  const s = content.trim().toLowerCase().replace(/\s+/g, ' ');
  if (s === '') return true;
  const seen = new Map<number, boolean>();
  const matches = (pos: number): boolean => {
    if (pos === s.length) return true;
    const cached = seen.get(pos);
    if (cached !== undefined) return cached;
    const rest = s.slice(pos);
    let ok = false;
    for (const cue of CUE_WORDS_LOWER) {
      // The partial text so far is the start of this cue word (e.g. `[mus`, `(L`), or it matches it whole.
      if (cue.startsWith(rest)) { ok = true; break; }
      if (!s.startsWith(cue, pos)) continue;
      const end = pos + cue.length;
      if (end === s.length || (s[end] === ' ' && matches(end + 1))) { ok = true; break; }
    }
    seen.set(pos, ok);
    return ok;
  };
  return matches(0);
}

/**
 * True when a partial result is just the unfinished start of a non-speech stage cue (`[music`, `(L`, `♪ mus`,
 * `【拍`), optionally after complete cues (`[music] (appl`). Such frames are not shown: the cue's final text
 * is filtered anyway, and a partial already shown would stay on screen once the filtered final adds nothing
 * to close it. Finals do not use this — an unclosed `(applause` there is more likely truncated speech than
 * a cue in progress.
 */
export function isIncompleteNonSpeechCue(text: string): boolean {
  // A partial can already hold complete cues followed by an unfinished one
  // (`[music] (appl`, `(applause) ♪ mus`): judge only what remains after them.
  const rest = text.replace(NON_SPEECH_TAG_RE, ' ').trim();
  const opener = NON_SPEECH_OPENERS.find((mark) => rest.startsWith(mark));
  return opener !== undefined && isCueWordsOrPrefix(rest.slice(opener.length));
}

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

/**
 * Like `shouldKeepAsrText`, for a streaming partial: an unfinished non-speech stage cue is suppressed too.
 * Once the text no longer reads as a cue's start (e.g. `(Let me explain`), it is shown as usual.
 */
export function shouldKeepAsrPartial(text: string, filterHallucinations = true): boolean {
  if (!text.trim()) return false;
  return !filterHallucinations || (!isAsrHallucination(text) && !isIncompleteNonSpeechCue(text));
}
