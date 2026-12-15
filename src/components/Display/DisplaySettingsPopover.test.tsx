import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent, act, cleanup } from '@testing-library/react';
import DisplaySettingsPopover from './DisplaySettingsPopover';
import { useSubtitleStore } from '../../stores/subtitleStore';
import { useConversationDisplayStore } from '../../stores/conversationDisplayStore';
import { useFocusViewStore } from '../../stores/focusViewStore';
import { useNewItemHighlightStore } from '../../stores/newItemHighlightStore';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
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

// The app's scheme as the conversation rows see it; a value to flip here.
const scheme = vi.hoisted(() => ({ current: 'dark' as 'dark' | 'light' }));
vi.mock('../../lib/theme/useScheme', () => ({ useScheme: () => scheme.current }));

describe('DisplaySettingsPopover', () => {
  beforeEach(() => {
    // Reset both stores to known starting state
    useSubtitleStore.setState({
      bgColor: '#000000',
      sourceTextColor: '#FFFFFF',
      translationTextColor: '#6CC5FF',
      bgOpacity: 80,
    } as Partial<ReturnType<typeof useSubtitleStore.getState>> as never);
    useConversationDisplayStore.setState({
      bgColor: '#1f1f1f',
      sourceTextColor: '#9aa0a6',
      translationTextColor: '#e8e8e8',
    } as Partial<ReturnType<typeof useConversationDisplayStore.getState>> as never);
    useNewItemHighlightStore.setState({ enabled: true });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders opacity slider when source=subtitle', () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    expect(container.querySelector('input[type="range"]')).not.toBeNull();
  });

  it('does NOT render opacity slider when source=conversation', () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    expect(container.querySelector('input[type="range"]')).toBeNull();
  });

  it('clicking a preset chip in subtitle mode updates only subtitleStore', async () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    const whiteChip = container.querySelector(
      'button.swatch[aria-label="#FFFFFF"]',
    ) as HTMLButtonElement;
    expect(whiteChip).not.toBeNull();
    await act(async () => { fireEvent.click(whiteChip); });
    expect(useSubtitleStore.getState().bgColor).toBe('#FFFFFF');
    expect(useConversationDisplayStore.getState().bgColor).toBe('#1f1f1f');
  });

  it('clicking a preset chip in conversation mode updates only conversationDisplayStore', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const whiteChip = container.querySelector(
      'button.swatch[aria-label="#FFFFFF"]',
    ) as HTMLButtonElement;
    await act(async () => { fireEvent.click(whiteChip); });
    expect(useConversationDisplayStore.getState().bgColor).toBe('#FFFFFF');
    expect(useSubtitleStore.getState().bgColor).toBe('#000000');
  });

  it('clicking the new dark source-text preset updates the source color', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    // The new "#1B5E20" deep-forest chip is in the SOURCE row only.
    const allChips = container.querySelectorAll('button.swatch[aria-label="#1B5E20"]');
    expect(allChips.length).toBe(1);
    await act(async () => { fireEvent.click(allChips[0] as HTMLButtonElement); });
    expect(useConversationDisplayStore.getState().sourceTextColor).toBe('#1B5E20');
  });

  it('preset chip is selected when current value matches', () => {
    useConversationDisplayStore.setState({ bgColor: '#000000' } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const blackChip = container.querySelector('button.swatch[aria-label="#000000"]');
    expect(blackChip?.classList.contains('selected')).toBe(true);
    const customChip = container.querySelector('button.swatch.custom');
    expect(customChip?.classList.contains('selected')).toBe(false);
  });

  it('"+" chip is selected when current value is not in the row presets', () => {
    useConversationDisplayStore.setState({ bgColor: '#abcdef' } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    // BG row's custom chip
    const customChips = container.querySelectorAll('button.swatch.custom');
    expect(customChips.length).toBe(3);
    expect(customChips[0].classList.contains('selected')).toBe(true);
  });

  it('the "+" chip toggles an inline picker instead of the OS color dialog', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    // The native input delegated to the OS dialog, which on Linux opens on a
    // fixed grid of shades. It must be gone.
    expect(container.querySelector('input[type="color"]')).toBeNull();

    const bgCustom = container.querySelectorAll('button.swatch.custom')[0] as HTMLButtonElement;
    expect(container.querySelector('.color-picker')).toBeNull();
    expect(bgCustom.getAttribute('aria-expanded')).toBe('false');

    await act(async () => { fireEvent.click(bgCustom); });
    expect(container.querySelectorAll('.color-picker').length).toBe(1);
    expect(bgCustom.getAttribute('aria-expanded')).toBe('true');

    await act(async () => { fireEvent.click(bgCustom); });
    expect(container.querySelector('.color-picker')).toBeNull();
  });

  // On the settings page Esc would otherwise close the whole page: an open picker takes it first.
  it('Esc closes an open picker and goes no further', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const bgCustom = container.querySelectorAll('button.swatch.custom')[0] as HTMLButtonElement;
    await act(async () => { fireEvent.click(bgCustom); });
    const outer = vi.fn((e: KeyboardEvent) => e.defaultPrevented);
    document.addEventListener('keydown', outer);
    try {
      await act(async () => { fireEvent.keyDown(container.querySelector('.color-picker')!, { key: 'Escape' }); });
      expect(container.querySelector('.color-picker')).toBeNull();
      expect(outer).toHaveReturnedWith(true);
      // The keyboard user's place: back on the chip that opened the picker (PR review).
      expect(document.activeElement).toBe(bgCustom);
    } finally {
      document.removeEventListener('keydown', outer);
    }
  });

  it('opens the picker seeded with that row\'s current color', async () => {
    useConversationDisplayStore.setState({ sourceTextColor: '#7f3ac1' } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const sourceCustom = container.querySelectorAll('button.swatch.custom')[1] as HTMLButtonElement;
    await act(async () => { fireEvent.click(sourceCustom); });
    const hexInput = container.querySelector('input.color-picker__hex-input') as HTMLInputElement;
    expect(hexInput.value).toBe('#7f3ac1');
  });

  it('keeps only one row\'s picker open at a time', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const chips = container.querySelectorAll('button.swatch.custom');
    await act(async () => { fireEvent.click(chips[0]); });
    await act(async () => { fireEvent.click(chips[2]); });
    expect(container.querySelectorAll('.color-picker').length).toBe(1);
    expect(chips[0].getAttribute('aria-expanded')).toBe('false');
    expect(chips[2].getAttribute('aria-expanded')).toBe('true');
  });

  it('commits an arbitrary color typed into the picker\'s hex field', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const bgCustom = container.querySelectorAll('button.swatch.custom')[0] as HTMLButtonElement;
    await act(async () => { fireEvent.click(bgCustom); });
    const hexInput = container.querySelector('input.color-picker__hex-input') as HTMLInputElement;

    fireEvent.change(hexInput, { target: { value: '#7f3ac1' } });
    await act(async () => { vi.advanceTimersByTime(160); });
    expect(useConversationDisplayStore.getState().bgColor).toBe('#7f3ac1');
  });

  it('a preset click cancels a picker write still inside the debounce window', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const bgCustom = container.querySelectorAll('button.swatch.custom')[0] as HTMLButtonElement;
    await act(async () => { fireEvent.click(bgCustom); });
    const hexInput = container.querySelector('input.color-picker__hex-input') as HTMLInputElement;

    fireEvent.change(hexInput, { target: { value: '#7f3ac1' } });
    // Preset clicked before the debounce elapses. Both controls are visible at
    // once now that the picker is inline, so this is an easy sequence to hit.
    const bgField = container.querySelectorAll('.field')[0];
    const whiteChip = bgField.querySelector(
      'button.swatch[aria-label="#FFFFFF"]',
    ) as HTMLButtonElement;
    await act(async () => { fireEvent.click(whiteChip); });
    expect(useConversationDisplayStore.getState().bgColor).toBe('#FFFFFF');

    // The superseded picker write must not land afterwards.
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(useConversationDisplayStore.getState().bgColor).toBe('#FFFFFF');
  });

  it('debounces picker changes by ~150ms (only last value applied)', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const bgCustom = container.querySelectorAll('button.swatch.custom')[0] as HTMLButtonElement;
    await act(async () => { fireEvent.click(bgCustom); });
    const hexInput = container.querySelector('input.color-picker__hex-input') as HTMLInputElement;
    expect(hexInput).not.toBeNull();

    fireEvent.change(hexInput, { target: { value: '#aaaaaa' } });
    fireEvent.change(hexInput, { target: { value: '#bbbbbb' } });
    fireEvent.change(hexInput, { target: { value: '#cccccc' } });

    // Before debounce window: setter NOT called yet
    expect(useConversationDisplayStore.getState().bgColor).toBe('#1f1f1f');

    // Advance past the 150ms debounce
    await act(async () => { vi.advanceTimersByTime(160); });

    // After debounce: only the LAST value applied
    expect(useConversationDisplayStore.getState().bgColor).toBe('#cccccc');
  });

  it('renders the shared new-item-highlight toggle in both modes', () => {
    for (const source of ['subtitle', 'conversation'] as const) {
      const { container, unmount } = render(<DisplaySettingsPopover source={source} />);
      const toggle = container.querySelector('.toggle-switch-component [role="switch"]') as HTMLElement;
      expect(toggle).not.toBeNull();
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      unmount();
    }
  });

  it('clicking the new-item-highlight toggle flips the shared setting, and both modes show it', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    let trigger = container.querySelector('.toggle-switch-component [role="switch"]') as HTMLElement;
    await act(async () => { fireEvent.click(trigger); });
    expect(useNewItemHighlightStore.getState().enabled).toBe(false);

    cleanup();
    const subtitle = render(<DisplaySettingsPopover source="subtitle" />);
    trigger = subtitle.container.querySelector('.toggle-switch-component [role="switch"]') as HTMLElement;
    expect(trigger.getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(trigger); });
    expect(useNewItemHighlightStore.getState().enabled).toBe(true);
  });

  it('first chip in each row reflects the source store default (subtitle)', () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    const fields = container.querySelectorAll('.field');
    // Field 0 = opacity slider; fields 1-3 = bg/source/translation
    const bgFirstChip = fields[1].querySelector('button.swatch') as HTMLButtonElement;
    const sourceFirstChip = fields[2].querySelector('button.swatch') as HTMLButtonElement;
    const translationFirstChip = fields[3].querySelector('button.swatch') as HTMLButtonElement;
    expect(bgFirstChip.getAttribute('aria-label')).toBe('#000000');
    expect(sourceFirstChip.getAttribute('aria-label')).toBe('#ffffff');
    expect(translationFirstChip.getAttribute('aria-label')).toBe('#9ad0ff');
  });

  // The conversation's first chip is "Follow theme" (the describe below); it
  // wears the scheme's colour, the dark set here.
  it('first chip in each row is the follow-theme chip, in the scheme\'s colour (conversation)', () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const fields = container.querySelectorAll('.field');
    // No opacity slider in conversation source; fields 0-2 = bg/source/translation
    const bgFirstChip = fields[0].querySelector('button.swatch') as HTMLButtonElement;
    const sourceFirstChip = fields[1].querySelector('button.swatch') as HTMLButtonElement;
    const translationFirstChip = fields[2].querySelector('button.swatch') as HTMLButtonElement;
    expect(bgFirstChip.getAttribute('aria-label')).toBe('Follow theme');
    expect(sourceFirstChip.getAttribute('aria-label')).toBe('Follow theme');
    expect(translationFirstChip.getAttribute('aria-label')).toBe('Follow theme');
    expect(bgFirstChip.style.getPropertyValue('--follow-dark')).toBe('#1f1f1f');
    expect(sourceFirstChip.style.getPropertyValue('--follow-dark')).toBe('#9aa0a6');
    expect(translationFirstChip.style.getPropertyValue('--follow-dark')).toBe('#e8e8e8');
  });
});

// A conversation colour the user never set follows the app's scheme (spec
// 2026-10-22 §3, R3 as amended). In the conversation rows the first chip is
// that choice: it shows the scheme's colour and is selected while nothing is
// stored; picking it again clears a stored colour. The subtitle rows keep
// their fixed default chip.
describe('conversation colours follow the theme until set', () => {
  const firstChip = (container: HTMLElement, field: number) =>
    container.querySelectorAll('.field')[field].querySelector('button.swatch') as HTMLButtonElement;
  const customChip = (container: HTMLElement, field: number) =>
    container.querySelectorAll('.field')[field].querySelector('button.swatch.custom') as HTMLButtonElement;
  const bg = (el: HTMLElement) => el.style.background.replace(/\s/g, '');

  afterEach(() => { scheme.current = 'dark'; });

  // The chip is split between the two schemes' colours for that row, so it
  // reads as "follows the theme" and never as a twin of a preset beside it
  // (white next to white in the light scheme). The stylesheet draws the
  // split from these two variables.
  it('the first chip is "Follow theme", split between the dark and light colours, selected while nothing is stored', () => {
    useConversationDisplayStore.setState({ bgColor: null, sourceTextColor: null, translationTextColor: null } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const dark = ['#1f1f1f', '#9aa0a6', '#e8e8e8'];
    const light = ['#ffffff', '#5f6368', '#1a1a1a'];
    for (const field of [0, 1, 2]) {
      const chip = firstChip(container, field);
      expect(chip.getAttribute('aria-label')).toBe('Follow theme');
      expect(chip.classList.contains('follow')).toBe(true);
      expect(chip.classList.contains('selected')).toBe(true);
      expect(chip.style.getPropertyValue('--follow-dark')).toBe(dark[field]);
      expect(chip.style.getPropertyValue('--follow-light')).toBe(light[field]);
      expect(customChip(container, field).classList.contains('selected')).toBe(false);
    }
  });

  it('under the light scheme the follow chip is the same, and the custom chip shows the white set as drawn', () => {
    scheme.current = 'light';
    useConversationDisplayStore.setState({ bgColor: null, sourceTextColor: null, translationTextColor: null } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    expect(firstChip(container, 0).style.getPropertyValue('--follow-dark')).toBe('#1f1f1f');
    expect(firstChip(container, 0).style.getPropertyValue('--follow-light')).toBe('#ffffff');
    expect(firstChip(container, 0).classList.contains('selected')).toBe(true);
    expect(bg(customChip(container, 0))).toMatch(/^(#ffffff|rgb\(255,255,255\))$/);
    expect(bg(customChip(container, 1))).toMatch(/^(#5f6368|rgb\(95,99,104\))$/);
    expect(customChip(container, 0).classList.contains('selected')).toBe(false);
  });

  // The owner's ask (2026-10-22): the three rows line up. Every row is one
  // default-or-follow chip, eight presets and the custom chip, in both
  // surfaces and both schemes; a surface's own fixed default is never also a
  // preset, so nothing is folded away.
  it('every row offers the same ten chips: default or follow, eight presets, custom', () => {
    const chips = (container: HTMLElement, field: number) => container.querySelectorAll('.field')[field].querySelectorAll('.palette button.swatch').length;
    useConversationDisplayStore.setState({ bgColor: null, sourceTextColor: null, translationTextColor: null } as never);
    let { container } = render(<DisplaySettingsPopover source="conversation" />);
    expect([chips(container, 0), chips(container, 1), chips(container, 2)]).toEqual([10, 10, 10]);
    cleanup();
    scheme.current = 'light';
    ({ container } = render(<DisplaySettingsPopover source="conversation" />));
    expect([chips(container, 0), chips(container, 1), chips(container, 2)]).toEqual([10, 10, 10]);
    cleanup();
    ({ container } = render(<DisplaySettingsPopover source="subtitle" />));
    expect([chips(container, 1), chips(container, 2), chips(container, 3)]).toEqual([10, 10, 10]);
  });

  it('a stored colour that equals a scheme colour is a custom colour, not "follow"', () => {
    useConversationDisplayStore.setState({ bgColor: '#1f1f1f', sourceTextColor: null, translationTextColor: null } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    expect(firstChip(container, 0).classList.contains('selected')).toBe(false);
    expect(customChip(container, 0).classList.contains('selected')).toBe(true);
  });

  it('a stored colour is shown as such, and clicking "Follow theme" clears it', async () => {
    useConversationDisplayStore.setState({ bgColor: '#123456', sourceTextColor: null, translationTextColor: null } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    expect(firstChip(container, 0).classList.contains('selected')).toBe(false);
    expect(customChip(container, 0).classList.contains('selected')).toBe(true);
    expect(bg(customChip(container, 0))).toMatch(/^(#123456|rgb\(18,52,86\))$/);
    await act(async () => { fireEvent.click(firstChip(container, 0)); });
    expect(useConversationDisplayStore.getState().bgColor).toBeNull();
    expect(useConversationDisplayStore.getState().sourceTextColor).toBeNull();
  });

  it('a preset click still stores that colour', async () => {
    useConversationDisplayStore.setState({ bgColor: null, sourceTextColor: null, translationTextColor: null } as never);
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const white = container.querySelectorAll('.field')[0].querySelector('button.swatch[aria-label="#FFFFFF"]') as HTMLButtonElement;
    await act(async () => { fireEvent.click(white); });
    expect(useConversationDisplayStore.getState().bgColor).toBe('#FFFFFF');
  });

  it('the subtitle rows keep a fixed default chip, named by its colour', () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    expect(firstChip(container, 1).getAttribute('aria-label')).toBe('#000000');
  });
});

// The settings page draws these controls as its own rows (the mock's display page), not as a floating box.
describe('DisplaySettingsPopover — as settings rows', () => {
  afterEach(() => cleanup());

  it('lays each control out as a row: the label on the left, the control on the right', () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" layout="page" />);
    const root = container.firstElementChild!;
    expect(root).toHaveClass('display-settings-popover--page');
    const rows = root.querySelectorAll(':scope > .field');
    // Three colour rows, then the shared highlight switch (its control is a toggle, not a palette).
    expect(rows).toHaveLength(4);
    [...rows].slice(0, 3).forEach((row) => expect(row.querySelector(':scope > .palette')).not.toBeNull());
    expect(rows[3].querySelector('.toggle-switch-component')).not.toBeNull();
  });

  it('puts caption mode\'s opacity after the colours, where the mock has it', () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" layout="page" />);
    const fields = [...container.firstElementChild!.querySelectorAll(':scope > .field')];
    const opacity = fields.findIndex((f) => f.querySelector('input[type="range"]'));
    const lastColour = fields.map((f) => !!f.querySelector('.palette')).lastIndexOf(true);
    expect(opacity).toBeGreaterThan(lastColour);
  });

  it('names the first chip in words, as the mock does: "Follow theme", or caption mode\'s "Default"', () => {
    const conv = render(<DisplaySettingsPopover source="conversation" layout="page" />);
    const follow = conv.container.querySelectorAll('.swatch.follow');
    expect(follow).toHaveLength(3);
    follow.forEach((chip) => expect(chip).toHaveTextContent('Follow theme'));
    conv.unmount();
    const sub = render(<DisplaySettingsPopover source="subtitle" layout="page" />);
    const firsts = [...sub.container.querySelectorAll('.palette')].map((p) => p.querySelector('.swatch')!);
    firsts.forEach((chip) => {
      expect(chip).toHaveTextContent('Default');
      expect(chip).toHaveClass('pill');
    });
  });

  it('keeps the floating box as it was elsewhere', () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    const root = container.firstElementChild!;
    expect(root).not.toHaveClass('display-settings-popover--page');
    expect(root.querySelector(':scope > .field input[type="range"]')).toBe(root.querySelector('input[type="range"]'));
    expect(root.querySelector(':scope > .field')!.querySelector('input[type="range"]')).not.toBeNull();
    expect(root.querySelector('.swatch.pill')).toBeNull();
  });
});

// The Focus view has its own colours (spec 2026-12-09): the popover shows them while that view is on.
describe('DisplaySettingsPopover — the Focus view', () => {
  beforeEach(() => {
    useFocusViewStore.setState({ conversation: { ...FOCUS_DEFAULTS.conversation }, subtitle: { ...FOCUS_DEFAULTS.subtitle } });
    useConversationDisplayStore.setState({ view: 'focus', compactMode: false, bgColor: null, sourceTextColor: null, translationTextColor: null } as never);
    useSubtitleStore.setState({ view: 'focus', compactMode: false } as never);
  });
  afterEach(() => {
    useConversationDisplayStore.setState({ view: 'expanded' } as never);
    useSubtitleStore.setState({ view: 'expanded' } as never);
  });

  const labels = (c: HTMLElement) => [...c.querySelectorAll('.field > label')].map((l) => l.textContent);

  it("shows the main window's Focus colours: the big colour following the theme first, the small colour Auto first, the small size", () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    expect(labels(container)).toEqual(['Big text', 'Small text', 'Small text size (70%)']);
    const [big, small] = [...container.querySelectorAll('.palette')];
    expect(big.querySelector('button.swatch')!.getAttribute('title')).toBe('Follow theme');
    expect(big.querySelector('button.swatch')!.className).toContain('selected');
    expect(small.querySelector('button.swatch')!.getAttribute('title')).toBe('Auto (big color, muted)');
    expect(container.querySelector('input[type="range"]')).toHaveAttribute('min', '40');
  });

  it("adds caption mode's background and opacity, its big colour's first chip named Default", () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    expect(labels(container)).toEqual(['Big text', 'Small text', 'Small text size (65%)', 'Display background', 'Background opacity (80%)']);
    expect(container.querySelector('.palette button.swatch')!.getAttribute('title')).toBe('Default');
  });

  it('stores a picked colour in the Focus settings, and the first chip clears it again', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const big = container.querySelectorAll('.palette')[0];
    await act(async () => { fireEvent.click(big.querySelector('button.swatch[aria-label="#FFFFFF"]')!); });
    expect(useFocusViewStore.getState().conversation.bigColor).toBe('#FFFFFF');
    expect(useConversationDisplayStore.getState().translationTextColor).toBeNull();
    await act(async () => { fireEvent.click(big.querySelector('button.swatch')!); });
    expect(useFocusViewStore.getState().conversation.bigColor).toBeNull();
  });

  it('commits the small size from its slider', async () => {
    const { container } = render(<DisplaySettingsPopover source="conversation" />);
    const slider = container.querySelector('input[type="range"]')!;
    fireEvent.change(slider, { target: { value: '55' } });
    await act(async () => { fireEvent.pointerUp(slider); });
    expect(useFocusViewStore.getState().conversation.smallScale).toBe(55);
  });

  it('draws no new-text highlight switch: fading older lines does that job', () => {
    const { container } = render(<DisplaySettingsPopover source="subtitle" />);
    expect(container.textContent).not.toContain('Highlight newly-arrived text');
  });
});
