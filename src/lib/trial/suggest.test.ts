import { describe, expect, it } from 'vitest';
import { fixture, recordingWith } from './fixtures/load';
import { settingId, type TunableSetting } from './sharedSettings';
import { ranWith, suggest, type Hint } from './suggest';
import { buildTimeline, type Block, type Cut, type LaneId, type Row, type Timeline } from './timeline';
import type { TraceEntry, Try, TryPlan } from './types';

// ---- Settings as a unit would list them ----

const cut: TunableSetting = {
  key: 'pause', governs: 'cut', faster: 'lower', values: { kind: 'range', min: 200, max: 2000, step: 100, unit: 'ms' },
  suggest: true, target: 't', labelKey: 'l', owner: { kind: 'provider', id: 'x' }, value: 1500, stage: 'transcription',
};
const sensitivity: TunableSetting = { ...cut, key: 'sensitivity', faster: 'higher', values: { kind: 'range', min: -1, max: 1, step: 0.1, unit: '' }, value: 0 };
const level: TunableSetting = { ...cut, key: 'level', faster: 'higher', values: { kind: 'choice', slowToFast: ['low', 'middle', 'high'] }, value: 'low' };
const wait: TunableSetting = { ...cut, key: 'wait', governs: 'wait', value: 400, stage: 'speech' };
const speed: TunableSetting = { ...cut, key: 'autoMaxSpeed', governs: 'speed', faster: 'higher', values: { kind: 'range', min: 1.1, max: 2, step: 0.1, unit: 'x' }, value: 1.5, stage: 'speech', owner: { kind: 'playback' } };
const polish: TunableSetting = { ...cut, key: 'optimizeSpeechProvider', governs: 'polish', values: { kind: 'choice', slowToFast: ['some_model', ''] }, value: 'some_model', stage: 'translation', owner: { kind: 'polish' } };
const reasoning: TunableSetting = { ...cut, key: 'reasoning', governs: 'translate', values: { kind: 'choice', slowToFast: ['high', 'low'] }, value: 'high', suggest: false, stage: 'translation' };

// ---- Tries ----

interface Given { timeline?: Partial<Timeline>; plan?: Partial<TryPlan>; try?: Partial<Try>; settings?: readonly TunableSetting[] }

const row = (ref: number, more: Partial<Row> = {}): Row => ({ ref, source: 'Hello.', target: 'x', openedMs: 0, spokenFromMs: 0, spokenToMs: 1000, about: false, heardFromMs: 2000, heardToMs: 3000, ...more }) as Row;
const block = (lane: LaneId, ms: number, more: Partial<Block> = {}): Block => ({ lane, fromMs: 1000, toMs: 1000 + ms, row: 1, ...more });
const CUT = { part: 'cut-wait', governs: 'cut' } as const;
const PLAYING = { part: 'before-playing', governs: 'speed' } as const;
const inside = (ref = 1): Cut => ({ atMs: 1000, about: false, kind: 'service', row: ref, midSentence: true });

/** One try of one row, over `settings`, and what came of it. */
function ran(blocks: readonly Block[], { timeline = {}, plan = {}, try: t = {}, settings = [] }: Given = {}): { try: Try; timeline: Timeline } {
  return {
    try: {
      id: 1, recordingId: 1, side: 'speaker', startedAt: 0, ranMs: 9000, chunkMs: 100, trace: [], heard: [], played: null, end: 'quiet', disturbed: null,
      plan: {
        stages: { transcription: 'x:a', translation: 'x:b', speech: 'x:c' }, here: { transcription: false, translation: false, speech: false },
        tunes: [...new Set(settings.map((s) => s.governs))], tunesRelease: false, streams: false, speaks: true, polish: false, turnMode: 'auto',
        settings: Object.fromEntries(settings.map((s) => [settingId(s), s.value])), ...plan,
      },
      ...t,
    },
    timeline: { kind: 'cut', lanes: ['speech', 'recognise', 'translate', 'wait', 'voice', 'queue', 'heard'], blocks, cuts: [], held: [], speech: [], lengthMs: 9000, rows: [row(1)], ...timeline },
  };
}
const ask = (blocks: readonly Block[], settings: readonly TunableSetting[], given: Given = {}, earlier: Parameters<typeof suggest>[0]['earlier'] = []) => {
  const { try: current, timeline } = ran(blocks, { settings, ...given });
  return suggest({ current, timeline, earlier, settings });
};
const sooner = (setting: TunableSetting, to: string | number | boolean, lane: LaneId, meanMs: number) => ({ kind: 'setting', purpose: 'sooner', lane, meanMs, setting, to });

describe('suggest — one change for each kind of wait', () => {
  it('push modes, from the end of speech to the release: let go sooner', () => {
    const release: Cut = { atMs: 1900, about: false, kind: 'release', row: 1, midSentence: false };
    // The release is inside the wait for the cut: the user's part of it is not the service's too.
    expect(ask([block('recognise', 1400, { part: 'cut-wait' })], [cut], { timeline: { cuts: [release] }, plan: { turnMode: 'push-to-talk' } }))
      .toEqual({ kind: 'speak', why: 'let-go-sooner', meanMs: 900 });
  });

  it('from the end of speech to the cut: the setting that decides cuts', () => {
    expect(ask([block('recognise', 800, CUT)], [cut])).toEqual(sooner(cut, 900, 'recognise', 800));
  });

  it('wait for words: the unit’s own wait, when it has one', () => {
    expect(ask([block('wait', 800, { governs: 'wait' })], [cut, wait])).toEqual(sooner(wait, 300, 'wait', 800));
    expect(ask([block('wait', 800)], [cut])).toEqual({ kind: 'other-service', stage: 'speech', meanMs: 800 });
  });

  it('queue: the speed up to its limit, then shorter sentences', () => {
    const queue = [block('queue', 800, PLAYING)];
    expect(ask(queue, [speed])).toEqual(sooner(speed, 1.8, 'queue', 800));
    expect(ask(queue, [{ ...speed, value: 2 }])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: 800 });
  });

  it('a queue before the voice is made: a faster voice would not shorten it', () => {
    expect(ask([block('queue', 800, { part: 'before-voice' })], [speed])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: 800 });
  });

  it('a wait for the voice to be made is no reason for a faster one', () => {
    const made = block('queue', 5000, { part: 'before-voice' });
    expect(ask([made, block('queue', 400, PLAYING), block('recognise', 1000, CUT)], [cut, speed])).toMatchObject({ setting: cut });
    expect(ask([made, block('queue', 400, PLAYING)], [speed])).toEqual(sooner(speed, 1.8, 'queue', 400));
    expect(ask([made, block('queue', 400, PLAYING)], [{ ...speed, value: 2 }])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: 5400 });
  });

  it('polish: turn it off', () => {
    expect(ask([block('polish', 800, { governs: 'polish' })], [polish])).toEqual(sooner(polish, '', 'polish', 800));
  });

  it('a cut inside a sentence: cut less readily, before any longer wait', () => {
    expect(ask([block('recognise', 400, CUT), block('queue', 2000, PLAYING)], [sensitivity, cut, speed], { timeline: { cuts: [inside()] } }))
      .toEqual({ kind: 'setting', purpose: 'whole-sentences', lane: 'recognise', meanMs: 400, setting: sensitivity, to: -0.5 });
  });

  it('a cut inside a sentence that no setting decides: the longest wait is next', () => {
    expect(ask([block('queue', 800, PLAYING)], [speed], { timeline: { cuts: [inside()] } })).toMatchObject({ kind: 'setting', setting: speed });
  });

  it.each([
    ['recognise', 'transcription'], ['translate', 'translation'], ['understand', 'translation'], ['voice', 'speech'], ['service', 'all'],
  ] as const)('%s: another service for that stage', (lane, stage) => {
    expect(ask([block(lane, 800)], [cut])).toEqual({ kind: 'other-service', stage, meanMs: 800 });
  });

  it('none over 0.3 s, or nothing left: shorter sentences', () => {
    expect(ask([block('recognise', 300, CUT)], [cut])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
    expect(ask([block('recognise', 800, CUT)], [{ ...cut, value: 200 }])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
  });

  it('a service that never cuts: shorter sentences', () => {
    const f = fixture('stream');
    expect(suggest({ current: f.try, timeline: buildTimeline(f.try, f.recording), earlier: [], settings: [] })).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
  });
});

describe('suggest — which wait', () => {
  it('the largest sum, of those whose mean is over 0.3 s', () => {
    const rows = [row(1), row(2)];
    expect(ask([block('recognise', 500, CUT), block('recognise', 500, { ...CUT, row: 2 }), block('wait', 900, { governs: 'wait' })], [cut, wait], { timeline: { rows } }))
      .toMatchObject({ setting: cut, meanMs: 500 });
    // 550 ms in one row of two is 275 ms a row.
    expect(ask([block('recognise', 550, CUT)], [cut], { timeline: { rows } })).toMatchObject({ meanMs: null });
  });

  it('the wait for the cut after a release: the setting, where it decides that too', () => {
    // Said until 2500, let go at 2900, and cut at 4100 by a service that does everything.
    const recording = recordingWith([[500, 2500]], 4000, [{ downMs: 400, upMs: 2800 }]);
    const entry = (ms: number, kind: string, more: object) => ({ at: 9900 + ms, leg: 'speaker', kind, ...more }) as TraceEntry;
    const trace = [
      entry(1100, 'segmentOpened', { payload: { ref: 1, side: 'source', origin: 'u1' } }),
      entry(2600, 'segmentText', { payload: { ref: 1, text: 'We moved the meeting.' } }),
      entry(4100, 'segmentClosed', { payload: { ref: 1, origin: 'u1' } }),
      entry(4200, 'segmentOpened', { payload: { ref: 2, side: 'translation', origin: 'u1' } }),
      entry(4200, 'segmentText', { payload: { ref: 2, text: '会議を変更しました。' } }),
      entry(4700, 'audio', { ref: 2, samples: 24_000, silent: false }),
      entry(5000, 'segmentClosed', { payload: { ref: 2, origin: 'u1' } }),
    ];
    const after = (whileHeld: 'inside' | 'release') => {
      const f = fixture('push-to-talk').try;
      const whole = { transcription: 'x:whole', translation: 'x:whole', speech: 'x:whole' };
      const current: Try = { ...f, trace, heard: [], plan: { ...f.plan, stages: whole, tunes: ['cut'], tunesRelease: whileHeld === 'release', settings: { 'x.pause': 1500 } } };
      const timeline = buildTimeline(current, recording);
      const governed = timeline.blocks.filter((b) => b.part === 'cut-wait').map((b) => [b.lane, b.fromMs, b.toMs, b.governs]);
      return { governed, hint: suggest({ current, timeline, earlier: [], settings: [{ ...cut, whileHeld }] }) };
    };
    expect(after('release').governed).toEqual([['service', 2500, 4100, 'cut']]);
    expect(after('release').hint).toMatchObject({ kind: 'setting', setting: { key: 'pause' }, lane: 'service', meanMs: 1200, to: 900 });
    expect(after('inside').governed).toEqual([['service', 2500, 4100, undefined]]);
    expect(after('inside').hint).toEqual({ kind: 'speak', why: 'let-go-sooner', meanMs: 400 });
  });

  it('a wait the user can change comes before a longer one that only another service would', () => {
    const long = block('translate', 2000);
    expect(ask([long, block('wait', 400, { governs: 'wait' })], [wait])).toMatchObject({ kind: 'setting', setting: wait, meanMs: 400 });
    expect(ask([long, block('queue', 400, PLAYING)], [speed])).toMatchObject({ kind: 'setting', setting: speed });
    const release: Cut = { atMs: 1400, about: false, kind: 'release', row: 1, midSentence: false };
    expect(ask([long], [], { timeline: { cuts: [release] }, plan: { turnMode: 'push-to-talk' } })).toMatchObject({ why: 'let-go-sooner', meanMs: 400 });
  });

  it('another service once no such wait is over 0.3 s, or its setting is at the end or spent', () => {
    const other = { kind: 'other-service', stage: 'translation', meanMs: 2000 };
    const waits = (ms: number) => [block('translate', 2000), block('wait', ms, { governs: 'wait' })];
    expect(ask(waits(300), [wait])).toEqual(other);
    expect(ask(waits(400), [{ ...wait, value: 200 }])).toEqual(other);
    const before = { ...ran(waits(450), { settings: [wait] }), hint: { kind: 'setting', purpose: 'sooner', lane: 'wait', meanMs: 450, setting: wait, to: 300 } as const };
    expect(ask(waits(400), [{ ...wait, value: 300 }], {}, [before])).toEqual(other);
  });

  it('a queue no speed can shorten ranks with the stages', () => {
    const queue = block('queue', 800, { part: 'before-voice' });
    expect(ask([queue, block('wait', 400, { governs: 'wait' })], [wait, speed])).toMatchObject({ setting: wait });
    expect(ask([queue, block('translate', 400)], [speed])).toMatchObject({ why: 'shorter-sentences', meanMs: 800 });
    expect(ask([queue, block('translate', 900)], [speed])).toMatchObject({ kind: 'other-service', stage: 'translation' });
  });

  it('a row nothing was understood in does not count', () => {
    expect(ask([block('recognise', 500, CUT)], [cut], { timeline: { rows: [row(1), row(2, { source: '', spokenToMs: null })] } })).toMatchObject({ meanMs: 500 });
  });

  it('the same answer each time, and nothing it was handed is changed', () => {
    const given = { ...ran([block('recognise', 500, CUT), block('wait', 500, { governs: 'wait' })], { settings: [cut, wait] }), settings: [cut, wait] };
    const before = structuredClone(given);
    const once = () => suggest({ current: given.try, timeline: given.timeline, earlier: [], settings: given.settings });
    expect(once()).toEqual(once());
    expect(given).toEqual(before);
  });

  it('over a real trace: the cut inside the sentence', () => {
    const f = fixture('soniox-cut');
    const current = { ...f.try, plan: { ...f.try.plan, settings: { 'x.sensitivity': 0, 'x.wait': 400, autoMaxSpeed: 1.5 } } };
    expect(suggest({ current, timeline: buildTimeline(current, f.recording), earlier: [], settings: [sensitivity, wait, speed] }))
      .toMatchObject({ purpose: 'whole-sentences', setting: sensitivity, to: -0.5, lane: 'understand', meanMs: 800 });
  });
});

describe('suggest — how far', () => {
  const to = (setting: TunableSetting) => {
    const hint = ask([block('recognise', 800, CUT)], [setting]);
    return hint?.kind === 'setting' ? hint.to : null;
  };
  const ranged = (value: number, faster: 'lower' | 'higher', min: number, max: number, step: number) => to({ ...cut, value, faster, values: { kind: 'range', min, max, step, unit: '' } });

  it('half the distance, on the step', () => {
    expect(ranged(1500, 'lower', 200, 2000, 100)).toBe(900);
    expect(ranged(0, 'higher', -1, 1, 0.1)).toBe(0.5);
    expect(ranged(1.4, 'lower', 0.05, 2, 0.05)).toBe(0.75);
    expect(ranged(0.3, 'lower', 0.03, 0.5, 0.01)).toBe(0.17);
  });

  it('at least one step, never past the end, and none at the end', () => {
    expect(ranged(300, 'lower', 200, 2000, 100)).toBe(200);
    expect(ranged(0.9, 'higher', -1, 1, 0.1)).toBe(1);
    expect(ranged(200, 'lower', 200, 2000, 100)).toBeNull();
  });

  it('a value out of its range, or off its steps', () => {
    expect(ranged(9000, 'lower', 200, 2000, 100)).toBe(1100);
    expect(ranged(50, 'lower', 200, 2000, 100)).toBeNull();
    expect(ranged(230, 'lower', 200, 2000, 100)).toBe(200);
  });

  it('every value of a range: another one, toward the fast end, on the step', () => {
    for (let i = 1; i <= 40; i++) {
      const value = Math.round(i * 5) / 100;
      const next = ranged(value, 'lower', 0.05, 2, 0.05);
      if (i === 1) expect(next).toBeNull();
      else {
        expect(next).toBeLessThan(value);
        expect(next).toBeGreaterThanOrEqual(0.05);
        expect(Math.round(Number(next) * 1000) % 50).toBe(0);
      }
    }
  });

  it('a choice moves one place', () => {
    expect(to(level)).toBe('middle');
    expect(to({ ...level, value: 'middle' })).toBe('high');
    expect(to({ ...level, value: 'high' })).toBeNull();
    expect(to({ ...level, value: 'unknown' })).toBeNull();
  });

  it('no speed hint at speedLimit 1, and none above 1.6 for Soniox in fixed mode', () => {
    const queue = [block('queue', 800, PLAYING)];
    // At 1 the setting is not listed, and nothing of the queue is the speed's.
    expect(ask([block('queue', 800, { part: 'before-playing' })], [])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: 800 });
    const fixed: TunableSetting = { ...speed, key: 'fixedSpeed', values: { kind: 'range', min: 0.5, max: 1.6, step: 0.1, unit: 'x' } };
    expect(ask(queue, [{ ...fixed, value: 1 }])).toMatchObject({ to: 1.3 });
    expect(ask(queue, [{ ...fixed, value: 1.5 }])).toMatchObject({ to: 1.6 });
    for (const value of [1.6, 2]) expect(ask(queue, [{ ...fixed, value }])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: 800 });
  });
});

describe('suggest — what is not hinted', () => {
  const slow = [block('recognise', 800, CUT)];
  const hintOf = (setting: TunableSetting, to: string | number | boolean, purpose: 'sooner' | 'whole-sentences' = 'sooner'): Hint => ({ kind: 'setting', purpose, lane: 'recognise', meanMs: 800, setting, to });

  it('never for suggest: false', () => {
    expect(ask([block('translate', 800, { governs: 'translate' })], [reasoning])).toEqual({ kind: 'other-service', stage: 'translation', meanMs: 800 });
    expect(ask(slow, [{ ...cut, suggest: false }])).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
    expect(ask(slow, [{ ...cut, suggest: false }], { timeline: { cuts: [inside()] } })).toMatchObject({ kind: 'speak' });
  });

  it('a hint that did not shrink its lane by 200 ms is not repeated for the recording', () => {
    const now = { ...cut, value: 900 };
    const before = (ms: number, recordingId = 1) => [{ ...ran([block('recognise', ms, CUT)], { settings: [cut, sensitivity], try: { recordingId } }), hint: hintOf(cut, 900) }];
    // 950 to 800: the next setting.
    expect(ask(slow, [now, sensitivity], {}, before(950))).toMatchObject({ setting: sensitivity });
    expect(ask(slow, [now], {}, before(950))).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
    // 1000 to 800: again.
    expect(ask(slow, [now, sensitivity], {}, before(1000))).toMatchObject({ setting: now, to: 600 });
    expect(ask(slow, [now, sensitivity], {}, before(950, 2))).toMatchObject({ setting: now });
  });

  it('a hint is judged by the next try that was not disturbed', () => {
    const now = { ...cut, value: 900 };
    const first = { ...ran([block('recognise', 1600, CUT)], { settings: [cut] }), hint: hintOf(cut, 900) };
    const disturbed = { ...ran([block('recognise', 1600, CUT)], { settings: [now], try: { disturbed: 'late' } }), hint: null };
    expect(ask(slow, [now], {}, [first, disturbed])).toMatchObject({ setting: now });
  });

  it('a setting moved the other way since did not take the hint', () => {
    // 1500, hinted to 900, then run with 1800: nothing was learned of going lower.
    const now = { ...cut, value: 1800 };
    const before = [{ ...ran([block('recognise', 800, CUT)], { settings: [cut] }), hint: hintOf(cut, 900) }];
    expect(ask(slow, [now], {}, before)).toMatchObject({ setting: now, to: 1000 });
    // Further the same way is the hint's own way.
    expect(ask(slow, [{ ...cut, value: 600 }], {}, before)).toMatchObject({ kind: 'speak' });
    const choice = { ...ran(slow, { settings: [{ ...level, value: 'middle' }] }), hint: hintOf({ ...level, value: 'middle' }, 'high') };
    expect(ask(slow, [level], {}, [choice])).toMatchObject({ setting: level, to: 'middle' });
  });

  it('whole sentences asked for, and cutting made more ready instead: a cut setting may still be hinted', () => {
    const now = { ...sensitivity, value: 0.4 };
    const before = [{ ...ran(slow, { settings: [sensitivity], timeline: { cuts: [inside()] } }), hint: hintOf(sensitivity, -0.5, 'whole-sentences') }];
    expect(ask(slow, [now], {}, before)).toMatchObject({ purpose: 'sooner', setting: now });
  });

  it('another service is spent only by a try of another one', () => {
    const waits = [block('translate', 900), block('voice', 700)];
    const before = [{ ...ran(waits), hint: { kind: 'other-service', stage: 'translation', meanMs: 900 } as const }];
    const stages = (translation: string, speech = 'x:c') => ({ plan: { stages: { transcription: 'x:a', translation, speech } } });
    expect(ask(waits, [], {}, before)).toMatchObject({ stage: 'translation' });
    expect(ask(waits, [], stages('x:b', 'y:c'), before)).toMatchObject({ stage: 'translation' });
    expect(ask(waits, [], stages('y:b'), before)).toMatchObject({ stage: 'speech' });
  });

  it('another way to speak is spent only by a new recording', () => {
    const release: Cut = { atMs: 1900, about: false, kind: 'release', row: 1, midSentence: false };
    const given = { timeline: { cuts: [release] }, plan: { turnMode: 'push-to-talk' as const } };
    const before = [{ ...ran([], given), hint: { kind: 'speak', why: 'let-go-sooner', meanMs: 900 } as const }];
    // A replay holds the key as the recording did.
    expect(ask([], [], given, before)).toMatchObject({ why: 'let-go-sooner' });
    const again = { ...given, try: { recordingId: 2 } };
    expect(ask([], [], again, before)).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
    expect(ask([], [], { ...again, timeline: { cuts: [{ ...release, atMs: 1600 }] } }, before)).toMatchObject({ why: 'let-go-sooner', meanMs: 600 });
  });

  it('a hint nobody took says nothing of its setting', () => {
    const before = [{ ...ran([block('recognise', 800, CUT)], { settings: [cut] }), hint: hintOf(cut, 900) }];
    expect(ask(slow, [cut], {}, before)).toMatchObject({ setting: cut, to: 900 });
  });

  it('once whole sentences were asked for, no cut setting is hinted', () => {
    const now = { ...sensitivity, value: -0.5 };
    const before = [{ ...ran(slow, { settings: [sensitivity, cut], timeline: { cuts: [inside()] } }), hint: hintOf(sensitivity, -0.5, 'whole-sentences') }];
    expect(ask([block('recognise', 2000, CUT), block('wait', 400, { governs: 'wait' })], [now, cut, wait], {}, before)).toMatchObject({ setting: wait });
    expect(ask([block('recognise', 2000, CUT)], [now, cut], {}, before)).toEqual({ kind: 'speak', why: 'shorter-sentences', meanMs: null });
    // For another recording it may be.
    expect(ask([block('recognise', 2000, CUT)], [now], { try: { recordingId: 2 } }, before)).toMatchObject({ purpose: 'sooner' });
  });

  it('a hint taken only some tries later counts as taken', () => {
    const between = (settings: readonly TunableSetting[]) => ({ ...ran([block('recognise', 200, CUT)], { settings, try: { id: 2 } }), hint: null });
    const whole = { ...sensitivity, value: -0.5 };
    const asked = { ...ran(slow, { settings: [sensitivity], timeline: { cuts: [inside()] } }), hint: hintOf(sensitivity, -0.5, 'whole-sentences') };
    expect(ask([block('recognise', 2000, CUT)], [whole], {}, [asked, between([sensitivity])])).toMatchObject({ kind: 'speak' });
    // It did not help, whatever a try without it showed meanwhile.
    const now = { ...sensitivity, value: 0.5 };
    const first = { ...ran([block('recognise', 1000, CUT)], { settings: [sensitivity] }), hint: hintOf(sensitivity, 0.5) };
    expect(ask([block('recognise', 1000, CUT)], [now], {}, [first, between([sensitivity])])).toMatchObject({ kind: 'speak' });
  });

  it('whole sentences are judged by fewer cuts inside them, not by the delay', () => {
    const now = { ...sensitivity, value: -0.5 };
    const before = (cuts: Cut[]) => [{ ...ran(slow, { settings: [sensitivity, cut], timeline: { cuts } }), hint: hintOf(sensitivity, -0.5, 'whole-sentences') }];
    const slower = [block('recognise', 1200, CUT)];
    expect(ask(slower, [now, cut], { timeline: { cuts: [inside()] } }, before([inside(), inside(2)]))).toMatchObject({ purpose: 'whole-sentences', setting: now, to: -0.7 });
    expect(ask(slower, [now, cut], { timeline: { cuts: [inside()] } }, before([inside()]))).toMatchObject({ purpose: 'whole-sentences', setting: cut, to: 1800 });
  });

  it('cuts inside sentences that no setting can lessen: still none that asks for more of them', () => {
    expect(ask(slow, [{ ...sensitivity, value: -1 }], { timeline: { cuts: [inside()] } })).toMatchObject({ kind: 'speak' });
  });

  it('no hint from a disturbed try, a failed one, or one that understood nothing', () => {
    expect(ask(slow, [cut], { try: { disturbed: 'late' } })).toBeNull();
    expect(ask(slow, [cut], { try: { disturbed: 'reconnect' } })).toBeNull();
    expect(ask(slow, [cut], { try: { end: 'failed' } })).toBeNull();
    expect(ask([], [cut], { timeline: { rows: [] } })).toBeNull();
  });

  it('a hint is null when its unit is not in the current plan', () => {
    const { try: current, timeline } = ran(slow, { settings: [cut] });
    expect(suggest({ current, timeline, earlier: [], settings: [] })).toBeNull();
    expect(suggest({ current, timeline, earlier: [], settings: [{ ...cut, owner: { kind: 'provider', id: 'y' } }] })).toBeNull();
  });

  it('none once a setting has changed since the try', () => {
    const { try: current, timeline } = ran(slow, { settings: [cut] });
    expect(suggest({ current, timeline, earlier: [], settings: [{ ...cut, value: 900 }] })).toBeNull();
    // Polish was turned off: the longest wait of the try is gone.
    const polished = ran([block('polish', 800, { governs: 'polish' }), ...slow], { settings: [cut, polish] });
    expect(suggest({ current: polished.try, timeline: polished.timeline, earlier: [], settings: [cut] })).toBeNull();
  });
});

describe('ranWith', () => {
  it('the settings in effect are those of the try: none moved, and no kind it was tuned by is gone', () => {
    const { try: t } = ran([], { settings: [cut, wait] });
    expect(ranWith(t, [cut, wait])).toBe(true);
    expect(ranWith(t, [cut, { ...wait, value: 300 }])).toBe(false);
    expect(ranWith(t, [cut])).toBe(false);
  });
});
