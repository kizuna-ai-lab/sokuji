import { registerOccupied, type Occupied } from './occupied';

/** Tests: what code outside React reads as occupying the app; a function is read live. */
export function occupiedBy(what: Occupied | (() => Occupied)): void {
  registerOccupied({ get: typeof what === 'function' ? what : () => what, subscribe: () => () => {} });
}
