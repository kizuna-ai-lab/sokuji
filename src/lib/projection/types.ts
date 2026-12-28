import type { Side } from '../contract/adapter';
import type { Languages, LegName, SegmentId } from '../conversation/types';

/** A drawn line: a stretch of one segment's text, carrying what a surface draws. */
export interface Row {
  /** `${segmentId}:${k}` — stable while the cut does not change. */
  key: string;
  segmentId: SegmentId;
  side: Side;
  start: number;
  end: number;
  /**
   * The segment's text over [start, end), untrimmed: adjacent rows of one
   * segment concatenated reproduce its text. A bubble trims it for display;
   * a band joins rows as they are.
   */
  text: string;
  /** The segment is final. */
  final: boolean;
  /**
   * Absolute offset in the segment up to which this row's text is settled; the rest is tentative.
   * Only on source rows of an open segment that states a stable length (`heard.stableLen`),
   * clamped to [start, end]. Absent otherwise: the whole row is settled.
   */
  stableEnd?: number;
  /** The segment's detected language, when the provider reported one. */
  language?: string;
  /** The segment's person (`Segment.person`), when the adapter labels people. */
  person?: string;
  /** On the segment's last row: its translation is being polished (`Segment.polishing`), while still open. */
  polishing?: true;
  /** On the segment's last row: the translation as it came, before polish rewrote it (`Segment.polishedFrom`). */
  polishedFrom?: string;
}

export type Pairing = 'stated' | 'inferred' | 'none';

export type Entry =
  | {
      kind: 'exchange';
      id: string;
      leg: LegName;
      languages: Languages;
      pairing: Pairing;
      source: Row[];
      translation: Row[];
      /** Earliest `openedAt` in the group. */
      t: number;
    }
  | {
      kind: 'notice';
      id: string;
      leg: LegName;
      severity: 'error' | 'warning' | 'info';
      message: string;
      code?: string;
      params?: Record<string, string | number>;
      lifetime?: 'transient';
      at: number;
    };

export interface CutSettings {
  mode: 'off' | 'pause' | 'sentences';
  /** 0 = whole segment. */
  sentencesPerRow: number;
  /** The pause that cuts a source segment's rows under the pause mode; 0 = none. */
  sourcePauseMs: number;
  /** The same for a translation segment. */
  translationPauseMs: number;
}

export interface PairingThresholds {
  /** Fraction of the translation's media span that must overlap the source's. */
  minOverlap: number;
  /** How long after a source opens a translation may open and still be its pair. */
  proximityMs: number;
}

export interface ProjectionSettings extends CutSettings {
  pairing: PairingThresholds;
}
