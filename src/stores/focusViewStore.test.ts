import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FOCUS_DEFAULTS } from '../lib/view/focusView';
import { useFocusViewStore } from './focusViewStore';

const mockSetSetting = vi.fn(async (_key: string, _value: unknown) => ({ success: true }));
const mockGetSetting = vi.fn(async (_key: string, def: unknown) => def);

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

  it('rolls the surface back when the write fails', async () => {
    mockSetSetting.mockImplementation(async () => ({ success: false }));
    await useFocusViewStore.getState().update('conversation', { header: 'none' });
    expect(useFocusViewStore.getState().conversation).toEqual(FOCUS_DEFAULTS.conversation);
  });
});
