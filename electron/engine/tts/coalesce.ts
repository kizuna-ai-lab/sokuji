/**
 * The engine's chunk coalescer (streaming design §5.5): the first chunk of a sentence goes to the renderer at once, so
 * playback can start; later chunks are joined into blocks of at least COALESCE_S, so an 80 ms frame family does not
 * cross to the renderer twelve times a second. Over 24 kHz mono int16 LE bytes.
 */
import { TARGET_RATE } from './dsp';

export const COALESCE_S = 0.25;

export class Coalescer {
  private held: Uint8Array[] = [];
  private heldSamples = 0;
  private sentFirst = false;

  constructor(private readonly targetSamples = COALESCE_S * TARGET_RATE) {}

  /** What to send now: the first non-empty chunk at once; then one block whenever at least targetSamples are held. */
  push(bytes: Uint8Array): Uint8Array[] {
    if (bytes.length === 0) return [];
    if (!this.sentFirst) {
      this.sentFirst = true;
      return [bytes];
    }
    this.held.push(bytes);
    this.heldSamples += bytes.length / 2;
    return this.heldSamples >= this.targetSamples ? [this.take()] : [];
  }

  /** What is held at the end of the sentence, or null. */
  flush(): Uint8Array | null {
    return this.heldSamples > 0 ? this.take() : null;
  }

  private take(): Uint8Array {
    const out = new Uint8Array(this.heldSamples * 2);
    let at = 0;
    for (const b of this.held) { out.set(b, at); at += b.length; }
    this.held = [];
    this.heldSamples = 0;
    return out;
  }
}
