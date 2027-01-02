import { describe, expect, it } from 'vitest';
import { keepWithin } from './keep';
import type { Recording, Try } from './types';

const MB = 1024 * 1024;
const sound = (mb: number) => new Int16Array((mb * MB) / 2);
const recording = (id: number, mb: number): Recording => ({ id, side: 'speaker', pcm: sound(mb), presses: [], turnMode: 'auto', stamp: '' });
const tryOf = (id: number, recordingId: number, mb: number): Try => ({
  id, recordingId, side: 'speaker', startedAt: 0, ranMs: 0, chunkMs: 100, trace: [], heard: [],
  played: [{ feed: 'speaker', atMs: 0, pcm: sound(mb) }],
  plan: { stages: { transcription: '', translation: '', speech: '' }, here: { transcription: false, translation: false, speech: false }, tunes: [], tunesRelease: false, streams: false, speaks: true, polish: false, turnMode: 'auto', settings: {} },
  end: 'quiet', disturbed: null,
});
const summary = ({ tries, recordings }: ReturnType<typeof keepWithin>) => ({
  tries: tries.map((t) => [t.id, t.played !== null]),
  recordings: recordings.map((r) => r.id),
});

describe('keepWithin', () => {
  it('the recordings count, and the oldest tries lose what was heard first', () => {
    const recordings = [recording(1, 30), recording(2, 30)];
    const kept = keepWithin([tryOf(1, 1, 15), tryOf(2, 1, 15), tryOf(3, 2, 15)], recordings, recordings[1]);
    expect(summary(kept)).toEqual({ tries: [[1, false], [2, true], [3, true]], recordings: [1, 2] });
  });

  it('then the oldest recordings go with their tries, never the one in use', () => {
    const recordings = [recording(1, 40), recording(2, 40), recording(3, 40)];
    const tries = [tryOf(1, 2, 1), tryOf(2, 1, 1), tryOf(3, 1, 1), tryOf(4, 3, 1), tryOf(5, 2, 1)];
    // The oldest try ran over the one in use: the next one's recording goes, and both its tries.
    expect(summary(keepWithin(tries, recordings, recordings[1]))).toEqual({ tries: [[1, false], [4, false], [5, false]], recordings: [2, 3] });
    const large = recording(4, 101);
    expect(summary(keepWithin(tries, [...recordings, large], large))).toEqual({ tries: [], recordings: [4] });
  });
});
