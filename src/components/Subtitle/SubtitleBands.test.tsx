import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { TRANSIENT_NOTICE_MS } from '../../lib/view/filter';
import type { Entry, Row } from '../../lib/projection/types';
import { SubtitleBody, type SubtitleBodyProps } from './SubtitleBands';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';
import { DRAFT_SETTLE_MS } from '../../lib/view/useDraftSettle';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | { defaultValue?: string; [k: string]: unknown }) => {
      let s = typeof fallback === 'string' ? fallback : fallback?.defaultValue ?? key;
      if (fallback && typeof fallback === 'object') for (const [k, v] of Object.entries(fallback)) s = s.replace(`{{${k}}}`, String(v));
      return s;
    },
  }),
}));

const row = (segmentId: string, k: number, start: number, text: string, side: 'source' | 'translation' = 'source'): Row =>
  ({ key: `${segmentId}:${k}`, segmentId, side, start, end: start + text.length, text, final: true });
const exchange = (id: string, source: Row[], translation: Row[] = []): Entry =>
  ({ kind: 'exchange', id, leg: 'speaker', languages: { source: 'en', target: 'ja' }, pairing: 'stated', source, translation, t: 0 });
const props = (over: Partial<SubtitleBodyProps> = {}): SubtitleBodyProps => ({
  entries: [exchange('a', [row('s1', 0, 0, 'Hello.')], [row('t1', 0, 0, 'こんにちは。', 'translation')])],
  lit: new Map(),
  view: 'compact',
  fontSize: 24,
  filters: { speaker: 'both', participant: 'both' },
  newItemHighlightEnabled: true,
  ...over,
});

describe('SubtitleBody — compact', () => {
  it("draws a band per leg and side with today's classes", () => {
    const { container } = render(<SubtitleBody {...props()} />);
    expect(container.querySelector('.subtitle-stream.compact')).not.toBeNull();
    const lines = [...container.querySelectorAll('.subtitle-stream__line')];
    expect(lines.map((line) => line.className)).toEqual([
      'subtitle-stream__line subtitle-stream__line--source subtitle-stream__line--speaker',
      'subtitle-stream__line subtitle-stream__line--translation subtitle-stream__line--speaker',
    ]);
    expect(lines.map((line) => line.textContent)).toEqual(['Hello.', 'こんにちは。']);
  });

  it('joins Japanese segments without a space and English ones with one', () => {
    const entries = [
      exchange('a', [row('s1', 0, 0, 'One.')], [row('t1', 0, 0, '一つ。', 'translation')]),
      exchange('b', [row('s2', 0, 0, 'Two.')], [row('t2', 0, 0, '二つ。', 'translation')]),
    ];
    const { container } = render(<SubtitleBody {...props({ entries })} />);
    const lines = [...container.querySelectorAll('.subtitle-stream__line')].map((line) => line.textContent);
    expect(lines).toEqual(['One. Two.', '一つ。二つ。']);
  });

  it('lights the spoken characters of a stretch', () => {
    const { container } = render(<SubtitleBody {...props({ lit: new Map([['t1', 3]]) })} />);
    expect(container.querySelector('.subtitle-stream__line--translation .karaoke-played')?.textContent).toBe('こんに');
  });

  it('greys the tail past stableEnd', () => {
    const open: Row = { ...row('s1', 0, 0, 'Hello wor'), final: false, stableEnd: 6 };
    const { container } = render(<SubtitleBody {...props({ entries: [exchange('a', [open])] })} />);
    const line = container.querySelector('.subtitle-stream__line--source')!;
    expect(line.querySelector('.text-tentative')?.textContent).toBe('wor');
    expect(line.textContent).toBe('Hello wor');
  });

  it('greys an open segment of several rows from its true boundary: a settled earlier row stays whole, the row holding it splits', () => {
    // "One. Two is great. Three", 8 characters stable, one sentence per row: each row's stableEnd as `cutSegment` clamps it.
    const open = (r: Row, stableEnd: number): Row => ({ ...r, final: false, stableEnd });
    const rows = [open(row('s1', 0, 0, 'One.'), 4), open(row('s1', 1, 4, ' Two is great.'), 8), open(row('s1', 2, 18, ' Three'), 18)];
    const { container } = render(<SubtitleBody {...props({ entries: [exchange('a', rows)] })} />);
    const line = container.querySelector('.subtitle-stream__line--source')!;
    expect([...line.querySelectorAll('.text-tentative')].map((span) => span.textContent)).toEqual([' is great.', ' Three']);
    expect(line.textContent).toBe('One. Two is great. Three');
  });

  it('greys only what is not yet played, and draws a piece without stableEnd as today', () => {
    const open: Row = { ...row('s1', 0, 0, 'Hello wor'), final: false, stableEnd: 6 };
    const a = render(<SubtitleBody {...props({ entries: [exchange('a', [open])], lit: new Map([['s1', 8]]) })} />);
    expect(a.container.querySelector('.karaoke-played')?.textContent).toBe('Hello wo');
    expect(a.container.querySelector('.text-tentative')?.textContent).toBe('r');
    const b = render(<SubtitleBody {...props()} />);
    expect(b.container.querySelector('.subtitle-stream__line--source .text-tentative')).toBeNull();
    expect(b.container.querySelector('.subtitle-stream__line--source p')?.innerHTML).toBe('<span class="subtitle-stream__item" data-segment="s1"><span>Hello.</span></span>');
  });

  it('highlights a segment that arrives after the first draw, once, and not the ones already there', () => {
    const first = props();
    const { container, rerender } = render(<SubtitleBody {...first} />);
    expect(container.querySelector('.subtitle-stream__item--new')).toBeNull();
    const later = [...first.entries, exchange('b', [row('s2', 0, 0, 'Again.')])];
    rerender(<SubtitleBody {...props({ entries: later })} />);
    const fresh = [...container.querySelectorAll('.subtitle-stream__item--new')].map((span) => span.textContent);
    expect(fresh).toEqual([' Again.']);
  });

  it('draws no highlight when the setting is off', () => {
    const first = props({ newItemHighlightEnabled: false });
    const { container, rerender } = render(<SubtitleBody {...first} />);
    rerender(<SubtitleBody {...props({ newItemHighlightEnabled: false, entries: [...first.entries, exchange('b', [row('s2', 0, 0, 'Again.')])] })} />);
    expect(container.querySelector('.subtitle-stream__item--new')).toBeNull();
  });

  it('draws one item per segment run when a segment is cut into two rows', () => {
    const entries = [exchange('a', [
      row('s1', 0, 0, '今日は天気がいいですね。'),
      row('s1', 1, 12, '公園に行きましょう。'),
    ])];
    const { container } = render(<SubtitleBody {...props({ entries })} />);
    const items = [...container.querySelectorAll('.subtitle-stream__line--source .subtitle-stream__item')];
    expect(items).toHaveLength(1);
    expect(items[0].getAttribute('data-segment')).toBe('s1');
    expect(items[0].textContent).toBe('今日は天気がいいですね。公園に行きましょう。');
  });

  it('does not re-mark an already-drawn segment as new when it is re-cut into more rows', () => {
    const first = props({ entries: [exchange('a', [row('s1', 0, 0, '今日は天気がいいですね。公園に行きましょう。')])] });
    const { container, rerender } = render(<SubtitleBody {...first} />);
    expect(container.querySelector('.subtitle-stream__item--new')).toBeNull();
    const recut = [exchange('a', [
      row('s1', 0, 0, '今日は天気がいいですね。'),
      row('s1', 1, 12, '公園に行きましょう。'),
    ])];
    rerender(<SubtitleBody {...props({ entries: recut })} />);
    expect(container.querySelector('.subtitle-stream__item--new')).toBeNull();
    const items = [...container.querySelectorAll('.subtitle-stream__line--source .subtitle-stream__item')];
    expect(items).toHaveLength(1);
  });

  it('lights karaoke across a run of two rows', () => {
    const entries = [exchange('a', [
      row('s1', 0, 0, '今日は天気がいいですね。'),
      row('s1', 1, 12, '公園に行きましょう。'),
    ])];
    const { container } = render(<SubtitleBody {...props({ entries, lit: new Map([['s1', 14]]) })} />);
    const litSpans = [...container.querySelectorAll('.subtitle-stream__line--source .karaoke-played')].map((span) => span.textContent);
    expect(litSpans).toEqual(['今日は天気がいいですね。', '公園']);
  });
});

describe('SubtitleBody — expanded', () => {
  it("draws the panel's list with the subtitle's filters and no replay", () => {
    const { container } = render(<SubtitleBody {...props({ view: 'expanded', filters: { speaker: 'translation', participant: 'both' } })} />);
    expect(container.querySelector('.subtitle-stream.expanded')).not.toBeNull();
    expect([...container.querySelectorAll('.conversation-row .row-text')].map((el) => el.textContent)).toEqual(['こんにちは。']);
    expect(container.querySelector('.row-play-btn')).toBeNull();
  });

  // #652: a long turn is one row; uncapped, its translation outgrows the window and pushes the source row out.
  it("caps each row at a share of the list's height, never under two lines, and pins its tail; the text is one inline flow", async () => {
    const { container } = render(<SubtitleBody {...props({ view: 'expanded' })} />);
    const text = container.querySelector('.conversation-row .row-text');
    expect(text?.children).toHaveLength(1);
    expect(text?.firstElementChild?.className).toBe('row-text__flow');

    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'SubtitleStream.scss')).css;
    expect(css).toMatch(/\.subtitle-stream\.expanded \.conversation-display\s*\{[^}]*container-type:\s*size/);
    // The cap and the clip hold everywhere, outside any @supports.
    const supportsAt = css.indexOf('@supports');
    const base = supportsAt < 0 ? css : css.slice(0, supportsAt);
    const rowText = base.match(/\.subtitle-stream\.expanded \.row-text\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rowText).toMatch(/max-height:\s*max\(40cqh,\s*2\.8em\)/);
    expect(rowText).toMatch(/overflow:\s*hidden/);
    expect(rowText).toMatch(/flex-direction:\s*column-reverse/);
    // No animation outside the guard: with timelines ignored it would run zero seconds long and fill
    // its last keyframe (the fade, the badge's alignment) onto every row.
    for (const rule of base.match(/\.subtitle-stream\.expanded \.row-(?:text|body)\s*\{[^}]*\}/g) ?? []) expect(rule).not.toMatch(/animation|timeline/);
    const guarded = css.match(/@supports \(animation-timeline: scroll\(\)\) and \(timeline-scope: none\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    // The top line fades only while the row is clipped: the fade runs on the row's own scroll range.
    const guardedText = guarded.match(/\.subtitle-stream\.expanded \.row-text\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(guardedText).toMatch(/scroll-timeline:\s*--subtitle-row block/);
    expect(guardedText).toMatch(/animation-timeline:\s*--subtitle-row/);
    expect(guardedText).not.toMatch(/mask-image/);
    // The badge moves to the newest line only while the row is clipped, read from the same timeline.
    const rowBody = guarded.match(/\.subtitle-stream\.expanded \.row-body\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rowBody).toMatch(/timeline-scope:\s*--subtitle-row/);
    expect(rowBody).toMatch(/animation-timeline:\s*--subtitle-row/);
    expect(rowBody).not.toMatch(/align-items/);
    // Compact bands are not touched.
    expect(css).not.toMatch(/\.subtitle-stream\.compact \.row-text/);
  });

  // The expanded list's scrollbar lives on ConversationList's `.conversation-display` (MainPanel.scss). It should
  // follow the auto-hidden bar: its thumb turns transparent while the bar is hidden, keeping the 6px slot so the
  // text does not shift when the bar and scrollbar come back.
  it('hides the expanded list scrollbar while the bar is auto-hidden, without removing its slot', async () => {
    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'SubtitleStream.scss')).css;
    const rule = css.match(/\.subtitle-app\[data-bar-visible=false\] \.subtitle-stream\.expanded \.conversation-display\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/scrollbar-color:\s*transparent transparent/);
    expect(css).not.toMatch(/scrollbar-width:\s*none|display:\s*none/);
  });

  // Readings draw ruby above the line box; without headroom the clip cuts the annotation and
  // its overflow reads as a clipped row, fading the annotation in the row's top-line mask.
  it('gives a reading row headroom for its ruby annotation, out of the capped share', async () => {
    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'SubtitleStream.scss')).css;
    const rubyRow = css.match(/\.subtitle-stream\.expanded \.row-text:has\(rt\)\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rubyRow).toMatch(/padding-top:\s*0\.3em/);
    // Content-box: padding adds to the row, so the cap gives up the same headroom.
    expect(rubyRow).toMatch(/max-height:\s*max\(40cqh - 0\.3em,\s*2\.8em\)/);
    // The headroom lives with the row itself, not behind the timeline guard: the clip needs it regardless.
    const supportsAt = css.indexOf('@supports');
    expect(css.slice(0, supportsAt < 0 ? undefined : supportsAt)).toContain('.subtitle-stream.expanded .row-text:has(rt)');
  });
});

// optimizeSpeech: captions are read at a glance, so they show the polished words only, never that a translation is
// being polished nor what polish replaced (ConversationList's polish lines are the main window's).
describe('SubtitleBody — polish', () => {
  const polishedEntries = (): Entry[] => [
    exchange('a', [row('s1', 0, 0, 'Hello.')], [{ ...row('t1', 0, 0, 'こんにちは。', 'translation'), polishedFrom: 'こんにちわ' }]),
    exchange('b', [row('s2', 0, 0, 'Bye.')], [{ ...row('t2', 0, 0, 'さよなら', 'translation'), final: false, polishing: true }]),
  ];

  it('the expanded view draws neither the Polishing mark nor the original translation', () => {
    const { container } = render(<SubtitleBody {...props({ view: 'expanded', entries: polishedEntries() })} />);
    expect([...container.querySelectorAll('.conversation-row .row-text')].map((el) => el.textContent)).toEqual(['Hello.', 'こんにちは。', 'Bye.', 'さよなら']);
    expect(container.querySelector('.row-polish')).toBeNull();
    expect(container.textContent).not.toContain('Polishing');
    expect(container.textContent).not.toContain('Original translation');
    expect(container.textContent).not.toContain('こんにちわ');
  });

  it.each(['compact', 'focus'] as const)('the %s view shows the polished words only', (view) => {
    const { container } = render(<SubtitleBody {...props({ view, entries: polishedEntries() })} />);
    expect(container.textContent).toContain('こんにちは。');
    expect(container.textContent).not.toContain('Polishing');
    expect(container.textContent).not.toContain('Original translation');
    expect(container.textContent).not.toContain('こんにちわ');
  });
});

describe('SubtitleBody — a transient notice (#481)', () => {
  const transient: Entry = { kind: 'notice', id: 'n', leg: 'speaker', severity: 'info', message: 'Now using the microphone "USB Mic".', at: 10_000, lifetime: 'transient' };

  it.each(['compact', 'expanded', 'focus'] as const)('shows it, then leaves it out once its time is up (%s)', (view) => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    try {
      const { container } = render(<SubtitleBody {...props({ view, entries: [transient] })} />);
      expect(container.textContent).toContain('Now using the microphone');
      act(() => { vi.advanceTimersByTime(TRANSIENT_NOTICE_MS); });
      expect(container.textContent).not.toContain('Now using the microphone');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SubtitleBody — compact, people', () => {
  it("draws a numbered dot where a labelled leg's person changes", () => {
    const said = (r: Row, person: string): Row => ({ ...r, person });
    const other = (id: string, source: Row[], translation: Row[]): Entry =>
      ({ kind: 'exchange', id, leg: 'participant', languages: { source: 'en', target: 'ja' }, pairing: 'stated', source, translation, t: 0 });
    const entries = [
      other('a', [said(row('s1', 0, 0, 'One.'), '1.1')], [said(row('t1', 0, 0, '一。', 'translation'), '1.1')]),
      other('b', [said(row('s2', 0, 0, 'Two.'), '1.2')], [said(row('t2', 0, 0, '二。', 'translation'), '1.2')]),
    ];
    const { container } = render(<SubtitleBody {...props({ entries })} />);
    const marks = [...container.querySelectorAll('.subtitle-stream__line--translation .subtitle-stream__person')];
    expect(marks.map((m) => [m.textContent, m.getAttribute('aria-label')])).toEqual([['1', 'Speaker 1'], ['2', 'Speaker 2']]);
    expect(container.querySelectorAll('.subtitle-stream__person')).toHaveLength(4);
  });

  it('leaves an open translation run as it is and morphs only the changed suffix once it closes', () => {
    vi.useFakeTimers();
    try {
      const openRow = { ...row('t1', 0, 0, 'Trước tiên, tôi sẽ kiểm tra.', 'translation'), final: false };
      const closedRow = { ...row('t1', 0, 0, 'Trước tiên, chúng tôi sẽ kiểm thử tích hợp.', 'translation'), final: true };
      const { container, rerender } = render(<SubtitleBody {...props({ entries: [exchange('e1', [], [openRow])] })} />);

      expect(container.querySelector('.subtitle-stream__item--draft')).toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')).toBeNull();

      rerender(<SubtitleBody {...props({ entries: [exchange('e1', [], [closedRow])] })} />);
      expect(container.querySelector('.subtitle-stream__item--settled')).not.toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')?.textContent).toBe('chúng tôi sẽ kiểm thử tích hợp.');

      // The settle ends and the run goes back to its pieces; replaying later never re-triggers the morph.
      act(() => { vi.advanceTimersByTime(DRAFT_SETTLE_MS); });
      expect(container.querySelector('.subtitle-stream__item--settled')).toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')).toBeNull();

      rerender(<SubtitleBody {...props({ entries: [exchange('e1', [], [closedRow])], lit: new Map([['t1', 10]]) })} />);
      expect(container.querySelector('.karaoke-played')).not.toBeNull();
      rerender(<SubtitleBody {...props({ entries: [exchange('e1', [], [closedRow])], lit: new Map() })} />);
      expect(container.querySelector('.subtitle-stream__item--settled')).toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lights an arriving line once: its arrival highlight stays, no settle glow is added, and settle never replays it', () => {
    vi.useFakeTimers();
    try {
      const openRow = { ...row('t2', 0, 0, 'Draft text', 'translation'), final: false };
      const closedRow = { ...row('t2', 0, 0, 'Draft text updated', 'translation'), final: true };
      const { container, rerender } = render(<SubtitleBody {...props({ entries: [], newItemHighlightEnabled: true })} />);

      // Arrives after mount -> gets the arrival highlight (`--new`).
      rerender(<SubtitleBody {...props({ entries: [exchange('e2', [], [openRow])], newItemHighlightEnabled: true })} />);
      expect(container.querySelector('.subtitle-stream__item--new')).not.toBeNull();

      // Closes -> the arrival highlight keeps running (not cut short), and no second glow is added; only the morph runs.
      rerender(<SubtitleBody {...props({ entries: [exchange('e2', [], [closedRow])], newItemHighlightEnabled: true })} />);
      expect(container.querySelector('.subtitle-stream__item--new')).not.toBeNull();
      expect(container.querySelector('.subtitle-stream__item--settled')).toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')?.textContent).toBe(' updated');

      // Settle expires -> the class never changed, so the arrival highlight does not restart.
      act(() => { vi.advanceTimersByTime(DRAFT_SETTLE_MS); });
      expect(container.querySelector('.subtitle-stream__item--new')).not.toBeNull();
      expect(container.querySelector('.subtitle-stream__item--settled')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the settle glow when the final text changes again, and only stops the morph', () => {
    vi.useFakeTimers();
    try {
      const openRow = { ...row('t4', 0, 0, 'Draft text', 'translation'), final: false };
      const closedRow = { ...row('t4', 0, 0, 'Draft text updated', 'translation'), final: true };
      const laterRow = { ...row('t4', 0, 0, 'Draft text updated again', 'translation'), final: true };
      const { container, rerender } = render(<SubtitleBody {...props({ entries: [exchange('e4', [], [openRow])], newItemHighlightEnabled: true })} />);
      rerender(<SubtitleBody {...props({ entries: [exchange('e4', [], [closedRow])], newItemHighlightEnabled: true })} />);
      expect(container.querySelector('.subtitle-stream__item--settled')).not.toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')?.textContent).toBe(' updated');

      rerender(<SubtitleBody {...props({ entries: [exchange('e4', [], [laterRow])], newItemHighlightEnabled: true })} />);
      expect(container.querySelector('.subtitle-stream__item--settled')).not.toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')).toBeNull();

      act(() => { vi.advanceTimersByTime(DRAFT_SETTLE_MS); });
      expect(container.querySelector('.subtitle-stream__item--settled')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws no settle glow when the highlight switch is off, but still morphs the changed suffix', () => {
    vi.useFakeTimers();
    try {
      const openRow = { ...row('t3', 0, 0, 'Draft text', 'translation'), final: false };
      const closedRow = { ...row('t3', 0, 0, 'Draft text updated', 'translation'), final: true };
      const { container, rerender } = render(<SubtitleBody {...props({ entries: [exchange('e3', [], [openRow])], newItemHighlightEnabled: false })} />);
      rerender(<SubtitleBody {...props({ entries: [exchange('e3', [], [closedRow])], newItemHighlightEnabled: false })} />);
      expect(container.querySelector('.subtitle-stream__item--new')).toBeNull();
      expect(container.querySelector('.subtitle-stream__item--settled')).toBeNull();
      expect(container.querySelector('.subtitle-stream__morph')?.textContent).toBe(' updated');
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs the expanded-view glow beside the clipped-badge alignment, with the subtitle highlight colour', async () => {
    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'SubtitleStream.scss')).css;
    // Both animations in one list, with their timelines, so the later expanded rule does not drop the glow.
    expect(css).toMatch(/\.subtitle-stream\.expanded \.row-body\.is-settled:not\(\.playing\)\s*\{[^}]*animation:\s*subtitle-row-clipped-badge[^;]*, row-settle-glow/);
    expect(css).toMatch(/animation-timeline:\s*--subtitle-row,\s*auto/);
    expect(css).toMatch(/--row-settle-glow-color:\s*var\(--subtitle-highlight-overlay\)/);
    // The compact settle glow takes the subtitle highlight colour too, and the class outlives the animation.
    const settleKeyframes = css.match(/@keyframes subtitle-item-settle\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(settleKeyframes).toContain('var(--subtitle-highlight-overlay)');
    expect(DRAFT_SETTLE_MS).toBeGreaterThanOrEqual(1300);
  });

  it('matches base selector specificity in reduced-motion overrides for settle and morph animations', async () => {
    const { compile } = await import('sass');
    const { resolve } = await import('node:path');
    const css = compile(resolve(__dirname, 'SubtitleStream.scss')).css;
    const reduced = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(reduced).toMatch(/\.subtitle-stream \.subtitle-stream__item--settled/);
    expect(reduced).toMatch(/\.subtitle-stream \.subtitle-stream__morph/);
    expect(reduced).toMatch(/animation:\s*none/);
  });
});

describe('SubtitleBody — focus', () => {
  // PR review: Detailed offers a notice's action (a TTS slot's Settings, say); Focus drew the words only.
  it("offers a notice's action, as Detailed does", () => {
    const notice: Entry = { kind: 'notice', id: 'n1', leg: 'speaker', severity: 'error', message: 'No voice', at: 9 };
    const run = vi.fn();
    const { getByRole } = render(<SubtitleBody {...props({ view: 'focus', entries: [notice], noticeAction: () => ({ label: 'Open settings', run }) })} />);
    fireEvent.click(getByRole('button', { name: 'Open settings' }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('draws the Focus captions with the settings it is given, and no stream class of the other views', () => {
    const { container } = render(<SubtitleBody {...props({ view: 'focus', focus: { ...FOCUS_DEFAULTS.subtitle, lines: 1, size: 40 } })} />);
    expect(container.querySelector('.subtitle-stream.focus')).not.toBeNull();
    expect(container.querySelectorAll('.focus-cap .focus-ex')).toHaveLength(1);
    expect((container.querySelector('.focus-cap') as HTMLElement).style.getPropertyValue('--focus-size')).toBe('40px');
    expect(container.querySelector('.conversation-row, .subtitle-stream__line')).toBeNull();
  });
});
