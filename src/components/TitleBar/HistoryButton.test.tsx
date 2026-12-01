// The title bar's way into History, on the desktop only, with its dot until History is first opened (spec 2026-12-01 ④).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

const env = vi.hoisted(() => ({ electron: true }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isElectron: () => env.electron,
}));
vi.mock('../../app/appTrack', () => ({ appTrack: vi.fn() }));

import { appTrack } from '../../app/appTrack';
import HistoryButton from './HistoryButton';
import { useLayoutStore } from '../../stores/layoutStore';
import { useFeaturePrompts } from '../../stores/featurePromptsStore';
import { testFacts } from '../../lib/prompts/testing';

beforeEach(() => {
  env.electron = true;
  useLayoutStore.setState({ historyOpen: false, showSettings: false, historyRecord: null, historyImport: false });
  useFeaturePrompts.setState({ facts: null, slot: null, shown: new Set() });
  vi.mocked(appTrack).mockClear();
});
afterEach(() => cleanup());

describe('the History button', () => {
  it('shows on the desktop only', () => {
    env.electron = false;
    const { container } = render(<HistoryButton />);
    expect(container).toBeEmptyDOMElement();
  });

  it('toggles History from the title bar', () => {
    render(<HistoryButton />);
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(useLayoutStore.getState().historyOpen).toBe(true);
    expect(screen.getByRole('button', { name: 'History' })).toHaveClass('is-active');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(useLayoutStore.getState().historyOpen).toBe(false);
  });

  it('opens History as the title bar', () => {
    render(<HistoryButton />);
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, historyRecord: null, historyImport: false });
    expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'title_bar' });
    // Closing it is not an opening: nothing more is counted.
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(useLayoutStore.getState().historyOpen).toBe(false);
    expect(appTrack).toHaveBeenCalledTimes(1);
  });

  it('opening History closes Settings, and opening Settings closes History', () => {
    useLayoutStore.setState({ showSettings: true });
    useLayoutStore.getState().setHistoryOpen(true);
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: true, showSettings: false });
    useLayoutStore.getState().setShowSettings(true);
    expect(useLayoutStore.getState()).toMatchObject({ historyOpen: false, showSettings: true });
  });
});

describe("the History button's dot", () => {
  const reason = 'History — open it to write notes or import a recording';

  it('wears a dot until History is visited, with the reason as its name', () => {
    useFeaturePrompts.setState({ slot: 'history_dot', facts: testFacts() });
    render(<HistoryButton />);
    const button = screen.getByRole('button', { name: reason });
    expect(button).toHaveAttribute('title', reason);
    const dot = button.querySelector('.history-button__dot');
    expect(dot).not.toBeNull();
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    // The visible label stays the button's own word.
    expect(button).toHaveTextContent(/^History$/);
    expect(appTrack).toHaveBeenCalledWith('prompt_shown', { prompt: 'history_dot' });
    act(() => useFeaturePrompts.setState({ facts: testFacts({}, { historyVisited: true }) }));
    const plain = screen.getByRole('button', { name: 'History' });
    expect(plain).toHaveAttribute('title', 'History');
    expect(plain.querySelector('.history-button__dot')).toBeNull();
    expect(vi.mocked(appTrack).mock.calls.filter(([e]) => e === 'prompt_shown')).toHaveLength(1);
  });

  it('counts a press on the dotted button as the dot’s click, and a press on the plain one as none', () => {
    useFeaturePrompts.setState({ slot: 'history_dot', facts: testFacts() });
    render(<HistoryButton />);
    fireEvent.click(screen.getByRole('button', { name: reason }));
    expect(appTrack).toHaveBeenCalledWith('prompt_clicked', { prompt: 'history_dot', action: 'open_history' });
    expect(appTrack).toHaveBeenCalledWith('history_opened', { source: 'title_bar' });
    cleanup();
    vi.mocked(appTrack).mockClear();
    useLayoutStore.setState({ historyOpen: false });
    useFeaturePrompts.setState({ slot: null, facts: testFacts() });
    render(<HistoryButton />);
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(appTrack).not.toHaveBeenCalledWith('prompt_clicked', expect.anything());
  });

  it('has no dot when another prompt holds the launch', () => {
    useFeaturePrompts.setState({ slot: 'try_features', facts: testFacts() });
    render(<HistoryButton />);
    expect(screen.getByRole('button', { name: 'History' }).querySelector('.history-button__dot')).toBeNull();
    expect(appTrack).not.toHaveBeenCalled();
  });

  it('has no dot before the prompts know the app’s state', () => {
    useFeaturePrompts.setState({ slot: 'history_dot', facts: null });
    render(<HistoryButton />);
    expect(screen.getByRole('button', { name: 'History' }).querySelector('.history-button__dot')).toBeNull();
  });
});

describe("the History button's dot: styles", () => {
  it('sits on the button’s corner like the account button’s dot, in the accent', async () => {
    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'TitleBar.scss')).css;
    expect(css.match(/\.title-bar__history\s*\{([^}]*)\}/)?.[1] ?? '').toMatch(/position:\s*relative/);
    const dot = css.match(/\.history-button__dot\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(dot).toMatch(/position:\s*absolute/);
    expect(dot).toMatch(/border-radius:\s*50%/);
    expect(dot).toMatch(/background:\s*var\(--sk-primary\)/);
  });
});
