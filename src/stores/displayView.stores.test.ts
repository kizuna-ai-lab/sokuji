import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConversationDisplayStore } from './conversationDisplayStore';
import { useSubtitleStore } from './subtitleStore';

const stored = new Map<string, unknown>();
const setSetting = vi.fn(async (_key: string, _value: unknown) => ({ success: true }));

vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (key: string, def: unknown) => (stored.has(key) ? stored.get(key) : def),
      setSetting: (key: string, value: unknown) => setSetting(key, value),
    }),
  },
}));
vi.mock('../components/Subtitle/surfaces/getSubtitleSurface', () => ({
  getSubtitleSurface: () => ({ enter: vi.fn(), exit: vi.fn(), setFullscreen: vi.fn(), setAlwaysOnTop: vi.fn(async () => {}) }),
}));

// The same contract on both surfaces' stores.
const SURFACES = [
  { name: 'conversationDisplayStore', store: useConversationDisplayStore, prefix: 'settings.common.conversationDisplay' },
  { name: 'subtitleStore', store: useSubtitleStore, prefix: 'settings.common.subtitle' },
] as const;

describe.each(SURFACES)('$name view', ({ store, prefix }) => {
  beforeEach(() => {
    stored.clear();
    setSetting.mockClear();
    setSetting.mockImplementation(async () => ({ success: true }));
    // Two stores of different shapes: reset only the fields this file is about.
    (store.setState as (partial: { view: 'expanded'; compactMode: false }) => void)({ view: 'expanded', compactMode: false });
  });

  it('starts in the expanded view', () => {
    expect(store.getState().view).toBe('expanded');
  });

  it('hydrates the view from the old compact switch when no view was stored', async () => {
    stored.set(`${prefix}.compactMode`, true);
    await store.getState().hydrate();
    expect(store.getState()).toMatchObject({ view: 'compact', compactMode: true });
  });

  it('hydrates a stored view', async () => {
    stored.set(`${prefix}.view`, 'focus');
    stored.set(`${prefix}.compactMode`, false);
    await store.getState().hydrate();
    expect(store.getState()).toMatchObject({ view: 'focus', compactMode: false });
  });

  it('sets a view and writes the compact switch with it, for older versions', async () => {
    await store.getState().setView('focus');
    expect(store.getState()).toMatchObject({ view: 'focus', compactMode: false });
    expect(setSetting).toHaveBeenCalledWith(`${prefix}.view`, 'focus');
    expect(setSetting).toHaveBeenCalledWith(`${prefix}.compactMode`, false);

    await store.getState().setView('compact');
    expect(store.getState()).toMatchObject({ view: 'compact', compactMode: true });
    expect(setSetting).toHaveBeenCalledWith(`${prefix}.compactMode`, true);
  });

  it('keeps setCompactMode as a way to set the view', async () => {
    await store.getState().setCompactMode(true);
    expect(store.getState()).toMatchObject({ view: 'compact', compactMode: true });
    await store.getState().setCompactMode(false);
    expect(store.getState()).toMatchObject({ view: 'expanded', compactMode: false });
  });

  it('rolls back the view and the compact switch when the view write fails', async () => {
    setSetting.mockImplementation(async (key: string) => ({ success: !key.endsWith('.view') }));
    await store.getState().setView('compact');
    expect(store.getState()).toMatchObject({ view: 'expanded', compactMode: false });
  });

  // PR review: with no view stored yet, a compact switch written beside a failed view write chose the unsaved view
  // on the next start.
  it('leaves the compact switch unwritten when the view write fails', async () => {
    setSetting.mockImplementation(async (key: string) => ({ success: !key.endsWith('.view') }));
    await store.getState().setView('compact');
    expect(setSetting.mock.calls.map((c) => c[0])).not.toContain(`${prefix}.compactMode`);
  });
});
