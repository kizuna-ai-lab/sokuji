// The run hands playback each clip's catch-up facts (design §6.4), switched by the `catchUp` port, read at each clip.
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE, type AdapterEvents, type AdapterSession, type StartRequest } from '../contract/adapter';
import type { ClipFacts } from '../audio/catchUp/stage';
import { createVirtualClock } from '../contract/clock';
import type { LegName } from '../conversation/types';
import { shapeWith, withWhole } from '../plan/testing';
import { FAKE_WHOLE, fakeProvider } from '../../providers/fake/provider';
import { createFakeSource } from '../../providers/fake/source';
import { FAKE_DEFAULTS } from '../../providers/fake/settings';
import type { RunnerDeps } from './ports';
import { createRunner } from './runner';
import type { RunShape } from './types';

const reportErrorSpy = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/report')>();
  return { ...actual, reportError: reportErrorSpy };
});

/** A run over sessions that only keep their events: the test speaks for each leg by hand. */
function setup(o: { legs?: RunShape['legs']; catchUp?: RunnerDeps['catchUp'] } = {}) {
  const clock = createVirtualClock(0);
  const kept: Partial<Record<LegName, AdapterEvents>> = {};
  const requests: Array<StartRequest<unknown, unknown>> = [];
  const start = async (request: StartRequest<unknown, unknown>, events: AdapterEvents): Promise<AdapterSession> => {
    requests.push(request);
    kept[request.context.direction.source === 'en' ? 'speaker' : 'participant'] = events;
    return { info: { transport: 'fake' }, appendAudio: () => {}, appendText: () => {}, beginTurn: () => {}, endTurn: () => {}, cancelTurn: () => {}, stop: async () => {} };
  };
  const shape: RunShape = shapeWith(withWhole(fakeProvider, FAKE_WHOLE, { start }), {
    settings: FAKE_DEFAULTS,
    credentials: { apiKey: '' },
    pair: { source: 'en', target: 'ja' },
    legs: o.legs ?? ['speaker'],
    turnMode: 'auto',
    textOnly: false,
    participantSpeech: false,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
    },
    auth: { signedIn: false, getToken: async () => null },
  });
  const played: Array<{ leg: LegName; ref: number | undefined; voice?: LegName; facts?: ClipFacts }> = [];
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: async () => ({ state: 'ready', models: [] }),
    persistIfUnchanged: () => {},
    openSource: async () => createFakeSource(clock),
    playback: {
      audio: (leg, ref, _pcm, voice, facts) => { played.push({ leg, ref, ...(voice ? { voice } : {}), facts }); return []; },
      held: () => {},
      clear: () => {},
      live: () => {},
    },
    analytics: { track: () => {} },
    ...(o.catchUp ? { catchUp: o.catchUp } : {}),
    newSessionId: () => 'run1',
    timeoutMs: 1000,
  });
  return { runner, clock, requests, events: (leg: LegName = 'speaker') => kept[leg]!, played };
}

/**
 * Exchange `n` of a leg: a source heard over 3 s and its translation, estimated at 6 s (78 letters,
 * `speechTiming.ts`), spoken in one 6 s clip. From the fourth on, each lags its source: 6 ÷ (1.2 × 3), capped at 1.5.
 */
function exchange(events: AdapterEvents, n: number, voice?: LegName) {
  const source = 2 * n - 1;
  const ref = 2 * n;
  const origin = `u${n}`;
  events.segmentOpened({ ref: source, side: 'source', origin });
  events.segmentText({ ref: source, text: 'source words', heard: { pieces: [{ at: 0, len: 12, startAt: 0, endAt: 3000 }], stableLen: 12 } });
  events.segmentClosed({ ref: source, origin });
  events.segmentOpened({ ref, side: 'translation', origin });
  events.segmentText({ ref, text: 'a'.repeat(78) });
  events.audio({ ref, pcm: new Int16Array(6 * SAMPLE_RATE), ...(voice ? { voice } : {}) });
}

describe('run — catch-up facts with each clip (design §6.4)', () => {
  it('hands playback each clip’s facts: from the fourth sentence of a lagging leg, its hint', async () => {
    const h = setup({ catchUp: { enabled: () => true } });
    await h.runner.start();
    for (let n = 1; n <= 4; n++) exchange(h.events(), n);
    expect(h.played.map((p) => [p.leg, p.ref, p.facts])).toEqual([
      ['speaker', 2, {}], ['speaker', 4, {}], ['speaker', 6, {}], ['speaker', 8, { hint: 1.5 }],
    ]);
  });

  it('switched off, or with no catch-up port, every clip’s facts are empty; the switch is read at each clip', async () => {
    const off = setup({ catchUp: { enabled: () => false } });
    const none = setup();
    for (const h of [off, none]) {
      await h.runner.start();
      for (let n = 1; n <= 4; n++) exchange(h.events(), n);
      expect(h.played.map((p) => p.facts)).toEqual([{}, {}, {}, {}]);
    }
    let on = true;
    const live = setup({ catchUp: { enabled: () => on } });
    await live.runner.start();
    for (let n = 1; n <= 4; n++) exchange(live.events(), n);
    on = false;
    exchange(live.events(), 5);
    expect(live.played.map((p) => p.facts)).toEqual([{}, {}, {}, { hint: 1.5 }, {}]);
  });

  it('a row read in the other leg’s voice: playback hears that voice, and the hint is the row’s own leg’s', async () => {
    const h = setup({ legs: ['speaker', 'participant'], catchUp: { enabled: () => true } });
    await h.runner.start();
    for (let n = 1; n <= 4; n++) exchange(h.events('speaker'), n, 'participant');
    expect(h.played.map((p) => [p.leg, p.voice, p.facts])).toEqual([
      ['speaker', 'participant', {}], ['speaker', 'participant', {}], ['speaker', 'participant', {}], ['speaker', 'participant', { hint: 1.5 }],
    ]);
  });

  it('hands each adapter the run’s pacing: a stream opened for a lagging ref is faster, and that ref’s next clips carry the factor', async () => {
    const h = setup({ catchUp: { enabled: () => true } });
    await h.runner.start();
    const events = h.events();
    exchange(events, 1);
    h.clock.advance(53_000);
    const pacing = h.requests[0].pacing!;
    expect(pacing.speedFor({ voice: 'speaker', leg: 'speaker', ref: 2, speed: 1, min: 0.7, max: 1.3 })).toBe(1.3);
    events.audio({ ref: 2, pcm: new Int16Array(SAMPLE_RATE) });
    expect(h.played[h.played.length - 1]?.facts).toEqual({ engine: 1.3 });
  });

  it('with the switch off the pacing answers the user’s speed and records nothing', async () => {
    const h = setup({ catchUp: { enabled: () => false } });
    await h.runner.start();
    exchange(h.events(), 1);
    h.clock.advance(53_000);
    expect(h.requests[0].pacing!.speedFor({ voice: 'speaker', leg: 'speaker', ref: 2, speed: 1.1, min: 0.7, max: 1.3 })).toBe(1.1);
    h.events().audio({ ref: 2, pcm: new Int16Array(SAMPLE_RATE) });
    expect(h.played[h.played.length - 1]?.facts).toEqual({});
  });

  it('a catch-up port that throws reads as off: the clip still plays, and it is reported once', async () => {
    reportErrorSpy.mockClear();
    const h = setup({ catchUp: { enabled: () => { throw new Error('store gone'); } } });
    await h.runner.start();
    for (let n = 1; n <= 4; n++) exchange(h.events(), n);
    expect(h.played.map((p) => p.facts)).toEqual([{}, {}, {}, {}]);
    const reports = reportErrorSpy.mock.calls.filter(([, , options]) => (options as { dedupeKey?: string } | undefined)?.dedupeKey === 'port:catchUp');
    expect(reports).toHaveLength(1);
  });
});
