/**
 * Speaker labels for the offline engine: which person each stretch of a segment belongs to, and where one person
 * takes over from another. The diarizer runs beside recognition on the same audio, about a second behind it, and
 * nothing waits for it: labels and cuts are found late and reported as they are.
 *
 * Time is counted in 10 ms frames from the session's first sample. Only frames the diarizer has made final are read,
 * so an answer about them never changes.
 */
import { TARGET_RATE } from '../backends';

export const FRAME_SAMPLES = TARGET_RATE / 100;
/** A change of speaker: another person speaks this long while the one before is silent … */
export const CHANGE_HOLD_FRAMES = 30;
/** … and the cut goes this far before the point where they began. */
export const CHANGE_PAD_FRAMES = 20;
/** A cut that would leave less than this before it is not made. */
export const MIN_PIECE_FRAMES = 40;
/** An open piece is labelled, or labelled again, once a person has spoken this much longer in it than anyone else: people who talk at once would otherwise take turns on it. */
export const LABEL_LEAD_FRAMES = 50;
/** Audio the diarizer has not taken yet; past this it cannot keep up, and labels stop for the session. */
export const BEHIND_MAX_S = 5;
/** Frames kept behind the newest: a segment's audio starts up to this long before its start mark. */
const KEEP_FRAMES = 1000;

export interface SpeakerTurn { t0Ms: number; t1Ms: number; speaker: number }
export interface SpeakerUpdate { processedMs: number; turns: SpeakerTurn[] }
/** One session's diarizer stream (the addon's DiarStream). */
export interface SpeakerStream {
  feed(pcm: Float32Array, sinceMs?: number): Promise<SpeakerUpdate>;
  close(): void;
}

/** Who speaks in each final frame: bit `speaker - 1` of the frame's mask. */
export class SpeakerTimeline {
  private masks: number[] = [];
  private base = 0;

  /** Frames before this one are final. */
  get processed(): number {
    return this.base + this.masks.length;
  }

  add({ processedMs, turns }: SpeakerUpdate): void {
    const from = this.processed;
    const to = Math.floor(processedMs / 10);
    for (let f = from; f < to; f++) this.masks.push(0);
    for (const t of turns) {
      if (t.speaker < 1 || t.speaker > 30) continue;
      const bit = 1 << (t.speaker - 1);
      const end = Math.min(Math.round(t.t1Ms / 10), to);
      for (let f = Math.max(Math.round(t.t0Ms / 10), from); f < end; f++) this.masks[f - this.base] |= bit;
    }
  }

  at(frame: number): number {
    return this.masks[frame - this.base] ?? 0;
  }

  /** Who speaks longest in `[from, to)`, and for how many frames more than the next; the lower number of two that tie. Null when nobody does. */
  dominant(from: number, to: number): { speaker: number; lead: number } | null {
    const counts: number[] = [];
    for (let f = Math.max(from, this.base); f < Math.min(to, this.processed); f++) {
      for (let m = this.at(f), s = 0; m !== 0; m >>>= 1, s++) if (m & 1) counts[s] = (counts[s] ?? 0) + 1;
    }
    let speaker = 0;
    let most = 0;
    let next = 0;
    counts.forEach((frames, s) => {
      if (frames > most) [speaker, most, next] = [s + 1, frames, most];
      else next = Math.max(next, frames);
    });
    return speaker === 0 ? null : { speaker, lead: most - next };
  }

  /** Forgets the frames before `frame`. */
  trim(frame: number): void {
    const n = Math.min(frame - this.base, this.masks.length);
    if (n <= 0) return;
    this.masks.splice(0, n);
    this.base += n;
  }
}

/**
 * Finds where the floor passes to another person, one frame at a time. Talking over each other and short
 * interjections change nothing: the owner must have been silent for as long as the other has held on.
 */
export class ChangeRule {
  private owner = 0;
  private ownerIdle = 0;
  private other = 0;
  private run = 0;

  /** The next frame's mask; the frame to cut at when it completes a change. */
  push(mask: number, frame: number): number | null {
    if (this.owner === 0) {
      this.owner = mask & -mask;
      return null;
    }
    this.ownerIdle = mask & this.owner ? 0 : this.ownerIdle + 1;
    const others = mask & ~this.owner;
    if (others === 0) {
      this.other = 0;
      this.run = 0;
      return null;
    }
    const other = others & this.other ? this.other : others & -others;
    this.run = other === this.other ? this.run + 1 : 1;
    this.other = other;
    if (this.run < CHANGE_HOLD_FRAMES || this.ownerIdle < this.run) return null;
    const cut = frame - this.run + 1 - CHANGE_PAD_FRAMES;
    this.owner = other;
    this.ownerIdle = 0;
    this.other = 0;
    this.run = 0;
    return cut;
  }
}

export interface SpeakerHooks {
  /** A change at `sample` inside the open segment: cut it there. False when it can no longer be cut. */
  split(sample: number): boolean;
  /** Who a piece of a segment belongs to; said again when that changes. */
  person(seg: number, piece: number, person: number): void;
  /** Labels stopped for the session. */
  off(reason: 'slow' | 'failed', message: string): void;
}

interface Piece { piece: number; from: number; to: number | null; person: number | null }
/** One segment, from its start mark until its labels are final. */
interface Track { seg: number; pieces: Piece[]; rule: ChangeRule; next: number }

const frameOf = (sample: number) => Math.round(sample / FRAME_SAMPLES);

/**
 * One connection's labels. The engine reports its audio and its segments' edges as they happen; the tracker feeds the
 * diarizer, one call at a time with whatever has arrived meanwhile, and calls the hooks as frames become final.
 */
export class SpeakerTracker {
  readonly stats = { splits: 0, late: 0 };
  private readonly timeline = new SpeakerTimeline();
  private tracks: Track[] = [];
  private waiting: Float32Array[] = [];
  /** Samples handed in and not yet through the diarizer, the running call's included. */
  private behind = 0;
  private feeding = false;
  private ended = false;

  constructor(private readonly stream: SpeakerStream, private readonly hooks: SpeakerHooks) {}

  audio(x: Float32Array): void {
    if (this.ended || x.length === 0) return;
    this.waiting.push(x);
    this.behind += x.length;
    if (this.behind > BEHIND_MAX_S * TARGET_RATE) {
      this.stop('slow', `the speaker model is more than ${BEHIND_MAX_S} s behind`);
      return;
    }
    if (!this.feeding) void this.pump();
  }

  /** A segment opens; its audio starts at `sample`. */
  open(seg: number, sample: number): void {
    if (this.ended) return;
    const from = frameOf(sample);
    this.tracks.push({ seg, pieces: [{ piece: 0, from, to: null, person: null }], rule: new ChangeRule(), next: from });
  }

  /** The open segment goes on in a new piece from `sample` (a backstop cut it there); answers the piece's number. */
  cut(sample: number): void {
    const track = this.openTrack();
    if (track) this.addPiece(track, frameOf(sample));
  }

  /** The open segment ended; its audio stops at `sample`. */
  end(sample: number): void {
    const track = this.openTrack();
    if (!track) return;
    track.pieces[track.pieces.length - 1].to = frameOf(sample);
    this.advance();
  }

  /** The open segment was dropped: nothing is said about its last piece any more. */
  cancel(): void {
    const track = this.openTrack();
    if (!track) return;
    track.pieces.pop();
    if (track.pieces.length > 0) track.next = Number.MAX_SAFE_INTEGER;   // no more changes to look for
    else this.tracks = this.tracks.filter((t) => t !== track);
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.waiting = [];
    this.tracks = [];
    try {
      this.stream.close();
    } catch {
      // the model is gone: so is the stream
    }
  }

  private stop(reason: 'slow' | 'failed', message: string): void {
    if (this.ended) return;
    this.close();
    this.hooks.off(reason, message);
  }

  private openTrack(): Track | null {
    const t = this.tracks[this.tracks.length - 1];
    return t && t.pieces.length > 0 && t.pieces[t.pieces.length - 1].to === null ? t : null;
  }

  private addPiece(track: Track, from: number): void {
    const last = track.pieces[track.pieces.length - 1];
    last.to = from;
    track.pieces.push({ piece: last.piece + 1, from, to: null, person: null });
  }

  private async pump(): Promise<void> {
    this.feeding = true;
    while (!this.ended && this.waiting.length > 0) {
      const parts = this.waiting;
      this.waiting = [];
      const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        pcm.set(p, at);
        at += p.length;
      }
      try {
        const update = await this.stream.feed(pcm, this.timeline.processed * 10);
        if (this.ended) break;
        this.timeline.add(update);
      } catch (e) {
        this.stop('failed', e instanceof Error ? e.message : String(e));
        break;
      }
      this.behind -= pcm.length;
      this.advance();
    }
    this.feeding = false;
  }

  /** Reads the frames that became final: changes first, so the labels that follow are of the pieces they made. */
  private advance(): void {
    for (const track of [...this.tracks]) {
      while (!this.ended) {
        const last = track.pieces[track.pieces.length - 1];
        if (track.next >= Math.min(this.timeline.processed, last.to ?? Infinity)) break;
        const cut = track.rule.push(this.timeline.at(track.next), track.next);
        track.next += 1;
        if (cut === null || cut - last.from < MIN_PIECE_FRAMES) continue;
        if (last.to === null && this.hooks.split(cut * FRAME_SAMPLES)) {
          this.stats.splits += 1;
          this.addPiece(track, cut);
        } else this.stats.late += 1;
      }
      this.label(track);
    }
    this.tracks = this.tracks.filter((t) => t.pieces.length > 0);
    this.timeline.trim(Math.min(this.timeline.processed - KEEP_FRAMES, ...this.tracks.map((t) => t.pieces[0].from)));
  }

  private label(track: Track): void {
    const { processed } = this.timeline;
    for (const p of [...track.pieces]) {
      const done = p.to !== null && processed >= p.to;
      const who = this.timeline.dominant(p.from, p.to ?? processed);
      if (who !== null && (done || who.lead >= LABEL_LEAD_FRAMES) && who.speaker !== p.person) {
        p.person = who.speaker;
        this.hooks.person(track.seg, p.piece, who.speaker);
      }
      if (done) track.pieces.splice(track.pieces.indexOf(p), 1);
    }
  }
}
