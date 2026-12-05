import type { LegName } from '../conversation/types';

/**
 * One clip: a leg, the segment its `ref` names ('none' when it names none), and which of the segment's speech entries.
 * A leaf module, so the catch-up stage and the session's playback port can name it without importing the playback.
 */
export type ClipKey = `${LegName}:${number | 'none'}:${number}`;
