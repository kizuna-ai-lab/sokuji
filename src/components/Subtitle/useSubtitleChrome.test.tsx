import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

const setFullscreen = vi.fn(async () => {});
const chromeView = vi.hoisted(() => ({ current: 'expanded' as 'expanded' | 'compact' | 'focus' }));
let fullscreen = false;
let locked = false;

vi.mock('../../stores/settingsStore', () => ({
  __esModule: true,
  default: { getState: () => ({ __syncSubtitleFullscreen: vi.fn(), subtitleModeActive: false }) },
  useSubtitleFullscreen: () => fullscreen,
  useSetSubtitleFullscreen: () => setFullscreen,
}));
vi.mock('../../stores/subtitleStore', () => ({
  useSubtitleSettings: () => ({ bgColor: '#000000', bgOpacity: 80, fontSize: 24, compactMode: false, view: chromeView.current, sourceTextColor: '#FF00FF', translationTextColor: '#00FF00' }),
  useSaveSubtitleWindowBounds: () => vi.fn(async () => {}),
  useSubtitlePositionLocked: () => locked,
}));
vi.mock('./useOverlayDragResize', () => ({ useOverlayDragResize: () => ({ resizeHandleProps: {} }) }));

const { useSubtitleChrome, getHighlightOverlayForBg } = await import('./useSubtitleChrome');
const { useFocusViewStore } = await import('../../stores/focusViewStore');
const { FOCUS_DEFAULTS } = await import('../../lib/view/focusView');

function Probe({ surface, onExit, forceVisible }: { surface: 'electron' | 'extension-overlay'; onExit: () => void; forceVisible?: boolean }) {
  const chrome = useSubtitleChrome({ surface, onExit, forceVisible });
  return (
    <div ref={chrome.rootRef} {...chrome.rootProps}>
      <div className="subtitle-bar"><button type="button" data-testid="bar-button" /></div>
      <div data-testid="captions" />
      {chrome.resizeHandles}
    </div>
  );
}

const opacityOf = (root: HTMLElement) => root.style.getPropertyValue('--bar-opacity');

beforeEach(() => {
  cleanup();
  fullscreen = false;
  locked = false;
  setFullscreen.mockClear();
  vi.useRealTimers();
  chromeView.current = 'expanded';
  useFocusViewStore.setState({ subtitle: { ...FOCUS_DEFAULTS.subtitle } });
});

describe('useSubtitleChrome', () => {
  it('leaves subtitle mode on Escape, and leaves fullscreen first when in it', () => {
    const onExit = vi.fn();
    const { unmount } = render(<Probe surface="electron" onExit={onExit} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onExit).toHaveBeenCalledTimes(1);
    unmount();
    fullscreen = true;
    render(<Probe surface="electron" onExit={onExit} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(setFullscreen).toHaveBeenCalledWith(false);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('gives the root its class, background and the text colour variable', () => {
    const { container } = render(<Probe surface="electron" onExit={() => {}} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('subtitle-app');
    expect(root.style.background).not.toBe('');
    expect(root.style.getPropertyValue('--subtitle-source-color')).toBe('#FF00FF');
  });

  it('draws the resize handles only on an unlocked overlay', () => {
    const count = (surface: 'electron' | 'extension-overlay') => {
      const { container, unmount } = render(<Probe surface={surface} onExit={() => {}} />);
      const n = container.querySelectorAll('.subtitle-app__resize').length;
      unmount();
      return n;
    };
    expect(count('extension-overlay')).toBe(8);
    expect(count('electron')).toBe(0);
    locked = true;
    expect(count('extension-overlay')).toBe(0);
  });

  // The bar's names live in its buttons' hover tooltips; a pointer resting on
  // a button to read one must not have the bar fade from under it (user
  // feedback 2026-10-07).
  describe('auto-hide while the pointer rests on the bar', () => {
    beforeEach(() => vi.useFakeTimers());

    it('keeps the bar visible past the idle timeout while the pointer is still over it', () => {
      const { container, getByTestId } = render(<Probe surface="electron" onExit={() => {}} />);
      const root = container.firstElementChild as HTMLElement;
      act(() => { fireEvent.mouseMove(getByTestId('bar-button')); });
      act(() => { vi.advanceTimersByTime(5000); });
      expect(opacityOf(root)).toBe('1');
    });

    it('marks the root with whether the bar is showing, so the expanded list hides its scrollbar with it', () => {
      const { container, getByTestId } = render(<Probe surface="electron" onExit={() => {}} />);
      const root = container.firstElementChild as HTMLElement;
      expect(root.getAttribute('data-bar-visible')).toBe('true');
      act(() => { fireEvent.mouseMove(getByTestId('captions')); });
      act(() => { vi.advanceTimersByTime(5000); });
      expect(root.getAttribute('data-bar-visible')).toBe('false');
      act(() => { fireEvent.mouseMove(getByTestId('captions')); });
      expect(root.getAttribute('data-bar-visible')).toBe('true');
    });

    it('hides it once the pointer moves off the bar onto the captions', () => {
      const { container, getByTestId } = render(<Probe surface="electron" onExit={() => {}} />);
      const root = container.firstElementChild as HTMLElement;
      act(() => { fireEvent.mouseMove(getByTestId('bar-button')); });
      act(() => { fireEvent.mouseMove(getByTestId('captions')); });
      act(() => { vi.advanceTimersByTime(5000); });
      expect(opacityOf(root)).toBe('0');
    });

    // A hidden bar takes no pointer events, so a pointer that comes to rest
    // where it was lands its last move on the captions under it — and the
    // bar it brought back is under it by the time the countdown runs out.
    it('keeps the bar up when the pointer came to rest where the hidden bar was', () => {
      const { container, getByTestId } = render(<Probe surface="electron" onExit={() => {}} />);
      const root = container.firstElementChild as HTMLElement;
      // jsdom has no hit testing; this one stands in for the browser's.
      const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
      doc.elementFromPoint = (x, y) => (x === 40 && y === 10 ? getByTestId('bar-button') : null);
      try {
        act(() => { fireEvent.mouseMove(getByTestId('captions'), { clientX: 40, clientY: 10 }); });
        act(() => { vi.advanceTimersByTime(5000); });
        expect(opacityOf(root)).toBe('1');
      } finally {
        delete doc.elementFromPoint;
      }
    });

    it('hides it once the pointer leaves the window from the bar', () => {
      const { container, getByTestId } = render(<Probe surface="electron" onExit={() => {}} />);
      const root = container.firstElementChild as HTMLElement;
      act(() => { fireEvent.mouseMove(getByTestId('bar-button')); });
      act(() => { fireEvent.mouseLeave(root); });
      act(() => { vi.advanceTimersByTime(5000); });
      expect(opacityOf(root)).toBe('0');
    });
  });

  // Follow-up D: the overlay's hold-to-talk control moved into the bar, which
  // auto-hides on inactivity — a turn held with the mouse motionless over the
  // button must not have its own bar vanish out from under it.
  describe('forceVisible (the bar stays up while a turn is held)', () => {
    beforeEach(() => vi.useFakeTimers());

    it('keeps the bar visible past the idle timeout while forceVisible is true', () => {
      const { container, rerender } = render(<Probe surface="extension-overlay" onExit={() => {}} forceVisible={false} />);
      const root = container.firstElementChild as HTMLElement;
      // Arm the auto-hide the way real mouse activity would.
      act(() => { fireEvent.mouseMove(root); });
      rerender(<Probe surface="extension-overlay" onExit={() => {}} forceVisible={true} />);
      act(() => { vi.advanceTimersByTime(5000); });
      expect(opacityOf(root)).toBe('1');
    });

    it('reveals the bar immediately when forceVisible turns on, even if it had already hidden', () => {
      const { container, rerender } = render(<Probe surface="extension-overlay" onExit={() => {}} forceVisible={false} />);
      const root = container.firstElementChild as HTMLElement;
      act(() => { fireEvent.mouseMove(root); });
      act(() => { vi.advanceTimersByTime(5000); });
      expect(opacityOf(root)).toBe('0');
      rerender(<Probe surface="extension-overlay" onExit={() => {}} forceVisible={true} />);
      expect(opacityOf(root)).toBe('1');
    });

    it('resumes the idle countdown once forceVisible turns back off', () => {
      const { container, rerender } = render(<Probe surface="extension-overlay" onExit={() => {}} forceVisible={true} />);
      const root = container.firstElementChild as HTMLElement;
      rerender(<Probe surface="extension-overlay" onExit={() => {}} forceVisible={false} />);
      expect(opacityOf(root)).toBe('1');
      act(() => { vi.advanceTimersByTime(5000); });
      expect(opacityOf(root)).toBe('0');
    });
  });
});

describe('getHighlightOverlayForBg', () => {
  it('returns a translucent white overlay for the default black background', () => {
    expect(getHighlightOverlayForBg('#000000')).toBe('rgba(255,255,255,0.3)');
  });

  it('returns a translucent black overlay for a white background', () => {
    expect(getHighlightOverlayForBg('#ffffff')).toBe('rgba(0,0,0,0.3)');
  });

  it('flips at the YIQ midpoint (≈ 128)', () => {
    // YIQ for #555555 = 0.299*85 + 0.587*85 + 0.114*85 = 85 < 128 → dark → white overlay
    expect(getHighlightOverlayForBg('#555555')).toBe('rgba(255,255,255,0.3)');
    // YIQ for #aaaaaa = 170 > 128 → light → black overlay
    expect(getHighlightOverlayForBg('#aaaaaa')).toBe('rgba(0,0,0,0.3)');
  });

  it('weights the channels as relative luminance does', () => {
    // Pure red (#ff0000): luminance 0.21 → light → black (black text reads 5.25:1 on it, white 4.0:1;
    // the YIQ rule this replaced called it dark).
    expect(getHighlightOverlayForBg('#ff0000')).toBe('rgba(0,0,0,0.3)');
    // Pure green (#00ff00): luminance 0.72 → light → black
    expect(getHighlightOverlayForBg('#00ff00')).toBe('rgba(0,0,0,0.3)');
    // Pure blue (#0000ff): luminance 0.07 → dark → white
    expect(getHighlightOverlayForBg('#0000ff')).toBe('rgba(255,255,255,0.3)');
  });

  it('returns the dark-bg default when the input is malformed', () => {
    expect(getHighlightOverlayForBg('#fff')).toBe('rgba(255,255,255,0.3)');
    expect(getHighlightOverlayForBg('not-a-hex')).toBe('rgba(255,255,255,0.3)');
    expect(getHighlightOverlayForBg('')).toBe('rgba(255,255,255,0.3)');
  });
});

// A user-coloured surface carries the tone of its own background (spec
// 2026-10-22 §3); the highlight overlay decides light-or-dark by the same rule.
describe('tone', () => {
  it('the subtitle root carries the tone of the subtitle background', () => {
    const { container } = render(<Probe surface="electron" onExit={() => {}} />);
    expect((container.firstElementChild as HTMLElement).getAttribute('data-tone')).toBe('dark'); // bgColor #000000
  });

  it('the highlight overlay is white on a dark background and black on a light one, by the same rule as the tone', () => {
    // YIQ (76) called pure red dark; by contrast, black text reads better on it (5.25:1 vs 4.0:1).
    expect(getHighlightOverlayForBg('#ff0000')).toBe('rgba(0,0,0,0.3)');
  });
});

// The Focus view has its own background (spec 2026-12-09, Settings): the bar paints it while that view is on.
describe('the Focus view background', () => {
  it("paints the Focus view's colour and opacity, and takes its tone, only while the view is Focus", () => {
    useFocusViewStore.setState({ subtitle: { ...FOCUS_DEFAULTS.subtitle, bgColor: '#ffffff', bgOpacity: 50 } });
    chromeView.current = 'focus';
    const focus = render(<Probe surface="electron" onExit={() => {}} />).container.firstElementChild as HTMLElement;
    expect(focus.style.background).toBe('rgba(255, 255, 255, 0.5)');
    expect(focus.getAttribute('data-tone')).toBe('light');
    cleanup();
    chromeView.current = 'expanded';
    const detailed = render(<Probe surface="electron" onExit={() => {}} />).container.firstElementChild as HTMLElement;
    expect(detailed.style.background).toBe('rgba(0, 0, 0, 0.8)');
    expect(detailed.getAttribute('data-tone')).toBe('dark');
  });
});
