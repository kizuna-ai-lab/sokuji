import type { AdapterEvents, Ref } from '../../lib/contract/adapter';
import type { SpeakerPiece } from '../../lib/local-inference/native/NativeAsrClient';

type Text = Parameters<AdapterEvents['segmentText']>[0];

/** How many pieces may still have their speaker told or corrected: the engine says it within seconds of a piece's end. */
export const PIECES_KEPT = 64;

/**
 * Which rows each stretch of one person's speech became, so that who spoke it reaches them whenever the engine says:
 * it may be known only after the row closed, and its translation went out. An utterance (its source row and every
 * translation of it) is one piece's; with sentence rows a piece has several utterances.
 */
export class SpeakerRows {
  private readonly pieces = new Map<string, { person?: string; origins: string[] }>();
  /** Each utterance's piece, and its rows as they last read. */
  private readonly utterances = new Map<string, { piece: string; rows: Map<Ref, Text | null> }>();
  private readonly originOf = new Map<Ref, string>();

  /** `say`: a row's text said again, as it last was, with who spoke it. */
  constructor(private readonly say: (e: Text) => void) {}

  /** This utterance is of this piece. */
  own(origin: string, at: SpeakerPiece): void {
    const piece = this.piece(at);
    this.pieces.get(piece)!.origins.push(origin);
    this.utterances.set(origin, { piece, rows: new Map() });
  }

  /** A row of an utterance opens: who spoke it, when that is known. */
  opened(ref: Ref, origin: string): { person?: string } {
    const utterance = this.utterances.get(origin);
    if (!utterance) return {};
    utterance.rows.set(ref, null);
    this.originOf.set(ref, origin);
    const { person } = this.pieces.get(utterance.piece)!;
    return person === undefined ? {} : { person };
  }

  /** What a row reads now. */
  text(e: Text): void {
    const origin = this.originOf.get(e.ref);
    if (origin !== undefined) this.utterances.get(origin)?.rows.set(e.ref, e);
  }

  /** Who spoke a piece: its rows so far are said again with it, but those with no text (just opened, or taken back). */
  speaker(at: SpeakerPiece, person: string): void {
    const piece = this.pieces.get(this.piece(at))!;
    if (piece.person === person) return;
    piece.person = person;
    for (const origin of piece.origins) {
      for (const text of [...this.utterances.get(origin)!.rows.values()]) if (text?.text) this.say({ ...text, person });
    }
  }

  private piece({ seg, piece }: SpeakerPiece): string {
    const key = `${seg}.${piece}`;
    if (!this.pieces.has(key)) {
      this.pieces.set(key, { origins: [] });
      if (this.pieces.size > PIECES_KEPT) this.forget(this.pieces.keys().next().value!);
    }
    return key;
  }

  private forget(key: string): void {
    for (const origin of this.pieces.get(key)!.origins) {
      for (const ref of this.utterances.get(origin)!.rows.keys()) this.originOf.delete(ref);
      this.utterances.delete(origin);
    }
    this.pieces.delete(key);
  }
}
