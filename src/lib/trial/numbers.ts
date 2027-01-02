/** A timeline in numbers: how long until the other side hears it, and how long it goes on. Only what was seen is counted. */
import type { Span } from './speech';
import { sharedSpans, type Timeline } from './timeline';

export interface Numbers {
  /** From the user's first word to the first translated sound. */
  firstMs: number | null;
  /** From the start of a row's original to the start of its sound, the mean. Null for a service that never cuts. */
  averageMs: number | null;
  /** The mean counts originals whose place is estimated. */
  about: boolean;
  /** The longest time the user spoke without a translated sound between two of them. Only for a service that never cuts. */
  longestGapMs: number | null;
  /** From letting go of the key until the last of the hold that is heard at all begins to be heard, the mean. Null without a key. */
  afterReleaseMs: number | null;
  /** From the user's last word to the end of the translated sound. */
  afterStopMs: number | null;
  /** How many pieces the speech was cut into. */
  cuts: number;
}

const mean = (ms: readonly number[]): number | null => (ms.length === 0 ? null : ms.reduce((a, b) => a + b, 0) / ms.length);

/** The longest time of `speech` that lies in one gap between two of `sounds`, which ascend by their start. */
function longestGap(sounds: readonly Span[], speech: readonly Span[]): number {
  const gaps: Span[] = [];
  let endMs = sounds[0].endMs;
  for (const s of sounds) {
    if (s.startMs > endMs) gaps.push({ startMs: endMs, endMs: s.startMs });
    endMs = Math.max(endMs, s.endMs);
  }
  let longest = 0;
  let at = 0;
  let sum = 0;
  for (const { startMs, endMs: to } of sharedSpans(gaps, speech)) {
    // A pause of the user's splits what one gap shares with the speech.
    if (at < gaps.length && startMs >= gaps[at].endMs) sum = 0;
    while (at < gaps.length && startMs >= gaps[at].endMs) at++;
    sum += to - startMs;
    longest = Math.max(longest, sum);
  }
  return longest;
}

/** `untilMs`: where on the timeline the stretch two tries both ran ends; nothing after it counts. */
export function numbersOf(timeline: Timeline, untilMs = Infinity): Numbers {
  const { kind, lanes } = timeline;
  // With the translation as text only, shown takes the place of heard. A voice that failed does not: its rows were not heard.
  const lane = lanes.includes('heard') ? 'heard' : 'shown';
  const sounds = timeline.blocks
    .filter((b) => b.lane === lane && !b.original && b.fromMs < untilMs)
    .map((b): Span => ({ startMs: b.fromMs, endMs: Math.min(b.toMs, untilMs) }));
  const speech = sharedSpans(timeline.speech, [{ startMs: 0, endMs: untilMs }]);
  const heard = timeline.rows.filter((r) => r.spokenFromMs !== null && r.heardFromMs !== null && r.heardFromMs < untilMs);
  const any = sounds.length > 0 && speech.length > 0;

  const after: number[] = [];
  let at = 0;
  for (const { kind: by, atMs, row } of timeline.cuts) {
    if (by !== 'release') continue;
    // The hold's rows: those after the one the hold before ended with, up to its own last. That one may be a sound nobody translates.
    const end = timeline.rows.findIndex((r) => r.ref === row) + 1;
    const fromMs = timeline.rows.slice(at, end).reduce<number | null>((ms, r) => ((r.spokenToMs !== null || r.ref === row) && r.heardFromMs !== null && r.heardFromMs < untilMs ? r.heardFromMs : ms), null);
    at = Math.max(at, end);
    // Heard while the key was still down: nothing was waited for.
    if (atMs < untilMs && fromMs !== null) after.push(Math.max(0, fromMs - atMs));
  }

  return {
    firstMs: any ? sounds[0].startMs - speech[0].startMs : null,
    averageMs: kind === 'cut' ? mean(heard.map((r) => r.heardFromMs! - r.spokenFromMs!)) : null,
    about: kind === 'cut' && heard.some((r) => r.about),
    longestGapMs: kind === 'stream' && any ? longestGap(sounds, speech) : null,
    afterReleaseMs: mean(after),
    afterStopMs: any ? Math.max(0, sounds.reduce((ms, s) => Math.max(ms, s.endMs), 0) - speech[speech.length - 1].endMs) : null,
    cuts: kind === 'cut' ? timeline.rows.filter((r) => (r.source.trim() !== '' || r.spokenToMs !== null) && (r.spokenToMs ?? r.openedMs) <= untilMs).length : 0,
  };
}
