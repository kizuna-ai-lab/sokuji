import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import type { SegmentId } from '../../lib/conversation/types';
import type { Entry, Row } from '../../lib/projection/types';
import type { LegFilters } from '../../lib/view/filter';
import { FOCUS_DEFAULTS, type FocusViewSettings } from '../../lib/view/focusView';
import { FocusCaptions } from './FocusCaptions';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key) }),
}));

const row = (id: string, side: Row['side'], text: string): Row => ({
  key: `${id}:0`, segmentId: id as SegmentId, side, start: 0, end: text.length, text, final: true,
});
const exchange = (i: number, leg: 'speaker' | 'participant' = 'speaker'): Entry => ({
  kind: 'exchange', id: `e${i}`, leg, languages: { source: 'zh', target: 'en' }, pairing: 'stated',
  source: [row(`s${i}`, 'source', `src ${i}`)], translation: [row(`t${i}`, 'translation', `tr ${i}`)], t: i,
});
const BOTH: LegFilters = { speaker: 'both', participant: 'both' };
const draw = (entries: Entry[], settings: Partial<FocusViewSettings> = {}, filters = BOTH) => render(
  <FocusCaptions entries={entries} lit={new Map()} filters={filters} settings={{ ...FOCUS_DEFAULTS.subtitle, ...settings }} />,
);
const keys = (c: HTMLElement) => [...c.querySelectorAll('.focus-ex')].map((el) => el.querySelector('.focus-line--big')!.textContent);

describe('FocusCaptions', () => {
  const five = [1, 2, 3, 4, 5].map((i) => exchange(i, i % 2 ? 'speaker' : 'participant'));

  it('shows the polished words only: no "Polishing" and no original line', () => {
    const translated = (i: number, translation: Row[]): Entry => ({ ...(exchange(i) as Extract<Entry, { kind: 'exchange' }>), translation });
    const polishing = translated(1, [{ ...row('t1', 'translation', 'tr 1'), final: false, polishing: true }]);
    const polished = translated(2, [{ ...row('t2', 'translation', 'Polished.'), polishedFrom: 'raw' }]);
    const { container } = draw([polishing, polished]);
    expect(container.querySelector('.row-polish')).toBeNull();
    expect(container.textContent).toContain('Polished.');
    expect(container.textContent).not.toContain('raw');
  });

  it('shows the newest exchanges, as many as the lines setting says', () => {
    expect(keys(draw(five).container)).toEqual(['tr 4', 'tr 5']);
    expect(keys(draw(five, { lines: 4 }).container)).toEqual(['tr 2', 'tr 3', 'tr 4', 'tr 5']);
  });

  it('applies the side filters before counting', () => {
    const { container } = draw(five, {}, { speaker: 'none', participant: 'both' });
    expect(keys(container)).toEqual(['tr 2', 'tr 4']);
  });

  it('fades every exchange but the newest when asked', () => {
    const faded = [...draw(five).container.querySelectorAll('.focus-ex')].map((el) => el.classList.contains('focus-ex--older'));
    expect(faded).toEqual([true, false]);
    const plain = [...draw(five, { fadeOlder: false }).container.querySelectorAll('.focus-ex--older')];
    expect(plain).toHaveLength(0);
  });

  it('marks the newest exchange, whose end stays in view', () => {
    const marks = [...draw(five).container.querySelectorAll('.focus-ex')].map((el) => el.classList.contains('focus-ex--newest'));
    expect(marks).toEqual([false, true]);
  });

  it('centres by default and aligns left when asked', () => {
    expect(draw(five).container.querySelector('.focus-cap')!.className).toContain('focus-cap--center');
    expect(draw(five, { align: 'start' }).container.querySelector('.focus-cap')!.className).toContain('focus-cap--start');
  });

  it('draws no head line, whatever the main window’s setting', () => {
    expect(draw(five, { header: 'avatar' }).container.querySelector('.focus-head, .row-header')).toBeNull();
  });

  it('draws a notice small in place of an exchange, and no blank blocks when both sides are hidden', () => {
    const notice: Entry = { kind: 'notice', id: 'n1', leg: 'speaker', severity: 'error', message: 'Mic lost', at: 9 };
    const { container } = draw([...five, notice], {}, { speaker: 'none', participant: 'none' });
    expect(container.querySelector('.focus-ex')).toBeNull();
    expect(container.querySelector('.focus-cap__notice')!.textContent).toContain('Mic lost');
  });

  it('sizes and colours its text from the settings, white when no colour is set', () => {
    const cap = draw(five).container.querySelector('.focus-cap') as HTMLElement;
    expect(cap.style.getPropertyValue('--focus-size')).toBe('32px');
    expect(cap.style.getPropertyValue('--focus-big-color')).toBe('#ffffff');
    const tinted = draw(five, { bigColor: '#ffcc00' }).container.querySelector('.focus-cap') as HTMLElement;
    expect(tinted.style.getPropertyValue('--focus-big-color')).toBe('#ffcc00');
  });

  // The pixels are the end-to-end test's; here, that the rules exist.
  it("pins the bar to its bottom and caps the newest exchange at the bar's height", () => {
    const css = fs.readFileSync(path.join(__dirname, 'Focus.scss'), 'utf8');
    expect(css).toMatch(/\.focus-cap\s*\{[^}]*container-type:\s*size/);
    expect(css).toMatch(/\.focus-ex--newest\s+\.focus-flow\s*\{[^}]*flex-direction:\s*column-reverse[^}]*max-height:\s*100cqh[^}]*overflow:\s*hidden/);
  });

  describe('the greyed tail', () => {
    const open = (side: Row['side'], text: string, stableEnd?: number): Row => ({
      key: `o:${side}:0`, segmentId: `o:${side}` as SegmentId, side, start: 0, end: text.length, text, final: false,
      ...(stableEnd !== undefined ? { stableEnd } : {}),
    });
    const ex = (source: Row[], translation: Row[]): Entry => ({
      kind: 'exchange', id: 'x', leg: 'speaker', languages: { source: 'en', target: 'ja' }, pairing: 'stated', source, translation, t: 0,
    });
    const tail = (c: HTMLElement) => [...c.querySelectorAll('.text-tentative')].map((el) => el.textContent);

    it('greys the source past stableEnd when the source is the big line', () => {
      const { container } = draw([ex([open('source', 'Hello world', 5)], [])], { emphasis: 'source' });
      expect(tail(container)).toEqual([' world']);
      expect(container.querySelector('.focus-line--big')!.textContent).toBe('Hello world');
    });

    it('greys the source past stableEnd when the source is the small line', () => {
      const { container } = draw([ex([open('source', 'Hello world', 5)], [open('translation', 'こんにちは')])], { emphasis: 'translation' });
      expect(tail(container)).toEqual([' world']);
      expect(container.querySelector('.focus-line--source')!.className).toContain('focus-line--small');
    });

    it('draws no tail without a stableEnd, nor on a translation row', () => {
      expect(tail(draw([ex([open('source', 'Hello world')], [open('translation', 'こんにちは')])]).container)).toEqual([]);
      expect(tail(draw([ex([], [open('translation', 'こんにちは', 2)])]).container)).toEqual([]);
    });
  });
});
