import { describe, expect, it } from 'vitest';
import type { AdapterEvents } from '../../lib/contract/adapter';
import { trackedClock } from '../../lib/contract/testing/trackedClock';
import { FINAL_STALL_MS, TranscriptSegments, dropOverlap, joinText, type RefCounter } from './segments';

function last<T>(a: T[]): T { return a[a.length - 1]; }

type Ev = { kind: 'open' | 'text' | 'close'; ref: number; text?: string; language?: string; heard?: unknown; side?: string };

function setup(o: { detected?: boolean; refs?: RefCounter } = {}) {
  const events: Ev[] = [];
  const reports: Array<[string, Record<string, unknown>]> = [];
  const sink: Pick<AdapterEvents, 'segmentOpened' | 'segmentText' | 'segmentClosed'> = {
    segmentOpened: (e) => { events.push({ kind: 'open', ref: e.ref, side: e.side }); },
    segmentText: (e) => { events.push({ kind: 'text', ref: e.ref, text: e.text, language: e.language, heard: e.heard }); },
    segmentClosed: (e) => { events.push({ kind: 'close', ref: e.ref }); },
  };
  const { clock, timers } = trackedClock();
  const refs = o.refs ?? { next: 0 };
  const seg = new TranscriptSegments({ sink, refs, clock, detected: o.detected ?? false, report: (type, payload) => { reports.push([type, payload]); } });
  const texts = () => events.filter((e) => e.kind === 'text').map((e) => e.text);
  /** What each segment closed with: its last text before its close. */
  const closed = () => events.filter((e) => e.kind === 'close').map((c) => events.slice(0, events.indexOf(c)).filter((e) => e.kind === 'text' && e.ref === c.ref).map((e) => e.text).pop());
  const opened = () => events.filter((e) => e.kind === 'open').length;
  return { seg, events, clock, timers, texts, refs, reports, closed, opened };
}

/** A segment shows `shown` in one stretch, then its final comes. */
function finalAfter(shown: string, final: string) {
  const s = setup();
  s.seg.interim(shown);
  s.seg.final(final);
  return s;
}

/** The stall closes `shown`. */
function stalled(shown: string) {
  const s = setup();
  s.seg.interim(shown);
  s.seg.activityEnded();
  s.clock.advance(FINAL_STALL_MS);
  expect(s.seg.open).toBe(false);
  return s;
}

describe('joinText', () => {
  it('joins with one space or none around CJK', () => {
    expect(joinText('你好。', '我们')).toBe('你好。我们');
    expect(joinText('Hello.', 'World')).toBe('Hello. World');
    expect(joinText('', 'x')).toBe('x');
    expect(joinText('x', '')).toBe('x');
    expect(joinText('abc', '日本')).toBe('abc日本');
  });
});

describe('dropOverlap', () => {
  it('removes a repeated run', () => {
    expect(dropOverlap('Sure. The desktop build still needs signing.', 'signing. How long')).toBe('How long');
    expect(dropOverlap('我们明天发布。', '发布。还有')).toBe('还有');
    expect(dropOverlap('我们明天发布。', '发布还有')).toBe('还有');
    expect(dropOverlap('Sure. The desktop build still needs signing.', 'signing.')).toBe('');
  });
  it('removes nothing when nothing matches', () => {
    expect(dropOverlap('Ask not.', 'Ask what')).toBe('Ask what');
    expect(dropOverlap('Hello.', 'World')).toBe('World');
  });
  it('matches words after a one-word stretch: no spaces is not an unspaced script', () => {
    expect(dropOverlap('Go.', 'Good morning.')).toBe('Good morning.');
    expect(dropOverlap('Go.', 'Go. Good morning.')).toBe('Good morning.');
  });
  it('matches characters where the shown text ends in an unspaced script, whatever spaces it has before', () => {
    expect(dropOverlap('สวัสดีครับ วันนี้เรา', 'วันนี้เราจะคุย')).toBe('จะคุย');
    expect(dropOverlap('今日はいい天気', '天気ですね')).toBe('ですね');
    expect(dropOverlap('今日は いい天気', '天気ですね')).toBe('ですね');
  });
  it('a character of no script of its own (ー, a digit) at the end takes the script before it', () => {
    expect(dropOverlap('サーバー', 'サーバーの設定')).toBe('の設定');
    expect(dropOverlap('Room 3', '3 is ready')).toBe('is ready');
  });
  it('compares Thai characters with their marks: a repeat that lacks a mark is no repeat, and no mark is left at the start', () => {
    expect(dropOverlap('ฉันจะไปที่', 'ไปที่ตลาด')).toBe('ตลาด');
    expect(dropOverlap('ฉันจะไปที', 'ไปที่ตลาด')).toBe('ไปที่ตลาด');
  });
  it('after an unspaced script, a repeated word (a number) counts on its own, as a word does after a spaced one', () => {
    expect(dropOverlap('第12', '12号')).toBe('号');
    expect(dropOverlap('東京2025', '2025年に')).toBe('年に');
    expect(dropOverlap('今日は天気', '気がいい')).toBe('気がいい');
  });
  it('a word ends where the script changes, so a word met inside mixed-script text is matched', () => {
    expect(dropOverlap('用API', 'API接口')).toBe('接口');
    expect(dropOverlap('We use the API', 'API接口')).toBe('接口');
    expect(dropOverlap('设置 Gemini Live', 'Gemini Live的模型')).toBe('的模型');
    expect(dropOverlap('Go.', 'Good morning.')).toBe('Good morning.');
  });
});

describe('TranscriptSegments', () => {
  it('trims, ignores empty interims and does not resend identical text', () => {
    const { seg, texts, events } = setup();
    seg.interim('   ');
    expect(events).toEqual([]);
    seg.interim(' Hi ');
    seg.interim('Hi');
    expect(texts()).toEqual(['Hi']);
    expect(events[0]).toMatchObject({ kind: 'open', ref: 0, side: 'source' });
  });

  it('carries text across stretches of speech', () => {
    const { seg, texts, events } = setup();
    seg.interim('Sure. The desktop');
    seg.interim('Sure. The desktop build needs signing.');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim(' signing. How long');
    seg.interim(' signing. How long will it take?');
    expect(texts()).toEqual([
      'Sure. The desktop',
      'Sure. The desktop build needs signing.',
      'Sure. The desktop build needs signing. How long',
      'Sure. The desktop build needs signing. How long will it take?',
    ]);
    seg.final('Sure, the desktop build needs signing. How long will it take?');
    expect(last(texts())).toBe('Sure, the desktop build needs signing. How long will it take?');
    expect(last(events)).toMatchObject({ kind: 'close', ref: 0 });
    expect(events.filter((e) => e.kind === 'open')).toHaveLength(1);
  });

  it('closes a segment whose final never comes, then ignores the late final', () => {
    const { seg, events, clock, timers } = setup();
    seg.interim('Ask what you can do.');
    seg.activityEnded();
    clock.advance(FINAL_STALL_MS - 1);
    expect(seg.open).toBe(true);
    clock.advance(1);
    expect(seg.open).toBe(false);
    expect(last(events)).toMatchObject({ kind: 'close', ref: 0 });
    expect(timers()).toBe(0);
    const n = events.length;
    seg.final('Ask what you can do.');
    expect(events).toHaveLength(n);
    seg.final('Next.');
    expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'Next.' }, { kind: 'close', ref: 1 }]);
  });

  it('cuts the stalled prefix from the next final', () => {
    const { seg, events, texts, clock } = setup();
    seg.interim('Ask what you can do.');
    seg.activityEnded();
    clock.advance(FINAL_STALL_MS);
    seg.interim('Thanks.');
    seg.final('Ask what you can do, thanks.');
    expect(texts()).toEqual(['Ask what you can do.', 'Thanks.', 'thanks.']);
    expect(events.filter((e) => e.kind === 'open')).toHaveLength(2);
    expect(last(events)).toMatchObject({ kind: 'close', ref: 1 });
  });

  it('a late final for a stalled stretch leaves the next stretch alone', () => {
    const { seg, events, texts, clock, timers } = setup();
    seg.interim('Ask what you can do.');
    seg.activityEnded();
    clock.advance(FINAL_STALL_MS);
    seg.activityStarted();
    seg.interim('Thanks.');
    seg.activityEnded();
    const n = events.length;
    seg.final('Ask what you can do.');
    expect(events).toHaveLength(n);
    expect(seg.open).toBe(true);
    expect(timers()).toBe(1);
    clock.advance(FINAL_STALL_MS);
    expect(seg.open).toBe(false);
    expect(last(events)).toMatchObject({ kind: 'close', ref: 1 });
    expect(last(texts())).toBe('Thanks.');
  });

  it('a one-word stretch is matched word by word: the next stretch beginning with a longer word keeps it whole', () => {
    const { seg, texts } = setup();
    seg.interim('Go.');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim('Good morning.');
    expect(last(texts())).toBe('Go. Good morning.');
  });

  it('a one-word interim repeating the end of the shown text adds nothing', () => {
    const { seg, texts } = setup();
    seg.interim('Sure. The desktop build still needs signing.');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim('signing.');
    expect(texts()).toEqual(['Sure. The desktop build still needs signing.']);
  });

  it('forgets the stalled text at the next final even when it does not match', () => {
    const { seg, texts, clock } = setup();
    seg.interim('One.');
    seg.activityEnded();
    clock.advance(FINAL_STALL_MS);
    seg.final('Other.');
    seg.final('One. again');
    expect(texts()).toEqual(['One.', 'Other.', 'One. again']);
  });

  it('activityStarted cancels the stall timer; an interim after the speech ended restarts it', () => {
    const { seg, clock, timers } = setup();
    seg.interim('A b');
    seg.activityEnded();
    expect(timers()).toBe(1);
    seg.activityStarted();
    expect(timers()).toBe(0);
    seg.activityEnded();
    clock.advance(1_000);
    seg.interim('A b c');
    expect(timers()).toBe(1);
    clock.advance(FINAL_STALL_MS - 1);
    expect(seg.open).toBe(true);
    clock.advance(1);
    expect(seg.open).toBe(false);
  });

  it('an interim revising a stretch after its speech ended restarts the stall: with no final the row closes FINAL_STALL_MS after it', () => {
    const { seg, clock, timers, closed, reports } = setup();
    seg.interim('Ask what you can');
    seg.activityEnded();
    clock.advance(2_000);
    seg.interim('Ask what you can do.');
    expect(timers()).toBe(1);
    clock.advance(FINAL_STALL_MS - 1);
    expect(seg.open).toBe(true);
    clock.advance(1);
    expect(seg.open).toBe(false);
    expect(closed()).toEqual(['Ask what you can do.']);
    expect(reports).toEqual([['segment.stalled', { ref: 0 }]]);
    expect(timers()).toBe(0);
  });

  it('an interim after the speech began again cancels the stall: no close without a final', () => {
    const { seg, clock, timers } = setup();
    seg.interim('Ask what');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim('you can do');
    expect(timers()).toBe(0);
    clock.advance(FINAL_STALL_MS * 2);
    expect(seg.open).toBe(true);
  });

  it('reports the language only when detected and known', () => {
    const a = setup({ detected: true });
    a.seg.interim('Bonjour');
    a.seg.final('Bonjour.', 'fr');
    expect(a.events.find((e) => e.text === 'Bonjour.')?.language).toBe('fr');
    const b = setup({ detected: false });
    b.seg.final('Bonjour.', 'fr');
    expect(b.events.find((e) => e.kind === 'text')?.language).toBeUndefined();
    const c = setup({ detected: true });
    c.seg.final('Bonjour.', 'xx-unknown');
    expect(c.events.find((e) => e.kind === 'text')?.language).toBeUndefined();
  });

  it('takes a segment back and drops later input until the final', () => {
    const { seg, events, timers } = setup();
    seg.interim('Hel');
    seg.takeBack();
    expect(events.slice(-2)).toMatchObject([{ kind: 'text', ref: 0, text: '', heard: { pieces: [], stableLen: 0 } }, { kind: 'close', ref: 0 }]);
    const n = events.length;
    seg.interim('Hello');
    seg.final('Hello');
    expect(events).toHaveLength(n);
    expect(timers()).toBe(0);
    seg.final('Again');
    expect(events.slice(n).map((e) => e.kind)).toEqual(['open', 'text', 'close']);
    expect(events[events.length - 2]).toMatchObject({ text: 'Again' });
  });

  it('stops dropping at the next speech: a re-press shows at once', () => {
    const { seg, events, timers } = setup();
    seg.interim('Hel');
    seg.takeBack();
    expect(timers()).toBe(0);
    seg.pressBegan();
    expect(timers()).toBe(1);
    const n = events.length;
    seg.activityStarted();
    expect(timers()).toBe(0);
    seg.interim('Again');
    expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'Again' }]);
    seg.stop();
    expect(timers()).toBe(0);
  });

  it("keeps dropping until the final, however late it comes: a cancelled press's words never open a row of their own", () => {
    const { seg, events, clock, timers, reports } = setup();
    seg.interim('Hel');
    seg.takeBack();
    const n = events.length;
    clock.advance(FINAL_STALL_MS * 4);
    seg.interim('Hello');
    seg.final('Hello.');
    expect(events).toHaveLength(n);
    expect(reports).toEqual([['segment.cancelled_final', {}]]);
    expect(timers()).toBe(0);
    seg.final('Again');
    expect(events.slice(n).map((e) => e.kind)).toEqual(['open', 'text', 'close']);
  });

  it('stops dropping FINAL_STALL_MS after the next press began when neither a final nor its speech comes', () => {
    const { seg, events, clock, timers } = setup();
    seg.interim('Hel');
    seg.takeBack();
    clock.advance(FINAL_STALL_MS * 4);
    seg.pressBegan();
    const n = events.length;
    clock.advance(FINAL_STALL_MS - 1);
    seg.interim('Nex');
    expect(events).toHaveLength(n);
    clock.advance(1);
    seg.interim('Next');
    expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'Next' }]);
    seg.stop();
    expect(timers()).toBe(0);
  });

  it("a take-back's timer ends with abandon and with stop", () => {
    const a = setup();
    a.seg.takeBack();
    a.seg.pressBegan();
    expect(a.timers()).toBe(1);
    a.seg.abandon();
    expect(a.timers()).toBe(0);
    a.seg.interim('Next');
    expect(a.texts()).toEqual(['Next']);
    const b = setup();
    b.seg.takeBack();
    b.seg.pressBegan();
    b.seg.stop();
    expect(b.timers()).toBe(0);
  });

  describe("a press taken back before the server says its speech began: nothing shown is its, and its words are dropped from that START", () => {
    /** Press 1 began, the server said so, and its interim showed "Hello"; it was released, and press 2 began and was cancelled before its START came. */
    function cancelledBeforeItsStart() {
      const s = setup();
      s.seg.pressBegan();
      s.seg.activityStarted();
      s.seg.interim('Hello');
      s.seg.pressBegan();
      s.seg.takeBack();
      return s;
    }

    it("the earlier row is left as it is; its final closes it, and the cancelled press's start, words and final show nothing", () => {
      const { seg, events, texts, closed, clock, timers } = cancelledBeforeItsStart();
      expect(texts()).toEqual(['Hello']);
      expect(seg.open).toBe(true);
      seg.final('Hello.');
      seg.activityEnded();
      const n = events.length;
      seg.activityStarted();
      seg.interim('uh');
      seg.final('Uh.');
      seg.activityEnded();
      expect(events).toHaveLength(n);
      expect(closed()).toEqual(['Hello.']);
      clock.advance(FINAL_STALL_MS);
      expect(timers()).toBe(0);
    });

    it("with the earlier press's final never coming: the drop leaves its row as it is, and the stall closes it", () => {
      const { seg, clock, closed, reports } = cancelledBeforeItsStart();
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('uh');
      seg.final('Uh.');
      seg.activityEnded();
      expect(seg.open).toBe(true);
      clock.advance(FINAL_STALL_MS);
      expect(seg.open).toBe(false);
      expect(closed()).toEqual(['Hello']);
      expect(reports).toEqual([
        ['segment.cancelled_final', {}],
        ['segment.stalled', { ref: 0 }],
      ]);
    });

    it("the cancelled press's own START does not end its drop; the next press's does", () => {
      const { seg, texts, closed } = cancelledBeforeItsStart();
      seg.final('Hello.');
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('uh');
      seg.pressBegan();
      seg.activityStarted();
      seg.interim('Next');
      expect(closed()).toEqual(['Hello.']);
      expect(last(texts())).toBe('Next');
    });

    it("a START still owed at the next press never came: it is forgotten, and the next START is that press's, its words taken back at a cancel", () => {
      const { seg, events } = setup();
      seg.pressBegan();
      seg.pressBegan();
      seg.activityStarted();
      seg.interim('uh');
      seg.takeBack();
      expect(events.slice(-2)).toMatchObject([{ kind: 'text', ref: 0, text: '', heard: { pieces: [], stableLen: 0 } }, { kind: 'close', ref: 0 }]);
      const n = events.length;
      seg.final('Uh.');
      expect(events).toHaveLength(n);
    });

    it(`a START that never comes stops waiting for it ${FINAL_STALL_MS} ms after the cancel`, () => {
      const { seg, clock, texts, timers } = cancelledBeforeItsStart();
      seg.final('Hello.');
      expect(timers()).toBe(1);
      clock.advance(FINAL_STALL_MS);
      expect(timers()).toBe(0);
      seg.activityStarted();
      seg.interim('Late');
      expect(last(texts())).toBe('Late');
    });

    it('a START that has not come by the next press stops waiting for it there', () => {
      const { seg, texts, timers } = cancelledBeforeItsStart();
      seg.final('Hello.');
      seg.pressBegan();
      expect(timers()).toBe(0);
      seg.activityStarted();
      seg.interim('Next');
      expect(last(texts())).toBe('Next');
    });

    it('abandon and stop end the wait', () => {
      const a = cancelledBeforeItsStart();
      a.seg.abandon();
      expect(a.timers()).toBe(0);
      const b = cancelledBeforeItsStart();
      b.seg.stop();
      expect(b.timers()).toBe(0);
    });
  });

  describe("a press taken back after its START: its words are what followed that START", () => {
    it('with only its words in the open segment, the segment is taken back whole, though its speech had ended', () => {
      const { seg, events } = setup();
      seg.pressBegan();
      seg.activityStarted();
      seg.interim('Hello');
      seg.activityEnded();
      seg.takeBack();
      expect(events.slice(-2)).toMatchObject([{ kind: 'text', ref: 0, text: '', heard: { pieces: [], stableLen: 0 } }, { kind: 'close', ref: 0 }]);
    });

    describe("with an earlier press's text before them in the open segment, its final missing: that will not come once the server said this press's speech began", () => {
      /** Press 1 said "Hello" and its speech ended; press 2 began, the server said so, its interims showing `said` if given, and it was cancelled. */
      function cancelledAfterHello(said?: string) {
        const s = setup();
        s.seg.pressBegan();
        s.seg.activityStarted();
        s.seg.interim('Hello');
        s.seg.activityEnded();
        s.seg.pressBegan();
        s.seg.activityStarted();
        if (said) s.seg.interim(said);
        s.seg.takeBack();
        return s;
      }

      it("the cancelled press's words go and the earlier row closes at the cancel as it was, reported as a stall; the late final is dropped", () => {
        const { seg, events, texts, closed, clock, timers, reports } = cancelledAfterHello('uh');
        expect(texts()).toEqual(['Hello', 'Hello uh', 'Hello']);
        expect(closed()).toEqual(['Hello']);
        expect(seg.open).toBe(false);
        expect(reports).toEqual([['segment.stalled', { ref: 0 }]]);
        const n = events.length;
        clock.advance(300);
        seg.final('Uh.');
        seg.activityEnded();
        expect(events).toHaveLength(n);
        clock.advance(FINAL_STALL_MS);
        expect(events).toHaveLength(n);
        expect(timers()).toBe(0);
      });

      it("with the cancelled press's interims not come, the earlier row closes as it stands", () => {
        const { seg, events, texts, closed, reports } = cancelledAfterHello();
        expect(texts()).toEqual(['Hello']);
        expect(closed()).toEqual(['Hello']);
        expect(reports).toEqual([['segment.stalled', { ref: 0 }]]);
        expect(events.some((e) => e.heard)).toBe(false);
        const n = events.length;
        seg.interim('uh huh');
        seg.final('Uh huh.');
        expect(events).toHaveLength(n);
      });

      it('two earlier stretches close as they stand, together', () => {
        const { seg, events, closed } = setup();
        seg.interim('We publish on Wednesday.');
        seg.activityEnded();
        seg.activityStarted();
        seg.interim('Agreed, I will update the notes.');
        seg.activityEnded();
        seg.pressBegan();
        seg.activityStarted();
        seg.interim('uh');
        seg.takeBack();
        expect(closed()).toEqual(['We publish on Wednesday. Agreed, I will update the notes.']);
        const n = events.length;
        seg.final('Uh.');
        expect(events).toHaveLength(n);
      });

      it("a first interim saying the earlier press's text again: only what follows that repeat is the cancelled press's", () => {
        const { seg, events, texts, closed } = setup();
        seg.pressBegan();
        seg.activityStarted();
        seg.interim('Hello there.');
        seg.activityEnded();
        seg.pressBegan();
        seg.activityStarted();
        seg.interim('Hello there. Good');
        seg.takeBack();
        expect(texts()).toEqual(['Hello there.', 'Hello there. Good', 'Hello there.']);
        expect(closed()).toEqual(['Hello there.']);
        expect(seg.open).toBe(false);
        const n = events.length;
        seg.final('Hello there. Good.');
        expect(events).toHaveLength(n);
      });

      it("a later interim saying the earlier press's text again keeps the press's own start after the repeat", () => {
        const { seg, texts, closed } = setup();
        seg.pressBegan();
        seg.activityStarted();
        seg.interim('We publish on Wednesday.');
        seg.activityEnded();
        seg.pressBegan();
        seg.activityStarted();
        seg.interim('Uh');
        seg.interim('We publish on Wednesday. Uh, wait');
        seg.takeBack();
        expect(last(texts())).toBe('We publish on Wednesday.');
        expect(closed()).toEqual(['We publish on Wednesday.']);
      });

      it("the press's start after the repeat holds through its later interims, and through a stretch after them", () => {
        const a = setup();
        a.seg.pressBegan();
        a.seg.activityStarted();
        a.seg.interim('Hello there.');
        a.seg.activityEnded();
        a.seg.pressBegan();
        a.seg.activityStarted();
        a.seg.interim('Hello there. Good');
        a.seg.interim('Hello there. Good mor');
        a.seg.interim('Hello there. Good morning');
        a.seg.takeBack();
        expect(a.closed()).toEqual(['Hello there.']);

        const b = setup();
        b.seg.pressBegan();
        b.seg.activityStarted();
        b.seg.interim('Hello there.');
        b.seg.activityEnded();
        b.seg.pressBegan();
        b.seg.activityStarted();
        b.seg.interim('Hello there. Good');
        b.seg.activityEnded();
        b.seg.interim('morning all');
        b.seg.takeBack();
        expect(b.closed()).toEqual(['Hello there.']);
      });

      describe("the repeat revised in a later interim, too loosely to line up: the earlier press's part keeps its word count", () => {
        /** Press 1 showed "Hello there."; press 2's first interim said it again with "Good", then `revised`, then press 2 was cancelled. */
        function revised(revisedTo: string) {
          const s = setup();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('Hello there.');
          s.seg.activityEnded();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('Hello there. Good');
          s.seg.interim(revisedTo);
          s.seg.takeBack();
          return s;
        }

        it('a word of the repeat revised', () => {
          expect(revised('Hello their. Good morning').closed()).toEqual(['Hello their.']);
          expect(revised('Hi there. Good morning').closed()).toEqual(['Hi there.']);
          expect(revised('Oh hello their. Good morning').closed()).toEqual(['Oh hello their.']);
        });

        it('words of its own inserted in the repeat', () => {
          const s = setup();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('Alpha beta gamma delta.');
          s.seg.activityEnded();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('Alpha beta gamma delta. Good');
          s.seg.interim('Oh alpha um uh beta gamma delta');
          s.seg.takeBack();
          expect(s.closed()).toEqual(['Oh alpha um uh beta gamma delta']);
          const t = setup();
          t.seg.pressBegan();
          t.seg.activityStarted();
          t.seg.interim('Alpha beta gamma delta.');
          t.seg.activityEnded();
          t.seg.pressBegan();
          t.seg.activityStarted();
          t.seg.interim('Alpha beta gamma delta. Good');
          t.seg.interim('Oh alpha um uh beta gamma deltas. Good morning');
          t.seg.takeBack();
          expect(t.closed()).toEqual(['Oh alpha um uh beta gamma deltas.']);
        });

        /** Press 1 showed `first`; press 2 said it again with "Uh", then `revisedTo`, then press 2 was cancelled: the rows closed. */
        function after(first: string, revisedTo: string) {
          const s = setup();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim(first);
          s.seg.activityEnded();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim(`${first} Uh`);
          s.seg.interim(revisedTo);
          s.seg.takeBack();
          return s.closed();
        }

        it('a gap of more than a filler or two, or one holding a sentence end, ends the repeat: what follows is the press\'s', () => {
          expect(after('see you at five', 'see you at fives oh wait not five')).toEqual(['see you at fives']);
          expect(after('See you at five.', 'See you then. Meet at five')).toEqual(['See you then.']);
        });

        it('the repeat ends where such a gap begins: the earlier words not lined up are not counted into it', () => {
          expect(
            after('alpha beta gamma delta epsilon zeta', 'oh alpha um uh beta er gamma please stop right now delta epsilon zeta'),
          ).toEqual(['oh alpha um uh beta er gamma']);
        });

        it('the line-up over the first tokens decides when it can: a later word met again, or a sentence end added inside the repeat, does not move it', () => {
          expect(after('see you at five', 'see you at the office five thirty')[0]).not.toContain('office');
          expect(after('see you at five', 'see you at the office at five thirty')[0]).not.toContain('office');
          expect(after('Hello there my dear friends how are you', 'Hello there. Friends how are doing today')).toEqual([
            'Hello there. Friends how are doing',
          ]);
        });

        it('a word of the repeat dropped before its sentence end: the repeat ends there', () => {
          expect(revised('Hello. Good morning').closed()).toEqual(['Hello.']);
        });

        it('a revision saying none of the earlier text: the cancelled press holds the whole row', () => {
          const { closed, events } = revised('Good morning');
          expect(closed()).toEqual(['']);
          expect(last(events.filter((e) => e.kind === 'text'))).toMatchObject({ text: '', heard: { pieces: [], stableLen: 0 } });
        });

        it('a word of the repeat dropped: the boundary follows the last word that lines up, not a count', () => {
          const s = setup();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('We publish on Wednesday.');
          s.seg.activityEnded();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('We publish on Wednesday. Uh');
          s.seg.interim('We push Wednesday Uh wait');
          s.seg.takeBack();
          expect(s.closed()).toEqual(['We push Wednesday']);
        });

        it('a repeat that lines up only later in the interim is no repeat', () => {
          const s = setup();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('We publish on Wednesday.');
          s.seg.activityEnded();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('We publish on Wednesday. Well');
          s.seg.interim('Well then we publish today');
          s.seg.takeBack();
          expect(s.closed()).toEqual(['']);
        });

        it('words of the earlier text met out of order are no repeat', () => {
          const s = setup();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('I think so.');
          s.seg.activityEnded();
          s.seg.pressBegan();
          s.seg.activityStarted();
          s.seg.interim('I think so. Then');
          s.seg.interim('So I said then');
          s.seg.takeBack();
          expect(s.closed()).toEqual(['']);
        });
      });

      it('the next speech ends the drop: a re-press shows in a row of its own', () => {
        const { seg, events, closed, timers } = cancelledAfterHello('uh');
        const n = events.length;
        seg.pressBegan();
        seg.activityStarted();
        seg.interim('Again');
        expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'Again' }]);
        expect(closed()).toEqual(['Hello']);
        expect(timers()).toBe(0);
      });
    });
  });

  it('takes a segment back when the final is empty', () => {
    const { seg, events } = setup();
    seg.interim('Hel');
    seg.final('  ');
    expect(events.slice(-2)).toMatchObject([{ kind: 'text', text: '', heard: { pieces: [], stableLen: 0 } }, { kind: 'close' }]);
    seg.interim('Next');
    expect(last(events)).toMatchObject({ kind: 'text', text: 'Next', ref: 1 });
  });

  it('numbers segments across instances sharing a counter', () => {
    const refs = { next: 0 };
    const a = setup({ refs });
    const b = setup({ refs });
    a.seg.final('One');
    b.seg.final('Two');
    a.seg.final('Three');
    expect([...a.events, ...b.events].filter((e) => e.kind === 'open').map((e) => e.ref).sort()).toEqual([0, 1, 2]);
    expect(refs.next).toBe(3);
  });

  it('abandon closes as it stands, clears the timer and starts fresh', () => {
    const { seg, events, timers } = setup();
    seg.interim('Hello');
    seg.activityEnded();
    seg.abandon();
    expect(events.slice(-2)).toMatchObject([{ kind: 'text', text: 'Hello' }, { kind: 'close', ref: 0 }]);
    expect(timers()).toBe(0);
    const n = events.length;
    seg.interim('Next');
    expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'Next' }]);
  });

  it('stop cancels the timer and emits nothing more', () => {
    const { seg, events, timers, clock } = setup();
    seg.interim('Hello');
    seg.activityEnded();
    seg.stop();
    expect(timers()).toBe(0);
    const n = events.length;
    clock.advance(FINAL_STALL_MS * 2);
    seg.interim('x');
    seg.final('y');
    expect(events).toHaveLength(n);
  });
});

describe('TranscriptSegments: a final against what the segment shows', () => {
  describe('a final that covers the whole shown text replaces it', () => {
    it('the last words the interims had not shown yet', () => {
      const { closed, reports } = finalAfter('Hello wor', 'Hello world.');
      expect(closed()).toEqual(['Hello world.']);
      expect(reports).toEqual([]);
    });

    it('one final for two stretches', () => {
      const { seg, closed, opened } = setup();
      seg.interim('Ask not what your country');
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('country can do for you');
      seg.final('Ask not what your country can do for you.');
      expect(opened()).toBe(1);
      expect(closed()).toEqual(['Ask not what your country can do for you.']);
    });

    it('a word revised inside the covered text', () => {
      expect(finalAfter('It takes about two hours', 'It takes about 2 hours.').closed()).toEqual(['It takes about 2 hours.']);
    });

    it('a final revising its last two words: the final alone', () => {
      expect(finalAfter('we meet in Tokyo time zone', 'We meet in Tokyo, Japan.').closed()).toEqual(['We meet in Tokyo, Japan.']);
    });

    it('a final that matches nothing shown: the final alone', () => {
      expect(finalAfter('Good morning, everyone. Let us start the plan.', 'Completely different words here.').closed()).toEqual(['Completely different words here.']);
    });

    it('words the final leaves out at the start of a single stretch go: a head is kept only as whole earlier stretches', () => {
      expect(finalAfter('Um so ask not what your country', 'Ask not what your country.').closed()).toEqual(['Ask not what your country.']);
    });
  });

  describe('a final that covers only the start of the shown text keeps the rest', () => {
    it('the shown sentences after the final', () => {
      const { closed, opened, reports } = finalAfter(
        'Good morning, everyone. Let\'s start with the release plan for next week. Sure, the desktop build is ready.',
        'Good morning everyone. Let\'s start with the release plan for next week.',
      );
      expect(opened()).toBe(1);
      expect(closed()).toEqual(['Good morning everyone. Let\'s start with the release plan for next week. Sure, the desktop build is ready.']);
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'tail' }]]);
    });

    it('in Japanese, character by character', () => {
      expect(finalAfter('今日はいい天気ですね。散歩に行きましょう。', '今日はいい天気ですね。').closed()).toEqual(['今日はいい天気ですね。散歩に行きましょう。']);
    });

    it('a final revising the word before the sentence end still leaves the sentences after it', () => {
      expect(finalAfter('Let\'s meet next week. Sure, the build is ready.', 'Let\'s meet next weekend.').closed())
        .toEqual(['Let\'s meet next weekend. Sure, the build is ready.']);
    });

    it('a later final that repeats the kept rest is dropped, not shown as a second row', () => {
      const { seg, events, opened, reports } = finalAfter('Good morning, everyone. Sure, the desktop build is ready.', 'Good morning everyone.');
      const n = events.length;
      seg.final('Sure, the desktop build is ready.');
      expect(events).toHaveLength(n);
      expect(opened()).toBe(1);
      expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'dropped' }]);
    });
  });

  describe('a final that covers only the end of the shown text keeps the earlier stretches', () => {
    it('the earlier stretch whose own final went missing', () => {
      const { seg, closed, opened, reports } = setup();
      seg.interim('First sentence here.');
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('Second one.');
      seg.final('Second one.');
      expect(opened()).toBe(1);
      expect(closed()).toEqual(['First sentence here. Second one.']);
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'head' }]]);
    });

    it('the earlier stretches before it and the sentences after it', () => {
      const { seg, closed, reports } = setup();
      seg.interim('First sentence here.');
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('Second one. Then a third bit.');
      seg.final('Second one.');
      expect(closed()).toEqual(['First sentence here. Second one. Then a third bit.']);
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'both' }]]);
    });
  });

  describe('a final for earlier stretches leaves the later ones open, as the next segment', () => {
    /** Two stretches shown, the second still being said; then the first one's final. */
    function lateFirstFinal(o: { secondEnded?: boolean } = {}) {
      const s = setup();
      s.seg.interim('We publish on Wednesday.');
      s.seg.activityEnded();
      s.seg.activityStarted();
      s.seg.interim('Agreed. I will update the notes');
      if (o.secondEnded) s.seg.activityEnded();
      const n = s.events.length;
      s.seg.final('We publish on Wednesday.');
      return { ...s, n };
    }

    it('a final for the first stretch only: the second stays open, and its own final closes it whole', () => {
      const { seg, events, n, closed, reports } = lateFirstFinal();
      expect(events.slice(n)).toEqual([
        { kind: 'text', ref: 0, text: 'We publish on Wednesday.' },
        { kind: 'close', ref: 0 },
        { kind: 'open', ref: 1, side: 'source' },
        { kind: 'text', ref: 1, text: 'Agreed. I will update the notes' },
      ]);
      seg.interim('Agreed. I will update the notes in Japanese.');
      seg.final('Agreed. I will update the notes in Japanese.');
      expect(closed()).toEqual(['We publish on Wednesday.', 'Agreed. I will update the notes in Japanese.']);
      // Not a late final: nothing the first final kept is remembered.
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: null, open: 1 }]]);
    });

    it('when the speech left open has ended and its final never comes, the stall closes it', () => {
      const { seg, clock, timers, closed, reports } = lateFirstFinal({ secondEnded: true });
      expect(seg.open).toBe(true);
      expect(timers()).toBe(1);
      clock.advance(FINAL_STALL_MS);
      expect(seg.open).toBe(false);
      expect(closed()).toEqual(['We publish on Wednesday.', 'Agreed. I will update the notes']);
      expect(reports[reports.length - 1]).toEqual(['segment.stalled', { ref: 1 }]);
      expect(timers()).toBe(0);
    });

    it('the next speech adds to the stretch left open, and a final for that speech keeps it', () => {
      const { seg, timers, texts, closed } = lateFirstFinal({ secondEnded: true });
      seg.activityStarted();
      expect(timers()).toBe(0);
      seg.interim('Thanks.');
      expect(last(texts())).toBe('Agreed. I will update the notes Thanks.');
      seg.final('Thanks.');
      expect(closed()).toEqual(['We publish on Wednesday.', 'Agreed. I will update the notes Thanks.']);
    });

    it("a final for only the first sentence of the first stretch keeps that stretch's rest; the next stretch stays open", () => {
      const { seg, closed, texts, reports } = setup();
      seg.interim('Sure, the desktop build is ready, but the Windows installer still needs signing. How long will the signing take?');
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('About two hours. I can finish it before lunch tomorrow.');
      seg.final('Sure, the desktop build is ready, but the Windows installer still needs signing.');
      expect(closed()).toEqual(['Sure, the desktop build is ready, but the Windows installer still needs signing. How long will the signing take?']);
      expect(seg.open).toBe(true);
      expect(last(texts())).toBe('About two hours. I can finish it before lunch tomorrow.');
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'tail', open: 1 }]]);
      // Its own final holds only its first sentence too: the rest is kept, as for any open segment.
      seg.final('About two hours.');
      expect(closed()).toEqual([
        'Sure, the desktop build is ready, but the Windows installer still needs signing. How long will the signing take?',
        'About two hours. I can finish it before lunch tomorrow.',
      ]);
    });

    /** Two stretches shown, then a final for the first whose own words at the end may say the second again. */
    function revisedEnd(final: string) {
      const s = setup();
      s.seg.interim('we meet in Tokyo');
      s.seg.activityEnded();
      s.seg.activityStarted();
      s.seg.interim('time zone');
      s.seg.final(final);
      return s;
    }

    it('a final ending with two words of its own is for every stretch: one row, nothing left open', () => {
      const { seg, closed, opened, reports } = revisedEnd('We meet in Tokyo, Japan standard.');
      expect(closed()).toEqual(['We meet in Tokyo, Japan standard.']);
      expect(seg.open).toBe(false);
      expect(opened()).toBe(1);
      expect(reports).toEqual([]);
    });

    it('a final ending with one word of its own still leaves the later stretch open', () => {
      const { seg, closed, texts, reports } = revisedEnd('We meet in Tokyo, Japan.');
      expect(closed()).toEqual(['We meet in Tokyo, Japan.']);
      expect(seg.open).toBe(true);
      expect(last(texts())).toBe('time zone');
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: null, open: 1 }]]);
    });

    /** Three stretches shown. */
    function threeStretches() {
      const s = setup();
      s.seg.interim('Good morning, everyone.');
      s.seg.activityEnded();
      s.seg.activityStarted();
      s.seg.interim('Let\'s start with the release plan.');
      s.seg.activityEnded();
      s.seg.activityStarted();
      s.seg.interim('Sure, the desktop build is ready.');
      return s;
    }

    it('a final for the first two of three stretches: the third stays open', () => {
      const { seg, closed, texts, reports } = threeStretches();
      seg.final('Good morning everyone. Let\'s start with the release plan.');
      expect(closed()).toEqual(['Good morning everyone. Let\'s start with the release plan.']);
      expect(seg.open).toBe(true);
      expect(last(texts())).toBe('Sure, the desktop build is ready.');
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: null, open: 1 }]]);
    });

    it('stretches left open keep their own ends: a final then for the last of them keeps the one before it whole', () => {
      const { seg, closed, reports } = threeStretches();
      seg.final('Good morning everyone.');
      seg.final('Sure, the desktop build is ready.');
      expect(closed()).toEqual(['Good morning everyone.', 'Let\'s start with the release plan. Sure, the desktop build is ready.']);
      expect(reports).toEqual([
        ['segment.final_partial', { ref: 0, kept: null, open: 1 }],
        ['segment.final_partial', { ref: 1, kept: 'head' }],
      ]);
    });

    it.each([
      ['Did you finish it?', 'Yes, I finished it', 'Yes, I finished it yesterday.'],
      ['We publish on Wednesday.', 'Okay, Wednesday', 'Okay, Wednesday works for me.'],
      ['Can you send me the notes?', 'Sure, I will send the notes', 'Sure, I will send the notes after lunch.'],
      ['Can we ship it on Friday?', 'Yes, Friday', 'Yes, Friday is fine.'],
      // Its words lined up as late as they go spread over both stretches: that line-up is not to be trusted.
      ['We publish on Wednesday.', 'Agreed. I will update all of the notes before Wednesday', 'Agreed. I will update all of the notes before Wednesday morning.'],
    ])('a late final for "%s", its last word said again in the next stretch ("%s"), is still that stretch\'s alone', (first, second, secondFinal) => {
      const { seg, closed } = setup();
      seg.interim(first);
      seg.activityEnded();
      seg.activityStarted();
      seg.interim(second);
      seg.final(first);
      expect(closed()).toEqual([first]);
      expect(seg.open).toBe(true);
      seg.final(secondFinal);
      expect(closed()).toEqual([first, secondFinal]);
    });

    /** Two stretches shown, the speech ended, then a final for the last whose words the first says too. */
    function repeatedWords(first: string, second: string, final: string) {
      const s = setup();
      s.seg.interim(first);
      s.seg.activityEnded();
      s.seg.activityStarted();
      s.seg.interim(second);
      s.seg.activityEnded();
      s.seg.final(final);
      return s;
    }

    it('a short Thai final for the last stretch, its letters found in the first too, is the last stretch\'s: the first is kept whole', () => {
      const { seg, closed, reports } = repeatedWords('สวัสดีครับ วันนี้เราจะคุยเรื่องแผน', 'ครับ', 'ครับ');
      expect(closed()).toEqual(['สวัสดีครับ วันนี้เราจะคุยเรื่องแผน ครับ']);
      expect(seg.open).toBe(false);
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'head' }]]);
    });

    it('a final for the last stretch whose words the first stretch says too keeps the first stretch whole, nothing lost', () => {
      const { seg, closed, reports } = repeatedWords('Thank you for coming today.', 'Thank you.', 'Thank you.');
      expect(closed()).toEqual(['Thank you for coming today. Thank you.']);
      expect(seg.open).toBe(false);
      expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'head' }]]);
    });

    /** Two stretches shown, the first one's final to come; `onClose` runs inside each `segmentClosed`. */
    function listening(onClose: (seg: TranscriptSegments) => void) {
      const events: string[] = [];
      const { clock } = trackedClock();
      const seg: TranscriptSegments = new TranscriptSegments({
        sink: {
          segmentOpened: (e) => { events.push(`open ${e.ref}`); },
          segmentText: (e) => { events.push(`text ${e.ref}`); },
          segmentClosed: (e) => { events.push(`close ${e.ref}`); onClose(seg); },
        },
        refs: { next: 0 },
        clock,
        detected: false,
      });
      seg.interim('We publish on Wednesday.');
      seg.activityEnded();
      seg.activityStarted();
      seg.interim('Agreed. I will update the notes');
      return { seg, events };
    }

    it('while the close leaves stretches open, the segments say they are open: that close is no gap', () => {
      const seen: boolean[] = [];
      const { seg } = listening((s) => { seen.push(s.open); });
      seg.final('We publish on Wednesday.');
      seg.final('Agreed. I will update the notes in Japanese.');
      expect(seen).toEqual([true, false]);
    });

    it('segments stopped by that close open nothing more', () => {
      const { seg, events } = listening((s) => { s.stop(); });
      seg.final('We publish on Wednesday.');
      expect(events.slice(-2)).toEqual(['text 0', 'close 0']);
    });
  });

  describe('a late final after a stall belongs to the closed segment, matched tolerantly', () => {
    it('with nothing open: dropped, no new segment', () => {
      const { seg, events, opened, reports } = stalled('Ask what you can do');
      expect(reports).toEqual([['segment.stalled', { ref: 0 }]]);
      const n = events.length;
      seg.final('Ask not what you can do.');
      expect(events).toHaveLength(n);
      expect(opened()).toBe(1);
      expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'dropped' }]);
    });

    it('with the next stretch open: dropped, the open segment still showing its own text, still open', () => {
      const { seg, events, texts } = stalled('Ask what you can do');
      seg.activityStarted();
      seg.interim('Thanks');
      const n = events.length;
      seg.final('Ask not what you can do.');
      expect(events).toHaveLength(n);
      expect(seg.open).toBe(true);
      expect(texts()[texts().length - 1]).toBe('Thanks');
    });

    it('one that repeats the stalled text and goes on: the repeat cut, the rest the new segment\'s final', () => {
      const { seg, events, reports } = stalled('Ask not what');
      const n = events.length;
      seg.final('Ask not what your country can do for you.');
      expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'your country can do for you.' }, { kind: 'close', ref: 1 }]);
      expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'cut' }]);
    });
  });

  it('interims that do not restart after the server says speech ended do not double the text', () => {
    const { seg, texts } = setup();
    seg.interim('Sure. The desktop build');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim('Sure. The desktop build needs signing.');
    expect(texts()[texts().length - 1]).toBe('Sure. The desktop build needs signing.');
    seg.interim('Sure. The desktop build needs signing. How long');
    expect(texts()[texts().length - 1]).toBe('Sure. The desktop build needs signing. How long');
  });

  it('interims that do not restart repeat the last stretch only: the earlier ones stay', () => {
    const { seg, texts, closed } = setup();
    seg.interim('First sentence here.');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim('Then the second');
    seg.activityEnded();
    seg.activityStarted();
    seg.interim('Then the second one goes on.');
    expect(texts()[texts().length - 1]).toBe('First sentence here. Then the second one goes on.');
    // The second and third are one stretch now: a final for it keeps the first, whole.
    seg.final('Then the second one goes on.');
    expect(closed()).toEqual(['First sentence here. Then the second one goes on.']);
  });
});

describe('TranscriptSegments: Thai, Khmer and Burmese are lined up character by character', () => {
  it('a late final that goes on past the stalled Thai text is cut to what it adds', () => {
    const { seg, closed, reports } = stalled('ฉันจะไปตลาด');
    seg.final('ฉันจะไปตลาดพรุ่งนี้');
    expect(closed()).toEqual(['ฉันจะไปตลาด', 'พรุ่งนี้']);
    expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'cut' }]);
  });

  it('the same in Khmer', () => {
    const { seg, closed, reports } = stalled('ខ្ញុំនឹងទៅផ្សារ');
    seg.final('ខ្ញុំនឹងទៅផ្សារថ្ងៃស្អែក');
    expect(closed()).toEqual(['ខ្ញុំនឹងទៅផ្សារ', 'ថ្ងៃស្អែក']);
    expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'cut' }]);
  });

  it('the same in Burmese', () => {
    const { seg, closed, reports } = stalled('ကျွန်တော်ဈေးသွားမယ်');
    seg.final('ကျွန်တော်ဈေးသွားမယ်မနက်ဖြန်');
    expect(closed()).toEqual(['ကျွန်တော်ဈေးသွားမယ်', 'မနက်ဖြန်']);
    expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'cut' }]);
  });

  it('a late final that only repeats the stalled Thai text, a word added inside it, is dropped', () => {
    const { seg, events, opened, reports } = stalled('ฉันจะไปตลาด');
    const n = events.length;
    seg.final('ฉันจะไปที่ตลาด');
    expect(events).toHaveLength(n);
    expect(opened()).toBe(1);
    expect(reports[reports.length - 1]).toEqual(['segment.late_final', { action: 'dropped' }]);
  });

  it('a cut never leaves a Thai mark without the letter it goes with', () => {
    // The interim stopped before the letter's tone mark came: the late final's row begins at that letter, mark and all.
    const { seg, closed } = stalled('ฉันจะไปที');
    seg.final('ฉันจะไปที่ตลาด');
    expect(closed()).toEqual(['ฉันจะไปที', 'ที่ตลาด']);
  });

  it('a Thai final that covers only the first clause of what the interims showed keeps the rest', () => {
    const { closed, reports } = finalAfter('สวัสดีครับ วันนี้เราจะคุยเรื่องแผนการปล่อยเวอร์ชันใหม่', 'สวัสดีครับ');
    expect(closed()).toEqual(['สวัสดีครับ วันนี้เราจะคุยเรื่องแผนการปล่อยเวอร์ชันใหม่']);
    expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'tail' }]]);
  });

  it('a short Khmer tail is kept after a Khmer sentence end', () => {
    const { closed, reports } = finalAfter('សួស្តី។ អរគុណ', 'សួស្តី។');
    expect(closed()).toEqual(['សួស្តី។ អរគុណ']);
    expect(reports).toEqual([['segment.final_partial', { ref: 0, kept: 'tail' }]]);
  });
});
