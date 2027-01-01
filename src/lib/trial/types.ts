import type { LegName } from '../conversation/types';
import type { TurnMode } from '../run/types';

/** One hold of the key, in ms from the recording's start. */
export interface Press {
  downMs: number;
  upMs: number;
}

/** What the user said once, kept in memory so that later tries can hear it again. */
export interface Recording {
  id: number;
  side: LegName;
  /** 24 kHz mono, as every source. */
  pcm: Int16Array;
  presses: readonly Press[];
  /** The turn mode it was recorded in. */
  turnMode: TurnMode;
  /** The settings that shaped its sound: another stamp asks for a new recording. */
  stamp: string;
}
