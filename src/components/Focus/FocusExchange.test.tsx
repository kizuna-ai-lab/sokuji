import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import type { SegmentId } from '../../lib/conversation/types';
import type { Row } from '../../lib/projection/types';
import type { ReadingLanguage, RubyPiece } from '../../lib/reading/types';
import type { FocusBlock, FocusLine } from '../../lib/view/focus';
import { formatClock } from '../../lib/view/focus';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, fallback?: unknown, opts?: Record<string, unknown>) => {
      const s = typeof fallback === 'string' ? fallback : (fallback as { defaultValue?: string } | undefined)?.defaultValue ?? key;
      const vars = (typeof fallback === 'object' ? fallback : opts) as Record<string, unknown> | undefined;
      return s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars?.[k] ?? ''));
    },
  }),
}));

const calls: { text: string; lang: ReadingLanguage | null }[] = [];
vi.mock('../../lib/reading/useReading', () => ({
  useReading: (text: string, lang: ReadingLanguage | null) => {
    calls.push({ text, lang });
    return lang ? ([{ text, reading: 'よみ' }] as RubyPiece[]) : null;
  },
}));

const { FocusExchange } = await import('./FocusExchange');

const row = (side: Row['side'], text: string): Row => ({
  key: `${side}:0`, segmentId: `${side}-seg` as SegmentId, side, start: 0, end: text.length, text, final: true,
});
const line = (side: Row['side'], text: string, language = side === 'source' ? 'zh' : 'en'): FocusLine => ({
  side, text, rows: [row(side, text)], language, final: true,
});
const T = new Date(2026, 0, 2, 14, 2).getTime();
const block = (over: Partial<FocusBlock> = {}): FocusBlock => ({
  kind: 'exchange', key: 'e1', leg: 'speaker', t: T, mode: 'both',
  lines: [line('source', '下周三之前能交货吗？'), line('translation', 'Can you deliver by Wednesday?')], ...over,
});

function draw(props: Partial<Parameters<typeof FocusExchange>[0]> = {}) {
  return render(<FocusExchange block={block()} emphasis="translation" header="label" played={0} {...props} />);
}

describe('FocusExchange', () => {
  beforeEach(() => { calls.length = 0; });

  it('draws the translation big and the source small, the source first', () => {
    const { container } = draw();
    const lines = [...container.querySelectorAll('.focus-line')];
    expect(lines.map((l) => l.textContent)).toEqual(['下周三之前能交货吗？', 'Can you deliver by Wednesday?']);
    expect(lines[0].classList.contains('focus-line--small')).toBe(true);
    expect(lines[1].classList.contains('focus-line--big')).toBe(true);
  });

  it('draws the source big under emphasis source, still first', () => {
    const { container } = draw({ emphasis: 'source' });
    const lines = [...container.querySelectorAll('.focus-line')];
    expect(lines[0].className).toContain('focus-line--source');
    expect(lines[0].className).toContain('focus-line--big');
    expect(lines[1].className).toContain('focus-line--small');
  });

  it('keeps a source that arrived before its translation small', () => {
    const { container } = draw({ block: block({ lines: [line('source', '下周三之前能交货吗？')] }) });
    const only = container.querySelector('.focus-line')!;
    expect(only.className).toContain('focus-line--small');
  });

  it('draws a side shown alone big', () => {
    const { container } = draw({ block: block({ mode: 'source', lines: [line('source', '下周三')] }) });
    expect(container.querySelector('.focus-line')!.className).toContain('focus-line--big');
  });

  it('heads the block with the name and the time by default', () => {
    const { container } = draw();
    const head = container.querySelector('.focus-head')!;
    expect(head.querySelector('.focus-name')!.textContent).toBe('Me');
    expect(head.querySelector('.focus-time')!.textContent).toBe(formatClock(T));
    expect(formatClock(T)).toBe('14:02');
  });

  it('names the other side, and a numbered person on a labelled leg', () => {
    expect(draw({ block: block({ leg: 'participant' }) }).container.querySelector('.focus-name')!.textContent).toBe('Other');
    expect(draw({ block: block({ person: 2 }) }).container.querySelectorAll('.focus-name')[0].textContent).toBe('Speaker 2');
  });

  it('draws no head under none, the Detailed header under avatar, and the time alone under time', () => {
    expect(draw({ header: 'none' }).container.querySelector('.focus-head, .row-header, .focus-time')).toBeNull();
    const avatar = draw({ header: 'avatar' }).container;
    expect(avatar.querySelector('.row-header .row-avatar')).not.toBeNull();
    expect(avatar.querySelector('.row-header .row-time')!.textContent).toBe('14:02');
    const time = draw({ header: 'time' }).container;
    expect(time.querySelector('.focus-name')).toBeNull();
    expect(time.querySelector('.focus-time')!.textContent).toBe('14:02');
  });

  // Review: drawn over the block, the time covered the end of a first line that fills the width. In the text's flow,
  // before the first line, the lines wrap around it (Focus.styles.test pins the float).
  it('puts the time alone in the text’s flow, ahead of the first line', () => {
    const inner = draw({ header: 'time' }).container.querySelector('.focus-flow__inner')!;
    expect(inner.firstElementChild!.className).toContain('focus-head--time');
    expect(inner.firstElementChild!.nextElementSibling!.className).toContain('focus-line');
  });

  it('draws readings on the big line only, in a language asked for', () => {
    const ja = block({ lines: [line('source', '今日', 'ja'), line('translation', '今天', 'ja')] });
    const { container } = draw({ block: ja, readings: new Set<ReadingLanguage>(['ja']) });
    const [small, big] = [...container.querySelectorAll('.focus-line')];
    expect(big.querySelector('ruby')).not.toBeNull();
    expect(small.querySelector('ruby')).toBeNull();
    expect(calls.filter((c) => c.lang !== null).map((c) => c.text)).toEqual(['今天']);
  });

  it('draws no readings in a language not asked for', () => {
    const { container } = draw({ readings: new Set<ReadingLanguage>(['ja']) });
    expect(container.querySelector('ruby')).toBeNull();
  });

  it('lights the spoken part of the translation', () => {
    const { container } = draw({ block: block({ lines: [line('translation', 'Hello')] }), played: 3 });
    expect(container.querySelector('.karaoke-played')!.textContent).toBe('Hel');
  });

  // PR review: a lit boundary between the halves of a surrogate pair split the character across two elements.
  it('never lights half of a character written as a surrogate pair', () => {
    const { container } = draw({ block: block({ lines: [line('translation', '😀hello')] }), played: 1 });
    expect(container.querySelector('.karaoke-played')).toBeNull();
    expect(container.querySelector('.focus-line--translation')!.textContent).toBe('😀hello');
    const lit = draw({ block: block({ lines: [line('translation', '😀hello')] }), played: 3 }).container;
    expect(lit.querySelector('.karaoke-played')!.textContent).toBe('😀h');
  });

  it('marks older and dimmed blocks and names its leg', () => {
    const { container } = draw({ older: true, dim: true });
    const root = container.querySelector('.focus-ex')!;
    expect(root.className).toContain('focus-ex--older');
    expect(root.className).toContain('focus-ex--dim');
    expect(root.getAttribute('data-leg')).toBe('speaker');
  });

  it('takes the person’s shade on a labelled leg', () => {
    const { container } = draw({ block: block({ person: 2 }) });
    expect(container.querySelector('.focus-ex')!.className).toContain('person-shade-1');
  });
});
