import type { Clock } from '../contract/clock';
import { describeCause } from '../diagnostics/describeCause';

/** A release that threw, rejected or overran its timeout. */
export interface ReleaseFailure {
  name: string;
  message: string;
}

interface Entry {
  name: string;
  release: () => Promise<void> | void;
}

/**
 * Every resource a run acquires, pushed with its release the moment it is
 * acquired (spec: "A run"). Stop, failure and cancel all unwind it the same
 * way: last in first out, one release at a time, each bounded by a timeout,
 * once. It replaces today's five hand-written rollback lists.
 */
export class ResourceStack {
  private readonly entries: Entry[] = [];
  private unwinding: Promise<void> | null = null;
  private abandoned = false;
  /** The releases that were started and have not finished, one that an unwind gave up on among them. */
  private readonly fired = new Set<Promise<void>>();

  constructor(
    private readonly clock: Clock,
    private readonly timeoutMs: number,
    private readonly onFailure: (failure: ReleaseFailure) => void,
  ) {}

  get unwound(): boolean {
    return this.unwinding !== null;
  }

  /**
   * Pushes a release. Once unwinding has begun the release runs at once
   * instead: a resource that finished opening after a cancel is closed, never
   * kept.
   */
  defer(name: string, release: () => Promise<void> | void): void {
    if (this.abandoned) {
      this.fireNow({ name, release });
      return;
    }
    if (this.unwinding) {
      void this.release({ name, release });
      return;
    }
    this.entries.push({ name, release });
  }

  /** Releases everything, last pushed first. Every call returns the same promise. */
  unwind(): Promise<void> {
    this.unwinding ??= this.run();
    return this.unwinding;
  }

  /**
   * `pagehide`: fires every remaining release now, last pushed first, without
   * awaiting any — a release that awaits the network must not hold back the
   * ones below it. The stack counts as unwound: a later `defer` runs at once.
   * Resolves once all of them have finished, and the one an unwind had under
   * way; nothing bounds it here, so a release that hangs holds it open.
   */
  abandon(): Promise<void> {
    this.abandoned = true;
    this.unwinding ??= Promise.resolve();
    for (let entry = this.entries.pop(); entry; entry = this.entries.pop()) this.fireNow(entry);
    return this.allReleased(this.unwinding);
  }

  private async allReleased(unwinding: Promise<void>): Promise<void> {
    await unwinding;
    while (this.fired.size > 0) await Promise.all(this.fired);
  }

  /** Starts `entry`'s release now, on this stack; a throw or a rejection is reported, and holds back no other release. */
  private fireNow(entry: Entry): void {
    const fail = (error: unknown) => this.onFailure({ name: entry.name, message: describeCause(error) });
    try {
      const release: Promise<void> = Promise.resolve(entry.release()).catch(fail).then(() => { this.fired.delete(release); });
      this.fired.add(release);
    } catch (error) {
      fail(error);
    }
  }

  private async run(): Promise<void> {
    for (let entry = this.entries.pop(); entry; entry = this.entries.pop()) {
      await this.release(entry);
    }
  }

  private release(entry: Entry): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (failure: ReleaseFailure | null) => {
        if (settled) return;
        settled = true;
        cancel();
        if (failure) this.onFailure(failure);
        resolve();
      };
      const cancel = this.clock.setTimeout(
        () => finish({ name: entry.name, message: `timed out after ${this.timeoutMs} ms` }),
        this.timeoutMs,
      );
      const release: Promise<void> = Promise.resolve()
        .then(entry.release)
        .then(
          () => finish(null),
          (error) => finish({ name: entry.name, message: describeCause(error) }),
        )
        .then(() => { this.fired.delete(release); });
      this.fired.add(release);
    });
  }
}
