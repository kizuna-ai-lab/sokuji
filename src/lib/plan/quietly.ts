// src/lib/plan/quietly.ts
//
// A call whose outcome nobody hears, for the leg shapes and the typed path alike. A leaf: it imports nothing, so
// every module of the plan may import it without a cycle.

/** Runs a stop, or another call a unit may throw from or reject, when its outcome is nobody's to hear. */
export function quietly(run: () => Promise<void> | void): void {
  try {
    void Promise.resolve(run()).catch(() => {});
  } catch {
    // Thrown before its first await: the same nobody.
  }
}
