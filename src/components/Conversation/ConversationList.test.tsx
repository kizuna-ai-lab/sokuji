import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import type { Row } from '../../lib/projection/types';
import type { DisplayItem } from '../../lib/view/filter';
import { DRAFT_SETTLE_MS } from '../../lib/view/useDraftSettle';
import { earsLegend, voicedEars, type FaceToFaceView } from '../MainPanel/useFaceToFace';
import type { SpeechReviewItem } from '../../lib/session/ports';
import { useSpeechReviewStore } from '../../stores/speechReviewStore';
import { ConversationList, type ConversationListProps } from './ConversationList';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} }, // the stores earsLegend's module reads pull in the real i18n setup
  useTranslation: () => ({
    t: (key: string, fallback?: string | ({ defaultValue?: string } & Record<string, unknown>)) =>
      typeof fallback === 'string'
        ? fallback
        : (fallback?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (m, name: string) => (fallback && name in fallback ? String(fallback[name]) : m)),
  }),
}));

const TEXT = 'こんにちは、お元気ですか？';
const row = (over: Partial<Row> = {}): Row => ({
  key: 's:speaker:2:0', segmentId: 's:speaker:2', side: 'translation', start: 0, end: TEXT.length, text: TEXT, final: true, ...over,
});
const rowItem = (over: Partial<Extract<DisplayItem, { kind: 'row' }>> = {}): DisplayItem => ({
  kind: 'row', row: row(), leg: 'speaker', languages: { source: 'en', target: 'ja' }, t: 0, header: true, endsSegment: true, ...over,
});
const props = (over: Partial<ConversationListProps> = {}): ConversationListProps => ({
  items: [rowItem()],
  lit: new Map(),
  replaying: null,
  replayLegs: new Set(['speaker']),
  canReplay: () => true,
  onReplay: vi.fn(),
  compact: false,
  fontSize: 14,
  empty: 'Nothing yet',
  ...over,
});

describe('ConversationList — rows', () => {
  const open = (over: Partial<Row> = {}) => rowItem({ row: row({ side: 'source', final: false, text: 'Hello world', start: 0, end: 11, ...over }) });
  it('greys the text past stableEnd after the lead trim', () => {
    const { container } = render(<ConversationList {...props({ items: [open({ text: ' Hello world', end: 12, stableEnd: 6 })] })} />);
    expect(container.querySelector('.text-tentative')?.textContent).toBe(' world');
    expect(container.querySelector('.row-text')?.textContent).toBe('Hello world');
  });
  it('a row without stableEnd renders as today', () => {
    const { container } = render(<ConversationList {...props({ items: [open()] })} />);
    expect(container.querySelector('.text-tentative')).toBeNull();
  });
  it('karaoke and the tentative tail compose', () => {
    const { container } = render(<ConversationList {...props({ items: [open({ stableEnd: 8 })], lit: new Map([['s:speaker:2', 3]]) })} />);
    expect(container.querySelector('.karaoke-played')?.textContent).toBe('Hel');
    expect(container.querySelector('.text-tentative')?.textContent).toBe('rld');
    expect(container.querySelector('.row-text')?.textContent).toBe('Hello world');
  });
  it("draws a row with today's bubble markup: header, badge and text", () => {
    const { container } = render(<ConversationList {...props()} />);
    expect(container.querySelector('.conversation-row.source-speaker.with-header.expanded')).not.toBeNull();
    expect(container.querySelector('.row-header .row-name-text')?.textContent).toBe('Me');
    expect(container.querySelector('.lang-badge.tr.source-speaker')?.textContent).toBe('JA');
    expect(container.querySelector('.row-text.tr')?.textContent).toBe(TEXT);
  });

  it("takes a detected language over the leg's pair, and the source side's language on a source row", () => {
    const { container, rerender } = render(<ConversationList {...props({ items: [rowItem({ row: row({ language: 'zh' }) })] })} />);
    expect(container.querySelector('.lang-badge')?.textContent).toBe('ZH');
    rerender(<ConversationList {...props({ items: [rowItem({ row: row({ side: 'source' }) })] })} />);
    expect(container.querySelector('.lang-badge.src')?.textContent).toBe('EN');
  });

  it('draws a grouped row without a header, and a dot instead of header and badge when compact', () => {
    const { container, rerender } = render(<ConversationList {...props({ items: [rowItem({ header: false })] })} />);
    expect(container.querySelector('.conversation-row.grouped')).not.toBeNull();
    expect(container.querySelector('.row-header')).toBeNull();
    rerender(<ConversationList {...props({ compact: true })} />);
    expect(container.querySelector('.row-role-dot.source-speaker')).not.toBeNull();
    expect(container.querySelector('.lang-badge')).toBeNull();
  });

  it('lights the spoken characters and marks the row as playing', () => {
    const { container } = render(<ConversationList {...props({ lit: new Map([['s:speaker:2', 6]]) })} />);
    expect(container.querySelector('.karaoke-played')?.textContent).toBe('こんにちは、');
    expect(container.querySelector('.row-body.playing')).not.toBeNull();
  });

  it("tints only the row that holds the karaoke boundary, not every row of a multi-row segment", () => {
    const items: DisplayItem[] = [
      rowItem({ row: row({ key: 's:speaker:1:0', segmentId: 's:speaker:1', start: 0, end: 4, text: 'One.' }), header: true, endsSegment: false }),
      rowItem({ row: row({ key: 's:speaker:1:1', segmentId: 's:speaker:1', start: 4, end: 9, text: ' Two.' }), header: false, endsSegment: true }),
    ];
    const { container } = render(<ConversationList {...props({ items, lit: new Map([['s:speaker:1', 6]]) })} />);
    const bodies = [...container.querySelectorAll('.row-body')];
    expect(bodies).toHaveLength(2);
    expect(bodies[0].classList.contains('playing')).toBe(false);
    expect(bodies[1].classList.contains('playing')).toBe(true);
    // The whole first row is still lit; karaoke has passed it.
    expect(bodies[0].querySelector('.karaoke-played')?.textContent).toBe('One.');
  });

  it("tints a segment's last drawn row once karaoke has passed its end", () => {
    const item = rowItem({ row: row({ key: 's:speaker:1:0', segmentId: 's:speaker:1', start: 0, end: 4, text: 'One.' }), endsSegment: true });
    const { container } = render(<ConversationList {...props({ items: [item], lit: new Map([['s:speaker:1', 9]]) })} />);
    expect(container.querySelector('.row-body.playing')).not.toBeNull();
  });

  it('trims a row for display and keeps karaoke on the trimmed text', () => {
    const item = rowItem({ row: row({ key: 's:speaker:1:1', segmentId: 's:speaker:1', side: 'source', start: 4, end: 9, text: ' Two.' }) });
    const { container } = render(<ConversationList {...props({ items: [item], lit: new Map([['s:speaker:1', 6]]) })} />);
    expect(container.querySelector('.row-text')?.textContent).toBe('Two.');
    expect(container.querySelector('.karaoke-played')?.textContent).toBe('T');
  });

  it("names a labelled leg's person in the header, the number in the avatar", () => {
    const { container } = render(<ConversationList {...props({ items: [rowItem({ leg: 'participant', person: 2 })] })} />);
    expect(container.querySelector('.row-header .row-name-text')?.textContent).toBe('Speaker 2');
    expect(container.querySelector('.row-avatar.avatar-participant.person-shade-1 .row-avatar__number')?.textContent).toBe('2');
  });

  it('reads the person once: the avatar digit is decoration beside the name', () => {
    const { container } = render(<ConversationList {...props({ items: [rowItem({ leg: 'participant', person: 2 })] })} />);
    expect(container.querySelector('.row-avatar__number')?.getAttribute('aria-hidden')).toBe('true');
    // The accessible name stays: the header's own words.
    expect(container.querySelector('.row-name-text')?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('cycles the avatar shade by person number', () => {
    const shade = (person: number) => {
      const { container } = render(<ConversationList {...props({ items: [rowItem({ person })] })} />);
      return container.querySelector('.row-avatar')?.className;
    };
    expect(shade(1)).toContain('person-shade-0');
    expect(shade(3)).toContain('person-shade-2');
    expect(shade(4)).toContain('person-shade-0');
  });

  it('keeps the leg name and its icon for a row with no person', () => {
    const { container } = render(<ConversationList {...props()} />);
    expect(container.querySelector('.row-header .row-name-text')?.textContent).toBe('Me');
    expect(container.querySelector('.row-avatar__number')).toBeNull();
  });

  it("names the person on the compact row's dot", () => {
    const { container } = render(<ConversationList {...props({ compact: true, items: [rowItem({ leg: 'participant', person: 3 })] })} />);
    expect(container.querySelector('.row-role-dot')?.getAttribute('aria-label')).toBe('Speaker 3');
  });
});

describe('ConversationList — a joined line', () => {
  const part = (id: string, text: string): Row => ({ key: `${id}:0`, segmentId: id, side: 'translation', start: 0, end: text.length, text, final: true });
  const joined = (): DisplayItem => {
    const rows = [part('t1', 'A.'), part('t2', 'B.')];
    return rowItem({ row: { ...rows[0], text: 'A. B.', end: 5 }, rows });
  };

  it('draws the sentences as one paragraph, and lights karaoke through the sentences before the one playing', () => {
    const { container } = render(<ConversationList {...props({ items: [joined()], lit: new Map([['t2', 1]]) })} />);
    expect(container.querySelectorAll('.row-text')).toHaveLength(1);
    expect(container.querySelector('.row-text')?.textContent).toBe('A. B.');
    expect(container.querySelector('.karaoke-played')?.textContent).toBe('A. B');
    expect(container.querySelector('.row-body.playing')).not.toBeNull();
  });

  it('lights nothing while none of its sentences plays', () => {
    const { container } = render(<ConversationList {...props({ items: [joined()], lit: new Map([['other', 1]]) })} />);
    expect(container.querySelector('.karaoke-played')).toBeNull();
    expect(container.querySelector('.row-body.playing')).toBeNull();
  });

  it('replays every sentence of the line, and is playable once one of them is', () => {
    const onReplay = vi.fn();
    const { container } = render(<ConversationList {...props({ items: [joined()], onReplay, canReplay: (id) => id === 't2' })} />);
    const button = container.querySelector('.row-play-btn') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onReplay).toHaveBeenCalledWith('speaker', ['t1', 't2']);
  });

  it('shows a replay of any of its sentences as its own, and one elsewhere as another', () => {
    const { container, rerender } = render(<ConversationList {...props({ items: [joined()], replaying: 't2' })} />);
    const button = () => container.querySelector('.row-play-btn') as HTMLButtonElement;
    expect(button().classList.contains('playing')).toBe(true);
    expect(button().disabled).toBe(false);
    rerender(<ConversationList {...props({ items: [joined()], replaying: 'x' })} />);
    expect(button().classList.contains('playing')).toBe(false);
    expect(button().disabled).toBe(true);
  });

  it("marks each sentence's reviewed speech under the line, with its words", () => {
    useSpeechReviewStore.setState({ outcomes: new Map([['t1', 'played'], ['t2', 'unsent']]) });
    try {
      const review = { skip: vi.fn(), send: vi.fn() };
      const { container } = render(<ConversationList {...props({ items: [joined()], review })} />);
      expect([...container.querySelectorAll('.row-review__text')].map((e) => e.textContent)).toEqual(['A.', 'B.']);
    } finally {
      useSpeechReviewStore.setState({ outcomes: new Map() });
    }
  });

  it('keeps the review controls, and the focus on them, when a second sentence joins the line', () => {
    useSpeechReviewStore.getState().update([{ id: 't1', ready: true } as SpeechReviewItem]);
    try {
      const review = { skip: vi.fn(), send: vi.fn() };
      const row = part('t1', 'A.');
      const { container, rerender } = render(<ConversationList {...props({ items: [rowItem({ row })], review })} />);
      const button = container.querySelector('.row-review button') as HTMLButtonElement;
      button.focus();
      expect(document.activeElement).toBe(button);
      rerender(<ConversationList {...props({ items: [joined()], review })} />);
      expect(container.querySelector('.row-review button')).toBe(button);
      expect(document.activeElement).toBe(button);
    } finally {
      useSpeechReviewStore.getState().clear();
    }
  });

  it('lights where the replay is, not where live speech is, while the line is replayed', () => {
    const at = (lit: [string, number][], replaying: string) => {
      const { container, unmount } = render(<ConversationList {...props({ items: [joined()], lit: new Map(lit), replaying })} />);
      const text = container.querySelector('.karaoke-played')?.textContent;
      unmount();
      return text;
    };
    expect(at([['t1', 1], ['t2', 2]], 't1')).toBe('A');
    expect(at([['t1', 1], ['t2', 2]], 't2')).toBe('A. B.');
    // The replayed sentence has no ranges: nothing of it can be lit.
    expect(at([['t2', 2]], 't1')).toBeUndefined();
  });

  it('has nothing to replay when no sentence kept speech', () => {
    const { container } = render(<ConversationList {...props({ items: [joined()], canReplay: () => false })} />);
    expect((container.querySelector('.row-play-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});

// optimizeSpeech: under a translation polish rewrites, "Polishing" while it runs, then the translation as it came.
describe('ConversationList — polish lines', () => {
  const POLISHED = 'こんにちは。お元気ですか？';
  const ORIGINAL = 'こんにちは、元気？';
  const polished = (over: Partial<Row> = {}) => rowItem({ row: row({ text: POLISHED, end: POLISHED.length, polishedFrom: ORIGINAL, ...over }) });
  const polishing = () => rowItem({ row: row({ final: false, polishing: true }) });

  it('shows "Polishing" under a row being polished, and no original line', () => {
    const { container } = render(<ConversationList {...props({ items: [polishing()] })} />);
    expect(container.querySelector('.row-polish--polishing')?.textContent).toBe('Polishing');
    expect(container.querySelector('.row-polish--original')).toBeNull();
    expect(container.querySelector('.row-text')?.textContent).toBe(TEXT);
  });

  it('shows the original translation, labelled, under a polished row, and the polished words in the row', () => {
    const { container } = render(<ConversationList {...props({ items: [polished()] })} />);
    expect(container.querySelector('.row-text')?.textContent).toBe(POLISHED);
    const line = container.querySelector('.row-polish--original');
    expect(line?.querySelector('.row-polish__label')?.textContent).toBe('Original translation');
    expect(line?.querySelector('.row-polish__text')?.textContent).toBe(ORIGINAL);
    expect(container.querySelector('.row-polish--polishing')).toBeNull();
  });

  it('shows neither under a row never polished', () => {
    const { container } = render(<ConversationList {...props()} />);
    expect(container.querySelector('.row-polish')).toBeNull();
    expect(container.textContent).not.toContain('Polishing');
    expect(container.textContent).not.toContain('Original translation');
  });

  it('shows neither when polishLines is off, the polished words still in the row', () => {
    const { container } = render(<ConversationList {...props({ items: [polishing(), polished({ key: 's:speaker:3:0', segmentId: 's:speaker:3' })], polishLines: false })} />);
    expect(container.querySelector('.row-polish')).toBeNull();
    expect(container.textContent).not.toContain('Polishing');
    expect(container.textContent).not.toContain('Original translation');
    expect(container.textContent).not.toContain(ORIGINAL);
    expect([...container.querySelectorAll('.row-text')].map((e) => e.textContent)).toEqual([TEXT, POLISHED]);
  });

  it('under a joined line, shows the original of each polished sentence, with its own words', () => {
    const part = (id: string, text: string, over: Partial<Row> = {}): Row => ({ key: `${id}:0`, segmentId: id, side: 'translation', start: 0, end: text.length, text, final: true, ...over });
    const rows = [part('t1', 'A.'), part('t2', 'B!', { polishedFrom: 'b' }), part('t3', 'C.')];
    const item = rowItem({ row: { ...rows[0], text: 'A. B! C.', end: 8 }, rows });
    const { container } = render(<ConversationList {...props({ items: [item] })} />);
    expect([...container.querySelectorAll('.row-polish--original .row-polish__text')].map((e) => e.textContent)).toEqual(['b']);
  });

  it('draws the polish line above the review line, which speaks what polish wrote', () => {
    useSpeechReviewStore.setState({ outcomes: new Map([['s:speaker:2', 'played']]) });
    try {
      const review = { skip: vi.fn(), send: vi.fn() };
      const { container } = render(<ConversationList {...props({ items: [polished()], review })} />);
      const polish = container.querySelector('.row-polish--original')!;
      const reviewLine = container.querySelector('.row-review')!;
      expect(polish.compareDocumentPosition(reviewLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      useSpeechReviewStore.setState({ outcomes: new Map() });
    }
  });
});

describe('ConversationList — replay', () => {
  it("offers replay on a translation segment's last row, and replays that segment", () => {
    const onReplay = vi.fn();
    const { container } = render(<ConversationList {...props({ onReplay })} />);
    const button = container.querySelector('.row-play-btn') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onReplay).toHaveBeenCalledWith('speaker', ['s:speaker:2']);
  });

  it('disables the button while another segment replays, and where no pcm was kept', () => {
    const { container, rerender } = render(<ConversationList {...props({ replaying: 's:speaker:9' })} />);
    expect((container.querySelector('.row-play-btn') as HTMLButtonElement).disabled).toBe(true);
    rerender(<ConversationList {...props({ canReplay: () => false })} />);
    expect((container.querySelector('.row-play-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('has no replay slot on a source row, a row that does not end its segment, a leg without replay, or a compact list', () => {
    for (const p of [
      props({ items: [rowItem({ row: row({ side: 'source' }) })] }),
      props({ items: [rowItem({ endsSegment: false })] }),
      props({ replayLegs: new Set() }),
      props({ compact: true }),
    ]) {
      const { container, unmount } = render(<ConversationList {...p} />);
      expect(container.querySelector('.row-play-btn')).toBeNull();
      unmount();
    }
  });
});

describe('ConversationList — replay gate', () => {
  it('disables every replay slot and sets its title while replay is blocked', () => {
    const { container } = render(<ConversationList {...props({ replayBlocked: 'Replay is off…' })} />);
    const button = container.querySelector('.row-play-btn') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Replay is off…');
  });

  it("names the blocked reason in the button's aria-label too, not the plain replay label", () => {
    const { container } = render(<ConversationList {...props({ replayBlocked: 'Replay is off…' })} />);
    const button = container.querySelector('.row-play-btn') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Replay is off…');
  });

  it('leaves the existing enabled/disabled cases when not blocked', () => {
    const { container } = render(<ConversationList {...props()} />);
    const button = container.querySelector('.row-play-btn') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.title).toBe("Play this item's audio");

    const { container: disabledContainer } = render(<ConversationList {...props({ replaying: 's:speaker:9' })} />);
    expect((disabledContainer.querySelector('.row-play-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ConversationList — a notice action', () => {
  it("shows a notice's action button, labelled by the caller, and runs it on click", () => {
    const run = vi.fn();
    const target: DisplayItem = {
      kind: 'notice',
      notice: { kind: 'notice', id: 'n1', leg: 'speaker', severity: 'warning', message: 'w', code: 'no_microphone', at: 0 },
    };
    const other: DisplayItem = {
      kind: 'notice',
      notice: { kind: 'notice', id: 'n2', leg: 'speaker', severity: 'warning', message: 'w2', code: 'start_failed', at: 0 },
    };
    const { container } = render(
      <ConversationList
        {...props({
          items: [target, other],
          noticeAction: (n) => (n.code === 'no_microphone' ? { label: 'Settings', run } : null),
        })}
      />,
    );
    const buttons = container.querySelectorAll('.sys-row__action');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe('Settings');
    fireEvent.click(buttons[0]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shows no action button when the caller gives none', () => {
    const { container } = render(<ConversationList {...props({ items: [{ kind: 'notice', notice: { kind: 'notice', id: 'n', leg: 'speaker', severity: 'error', message: 'gone', at: 0 } } as DisplayItem] })} />);
    expect(container.querySelector('.sys-row__action')).toBeNull();
  });
});

describe('ConversationList — notices and the empty state', () => {
  it("draws a warning notice as a warning row, put into words", () => {
    const notice: DisplayItem = {
      kind: 'notice',
      notice: { kind: 'notice', id: 'n', leg: 'speaker', severity: 'warning', message: 'Invalid API key', code: 'leg_failed', at: 0 },
    };
    const { container } = render(<ConversationList {...props({ items: [notice] })} />);
    expect(container.querySelector('.sys-row--warning')).not.toBeNull();
    expect(container.querySelector('.sys-row__text')?.textContent).toContain('The session stopped');
  });

  it('draws an error notice as an error row', () => {
    const notice: DisplayItem = { kind: 'notice', notice: { kind: 'notice', id: 'n', leg: 'speaker', severity: 'error', message: 'gone', at: 0 } };
    const { container } = render(<ConversationList {...props({ items: [notice] })} />);
    expect(container.querySelector('.sys-row--warning')).toBeNull();
    expect(container.querySelector('.sys-row--error')).not.toBeNull();
    expect(container.querySelector('.sys-row__text')?.textContent).toBe('gone');
  });

  it("falls back to today's Unknown error for a code-less notice with an empty message", () => {
    const notice: DisplayItem = { kind: 'notice', notice: { kind: 'notice', id: 'n', leg: 'speaker', severity: 'error', message: '', at: 0 } };
    const { container } = render(<ConversationList {...props({ items: [notice] })} />);
    expect(container.querySelector('.sys-row__text')?.textContent).toBe('Unknown error');
  });

  it('shows the empty state when there is nothing to draw', () => {
    const { container } = render(<ConversationList {...props({ items: [] })} />);
    expect(container.querySelector('.empty-state')?.textContent).toBe('Nothing yet');
    expect(container.querySelector('.conversation-list')).toBeNull();
  });

  it('draws an info notice as the neutral info row, not as an error', () => {
    const notice: DisplayItem = {
      kind: 'notice',
      notice: { kind: 'notice', id: 'n', leg: 'speaker', severity: 'info', message: 'Now using the microphone "USB Mic".', code: 'mic_now_using', params: { device: 'USB Mic' }, at: 0 },
    };
    const { container } = render(<ConversationList {...props({ items: [notice] })} />);
    expect(container.querySelector('.sys-row--info')).not.toBeNull();
    expect(container.querySelector('.sys-row--error')).toBeNull();
    expect(container.querySelector('.sys-row__text')?.textContent).toContain('Now using the microphone');
  });

  it('sets the font size on the display', () => {
    const { container } = render(<ConversationList {...props({ fontSize: 20 })} />);
    expect((container.querySelector('.conversation-display') as HTMLElement).style.getPropertyValue('--conversation-font-size')).toBe('20px');
  });
});

const noticeItem = (over: Partial<Extract<DisplayItem, { kind: 'notice' }>['notice']> = {}): DisplayItem => ({
  kind: 'notice',
  notice: { kind: 'notice', id: 'speaker:n:1', leg: 'speaker', severity: 'error', message: 'Session budget exhausted', code: 'budget_exhausted', at: 0, ...over },
});

describe('ConversationList — system rows (spec 2026-10-05 §2)', () => {
  it('draws a notice as a centred row: the severity on the icon and class, no header word, no bubble', () => {
    const { container } = render(<ConversationList {...props({ items: [noticeItem()] })} />);
    const row = container.querySelector('.sys-row');
    expect(row?.className).toBe('sys-row sys-row--error');
    expect(row?.querySelector('svg')).not.toBeNull();
    expect(row?.querySelector('.sys-row__text')?.textContent).toBe('Session budget exhausted');
    expect(container.querySelector('.message-bubble')).toBeNull();
    expect(container.querySelector('.message-header')).toBeNull();
  });

  it('tells the three severities apart by class alone', () => {
    const { container } = render(<ConversationList {...props({ items: [
      noticeItem({ id: 'a', severity: 'warning', code: 'tts_degraded', message: 'degraded' }),
      noticeItem({ id: 'b', severity: 'info', code: 'mic_now_using', message: 'now using', params: { device: 'USB Mic' } }),
    ] })} />);
    expect(container.querySelectorAll('.sys-row--warning')).toHaveLength(1);
    expect(container.querySelectorAll('.sys-row--info')).toHaveLength(1);
  });

  it('offers the caller’s action as an inline link after the words, and runs it', () => {
    const run = vi.fn();
    const { container } = render(<ConversationList {...props({
      items: [noticeItem({ severity: 'warning', code: 'voice_fallback', message: 'fallback' })],
      noticeAction: () => ({ label: 'Settings', run }),
    })} />);
    const link = container.querySelector('.sys-row__text .sys-row__action');
    expect(link?.textContent).toBe('Settings');
    fireEvent.click(link!);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('draws no link when the caller gives no action', () => {
    const { container } = render(<ConversationList {...props({ items: [noticeItem()], noticeAction: () => null })} />);
    expect(container.querySelector('.sys-row__action')).toBeNull();
  });
});

describe('ConversationList — face-to-face ears', () => {
  const ears = { speaker: 'right', participant: 'left' } as const;

  it('tags a spoken translation with the ear it played in, coloured by who heard it', () => {
    const { container } = render(<ConversationList {...props({ ears })} />);
    const tag = container.querySelector('.ear-tag');
    expect(tag?.classList.contains('ear-tag--right')).toBe(true);
    expect(tag?.classList.contains('listener-participant')).toBe(true);
    expect(tag?.textContent).toBe('R');
  });

  it("tags a translation into the leg's own source with the other leg's ear, coloured by its own side: the adapter reads it there", () => {
    const own = rowItem({ row: row({ language: 'en' }) }); // the speaker leg's target is 'ja'; 'en' is the participant leg's
    const { container } = render(<ConversationList {...props({ ears, items: [own] })} />);
    expect(container.querySelector('.ear-tag--muted')).toBeNull();
    const tag = container.querySelector('.ear-tag');
    expect(tag?.classList.contains('ear-tag--left')).toBe(true);
    expect(tag?.classList.contains('listener-speaker')).toBe(true);
    expect(tag?.textContent).toBe('L');
  });

  it('marks a translation nobody reads as not played, the reason on hover: a third language, or the other leg unvoiced', () => {
    const third = rowItem({ row: row({ language: 'de' }) });
    const { container, rerender } = render(<ConversationList {...props({ ears, items: [third] })} />);
    const tag = container.querySelector('.ear-tag--muted');
    expect(tag).not.toBeNull();
    expect(tag?.textContent).toBe('');
    expect(tag?.getAttribute('title')).toMatch(/Not played/);
    expect(tag?.getAttribute('aria-label')).toMatch(/Not played/);
    expect(container.querySelector('.ear-tag--left, .ear-tag--right')).toBeNull();
    const own = rowItem({ row: row({ language: 'en' }) });
    rerender(<ConversationList {...props({ ears: { speaker: 'right' }, items: [own] })} />);
    expect(container.querySelector('.ear-tag--muted')).not.toBeNull();
    expect(container.querySelector('.ear-tag--left, .ear-tag--right')).toBeNull();
  });

  it('offers no replay on a not-played translation; one read by the other leg keeps its replay (its audio is on the row); every row outside face-to-face keeps theirs', () => {
    const third = rowItem({ row: row({ language: 'de' }) });
    const { container, rerender } = render(<ConversationList {...props({ ears, items: [third] })} />);
    expect(container.querySelector('.ear-tag--muted')).not.toBeNull();
    expect(container.querySelector('.row-play-btn')).toBeNull();
    const own = rowItem({ row: row({ language: 'en' }) }); // the speaker leg's target is 'ja': read in the participant's ear
    rerender(<ConversationList {...props({ ears, items: [own], replayLegs: new Set(['speaker', 'participant']) })} />);
    expect(container.querySelector('.ear-tag--left')).not.toBeNull();
    expect(container.querySelector('.row-play-btn')).not.toBeNull();
    // The slot follows the voice that read it: with the participant's voice keeping no replay audio, none.
    rerender(<ConversationList {...props({ ears, items: [own], replayLegs: new Set(['speaker']) })} />);
    expect(container.querySelector('.row-play-btn')).toBeNull();
    rerender(<ConversationList {...props({ ears })} />);
    expect(container.querySelector('.ear-tag--right')).not.toBeNull();
    expect(container.querySelector('.row-play-btn')).not.toBeNull();
    rerender(<ConversationList {...props({ items: [own] })} />);
    expect(container.querySelector('.ear-tag')).toBeNull();
    expect(container.querySelector('.row-play-btn')).not.toBeNull();
  });

  it('compares app codes exactly, as the adapter does: a zh-Hant translation under a zh-Hans target is not played', () => {
    const variant = rowItem({ row: row({ language: 'zh-Hant' }), languages: { source: 'en', target: 'zh-Hans' } });
    const { container, rerender } = render(<ConversationList {...props({ ears, items: [variant] })} />);
    expect(container.querySelector('.ear-tag--muted')).not.toBeNull();
    expect(container.querySelector('.ear-tag--left, .ear-tag--right')).toBeNull();
    const same = rowItem({ row: row({ language: 'zh-Hans' }), languages: { source: 'en', target: 'zh-Hans' } });
    rerender(<ConversationList {...props({ ears, items: [same] })} />);
    expect(container.querySelector('.ear-tag--muted')).toBeNull();
    expect(container.querySelector('.ear-tag--right')).not.toBeNull();
  });

  it('draws no ear tag outside face-to-face, on a source row, or when compact', () => {
    const { container, rerender } = render(<ConversationList {...props()} />);
    expect(container.querySelector('.ear-tag')).toBeNull();
    rerender(<ConversationList {...props({ ears, items: [rowItem({ row: row({ side: 'source' }) })] })} />);
    expect(container.querySelector('.ear-tag')).toBeNull();
    rerender(<ConversationList {...props({ ears, compact: true })} />);
    expect(container.querySelector('.ear-tag')).toBeNull();
  });

  // A leg that never speaks (Kizuna Soniox's participant today): nothing on it plays, so nothing on it is "not played" either —
  // except a line into the voiced leg's language, which that leg reads, in its ear.
  it("draws neither an ear nor the not-played mark on a leg the ears leave out, but the voiced leg's ear on a line it reads", () => {
    const theirs = rowItem({ leg: 'participant', languages: { source: 'ja', target: 'en' }, row: row({ language: 'en' }) });
    const codeSwitched = rowItem({ leg: 'participant', languages: { source: 'ja', target: 'en' }, row: row({ key: 'k2', language: 'ja' }) });
    const { container } = render(<ConversationList {...props({ ears: { speaker: 'right' }, items: [theirs, codeSwitched], replayLegs: new Set(['speaker']) })} />);
    expect(container.querySelectorAll('.conversation-row')).toHaveLength(2);
    expect(container.querySelectorAll('.ear-tag')).toHaveLength(1);
    expect(container.querySelector('.ear-tag--muted')).toBeNull();
    expect(container.querySelector('.ear-tag--right')?.classList.contains('listener-participant')).toBe(true);
    // The line the speaker's voice read replays, as the speaker leg keeps replay audio; the other has no audio at all.
    expect(container.querySelectorAll('.row-play-btn')).toHaveLength(1);
    // The voiced leg keeps its ear.
    const { container: mine } = render(<ConversationList {...props({ ears: { speaker: 'right' } })} />);
    expect(mine.querySelector('.ear-tag--right')).not.toBeNull();
  });

  it("keeps the not-played mark on a voiced leg whose outlet is centred, and draws no letter on a played line — read here or by the other leg", () => {
    const centred = { speaker: 'centre', participant: 'centre' } as const;
    const third = rowItem({ leg: 'participant', languages: { source: 'ja', target: 'en' }, row: row({ language: 'de' }) });
    const { container, rerender } = render(<ConversationList {...props({ ears: centred, items: [third], replayLegs: new Set(['participant']) })} />);
    expect(container.querySelector('.ear-tag--muted')).not.toBeNull();
    expect(container.querySelector('.row-play-btn')).toBeNull();
    const codeSwitched = rowItem({ leg: 'participant', languages: { source: 'ja', target: 'en' }, row: row({ language: 'ja' }) });
    rerender(<ConversationList {...props({ ears: centred, items: [codeSwitched], replayLegs: new Set(['participant']) })} />);
    expect(container.querySelector('.ear-tag')).toBeNull();
    expect(container.querySelector('.row-play-btn')).toBeNull();
    const normal = rowItem({ leg: 'participant', languages: { source: 'ja', target: 'en' }, row: row({ language: 'en' }) });
    rerender(<ConversationList {...props({ ears: centred, items: [normal], replayLegs: new Set(['participant']) })} />);
    expect(container.querySelector('.ear-tag')).toBeNull();
    expect(container.querySelector('.row-play-btn')).not.toBeNull();
  });

  it('shares one source of truth with the footer legend: the participant leg is my ear', () => {
    for (const meLeft of [true, false]) {
      const view: FaceToFaceView = { offered: true, active: true, me: 'ja', other: 'en', ears: meLeft ? { speaker: 'right', participant: 'left' } : { speaker: 'left', participant: 'right' }, speaks: { speaker: true, participant: true }, outletDevices: { other: null, them: null } };
      const legend = earsLegend(view)!;
      const myEar = legend.find((e) => e.who === 'me')!.ear;
      const item = rowItem({ leg: 'participant', languages: { source: 'en', target: 'ja' } });
      const { container } = render(<ConversationList {...props({ ears: voicedEars(view), items: [item], replayLegs: new Set() })} />);
      const tag = container.querySelector('.ear-tag');
      expect(tag?.classList.contains(`ear-tag--${myEar}`)).toBe(true);
      expect(myEar).toBe(meLeft ? 'left' : 'right');
    }
  });
});

// A user-coloured surface carries the tone of its own background (spec
// 2026-10-22 §3): the attribute is the owner's to pass, never read from a store
// here, because the subtitle view mounts this same list in its own colours.
describe('ConversationList — tone', () => {
  it('carries the tone it is given on .conversation-display', () => {
    const { container } = render(<ConversationList {...props({ tone: 'light' })} />);
    expect(container.querySelector('.conversation-display')?.getAttribute('data-tone')).toBe('light');
  });

  it('carries no tone when none is given, so an enclosing surface decides', () => {
    const { container } = render(<ConversationList {...props()} />);
    expect(container.querySelector('.conversation-display')?.hasAttribute('data-tone')).toBe(false);
  });
});

describe('ConversationList — open to closed motion', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('leaves an open translation row as it is, then morphs only the changed suffix once it closes', () => {
    vi.useFakeTimers();
    const draftText = 'Trước tiên, tôi sẽ chia sẻ về lịch trình.';
    const finalText = 'Trước tiên, chúng tôi sẽ chia sẻ về lịch trình Gevanni.';
    const draft = rowItem({ row: row({ text: draftText, end: draftText.length, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft] })} />);

    // An open segment is what the reader is reading: never dimmed or pulsing.
    expect(container.querySelector('.is-draft')).toBeNull();
    expect(container.querySelector('.row-body.is-settled')).toBeNull();
    expect(container.querySelector('.row-text__morph')).toBeNull();

    const finalized = rowItem({ row: row({ text: finalText, end: finalText.length, final: true }) });
    rerender(<ConversationList {...props({ items: [finalized] })} />);

    expect(container.querySelector('.row-body.is-settled')).not.toBeNull();
    expect(container.querySelector('.row-text.tr')?.textContent).toBe(finalText);
    expect(container.querySelector('.row-text__morph')?.textContent).toBe('chúng tôi sẽ chia sẻ về lịch trình Gevanni.');

    // Once the settle is over the row renders as it always does, and replaying afterwards never re-triggers the morph.
    act(() => { vi.advanceTimersByTime(DRAFT_SETTLE_MS); });
    expect(container.querySelector('.row-body.is-settled')).toBeNull();
    expect(container.querySelector('.row-text__morph')).toBeNull();
    expect(container.querySelector('.row-text.tr')?.textContent).toBe(finalText);

    rerender(<ConversationList {...props({ items: [finalized], lit: new Map([['s:speaker:2', 10]]) })} />);
    expect(container.querySelector('.karaoke-played')).not.toBeNull();
    rerender(<ConversationList {...props({ items: [finalized], lit: new Map() })} />);
    expect(container.querySelector('.row-body.is-settled')).toBeNull();
    expect(container.querySelector('.row-text__morph')).toBeNull();
  });

  it('tracks layout-only draft height growth via ResizeObserver so the anti-shrink floor holds on finalize', () => {
    vi.useFakeTimers();
    const observers = new Map<Element, { cb: () => void; disconnect: ReturnType<typeof vi.fn> }>();
    vi.stubGlobal('ResizeObserver', class {
      private cb: () => void;
      private disconnectSpy = vi.fn();
      constructor(cb: () => void) { this.cb = cb; }
      observe(el: Element) { observers.set(el, { cb: this.cb, disconnect: this.disconnectSpy }); }
      disconnect() { this.disconnectSpy(); }
    });

    const draftText = 'A draft line that wraps when the window narrows.';
    const finalText = 'Short final.';
    const draft = rowItem({ row: row({ text: draftText, end: draftText.length, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft] })} />);

    const textEl = container.querySelector('.row-text') as HTMLElement;
    const textObserver = observers.get(textEl);
    expect(textObserver).toBeDefined();
    let height = 24;
    Object.defineProperty(textEl, 'offsetHeight', { configurable: true, get: () => height });

    // Window narrows mid-draft without text changing: ResizeObserver updates the draft height floor.
    height = 72;
    textObserver!.cb();

    // Finalizing into a shorter line disconnects the observer and holds the 72px floor before releasing.
    height = 24;
    const finalized = rowItem({ row: row({ text: finalText, end: finalText.length, final: true }) });
    rerender(<ConversationList {...props({ items: [finalized] })} />);
    expect(textObserver!.disconnect).toHaveBeenCalledTimes(1);
    expect(textEl.style.minHeight).toBe('72px');

    act(() => { vi.advanceTimersByTime(360); });
    expect(textEl.style.minHeight).toBe('0px');
    act(() => { vi.advanceTimersByTime(220); });
    expect(textEl.style.minHeight).toBe('');
  });

  it('holds the height the draft had just before closing, not the tallest it ever reached', () => {
    vi.useFakeTimers();
    const observers = new Map<Element, { cb: () => void }>();
    vi.stubGlobal('ResizeObserver', class {
      private cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe(el: Element) { observers.set(el, { cb: this.cb }); }
      disconnect() {}
    });
    const draft = rowItem({ row: row({ text: 'A draft line that wraps when narrow.', end: 38, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft] })} />);
    const textEl = container.querySelector('.row-text') as HTMLElement;
    let height = 24;
    Object.defineProperty(textEl, 'offsetHeight', { configurable: true, get: () => height });

    // The window narrows (3 lines), then widens again (2 lines) while the draft is still open.
    height = 72;
    observers.get(textEl)!.cb();
    height = 48;
    observers.get(textEl)!.cb();

    // On finalize the floor is the last draft height (48), not the peak (72).
    height = 24;
    const finalized = rowItem({ row: row({ text: 'Short final.', end: 12, final: true }) });
    rerender(<ConversationList {...props({ items: [finalized] })} />);
    expect(textEl.style.minHeight).toBe('48px');
  });

  it('keeps holding the height when the text changes again during the hold', () => {
    vi.useFakeTimers();
    const observers = new Map<Element, { cb: () => void }>();
    vi.stubGlobal('ResizeObserver', class {
      private cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe(el: Element) { observers.set(el, { cb: this.cb }); }
      disconnect() {}
    });
    const draft = rowItem({ row: row({ text: 'A draft line that wraps when narrow.', end: 38, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft] })} />);
    const textEl = container.querySelector('.row-text') as HTMLElement;
    let height = 24;
    Object.defineProperty(textEl, 'offsetHeight', { configurable: true, get: () => height });
    height = 72;
    observers.get(textEl)!.cb();

    height = 24;
    const finalized = rowItem({ row: row({ text: 'Short final.', end: 12, final: true }) });
    rerender(<ConversationList {...props({ items: [finalized] })} />);
    expect(textEl.style.minHeight).toBe('72px');

    // A later text update arrives inside the 360 ms hold: the row must not collapse early.
    const updated = rowItem({ row: row({ text: 'Short final, updated.', end: 21, final: true }) });
    rerender(<ConversationList {...props({ items: [updated] })} />);
    expect(textEl.style.minHeight).toBe('72px');

    act(() => { vi.advanceTimersByTime(360); });
    expect(textEl.style.minHeight).toBe('0px');
    act(() => { vi.advanceTimersByTime(220); });
    expect(textEl.style.minHeight).toBe('');
  });

  it('skips the height hold entirely under prefers-reduced-motion', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)', media: query,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
    }));
    const observers = new Map<Element, { cb: () => void }>();
    vi.stubGlobal('ResizeObserver', class {
      private cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe(el: Element) { observers.set(el, { cb: this.cb }); }
      disconnect() {}
    });
    const draft = rowItem({ row: row({ text: 'A draft line that wraps when narrow.', end: 38, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft] })} />);
    const textEl = container.querySelector('.row-text') as HTMLElement;
    let height = 24;
    Object.defineProperty(textEl, 'offsetHeight', { configurable: true, get: () => height });
    height = 72;
    observers.get(textEl)!.cb();

    height = 24;
    const finalized = rowItem({ row: row({ text: 'Short final.', end: 12, final: true }) });
    rerender(<ConversationList {...props({ items: [finalized] })} />);
    expect(textEl.style.minHeight).toBe('');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(textEl.style.minHeight).toBe('');
  });

  it('keeps the settle glow when the final text changes again, and only stops the morph', () => {
    vi.useFakeTimers();
    const draft = rowItem({ row: row({ text: 'Draft line with words.', end: 22, final: false }) });
    const finalized = rowItem({ row: row({ text: 'Draft line with more words.', end: 27, final: true }) });
    const later = rowItem({ row: row({ text: 'Draft line with more words, again.', end: 34, final: true }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft], newItemHighlightEnabled: true })} />);
    rerender(<ConversationList {...props({ items: [finalized], newItemHighlightEnabled: true })} />);
    expect(container.querySelector('.row-body.is-settled')).not.toBeNull();
    expect(container.querySelector('.row-text__morph')?.textContent).toBe('more words.');

    rerender(<ConversationList {...props({ items: [later], newItemHighlightEnabled: true })} />);
    expect(container.querySelector('.row-body.is-settled')).not.toBeNull();
    expect(container.querySelector('.row-text__morph')).toBeNull();

    act(() => { vi.advanceTimersByTime(DRAFT_SETTLE_MS); });
    expect(container.querySelector('.row-body.is-settled')).toBeNull();
  });

  it('does not restart the settle glow or text morph after playback starts and ends during the settle', () => {
    vi.useFakeTimers();
    const draft = rowItem({ row: row({ text: 'Draft line with words.', end: 22, final: false }) });
    const finalized = rowItem({ row: row({ text: 'Draft line with more words.', end: 27, final: true }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft], newItemHighlightEnabled: true })} />);
    rerender(<ConversationList {...props({ items: [finalized], newItemHighlightEnabled: true })} />);
    expect(container.querySelector('.row-body.is-settled')).not.toBeNull();

    // Playback reaches the row during the settle: the playing tint takes over and the glow is over.
    rerender(<ConversationList {...props({ items: [finalized], newItemHighlightEnabled: true, lit: new Map([['s:speaker:2', 10]]) })} />);
    expect(container.querySelector('.row-body.playing')).not.toBeNull();
    expect(container.querySelector('.row-body.is-settled')).toBeNull();

    // Playback ends before the settle window does: neither the glow nor the text morph starts again.
    rerender(<ConversationList {...props({ items: [finalized], newItemHighlightEnabled: true })} />);
    expect(container.querySelector('.row-body.is-settled')).toBeNull();
    expect(container.querySelector('.row-text__morph')).toBeNull();
    expect(container.querySelector('.row-text.tr')?.textContent).toBe('Draft line with more words.');
  });

  it('runs no settle glow when the highlight switch is off, but still morphs the changed suffix', () => {
    const draftText = 'Draft line with words.';
    const finalText = 'Draft line with more words.';
    const draft = rowItem({ row: row({ text: draftText, end: draftText.length, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [draft], newItemHighlightEnabled: false })} />);
    const finalized = rowItem({ row: row({ text: finalText, end: finalText.length, final: true }) });
    rerender(<ConversationList {...props({ items: [finalized], newItemHighlightEnabled: false })} />);
    expect(container.querySelector('.row-body.is-settled')).toBeNull();
    expect(container.querySelector('.row-text__morph')?.textContent).toBe('more words.');
  });

  it('never settles a source row', () => {
    const openSource = rowItem({ row: row({ side: 'source', text: 'ジェバニーの', end: 6, final: false }) });
    const { container, rerender } = render(<ConversationList {...props({ items: [openSource] })} />);
    const closedSource = rowItem({ row: row({ side: 'source', text: 'ジェバニーの資料', end: 8, final: true }) });
    rerender(<ConversationList {...props({ items: [closedSource] })} />);
    expect(container.querySelector('.is-settled')).toBeNull();
    expect(container.querySelector('.row-text__morph')).toBeNull();
  });
});
