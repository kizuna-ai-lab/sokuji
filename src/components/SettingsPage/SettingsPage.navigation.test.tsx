// The settings page's navigation, search and session lock, at page level.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const env = vi.hoisted(() => ({ extension: false, locked: false }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  isExtension: () => env.extension,
}));
vi.mock('../../app/useRun', () => ({ useSessionLocked: () => env.locked }));

import i18n from 'i18next';
import { changeLanguageWithLoad } from '../../locales';
import { SettingsPage, type CategoryBodies } from './SettingsPage';
import useSettingsStore from '../../stores/settingsStore';
import type { CategoryId } from './categories';

// Each category's body stands in as a marker, so the test sees which body is showing.
const IDS: CategoryId[] = ['lineup', 'words', 'accounts', 'models', 'display', 'history', 'general'];
const bodies: CategoryBodies = Object.fromEntries(IDS.map((id) => [id, () => <div data-testid={`body-${id}`} />]));

const EN_TITLES = ['Session and audio', 'Word list and background', 'Accounts and keys', 'Local models and storage', 'Display', 'History and notes', 'General'];

/** The navigation as drawn: its categories' titles, in order. */
function drawn(): string[] {
  const nav = screen.getByRole('navigation');
  return [...nav.querySelectorAll('button[data-category]')].map((b) => b.querySelector('span')!.textContent ?? '');
}
const search = () => screen.getByRole('searchbox');
const shownBody = () => screen.getByTestId(/^body-/).dataset.testid;

beforeEach(async () => {
  env.extension = false; env.locked = false;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
  useSettingsStore.setState({ settingsNavigationTarget: null });
  await changeLanguageWithLoad('en');
});
afterEach(() => cleanup());
afterAll(async () => { await i18n.changeLanguage('en'); });

describe('settings categories', () => {
  // categories.ts shows all eight on the desktop, History and notes and Word list included; History is desktop-only
  // (absent in the extension), the word list is in both.
  // One level (owner, 2026-12-09): seven categories need no group headings.
  it('lists 7 categories on the desktop in the agreed order, with no group headings', () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    expect(drawn()).toEqual(EN_TITLES);
    expect(screen.getByRole('navigation').querySelectorAll('h3')).toHaveLength(0);
  });

  it('puts a different icon before each category, hidden from screen readers', () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    const icons = [...screen.getByRole('navigation').querySelectorAll('button[data-category] svg:first-child')];
    expect(icons).toHaveLength(7);
    expect(icons.every((i) => i.getAttribute('aria-hidden') === 'true')).toBe(true);
    // 16px wide: the lock note's indent ($nav-icon + 8px = 24px, navAlign.styles.test.ts) assumes it.
    expect(icons.every((i) => i.getAttribute('width') === '16')).toBe(true);
    // lucide names each icon in its class (lucide-<name>): seven icons, seven names.
    expect(new Set(icons.map((i) => i.getAttribute('class')))).toHaveProperty('size', 7);
  });

  it('names the categories in the interface language (Chinese)', async () => {
    await changeLanguageWithLoad('zh_CN');
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    expect(drawn()).toEqual(['会话与音频', '词表与背景', '账号与密钥', '本地模型与存储', '显示', '历史与纪要', '通用']);
  });

  it('in the extension lists 6: no History and notes', () => {
    env.extension = true;
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    expect(drawn()).toEqual(EN_TITLES.filter((c) => c !== 'History and notes'));
  });

  it('clicking each category swaps the content on the right while the navigation stays as it was', () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    const nav = screen.getByRole('navigation');
    const before = drawn();
    for (const id of IDS) {
      const button = nav.querySelector<HTMLButtonElement>(`button[data-category="${id}"]`)!;
      fireEvent.click(button);
      expect(shownBody()).toBe(`body-${id}`);
      expect(button).toHaveAttribute('aria-current', 'page');
      expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
      // The same element, the same list: the navigation is not rebuilt or reordered by a click.
      expect(screen.getByRole('navigation')).toBe(nav);
      expect(drawn()).toEqual(before);
    }
  });
});

describe('search in the settings', () => {
  const listed = drawn;

  it('"字号" (font size) in Chinese finds Display only', async () => {
    await changeLanguageWithLoad('zh_CN');
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: '字号' } });
    expect(listed()).toEqual(['显示']);
  });

  it('"纪要" (notes) in Chinese finds History and notes, and the line-up whose fourth card writes them', async () => {
    await changeLanguageWithLoad('zh_CN');
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: '纪要' } });
    expect(listed()).toEqual(['会话与音频', '历史与纪要']);
  });

  it('"font" in English finds Display', () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: 'font' } });
    expect(listed()).toEqual(['Display']);
  });

  it('a provider name finds Accounts and keys, in any interface language', async () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    for (const name of ['Soniox', 'KizunaAI', 'kizuna ai', 'Palabra AI', 'OpenAI Realtime', 'Google Gemini', 'Doubao AST']) {
      fireEvent.change(search(), { target: { value: name } });
      expect(listed()).toEqual(['Accounts and keys']);
    }
    // Only names are matched without their spaces: a query does not run across the spaces of other words.
    fireEvent.change(search(), { target: { value: 'sand' } });
    expect(listed()).toEqual([]);
    await changeLanguageWithLoad('zh_CN');
    fireEvent.change(search(), { target: { value: 'openai' } });
    expect(listed()).toEqual(['账号与密钥']);
  });

  it('the speaker labels switch finds Session and audio, by the name the interface shows', async () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: 'Speaker labels' } });
    expect(listed()).toEqual(['Session and audio']);
    await changeLanguageWithLoad('zh_CN');
    fireEvent.change(search(), { target: { value: i18n.t('settings.sonioxSpeakerLabels') } });
    expect(listed()).toEqual(['会话与音频']);
  });

  it('a found category opens on click', async () => {
    await changeLanguageWithLoad('zh_CN');
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: '字号' } });
    fireEvent.click(screen.getByRole('button', { name: /^显示/ }));
    expect(shownBody()).toBe('body-display');
  });

  it('a query nothing matches draws no category at all, and no empty list', () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: 'zzz-nothing' } });
    expect(drawn()).toEqual([]);
    expect(screen.getByRole('navigation').querySelectorAll('.settings-page__group')).toHaveLength(0);
  });

  it('clearing the query brings every category back', () => {
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    fireEvent.change(search(), { target: { value: 'font' } });
    fireEvent.change(search(), { target: { value: '' } });
    expect(listed()).toHaveLength(7);
  });
});

describe('locked during a session (page level)', () => {
  const note = (name: RegExp) => screen.getByRole('button', { name }).querySelector('small')?.textContent?.trim();

  it('labels every category: locked, partly locked, or changeable', () => {
    env.locked = true;
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    expect(note(/^Session and audio/)).toBe('Partly locked during a session');
    expect(note(/^Word list and background/)).toBe('Locked during a session');
    expect(note(/^Local models and storage/)).toBe('Locked during a session');
    expect(note(/^Accounts and keys/)).toBe('Partly locked during a session');
    expect(note(/^Display/)).toBe('Changeable during a session');
    expect(note(/^History and notes/)).toBe('Changeable during a session');
    expect(note(/^General/)).toBe('Partly locked during a session');
  });

  it('labels them in Chinese with "会话中锁定" and "会话中部分锁定"', async () => {
    await changeLanguageWithLoad('zh_CN');
    env.locked = true;
    render(<SettingsPage onClose={vi.fn()} bodies={bodies} />);
    expect(note(/^会话与音频/)).toBe('会话中部分锁定');
    expect(note(/^账号与密钥/)).toBe('会话中部分锁定');
  });

  it('hands each body the lock, and once the session stops the labels and the line go and every body is unlocked', () => {
    const probe: CategoryBodies = Object.fromEntries(IDS.map((id) => [id, ({ locked }: { locked: boolean }) => <div data-testid={`body-${id}`} data-locked={String(locked)} />]));
    env.locked = true;
    const { rerender } = render(<SettingsPage onClose={vi.fn()} bodies={probe} />);
    for (const id of IDS) {
      fireEvent.click(screen.getByRole('navigation').querySelector(`button[data-category="${id}"]`)!);
      expect(screen.getByTestId(`body-${id}`)).toHaveAttribute('data-locked', 'true');
    }
    env.locked = false;
    rerender(<SettingsPage onClose={vi.fn()} bodies={probe} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('navigation').querySelectorAll('small')).toHaveLength(0);
    // The category open before the stop is still open, now unlocked.
    expect(screen.getByTestId('body-general')).toHaveAttribute('data-locked', 'false');
  });
});
