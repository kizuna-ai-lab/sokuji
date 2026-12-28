import type { Heard, Side, SegmentTiming, TextRange } from '../contract/adapter';

export type LegName = 'speaker' | 'participant';
/** `${session}:${leg}:${n}` */
export type SegmentId = string;

export interface Mark { at: number; len: number }

export interface Speech {
  /** Which characters this pcm speaks. Absent: replay only, no karaoke. */
  range?: TextRange;
  /** 24 kHz mono. Empty when retention dropped it. */
  pcm: Int16Array;
  /** The leg whose voice read it and whose ear plays it, when not the segment's own (the adapter's `audio.voice`): a replay goes there too. */
  voice?: LegName;
}

export interface Segment {
  id: SegmentId;
  ref: number;
  side: Side;
  /** Display text, replaced wholesale. */
  text: string;
  /** The adapter closed it. */
  final: boolean;
  /** L1 wall clock at open. */
  openedAt: number;
  /** Growth trace, compacted. */
  marks: readonly Mark[];
  timing?: SegmentTiming;
  /** When its words were heard on the run's clock, as the adapter stated it; re-anchored when the text is rewritten. */
  heard?: Heard;
  language?: string;
  /** Who said it, as the adapter labels people (diarization): a scoped label, never a name. */
  person?: string;
  /** Stated by the adapter only; inference lives in L2. */
  origin?: string;
  /** A translation being polished (`optimizeSpeech`): its text is still the translation as it came. Never on a final segment. */
  polishing?: true;
  /** A polished translation: the text it had before polish rewrote it. Absent: never polished, or polish kept it as it was. */
  polishedFrom?: string;
  speech: readonly Speech[];
}

export interface Notice {
  id: string;
  at: number;
  severity: 'error' | 'warning' | 'info';
  /** Diagnostic English. Surfaces localize by `code` and `params`. */
  message: string;
  code?: string;
  params?: Record<string, string | number>;
  /**
   * How long the surfaces show it (#481: a notice's lifetime follows its kind,
   * not its call site). Absent: as long as the conversation. 'transient': a
   * passing event, hidden from the surfaces after `TRANSIENT_NOTICE_MS` but
   * kept in the conversation and its export.
   */
  lifetime?: 'transient';
}

/** What a caller supplies to record a notice; the leg adds its id and time. */
export type NoticeInput = Pick<Notice, 'severity' | 'message' | 'code' | 'params' | 'lifetime'>;

export interface Languages { source: string; target: string }

export interface Leg {
  leg: LegName;
  session: string;
  /** Frozen at start. The participant leg's is already the reversed pair. */
  languages: Languages;
  segments: readonly Segment[];
  notices: readonly Notice[];
}

export const EMPTY_PCM: Int16Array = new Int16Array(0);
