/** Isolated so tests can replace the worker. */
export function createMecariWorker(): Worker {
  return new Worker(new URL('./mecari.worker.ts', import.meta.url), { type: 'module' });
}
