import { describe, it, expect, vi } from 'vitest';
import { SAMPLE_RATE } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { EMPTY_PCM, type LegName, type Segment } from '../conversation/types';
import type { ClipReport, StretchClip, StretchPort, StretchReply } from './speed/stage';
import { LEAD_S } from './clipQueue';
import type { AudioGraph } from './graph';
import { createPcmTap } from './pcmTap';
import { clipKey, createPlayback, parseClipKey, QUIET_MS, type RoutingSource } from './playback';
import { routesFor, type Edge, type RoutingSettings } from './routes';
import { SPEED_OFF, type PlaybackSpeed } from './speed/setting';
const AUTO: PlaybackSpeed = { mode: 'auto', max: 1.5, fixed: 1 };

/** A graph whose timelines the test moves by hand, and which records routes, sinks, one-shots, and how often it was suspended or closed. */
function fakeGraph() {
  let now = 0;
  let resumed = 0;
  let suspendedCount = 0;
  let closedCount = 0;
  const plays: Array<{ feed: string; pcm: Int16Array; at: number; onEnded: () => void; done: boolean }> = [];
  const routes: Edge[][] = [];
  const sinks: Array<Parameters<AudioGraph['setSinks']>[0]> = [];
  const shots: Array<{ audio: Float32Array; sampleRate: number; stopped: boolean; playedS: number; end: () => void }> = [];
  const resets = new Set<(at: number) => void>();
  const graph: AudioGraph & { readonly suspended: number; readonly closed: number } = {
    timeline: (feed) => ({
      now: () => now,
      play(pcm, at, onEnded) {
        const play = { feed, pcm, at, onEnded, done: false };
        plays.push(play);
        return () => {
          if (play.done) return;
          play.done = true;
          onEnded();
        };
      },
    }),
    playOnce(audio, sampleRate) {
      let end!: () => void;
      const ended = new Promise<void>((resolve) => { end = resolve; });
      const shot = { audio, sampleRate, stopped: false, playedS: 0, end };
      shots.push(shot);
      return { ended, playedS: () => shot.playedS, stop: () => { shot.stopped = true; end(); } };
    },
    route: (edges) => { routes.push([...edges]); },
    setSinks: async (s) => { sinks.push(s); },
    ttsTap: createPcmTap(),
    meter: () => null,
    resume: async () => { resumed += 1; },
    suspend: async () => { suspendedCount += 1; },
    close: async () => { closedCount += 1; },
    onReset(listener) {
      resets.add(listener);
      return () => resets.delete(listener);
    },
    get suspended() { return suspendedCount; },
    get closed() { return closedCount; },
  };
  /** As the graph does once it has replaced a wedged context. */
  const reset = (at = 0) => { for (const listener of [...resets]) listener(at); };
  const advance = (seconds: number) => {
    now += seconds;
    for (const play of plays) {
      if (!play.done && play.at + play.pcm.length / SAMPLE_RATE <= now) {
        play.done = true;
        play.onEnded();
      }
    }
  };
  return { graph, plays, routes, sinks, shots, advance, reset, resumed: () => resumed };
}

/** As `fakeGraph`, but wired through `createPlayback` with a virtual clock the test drives by hand. */
function build(routingSettings: RoutingSettings = ROUTING) {
  const { graph, plays, routes, advance, resumed } = fakeGraph();
  const clock = createVirtualClock(0);
  const playback = createPlayback(graph, routing(routingSettings).source, clock);
  const passthroughPlayed = () => plays.filter((p) => p.feed === 'passthrough').length;
  return { playback, graph, clock, plays, routes, advance, resumed, passthroughPlayed };
}

const ROUTING: RoutingSettings = {
  meeting: true,
  faceToFace: false,
  speak: { other: true, me: false, them: true },
  passthrough: { on: true, ratio: 0.2 },
  sinks: { other: {}, me: { device: 'monitor-1' }, them: {} },
};

function routing(initial: RoutingSettings = ROUTING) {
  let settings = initial;
  const listeners = new Set<() => void>();
  const source: RoutingSource = {
    get: () => settings,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const set = (patch: Partial<RoutingSettings>) => {
    settings = { ...settings, ...patch };
    for (const listener of listeners) listener();
  };
  return { source, set };
}

/** `ms` milliseconds of pcm. */
const pcm = (ms: number) => new Int16Array((SAMPLE_RATE * ms) / 1000);

function translation(ref: number, speech: Segment['speech']): Segment {
  return { id: `s:speaker:${ref}`, ref, side: 'translation', text: 'こんにちは', final: true, openedAt: 0, marks: [], speech };
}

describe('createPlayback — live audio', () => {
  it("queues each leg's audio as its own clip, keyed by leg, segment and speech entry", () => {
    const { graph, plays, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('speaker', 2, pcm(100));
    playback.audio('speaker', 2, pcm(100));
    playback.audio('participant', 5, pcm(100));
    expect(plays.map((p) => p.feed)).toEqual(['speaker', 'speaker', 'participant']);
    advance(LEAD_S + 0.01);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:2:0');
    expect(playback.queues.participant.position()?.key).toBe('participant:5:0');
    advance(0.1);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:2:1');
  });

  it('uses a clip speech index when given, preserving holes left by withheld or skipped clips', () => {
    const { graph, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('speaker', 2, pcm(100), undefined, undefined, 1);
    advance(LEAD_S + 0.01);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:2:1');
    playback.audio('speaker', 2, pcm(100), undefined, undefined, 0);
    playback.audio('speaker', 2, pcm(100));
    advance(0.1);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:2:0');
    advance(0.1);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:2:2');
  });

  it("plays audio through the voice's queue, keyed by the row's leg", () => {
    const { graph, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('participant', 4, pcm(100), 'speaker');
    advance(LEAD_S + 0.01);
    expect(playback.queues.speaker.position()?.key).toBe('participant:4:0');
    expect(playback.queues.participant.position()).toBeNull();
  });

  it("replays a segment another voice read on that voice's outlet", () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing({ ...ROUTING, faceToFace: true }).source);
    playback.replay('participant', translation(5, [{ pcm: pcm(100), voice: 'speaker' }]));
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'other', gain: 1 });
    playback.replay('speaker', translation(6, [{ pcm: pcm(100), voice: 'participant' }]));
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'them', gain: 1 });
    // The voice of an entry that will play decides, not one retention dropped.
    playback.replay('speaker', translation(7, [{ pcm: EMPTY_PCM, voice: 'participant' }, { pcm: pcm(100) }]));
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'other', gain: 1 });
  });

  it('keys audio that names no segment with none', () => {
    const { graph, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('speaker', undefined, pcm(100));
    advance(LEAD_S + 0.01);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:none:0');
  });

  it('resumes the graph before it plays (autoplay)', () => {
    const { graph, resumed } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('speaker', 2, pcm(100));
    expect(resumed()).toBeGreaterThan(0);
  });

  it('clear stops both legs and the replay, and restarts the speech entry count', () => {
    const { graph, plays, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('speaker', 2, pcm(100));
    playback.audio('participant', 5, pcm(100));
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }]));
    playback.clear();
    expect(plays.every((p) => p.done)).toBe(true);
    playback.audio('speaker', 2, pcm(100));
    advance(LEAD_S + 0.01);
    expect(playback.queues.speaker.position()?.key).toBe('speaker:2:0');
  });

  it('a context reset drops what was queued but not the clip indices', async () => {
    const { graph, plays, shots, advance, reset } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.audio('speaker', 1, pcm(100));
    expect(plays).toHaveLength(1);
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }]));
    const previewing = playback.preview({ audio: new Float32Array(10), sampleRate: 44100 });
    const clears = playback.queues.speaker.clears;
    reset();
    expect(plays[0].done).toBe(true);
    expect(playback.queues.speaker.pending).toBe(0);
    expect(playback.queues.speaker.clears).toBe(clears + 1);
    // The replay and the preview sat on the dead context too: a preview left there might never end.
    expect(plays[1].done).toBe(true);
    expect(playback.queues.replay.pending).toBe(0);
    expect(shots[0].stopped).toBe(true);
    await previewing;
    playback.audio('speaker', 1, pcm(100));
    advance(LEAD_S);
    expect(parseClipKey(playback.queues.speaker.position()!.key).index).toBe(1);
  });
});

describe('createPlayback — Translation I hear switched during a run (#595)', () => {
  const OFF = { ...ROUTING, speak: { ...ROUTING.speak, them: false } };
  const key = (playback: ReturnType<typeof createPlayback>) => playback.queues.participant.position()?.key;

  it("off stops the other side's speech at once and drops what is queued; the speaker's plays on", () => {
    const { graph, plays } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    playback.audio('participant', 5, pcm(100));
    playback.audio('participant', 5, pcm(100));
    playback.audio('speaker', 2, pcm(100));
    r.set(OFF);
    expect(plays.filter((p) => p.feed === 'participant').every((p) => p.done)).toBe(true);
    expect(playback.queues.participant.pending).toBe(0);
    expect(playback.queues.speaker.pending).toBe(1);
  });

  it("while off, the other side's audio is not played", () => {
    const { graph, plays } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    r.set(OFF);
    playback.audio('participant', 6, pcm(100));
    expect(plays.filter((p) => p.feed === 'participant')).toEqual([]);
  });

  it('back on, a segment its audio reached while off stays unheard; the next one plays', () => {
    const { graph, advance } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    r.set(OFF);
    playback.audio('participant', 6, pcm(100));
    r.set(ROUTING);
    playback.audio('participant', 6, pcm(100));
    expect(playback.queues.participant.pending).toBe(0);
    playback.audio('participant', 7, pcm(100));
    advance(LEAD_S + 0.01);
    expect(key(playback)).toBe('participant:7:0');
  });

  it('a segment that sent nothing while off goes on, at its next speech entry', () => {
    const { graph, advance } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    playback.audio('participant', 9, pcm(100));
    r.set(OFF);
    r.set(ROUTING);
    playback.audio('participant', 9, pcm(100));
    advance(LEAD_S + 0.01);
    expect(key(playback)).toBe('participant:9:1');
  });

  it("a dropped clip keeps its place among its segment's speech entries", () => {
    const { graph, advance } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    r.set(OFF);
    playback.audio('participant', undefined, pcm(100));
    r.set(ROUTING);
    playback.audio('participant', undefined, pcm(100));
    advance(LEAD_S + 0.01);
    expect(key(playback)).toBe('participant:none:1');
  });

  it("a new run hears the other side's first segments again", () => {
    const { graph, advance } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    r.set(OFF);
    playback.audio('participant', 3, pcm(100));
    playback.clear();
    r.set(ROUTING);
    playback.audio('participant', 3, pcm(100));
    advance(LEAD_S + 0.01);
    expect(key(playback)).toBe('participant:3:0');
  });
});

describe('createPlayback — routes', () => {
  it('applies the route table plus the replay and preview edges, and again whenever the routing changes', () => {
    const { graph, routes, sinks } = fakeGraph();
    const r = routing();
    createPlayback(graph, r.source);
    const withFixed = (settings: RoutingSettings) => [...routesFor(settings, false), { from: 'replay', to: 'me', gain: 1 }, { from: 'preview', to: 'me', gain: 1 }];
    expect(routes).toEqual([withFixed(ROUTING)]);
    expect(sinks).toEqual([ROUTING.sinks]);
    r.set({ speak: { other: true, me: true, them: false } });
    expect(routes[1]).toEqual(withFixed({ ...ROUTING, speak: { other: true, me: true, them: false } }));
    expect(sinks[1]).toEqual(ROUTING.sinks);
  });

  it("opens passthrough only while push-to-talk's key is held", () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing({ ...ROUTING, passthrough: { on: true, ratio: 0.2, gate: 'held' } }).source);
    expect(routes[routes.length - 1].some((e: Edge) => e.from === 'passthrough')).toBe(false);
    playback.held(true);
    expect(routes[routes.length - 1]).toContainEqual({ from: 'passthrough', to: 'virtual', gain: 0.2 });
    playback.held(false);
    expect(routes[routes.length - 1].some((e: Edge) => e.from === 'passthrough')).toBe(false);
  });

  it("closes passthrough while push-to-translate's key is held", () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing({ ...ROUTING, passthrough: { on: true, ratio: 0.2, gate: 'idle' } }).source);
    playback.held(true);
    expect(routes[routes.length - 1].some((e: Edge) => e.from === 'passthrough')).toBe(false);
    playback.held(false);
    expect(routes[routes.length - 1]).toContainEqual({ from: 'passthrough', to: 'virtual', gain: 0.2 });
    const count = routes.length;
    playback.held(false);
    expect(routes).toHaveLength(count);
  });

  it('stops listening to the routing once disposed', async () => {
    const { graph, routes } = fakeGraph();
    const r = routing();
    const playback = createPlayback(graph, r.source);
    await playback.dispose();
    r.set({ speak: { other: true, me: true, them: false } });
    expect(routes.length).toBe(1);
  });
});

describe('createPlayback — replay', () => {
  it("plays a segment's kept speech entry by entry, skipping dropped pcm, under the live keys", () => {
    const { graph, plays, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }, { pcm: EMPTY_PCM }, { pcm: pcm(100) }]));
    expect(plays.map((p) => p.feed)).toEqual(['replay', 'replay']);
    advance(LEAD_S + 0.01);
    expect(playback.queues.replay.position()?.key).toBe('speaker:4:0');
    advance(0.1);
    expect(playback.queues.replay.position()?.key).toBe('speaker:4:2');
  });

  it("routes a replay to the outlet of the row it belongs to: mine to me, the other's to them", () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }]));
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'me', gain: 1 });
    playback.replay('participant', translation(5, [{ pcm: pcm(100) }]));
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'them', gain: 1 });
    expect(routes[routes.length - 1]!.filter((e) => e.from === 'replay')).toHaveLength(1);
  });

  it('replays my translation on the other person\'s outlet in face-to-face', () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing({ ...ROUTING, faceToFace: true }).source);
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }]));
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'other', gain: 1 });
  });

  it('replays my translation on me whatever the live routes say (I hear it too off) (Review Focus 3)', () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing({ ...ROUTING, speak: { other: false, me: false, them: false }, passthrough: { on: false, ratio: 0 } }).source);
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }]));
    expect(routes[routes.length - 1]).toEqual([{ from: 'replay', to: 'me', gain: 1 }, { from: 'preview', to: 'me', gain: 1 }]);
  });

  it("plays several segments' speech in order, as one replay a later one replaces", () => {
    const { graph, plays, advance } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.replay('speaker', [translation(4, [{ pcm: pcm(100) }]), translation(5, [{ pcm: EMPTY_PCM }]), translation(6, [{ pcm: pcm(100) }])]);
    expect(plays.map((p) => p.feed)).toEqual(['replay', 'replay']);
    advance(LEAD_S + 0.01);
    expect(playback.queues.replay.position()?.key).toBe('speaker:4:0');
    advance(0.1);
    expect(playback.queues.replay.position()?.key).toBe('speaker:6:0');
    playback.replay('speaker', [translation(7, [{ pcm: pcm(100) }])]);
    expect(plays[1].done).toBe(true);
  });

  it('routes a replay of several segments by the first one another voice read', () => {
    const { graph, routes } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.replay('speaker', [translation(4, [{ pcm: pcm(100) }]), translation(5, [{ pcm: pcm(100), voice: 'participant' }])]);
    expect(routes[routes.length - 1]).toContainEqual({ from: 'replay', to: 'them', gain: 1 });
  });

  it('replaces a replay in progress, and stops on request', () => {
    const { graph, plays } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.replay('speaker', translation(4, [{ pcm: pcm(100) }]));
    playback.replay('speaker', translation(6, [{ pcm: pcm(100) }]));
    expect(plays[0].done).toBe(true);
    expect(plays[1].done).toBe(false);
    playback.stopReplay();
    expect(plays[1].done).toBe(true);
  });
});

describe('createPlayback — preview', () => {
  it('plays a preview on the outlet asked for, me by default', async () => {
    const { graph, routes, shots } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    const first = playback.preview({ audio: new Float32Array(10), sampleRate: 44100 }, 'them');
    expect(routes[routes.length - 1]).toContainEqual({ from: 'preview', to: 'them', gain: 1 });
    shots[0].end();
    await first;
    const second = playback.preview({ audio: new Float32Array(10), sampleRate: 44100 });
    expect(routes[routes.length - 1]).toContainEqual({ from: 'preview', to: 'me', gain: 1 });
    shots[1].end();
    await second;
  });

  it('says how much of the preview has played, and null with none', async () => {
    const { graph, shots } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    expect(playback.previewedS()).toBeNull();
    const playing = playback.preview({ audio: new Float32Array(10), sampleRate: 44100 });
    shots[0].playedS = 1.5;
    expect(playback.previewedS()).toBe(1.5);
    playback.stopPreview();
    expect(playback.previewedS()).toBeNull();
    await playing;
  });

  it('plays one clip at a time and resolves when it ends', async () => {
    const { graph, shots } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    const first = playback.preview({ audio: new Float32Array(10), sampleRate: 44100 });
    const second = playback.preview({ audio: new Float32Array(10), sampleRate: 44100 });
    expect(shots[0].stopped).toBe(true);
    await first;
    shots[1].end();
    await second;
    expect(shots.map((s) => s.sampleRate)).toEqual([44100, 44100]);
  });

  it('an empty clip resolves at once and plays nothing', async () => {
    const { graph, shots } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    await playback.preview({ audio: new Float32Array(0), sampleRate: 44100 });
    expect(shots).toHaveLength(0);
  });

  it('rejects rather than throwing when the graph refuses to play the clip', async () => {
    const { graph } = fakeGraph();
    graph.playOnce = () => { throw new Error('sample rate out of range'); };
    const playback = createPlayback(graph, routing().source);
    await expect(playback.preview({ audio: new Float32Array(10), sampleRate: 1 })).rejects.toThrow();
  });
});

describe('parseClipKey', () => {
  it('reads back what clipKey wrote', () => {
    expect(parseClipKey(clipKey('participant', 7, 2))).toEqual({ leg: 'participant', ref: 7, index: 2 });
    expect(parseClipKey(clipKey('speaker', undefined, 0))).toEqual({ leg: 'speaker', ref: undefined, index: 0 });
  });
});

describe('createPlayback — passthrough', () => {
  it("plays the microphone's chunks back to back on the passthrough feed, while live", () => {
    const { graph, plays } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.live(true);
    playback.passthrough(pcm(85));
    playback.passthrough(pcm(85));
    expect(plays.map((p) => p.feed)).toEqual(['passthrough', 'passthrough']);
    expect(plays[1].at).toBeCloseTo(plays[0].at + 0.085, 9);
  });

  it('resumes the graph before it plays (autoplay)', () => {
    const { graph, resumed } = fakeGraph();
    const playback = createPlayback(graph, routing().source);
    playback.live(true);
    playback.passthrough(pcm(85));
    expect(resumed()).toBeGreaterThan(0);
  });

  it("schedules nothing while push-to-talk's route is closed, so a press never lets out the voice from before it", () => {
    const { playback, passthroughPlayed } = build({ ...ROUTING, passthrough: { on: true, ratio: 0.2, gate: 'held' } });
    playback.live(true);
    playback.passthrough(pcm(85));
    expect(passthroughPlayed()).toBe(0);
    playback.held(true);
    playback.passthrough(pcm(85));
    expect(passthroughPlayed()).toBe(1);
  });

  it('stops what it scheduled when the route closes, so a quick reopen never plays it late', () => {
    const { playback, plays } = build({ ...ROUTING, passthrough: { on: true, ratio: 0.2, gate: 'held' } });
    playback.live(true);
    playback.held(true);
    playback.passthrough(pcm(85));
    expect(plays.filter((p) => p.feed === 'passthrough' && !p.done)).toHaveLength(1);
    playback.held(false);
    expect(plays.filter((p) => p.feed === 'passthrough' && !p.done)).toHaveLength(0);
  });

  it("schedules nothing while push-to-translate's key is held, so a release never lets out the held voice", () => {
    const { playback, passthroughPlayed } = build({ ...ROUTING, passthrough: { on: true, ratio: 1, gate: 'idle' } });
    playback.live(true);
    playback.held(true);
    playback.passthrough(pcm(85));
    expect(passthroughPlayed()).toBe(0);
    playback.held(false);
    playback.passthrough(pcm(85));
    expect(passthroughPlayed()).toBe(1);
  });

  it('forwards the original voice only while the run is live', () => {
    const { playback, passthroughPlayed } = build();
    playback.passthrough(pcm(85));
    playback.live(true);
    playback.passthrough(pcm(85));
    playback.live(false);
    playback.passthrough(pcm(85));
    expect(passthroughPlayed()).toBe(1);
  });
});

describe('createPlayback — resting', () => {
  it('suspends the graph once quiet for QUIET_MS, never while live or while something is queued', async () => {
    const { playback, graph, clock } = build();
    playback.live(true);
    clock.advance(QUIET_MS);
    expect(graph.suspended).toBe(0);
    playback.live(false);
    playback.audio('speaker', 1, pcm(1000));
    clock.advance(QUIET_MS);
    expect(graph.suspended).toBe(0);
    playback.clear();
    clock.advance(QUIET_MS);
    expect(graph.suspended).toBe(1);
  });

  it('wakes the graph as a run goes live, before its first clip', () => {
    const { playback, resumed } = build();
    const before = resumed();
    playback.live(true);
    expect(resumed()).toBe(before + 1);
  });

  it('disposes once', async () => {
    const { playback, graph } = build();
    await Promise.all([playback.dispose(), playback.dispose()]);
    expect(graph.closed).toBe(1);
  });
});

describe('createPlayback — where clips play, and when a voice is done (agent text)', () => {
  it("audio answers the user's outlets of the clip's voice, never the virtual one", () => {
    const r = routing(); const playback = createPlayback(fakeGraph().graph, r.source);
    expect(playback.audio('speaker', 1, pcm(100))).toEqual([]);
    r.set({ speak: { other: true, me: true, them: true } });
    expect(playback.audio('speaker', 1, pcm(100))).toEqual(['me']);
    expect(playback.audio('participant', 2, pcm(100))).toEqual(['them']);
    expect(playback.audio('participant', 3, pcm(100), 'speaker')).toEqual(['me']);
    r.set({ faceToFace: true });
    expect(playback.audio('speaker', 4, pcm(100))).toEqual(['other']);
  });

  it('audio answers none for a clip it drops: Translation I hear off, or a row left unheard', () => {
    const r = routing(); const playback = createPlayback(fakeGraph().graph, r.source);
    r.set({ speak: { other: true, me: false, them: false } });
    expect(playback.audio('participant', 5, pcm(100))).toEqual([]);
    r.set({ speak: { other: true, me: false, them: true } });
    expect(playback.audio('participant', 5, pcm(100))).toEqual([]);
    expect(playback.audio('participant', 6, pcm(100))).toEqual(['them']);
  });

  it('audio answers none for a clip with no pcm: nothing plays', () => {
    const r = routing({ ...ROUTING, speak: { other: true, me: true, them: true } }); const playback = createPlayback(fakeGraph().graph, r.source);
    expect(playback.audio('speaker', 1, EMPTY_PCM)).toEqual([]);
    expect(playback.queues.speaker.pending).toBe(0);
  });

  it("onVoiceIdle: once a voice's last queued clip has played, not between clips that follow on", () => {
    const { graph, advance } = fakeGraph(); const playback = createPlayback(graph, routing().source);
    const idle: LegName[] = []; playback.onVoiceIdle((v) => idle.push(v));
    playback.audio('speaker', 1, pcm(100)); playback.audio('speaker', 1, pcm(100));
    advance(0.2); expect(idle).toEqual([]);
    advance(0.1); expect(idle).toEqual(['speaker']);
  });

  it('onVoiceIdle: a clear, Translation I hear switched off and a rebuilt context end what was queued (Review Focus 3)', () => {
    const { graph, reset } = fakeGraph(); const r = routing(); const playback = createPlayback(graph, r.source);
    const idle: LegName[] = []; playback.onVoiceIdle((v) => idle.push(v));
    playback.audio('participant', 1, pcm(100));
    r.set({ speak: { other: true, me: false, them: false } });
    playback.audio('speaker', 2, pcm(100)); reset();
    playback.audio('speaker', 3, pcm(100)); playback.clear();
    expect(idle).toEqual(['participant', 'speaker', 'speaker']);
  });

  it('onVoiceIdle: never for replay', () => {
    const { graph, advance } = fakeGraph(); const playback = createPlayback(graph, routing().source);
    const idle: LegName[] = []; playback.onVoiceIdle((v) => idle.push(v));
    playback.replay('speaker', translation(1, [{ pcm: pcm(100) }, { pcm: pcm(100) }]));
    advance(1);
    playback.replay('speaker', translation(2, [{ pcm: pcm(100) }]));
    playback.stopReplay();
    expect(idle).toEqual([]);
  });

  it('stops calling a listener once it unsubscribes', () => {
    const { graph } = fakeGraph(); const playback = createPlayback(graph, routing().source);
    const idle: LegName[] = []; const off = playback.onVoiceIdle((v) => idle.push(v));
    off();
    playback.audio('speaker', 1, pcm(100)); playback.audio('participant', 2, pcm(100));
    playback.clear();
    expect(idle).toEqual([]);
  });
});

describe('createPlayback — speed trimming (direct path)', () => {
  const tone = (ms: number) => new Int16Array(Math.round((SAMPLE_RATE * ms) / 1000)).fill(6000);
  const cat = (...parts: Int16Array[]) => {
    const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const seconds = (p: Int16Array) => p.length / SAMPLE_RATE;
  /** 600 ms of leading silence, then 100 ms of speech. */
  const lead = () => cat(pcm(600), tone(100));

  function trimming(enabled: () => boolean = () => true) {
    const { graph, plays, advance, reset } = fakeGraph();
    const clock = createVirtualClock(0);
    const playback = createPlayback(graph, routing().source, clock, { speed: () => (enabled() ? AUTO : SPEED_OFF) });
    return { playback, plays, advance, reset, clock };
  }

  it('plays 150 ms of a clip\'s 600 ms leading silence when enabled', () => {
    const { playback, plays } = trimming();
    playback.audio('speaker', 1, lead());
    expect(seconds(plays[0].pcm)).toBeCloseTo(0.25, 2);
  });

  it('hands the queue the very same pcm when disabled, and when no options are given', () => {
    const off = trimming(() => false);
    const clip = lead();
    off.playback.audio('speaker', 1, clip);
    expect(off.plays[0].pcm).toBe(clip);
    const { graph, plays } = fakeGraph();
    const plain = createPlayback(graph, routing().source);
    plain.audio('speaker', 1, clip);
    expect(plays[0].pcm).toBe(clip);
  });

  it('reads enabled() at each clip', () => {
    let on = false;
    const { playback, plays } = trimming(() => on);
    const clip = lead();
    playback.audio('speaker', 1, clip);
    on = true;
    playback.audio('speaker', 2, lead());
    on = false;
    const third = lead();
    playback.audio('speaker', 3, third);
    expect(plays[0].pcm).toBe(clip);
    // The queue still holds the first clip, so the leading run keeps the pause cap (350 ms) plus 100 ms of speech.
    expect(seconds(plays[1].pcm)).toBeCloseTo(0.45, 2);
    expect(plays[2].pcm).toBe(third);
  });

  it('carries a silent run across back-to-back clips, and clear() starts the next run fresh', () => {
    const { playback, plays } = trimming();
    playback.audio('speaker', 1, cat(tone(100), pcm(300)));
    // The queue is not idle: the 150 ms already kept count against this clip's leading silence (350 - 150 = 200 kept).
    playback.audio('speaker', 1, lead());
    expect(seconds(plays[1].pcm)).toBeCloseTo(0.3, 2);
    playback.clear();
    playback.audio('speaker', 2, lead());
    // Fresh run: the leading run keeps only the edge.
    expect(seconds(plays[2].pcm)).toBeCloseTo(0.25, 2);
  });

  it("keeps trimmer state per voice: the other voice's tail is not carried in", () => {
    const { playback, plays } = trimming();
    playback.audio('speaker', 1, cat(tone(100), pcm(300)));
    playback.audio('participant', 1, tone(100));
    playback.audio('participant', 1, lead());
    // The participant's run carries nothing, so its leading silence keeps the pause cap (350 ms) + 100 ms of speech.
    expect(seconds(plays[2].pcm)).toBeCloseTo(0.45, 2);
  });

  it('returns no outlets for a clip that trims to nothing, as for an empty one: nothing of it is queued', () => {
    const { graph, plays } = fakeGraph();
    const r = routing();
    r.set({ speak: { other: true, me: true, them: true } });
    const playback = createPlayback(graph, r.source, createVirtualClock(0), { speed: () => AUTO });
    expect(playback.audio('speaker', 1, tone(100))).toEqual(['me']);
    for (let i = 0; i < 4; i++) playback.audio('speaker', 1, pcm(100));
    // The carried silent run is at its cap: this clip keeps nothing.
    expect(playback.audio('speaker', 1, pcm(100))).toEqual([]);
    expect(plays).toHaveLength(5);
    expect(playback.audio('speaker', 1, new Int16Array(0))).toEqual([]);
  });

  it('does not wedge the voice-idle signal on clips that trim to empty', () => {
    const { playback, plays, advance } = trimming();
    const idle: string[] = [];
    playback.onVoiceIdle((v) => idle.push(v));
    playback.audio('speaker', 1, tone(100));
    // Not idle: five silent 100 ms clips grow the carried run to its cap; the last one keeps nothing.
    for (let i = 0; i < 5; i++) playback.audio('speaker', 1, pcm(100));
    expect(plays).toHaveLength(5);
    expect(playback.queues.speaker.pending).toBe(5);
    // The carried run advanced through the clip that kept nothing: the next clip's leading silence keeps none.
    playback.audio('speaker', 1, lead());
    expect(seconds(plays[5].pcm)).toBeCloseTo(0.1, 2);
    expect(idle).toEqual([]);
    advance(2);
    expect(idle).toEqual(['speaker']);
    expect(playback.queues.speaker.pending).toBe(0);
    // An empty pcm neither plays nor leaves the voice pending.
    playback.audio('speaker', 2, new Int16Array(0));
    expect(plays).toHaveLength(6);
    expect(idle).toEqual(['speaker']);
  });

  it('leaves the return value of audio() as the outlets of the voice', () => {
    const on = trimming();
    const { graph } = fakeGraph();
    const off = createPlayback(graph, routing().source);
    expect(on.playback.audio('speaker', 1, lead())).toEqual(off.audio('speaker', 1, lead()));
  });
});

describe('createPlayback — speed worker path', () => {
  const tone = (ms: number) => new Int16Array(Math.round((SAMPLE_RATE * ms) / 1000)).fill(6000);
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  type Call = { voice: LegName; clips: StretchClip[]; resolve(r: StretchReply): void; reject(e: Error): void };

  /** A stretch port the test answers by hand. */
  function scriptedPort() {
    const pushes: Call[] = [];
    const flushes: LegName[] = [];
    const resets: LegName[] = [];
    const port = {
      push: (voice: LegName, clips: StretchClip[]) => new Promise<StretchReply>((resolve, reject) => { pushes.push({ voice, clips, resolve, reject }); }),
      flush: (voice: LegName) => { flushes.push(voice); return new Promise<StretchReply>(() => {}); },
      reset: (voice: LegName) => { resets.push(voice); },
      dispose: vi.fn(),
    } satisfies StretchPort;
    return { port, pushes, flushes, resets };
  }
  const returned = (clips: StretchClip[]): StretchReply => ({
    clips: clips.map((c) => ({ id: c.id, samples: c.samples, rateMean: 1.2, rateMax: 1.2 })),
    holding: false, stretching: false, entering: false, entries: 1, exits: 0, starved: 0,
  });

  function stretching(enabled: () => boolean = () => true) {
    const { graph, plays, advance, reset } = fakeGraph();
    const r = routing();
    const s = scriptedPort();
    const clock = createVirtualClock(0);
    const playback = createPlayback(graph, r.source, clock, { speed: () => (enabled() ? AUTO : SPEED_OFF), stretcher: s.port });
    const idle: LegName[] = [];
    playback.onVoiceIdle((v) => idle.push(v));
    return { playback, graph, clock, plays, advance, reset, routing: r, ...s, idle };
  }
  /** The worker's reply bringing the clip back with no audio (a clip trimmed to nothing). */
  const emptied = (clips: StretchClip[]): StretchReply => ({
    ...returned([]),
    clips: clips.map((c) => ({ id: c.id, samples: new Float32Array(0), rateMean: 1, rateMax: 1 })),
  });

  it.each(['clear', 'a rebuilt context'] as const)('voice-idle waits for a clip in the worker, and %s ends it once; nothing of it plays afterwards', async (how) => {
    const t = stretching();
    t.playback.audio('speaker', 1, tone(3000));
    t.playback.audio('speaker', 2, tone(500));
    expect(t.pushes).toHaveLength(1);
    // The queue ran dry; the clip is still in the worker.
    t.advance(3.1);
    expect(t.playback.queues.speaker.pending).toBe(0);
    expect(t.idle).toEqual([]);
    if (how === 'clear') t.playback.clear(); else t.reset();
    expect(t.idle).toEqual(['speaker']);
    expect(t.resets).toEqual(['speaker']);
    t.pushes[0].resolve(returned(t.pushes[0].clips));
    await settle();
    expect(t.plays).toHaveLength(1);
    expect(t.idle).toEqual(['speaker']);
  });

  it('voice-idle: a clip sent to the worker from an empty queue holds the voice; a clear ends it once, and so does a reply that brings back no audio', async () => {
    const t = stretching();
    // Hinted and long enough to enter: it goes to the worker though nothing is queued.
    t.playback.audio('speaker', 1, tone(600), 'speaker', { hint: 1.5 });
    expect(t.pushes).toHaveLength(1);
    t.playback.clear();
    expect(t.idle).toEqual(['speaker']);
    t.playback.audio('speaker', 2, tone(600), 'speaker', { hint: 1.5 });
    expect(t.idle).toEqual(['speaker']);
    t.pushes[1].resolve(emptied(t.pushes[1].clips));
    await settle();
    expect(t.idle).toEqual(['speaker', 'speaker']);
    expect(t.plays).toHaveLength(0);
  });

  it('rests once the worker lets its last clip go, never while it holds one', async () => {
    const t = stretching();
    t.playback.audio('speaker', 1, tone(600), 'speaker', { hint: 1.5 });
    t.clock.advance(100);
    expect(t.graph.suspended).toBe(0);
    t.pushes[0].resolve(emptied(t.pushes[0].clips));
    await settle();
    t.clock.advance(QUIET_MS);
    expect(t.graph.suspended).toBe(1);
  });

  it('a worker that does not answer from an empty queue does not hold the voice for ever: its clip plays at 1×, then the graph rests', async () => {
    const t = stretching();
    t.playback.audio('speaker', 1, tone(600), 'speaker', { hint: 1.5 });
    t.clock.advance(QUIET_MS);
    expect(t.graph.suspended).toBe(0);
    expect(t.plays).toHaveLength(1);
    t.advance(5);
    t.clock.advance(QUIET_MS);
    expect(t.graph.suspended).toBe(1);
  });

  it('Translation I hear off while a participant clip is in the worker: idle once, its stretcher reset, its late reply dropped', async () => {
    const t = stretching();
    t.playback.audio('participant', 1, tone(3000));
    t.playback.audio('participant', 2, tone(500));
    expect(t.pushes.map((c) => c.voice)).toEqual(['participant']);
    t.routing.set({ speak: { other: true, me: false, them: false } });
    expect(t.idle).toEqual(['participant']);
    expect(t.resets).toEqual(['participant']);
    t.pushes[0].resolve(returned(t.pushes[0].clips));
    await settle();
    expect(t.plays.filter((p) => p.feed === 'participant')).toHaveLength(1);
    expect(t.idle).toEqual(['participant']);
  });

  it('setting off: the queue gets the very same pcm objects and the port is never called', () => {
    const t = stretching(() => false);
    const clips = [tone(3000), tone(500), pcm(700)];
    clips.forEach((clip, i) => t.playback.audio('speaker', i, clip));
    t.playback.clear();
    t.plays.forEach((p, i) => expect(p.pcm).toBe(clips[i]));
    expect([t.pushes, t.flushes, t.resets]).toEqual([[], [], []]);
  });

  it("passes the clip's facts to the stage, and exposes its clip reports and backlog", async () => {
    const t = stretching();
    const reports: ClipReport[] = [];
    t.playback.onClipReport((r) => reports.push(r));
    // A hinted clip at an empty queue goes to the worker: it is long enough to enter.
    expect(t.playback.audio('speaker', 1, tone(600), 'speaker', { hint: 1.5 })).toEqual([]);
    expect(t.pushes[0].clips[0].hint).toBe(1.5);
    expect(t.playback.backlogS('speaker')).toBeCloseTo(0.6, 6);
    t.pushes[0].resolve(returned(t.pushes[0].clips));
    await settle();
    expect(reports.map((r) => [r.key, r.rateMean])).toEqual([['speaker:1:0', 1.2]]);
    expect(t.playback.backlogS('speaker')).toBeCloseTo(0.6 + LEAD_S, 6);
  });

  it('dispose() disposes the stretcher', async () => {
    const t = stretching();
    await t.playback.dispose();
    expect(t.port.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('playback — how each clip ended', () => {
  const setup = (speed?: Parameters<typeof createPlayback>[3]) => {
    const fake = fakeGraph();
    const playback = createPlayback(fake.graph, { get: () => ROUTING, subscribe: () => () => {} }, createVirtualClock(0), speed);
    const ends: string[] = [];
    playback.onClipEnd((voice, key, how) => { ends.push(`${voice} ${key} ${how}`); });
    return { ...fake, playback, ends };
  };
  const pcm = () => new Int16Array(SAMPLE_RATE).fill(6000);

  it('says so for a clip that played, one with nothing to play, and those lost with a rebuilt output', () => {
    const { playback, ends, advance, reset } = setup();
    playback.audio('speaker', 1, new Int16Array(0));
    playback.audio('speaker', 2, pcm());
    advance(1.5);
    playback.audio('speaker', 3, pcm());
    playback.audio('speaker', 4, pcm());
    reset(2);
    expect(ends).toEqual(['speaker speaker:1:0 played', 'speaker speaker:2:0 played', 'speaker speaker:3:0 cut', 'speaker speaker:4:0 dropped']);
    // Queued on an output that never ran again: none of it was heard.
    playback.audio('speaker', 5, pcm());
    reset(1.5);
    expect(ends[4]).toBe('speaker speaker:5:0 dropped');
  });

  it('says dropped for a clip the output refused', () => {
    const { playback, ends } = setup();
    vi.spyOn(playback.queues.speaker as unknown as { enqueue(): unknown }, 'enqueue').mockImplementation(() => { throw new Error('no buffer'); });
    playback.audio('speaker', 1, pcm());
    expect(ends).toEqual(['speaker speaker:1:0 dropped']);
  });

  it('on a clear, ends what plays before what the stretch worker still holds', () => {
    const stretcher: StretchPort = { push: () => new Promise<StretchReply>(() => {}), flush: () => new Promise<StretchReply>(() => {}), reset: () => {}, dispose: () => {} };
    const { playback, ends, advance } = setup({ speed: () => AUTO, stretcher });
    for (let i = 0; i < 12; i++) playback.audio('speaker', i, pcm());
    advance(0.5);
    const queued = playback.queues.speaker.pending;
    expect(queued).toBeLessThan(12);
    playback.clear();
    expect(ends.map((e) => e.split(' ')[1])).toEqual(Array.from({ length: 12 }, (_, i) => `speaker:${i}:0`));
    expect(ends.map((e) => e.split(' ')[2])).toEqual(['cut', ...Array.from({ length: 11 }, () => 'dropped')]);
  });
});
