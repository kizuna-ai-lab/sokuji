import type { AudioMode } from '../../stores/audioStore';

/**
 * The way a mode translates, for the arrow beside a language pair (owner, 2026-11-18): "Other" translates the other
 * side into mine (`from`), "Both" and face-to-face each way, the rest into the other language.
 */
export function pairDirection(mode: AudioMode, faceToFace: boolean): 'into' | 'from' | 'both' {
  if (mode === 'participant') return 'from';
  if (mode === 'both' || faceToFace) return 'both';
  return 'into';
}
