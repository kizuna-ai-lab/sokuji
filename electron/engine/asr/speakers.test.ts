// @vitest-environment node
/** Speaker labels: the change rule, the tracker, the hand-over of settled text, and the engine cutting a segment. */
import '../test/env';
import { afterEach, describe, expect, it } from 'vitest';
import { AsrResult } from '../backends';
import type { Plan } from '../planner';
import { Commit } from './commit';
import { AsrEngine, engineSeams, restoreEngineSeams, type AsrEvent } from './engine';
import { ChangeRule, SpeakerTimeline, SpeakerTracker, type SpeakerStream, type SpeakerTurn, type SpeakerUpdate } from './speakers';

const RATE = 16000;
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r)); };

/** Masks written as text, one character a frame of 10 ms: '.' nobody, 'A' the first, 'B' the second, '2' both. */
const cutsOf = (text: string) => {
  const rule = new ChangeRule();
  const MASK: Record<string, number> = { '.': 0, A: 1, B: 2, 2: 3, C: 4 };
  return [...text].flatMap((c, i) => rule.push(MASK[c], i) ?? []);
};

describe('ChangeRule', () => {
  it('cuts 0.2 s before another person begins, once they have held on for 0.3 s', () => {
    expect(cutsOf('A'.repeat(100) + 'B'.repeat(29))).toEqual([]);
    expect(cutsOf('A'.repeat(100) + 'B'.repeat(30))).toEqual([80]);
    expect(cutsOf('.'.repeat(10) + 'A'.repeat(90) + '.'.repeat(20) + 'B'.repeat(60) + 'A'.repeat(60))).toEqual([100, 160]);
  });
  it('is not moved by an interjection, or by both speaking at once', () => {
    expect(cutsOf('A'.repeat(50) + '2'.repeat(80) + 'A'.repeat(50))).toEqual([]);
    expect(cutsOf('A'.repeat(50) + 'B'.repeat(20) + 'A'.repeat(50) + 'B'.repeat(20))).toEqual([]);
  });
  it('after an overlap, waits until the first has been silent as long as the other has spoken', () => {
    // B from 100, A stops at 150: A's silence never catches up with B's run while both count on.
    expect(cutsOf('A'.repeat(100) + '2'.repeat(50) + 'B'.repeat(100))).toEqual([]);
  });
});

describe('SpeakerTimeline', () => {
  it('keeps what is final, and tells who spoke longest, and by how much', () => {
    const t = new SpeakerTimeline();
    t.add({ processedMs: 1000, turns: [{ t0Ms: 0, t1Ms: 400, speaker: 1 }, { t0Ms: 300, t1Ms: 1000, speaker: 2 }] });
    expect(t.processed).toBe(100);
    expect(t.dominant(0, 100)).toEqual({ speaker: 2, lead: 30 });
    expect(t.dominant(0, 50)).toEqual({ speaker: 1, lead: 20 });
    t.add({ processedMs: 1200, turns: [{ t0Ms: 300, t1Ms: 1100, speaker: 2 }] });   // the open turn went on
    expect([t.at(109), t.at(110)]).toEqual([2, 0]);
    t.trim(50);
    expect(t.dominant(0, 200)).toEqual({ speaker: 2, lead: 60 });
    expect(t.dominant(110, 120)).toBeNull();
  });
});

/** A diarizer that knows the turns and answers `lagMs` behind what it was fed. */
class KnownTurns implements SpeakerStream {
  fed = 0;
  closed = false;
  constructor(private readonly turns: SpeakerTurn[], private readonly lagMs = 1000) {}
  async feed(pcm: Float32Array, sinceMs = 0): Promise<SpeakerUpdate> {
    this.fed += pcm.length;
    const processedMs = Math.max(0, Math.floor(this.fed / 160) * 10 - this.lagMs);
    return {
      processedMs,
      turns: this.turns.filter((t) => t.t0Ms < processedMs && t.t1Ms > sinceMs).map((t) => ({ ...t, t1Ms: Math.min(t.t1Ms, processedMs) })),
    };
  }
  close() { this.closed = true; }
}

describe('SpeakerTracker', () => {
  const run = (stream: SpeakerStream, split = (_: number) => true) => {
    const said: unknown[][] = [];
    const tracker = new SpeakerTracker(stream, {
      split: (s) => { said.push(['split', s / RATE]); return split(s); },
      person: (...p) => { said.push(['person', ...p]); },
      off: (reason) => { said.push(['off', reason]); },
    });
    const audio = async (s: number) => {
      for (let left = Math.round(s * 10); left > 0; left--) { tracker.audio(new Float32Array(RATE / 10)); await settle(); }
    };
    return { said, tracker, audio };
  };

  it('labels an open segment, cuts it at a change, and labels both pieces', async () => {
    const { said, tracker, audio } = run(new KnownTurns([{ t0Ms: 0, t1Ms: 2000, speaker: 1 }, { t0Ms: 2000, t1Ms: 5000, speaker: 2 }]));
    tracker.open(1, 0);
    await audio(5);
    tracker.end(5 * RATE);
    await audio(1.5);
    expect(said).toEqual([['person', 1, 0, 1], ['split', 1.8], ['person', 1, 1, 2]]);
    expect(tracker.stats).toEqual({ splits: 1, late: 0 });
  });

  it('a change found once the segment ended is late: the segment is whoever spoke longest', async () => {
    const { said, tracker, audio } = run(new KnownTurns([{ t0Ms: 0, t1Ms: 1000, speaker: 1 }, { t0Ms: 1000, t1Ms: 3000, speaker: 2 }], 3000));
    tracker.open(1, 0);
    await audio(3);
    tracker.end(3 * RATE);
    await audio(3.5);
    expect(said.at(-1)).toEqual(['person', 1, 0, 2]);
    expect(said.some(([k]) => k === 'split')).toBe(false);
    expect(tracker.stats).toEqual({ splits: 0, late: 1 });
  });

  it('an open segment two people talk over keeps its label until one is clearly ahead; its end settles it', async () => {
    // They take turns of 0.2 s, too short to change the floor: neither is ever 0.5 s ahead, the second ends 0.05 s ahead.
    const turns = Array.from({ length: 10 }, (_, i) => ({ t0Ms: i * 200, t1Ms: (i + 1) * 200, speaker: 1 + (i % 2) }));
    const { said, tracker, audio } = run(new KnownTurns([...turns, { t0Ms: 2000, t1Ms: 2050, speaker: 2 }]));
    tracker.open(1, 0);
    await audio(3.5);
    expect(said.filter(([k]) => k === 'person')).toEqual([]);
    tracker.end(3.5 * RATE);
    await audio(2);
    expect(said.filter(([k]) => k === 'person')).toEqual([['person', 1, 0, 2]]);
  });

  it('says nothing of a cancelled segment', async () => {
    const { said, tracker, audio } = run(new KnownTurns([{ t0Ms: 0, t1Ms: 9000, speaker: 1 }]));
    tracker.open(1, 0);
    await audio(0.5);
    tracker.cancel();
    await audio(2);
    tracker.open(2, 2.5 * RATE);
    await audio(2);
    expect(said).toEqual([['person', 2, 0, 1]]);
  });

  it('stops once, when it is more than 5 s behind or its stream fails', async () => {
    const stuck = new KnownTurns([]);
    stuck.feed = () => new Promise(() => {});
    const slow = run(stuck);
    await slow.audio(5);
    expect(slow.said).toEqual([]);
    await slow.audio(1);
    expect(slow.said).toEqual([['off', 'slow']]);
    expect(stuck.closed).toBe(true);

    const broken = new KnownTurns([]);
    broken.feed = async () => { throw new Error('device lost'); };
    const failed = run(broken);
    await failed.audio(0.5);
    expect(failed.said).toEqual([['off', 'failed']]);
  });
});

describe('Commit.finalBefore', () => {
  const settled = (text: string) => {
    const c = new Commit();
    for (let i = 0; i < 4; i++) c.push(text, i + 1);
    return c;
  };
  it('leaves out the settled words heard after the cut', () => {
    const c = settled('we ship on Friday. okay thanks a lot');
    expect(c.finalBefore('We ship on Friday.', 0)).toEqual({ text: 'we ship on Friday.', carried: [], moved: 4 });
    expect(c.finalBefore('', 0)).toEqual({ text: '', carried: [], moved: 8 });
  });
  it('keeps the sentences already sent, and hands their words to the next segment', () => {
    const c = settled('we ship on Friday. okay. thanks a lot');
    const r = c.finalBefore('we ship on Friday', 'we ship on Friday. okay.'.length);
    expect(r).toEqual({ text: 'we ship on Friday. okay.', carried: ['okay'], moved: 3 });
    const next = new Commit();
    next.seed(r.carried);
    expect(next.push('Okay. Thanks a lot', 1)).toEqual({ settled: '', tentative: 'Thanks a lot' });
    next.push('Okay. Thanks a lot', 2);
    expect(next.push('Okay. Thanks a lot for that', 3).settled).toBe('Thanks a lot');
    expect(next.final('okay, thanks a lot for that.')).toBe('Thanks a lot for that.');
  });
  it('a segment cut again before it heard all the words kept before it hands the rest on', () => {
    const fresh = () => { const c = new Commit(); c.seed(['yes', 'of', 'course']); return c; };
    expect(fresh().seedOnly).toBe(true);
    expect(fresh().finalBefore('Yes, of', 0)).toEqual({ text: '', carried: ['course'], moved: 0 });
    expect(fresh().finalBefore('', 0)).toEqual({ text: '', carried: ['yes', 'of', 'course'], moved: 0 });
    expect(fresh().finalBefore('Yes, of course. We ship', 0)).toEqual({ text: 'We ship', carried: [], moved: 0 });
    // Words of its own had settled: the ones kept before are still not taken for them.
    const c = fresh();
    for (let i = 0; i < 4; i++) c.push('Yes, of course. We ship on Friday', i + 1);
    expect(c.seedOnly).toBe(false);
    expect(c.finalBefore('Yes, of course. We ship', 0)).toEqual({ text: 'We ship', carried: [], moved: 2 });
    expect(new Commit().seedOnly).toBe(false);
  });
  it('works a character at a time in Japanese', () => {
    const c = settled('今日は晴れです。そうですね');
    expect(c.finalBefore('今日は晴れです。', 0)).toEqual({ text: '今日は晴れです。', carried: [], moved: 5 });
    expect(c.finalBefore('今日は晴れです', 0).text).toBe('今日は晴れです。');
  });
  it('a number the hypothesis writes as digits reaches all the words settled for it', () => {
    const seeded = (...norms: string[]) => { const c = new Commit(); c.seed(norms); return c; };
    expect(seeded('twenty', 'five').finalBefore('25', 0)).toEqual({ text: '', carried: [], moved: 0 });
    expect(seeded('twenty', 'five', 'apples').finalBefore('25', 0).carried).toEqual(['apples']);
    expect(settled('it costs twenty five. okay then').finalBefore('It costs 25.', 0)).toEqual({ text: 'it costs twenty five.', carried: [], moved: 2 });
    expect(settled('one hundred and five okay').finalBefore('105', 0).text).toBe('one hundred and five');
    expect(settled('千九百七十六。そうですね').finalBefore('1976。', 0)).toEqual({ text: '千九百七十六。', carried: [], moved: 5 });
    expect(settled('二〇二五。そうですね').finalBefore('2025', 0).text).toBe('二〇二五。');
    // Numbers it does not reach go on: they are other numbers.
    expect(seeded('one', 'two', 'three').finalBefore('1 2', 0).carried).toEqual(['three']);
    expect(seeded('five', 'six').finalBefore('5', 0).carried).toEqual(['six']);
  });
  it('a number said digit by digit, as a year or with a 零 is one number too', () => {
    const seeded = (...norms: string[]) => { const c = new Commit(); c.seed(norms); return c; };
    expect(seeded('一', '百', '零', '五').finalBefore('105', 0).carried).toEqual([]);
    expect(settled('one two three. ok').finalBefore('123.', 0)).toEqual({ text: 'one two three.', carried: [], moved: 1 });
    expect(settled('nineteen ninety. okay').finalBefore('1990.', 0)).toEqual({ text: 'nineteen ninety.', carried: [], moved: 1 });
    expect(settled('twenty twenty five. okay').finalBefore('2025.', 0)).toEqual({ text: 'twenty twenty five.', carried: [], moved: 1 });
    expect(seeded('zero', 'five', 'okay').finalBefore('05', 0).carried).toEqual(['okay']);
    expect(seeded('twenty', 'thirty').finalBefore('20', 0).carried).toEqual(['thirty']);
  });
  it('a decimal and a number with thousands marks are one number too', () => {
    const seeded = (...norms: string[]) => { const c = new Commit(); c.seed(norms); return c; };
    expect(settled('it is twenty five point five. okay then').finalBefore('It is 25.5.', 0)).toEqual({ text: 'it is twenty five point five.', carried: [], moved: 2 });
    expect(seeded('three', 'point', 'one', 'four', 'okay').finalBefore('3.14', 0).carried).toEqual(['okay']);
    expect(seeded('point', 'five', 'okay').finalBefore('0.5', 0).carried).toEqual(['okay']);
    expect(settled('二十五点五。そうですね').finalBefore('25.5。', 0).text).toBe('二十五点五。');
    expect(seeded('two', 'thousand', 'five', 'hundred', 'okay').finalBefore('2,500', 0).carried).toEqual(['okay']);
    // Every digit of the decimal part counts, zeros too.
    expect(seeded('one', 'point', 'zero', 'zero', 'okay').finalBefore('1.00', 0).carried).toEqual(['okay']);
    expect(seeded('one', 'point', 'zero', 'zero').finalBefore('1.0', 0).carried).toEqual(['zero']);
    expect(seeded('one', 'point', 'zero', 'five', 'okay').finalBefore('1.05', 0).carried).toEqual(['okay']);
    expect(seeded('two', 'point', 'twenty', 'five', 'okay').finalBefore('2.25', 0).carried).toEqual(['okay']);
    // The part after the point was heard after the cut.
    expect(seeded('twenty', 'five', 'point', 'five').finalBefore('25', 0).carried).toEqual(['point', 'five']);
  });
  it('an opening quote or bracket goes with the word it opens', () => {
    expect(settled('はい。「次です').finalBefore('はい。', 0).text).toBe('はい。');
    expect(settled('okay. “Next one').finalBefore('Okay.', 0).text).toBe('okay.');
    expect(settled('okay.“Next one').finalBefore('Okay.', 0).text).toBe('okay.');
    expect(settled('„okay.“ Weiter so').finalBefore('Okay.', 0).text).toBe('„okay.“');
    expect(settled('はい。「次です。').finalBefore('はい。', 'はい。「次です。'.length).carried[0]).toBe('次');
    expect(settled('merci ! Continuez ici').finalBefore('Merci', 0).text).toBe('merci !');
    expect(settled('« merci ! » Continuez ici').finalBefore('Merci', 0).text).toBe('« merci ! »');
    expect(settled('merci « oui » dit-il').finalBefore('Merci', 0).text).toBe('merci');
    expect(settled('はい」そうです').finalBefore('はい', 0).text).toBe('はい」');
  });
  it('a seeded segment loses the mark that ended the words before it, not one its own text starts with', () => {
    const heard = (text: string) => { const c = new Commit(); c.seed(['okay']); const first = c.push(text, 1).tentative; for (let i = 2; i < 5; i++) c.push(text, i); return [first, c.settled, c.final(text)]; };
    for (const [text, own] of [['Okay. -5 degrees', '-5 degrees'], ['Okay. $20', '$20'], ['Okay. “Next” one', '“Next” one'],
      ['Okay." Next', 'Next'], ['Okay, next', 'next'], ['Okay… next', 'next'], ['Okay — next', 'next'], ['Okay。「次', '「次'],
      ['„Okay.“ Weiter', 'Weiter'], ['Okay ! Continuez', 'Continuez'], ['« Okay ! » Continuez', 'Continuez'], ['Okay. »Weiter« so', '»Weiter« so'],
      ['Okay. "Next" one', '"Next" one'], ['Okay. ¿Qué', '¿Qué']]) {
      expect(heard(text), text).toEqual([own, own, own]);
    }
  });
  it('hands on no mark by itself: the next segment would take its first character for it', () => {
    const c = settled('今日は晴れです。そうですね');
    expect(c.finalBefore('今日は晴れです', '今日は晴れです。'.length)).toEqual({ text: '今日は晴れです。', carried: [], moved: 5 });
  });
  it('is the ordinary final when the hypothesis reaches past what had settled', () => {
    expect(settled('we ship on').finalBefore('we ship on Friday', 0)).toEqual({ text: 'we ship on Friday', carried: [], moved: 0 });
  });
});

/** Audio that says one word each 0.25 s: every sample's value is its word's number. The recognizer reads them back. */
const WORD = RATE / 4;
const words = (first: number, n: number) => {
  const x = new Int16Array(n * WORD);
  for (let i = 0; i < x.length; i++) x[i] = first + Math.floor(i / WORD) + 1;
  return x;
};
class WordReader {
  constructor(private readonly text: string[]) {}
  async transcribe(samples: Float32Array) {
    const count = new Map<number, number>();
    for (const s of samples) count.set(Math.round(s * 32768), (count.get(Math.round(s * 32768)) ?? 0) + 1);
    const heard = [...count].filter(([v, n]) => v > 0 && n > WORD / 2).map(([v]) => this.text[v - 1]);
    return new AsrResult(heard.join(' '));
  }
}

afterEach(() => restoreEngineSeams());

describe('the engine with speaker labels', () => {
  const start = async (text: string, turns: SpeakerTurn[] | null, lagMs = 1000, textOnly = false) => {
    const all = text.split(' ');
    engineSeams.resolve = async () => [{ backend: 'native_asr', tier: 'cpu', device: 'cpu', computeType: 'q8_0', artifact: 'tiny', rank: 1 } as unknown as Plan];
    engineSeams.loadMeasured = async (plans) => [new WordReader(all), plans[0], null, null];
    engineSeams.measureRtf = async () => null;
    const eng = new AsrEngine();
    await eng.init('m', '', RATE, 'auto', null, true);
    const sent: AsrEvent[] = [];
    const take = (p: Promise<AsrEvent[]> | AsrEvent[]) => { void Promise.resolve(p).then((e) => sent.push(...e)); };
    let released = 0;
    if (turns) {
      eng.onEvents = take;
      eng.labelSpeakers(new KnownTurns(turns, lagMs), () => { released += 1; }, textOnly);
    }
    /** Speaks words `from`..`to` in 50 ms frames. */
    const speak = async (from: number, to: number) => {
      const x = words(from, to - from);
      for (let i = 0; i < x.length; i += 800) { take(eng.feed(new Uint8Array(x.slice(i, i + 800).buffer))); await settle(); }
    };
    const mark = async (event: string) => { take(eng.mark(event)); await settle(); };
    return { eng, sent, speak, mark, released: () => released };
  };
  const finals = (sent: AsrEvent[]) => sent.filter((e) => e.type === 'result').map((e) => [e.piece, e.text]);

  const TALK = 'so we should ship it on Friday then I think yes but what about the tests they are red';
  const TURNS = [{ t0Ms: 0, t1Ms: 2750, speaker: 1 }, { t0Ms: 2750, t1Ms: 20000, speaker: 2 }];

  it('cuts the segment where the speaker changed; each word is in one piece, each piece has its person', async () => {
    const h = await start(TALK, TURNS);
    await h.mark('start');
    await h.mark('confirm');
    await h.speak(0, 19);
    await h.mark('end');
    await h.speak(19, 24);                                   // the diarizer catches up on what follows
    const [head, tail] = finals(h.sent);
    expect(head).toEqual([0, 'so we should ship it on Friday then I think']);
    expect(tail).toEqual([1, 'yes but what about the tests they are red']);
    expect(h.sent.filter((e) => e.type === 'speaker')).toEqual([
      { type: 'speaker', seg: 1, piece: 0, person: 1 }, { type: 'speaker', seg: 1, piece: 1, person: 2 },
    ]);
    // The tail's text follows the head's final, and its live text is a piece of its own.
    const at = h.sent.findIndex((e) => e.type === 'result');
    expect(h.sent.slice(0, at).filter((e) => e.type === 'partial').every((e) => e.piece === 0)).toBe(true);
    expect(h.sent.slice(at + 1).filter((e) => e.type === 'partial').every((e) => e.piece === 1)).toBe(true);
    await h.eng.close();
    expect(h.released()).toBe(1);
  });

  it('a sentence already sent to translation stays, and is not said again by the next person', async () => {
    // The diarizer is 3 s behind: by the time it finds the change, "Yes." has settled and been sent.
    const text = 'so we should ship it on Friday then I think. Yes. But what about the tests they are red and slow and old and nobody has looked at them for weeks';
    const h = await start(text, TURNS, 3000);
    await h.mark('start');
    await h.mark('confirm');
    await h.speak(0, 31);
    await h.mark('end');
    const got = finals(h.sent);
    expect(got).toEqual([
      [0, 'so we should ship it on Friday then I think. Yes.'],
      [1, 'But what about the tests they are red and slow and old and nobody has looked at them for weeks'],
    ]);
  });

  it('in a session that only transcribes, a settled sentence moves to the person who said it', async () => {
    const text = 'so we should ship it on Friday then I think. Yes. But what about the tests they are red and slow and old and nobody has looked at them for weeks';
    const h = await start(text, TURNS, 3000, true);
    await h.mark('start');
    await h.mark('confirm');
    await h.speak(0, 31);
    await h.mark('end');
    expect(finals(h.sent)).toEqual([
      [0, 'so we should ship it on Friday then I think.'],
      [1, 'Yes. But what about the tests they are red and slow and old and nobody has looked at them for weeks'],
    ]);
  });

  it('with labels off sends exactly what it sent before; with one speaker the same words', async () => {
    const say = async (turns: SpeakerTurn[] | null) => {
      const h = await start(TALK, turns);
      await h.mark('start');
      await h.mark('confirm');
      await h.speak(0, 19);
      await h.mark('end');
      return h.sent.filter((e) => e.type !== 'speaker').map(({ recognitionTimeMs: _r, rerun: _s, queuedMs: _q, ...e }) => e);
    };
    const off = await say(null);
    expect(off.every((e) => !('piece' in e))).toBe(true);
    const on = await say([{ t0Ms: 0, t1Ms: 60000, speaker: 1 }]);
    expect(on.map(({ piece: _p, ...e }) => (e.type === 'result' ? { ...e, seg: undefined } : e))).toEqual(off.map((e) => (e.type === 'result' ? { ...e, seg: undefined } : e)));
  });

  it('does not cut before the turn detector says the segment counts, nor after a cancel', async () => {
    const h = await start(TALK, TURNS);
    await h.mark('start');
    await h.speak(0, 19);
    expect(finals(h.sent)).toEqual([]);
    await h.mark('cancel');
    expect(h.sent.filter((e) => e.type !== 'speaker')).toEqual([]);
  });

  it('labels that stop leave recognition running', async () => {
    const h = await start(TALK, []);
    (h.eng as unknown as { speakers: { stream: KnownTurns } }).speakers.stream.feed = async () => { throw new Error('gone'); };
    await h.mark('start');
    await h.mark('confirm');
    await h.speak(0, 10);
    await h.mark('end');
    expect(h.sent.filter((e) => e.type === 'speakers_off')).toEqual([{ type: 'speakers_off', reason: 'failed', message: 'gone' }]);
    expect(finals(h.sent)).toEqual([[0, 'so we should ship it on Friday then I think']]);
    expect(h.released()).toBe(1);
  });
});
