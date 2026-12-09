import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useConversationDisplayStore } from '../../stores/conversationDisplayStore';
import { useSubtitleStore } from '../../stores/subtitleStore';
import { ViewCycleButton } from './ViewCycleButton';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, fallback?: unknown, opts?: Record<string, unknown>) => {
      const s = typeof fallback === 'string' ? fallback : key;
      return s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts?.[k] ?? ''));
    },
  }),
}));
vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: vi.fn(async (_key: string, def: unknown) => def),
      setSetting: vi.fn(async () => ({ success: true })),
    }),
  },
}));

const button = () => screen.getByRole('button', { name: /^View:/ });

describe('ViewCycleButton', () => {
  beforeEach(() => {
    useConversationDisplayStore.setState({ view: 'expanded', compactMode: false });
    useSubtitleStore.setState({ view: 'compact', compactMode: true });
  });

  it("is named by the surface's current view and the one a click goes to, with the current view's icon", () => {
    const { container } = render(<ViewCycleButton surface="conversation" className="font-size-btn" />);
    expect(button()).toHaveAccessibleName('View: Detailed (click for Compact)');
    expect(button()).toHaveAttribute('title', 'View: Detailed (click for Compact)');
    expect(button()).toHaveClass('font-size-btn');
    expect(container.querySelector('svg.lucide-chevrons-down-up')).not.toBeNull();
    act(() => { useConversationDisplayStore.setState({ view: 'focus' }); });
    expect(button()).toHaveAccessibleName('View: Focus (click for Detailed)');
    expect(container.querySelector('svg.lucide-captions')).not.toBeNull();
  });

  it('goes through the three views, one per click, and back to the first', () => {
    render(<ViewCycleButton surface="conversation" className="font-size-btn" />);
    fireEvent.click(button());
    expect(useConversationDisplayStore.getState().view).toBe('compact');
    fireEvent.click(button());
    expect(useConversationDisplayStore.getState().view).toBe('focus');
    fireEvent.click(button());
    expect(useConversationDisplayStore.getState().view).toBe('expanded');
  });

  it('opens no menu', () => {
    render(<ViewCycleButton surface="conversation" className="font-size-btn" />);
    expect(button()).not.toHaveAttribute('aria-haspopup');
    fireEvent.click(button());
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it("switches caption mode's own view on that surface, and leaves the main window's", () => {
    render(<ViewCycleButton surface="subtitle" className="subtitle-bar__btn" />);
    expect(button()).toHaveAccessibleName('View: Compact (click for Focus)');
    fireEvent.click(button());
    expect(useSubtitleStore.getState().view).toBe('focus');
    expect(useConversationDisplayStore.getState().view).toBe('expanded');
  });
});
