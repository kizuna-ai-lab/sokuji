import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import type { SegmentId } from '../../lib/conversation/types';
import type { Row } from '../../lib/projection/types';
import { focusItems, type FocusBlock, type FocusItem } from '../../lib/view/focus';
import type { NoticeEntry } from '../../lib/view/filter';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import { FocusList, type FocusListProps } from './FocusList';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key) }),
}));

const row = (id: string, side: Row['side'], text: string): Row => ({
  key: `${id}:0`, segmentId: id as SegmentId, side, start: 0, end: text.length, text, final: true,
});
const block = (i: number, leg: FocusBlock['leg'] = 'speaker'): FocusBlock => ({
  kind: 'exchange', key: `e${i}`, leg, t: 0, mode: 'both',
  lines: [
    { side: 'source', text: `src ${i}`, rows: [row(`s${i}`, 'source', `src ${i}`)], language: 'zh', final: true },
    { side: 'translation', text: `tr ${i}`, rows: [row(`t${i}`, 'translation', `tr ${i}`)], language: 'en', final: true },
  ],
});
const notice: NoticeEntry = { kind: 'notice', id: 'n1', leg: 'speaker', severity: 'error', message: 'Broke', at: 0 };

const props = (items: FocusItem[], over: Partial<FocusListProps> = {}): FocusListProps => ({
  items, lit: new Map(), settings: FOCUS_DEFAULTS.conversation, bigColor: '#e8e8e8', empty: 'Nothing yet', ...over,
});

afterEach(() => { vi.useRealTimers(); });

describe('FocusList', () => {
  it('draws blocks and notices in order inside the conversation display, sized from the settings', () => {
    const items: FocusItem[] = [block(1), { kind: 'notice', notice }, block(2, 'participant'), block(3)];
    const { container } = render(<FocusList {...props(items)} />);
    const display = container.querySelector('.conversation-display') as HTMLElement;
    expect(display.style.getPropertyValue('--focus-size')).toBe('22px');
    expect(display.style.getPropertyValue('--focus-small')).toBe('0.7');
    expect(display.style.getPropertyValue('--focus-weight')).toBe('500');
    expect(display.style.getPropertyValue('--focus-big-color')).toBe('#e8e8e8');
    expect(display.style.getPropertyValue('--tentative-strength')).toBe('75%');
    const drawn = [...container.querySelectorAll('.focus-ex, .sys-row')].map((el) => el.classList.contains('sys-row') ? 'notice' : el.getAttribute('data-leg'));
    expect(drawn).toEqual(['speaker', 'notice', 'participant', 'speaker']);
  });

  it('sets the small colour only when the user picked one', () => {
    const unset = render(<FocusList {...props([block(1)])} />).container.querySelector('.conversation-display') as HTMLElement;
    expect(unset.style.getPropertyValue('--focus-small-color')).toBe('');
    const set = render(<FocusList {...props([block(1)], { settings: { ...FOCUS_DEFAULTS.conversation, smallColor: '#123456' } })} />)
      .container.querySelector('.conversation-display') as HTMLElement;
    expect(set.style.getPropertyValue('--focus-small-color')).toBe('#123456');
  });

  it('dims my side when asked', () => {
    const items: FocusItem[] = [block(1), block(2, 'participant')];
    const { container } = render(<FocusList {...props(items, { settings: { ...FOCUS_DEFAULTS.conversation, dimMine: true } })} />);
    const [mine, theirs] = [...container.querySelectorAll('.focus-ex')];
    expect(mine.className).toContain('focus-ex--dim');
    expect(theirs.className).not.toContain('focus-ex--dim');
  });

  it('heads each block as the settings say', () => {
    const { container } = render(<FocusList {...props([block(1), block(2)], { settings: { ...FOCUS_DEFAULTS.conversation, header: 'none' } })} />);
    expect(container.querySelector('.focus-head')).toBeNull();
    expect(render(<FocusList {...props([block(1), block(2)])} />).container.querySelectorAll('.focus-head')).toHaveLength(2);
  });

  it('shows the empty state with nothing to draw', () => {
    const { container } = render(<FocusList {...props([])} />);
    expect(container.querySelector('.empty-state')!.textContent).toBe('Nothing yet');
    expect(container.querySelector('.focus-ex')).toBeNull();
  });

  it('lights the translation as it is spoken', () => {
    const lit = new Map([['t1' as SegmentId, 2]]);
    const { container } = render(<FocusList {...props([block(1)], { lit })} />);
    expect(container.querySelector('.karaoke-played')!.textContent).toBe('tr');
  });

  it('offers "Back to live" once the reader scrolls up', () => {
    vi.useFakeTimers();
    const items = Array.from({ length: 20 }, (_, i) => block(i));
    const view = render(<FocusList {...props(items)} />);
    const el = view.container.querySelector('.conversation-display') as HTMLElement;
    const box = { height: 1000, client: 300, top: 0 };
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => box.height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box.client });
    Object.defineProperty(el, 'scrollTop', {
      configurable: true, get: () => box.top, set: (v: number) => { box.top = Math.max(0, Math.min(v, box.height - box.client)); },
    });
    el.scrollTo = vi.fn((o?: ScrollToOptions | number) => { if (typeof o === 'object' && o.top !== undefined) el.scrollTop = o.top; }) as typeof el.scrollTo;
    view.rerender(<FocusList {...props([...items, block(20)])} />);
    expect(view.container.querySelector('.follow-dock')).toBeNull();
    fireEvent.wheel(el, { deltaY: -10 });
    el.scrollTop = 100;
    fireEvent.scroll(el);
    act(() => { vi.advanceTimersByTime(250); });
    expect(view.container.querySelector('.follow-dock')).not.toBeNull();
  });
});

describe('FocusList — the greyed tail', () => {
  const open = (side: Row['side'], text: string, stableEnd?: number): Row => ({
    key: `o:${side}:0`, segmentId: `o:${side}` as SegmentId, side, start: 0, end: text.length, text, final: false,
    ...(stableEnd !== undefined ? { stableEnd } : {}),
  });
  const items = (source: Row[], translation: Row[], mode: 'both' | 'source' = 'both') => focusItems([{
    kind: 'exchange', id: 'x', leg: 'speaker', languages: { source: 'en', target: 'ja' }, pairing: 'stated', source, translation, t: 0,
  }], { speaker: mode, participant: mode });
  const tail = (c: HTMLElement) => [...c.querySelectorAll('.text-tentative')].map((el) => el.textContent);

  it('greys the source past stableEnd as the big line', () => {
    const { container } = render(<FocusList {...props(items([open('source', 'Hello world', 5)], [], 'source'))} />);
    expect(tail(container)).toEqual([' world']);
    expect(container.querySelector('.focus-line--big')!.textContent).toBe('Hello world');
  });

  it('greys the source past stableEnd as the small line', () => {
    const settings = { ...FOCUS_DEFAULTS.conversation, emphasis: 'translation' as const };
    const { container } = render(<FocusList {...props(items([open('source', 'Hello world', 5)], [open('translation', 'こんにちは')]), { settings })} />);
    expect(tail(container)).toEqual([' world']);
    expect(container.querySelector('.focus-line--source')!.className).toContain('focus-line--small');
  });

  it('draws no tail without a stableEnd, nor on a translation row', () => {
    expect(tail(render(<FocusList {...props(items([open('source', 'Hello world')], [open('translation', 'こんにちは')]))} />).container)).toEqual([]);
    expect(tail(render(<FocusList {...props(items([], [open('translation', 'こんにちは', 2)]))} />).container)).toEqual([]);
  });
});

describe('FocusList — speech under review', () => {
  afterEach(() => { useSpeechReviewStore.setState(useSpeechReviewStore.getInitialState(), true); });
  const controls = { send: vi.fn(), skip: vi.fn() };

  it('marks each sentence of an exchange, with its words where there are several', () => {
    useSpeechReviewStore.getState().update([{ leg: 'speaker', ref: 2, id: 'b', source: '', translation: 'two', ready: true }]);
    useSpeechReviewStore.getState().outcome('a', 'unsent');
    const two = block(1);
    two.lines = [{ side: 'translation', text: 'one two', rows: [row('a', 'translation', 'one'), row('b', 'translation', 'two')], language: 'en', final: true }];
    const { container } = render(<FocusList {...props([two], { review: controls })} />);
    expect([...container.querySelectorAll('.row-review__text')].map((e) => e.textContent)).toEqual(['one', 'two']);
    expect(container.querySelectorAll('.speech-review__button')).toHaveLength(2);
  });

  it('draws none where the surface has the bar', () => {
    useSpeechReviewStore.getState().outcome('t1', 'unsent');
    const { container } = render(<FocusList {...props([block(1)])} />);
    expect(container.querySelector('.row-review')).toBeNull();
  });
});

describe('FocusList — polish', () => {
  afterEach(() => { useSpeechReviewStore.setState(useSpeechReviewStore.getInitialState(), true); });

  it('says "Polishing" under a translation being polished', () => {
    const b = block(1);
    b.lines = [b.lines[0], { ...b.lines[1], final: false, rows: [{ ...row('t1', 'translation', 'tr 1'), final: false, polishing: true }] }];
    const { container } = render(<FocusList {...props([b])} />);
    expect(container.querySelector('.row-polish--polishing')?.textContent).toBe('Polishing');
  });

  it('draws the translation as it came under each polished sentence, above its review line, and nothing under one never polished', () => {
    useSpeechReviewStore.getState().outcome('a', 'unsent');
    const b = block(1);
    b.lines = [b.lines[0], { side: 'translation', text: 'One. Two. Three.', language: 'en', final: true, rows: [
      { ...row('a', 'translation', 'One.'), polishedFrom: 'one' },
      row('b', 'translation', 'Two.'),
      { ...row('c', 'translation', 'Three.'), polishedFrom: 'three' },
    ] }];
    const { container } = render(<FocusList {...props([b], { review: { send: vi.fn(), skip: vi.fn() } })} />);
    expect([...container.querySelectorAll('.row-polish__text')].map((e) => e.textContent)).toEqual(['one', 'three']);
    expect(container.querySelector('.focus-line--translation')?.textContent).toBe('One. Two. Three.');
    const order = [...container.querySelectorAll('.focus-flow, .row-polish, .row-review')].map((e) => e.className.split(' ')[0]);
    expect(order).toEqual(['focus-flow', 'row-polish', 'row-polish', 'row-review']);
  });
});
