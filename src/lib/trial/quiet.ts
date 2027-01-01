/** What a try still waits for: an open row, a connection that is down, a voice that has not read a row yet; and since when nothing came. */
import type { Ref } from '../contract/adapter';
import type { TraceEntry } from './types';

/** RMS, as a share of full scale, below which a clip is a stream's silence and not speech. */
const SILENCE_RMS = 0.002;

export function isSilent(pcm: Int16Array): boolean {
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, pcm.length)) / 32768 < SILENCE_RMS;
}

export interface QuietWatch {
  /** An event of the tried side. */
  event(entry: TraceEntry): void;
  /** A clip with sound was queued, to end at `endAt`. */
  heardUntil(endAt: number): void;
  /** Since when nothing was written or heard, run clock ms, later than now while a clip still plays; null while a row is open or the connection is down. */
  since(): number | null;
  /** A finished translation has had no voice yet: neither sound nor the word that a piece of it ended. Never once sound came that names no row, for then nobody can tell. */
  voiceDue(): boolean;
}

export function createQuietWatch(): QuietWatch {
  /** A row being polished is among them: polish is said of an open row only. */
  const open = new Set<Ref>();
  /** The translations by row, as last written. */
  const translations = new Map<Ref, string>();
  const voiced = new Set<Ref>();
  let soundWithoutRow = false;
  let reconnecting = false;
  let last = 0;
  return {
    event(entry) {
      switch (entry.kind) {
        case 'segmentOpened':
          open.add(entry.payload.ref);
          if (entry.payload.side === 'translation') translations.set(entry.payload.ref, '');
          break;
        case 'segmentClosed':
          open.delete(entry.payload.ref);
          break;
        case 'segmentText':
          if (translations.has(entry.payload.ref)) translations.set(entry.payload.ref, entry.payload.text);
          break;
        case 'audio':
          if (entry.silent) return;
          if (entry.ref === undefined) soundWithoutRow = true;
          else voiced.add(entry.ref);
          break;
        case 'speechPiece':
          // It may have given no sound: then none will come.
          voiced.add(entry.payload.ref);
          return;
        case 'reconnecting':
          reconnecting = true;
          return;
        case 'reconnected':
          // What was lost is said again from here.
          reconnecting = false;
          break;
        default:
          return;
      }
      last = Math.max(last, entry.at);
    },
    heardUntil: (endAt) => { last = Math.max(last, endAt); },
    since: () => (reconnecting || open.size > 0 ? null : last),
    voiceDue: () => !soundWithoutRow
      // An empty translation gives a voice nothing to read.
      && [...translations].some(([ref, text]) => !open.has(ref) && !voiced.has(ref) && text.trim() !== ''),
  };
}
