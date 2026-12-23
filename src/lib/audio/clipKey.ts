import type { LegName } from '../conversation/types';

/**
 * One clip: a leg, the segment its `ref` names ('none' when it names none), and which of the segment's speech entries.
 * A leaf module, so the speed stage and the session's playback port can name it without importing the playback.
 */
export type ClipKey = `${LegName}:${number | 'none'}:${number}`;

/** A clip key's parts; `ref` is undefined for audio that names no segment. Surfaces read keys through this, never by splitting them. */
export function parseClipKey(key: ClipKey): { leg: LegName; ref: number | undefined; index: number } {
  const [leg, ref, index] = key.split(':') as [LegName, string, string];
  return { leg, ref: ref === 'none' ? undefined : Number(ref), index: Number(index) };
}
