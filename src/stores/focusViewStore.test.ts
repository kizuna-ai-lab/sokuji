import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FOCUS_DEFAULTS } from '../lib/view/focusView';
import { useFocusViewStore } from './focusViewStore';

const mockSetSetting = vi.fn(async (_key: string, _value: unknown) => ({ success: true }));
const mockGetSetting = vi.fn(async (_key: string, def: unknown, _opts?: { strict?: boolean }) => def);

vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: mockGetSetting,
      setSetting: mockSetSetting,
    }),
  },
}));

describe('focusViewStore', () => {
  beforeEach(() => {
    mockSetSetting.mockClear();
    mockGetSetting.mockClear();
    mockGetSetting.mockImplementation(async (_key: string, def: unknown) => def);
    mockSetSetting.mockImplementation(async () => ({ success: true }));
    useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation }, subtitle: { ...FOCUS_DEFAULTS.subtitle } });
  });

  it('holds each surface’s defaults before hydration', () => {
    const s = useFocusViewStore.getState();
    expect(s.conversation).toEqual(FOCUS_DEFAULTS.conversation);
    expect(s.subtitle).toEqual(FOCUS_DEFAULTS.subtitle);
  });

  it('hydrates each surface from its own key, clamped', async () => {
    mockGetSetting.mockImplementation(async (key: string, def: unknown) => {
      if (key === 'settings.common.focusView.main') return { size: 999, header: 'avatar' };
      if (key === 'settings.common.focusView.caption') return 'garbage';
      return def;
    });
    await useFocusViewStore.getState().hydrate();
    const s = useFocusViewStore.getState();
    expect(s.conversation).toEqual({ ...FOCUS_DEFAULTS.conversation, size: 64, header: 'avatar' });
    expect(s.subtitle).toEqual(FOCUS_DEFAULTS.subtitle);
    expect(mockGetSetting.mock.calls.map((c) => c[0]).sort()).toEqual([
      'settings.common.focusView.caption',
      'settings.common.focusView.main',
    ]);
  });

  it('updates one surface, leaves the other alone, and persists the whole object', async () => {
    await useFocusViewStore.getState().update('subtitle', { lines: 3 });
    const s = useFocusViewStore.getState();
    expect(s.subtitle).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 3 });
    expect(s.conversation).toEqual(FOCUS_DEFAULTS.conversation);
    expect(mockSetSetting).toHaveBeenCalledWith('settings.common.focusView.caption', { ...FOCUS_DEFAULTS.subtitle, lines: 3 });
  });

  it('clamps what it stores and persists', async () => {
    await useFocusViewStore.getState().update('conversation', { size: 100 });
    expect(useFocusViewStore.getState().conversation.size).toBe(64);
    expect(mockSetSetting).toHaveBeenCalledWith('settings.common.focusView.main', { ...FOCUS_DEFAULTS.conversation, size: 64 });
  });

  // The extension's side panel and caption overlay each hold their own copy: a write from one must not put back the
  // fields the other changed since it loaded.
  it('applies the change to what is stored, keeping fields another window changed', async () => {
    mockGetSetting.mockImplementation(async (key: string, def: unknown) =>
      key === 'settings.common.focusView.caption' ? { ...FOCUS_DEFAULTS.subtitle, lines: 1 } : def);
    await useFocusViewStore.getState().update('subtitle', { size: 34 });
    expect(mockSetSetting).toHaveBeenLastCalledWith('settings.common.focusView.caption', { ...FOCUS_DEFAULTS.subtitle, lines: 1, size: 34 });
    expect(useFocusViewStore.getState().subtitle).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 1, size: 34 });
  });

  it('lands two quick changes from this window, neither undoing the other', async () => {
    let stored: unknown = null;
    mockGetSetting.mockImplementation(async (key: string, def: unknown) =>
      key === 'settings.common.focusView.caption' && stored !== null ? stored : def);
    mockSetSetting.mockImplementation(async (_key: string, value: unknown) => {
      await new Promise((r) => setTimeout(r, 5));
      stored = value;
      return { success: true };
    });
    const { update } = useFocusViewStore.getState();
    await Promise.all([update('subtitle', { lines: 3 }), update('subtitle', { size: 40 })]);
    expect(stored).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 3, size: 40 });
    expect(useFocusViewStore.getState().subtitle).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 3, size: 40 });
  });

  // PR review: a non-strict read answers a failure with the default, so a failed read reset every other field; and
  // writing onto this window's copy instead could put back a field another window had changed since.
  it('writes nothing when the stored settings cannot be read, and shows this window\u2019s copy as it was', async () => {
    mockGetSetting.mockImplementation(async (_key: string, def: unknown, opts?: { strict?: boolean }) => {
      if (opts?.strict) throw new Error('storage down');
      return def;
    });
    useFocusViewStore.setState({ subtitle: { ...FOCUS_DEFAULTS.subtitle, lines: 4 } });
    await useFocusViewStore.getState().update('subtitle', { size: 34 });
    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(useFocusViewStore.getState().subtitle).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 4 });
  });

  // PR review: with both reads failing, the second change fell back to a copy holding the first one's unsaved value.
  it('shows the settings from before two quick changes whose reads both fail', async () => {
    mockGetSetting.mockImplementation(async (_key: string, def: unknown, opts?: { strict?: boolean }) => {
      if (opts?.strict) throw new Error('storage down');
      return def;
    });
    const { update } = useFocusViewStore.getState();
    await Promise.all([update('conversation', { header: 'none' }), update('conversation', { size: 30 })]);
    expect(useFocusViewStore.getState().conversation).toEqual(FOCUS_DEFAULTS.conversation);
  });

  // PR review: a change made while the boot-time load was still on its way was replaced by what that load read.
  it('keeps a change made while the settings were still loading, and loads the surface left untouched', async () => {
    let finishLoad: () => void = () => {};
    const loaded = new Promise<void>((r) => { finishLoad = r; });
    mockGetSetting.mockImplementation(async (key: string, def: unknown, opts?: { strict?: boolean }) => {
      if (opts?.strict) return def;
      await loaded;
      if (key === 'settings.common.focusView.main') return { ...FOCUS_DEFAULTS.conversation, size: 50 };
      if (key === 'settings.common.focusView.caption') return { ...FOCUS_DEFAULTS.subtitle, lines: 1 };
      return def;
    });
    const hydrating = useFocusViewStore.getState().hydrate();
    const changing = useFocusViewStore.getState().update('conversation', { size: 40 });
    expect(useFocusViewStore.getState().conversation.size).toBe(40);
    finishLoad();
    await Promise.all([hydrating, changing]);
    expect(useFocusViewStore.getState().conversation.size).toBe(40);
    expect(useFocusViewStore.getState().subtitle).toEqual({ ...FOCUS_DEFAULTS.subtitle, lines: 1 });
  });

  // The load waits in each surface's queue: one that fails must not stop the changes queued behind it.
  it('still writes later changes after a load that failed', async () => {
    mockGetSetting.mockImplementation(async (_key: string, def: unknown, opts?: { strict?: boolean }) => {
      if (!opts?.strict) throw new Error('storage down');
      return def;
    });
    await expect(useFocusViewStore.getState().hydrate()).rejects.toThrow('storage down');
    mockSetSetting.mockClear();
    await useFocusViewStore.getState().update('subtitle', { lines: 3 });
    expect(mockSetSetting).toHaveBeenCalledWith('settings.common.focusView.caption', { ...FOCUS_DEFAULTS.subtitle, lines: 3 });
  });

  // PR review: a change made during that load whose read then failed put back the defaults, and the load, seeing the
  // surface changed, left them on screen while the stored settings said otherwise.
  it('shows the loaded settings when a change made while they were loading cannot be written', async () => {
    let finishLoad: () => void = () => {};
    const loaded = new Promise<void>((r) => { finishLoad = r; });
    mockGetSetting.mockImplementation(async (key: string, def: unknown, opts?: { strict?: boolean }) => {
      if (opts?.strict) throw new Error('storage down');
      await loaded;
      return key === 'settings.common.focusView.main' ? { ...FOCUS_DEFAULTS.conversation, size: 50 } : def;
    });
    const hydrating = useFocusViewStore.getState().hydrate();
    const changing = useFocusViewStore.getState().update('conversation', { size: 40 });
    finishLoad();
    await Promise.all([hydrating, changing]);
    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(useFocusViewStore.getState().conversation).toEqual({ ...FOCUS_DEFAULTS.conversation, size: 50 });
  });

  // PR review: the second of two failed changes rolled back to the first one's unsaved value.
  it('shows what is stored after two quick changes that both fail to save', async () => {
    mockSetSetting.mockImplementation(async () => ({ success: false }));
    const { update } = useFocusViewStore.getState();
    await Promise.all([update('conversation', { header: 'none' }), update('conversation', { size: 30 })]);
    expect(useFocusViewStore.getState().conversation).toEqual(FOCUS_DEFAULTS.conversation);
  });

  it('rolls the surface back when the write fails', async () => {
    mockSetSetting.mockImplementation(async () => ({ success: false }));
    await useFocusViewStore.getState().update('conversation', { header: 'none' });
    expect(useFocusViewStore.getState().conversation).toEqual(FOCUS_DEFAULTS.conversation);
  });
});
