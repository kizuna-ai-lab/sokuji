import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';
import { useConversationDisplayStore } from '../../stores/conversationDisplayStore';
import { useFocusViewStore } from '../../stores/focusViewStore';
import useSettingsStore from '../../stores/settingsStore';
import { useSubtitleStore } from '../../stores/subtitleStore';
import { useSideModes } from './useSideModes';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: vi.fn(async (_key: string, def: unknown) => def),
      setSetting: vi.fn(async () => ({ success: true })),
    }),
  },
}));

describe('useSideModes', () => {
  beforeEach(() => {
    useSettingsStore.setState({ speakerDisplayMode: 'both', participantDisplayMode: 'both' });
    useSubtitleStore.setState({ view: 'expanded', compactMode: false, speakerDisplayMode: 'both', participantDisplayMode: 'both' });
    useConversationDisplayStore.setState({ view: 'expanded', compactMode: false });
    useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation }, subtitle: { ...FOCUS_DEFAULTS.subtitle } });
  });

  it("reads and sets the main window's shared modes under Detailed and Compact", async () => {
    useSettingsStore.setState({ speakerDisplayMode: 'source' });
    const { result } = renderHook(() => useSideModes('conversation'));
    expect(result.current.mine).toBe('source');
    await act(async () => { result.current.setTheirs('translation'); });
    expect(useSettingsStore.getState().participantDisplayMode).toBe('translation');
    expect(useFocusViewStore.getState().conversation.theirs).toBe('both');
  });

  it("reads and sets the main window's Focus modes under Focus, leaving the shared ones alone", async () => {
    useConversationDisplayStore.setState({ view: 'focus' });
    useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation, mine: 'none' } });
    const { result } = renderHook(() => useSideModes('conversation'));
    expect(result.current.mine).toBe('none');
    await act(async () => { result.current.setTheirs('source'); });
    expect(useFocusViewStore.getState().conversation.theirs).toBe('source');
    expect(useSettingsStore.getState().participantDisplayMode).toBe('both');
  });

  it("reads and sets caption mode's own modes, by its own view", async () => {
    useConversationDisplayStore.setState({ view: 'focus' });
    const { result, rerender } = renderHook(() => useSideModes('subtitle'));
    await act(async () => { result.current.setMine('translation'); });
    expect(useSubtitleStore.getState().speakerDisplayMode).toBe('translation');
    expect(useFocusViewStore.getState().subtitle.mine).toBe('both');

    useSubtitleStore.setState({ view: 'focus' });
    rerender();
    expect(result.current.mine).toBe('both');
    await act(async () => { result.current.setMine('source'); });
    expect(useFocusViewStore.getState().subtitle.mine).toBe('source');
    expect(useSubtitleStore.getState().speakerDisplayMode).toBe('translation');
  });
});
