import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';
import { useConversationDisplayStore } from '../../stores/conversationDisplayStore';
import { useFocusViewStore } from '../../stores/focusViewStore';
import { useSubtitleStore } from '../../stores/subtitleStore';
import { useViewSize } from './useViewSize';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: vi.fn(async (_key: string, def: unknown) => def),
      setSetting: vi.fn(async () => ({ success: true })),
    }),
  },
}));

describe('useViewSize', () => {
  beforeEach(() => {
    useConversationDisplayStore.setState({ view: 'expanded', compactMode: false, fontSize: 14 });
    useSubtitleStore.setState({ view: 'expanded', compactMode: false, fontSize: 24 });
    useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation }, subtitle: { ...FOCUS_DEFAULTS.subtitle } });
  });

  it("is the shared text size under Detailed and Compact", async () => {
    const { result } = renderHook(() => useViewSize('conversation'));
    expect(result.current).toMatchObject({ size: 14, min: 12, max: 64 });
    await act(async () => { result.current.setSize(16); });
    expect(useConversationDisplayStore.getState().fontSize).toBe(16);
    expect(useFocusViewStore.getState().conversation.size).toBe(22);
  });

  it("is the Focus view's big line under Focus", async () => {
    useConversationDisplayStore.setState({ view: 'focus' });
    const { result } = renderHook(() => useViewSize('conversation'));
    expect(result.current).toMatchObject({ size: 22, min: 12, max: 64 });
    await act(async () => { result.current.setSize(24); });
    expect(useFocusViewStore.getState().conversation.size).toBe(24);
    expect(useConversationDisplayStore.getState().fontSize).toBe(14);
  });

  it("follows caption mode's own view on that surface", async () => {
    useSubtitleStore.setState({ view: 'focus' });
    const { result } = renderHook(() => useViewSize('subtitle'));
    expect(result.current.size).toBe(32);
    await act(async () => { result.current.setSize(34); });
    expect(useFocusViewStore.getState().subtitle.size).toBe(34);
    expect(useSubtitleStore.getState().fontSize).toBe(24);
  });
});
