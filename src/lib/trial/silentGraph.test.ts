import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAD_S } from '../audio/clipQueue';
import { fakeTimeline } from '../audio/fakeTimeline';
import type { AudioGraph } from '../audio/graph';
import { createPlayback, type RoutingSource } from '../audio/playback';
import type { RoutingSettings } from '../audio/routes';
import type { PlaybackSpeed } from '../audio/speed/setting';
import type { ClipReport } from '../audio/speed/stage';
import { SAMPLE_RATE } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { createSilentGraph } from './silentGraph';

const LEAD_MS = LEAD_S * 1000;
/** Samples per millisecond. */
const MS = SAMPLE_RATE / 1000;

/** `ms` of samples counting up from `from`, so that a cut shows where it fell. */
const ramp = (ms: number, from = 1) => Int16Array.from({ length: ms * MS }, (_, i) => from + (i % 20_000));

const ROUTING: RoutingSettings = {
  meeting: true,
  faceToFace: false,
  speak: { other: true, me: false, them: true },
  passthrough: { on: true, ratio: 0.2 },
  sinks: { other: {}, me: {}, them: {} },
};
const routing: RoutingSource = { get: () => ROUTING, subscribe: () => () => {} };

beforeEach(() => {
  // Any output would need one.
  vi.stubGlobal('AudioContext', class { constructor() { throw new Error('a trial opened an audio output'); } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('createSilentGraph', () => {
  it.each<PlaybackSpeed>([
    { mode: 'fixed', max: 1.5, fixed: 1 },
    { mode: 'auto', max: 1.5, fixed: 1 },
  ])("the app's playback schedules the same on it as on a real timeline ($mode speed)", (speed) => {
    /** A 300 ms tone with `quietMs` of silence inside: auto speed trims it, by whether the voice is idle. */
    const speech = (quietMs: number) => Int16Array.from({ length: (300 + quietMs) * MS }, (_, i) =>
      i >= 150 * MS && i < (150 + quietMs) * MS ? 0 : Math.round(8000 * Math.sin(i / 9)));
    const script = [
      { at: 10, voice: 'speaker', pcm: speech(900) },
      { at: 20, voice: 'speaker', pcm: speech(0) },
      { at: 60, voice: 'participant', pcm: speech(1234) },
      { at: 1490, voice: 'speaker', pcm: speech(333) },
      { at: 4000, voice: 'speaker', pcm: speech(0) },
      // Dropped with everything else 90 ms later.
      { at: 4010, voice: 'participant', pcm: speech(700) },
      { at: 4200, voice: 'speaker', pcm: speech(700) },
    ] as const;
    const CLEAR_AT = 4100;

    const run = (on: 'silent' | 'fake') => {
      const clock = createVirtualClock();
      const silent = createSilentGraph(clock);
      const fakes: ReturnType<typeof fakeTimeline>[] = [];
      const graph: AudioGraph = on === 'silent' ? silent.graph : {
        ...silent.graph,
        timeline: () => {
          const fake = fakeTimeline();
          fakes.push(fake);
          return fake.timeline;
        },
      };
      const playback = createPlayback(graph, routing, clock, { speed: () => speed });
      const reports: ClipReport[] = [];
      const ends: string[] = [];
      playback.onClipReport((r) => reports.push(r));
      playback.onClipEnd((_voice, key, how) => ends.push(`${key} ${how}`));
      for (let ms = 0; ms < 7000; ms += 10) {
        script.forEach((clip, ref) => {
          if (clip.at === ms) playback.audio(clip.voice, ref, clip.pcm);
        });
        if (ms === CLEAR_AT) playback.clear();
        clock.advance(10);
        for (const fake of fakes) fake.advance(0.01);
      }
      return { endAt: reports.map((r) => r.endAt), ends };
    };

    const silent = run('silent');
    const fake = run('fake');
    expect(silent.endAt).toHaveLength(script.length);
    silent.endAt.forEach((endAt, i) => expect(endAt).toBeCloseTo(fake.endAt[i], 6));
    expect(silent.ends).toEqual(fake.ends);
  });

  it('keeps what each feed plays, at its time on the run clock, and nothing of a replay', () => {
    const clock = createVirtualClock(5000);
    const { graph, played } = createSilentGraph(clock);
    for (const feed of ['speaker', 'participant', 'passthrough', 'replay'] as const) {
      const timeline = graph.timeline(feed);
      expect(timeline.now()).toBe(5);
      timeline.play(ramp(100), 5.25, () => {});
    }
    clock.advance(1000);
    expect(played()).toEqual((['speaker', 'participant', 'passthrough'] as const).map((feed) => ({ feed, atMs: 5250, pcm: ramp(100) })));
  });

  it('says a clip ended once, later than play() and when it has played out', () => {
    const clock = createVirtualClock();
    const { graph } = createSilentGraph(clock);
    const ended = vi.fn();
    const stop = graph.timeline('speaker').play(ramp(100), 0.5, ended);
    clock.advance(599);
    expect(ended).not.toHaveBeenCalled();
    clock.advance(2);
    expect(ended).toHaveBeenCalledTimes(1);
    stop();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('plays a clip whose start has passed at once and whole, as Web Audio does', () => {
    const clock = createVirtualClock(1000);
    const { graph, played } = createSilentGraph(clock);
    const ended = vi.fn();
    graph.timeline('speaker').play(ramp(100), 0.2, ended);
    expect(ended).not.toHaveBeenCalled();
    clock.advance(99);
    expect(ended).not.toHaveBeenCalled();
    clock.advance(2);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(played()).toEqual([{ feed: 'speaker', atMs: 1000, pcm: ramp(100) }]);
  });

  it('a stopped clip keeps only what had played', () => {
    const clock = createVirtualClock();
    const { graph, played } = createSilentGraph(clock);
    const ended = vi.fn();
    const stop = graph.timeline('speaker').play(ramp(500), 0.05, ended);
    clock.advance(50 + 120);
    stop();
    expect(ended).toHaveBeenCalledTimes(1);
    stop();
    clock.advance(1000);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
    expect(played()).toEqual([{ feed: 'speaker', atMs: 50, pcm: ramp(120) }]);
    // The rest of it is let go, not only hidden.
    expect(played()[0].pcm.buffer.byteLength).toBe(120 * MS * 2);
  });

  it("a cleared queue's later clips are not in played()", () => {
    const clock = createVirtualClock();
    const { graph, played } = createSilentGraph(clock);
    const playback = createPlayback(graph, routing, clock);
    playback.audio('speaker', 1, ramp(200));
    playback.audio('speaker', 2, ramp(200));
    clock.advance(LEAD_MS + 80);
    playback.clear();
    clock.advance(1000);
    expect(played().map((c) => [c.feed, c.pcm.length])).toEqual([['speaker', 80 * MS]]);
  });

  it('read while clips play, gives what has been heard so far', () => {
    const clock = createVirtualClock();
    const { graph, played } = createSilentGraph(clock);
    graph.timeline('speaker').play(ramp(200), 0.05, () => {});
    graph.timeline('speaker').play(ramp(200), 0.25, () => {});
    expect(played()).toEqual([]);
    clock.advance(100);
    expect(played()).toEqual([{ feed: 'speaker', atMs: 50, pcm: ramp(50) }]);
    clock.advance(1000);
    expect(played().map((c) => c.pcm.length)).toEqual([200 * MS, 200 * MS]);
  });

  it('keeps its own copy of a clip: the microphone chunk may be transferred afterwards', () => {
    const clock = createVirtualClock();
    const { graph, played } = createSilentGraph(clock);
    const chunk = ramp(100);
    graph.timeline('passthrough').play(chunk, 0, () => {});
    structuredClone(chunk.buffer, { transfer: [chunk.buffer] });
    clock.advance(200);
    expect(played()[0].pcm).toEqual(ramp(100));
  });

  it('clear() forgets every clip, also one still playing, which ends all the same; an earlier played() keeps its clips', () => {
    const clock = createVirtualClock();
    const { graph, played, clear } = createSilentGraph(clock);
    const ended = vi.fn();
    graph.timeline('speaker').play(ramp(100), 0, () => {});
    const stop = graph.timeline('speaker').play(ramp(100), 0.1, ended);
    clock.advance(150);
    const before = played();
    clear();
    expect(played()).toEqual([]);
    expect(before).toHaveLength(2);
    stop();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(played()).toEqual([]);
  });

  it('route, setSinks, meter and playOnce touch nothing', async () => {
    const clock = createVirtualClock();
    const { graph, played } = createSilentGraph(clock);
    graph.route([{ from: 'speaker', to: 'virtual', gain: 1 }]);
    await graph.setSinks({ virtual: 'cable', other: { device: 'a' }, me: { device: 'b' }, them: {} });
    expect(graph.meter('virtual')).toBeNull();
    const shot = graph.playOnce(new Float32Array(2400), SAMPLE_RATE);
    await shot.ended;
    shot.stop();
    await graph.resume();
    await graph.suspend();
    await graph.close();
    clock.advance(1000);
    expect(graph.ttsTap.read()).toHaveLength(0);
    expect(played()).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});
