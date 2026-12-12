/**
 * A per-stage, reference-counted pool of loaded models. Connections (legs) that resolve to the same first plan share
 * one loaded backend; the last release unloads it and frees its ledger claim. The pool never serialises itself:
 * `acquire` and `reuse` run inside the caller's per-stage chain, and `release` queues its unload on that same chain
 * through `serial`, so an acquire that lands before the queued unload runs revives the entry instead of losing it.
 */
import { ledgerRelease } from './accel/ledger';
import type { Plan } from './planner';

export interface Loaded<B> {
  backend: B;
  resolved: Record<string, unknown>;
}

export interface PoolEntry<B> {
  /** entryKey(stage, plans[0]); also the entry's ledger key. */
  readonly key: string;
  readonly backend: B;
  readonly resolved: Record<string, unknown>;
  readonly refs: number;
  /** FIFO, one at a time (a backend is not reentrant); a rejection does not block the next call. */
  lane<T>(fn: () => Promise<T>): Promise<T>;
}

/** What a connection asked for, before planning: the same request maps to the same entry without re-resolving. */
export function requestKey(modelId: string, device: string, pin: string | null): string {
  return `${modelId}|${device}|${pin ?? ''}`;
}

/** What got loaded: the first plan decides the artifact and device, so equal first plans share a backend. */
export function entryKey(stage: string, plan: Plan): string {
  return `${stage}|${plan.artifact}|${plan.device}`;
}

class Entry<B> implements PoolEntry<B> {
  refs = 1;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly key: string, readonly backend: B, readonly resolved: Record<string, unknown>) {}

  lane<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn);
    this.tail = run.then(() => {}, () => {});
    return run;
  }
}

export class ModelPool<B extends { unload?(): Promise<void> | void }> {
  private readonly byKey = new Map<string, Entry<B>>();
  private readonly byRequest = new Map<string, string>();

  /** `serial` is the stage's exclusive chain; the default runs inline (single-caller use). */
  constructor(private readonly stage: string, private readonly serial: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()) {}

  /** +1 ref on the entry this request already maps to, or null when it maps to nothing live. */
  reuse(requestKey: string): PoolEntry<B> | null {
    const key = this.byRequest.get(requestKey);
    const entry = key === undefined ? undefined : this.byKey.get(key);
    if (!entry) return null;
    entry.refs += 1;
    return entry;
  }

  /** +1 ref on the entry for `plans[0]`, loading it first when absent; a failed load stores nothing. */
  async acquire(requestKey: string, plans: readonly Plan[], load: (key: string) => Promise<Loaded<B>>): Promise<PoolEntry<B>> {
    const key = entryKey(this.stage, plans[0]);
    let entry = this.byKey.get(key);
    if (entry) {
      entry.refs += 1;
    } else {
      const { backend, resolved } = await load(key);
      entry = new Entry(key, backend, resolved);
      this.byKey.set(key, entry);
    }
    this.byRequest.set(requestKey, key);
    return entry;
  }

  /**
   * -1 ref. At zero the unload is queued on `serial` and re-checks there: an acquire that got in first keeps the entry.
   * A release of an entry already at zero is ignored: below zero, the queued unload would skip it and the model stay.
   */
  release(entry: PoolEntry<B>): Promise<void> {
    const e = entry as Entry<B>;
    if (e.refs <= 0) return Promise.resolve();
    e.refs -= 1;
    if (e.refs > 0) return Promise.resolve();
    return this.serial(async () => {
      if (e.refs !== 0 || this.byKey.get(e.key) !== e) return;
      await this.unload(e);
    });
  }

  /**
   * Unloads now every entry no session holds (its unload still queued) except the one `next` maps to, and answers
   * whether any went. Only from inside the caller's chain, before it loads: a session that re-inits with a different
   * model would otherwise hold both while the old one's unload waits behind this very init. A failed unload goes to
   * `onError` and the next entry is still tried; the entry is gone and its claim freed either way.
   */
  async dropIdle(next: Plan, onError: (e: unknown) => void = () => {}): Promise<boolean> {
    const keep = entryKey(this.stage, next);
    let dropped = false;
    for (const e of [...this.byKey.values()]) {
      if (e.refs !== 0 || e.key === keep) continue;
      dropped = true;
      try {
        await this.unload(e);
      } catch (err) {
        onError(err);
      }
    }
    return dropped;
  }

  private async unload(e: Entry<B>): Promise<void> {
    this.byKey.delete(e.key);
    for (const [rk, k] of this.byRequest) if (k === e.key) this.byRequest.delete(rk);
    try {
      await e.backend.unload?.();
    } finally {
      // The entry is already unreachable, so a failed unload must not leave its claim inflating other stages' reserve.
      ledgerRelease(e.key);
    }
  }

  entries(): PoolEntry<B>[] {
    return [...this.byKey.values()];
  }
}
