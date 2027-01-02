/**
 * The silence before the first word, which the tab leaves out: its 0 is where the speech begins. Only what is drawn
 * and played is moved; the recording keeps its silence, or a replay would not be the same try.
 */
import type { Timeline } from '../../lib/trial/timeline';
import { BAR_MS } from './peaks';

/** How much of the start to leave out: up to the first speech, in whole bars, and nothing that was seen to happen. */
export function leadOf({ speech, blocks, cuts }: Timeline): number {
  if (speech.length === 0) return 0;
  // The user's own voice as push-to-translate sent it is sent in silence too.
  const firstMs = Math.min(speech[0].startMs, ...cuts.map((c) => c.atMs), ...blocks.filter((b) => !b.original).map((b) => b.fromMs));
  return Math.max(0, Math.floor(firstMs / BAR_MS) * BAR_MS);
}

/** The timeline from `leadMs` on. */
export function without(leadMs: number, timeline: Timeline): Timeline {
  if (leadMs === 0) return timeline;
  const at = (ms: number) => Math.max(0, ms - leadMs);
  const maybe = (ms: number | null) => (ms === null ? null : ms - leadMs);
  const spans = (list: Timeline['speech']) => list.filter((s) => s.endMs > leadMs).map((s) => ({ startMs: at(s.startMs), endMs: at(s.endMs) }));
  return {
    ...timeline,
    blocks: timeline.blocks.filter((b) => b.toMs >= leadMs).map((b) => ({ ...b, fromMs: at(b.fromMs), toMs: at(b.toMs), ...(b.tickMs === undefined ? {} : { tickMs: at(b.tickMs) }) })),
    cuts: timeline.cuts.filter((c) => c.atMs >= leadMs).map((c) => ({ ...c, atMs: c.atMs - leadMs })),
    held: spans(timeline.held),
    speech: spans(timeline.speech),
    lengthMs: at(timeline.lengthMs),
    rows: timeline.rows.map((r) => ({ ...r, openedMs: r.openedMs - leadMs, spokenFromMs: maybe(r.spokenFromMs), spokenToMs: maybe(r.spokenToMs), heardFromMs: maybe(r.heardFromMs), heardToMs: maybe(r.heardToMs) })),
  };
}
