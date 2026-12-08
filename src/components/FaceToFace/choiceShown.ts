import type { AudioMode } from '../../stores/audioStore';

/**
 * Whether the "Other side" choice is on show: in Both, where the service offers face to face, or where a stored "beside
 * me" is refused so the user can put the other side back in a meeting. One rule for every place that draws the choice
 * (the session page, the Audio tab, the mode popover) (owner, 2026-12-08).
 */
export function choiceShown(mode: AudioMode, f2f: { offered: boolean; refused?: boolean }): boolean {
  return mode === 'both' && (f2f.offered || f2f.refused === true);
}
