/**
 * The three ways each surface (the main window, caption mode) can draw the conversation. Shown as Detailed, Compact
 * and Focus; the code keeps `expanded` for Detailed, the name its classes, tests and comments have always used.
 */
export type DisplayView = 'expanded' | 'compact' | 'focus';

/** In menu order. */
export const DISPLAY_VIEWS: readonly DisplayView[] = ['expanded', 'compact', 'focus'];

/**
 * The view to open in: the stored one when this version knows it, else the one the old compact switch implies
 * (a store never written by this version, or a value from a newer one).
 */
export function viewFrom(stored: unknown, compactMode: boolean): DisplayView {
  if (DISPLAY_VIEWS.includes(stored as DisplayView)) return stored as DisplayView;
  return compactMode ? 'compact' : 'expanded';
}

/** A store's view fields as hydrated: the view, and the compact switch it implies. */
export function viewState(stored: unknown, compactMode: boolean): { view: DisplayView; compactMode: boolean } {
  const view = viewFrom(stored, compactMode);
  return { view, compactMode: view === 'compact' };
}
