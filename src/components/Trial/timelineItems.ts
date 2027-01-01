import type { Block, Cut, LaneId, Timeline } from '../../lib/trial/timeline';
import type { Ref } from '../../lib/contract/adapter';

/** What can be picked on the timeline. `key` stays the same while a running try grows. */
export type Item = { key: string } & ({ kind: 'block'; block: Block; /** Its sentence ended because the user let go. */ released: boolean } | { kind: 'cut'; cut: Cut });

export function itemsOf({ blocks, cuts }: Timeline): readonly Item[] {
  const released = new Set<Ref>(cuts.filter((c) => c.kind === 'release').map((c) => c.row));
  const seen = new Map<string, number>();
  const unique = (key: string) => {
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n === 0 ? key : `${key}:${n}`;
  };
  return [
    ...cuts.map((cut): Item => ({ key: unique(`cut:${cut.kind}:${cut.row}`), kind: 'cut', cut })),
    ...blocks.map((block): Item => ({
      key: unique(`${block.lane}:${block.part ?? ''}:${block.row ?? ''}:${Math.round(block.fromMs)}`),
      kind: 'block', block, released: block.row !== undefined && released.has(block.row),
    })),
  ];
}

/** Lanes that are the result, not something waited for. */
const RESULT: ReadonlySet<LaneId> = new Set<LaneId>(['speech', 'heard', 'shown', 'source-text', 'target-text']);

export const isResult = (lane: LaneId): boolean => RESULT.has(lane);

/** The `n` longest waits, in the order they came. */
export function longestWaits(items: readonly Item[], n: number): Array<Extract<Item, { kind: 'block' }>> {
  const long = ({ block }: Extract<Item, { kind: 'block' }>) => block.toMs - block.fromMs;
  return items
    .filter((i): i is Extract<Item, { kind: 'block' }> => i.kind === 'block' && !isResult(i.block.lane))
    .sort((a, b) => long(b) - long(a))
    .slice(0, n)
    .sort((a, b) => a.block.fromMs - b.block.fromMs);
}
