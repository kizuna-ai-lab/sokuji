import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useConversationDisplayStore } from '../../stores/conversationDisplayStore';
import { useSubtitleStore } from '../../stores/subtitleStore';
import { ViewMenuButton } from './ViewMenuButton';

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
const items = () => screen.getAllByRole('menuitemradio');

describe('ViewMenuButton', () => {
  beforeEach(() => {
    useConversationDisplayStore.setState({ view: 'expanded', compactMode: false });
    useSubtitleStore.setState({ view: 'compact', compactMode: true });
  });

  it("is named by the surface's current view, with that view's icon", () => {
    const { container } = render(<ViewMenuButton surface="conversation" className="font-size-btn" />);
    expect(button()).toHaveAccessibleName('View: Detailed');
    expect(button()).toHaveClass('font-size-btn');
    expect(container.querySelector('svg.lucide-chevrons-down-up')).not.toBeNull();
    act(() => { useConversationDisplayStore.setState({ view: 'focus' }); });
    expect(button()).toHaveAccessibleName('View: Focus');
    expect(container.querySelector('svg.lucide-captions')).not.toBeNull();
  });

  it('opens a menu of the three views, the current one checked', async () => {
    render(<ViewMenuButton surface="conversation" className="font-size-btn" />);
    fireEvent.click(button());
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(items().map((i) => i.textContent)).toEqual(['Detailed', 'Compact', 'Focus']);
    expect(items().map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(document.activeElement).toBe(items()[0]));
  });

  // Review: in the extension's caption overlay (an iframe 140px tall, or less) the menu ran past the frame's edge and
  // Focus could not be reached. Held to the room there is, it scrolls instead, as the settings popover does.
  it('holds its height to the room in the window and scrolls inside it', async () => {
    render(<ViewMenuButton surface="subtitle" className="subtitle-bar__btn" />);
    fireEvent.click(button());
    const menu = screen.getByRole('menu');
    await waitFor(() => expect(menu.style.maxHeight).toMatch(/^\d+(\.\d+)?px$/));
    expect(menu.style.overflowY).toBe('auto');
  });

  it('moves with the arrow keys, sets the view chosen with Enter, and closes', async () => {
    render(<ViewMenuButton surface="conversation" className="font-size-btn" />);
    fireEvent.click(button());
    await waitFor(() => expect(document.activeElement).toBe(items()[0]));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[2]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Enter' }); });
    expect(useConversationDisplayStore.getState().view).toBe('focus');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('closes on Escape and gives the focus back to the button', async () => {
    render(<ViewMenuButton surface="conversation" className="font-size-btn" />);
    fireEvent.click(button());
    await waitFor(() => expect(document.activeElement).toBe(items()[0]));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(useConversationDisplayStore.getState().view).toBe('expanded');
  });

  it("sets caption mode's own view on that surface", async () => {
    render(<ViewMenuButton surface="subtitle" className="subtitle-bar__btn" />);
    expect(button()).toHaveAccessibleName('View: Compact');
    fireEvent.click(button());
    await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Detailed' })); });
    expect(useSubtitleStore.getState().view).toBe('expanded');
    expect(useConversationDisplayStore.getState().view).toBe('expanded');
  });
});
