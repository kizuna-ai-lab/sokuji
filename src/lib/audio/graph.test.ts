import { describe, it, expect, vi } from 'vitest';
import { createVirtualClock } from '../contract/clock';
import { LEAD_S } from './clipQueue';
import {
  FakeAudioContext, FakeSink, FakeWorkletNode, reaches, type FakeBufferSource, type FakeGain, type FakeNode,
} from './fakeWebAudio';
import { CLOSE_WAIT_MS, createAudioGraph, MAX_REBUILDS, OUTPUT_REST_MS, RESUME_DEADLINE_MS, SINK_SWITCH_DEADLINE_MS } from './graph';
import { createPlayback, type RoutingSource } from './playback';
import type { Outlet } from './routes';

const reportWarningSpy = vi.hoisted(() => vi.fn());
const reportErrorSpy = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/report')>();
  return { ...actual, reportWarning: reportWarningSpy, reportError: reportErrorSpy };
});

async function setup(virtual: 'device' | 'tabs' | 'none' = 'device') {
  const ctx = new FakeAudioContext();
  const sinks: FakeSink[] = [];
  const buses: Outlet[] = [];
  const taps: FakeWorkletNode[] = [];
  const sent: Float32Array[] = [];
  const graph = await createAudioGraph({
    context: ctx.asContext(),
    addTapModule: async () => {},
    createTapNode: (_context, chunk) => {
      const node = new FakeWorkletNode('pcm-tap-processor', chunk);
      taps.push(node);
      return node as unknown as AudioWorkletNode;
    },
    createSink: (stream, bus) => {
      const sink = new FakeSink(stream);
      sinks.push(sink);
      buses.push(bus);
      return sink;
    },
    virtual: virtual === 'tabs' ? { kind: 'tabs', send: (chunk) => { sent.push(chunk); } } : { kind: virtual },
  });
  // One element per outlet, in OUTLET_NAMES order, then the virtual one (Electron).
  const [other, me, them, virtualSink] = sinks;
  /** Sinks for one outlet device, the others following the browser default. */
  const on = (device: string | undefined, virtual?: string) => ({ virtual, other: {}, me: { device }, them: {} });
  const destinationOf = (sink: FakeSink): FakeNode => ctx.destinations.find((d) => d.stream === sink.srcObject)!;
  /** Plays a clip into a feed; returns its source node. */
  const clip = (feed: 'speaker' | 'participant' | 'replay' | 'passthrough'): FakeBufferSource => {
    graph.timeline(feed).play(new Int16Array(2400), 0, () => {});
    return ctx.sources[ctx.sources.length - 1];
  };
  return { ctx, graph, sinks, buses, other, me, them, virtualSink, on, taps, sent, destinationOf, clip };
}

describe('createAudioGraph — routes', () => {
  it("sends the speaker's translation only where the edges say", async () => {
    const { graph, me, virtualSink, destinationOf, clip } = await setup();
    graph.route([{ from: 'speaker', to: 'virtual', gain: 1 }]);
    const source = clip('speaker');
    expect(reaches(source, destinationOf(virtualSink))).toBe(true);
    expect(reaches(source, destinationOf(me))).toBe(false);
    graph.route([{ from: 'speaker', to: 'me', gain: 1 }]);
    expect(reaches(source, destinationOf(virtualSink))).toBe(false);
    expect(reaches(source, destinationOf(me))).toBe(true);
  });

  it('applies a diff: a changed gain is updated in place, a missing edge is disconnected', async () => {
    const { graph, clip } = await setup();
    const feed = [...clip('passthrough').outputs][0];
    const edge = () => [...feed.outputs][0] as FakeGain;
    graph.route([{ from: 'passthrough', to: 'virtual', gain: 0.2 }]);
    const first = edge();
    expect(first.gain.value).toBe(0.2);
    graph.route([{ from: 'passthrough', to: 'virtual', gain: 0.4 }]);
    expect(edge()).toBe(first);
    expect(first.gain.value).toBe(0.4);
    graph.route([]);
    expect(feed.outputs.size).toBe(0);
  });

  it('ignores an edge to a bus this platform lacks (the web build has no virtual device)', async () => {
    const { graph, sinks, me, destinationOf, clip } = await setup('none');
    expect(sinks).toHaveLength(3);
    graph.route([{ from: 'speaker', to: 'virtual', gain: 1 }]);
    expect(reaches(clip('speaker'), destinationOf(me))).toBe(false);
  });

  it("sends the extension's virtual bus to the tabs", async () => {
    const { graph, taps, sent, clip } = await setup('tabs');
    // The tts tap is created first, then the virtual bus's.
    const virtualTap = taps[1];
    graph.route([{ from: 'speaker', to: 'virtual', gain: 1 }]);
    expect(reaches(clip('speaker'), virtualTap)).toBe(true);
    virtualTap.emit(Float32Array.of(0.5));
    expect(sent).toEqual([Float32Array.of(0.5)]);
  });

  it('routes the passthrough feed into the meeting at its ratio', async () => {
    const { graph, virtualSink, destinationOf, clip } = await setup();
    graph.route([{ from: 'passthrough', to: 'virtual', gain: 0.3 }]);
    expect(reaches(clip('passthrough'), destinationOf(virtualSink))).toBe(true);
  });

  it('puts a panner in an outlet\'s path only while it has a channel, and re-wires it from panned to centred and back (Review Focus 2)', async () => {
    const { ctx, graph, other, destinationOf, clip } = await setup();
    graph.route([{ from: 'speaker', to: 'other', gain: 1 }]);
    const source = clip('speaker');
    // Centred: no panner between the bus and its stream.
    expect(ctx.panners.map((p) => p.pan.value)).toEqual([0, 0, 0]);
    expect(ctx.panners.every((p) => p.outputs.size === 0)).toBe(true);
    expect(reaches(source, destinationOf(other))).toBe(true);
    await graph.setSinks({ other: { pan: 1 }, me: {}, them: {} });
    expect(ctx.panners[0].pan.value).toBe(1);
    expect(reaches(source, ctx.panners[0])).toBe(true);
    expect(reaches(ctx.panners[0], destinationOf(other))).toBe(true);
    await graph.setSinks({ other: {}, me: {}, them: {} });
    expect(ctx.panners[0].outputs.size).toBe(0);
    expect(reaches(source, destinationOf(other))).toBe(true);
    expect(reaches(source, ctx.panners[0])).toBe(false);
  });

  it('pans each outlet on its own, and keeps a pan across an unchanged setSinks', async () => {
    const { ctx, graph } = await setup();
    await graph.setSinks({ other: { pan: 1 }, me: {}, them: { pan: -1 } });
    expect(ctx.panners.map((p) => p.pan.value)).toEqual([1, 0, -1]);
    expect(ctx.panners[1].outputs.size).toBe(0);
    await graph.setSinks({ other: { pan: 1 }, me: {}, them: { pan: -1 } });
    expect(ctx.panners[0].outputs.size).toBe(1);
    expect(ctx.panners[2].outputs.size).toBe(1);
  });

  it('re-pans an outlet from one ear to the other without leaving the old wiring behind (the swap)', async () => {
    const { ctx, graph, other, destinationOf, clip } = await setup();
    graph.route([{ from: 'speaker', to: 'other', gain: 1 }]);
    const source = clip('speaker');
    await graph.setSinks({ other: { pan: 1 }, me: {}, them: {} });
    await graph.setSinks({ other: { pan: -1 }, me: {}, them: {} });
    expect(ctx.panners[0].pan.value).toBe(-1);
    expect(reaches(source, ctx.panners[0])).toBe(true);
    expect(reaches(ctx.panners[0], destinationOf(other))).toBe(true);
    // One panner, in the path exactly once: the bus feeds it, it feeds the stream.
    expect(ctx.panners[0].outputs.size).toBe(1);
    expect(ctx.panners).toHaveLength(3);
  });
});

describe('createAudioGraph — outputs', () => {
  it('tells createSink which bus each output is for', async () => {
    const { buses } = await setup('device');
    expect(buses).toEqual(['other', 'me', 'them', 'virtual']);
  });

  it('plays every outlet element from the start, each on its own device', async () => {
    const { graph, other, me, them } = await setup();
    expect([other.paused, me.paused, them.paused]).toEqual([false, false, false]);
    await graph.setSinks({ other: { device: 'usb' }, me: { device: 'airpods' }, them: { device: 'airpods' } });
    expect([other.sinkId, me.sinkId, them.sinkId]).toEqual(['usb', 'airpods', 'airpods']);
  });

  it('plays the me element from the start, on the monitor device once one is set', async () => {
    const { graph, me, on } = await setup();
    expect(me.paused).toBe(false);
    await graph.setSinks(on('monitor-1'));
    expect(me.sinkId).toBe('monitor-1');
  });

  it('retries a monitor device whose switch failed once it is asked for again', async () => {
    const { graph, me, on } = await setup();
    let fail = true;
    me.setSinkId = async (id: string) => {
      if (fail) throw new Error('NotFoundError');
      me.sinkId = id;
    };
    await graph.setSinks(on('monitor-1'));
    expect(me.sinkId).toBe('');
    expect(me.paused).toBe(false);
    fail = false;
    await graph.setSinks(on('monitor-1'));
    expect(me.sinkId).toBe('monitor-1');
  });

  it('keeps the virtual element silent until it points at a virtual device, and silent again without one', async () => {
    const { graph, virtualSink, on } = await setup();
    expect(virtualSink.paused).toBe(true);
    await graph.setSinks(on(undefined, 'cable-1'));
    expect(virtualSink.sinkId).toBe('cable-1');
    expect(virtualSink.paused).toBe(false);
    await graph.setSinks(on(undefined, undefined));
    expect(virtualSink.paused).toBe(true);
  });

  it('keeps the virtual element silent when pointing it at its device fails', async () => {
    const { graph, virtualSink, on } = await setup();
    virtualSink.setSinkId = async () => { throw new Error('NotFoundError'); };
    await graph.setSinks(on(undefined, 'cable-1'));
    expect(virtualSink.paused).toBe(true);
  });

  it('the virtual element does not start while its device switch is pending, even when resumed', async () => {
    const { graph, virtualSink, on } = await setup();
    let resolveSwitch!: () => void;
    virtualSink.setSinkId = (id: string) => new Promise<void>((resolve) => {
      resolveSwitch = () => { virtualSink.sinkId = id; resolve(); };
    });
    const switching = graph.setSinks(on(undefined, 'cable-1'));
    await graph.resume();
    expect(virtualSink.paused).toBe(true);
    resolveSwitch();
    await switching;
    expect(virtualSink.paused).toBe(false);
    expect(virtualSink.sinkId).toBe('cable-1');
  });

  it('a virtual element that cannot choose its device never plays', async () => {
    const { graph, virtualSink, on } = await setup();
    (virtualSink as { setSinkId?: unknown }).setSinkId = undefined;
    await graph.setSinks(on(undefined, 'cable-1'));
    await graph.resume();
    expect(virtualSink.paused).toBe(true);
  });

  /** Lets every queued microtask and resolved promise run. */
  const settle = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

  // Each case lets the first switch start (`settle`) before asking for the next:
  // a request overtaken in the same tick never reaches the element at all.

  it('switches one device at a time per bus, and skips a switch a newer one overtook before its turn', async () => {
    const { graph, me, on } = await setup();
    const calls: string[] = [];
    const land: Array<() => void> = [];
    me.setSinkId = (id: string) => {
      calls.push(id);
      return new Promise<void>((resolve) => { land.push(() => { me.sinkId = id; resolve(); }); });
    };
    const first = graph.setSinks(on('monitor-a'));
    await settle();
    const second = graph.setSinks(on('monitor-b'));
    const third = graph.setSinks(on('monitor-c'));
    await settle();
    // monitor-b and monitor-c wait for monitor-a: no two switches overlap on one element.
    expect(calls).toEqual(['monitor-a']);
    land.shift()!();
    await first;
    await settle();
    // monitor-b was overtaken by monitor-c before its turn: it never reaches the element.
    expect(calls).toEqual(['monitor-a', 'monitor-c']);
    land.shift()!();
    await Promise.all([second, third]);
    expect(me.sinkId).toBe('monitor-c');
    // monitor-a settled within its turn, so nothing switches again.
    await settle();
    expect(calls).toEqual(['monitor-a', 'monitor-c']);
  });

  it("a stale switch's failure neither forgets nor pauses the newer selection", async () => {
    const { graph, virtualSink, on } = await setup();
    const outcome: Record<string, { ok: () => void; fail: () => void }> = {};
    virtualSink.setSinkId = (id: string) => new Promise<void>((resolve, reject) => {
      outcome[id] = { ok: () => { virtualSink.sinkId = id; resolve(); }, fail: () => reject(new Error('NotFoundError')) };
    });
    reportWarningSpy.mockClear();
    const first = graph.setSinks(on(undefined, 'cable-1'));
    await settle();
    const second = graph.setSinks(on(undefined, 'cable-2'));
    outcome['cable-1'].fail();
    await first;
    await settle();
    // The newer switch ran after the stale one settled, and was not given up.
    expect(outcome['cable-2']).toBeDefined();
    outcome['cable-2'].ok();
    await second;
    expect(virtualSink.sinkId).toBe('cable-2');
    expect(virtualSink.paused).toBe(false);
    // The device the user moved away from is not worth a line in the panel.
    expect(reportWarningSpy).not.toHaveBeenCalled();
  });

  it('turning the virtual output off while a switch is pending keeps it silent when that switch lands', async () => {
    const { graph, virtualSink, on } = await setup();
    let land!: () => void;
    virtualSink.setSinkId = (id: string) => new Promise<void>((resolve) => { land = () => { virtualSink.sinkId = id; resolve(); }; });
    const first = graph.setSinks(on(undefined, 'cable-1'));
    await settle();
    await graph.setSinks(on(undefined, undefined));
    land();
    await first;
    await graph.resume();
    expect(virtualSink.paused).toBe(true);
  });

  it('a switch landing or still queued at close() neither reaches nor starts the element', async () => {
    const { graph, me, on } = await setup();
    const calls: string[] = [];
    const land: Array<() => void> = [];
    me.setSinkId = (id: string) => {
      calls.push(id);
      return new Promise<void>((resolve) => { land.push(() => { me.sinkId = id; resolve(); }); });
    };
    const first = graph.setSinks(on('monitor-a'));
    await settle();
    const second = graph.setSinks(on('monitor-b'));
    const closed = graph.close();
    for (const release of land.splice(0)) release();
    await settle();
    expect(calls).toEqual(['monitor-a']);
    // Whatever did reach the element lands too, so a regression fails above instead of hanging here.
    for (const release of land.splice(0)) release();
    await Promise.all([first, second, closed]);
    expect(me.paused).toBe(true);
  });

  it('ignores an interrupted play() (AbortError), but reports any other failure to start', async () => {
    const { graph, me } = await setup();
    reportWarningSpy.mockClear();
    me.pause();
    me.play = async () => { throw new DOMException('interrupted', 'AbortError'); };
    await graph.resume();
    expect(reportWarningSpy.mock.calls.some(([, message]) => String(message).includes('did not start'))).toBe(false);
    me.pause();
    me.play = async () => { throw new Error('NotAllowedError'); };
    await graph.resume();
    expect(reportWarningSpy.mock.calls.some(([, message]) => String(message).includes('did not start'))).toBe(true);
  });

  it('resume() resumes a suspended context and restarts a paused me element', async () => {
    const { ctx, graph, me, virtualSink } = await setup();
    ctx.state = 'suspended';
    me.pause();
    await graph.resume();
    expect(ctx.resumed).toBe(1);
    expect(me.paused).toBe(false);
    expect(virtualSink.paused).toBe(true);
  });

  it('resume() reports a context that will not resume instead of rejecting', async () => {
    const { ctx, graph } = await setup();
    ctx.state = 'suspended';
    ctx.resume = async () => { throw new Error('InvalidStateError'); };
    await expect(graph.resume()).resolves.toBeUndefined();
  });

  it('close() pauses the outputs and closes the context', async () => {
    const { ctx, graph, me } = await setup();
    await graph.close();
    expect(me.paused).toBe(true);
    expect(me.srcObject).toBeNull();
    expect(ctx.closed).toBe(1);
  });

  it('closes once, however often it is asked', async () => {
    const { ctx, graph } = await setup();
    await Promise.all([graph.close(), graph.close()]);
    expect(ctx.closed).toBe(1);
  });

  it('suspend() pauses a running context, and does nothing to one already suspended', async () => {
    const { ctx, graph } = await setup();
    await graph.suspend();
    expect(ctx.state).toBe('suspended');
    expect(ctx.suspended).toBe(1);
    await graph.suspend();
    expect(ctx.suspended).toBe(1);
  });

  it('a resume while a suspend is still in flight leaves the context running', async () => {
    const { ctx, graph } = await setup();
    const suspending = graph.suspend();
    const resuming = graph.resume();
    await Promise.all([suspending, resuming]);
    expect(ctx.state).toBe('running');
    expect(ctx.resumed).toBe(1);
  });

  it('suspend() reports a context that will not suspend instead of rejecting', async () => {
    const { ctx, graph } = await setup();
    ctx.suspend = async () => { throw new Error('InvalidStateError'); };
    await expect(graph.suspend()).resolves.toBeUndefined();
  });

  it('reports an output that will not start once per failing streak, not per chunk', async () => {
    const { graph, me } = await setup();
    reportWarningSpy.mockClear();
    me.pause();
    me.play = () => Promise.reject(new DOMException('blocked', 'NotAllowedError'));
    await graph.resume();
    await graph.resume();
    await graph.resume();
    expect(reportWarningSpy.mock.calls.filter(([, message]) => String(message).includes('did not start'))).toHaveLength(1);
  });
});

describe('createAudioGraph — the tts tap', () => {
  it('hears the translated speech whatever the routes, and not the preview or passthrough', async () => {
    const { ctx, graph, taps, clip } = await setup();
    const ttsTap = taps[0];
    expect(reaches(clip('speaker'), ttsTap)).toBe(true);
    expect(reaches(clip('participant'), ttsTap)).toBe(true);
    expect(reaches(clip('replay'), ttsTap)).toBe(true);
    graph.playOnce(new Float32Array(10), 48000);
    expect(reaches(ctx.sources[ctx.sources.length - 1], ttsTap)).toBe(false);
    expect(reaches(clip('passthrough'), ttsTap)).toBe(false);
  });

  it('hands the reader what the worklet posts', async () => {
    const { graph, taps } = await setup();
    taps[0].emit(Float32Array.of(0.5, 0.25));
    taps[0].emit(Float32Array.of(0.125));
    expect([...graph.ttsTap.read()]).toEqual([0.5, 0.25, 0.125]);
  });

  it('asks the worklet for 100 ms chunks, and pulls both taps through a muted path', async () => {
    const { ctx, taps } = await setup('tabs');
    expect(taps.map((t) => t.chunk)).toEqual([2400, 2400]);
    for (const tap of taps) expect(reaches(tap, ctx.destination)).toBe(true);
  });
});

describe('createAudioGraph — meters', () => {
  it('meter(bus) connects an analyser from the bus to the destination (the muted path)', async () => {
    const { ctx, graph, clip } = await setup();
    const meter = graph.meter('me');
    expect(meter).not.toBeNull();
    graph.route([{ from: 'speaker', to: 'me', gain: 1 }]);
    const source = clip('speaker');
    expect(reaches(source, ctx.analysers[0])).toBe(true);
  });

  it('is null where the platform lacks the bus', async () => {
    const { graph } = await setup('none');
    expect(graph.meter('virtual')).toBeNull();
    expect(graph.meter('me')).not.toBeNull();
  });

  it('returns the same object and one analyser however often it is asked', async () => {
    const { ctx, graph } = await setup();
    const first = graph.meter('me');
    const second = graph.meter('me');
    expect(second).toBe(first);
    expect(ctx.analysers).toHaveLength(1);
  });

  it("reads the analyser's level, scaled to 0-1", async () => {
    const { ctx, graph } = await setup();
    const meter = graph.meter('me')!;
    ctx.analysers[0].level = 0.5;
    expect([...meter.read()]).toEqual(new Array(16).fill(Math.fround(128 / 255)));
  });
});

describe('createAudioGraph — clips', () => {
  it('writes a clip at 24 kHz, and ends it once: on its end, or on stop', async () => {
    const { ctx, graph } = await setup();
    let ended = 0;
    graph.timeline('speaker').play(Int16Array.of(16384, -16384), 0, () => { ended += 1; });
    const source = ctx.sources[0];
    expect(source.buffer!.sampleRate).toBe(24000);
    expect([...source.buffer!.getChannelData(0)]).toEqual([0.5, -0.5]);
    ctx.advance(1);
    expect(ended).toBe(1);
    const stop = graph.timeline('speaker').play(new Int16Array(24000), 5, () => { ended += 1; });
    stop();
    stop();
    ctx.advance(10);
    expect(ended).toBe(2);
    expect(ctx.sources[1].stopped).toBe(true);
  });

  it('plays a one-shot at its own rate and resolves when it ends', async () => {
    const { ctx, graph } = await setup();
    const shot = graph.playOnce(new Float32Array(4800), 48000);
    expect(ctx.sources[0].buffer!.sampleRate).toBe(48000);
    ctx.advance(0.2);
    await expect(shot.ended).resolves.toBeUndefined();
  });

  it('plays a one-shot on the preview feed with no panner of its own: the outlet pans it', async () => {
    const { ctx, graph } = await setup();
    const before = ctx.panners.length;
    const shot = graph.playOnce(new Float32Array(240), 24_000);
    expect(ctx.panners).toHaveLength(before);
    shot.stop();
    await shot.ended;
  });

  it("says how much of a one-shot has played, on the context's own clock and no more than its length", async () => {
    const { ctx, graph } = await setup();
    ctx.advance(3);
    const shot = graph.playOnce(new Float32Array(24_000), 24_000);
    expect(shot.playedS()).toBe(0);
    ctx.advance(0.25);
    expect(shot.playedS()).toBeCloseTo(0.25);
    ctx.advance(5);
    expect(shot.playedS()).toBe(1);
  });

  it('a one-shot that was stopped keeps how much of it had played', async () => {
    const { ctx, graph } = await setup();
    const shot = graph.playOnce(new Float32Array(24_000), 24_000);
    ctx.advance(0.25);
    shot.stop();
    ctx.advance(5);
    expect(shot.playedS()).toBeCloseTo(0.25);
  });

  it('an empty one-shot has ended already and plays nothing', async () => {
    const { ctx, graph } = await setup();
    await expect(graph.playOnce(new Float32Array(0), 48000).ended).resolves.toBeUndefined();
    expect(ctx.sources).toHaveLength(0);
  });
});

/** A virtual clock that also counts its timers still pending: neither fired nor cancelled. */
function countingClock() {
  const clock = createVirtualClock(0);
  let pending = 0;
  return {
    now: clock.now,
    advance: clock.advance,
    setTimeout(fn: () => void, ms: number): () => void {
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        pending -= 1;
      };
      pending += 1;
      const cancel = clock.setTimeout(() => { settle(); fn(); }, ms);
      return () => { settle(); cancel(); };
    },
    get pending() { return pending; },
  };
}

async function setupRecovering({ replace = true, virtual = 'device' }: { replace?: boolean; virtual?: 'device' | 'tabs' } = {}) {
  const first = new FakeAudioContext();
  const contexts = [first];
  const clock = countingClock();
  const sinks: FakeSink[] = [];
  /** Every tap node with the context it was made on: per context, the tts tap first, then the tabs bus's. */
  const taps: Array<{ ctx: AudioContext; node: FakeWorkletNode }> = [];
  const sent: Float32Array[] = [];
  /** How the next replacement goes: its construction throws, its module load rejects or waits for `release()`, or `onNew` alters it. */
  const control = {
    failReplace: false,
    failModule: false,
    hold: false,
    release: () => {},
    onNew: undefined as ((ctx: FakeAudioContext) => void) | undefined,
  };
  const graph = await createAudioGraph({
    context: first.asContext(),
    addTapModule: async () => {
      if (control.failModule) throw new Error('module not found');
      if (control.hold) await new Promise<void>((resolve) => { control.release = resolve; });
    },
    createTapNode: (ctx, chunk) => {
      const node = new FakeWorkletNode('pcm-tap-processor', chunk);
      taps.push({ ctx, node });
      return node as unknown as AudioWorkletNode;
    },
    createSink: (stream) => {
      const sink = new FakeSink(stream);
      sinks.push(sink);
      return sink;
    },
    virtual: virtual === 'tabs' ? { kind: 'tabs', send: (chunk) => { sent.push(chunk); } } : { kind: 'device' },
    clock,
    ...(replace
      ? {
          replaceContext: () => {
            if (control.failReplace) throw new Error('no output device');
            const next = new FakeAudioContext();
            control.onNew?.(next);
            contexts.push(next);
            return next.asContext();
          },
        }
      : {}),
  });
  const [other, me, them, virtualSink] = sinks;
  /** Sinks for one outlet device, the others following the browser default. */
  const on = (device: string | undefined, virtual?: string) => ({ virtual, other: {}, me: { device }, them: {} });
  /** The stream destination a sink plays, on the given context (undefined when it plays another context's). */
  const destinationOn = (ctx: FakeAudioContext, sink: FakeSink): FakeNode | undefined =>
    ctx.destinations.find((d) => d.stream === sink.srcObject);
  const tapsOn = (ctx: FakeAudioContext) => taps.filter((t) => t.ctx === ctx.asContext()).map((t) => t.node);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { first, contexts, clock, graph, sinks, other, me, them, virtualSink, on, sent, control, destinationOn, tapsOn, flush };
}

/** Wedges a context (the newest by default) so that resuming it never lands, and lets the watch run its course. */
async function wedgeFor(
  { contexts, clock, flush }: Pick<Awaited<ReturnType<typeof setupRecovering>>, 'contexts' | 'clock' | 'flush'>,
  ctx: FakeAudioContext = contexts[contexts.length - 1],
) {
  ctx.stuck = true;
  ctx.wedge();
  clock.advance(1_750);
  await flush();
}

const withKey = (spy: typeof reportWarningSpy, key: string) =>
  spy.mock.calls.filter(([, , options]) => (options as { dedupeKey?: string } | undefined)?.dedupeKey === key);
const rebuildWarnings = () => withKey(reportWarningSpy, 'graph:rebuild');
const rebuildFailures = () => withKey(reportErrorSpy, 'graph:rebuild-failed');

describe('createAudioGraph — a wedged context (#246)', () => {
  it('rebuilds a context left suspended by something else', async () => {
    const { first, contexts, clock, graph, me, destinationOn, flush } = await setupRecovering();
    first.stuck = true;
    first.wedge();
    clock.advance(249);
    expect(first.resumed).toBe(0);
    clock.advance(1);
    expect(first.resumed).toBe(1);
    clock.advance(1_500);
    await flush();
    expect(first.closed).toBe(1);
    expect(contexts).toHaveLength(2);
    expect(destinationOn(contexts[1], me)).toBeDefined();
    expect(destinationOn(first, me)).toBeUndefined();
    graph.timeline('speaker').play(new Int16Array(2400), 0, () => {});
    expect(contexts[1].sources).toHaveLength(1);
    expect(first.sources).toHaveLength(0);
  });

  it('keeps the routes across a rebuild', async () => {
    const setup = await setupRecovering();
    const { contexts, graph, me, virtualSink, destinationOn } = setup;
    graph.route([{ from: 'speaker', to: 'me', gain: 1 }]);
    await wedgeFor(setup);
    expect(contexts).toHaveLength(2);
    graph.timeline('speaker').play(new Int16Array(2400), 0, () => {});
    const source = contexts[1].sources[contexts[1].sources.length - 1];
    expect(reaches(source, destinationOn(contexts[1], me)!)).toBe(true);
    expect(reaches(source, destinationOn(contexts[1], virtualSink)!)).toBe(false);
  });

  it('leaves its own rest alone', async () => {
    const { first, contexts, clock, graph } = await setupRecovering();
    await graph.suspend();
    expect(first.state).toBe('suspended');
    // A real context dispatches statechange as a task, once the suspend has
    // landed: the event of the graph's own rest arrives after it, as here.
    first.wedge();
    clock.advance(10_000);
    expect(first.resumed).toBe(0);
    expect(contexts).toHaveLength(1);
  });

  it('leaves alone a wedge that clears inside the grace', async () => {
    const { first, contexts, clock, flush } = await setupRecovering();
    first.wedge();
    clock.advance(100);
    first.recover();
    clock.advance(5_000);
    await flush();
    expect(first.resumed).toBe(0);
    expect(contexts).toHaveLength(1);
  });

  it('cancels the rebuild when its resume lands in time', async () => {
    const { first, contexts, clock, flush } = await setupRecovering();
    first.wedge();
    clock.advance(250);
    expect(first.resumed).toBe(1);
    expect(first.state).toBe('running');
    clock.advance(1_500);
    await flush();
    expect(contexts).toHaveLength(1);
  });

  it('tells its listeners once the new context is in, before the old one goes', async () => {
    const setup = await setupRecovering();
    const { first, contexts, graph } = setup;
    first.currentTime = 1_000;
    const order: string[] = [];
    first.currentTime = 7;
    const off = graph.onReset((at) => {
      expect(at).toBe(7);
      order.push(`reset:${first.closed}:${contexts.length}:${graph.timeline('speaker').now() === contexts[1].currentTime}`);
    });
    await wedgeFor(setup);
    expect(order).toEqual(['reset:0:2:true']);
    expect(first.closed).toBe(1);
    off();
    await wedgeFor(setup);
    expect(contexts).toHaveLength(3);
    expect(order).toHaveLength(1);
  });

  it('treats a resume of its own that never lands as a wedge, and does not hang on it', async () => {
    const { first, contexts, clock, graph, flush } = await setupRecovering();
    await graph.suspend();
    first.stuck = true;
    const resumed = graph.resume();
    clock.advance(1_500);
    await resumed;
    await flush();
    expect(contexts).toHaveLength(2);
  });

  it(`gives up after ${MAX_REBUILDS} rebuilds until a context runs again`, async () => {
    const setup = await setupRecovering();
    const { contexts } = setup;
    reportWarningSpy.mockClear();
    for (let round = 0; round < 3; round++) await wedgeFor(setup);
    expect(contexts).toHaveLength(4);
    expect(rebuildWarnings()).toHaveLength(3);
    await wedgeFor(setup);
    expect(contexts).toHaveLength(4);
    contexts[3].recover();
    expect(contexts[3].state).toBe('running');
    await wedgeFor(setup);
    expect(contexts).toHaveLength(5);
  });

  it('watches nothing without replaceContext', async () => {
    const { first, contexts, clock, flush } = await setupRecovering({ replace: false });
    first.wedge();
    clock.advance(10_000);
    await flush();
    expect(first.resumed).toBe(0);
    expect(contexts).toHaveLength(1);
  });

  it('close() during the grace cancels the watch', async () => {
    const { first, contexts, clock, graph, flush } = await setupRecovering();
    first.stuck = true;
    first.wedge();
    clock.advance(100);
    await graph.close();
    expect(clock.pending).toBe(0);
    clock.advance(10_000);
    await flush();
    expect(first.resumed).toBe(0);
    expect(contexts).toHaveLength(1);
  });

  it('close() during the deadline cancels the watch', async () => {
    const { first, contexts, clock, graph, flush } = await setupRecovering();
    first.stuck = true;
    first.wedge();
    clock.advance(1_000);
    expect(first.resumed).toBe(1);
    await graph.close();
    expect(clock.pending).toBe(0);
    clock.advance(10_000);
    await flush();
    expect(contexts).toHaveLength(1);
  });

  it('stops listening to its context once closed', async () => {
    const { first, clock, graph, flush } = await setupRecovering();
    await graph.close();
    first.wedge();
    clock.advance(10_000);
    await flush();
    expect(first.resumed).toBe(0);
    expect(clock.pending).toBe(0);
  });

  it('close() does not hang on a context whose close never settles', async () => {
    const { first, clock, graph, me } = await setupRecovering();
    first.close = () => new Promise<void>(() => {});
    const closed = graph.close();
    clock.advance(CLOSE_WAIT_MS);
    await expect(closed).resolves.toBeUndefined();
    expect(me.srcObject).toBeNull();
  });

  it('starts on the new clock what was scheduled while the rebuild ran', async () => {
    const { first, contexts, clock, graph, flush } = await setupRecovering();
    // Speaker clips reach the outlets, passthrough the virtual one.
    const routing: RoutingSource = {
      get: () => ({ meeting: true, faceToFace: false, speak: { other: true, me: false, them: false }, passthrough: { on: true, ratio: 1 }, sinks: { other: {}, me: {}, them: {} } }),
      subscribe: () => () => {},
    };
    const playback = createPlayback(graph, routing, clock);
    const pcm = new Int16Array(2400);
    // The dead context ran a while; passthrough plays only during a run.
    first.currentTime = 1_000;
    playback.live(true);
    first.stuck = true;
    first.wedge();
    clock.advance(1_750);
    // The rebuild now awaits the tap module: both of these land on the dead context.
    playback.audio('speaker', 1, pcm);
    playback.passthrough(pcm);
    expect(first.sources).toHaveLength(2);
    await flush();
    expect(contexts).toHaveLength(2);
    playback.audio('speaker', 2, pcm);
    const clip = contexts[1].sources[contexts[1].sources.length - 1];
    expect(clip.startedAt).toBeLessThan(contexts[1].currentTime + LEAD_S + 0.01);
    const before = contexts[1].sources.length;
    playback.passthrough(pcm);
    expect(contexts[1].sources).toHaveLength(before + 1);
  });

  it('finishes a rebuild whose dead context never settles its close()', async () => {
    const setup = await setupRecovering();
    const { first, contexts } = setup;
    first.close = () => new Promise<void>(() => {});
    await wedgeFor(setup);
    expect(contexts).toHaveLength(2);
    await wedgeFor(setup);
    expect(contexts).toHaveLength(3);
  });

  it('keeps the me outlet and the virtual output on their devices, the them pan, and both playing across a rebuild', async () => {
    const setup = await setupRecovering();
    const { contexts, graph, me, virtualSink, on, destinationOn } = setup;
    await graph.setSinks({ ...on('monitor-1', 'cable-1'), them: { pan: -1 } });
    const before = { me: me.plays, virtual: virtualSink.plays };
    await wedgeFor(setup);
    expect(destinationOn(contexts[1], me)).toBeDefined();
    expect(destinationOn(contexts[1], virtualSink)).toBeDefined();
    // A new source pauses an element, as a browser's load algorithm does: the rebuild plays both again.
    expect(me.paused).toBe(false);
    expect(virtualSink.paused).toBe(false);
    expect(me.plays).toBe(before.me + 1);
    expect(virtualSink.plays).toBe(before.virtual + 1);
    expect(me.sinkId).toBe('monitor-1');
    expect(virtualSink.sinkId).toBe('cable-1');
    expect(contexts[1].panners.map((p) => p.pan.value)).toEqual([0, 0, -1]);
    expect(contexts[1].panners[2].outputs.size).toBe(1);
  });

  it('moves the tts tap and the tabs bus to the new context', async () => {
    const setup = await setupRecovering({ virtual: 'tabs' });
    const { first, contexts, graph, sent, tapsOn } = setup;
    graph.route([{ from: 'speaker', to: 'virtual', gain: 1 }]);
    await wedgeFor(setup);
    const [tts, tabs] = tapsOn(contexts[1]);
    graph.timeline('speaker').play(new Int16Array(2400), 0, () => {});
    const clip = contexts[1].sources[contexts[1].sources.length - 1];
    expect(reaches(clip, tts)).toBe(true);
    expect(reaches(clip, tabs)).toBe(true);
    // The new taps deliver; the dead context's no longer do.
    const [oldTts, oldTabs] = tapsOn(first);
    oldTts.emit(Float32Array.of(0.25));
    oldTabs.emit(Float32Array.of(0.25));
    tts.emit(Float32Array.of(0.5));
    tabs.emit(Float32Array.of(0.5));
    expect([...graph.ttsTap.read()]).toEqual([0.5]);
    expect(sent).toEqual([Float32Array.of(0.5)]);
  });

  it('keeps a bus meter across a rebuild, reading an analyser on the new context', async () => {
    const setup = await setupRecovering();
    const { contexts, graph } = setup;
    const meter = graph.meter('me');
    await wedgeFor(setup);
    expect(contexts).toHaveLength(2);
    expect(contexts[1].analysers).toHaveLength(1);
    contexts[1].analysers[0].level = 0.5;
    expect(meter!.read()[0]).toBeCloseTo(Math.fround(128 / 255));
  });

  it('a rebuild whose module fails to load leaves the context it keeps as it was, still watched', async () => {
    const setup = await setupRecovering();
    const { first, contexts, graph, control, tapsOn } = setup;
    control.failModule = true;
    reportErrorSpy.mockClear();
    await wedgeFor(setup);
    expect(contexts).toHaveLength(2);
    expect(contexts[1].closed).toBe(1);
    expect(rebuildFailures()).toHaveLength(1);
    // Its taps still deliver...
    tapsOn(first)[0].emit(Float32Array.of(0.5));
    expect([...graph.ttsTap.read()]).toEqual([0.5]);
    // ...and its listener still hears it: it runs again, wedges again, and this rebuild lands.
    control.failModule = false;
    first.stuck = false;
    first.recover();
    await wedgeFor(setup, first);
    expect(contexts).toHaveLength(3);
    expect(graph.timeline('speaker').now()).toBe(contexts[2].currentTime);
  });

  it('a replacement that cannot be made is reported once, not thrown, and the context it keeps stays watched', async () => {
    const setup = await setupRecovering();
    const { first, contexts, control, flush } = setup;
    control.failReplace = true;
    reportErrorSpy.mockClear();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await wedgeFor(setup);
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(contexts).toHaveLength(1);
    expect(rebuildFailures()).toHaveLength(1);
    control.failReplace = false;
    first.stuck = false;
    first.recover();
    await wedgeFor(setup, first);
    expect(contexts).toHaveLength(2);
  });

  it('a build that throws leaves every output on the context it keeps', async () => {
    const setup = await setupRecovering();
    const { first, contexts, me, virtualSink, control, destinationOn, flush } = setup;
    // The replacement's second stream destination (the second outlet's) fails, after the first outlet's was made.
    control.onNew = (ctx) => {
      let made = 0;
      const create = ctx.createMediaStreamDestination.bind(ctx);
      ctx.createMediaStreamDestination = () => {
        made += 1;
        if (made === 2) throw new Error('out of resources');
        return create();
      };
    };
    reportErrorSpy.mockClear();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await wedgeFor(setup);
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(contexts[1].closed).toBe(1);
    expect(rebuildFailures()).toHaveLength(1);
    expect(destinationOn(first, me)).toBeDefined();
    expect(destinationOn(first, virtualSink)).toBeDefined();
  });

  it('does not carry a rest of the old context over to the new one', async () => {
    const setup = await setupRecovering();
    const { first, contexts, clock, graph, control, flush } = setup;
    control.hold = true;
    first.stuck = true;
    first.wedge();
    clock.advance(1_750);
    // While the module loads, the old context runs again by itself, and the graph rests it.
    first.stuck = false;
    first.recover();
    await graph.suspend();
    control.hold = false;
    control.release();
    await flush();
    expect(contexts).toHaveLength(2);
    await wedgeFor(setup);
    expect(contexts).toHaveLength(3);
  });

  it('does not count a resume that timed out as one that landed', async () => {
    const { first, clock, graph } = await setupRecovering();
    const resumeWarnings = () => withKey(reportWarningSpy, 'graph:resume');
    reportWarningSpy.mockClear();
    await graph.suspend();
    first.resume = () => Promise.reject(new Error('InvalidStateError'));
    await graph.resume();
    expect(resumeWarnings()).toHaveLength(1);
    // A resume that never settles while the context runs again by itself: the race's timer wins.
    first.resume = () => new Promise<void>(() => {});
    const timingOut = graph.resume();
    first.recover();
    clock.advance(1_500);
    await timingOut;
    // The failing streak goes on: not reported again.
    first.wedge();
    first.resume = () => Promise.reject(new Error('InvalidStateError'));
    await graph.resume();
    expect(resumeWarnings()).toHaveLength(1);
  });

  it('a device switch that never settles holds its bus only until the deadline', async () => {
    const { graph, me, clock, flush, on } = await setupRecovering();
    const calls: string[] = [];
    me.setSinkId = (id: string) => {
      calls.push(id);
      return id === 'gone' ? new Promise<void>(() => {}) : Promise.resolve().then(() => { me.sinkId = id; });
    };
    void graph.setSinks(on('gone'));
    await flush();
    const next = graph.setSinks(on('monitor-b'));
    await flush();
    expect(calls).toEqual(['gone']);
    clock.advance(SINK_SWITCH_DEADLINE_MS);
    await flush();
    expect(calls).toEqual(['gone', 'monitor-b']);
    await next;
    expect(me.sinkId).toBe('monitor-b');
    expect(clock.pending).toBe(0);
  });

  it('a switch that overran its deadline and lands after the newer one is undone: the bus ends on the newer device', async () => {
    const { graph, me, clock, flush, on } = await setupRecovering();
    const calls: string[] = [];
    let landSlow!: () => void;
    me.setSinkId = (id: string) => {
      calls.push(id);
      if (id === 'bt-headset') return new Promise<void>((resolve) => { landSlow = () => { me.sinkId = id; resolve(); }; });
      return Promise.resolve().then(() => { me.sinkId = id; });
    };
    void graph.setSinks(on('bt-headset'));
    await flush();
    const next = graph.setSinks(on('speakers'));
    clock.advance(SINK_SWITCH_DEADLINE_MS);
    await flush();
    await next;
    expect(me.sinkId).toBe('speakers');
    // The slow switch lands late and moves the element back…
    landSlow();
    await flush();
    // …and the bus switches to the newest request again.
    expect(me.sinkId).toBe('speakers');
    expect(calls).toEqual(['bt-headset', 'speakers', 'speakers']);
    expect(clock.pending).toBe(0);
  });

  it('on the meeting bus, a late landing pauses the output until the newer device is back', async () => {
    const { graph, virtualSink, clock, flush, on } = await setupRecovering();
    let landSlow!: () => void;
    virtualSink.setSinkId = (id: string) => {
      if (id === 'cable-1') return new Promise<void>((resolve) => { landSlow = () => { virtualSink.sinkId = id; resolve(); }; });
      return Promise.resolve().then(() => { virtualSink.sinkId = id; });
    };
    void graph.setSinks(on(undefined, 'cable-1'));
    await flush();
    const next = graph.setSinks(on(undefined, 'cable-2'));
    clock.advance(SINK_SWITCH_DEADLINE_MS);
    await flush();
    await next;
    expect(virtualSink.paused).toBe(false);
    const plays = virtualSink.plays;
    landSlow();
    await flush();
    expect(virtualSink.sinkId).toBe('cable-2');
    expect(virtualSink.paused).toBe(false);
    // Paused while it stood on the stale device, then started again on the newer one.
    expect(virtualSink.plays).toBe(plays + 1);
    expect(clock.pending).toBe(0);
  });

  it('a late landing after the meeting output was turned off leaves it off, and switches nothing', async () => {
    const { graph, virtualSink, clock, flush, on } = await setupRecovering();
    const calls: string[] = [];
    let landSlow!: () => void;
    virtualSink.setSinkId = (id: string) => {
      calls.push(id);
      return new Promise<void>((resolve) => { landSlow = () => { virtualSink.sinkId = id; resolve(); }; });
    };
    void graph.setSinks(on(undefined, 'cable-1'));
    await flush();
    clock.advance(SINK_SWITCH_DEADLINE_MS);
    await graph.setSinks(on(undefined, undefined));
    landSlow();
    await flush();
    expect(calls).toEqual(['cable-1']);
    expect(virtualSink.paused).toBe(true);
    expect(clock.pending).toBe(0);
  });
});

describe('createAudioGraph — resting the outputs (#1000)', () => {
  const rested = async () => {
    const t = await setupRecovering();
    await t.graph.setSinks(t.on(undefined, 'cable'));
    await t.graph.suspend();
    return t;
  };

  it('pauses every output a moment after the context, once they have played what the bridge held', async () => {
    const { me, virtualSink, clock } = await rested();
    expect(virtualSink.paused).toBe(false);
    clock.advance(OUTPUT_REST_MS - 1);
    expect(me.paused).toBe(false);
    clock.advance(1);
    expect(me.paused).toBe(true);
    expect(virtualSink.paused).toBe(true);
  });

  it('a resume before then leaves the outputs running', async () => {
    const { graph, me, clock } = await rested();
    await graph.resume();
    clock.advance(OUTPUT_REST_MS * 2);
    expect(me.paused).toBe(false);
  });

  it('starts the outputs before the context, for every caller, so the start of a clip is not lost', async () => {
    const { first, graph, me, virtualSink, clock, flush } = await rested();
    clock.advance(OUTPUT_REST_MS);
    let started = () => {};
    me.play = () => new Promise<void>((resolve) => { started = () => { me.paused = false; resolve(); }; });
    const resuming = Promise.all([graph.resume(), graph.resume()]);
    await flush();
    expect(first.state).toBe('suspended');
    started();
    await resuming;
    expect(first.state).toBe('running');
    expect(virtualSink.paused).toBe(false);
  });

  it('an output that never starts holds the context only until the deadline', async () => {
    const { first, graph, me, clock, flush } = await rested();
    clock.advance(OUTPUT_REST_MS);
    me.play = () => new Promise<void>(() => {});
    const resuming = graph.resume();
    await flush();
    clock.advance(RESUME_DEADLINE_MS);
    await resuming;
    expect(first.state).toBe('running');
  });

  it('a device switch while resting leaves the virtual output paused until the next resume', async () => {
    const { graph, virtualSink, clock, on } = await rested();
    clock.advance(OUTPUT_REST_MS);
    await graph.setSinks(on(undefined, 'other-cable'));
    expect(virtualSink.sinkId).toBe('other-cable');
    expect(virtualSink.paused).toBe(true);
    await graph.resume();
    expect(virtualSink.paused).toBe(false);
  });
});
