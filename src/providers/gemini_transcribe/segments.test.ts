import { describe, expect, it } from 'vitest';
import type { AdapterEvents } from '../../lib/contract/adapter';
import { trackedClock } from '../../lib/contract/testing/trackedClock';
import { FINAL_STALL_MS, TranscriptSegments, dropOverlap, joinText, type RefCounter } from './segments';

function last<T>(a: T[]): T { return a[a.length - 1]; }

type Ev = { kind: 'open' | 'text' | 'close'; ref: number; text?: string; language?: string; heard?: unknown; side?: string };

function setup(o: { detected?: boolean; refs?: RefCounter } = {}) {
  const events: Ev[] = [];
  const sink: Pick<AdapterEvents, 'segmentOpened' | 'segmentText' | 'segmentClosed'> = {
    segmentOpened: (e) => { events.push({ kind: 'open', ref: e.ref, side: e.side }); },
    segmentText: (e) => { events.push({ kind: 'text', ref: e.ref, text: e.text, language: e.language, heard: e.heard }); },
    segmentClosed: (e) => { events.push({ kind: 'close', ref: e.ref }); },
  };
  const { clock, timers } = trackedClock();
  const refs = o.refs ?? { next: 0 };
  const seg = new TranscriptSegments({ sink, refs, clock, detected: o.detected ?? false });
  const texts = () => events.filter((e) => e.kind === 'text').map((e) => e.text);
  return { seg, events, clock, timers, texts, refs };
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

  it('a new interim or activityStarted cancels the stall timer', () => {
    const { seg, clock, timers } = setup();
    seg.interim('A b');
    seg.activityEnded();
    expect(timers()).toBe(1);
    seg.activityStarted();
    expect(timers()).toBe(0);
    seg.activityEnded();
    seg.interim('A b c');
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

  it("a press taken back keeps its late final out of a quick re-press: activity does not end the dropping", () => {
    const { seg, events, timers } = setup();
    seg.interim('Hel');
    seg.takeBack();
    const n = events.length;
    seg.activityStarted();
    seg.final('Hello');
    expect(events).toHaveLength(n);
    seg.interim('Again');
    expect(events.slice(n)).toMatchObject([{ kind: 'open', ref: 1 }, { kind: 'text', ref: 1, text: 'Again' }]);
    seg.stop();
    expect(timers()).toBe(0);
  });

  it('stops dropping FINAL_STALL_MS after a take-back when no final comes', () => {
    const { seg, events, clock, timers } = setup();
    seg.interim('Hel');
    seg.takeBack();
    const n = events.length;
    seg.activityStarted();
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
    expect(a.timers()).toBe(1);
    a.seg.abandon();
    expect(a.timers()).toBe(0);
    a.seg.interim('Next');
    expect(a.texts()).toEqual(['Next']);
    const b = setup();
    b.seg.takeBack();
    b.seg.stop();
    expect(b.timers()).toBe(0);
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
