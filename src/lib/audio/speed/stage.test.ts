// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createVirtualClock } from '../../contract/clock';
import type { LegName } from '../../conversation/types';
import { ClipQueue, LEAD_S, STARVED_S, type AudioTimeline } from '../clipQueue';
import type { ClipKey } from '../clipKey';
import { FIXED_ENTRY_WAIT_MS, FIXED_STARVE_MARGIN_S, STARVE_MARGIN_S, STRETCH_FAILURES_OFF } from './constants';
import {
  SpeedStage, toFloat32, toInt16,
  type SpeedOptions, type ClipFacts, type ClipReport, type StretchClip, type StretchPort, type StretchReply,
} from './stage';
import { SilenceTrimmer } from './silence';
import { SpeedFacts } from '../../session/speedFacts';
import { SPEED_DEFAULTS, SPEED_OFF, type PlaybackSpeed } from './setting';
import { createInlineStretch } from './stretch/inlineStretch';
import { StreamingStretch } from './stretch/streamingStretch';
import { createStretchWorker } from './stretch/stretchWorker';

const reportWarningSpy = vi.hoisted(() => vi.fn());
vi.mock('../../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../diagnostics/report')>();
  return { ...actual, reportWarning: reportWarningSpy };
});

const AUTO: PlaybackSpeed = { mode: 'auto', max: 1.5, fixed: 1 };
const RATE = 24000;
const ms = (n: number) => Math.round((n * RATE) / 1000);
const tone = (n: number) => new Int16Array(ms(n)).fill(6000);
const cat = (...parts: Int16Array[]) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

function setup(enabled = () => true) {
  const played: Array<{ voice: LegName; pcm: Int16Array }> = [];
  const mk = (voice: LegName) => {
    const timeline: AudioTimeline = { now: () => 0, play: (pcm) => { played.push({ voice, pcm }); return () => {}; } };
    return new ClipQueue<ClipKey>(timeline);
  };
  const queues = { speaker: mk('speaker'), participant: mk('participant') };
  const stage = new SpeedStage(queues, { speed: () => (enabled() ? AUTO : SPEED_OFF) }, createVirtualClock(0));
  return { stage, queues, played };
}

describe('SpeedStage — direct path', () => {
  it('says whether it took the clip: not for an empty one, nor for one that trims to nothing', () => {
    const { stage } = setup();
    expect(stage.push('speaker', 'speaker:1:0', tone(100))).toBe(true);
    for (let i = 1; i <= 4; i++) stage.push('speaker', `speaker:1:${i}`, new Int16Array(ms(100)));
    expect(stage.push('speaker', 'speaker:1:5', new Int16Array(ms(100)))).toBe(false);
    expect(stage.push('speaker', 'speaker:1:6', new Int16Array(0))).toBe(false);
  });

  it('enqueues the very same pcm when disabled', () => {
    const { stage, played } = setup(() => false);
    const clip = cat(new Int16Array(ms(600)), tone(100));
    stage.push('speaker', 'speaker:1:0', clip);
    expect(played[0].pcm).toBe(clip);
  });

  it('trims when enabled, under the clip\'s own key and on its voice\'s queue', () => {
    const { stage, queues, played } = setup();
    stage.push('participant', 'speaker:1:0', cat(new Int16Array(ms(600)), tone(100)));
    expect(played).toHaveLength(1);
    expect(played[0].voice).toBe('participant');
    expect(played[0].pcm.length).toBeLessThan(ms(300));
    expect(queues.participant.pending).toBe(1);
  });

  it('enqueues nothing for an empty pcm and reports nothing held', () => {
    const { stage, played } = setup();
    stage.push('speaker', 'speaker:1:0', new Int16Array(0));
    expect(played).toHaveLength(0);
    expect(stage.holding('speaker')).toBe(0);
  });

  it('enqueues nothing for a non-empty clip that trims to empty, yet the carried run advances', () => {
    const { stage, queues, played } = setup();
    stage.push('speaker', 'speaker:1:0', tone(100));
    // Not idle: the run grows 100, 200, 300, 350 ms; clips 4 (half) and 5 (nothing) are cut short.
    for (let i = 1; i <= 5; i++) stage.push('speaker', `speaker:1:${i}`, new Int16Array(ms(100)));
    expect(played.map((p) => p.pcm.length)).toEqual([ms(100), ms(100), ms(100), ms(100), ms(50)]);
    expect(queues.speaker.pending).toBe(5);
    expect(stage.holding('speaker')).toBe(0);
    // 350 ms are carried, so the next clip's leading silence keeps nothing.
    stage.push('speaker', 'speaker:1:6', cat(new Int16Array(ms(500)), tone(100)));
    expect(played[5].pcm.length).toBe(ms(100));
  });

  it('clear() resets the trimmer so the next run starts fresh', () => {
    const { stage, queues, played } = setup();
    stage.push('speaker', 'speaker:1:0', cat(tone(100), new Int16Array(ms(300))));
    stage.push('speaker', 'speaker:1:1', cat(new Int16Array(ms(300)), tone(100)));
    const carried = played[1].pcm.length;
    stage.clear();
    queues.speaker.clear();
    stage.push('speaker', 'speaker:2:0', cat(new Int16Array(ms(300)), tone(100)));
    expect(played[2].pcm.length).toBeLessThan(carried);
  });
});

// ---------------------------------------------------------------------------
// The worker path (design §6.2-6.3)

const sine = (n: number, amp = 0.3) => {
  const x = new Int16Array(ms(n));
  for (let i = 0; i < x.length; i++) x[i] = Math.round(amp * 32767 * Math.sin((2 * Math.PI * 220 * i) / RATE));
  return x;
};
const silence = (n: number) => new Int16Array(ms(n));
const last = <T,>(xs: readonly T[]): T => xs[xs.length - 1];
/** Lets settled port calls reach the stage. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => { reportWarningSpy.mockClear(); });

interface Played { voice: LegName; key: ClipKey; pcm: Int16Array; at: number }

/** Both voices' queues on one fake audio timeline and the run clock beside it; `advance` moves both and ends what has played. */
function rig(options: Partial<SpeedOptions> = {}) {
  let now = 0;
  const clock = createVirtualClock(0);
  const played: Played[] = [];
  const sounding: Array<{ end: number; onEnded: () => void; done: boolean }> = [];
  const mk = (voice: LegName) => {
    const timeline: AudioTimeline = {
      now: () => now,
      play(pcm, _at, onEnded) {
        const s = { end: _at + pcm.length / RATE, onEnded, done: false };
        sounding.push(s);
        return () => { if (!s.done) { s.done = true; onEnded(); } };
      },
    };
    const queue = new ClipQueue<ClipKey>(timeline);
    const enqueue = queue.enqueue.bind(queue);
    queue.enqueue = (key, pcm) => {
      const span = enqueue(key, pcm);
      if (span) played.push({ voice, key, pcm, at: span.at });
      return span;
    };
    return queue;
  };
  const queues = { speaker: mk('speaker'), participant: mk('participant') };
  const stage = new SpeedStage(queues, { speed: () => AUTO, ...options }, clock);
  const reports: ClipReport[] = [];
  stage.onReport((r) => reports.push(r));
  const advance = (seconds: number) => {
    now += seconds;
    clock.advance(seconds * 1000);
    for (const s of sounding) if (!s.done && s.end <= now + 1e-9) { s.done = true; s.onEnded(); }
  };
  /** Three seconds of speech on the voice's queue, straight: the voice was not behind yet, and now is. */
  const behind = (voice: LegName) => stage.push(voice, `${voice}:0:0`, tone(3000));
  const keys = (voice: LegName) => played.filter((p) => p.voice === voice).map((p) => p.key);
  return { stage, queues, clock, played, reports, advance, behind, keys };
}

interface Call { type: 'push' | 'flush'; voice: LegName; clips: StretchClip[]; aheadS: number; atS: number; resolve(r: StretchReply): void; reject(e: Error): void }

/** A port the test answers by hand. */
function scripted() {
  const calls: Call[] = [];
  const resets: LegName[] = [];
  const call = (type: Call['type'], voice: LegName, clips: StretchClip[], aheadS: number, atS: number) =>
    new Promise<StretchReply>((resolve, reject) => { calls.push({ type, voice, clips, aheadS, atS, resolve, reject }); });
  const port = {
    push: (voice: LegName, clips: StretchClip[], aheadS: number, atS: number) => call('push', voice, clips, aheadS, atS),
    flush: (voice: LegName, atS: number) => call('flush', voice, [], NaN, atS),
    reset: (voice: LegName) => { resets.push(voice); },
    dispose: vi.fn(),
  } satisfies StretchPort;
  return {
    port, calls, resets,
    pushes: () => calls.filter((c) => c.type === 'push'),
    flushes: () => calls.filter((c) => c.type === 'flush'),
  };
}

/** The worker's reply: `clips` back sped up 1.25×, and the stream's state. */
function back(clips: StretchClip[], o: Partial<StretchReply> = {}): StretchReply {
  return {
    clips: clips.map((c) => ({ id: c.id, samples: c.samples.slice(0, Math.round(c.samples.length / 1.25)), rateMean: 1.25, rateMax: 1.3 })),
    holding: false, stretching: false, entering: false, entries: 1, exits: 0, starved: 0, ...o,
  };
}

/** A module worker that never answers unless told to; `emit` fires its events. */
class FakeWorker {
  sent: Array<{ msg: unknown }> = [];
  private listeners: Record<string, Array<(e: unknown) => void>> = {};
  postMessage(msg: unknown) { this.sent.push({ msg }); }
  addEventListener(type: string, fn: (e: unknown) => void) { (this.listeners[type] ??= []).push(fn); }
  terminate() {}
  emit(type: string, e: unknown) { for (const fn of this.listeners[type] ?? []) fn(e); }
}

/** The in-process stretcher (real WASM), and a wait until no call to it is outstanding. */
function inline() {
  const port = createInlineStretch(() => StreamingStretch.create());
  const out = new Set<Promise<StretchReply>>();
  const calls: string[] = [];
  const track = (p: Promise<StretchReply>) => {
    out.add(p);
    const done = () => { out.delete(p); };
    p.then(done, done);
    return p;
  };
  return {
    port: {
      push: (voice: LegName, clips: StretchClip[], aheadS: number, atS: number) => { calls.push(`push:${voice}`); return track(port.push(voice, clips, aheadS, atS)); },
      flush: (voice: LegName, atS: number) => { calls.push(`flush:${voice}`); return track(port.flush(voice, atS)); },
      reset: (voice: LegName) => { calls.push(`reset:${voice}`); port.reset(voice); },
      dispose: () => port.dispose(),
    } satisfies StretchPort,
    calls,
    async settled() {
      while (out.size > 0) {
        await Promise.allSettled([...out]);
        await settle();
      }
    },
  };
}

describe('SpeedStage — worker path', () => {
  it('sends nothing to the worker while the voice is not behind: every clip goes straight to the queue', () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    for (let i = 0; i < 3; i++) r.stage.push('speaker', `speaker:1:${i}`, tone(600));
    r.stage.clear('speaker');
    expect(r.keys('speaker')).toEqual(['speaker:1:0', 'speaker:1:1', 'speaker:1:2']);
    expect(s.calls).toEqual([]);
    expect(s.resets).toEqual([]);
  });

  it("sends each clip with the user's maximum speed, read at that clip", async () => {
    const s = scripted();
    let max = 1.8;
    const r = rig({ stretcher: s.port, speed: () => ({ ...AUTO, max }) });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', sine(1000));
    expect(s.pushes()).toHaveLength(1);
    expect(s.pushes()[0].clips!.map((c) => c.cap)).toEqual([1.8]);
    // A maximum cached at the stage's creation or at its first clip would send 1.8 again.
    max = 1.2;
    r.stage.push('speaker', 'speaker:1:2', sine(1000));
    const first = s.pushes()[0];
    first.resolve(back(first.clips));
    await settle();
    expect(s.pushes()).toHaveLength(2);
    expect(s.pushes()[1].clips!.map((c) => c.cap)).toEqual([1.2]);
  });

  it('sends a clip of a voice 3 s behind to the worker and enqueues it whole, under its key, when it comes back', async () => {
    const w = inline();
    const r = rig({ stretcher: w.port });
    r.behind('speaker');
    const clip = sine(1000);
    r.stage.push('speaker', 'speaker:1:1', clip);
    expect(r.stage.holding('speaker')).toBe(1);
    await w.settled();
    // The stretcher keeps the clip's tail until more input comes or the queue nears its end.
    expect(r.keys('speaker')).toEqual(['speaker:0:0']);
    r.advance(3 + LEAD_S - STARVE_MARGIN_S + 0.01);
    await w.settled();
    expect(w.calls).toEqual(['push:speaker', 'flush:speaker']);
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1']);
    expect(r.played[1].pcm.length).toBeLessThan(clip.length);
    expect(r.reports[1].rateMax).toBeGreaterThan(1);
    expect(r.stage.holding('speaker')).toBe(0);
  });

  it('keeps one message in flight per voice: clips arriving meanwhile go together in the next push, in order', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.behind('participant');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.push('speaker', 'speaker:1:2', tone(400));
    r.stage.push('speaker', 'speaker:1:3', tone(300));
    expect(s.pushes().map((c) => c.clips.length)).toEqual([1]);
    // The participant's voice is not held up by the speaker's message.
    r.stage.push('participant', 'participant:1:1', tone(500));
    expect(s.pushes().map((c) => c.voice)).toEqual(['speaker', 'participant']);
    expect(r.stage.holding('speaker')).toBe(3);
    r.advance(0.2);
    const first = s.pushes()[0];
    first.resolve(back(first.clips));
    await settle();
    const next = s.pushes()[2];
    expect(next.voice).toBe('speaker');
    expect(next.clips.map((c) => c.samples.length)).toEqual([ms(400), ms(300)]);
    // B at sending: the queue's ahead(), which already holds the first reply.
    expect(next.aheadS).toBe(r.queues.speaker.ahead());
    expect(next.aheadS).toBeCloseTo(3 + LEAD_S - 0.2 + 0.4, 6);
    next.resolve(back(next.clips));
    s.pushes()[1].resolve(back(s.pushes()[1].clips));
    await settle();
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:2', 'speaker:1:3']);
    expect(r.keys('participant')).toEqual(['participant:0:0', 'participant:1:1']);
    expect(r.stage.holding('speaker')).toBe(0);
  });

  it('asks for a flush at ahead() − STARVE_MARGIN_S while the worker holds input, so the queue never runs dry', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    const push = s.pushes()[0];
    push.resolve(back([], { holding: true, stretching: true }));
    await settle();
    const due = r.queues.speaker.ahead() - STARVE_MARGIN_S;
    r.advance(due - 0.01);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.02);
    expect(s.flushes().map((c) => c.voice)).toEqual(['speaker']);
    expect(r.queues.speaker.pending).toBe(1);
    expect(r.queues.speaker.ahead()).toBeCloseTo(STARVE_MARGIN_S - 0.01, 6);
    s.flushes()[0].resolve(back(push.clips));
    await settle();
    // It plays on at the tail, with no gap.
    expect(r.played[1].key).toBe('speaker:1:1');
    expect(r.played[1].at).toBeCloseTo(3 + LEAD_S, 9);
    expect(r.stage.holding('speaker')).toBe(0);
    expect(s.calls).toHaveLength(2);
  });

  it('plays what is in flight at 1× when the queue is about to run dry before the worker answers, and ignores the late answer', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    // Down to 0.31 s queued: the next clip goes to the worker, which is slow to answer.
    r.advance(r.queues.speaker.ahead() - 0.31);
    r.stage.push('speaker', 'speaker:1:2', tone(400));
    const late = s.pushes()[1];
    expect(r.keys('speaker')).toEqual(['speaker:0:0']);
    r.advance(0.2);
    expect(r.keys('speaker')).toEqual(['speaker:0:0']);
    r.advance(0.12);
    // The queue would be dry now: both clips the stage kept play at 1×, in order.
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:2']);
    expect(r.played[1].pcm.length).toBe(tone(500).length);
    expect(r.played[2].pcm.length).toBe(tone(400).length);
    expect(r.stage.holding('speaker')).toBe(0);
    expect(s.resets).toEqual(['speaker']);
    late.resolve(back(late.clips));
    await settle();
    expect(r.keys('speaker')).toHaveLength(3);
    // Not a failure: no fallback flag, no warning.
    expect(r.reports.slice(1).every((x) => !x.fallback)).toBe(true);
    expect(reportWarningSpy).not.toHaveBeenCalled();
  });

  it('still uses the stretched output of a worker that answers before the queue would run dry', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.advance(r.queues.speaker.ahead() - 0.31);
    r.stage.push('speaker', 'speaker:1:2', tone(400));
    r.advance(0.2);
    const push = s.pushes()[1];
    push.resolve(back([...s.pushes()[0].clips, ...push.clips]));
    await settle();
    r.advance(1);
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:2']);
    expect(r.played[2].pcm.length).toBeLessThan(tone(400).length);
  });

  it('a change listener that throws neither strands the clip nor stops the others', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    const seen: LegName[] = [];
    r.stage.onChange(() => { throw new Error('listener broke'); });
    r.stage.onChange((voice) => { seen.push(voice); });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    // The clip still goes to the worker, and the second listener still hears of it.
    expect(s.pushes()).toHaveLength(1);
    expect(seen).toContain('speaker');
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    // The reply's own change did not stop the stage arming its flush either.
    r.advance(r.queues.speaker.ahead() - STARVE_MARGIN_S + 0.01);
    expect(s.flushes()).toHaveLength(1);
  });

  it('keeps sending clips to the worker while it reports a live carried rate, so speech cannot pass at 1 without it', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.advance(3);
    s.flushes()[0].resolve(back(s.pushes()[0].clips, { carrying: true, stretching: false, holding: false }));
    await settle();
    r.advance(3);
    r.stage.push('speaker', 'speaker:1:2', tone(300));
    expect(s.pushes()).toHaveLength(2);
    // Without a carry the same clip goes straight to the queue.
    const t = scripted();
    const q = rig({ stretcher: t.port });
    q.behind('speaker');
    q.stage.push('speaker', 'speaker:1:1', tone(500));
    t.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    q.advance(3);
    t.flushes()[0].resolve(back(t.pushes()[0].clips, { stretching: false, holding: false }));
    await settle();
    q.advance(3);
    q.stage.push('speaker', 'speaker:1:2', tone(300));
    expect(t.pushes()).toHaveLength(1);
  });

  it('stamps every push and flush with the run clock in seconds, not milliseconds', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.advance(1.25);
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    expect(s.pushes()[0].atS).toBe(1.25);
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.advance(2.8);
    expect(s.flushes()).toHaveLength(1);
    expect(s.flushes()[0].atS).toBeGreaterThan(3);
    expect(s.flushes()[0].atS).toBeLessThan(5);
  });

  it('a clip arriving while the worker holds input goes in a push, and the flush is not asked meanwhile', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.advance(1);
    r.stage.push('speaker', 'speaker:1:2', tone(500));
    r.advance(2.5);
    expect(s.calls.map((c) => c.type)).toEqual(['push', 'push']);
  });

  it('asks for the flush at once when the queue is already within the margin', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    // A hinted clip at an empty queue enters the worker: it is long enough for the entry rule.
    r.stage.push('speaker', 'speaker:1:0', tone(600), { hint: 1.5 });
    expect(s.pushes()).toHaveLength(1);
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    expect(s.flushes()).toHaveLength(1);
  });

  it('never stretches when disabled, nor without a port', () => {
    const s = scripted();
    const off = rig({ speed: () => SPEED_OFF, stretcher: s.port });
    off.behind('speaker');
    const clip = cat(silence(600), tone(500));
    off.stage.push('speaker', 'speaker:1:1', clip);
    expect(off.played[1].pcm).toBe(clip);
    expect(s.calls).toEqual([]);
    const bare = rig();
    bare.behind('speaker');
    bare.stage.push('speaker', 'speaker:1:1', cat(silence(600), tone(500)));
    // Trimmed (the queue is not idle: the pause cap is kept) and queued at once.
    expect(bare.played[1].pcm.length).toBe(ms(850));
    expect(bare.stage.holding('speaker')).toBe(0);
  });

  it('switched off while clips are in the worker: they play first, at 1×, then the new clip as it came; the late reply is dropped', async () => {
    let on = true;
    const s = scripted();
    const r = rig({ speed: () => (on ? AUTO : SPEED_OFF), stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.push('speaker', 'speaker:1:2', tone(400));
    on = false;
    const raw = cat(silence(600), tone(300));
    r.stage.push('speaker', 'speaker:1:3', raw);
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:2', 'speaker:1:3']);
    expect(r.played.map((p) => p.pcm.length)).toEqual([ms(3000), ms(500), ms(400), ms(900)]);
    expect(r.played[3].pcm).toBe(raw);
    expect(s.resets).toEqual(['speaker']);
    s.pushes()[0].resolve(back(s.pushes()[0].clips));
    await settle();
    expect(r.keys('speaker')).toHaveLength(4);
    expect(r.stage.holding('speaker')).toBe(0);
  });

  it("turns stretching off for the page on 'unavailable': one warning, every voice's clips at 1×, trimming only from then on", async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.behind('participant');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.push('participant', 'participant:1:1', tone(500));
    const [sp, pa] = s.pushes();
    sp.reject(new Error('unavailable'));
    await settle();
    expect(reportWarningSpy).toHaveBeenCalledTimes(1);
    expect(reportWarningSpy.mock.calls[0][2]).toMatchObject({ dedupeKey: 'speed:stretch' });
    // Both voices play what they had sent, at 1×: the other voice's answer is not waited for.
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1']);
    expect(r.keys('participant')).toEqual(['participant:0:0', 'participant:1:1']);
    pa.reject(new Error('unavailable'));
    await settle();
    expect(reportWarningSpy).toHaveBeenCalledTimes(1);
    expect(r.keys('participant')).toHaveLength(2);
    // From then on: trimmed, straight to the queue.
    r.stage.push('speaker', 'speaker:1:2', cat(silence(600), tone(500)));
    expect(last(r.played).key).toBe('speaker:1:2');
    expect(last(r.played).pcm.length).toBe(ms(850));
    expect(s.pushes()).toHaveLength(2);
    expect(r.reports.filter((x) => x.fallback).map((x) => x.key)).toEqual(['speaker:1:1', 'participant:1:1']);
    // Reports from the turn-off on say so, so a run can observe it; the ones before do not.
    expect(r.reports.filter((x) => x.fallback).every((x) => x.stretchOff === true)).toBe(true);
    expect(r.reports.filter((x) => x.key.endsWith(':0:0')).some((x) => x.stretchOff)).toBe(false);
    expect(last(r.reports).stretchOff).toBe(true);
  });

  it('plays the clips of a failed call trimmed at 1×, in order, reported as fallback, and resets the voice', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.push('speaker', 'speaker:1:2', cat(silence(600), tone(400)));
    r.stage.push('speaker', 'speaker:1:3', tone(300));
    s.pushes()[0].reject(new Error('timeout'));
    await settle();
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:2', 'speaker:1:3']);
    expect(r.played.slice(1).map((p) => p.pcm.length)).toEqual([ms(500), ms(750), ms(300)]);
    expect(r.reports.slice(1).map((x) => ({ key: x.key, fallback: x.fallback, rateMean: x.rateMean, rateMax: x.rateMax, stretchedS: x.stretchedS, outS: x.outS }))).toEqual([
      { key: 'speaker:1:1', fallback: true, rateMean: 1, rateMax: 1, stretchedS: 0, outS: 0.5 },
      { key: 'speaker:1:2', fallback: true, rateMean: 1, rateMax: 1, stretchedS: 0, outS: 0.75 },
      { key: 'speaker:1:3', fallback: true, rateMean: 1, rateMax: 1, stretchedS: 0, outS: 0.3 },
    ]);
    expect(s.resets).toEqual(['speaker']);
    expect(r.stage.holding('speaker')).toBe(0);
    expect(reportWarningSpy).not.toHaveBeenCalled();
    // One failure leaves stretching on: the voice is still behind, so its next clip goes to the worker again.
    r.stage.push('speaker', 'speaker:1:4', tone(300));
    expect(s.pushes()).toHaveLength(2);
  });

  it(`${STRETCH_FAILURES_OFF} failures in a row turn stretching off: one warning, no more calls; a success in between starts the count again`, async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    let n = 0;
    const next = () => {
      r.stage.push('speaker', `speaker:1:${++n}`, tone(300));
      return last(s.pushes());
    };
    const fail = async () => { next().reject(new Error('timeout')); await settle(); };
    const succeed = async () => { const c = next(); c.resolve(back(c.clips)); await settle(); };
    await fail();
    await fail();
    await succeed();
    for (let i = 1; i < STRETCH_FAILURES_OFF; i++) await fail();
    expect(reportWarningSpy).not.toHaveBeenCalled();
    await fail();
    expect(reportWarningSpy).toHaveBeenCalledTimes(1);
    const calls = s.calls.length;
    const resets = s.resets.length;
    r.stage.push('speaker', 'speaker:2:0', tone(300));
    r.behind('participant');
    r.stage.push('participant', 'participant:2:0', tone(300));
    r.stage.clear();
    expect(s.calls).toHaveLength(calls);
    expect(s.resets).toHaveLength(resets);
    expect(reportWarningSpy).toHaveBeenCalledTimes(1);
    expect(r.keys('speaker')).toHaveLength(1 + n + 1);
  });

  it("a 'disposed' rejection is no failure: the clips play at 1× and stretching stays on", async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    for (let i = 1; i <= STRETCH_FAILURES_OFF + 1; i++) {
      r.stage.push('speaker', `speaker:1:${i}`, tone(300));
      last(s.pushes()).reject(new Error('disposed'));
      await settle();
    }
    expect(reportWarningSpy).not.toHaveBeenCalled();
    expect(s.pushes()).toHaveLength(STRETCH_FAILURES_OFF + 1);
    expect(r.keys('speaker')).toHaveLength(STRETCH_FAILURES_OFF + 2);
  });

  it("marks clips played at 1× after a timeout as fallback, not after a 'disposed' rejection", async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(300));
    last(s.pushes()).reject(new Error('disposed'));
    await settle();
    r.stage.push('speaker', 'speaker:1:2', tone(300));
    last(s.pushes()).reject(new Error('timeout'));
    await settle();
    expect(r.reports.slice(1).map((x) => [x.key, x.fallback])).toEqual([['speaker:1:1', undefined], ['speaker:1:2', true]]);
    expect('fallback' in r.reports[1]).toBe(false);
  });

  it("falls back to the stage's own trimmed copy when the call detached the buffers it was sent", async () => {
    let reject!: (e: Error) => void;
    const sent: StretchClip[][] = [];
    const port: StretchPort = {
      push(_voice, clips) {
        // As postMessage with a transfer list: the buffers sent are detached here.
        sent.push(structuredClone(clips, { transfer: clips.map((c) => c.samples.buffer as ArrayBuffer) }));
        return new Promise((_, rej) => { reject = rej; });
      },
      flush: () => new Promise(() => {}),
      reset() {},
      dispose() {},
    };
    const r = rig({ stretcher: port });
    r.behind('speaker');
    const clip = cat(silence(600), sine(400));
    const trimmed = new SilenceTrimmer();
    trimmed.trim(tone(3000), true);
    const expected = trimmed.trim(clip, false).pcm;
    r.stage.push('speaker', 'speaker:1:1', clip);
    expect(Array.from(sent[0][0].samples)).toEqual(Array.from(toFloat32(expected)));
    reject(new Error('timeout'));
    await settle();
    expect(r.played[1].pcm.length).toBe(ms(750));
    expect(Array.from(r.played[1].pcm)).toEqual(Array.from(expected));
    // The caller's pcm is untouched.
    expect(clip.length).toBe(ms(1000));
  });

  it('one warning in all when the real worker port cannot start: the stage says speed-up is off, the port only rejects', async () => {
    const worker = new FakeWorker();
    const r = rig({ stretcher: createStretchWorker(() => worker as unknown as Worker) });
    r.behind('speaker');
    r.behind('participant');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.push('participant', 'participant:1:1', tone(500));
    worker.emit('error', { message: 'the module failed to load' });
    await settle();
    expect(reportWarningSpy).toHaveBeenCalledTimes(1);
    const [, message, opts] = reportWarningSpy.mock.calls[0];
    expect(opts).toMatchObject({ dedupeKey: 'speed:stretch' });
    expect(message).toMatch(/off for this page/);
    expect(message).toMatch(/could not start/);
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1']);
    expect(r.keys('participant')).toEqual(['participant:0:0', 'participant:1:1']);
  });

  it(`one warning in all after ${STRETCH_FAILURES_OFF} timeouts of the real worker port, none for a single one`, async () => {
    const worker = new FakeWorker();
    let clock!: ReturnType<typeof createVirtualClock>;
    const r = rig({ stretcher: createStretchWorker(() => worker as unknown as Worker, 1000, { setTimeout: (fn, ms) => clock.setTimeout(fn, ms) }) });
    clock = r.clock;
    r.behind('speaker');
    for (let i = 1; i <= STRETCH_FAILURES_OFF; i++) {
      r.stage.push('speaker', `speaker:1:${i}`, tone(1000));
      expect(worker.sent.filter((m) => (m.msg as { type: string }).type === 'push')).toHaveLength(i);
      r.advance(1);
      await settle();
      expect(reportWarningSpy).toHaveBeenCalledTimes(i < STRETCH_FAILURES_OFF ? 0 : 1);
    }
    const [, message, opts] = reportWarningSpy.mock.calls[0];
    expect(opts).toMatchObject({ dedupeKey: 'speed:stretch' });
    expect(message).toMatch(/off for this page/);
    expect(message).toMatch(/failed or timed out/);
    expect(r.reports.slice(1).every((x) => x.fallback === true)).toBe(true);
  });

  it(`a worker that never answers before the queue runs dry is still found out: ${STRETCH_FAILURES_OFF} timeouts after deadline drains turn stretching off once`, async () => {
    const worker = new FakeWorker();
    let clock!: ReturnType<typeof createVirtualClock>;
    const r = rig({ stretcher: createStretchWorker(() => worker as unknown as Worker, 1000, { setTimeout: (fn, ms) => clock.setTimeout(fn, ms) }) });
    clock = r.clock;
    const pushes = () => worker.sent.filter((m) => (m.msg as { type: string }).type === 'push');
    for (let i = 1; i <= STRETCH_FAILURES_OFF; i++) {
      // An idle voice, a 0.6 s clip with a hint: it goes to the worker, and its deadline (0.3 s) comes before the timeout (1 s).
      r.stage.push('speaker', `speaker:1:${i}`, tone(600), { hint: 1.5 });
      expect(pushes()).toHaveLength(i);
      r.advance(0.3);
      expect(r.keys('speaker')).toHaveLength(i);
      r.advance(0.7);
      await settle();
      r.advance(1);
      expect(reportWarningSpy).toHaveBeenCalledTimes(i < STRETCH_FAILURES_OFF ? 0 : 1);
    }
    expect(reportWarningSpy.mock.calls[0][1]).toMatch(/failed or timed out/);
    r.stage.push('speaker', 'speaker:2:1', tone(600), { hint: 1.5 });
    expect(pushes()).toHaveLength(STRETCH_FAILURES_OFF);
    expect(r.keys('speaker')).toHaveLength(STRETCH_FAILURES_OFF + 1);
  });

  it('a call a clear() dropped is no failure, even when it times out later', async () => {
    const worker = new FakeWorker();
    let clock!: ReturnType<typeof createVirtualClock>;
    const r = rig({ stretcher: createStretchWorker(() => worker as unknown as Worker, 1000, { setTimeout: (fn, ms) => clock.setTimeout(fn, ms) }) });
    clock = r.clock;
    for (let i = 1; i <= STRETCH_FAILURES_OFF + 1; i++) {
      r.stage.push('speaker', `speaker:1:${i}`, tone(600), { hint: 1.5 });
      r.stage.clear('speaker');
      r.advance(1);
      await settle();
    }
    expect(reportWarningSpy).not.toHaveBeenCalled();
    expect(worker.sent.filter((m) => (m.msg as { type: string }).type === 'push')).toHaveLength(STRETCH_FAILURES_OFF + 1);
  });

  it('a clear() after a deadline drain drops the late timeout too: it counts as no failure', async () => {
    const worker = new FakeWorker();
    let clock!: ReturnType<typeof createVirtualClock>;
    const r = rig({ stretcher: createStretchWorker(() => worker as unknown as Worker, 1000, { setTimeout: (fn, ms) => clock.setTimeout(fn, ms) }) });
    clock = r.clock;
    const pushes = () => worker.sent.filter((m) => (m.msg as { type: string }).type === 'push');
    for (let i = 1; i <= STRETCH_FAILURES_OFF; i++) {
      r.stage.push('speaker', `speaker:1:${i}`, tone(600), { hint: 1.5 });
      r.advance(0.3);
      r.stage.clear('speaker');
      r.advance(0.7);
      await settle();
      r.advance(1);
      await settle();
    }
    expect(reportWarningSpy).not.toHaveBeenCalled();
    r.stage.push('speaker', 'speaker:2:1', tone(600), { hint: 1.5 });
    expect(pushes()).toHaveLength(STRETCH_FAILURES_OFF + 1);
  });

  it('onStretchOff: called once with the voice when the cutoff comes after every clip drained; not on dispose; a throwing listener breaks nothing', async () => {
    const worker = new FakeWorker();
    let clock!: ReturnType<typeof createVirtualClock>;
    const r = rig({ stretcher: createStretchWorker(() => worker as unknown as Worker, 1000, { setTimeout: (fn, ms) => clock.setTimeout(fn, ms) }) });
    clock = r.clock;
    const throwing = vi.fn(() => { throw new Error('listener broke'); });
    const heard = vi.fn();
    r.stage.onStretchOff(throwing);
    r.stage.onStretchOff(heard);
    for (let i = 1; i <= STRETCH_FAILURES_OFF; i++) {
      expect(heard).not.toHaveBeenCalled();
      r.stage.push('speaker', `speaker:1:${i}`, tone(600), { hint: 1.5 });
      r.advance(0.3);
      r.advance(0.7);
      await settle();
      r.advance(1);
      await settle();
    }
    expect(r.keys('speaker')).toHaveLength(STRETCH_FAILURES_OFF);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith('speaker');
    expect(throwing).toHaveBeenCalledTimes(1);
    r.stage.dispose();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('onStretchOff is not called by a dispose', () => {
    const r = rig({ stretcher: createInlineStretch(() => StreamingStretch.create()) });
    const heard = vi.fn();
    r.stage.onStretchOff(heard);
    r.stage.dispose();
    expect(heard).not.toHaveBeenCalled();
  });

  it('clear() drops what waits or is in the worker, resets the voice, and drops the reply sent before it', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.behind('participant');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.push('speaker', 'speaker:1:2', tone(500));
    r.stage.push('participant', 'participant:1:1', tone(500));
    const [sp, pa] = s.pushes();
    r.stage.clear('speaker');
    r.queues.speaker.clear();
    expect(r.stage.holding('speaker')).toBe(0);
    expect(r.stage.backlogS('speaker')).toBe(0);
    expect(s.resets).toEqual(['speaker']);
    sp.resolve(back(sp.clips, { holding: true, stretching: true }));
    pa.resolve(back(pa.clips));
    await settle();
    // Nothing of the cleared voice plays, its waiting clip was never sent; the other voice is untouched.
    expect(r.keys('speaker')).toEqual(['speaker:0:0']);
    expect(r.keys('participant')).toEqual(['participant:0:0', 'participant:1:1']);
    expect(s.pushes()).toHaveLength(2);
    // The next run starts fresh: an idle voice, its stream state forgotten, its clip straight to the queue with the idle edge.
    r.stage.push('speaker', 'speaker:2:0', cat(silence(600), tone(100)));
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:2:0']);
    expect(last(r.played).pcm.length).toBe(ms(250));
    // Nor does the dropped reply's "holding" ask for a flush.
    r.advance(5);
    expect(s.calls).toHaveLength(2);
  });

  it("follows the voice's stream into the worker while its last reply said stretching, even once the voice is not behind", async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back(s.pushes()[0].clips, { holding: false, stretching: true }));
    await settle();
    r.advance(2);
    expect(r.queues.speaker.ahead()).toBeLessThan(2);
    r.stage.push('speaker', 'speaker:1:2', tone(100));
    expect(s.pushes()).toHaveLength(2);
    s.pushes()[1].resolve(back(s.pushes()[1].clips));
    await settle();
    // The stream is back in pass: the next clip goes straight to the queue.
    r.stage.push('speaker', 'speaker:1:3', tone(100));
    expect(s.pushes()).toHaveLength(2);
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:2', 'speaker:1:3']);
  });

  it("clear() forgets the stream's state: after a reply that said stretching, the next run's clip goes straight to the queue", async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back(s.pushes()[0].clips, { holding: false, stretching: true }));
    await settle();
    r.stage.clear('speaker');
    r.queues.speaker.clear();
    expect(s.resets).toEqual(['speaker']);
    r.stage.push('speaker', 'speaker:2:0', tone(100));
    expect(s.pushes()).toHaveLength(1);
    expect(last(r.keys('speaker'))).toBe('speaker:2:0');
  });

  it('keeps backlog, stream state and resets per voice', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    // The participant is not behind: straight to its queue while the speaker's stream is stretching.
    r.stage.push('participant', 'participant:1:0', tone(500));
    r.stage.push('participant', 'participant:1:1', tone(500));
    expect(r.keys('participant')).toEqual(['participant:1:0', 'participant:1:1']);
    expect(r.stage.backlogS('speaker')).toBeCloseTo(3 + LEAD_S + 0.5, 6);
    expect(r.stage.backlogS('participant')).toBeCloseTo(1 + LEAD_S, 6);
    r.stage.clear('participant');
    expect(s.resets).toEqual([]);
    expect(r.stage.holding('speaker')).toBe(1);
    r.advance(3);
    expect(s.flushes().map((c) => c.voice)).toEqual(['speaker']);
  });

  it('reports each clip: backlog at arrival, seconds in and out, rates, engine, scheduled end, the voice counts', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.advance(1);
    r.behind('speaker');
    const direct = r.reports[0];
    expect(direct).toMatchObject({
      voice: 'speaker', key: 'speaker:0:0', arrivedAt: 1000, inS: 3, trimmedS: 3, outS: 3, stretchedS: 0,
      rateMean: 1, rateMax: 1, engine: 1, backlogS: 0, entries: 0, exits: 0, starved: 0,
    });
    expect(direct.fallback).toBeUndefined();
    expect(direct.endAt).toBeCloseTo(1000 + (3 + LEAD_S) * 1000, 6);

    r.advance(0.5);
    r.stage.push('speaker', 'speaker:1:1', cat(silence(600), tone(400)), { engine: 1.2 });
    // In the worker: the backlog counts its trimmed seconds at 1×.
    expect(r.stage.backlogS('speaker')).toBeCloseTo(2.5 + LEAD_S + 0.75, 6);
    const push = s.pushes()[0];
    r.advance(0.1);
    push.resolve(back(push.clips, { entries: 1, exits: 0, starved: 2 }));
    await settle();
    const stretched = r.reports[1];
    expect(stretched).toMatchObject({
      voice: 'speaker', key: 'speaker:1:1', arrivedAt: 1500, inS: 1, trimmedS: 0.75, stretchedS: 0.75, outS: 0.6,
      rateMean: 1.25, rateMax: 1.3, engine: 1.2, entries: 1, exits: 0, starved: 2,
    });
    expect(stretched.fallback).toBeUndefined();
    expect(stretched.backlogS).toBeCloseTo(2.5 + LEAD_S, 6);
    expect(stretched.endAt).toBeCloseTo(r.clock.now() + r.queues.speaker.ahead() * 1000, 6);
    expect(stretched.endAt).toBeCloseTo(1600 + (2.4 + LEAD_S + 0.6) * 1000, 6);
    expect(r.stage.backlogS('speaker')).toBe(r.queues.speaker.ahead());

    // A direct clip later carries nothing new: the counts were reported with the clip that brought them.
    r.advance(2);
    r.stage.push('speaker', 'speaker:1:2', tone(100));
    expect(r.reports[2]).toMatchObject({ key: 'speaker:1:2', stretchedS: 0, rateMean: 1, entries: 0, starved: 0 });
    expect(s.pushes()).toHaveLength(1);
  });

  it('reports the stream counts as what happened since the voice\'s previous report, never below 0, also when a stretcher restarts at 0', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    const sendReply = async (key: ClipKey, o: Partial<StretchReply>) => {
      r.stage.push('speaker', key, tone(500));
      const push = s.pushes()[s.pushes().length - 1];
      push.resolve(back(push.clips, o));
      await settle();
      return last(r.reports);
    };
    expect(await sendReply('speaker:1:1', { entries: 2, exits: 1, starved: 1 })).toMatchObject({ entries: 2, exits: 1, starved: 1 });
    expect(await sendReply('speaker:1:2', { entries: 3, exits: 3, starved: 1 })).toMatchObject({ entries: 1, exits: 2, starved: 0 });
    // A replaced stretcher counts from 0 again: its counts are new events, not a step back.
    expect(await sendReply('speaker:1:3', { entries: 1, exits: 0, starved: 0 })).toMatchObject({ entries: 1, exits: 0, starved: 0 });
    // A clip on the direct path carries no event.
    r.advance(10);
    r.stage.push('speaker', 'speaker:1:4', tone(100));
    expect(last(r.reports)).toMatchObject({ entries: 0, exits: 0, starved: 0 });
  });

  it('two runs on one stage: the second run, which never stretches, counts no entries, exits or starved flushes of the first', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    const run = () => {
      const facts = new SpeedFacts({ conversation: () => undefined, speed: () => ({ mode: 'auto', max: 1.5, fixed: 1 }), backlogS: () => 0, clock: createVirtualClock(0) });
      const off = r.stage.onReport((rep) => facts.report(rep));
      return { facts, off };
    };
    const a = run();
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    const push = s.pushes()[0];
    push.resolve(back(push.clips, { entries: 2, exits: 2, starved: 1 }));
    await settle();
    expect(a.facts.summaries(SPEED_DEFAULTS)[0]).toMatchObject({ stretch_entries: 2, stretch_exits: 2, starved_flushes: 1 });
    a.off();
    r.stage.clear();
    r.queues.speaker.clear();

    const b = run();
    r.stage.push('speaker', 'speaker:2:1', tone(500));
    r.stage.push('speaker', 'speaker:2:2', tone(500));
    expect(b.facts.summaries(SPEED_DEFAULTS)[0]).toMatchObject({ clips: 2, stretch_entries: 0, stretch_exits: 0, starved_flushes: 0 });
  });

  describe('a run stopped while behind: the next run on the stage counts none of its stream events', () => {
    const runOn = (r: ReturnType<typeof rig>) => {
      const facts = new SpeedFacts({ conversation: () => undefined, speed: () => ({ mode: 'auto', max: 1.5, fixed: 1 }), backlogS: () => 0, clock: createVirtualClock(0) });
      const off = r.stage.onReport((rep) => facts.report(rep));
      return { facts, off };
    };
    const stop = (r: ReturnType<typeof rig>, run: ReturnType<typeof runOn>) => {
      run.off();
      r.stage.clear();
      r.queues.speaker.clear();
    };

    it('the events of audio the worker still held, which never played', async () => {
      const s = scripted();
      const r = rig({ stretcher: s.port });
      const a = runOn(r);
      r.behind('speaker');
      r.stage.push('speaker', 'speaker:1:1', tone(500));
      const push = s.pushes()[0];
      // The worker keeps the clip: the reply carries the stream's events but no audio.
      push.resolve(back([], { holding: true, stretching: true, entries: 1, exits: 0, starved: 1 }));
      await settle();
      stop(r, a);

      const b = runOn(r);
      r.stage.push('speaker', 'speaker:2:1', tone(500));
      expect(b.facts.summaries(SPEED_DEFAULTS)[0]).toMatchObject({ clips: 1, stretch_entries: 0, stretch_exits: 0, starved_flushes: 0 });
    });

    it('the events of a call the stop overtook, answered after it', async () => {
      const s = scripted();
      const r = rig({ stretcher: s.port });
      const a = runOn(r);
      r.behind('speaker');
      r.stage.push('speaker', 'speaker:1:1', tone(500));
      const overtaken = s.pushes()[0];
      stop(r, a);
      // The worker's counts are cumulative: this late answer's events are in every later answer too.
      overtaken.resolve(back(overtaken.clips, { entries: 2, exits: 1, starved: 1 }));
      await settle();

      const b = runOn(r);
      r.behind('speaker');
      r.stage.push('speaker', 'speaker:2:1', tone(500));
      const next = s.pushes()[1];
      next.resolve(back(next.clips, { entries: 3, exits: 1, starved: 1 }));
      await settle();
      expect(b.facts.summaries(SPEED_DEFAULTS)[0]).toMatchObject({ stretch_entries: 1, stretch_exits: 0, starved_flushes: 0 });
    });
  });

  it('a clip the queue refuses does not hold back the clips after it: they are enqueued, the clip leaves the worker list, and the voice goes idle', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    const changes: LegName[] = [];
    r.stage.onChange((v) => changes.push(v));
    for (const k of ['speaker:1:1', 'speaker:1:2', 'speaker:1:3'] as const) r.stage.push('speaker', k, tone(300));
    const real = r.queues.speaker.enqueue.bind(r.queues.speaker);
    r.queues.speaker.enqueue = (key, pcm) => {
      if (key === 'speaker:1:2') throw new Error('refused');
      return real(key, pcm);
    };
    const [first] = s.pushes();
    first.resolve(back(first.clips));
    await settle();
    // The first push carried clip 1 alone; the rest went together in the next one.
    const second = s.pushes()[1];
    changes.length = 0;
    second.resolve(back(second.clips));
    await settle();
    expect(r.keys('speaker')).toEqual(['speaker:0:0', 'speaker:1:1', 'speaker:1:3']);
    expect(r.stage.holding('speaker')).toBe(0);
    expect(changes).toContain('speaker');
    expect(reportWarningSpy).toHaveBeenCalledWith('PlaybackSpeed', expect.stringContaining('refused'), expect.objectContaining({ dedupeKey: 'speed:enqueue' }));
  });

  it('turning the setting off resets the voice\'s trimmer and, when its last reply carried a rate, its stretcher: back on, it starts from 1× with nothing carried', async () => {
    let on = true;
    const s = scripted();
    const r = rig({ speed: () => (on ? AUTO : SPEED_OFF), stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    const push = s.pushes()[0];
    push.resolve(back(push.clips, { carrying: true }));
    await settle();
    // A trailing run of silence the trimmer carries into the next clip.
    r.stage.push('speaker', 'speaker:1:2', cat(tone(100), silence(1500)));
    const carried = s.pushes().length;
    s.pushes()[carried - 1].resolve(back(s.pushes()[carried - 1].clips, { carrying: true }));
    await settle();
    on = false;
    r.stage.push('speaker', 'speaker:1:3', tone(100));
    expect(s.resets).toEqual(['speaker']);
    on = true;
    const before = s.pushes().length;
    // Back on, the voice still has audio queued: a carried silence run would shorten this clip's leading silence to 200 ms; fresh, it keeps 350.
    r.stage.push('speaker', 'speaker:2:0', cat(silence(1500), tone(100)));
    expect(s.pushes()).toHaveLength(before + 1);
    expect(s.pushes()[before].clips[0].samples.length).toBe(ms(450));
  });

  it('sends every clip with a finite hint and engine factor of at least 1', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    const facts: Array<ClipFacts | undefined> = [undefined, { hint: NaN, engine: 0.5 }, { hint: Infinity, engine: -Infinity }, { hint: 0.8, engine: NaN }, { hint: 1.4, engine: 1.3 }];
    facts.forEach((f, i) => r.stage.push('speaker', `speaker:1:${i}`, tone(200), f));
    s.pushes()[0].resolve(back(s.pushes()[0].clips));
    await settle();
    s.pushes()[1].resolve(back(s.pushes()[1].clips));
    await settle();
    expect(s.pushes().flatMap((c) => c.clips).map((c) => [c.hint, c.engine])).toEqual([[1, 1], [1, 1], [1, 1], [1, 1], [1.4, 1.3]]);
    expect(r.reports.slice(1).map((x) => x.engine)).toEqual([1, 1, 1, 1, 1.3]);
  });

  it('dispose() disposes the stretcher, and nothing of a clip in the worker plays afterwards', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port });
    r.behind('speaker');
    r.stage.push('speaker', 'speaker:1:1', tone(500));
    r.stage.dispose();
    expect(s.port.dispose).toHaveBeenCalledTimes(1);
    s.pushes()[0].reject(new Error('disposed'));
    await settle();
    expect(r.keys('speaker')).toEqual(['speaker:0:0']);
    expect(reportWarningSpy).not.toHaveBeenCalled();
  });

  it('a voice crossing the 2 s line and back: every clip comes out once, whole, under its key, in order', async () => {
    const w = inline();
    const r = rig({ stretcher: w.port });
    const said: ClipKey[] = [];
    const say = (pcm: Int16Array) => {
      const key: ClipKey = `speaker:1:${said.length}`;
      said.push(key);
      r.stage.push('speaker', key, pcm);
    };
    const wait = async (seconds: number) => {
      for (let t = 0; t < seconds - 1e-9; t += 0.125) {
        await w.settled();
        r.advance(0.125);
      }
      await w.settled();
    };
    // 7 s of speech in 0.5 s chunks, one every 0.125 s: the backlog climbs past 2 s (an empty chunk among them).
    for (let i = 0; i < 14; i++) {
      say(sine(500));
      if (i === 10) say(new Int16Array(0));
      await wait(0.125);
    }
    expect(r.stage.backlogS('speaker')).toBeGreaterThan(4);
    // Then sentences with pauses, slower than they play: it drains.
    for (let i = 0; i < 16; i++) {
      say(cat(sine(300), silence(200)));
      await wait(1);
    }
    await wait(3);
    expect(r.reports.map((x) => x.key)).toEqual(said);
    expect(r.keys('speaker')).toEqual(said.filter((_, i) => i !== 11));
    expect(r.stage.holding('speaker')).toBe(0);
    expect(Math.max(...r.reports.map((x) => x.rateMax))).toBeGreaterThan(1);
    const final = last(r.reports);
    expect(r.reports.reduce((n, x) => n + x.entries, 0)).toBeGreaterThanOrEqual(1);
    expect(r.reports.reduce((n, x) => n + x.exits, 0)).toBeGreaterThanOrEqual(1);
    // Back below the line, the voice's clips go straight to the queue again.
    expect(final).toMatchObject({ stretchedS: 0, rateMean: 1 });
  });
});

describe('SpeedStage — fixed speed', () => {
  const FIXED = (fixed: number): PlaybackSpeed => ({ mode: 'fixed', max: 1.5, fixed });

  it('at 1.0 with no facts, enqueues the very same untrimmed pcm and never calls the port', () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1) });
    const clip = cat(silence(1000), tone(500));
    r.stage.push('speaker', 'speaker:1:0', clip);
    expect(r.played[0].pcm).toBe(clip);
    expect(s.calls).toEqual([]);
    expect(r.stage.holding('speaker')).toBe(0);
  });

  it('sends a clip of rate 1.5 untrimmed, with its rate, even on an idle voice', () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    const clip = cat(silence(1000), tone(500));
    r.stage.push('speaker', 'speaker:1:0', clip, { rate: 1.5 });
    expect(s.pushes()).toHaveLength(1);
    expect(s.pushes()[0].clips).toHaveLength(1);
    expect(s.pushes()[0].clips[0]).toMatchObject({ rate: 1.5 });
    expect(s.pushes()[0].clips[0].samples.length).toBe(clip.length);
    expect(r.played).toHaveLength(0);
  });

  it('never sends a rate for a clip of rate 1: it goes straight to the queue, after what the voice holds, in order', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    r.stage.push('speaker', 'speaker:1:0', tone(500), { rate: 1.5 });
    r.stage.push('speaker', 'speaker:1:1', tone(400), { rate: 1.5 });
    const plain = cat(silence(600), tone(300));
    r.stage.push('speaker', 'speaker:1:2', plain, { rate: 1.0004 });
    const pushedRates = s.pushes().flatMap((c) => c.clips.map((x) => x.rate));
    expect(pushedRates).toEqual([1.5]);
    expect(r.keys('speaker')).toEqual(['speaker:1:0', 'speaker:1:1', 'speaker:1:2']);
    expect(r.played[2].pcm).toBe(plain);
    expect(s.resets).toEqual(['speaker']);
    // A clip with no rate (facts failed) plays at 1 too.
    r.stage.push('speaker', 'speaker:1:3', tone(100));
    expect(r.keys('speaker')).toHaveLength(4);
    expect(s.pushes()).toHaveLength(1);
    // The late reply to the dropped call is ignored.
    s.pushes()[0].resolve(back(s.pushes()[0].clips));
    await settle();
    expect(r.keys('speaker')).toHaveLength(4);
  });

  it('waits FIXED_ENTRY_WAIT_MS before the starvation flush of a stream that is entering on an empty queue; a new push cancels the wait', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    r.stage.push('speaker', 'speaker:1:0', tone(50), { rate: 1.5 });
    s.pushes()[0].resolve(back([], { holding: true, entering: true }));
    await settle();
    r.advance((FIXED_ENTRY_WAIT_MS - 1) / 1000);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.002);
    expect(s.flushes()).toHaveLength(1);
    s.flushes()[0].resolve(back(s.pushes()[0].clips, { holding: false }));
    await settle();
    expect(r.keys('speaker')).toEqual(['speaker:1:0']);

    // A second clip at 100 ms cancels the wait, and is sent.
    const t = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    const before = s.pushes().length;
    t.stage.push('speaker', 'speaker:2:0', tone(50), { rate: 1.5 });
    s.pushes()[before].resolve(back([], { holding: true, entering: true }));
    await settle();
    t.advance(0.1);
    t.stage.push('speaker', 'speaker:2:1', tone(50), { rate: 1.5 });
    expect(s.pushes()).toHaveLength(before + 2);
    t.advance(0.15);
    expect(s.flushes()).toHaveLength(1);
  });

  it('an entering stream behind audio still queued is flushed only when the queue falls to FIXED_STARVE_MARGIN_S, not at once', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    // The end of the utterance before, 0.2 s at 1×, still to play.
    r.stage.push('speaker', 'speaker:0:0', tone(200));
    const ahead = r.queues.speaker.ahead();
    expect(ahead).toBeGreaterThan(FIXED_STARVE_MARGIN_S);
    expect(ahead).toBeLessThan(STARVE_MARGIN_S);
    r.stage.push('speaker', 'speaker:1:0', tone(50), { rate: 1.5 });
    s.pushes()[0].resolve(back([], { holding: true, entering: true, stretching: true }));
    await settle();
    expect(s.flushes()).toHaveLength(0);
    r.advance(ahead - FIXED_STARVE_MARGIN_S - 0.001);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.002);
    expect(s.flushes()).toHaveLength(1);
  });

  it('a queue with a few milliseconds left counts as empty: the entering stream still waits FIXED_ENTRY_WAIT_MS', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    r.stage.push('speaker', 'speaker:0:0', tone(100));
    r.advance(r.queues.speaker.ahead() - 0.005);
    expect(r.queues.speaker.ahead()).toBeGreaterThan(0);
    r.stage.push('speaker', 'speaker:1:0', tone(50), { rate: 1.5 });
    s.pushes()[0].resolve(back([], { holding: true, entering: true, stretching: true }));
    await settle();
    r.advance((FIXED_ENTRY_WAIT_MS - 1) / 1000);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.002);
    expect(s.flushes()).toHaveLength(1);
  });

  it('a stream that has entered but put nothing in the empty queue yet waits FIXED_ENTRY_WAIT_MS for more input too', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    r.stage.push('speaker', 'speaker:1:0', tone(200), { rate: 1.5 });
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.advance((FIXED_ENTRY_WAIT_MS - 1) / 1000);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.002);
    expect(s.flushes()).toHaveLength(1);
  });

  it('a stretching stream is flushed when its queue falls to FIXED_STARVE_MARGIN_S, not STARVE_MARGIN_S', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(0.8) });
    r.stage.push('speaker', 'speaker:1:0', tone(500), { rate: 0.8 });
    s.pushes()[0].resolve(back([s.pushes()[0].clips[0]], { holding: true, stretching: true }));
    r.stage.push('speaker', 'speaker:1:1', tone(500), { rate: 0.8 });
    await settle();
    const push = s.pushes()[1];
    push.resolve(back([], { holding: true, stretching: true }));
    await settle();
    const ahead = r.queues.speaker.ahead();
    expect(ahead).toBeGreaterThan(STARVE_MARGIN_S);
    r.advance(ahead - STARVE_MARGIN_S + 0.01);
    expect(s.flushes()).toHaveLength(0);
    r.advance(STARVE_MARGIN_S - FIXED_STARVE_MARGIN_S - 0.02);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.02);
    expect(s.flushes()).toHaveLength(1);
  });

  it('turns stretching off after three failures in a row: one fixed-mode warning, every clip once, in order, at 1×', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(1.5) });
    const clips = [tone(100), tone(110), tone(120)];
    for (let i = 0; i < STRETCH_FAILURES_OFF; i++) {
      r.stage.push('speaker', `speaker:1:${i}`, clips[i], { rate: 1.5 });
      s.pushes()[i].reject(new Error('boom'));
      await settle();
    }
    expect(reportWarningSpy).toHaveBeenCalledTimes(1);
    expect(reportWarningSpy.mock.calls[0][1]).toMatch(/^Playback speed is off for this page/);
    expect(r.keys('speaker')).toEqual(['speaker:1:0', 'speaker:1:1', 'speaker:1:2']);
    expect(r.played.map((p) => p.pcm)).toEqual(clips);
    // From then on, a clip of any rate plays at 1×, untrimmed.
    const more = cat(silence(600), tone(100));
    r.stage.push('speaker', 'speaker:1:3', more, { rate: 1.5 });
    expect(r.played[3].pcm).toBe(more);
    expect(s.pushes()).toHaveLength(STRETCH_FAILURES_OFF);
  });

  it('arms the starvation timer for ahead() − FIXED_STARVE_MARGIN_S behind a deep queue at rate 0.5, and loses or repeats no clip across 50', async () => {
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => FIXED(0.5) });
    r.stage.push('speaker', 'speaker:0:0', tone(30000));
    expect(s.calls).toEqual([]);
    const ahead = r.queues.speaker.ahead();
    expect(ahead).toBeGreaterThan(30);
    r.stage.push('speaker', 'speaker:1:0', tone(100), { rate: 0.5 });
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.advance(ahead - FIXED_STARVE_MARGIN_S - 0.01);
    expect(s.flushes()).toHaveLength(0);
    r.advance(0.02);
    expect(s.flushes()).toHaveLength(1);
    s.flushes()[0].resolve(back(s.pushes()[0].clips));
    await settle();
    for (let i = 1; i < 50; i++) {
      r.stage.push('speaker', `speaker:1:${i}`, tone(100), { rate: 0.5 });
      const call = s.calls[s.calls.length - 1];
      call.resolve(back(call.clips));
      await settle();
    }
    const keys = r.keys('speaker');
    expect(keys).toEqual(['speaker:0:0', ...Array.from({ length: 50 }, (_, i) => `speaker:1:${i}`)]);
    expect(r.stage.holding('speaker')).toBe(0);
  });

  it('after a clear during a fixed stretch, an auto clip below the entry rule goes the direct path; the stretcher was reset once', async () => {
    let speed: PlaybackSpeed = FIXED(1.5);
    const s = scripted();
    const r = rig({ stretcher: s.port, speed: () => speed });
    r.stage.push('speaker', 'speaker:1:0', tone(500), { rate: 1.5 });
    s.pushes()[0].resolve(back([], { holding: true, stretching: true }));
    await settle();
    r.stage.clear('speaker');
    speed = AUTO;
    r.stage.push('speaker', 'speaker:2:0', tone(1000));
    expect(r.keys('speaker')).toEqual(['speaker:2:0']);
    expect(s.pushes()).toHaveLength(1);
    expect(s.resets).toEqual(['speaker']);
  });
});

describe('SpeedStage — fixed speed, streamed arrival (real stretcher)', () => {
  const STEP_S = 0.005;
  /** A tone whose phase runs on across chunks, as one stream cut into pieces. */
  const toneStream = () => {
    let k = 0;
    return (seconds: number) => {
      const x = new Int16Array(Math.round(seconds * RATE));
      for (let i = 0; i < x.length; i++) x[i] = Math.round(6000 * Math.sin((2 * Math.PI * 220 * k++) / RATE));
      return x;
    };
  };

  /**
   * `totalS` of speech in chunks of `chunkS`, arriving at `arrival` × real time, every chunk at the fixed client rate
   * `rate`, through the real stretcher on a virtual clock (5 ms steps); then played out. What it measures:
   * - `at1xS`: seconds of the clips that arrived after the first entry and played at 1× (rateMax 1);
   * - `rateMean`: the clips' rates, weighted by their seconds;
   * - `starvedBeforeLast`: starvation flushes before the last chunk arrived;
   * - `gapS`: silence between clips once the first has started.
   */
  async function stream(o: { arrival: number; rate: number; chunkS: number; totalS?: number }) {
    const w = inline();
    let firstEntryMs: number | undefined;
    const seen = (atS: number) => (reply: StretchReply) => {
      if (firstEntryMs === undefined && reply.entries > 0) firstEntryMs = atS * 1000;
      return reply;
    };
    const port: StretchPort = {
      ...w.port,
      push: (voice, clips, aheadS, atS) => w.port.push(voice, clips, aheadS, atS).then(seen(atS)),
      flush: (voice, atS) => w.port.flush(voice, atS).then(seen(atS)),
    };
    const r = rig({ stretcher: port, speed: () => ({ mode: 'fixed', max: 1.5, fixed: o.rate }) });
    // The stage owns the stretcher: disposing it frees the stretcher's WASM memory, whatever the case's outcome.
    try {
      const next = toneStream();
      const count = Math.round((o.totalS ?? 10) / o.chunkS);
      const until = async (ms: number) => {
        while (r.clock.now() < ms - 1e-6) {
          r.advance(Math.min(STEP_S, (ms - r.clock.now()) / 1000));
          await w.settled();
        }
      };
      for (let i = 0; i < count; i++) {
        await until(((i * o.chunkS) / o.arrival) * 1000);
        r.stage.push('speaker', `speaker:1:${i}`, next(o.chunkS), { rate: o.rate });
        await w.settled();
      }
      const starvedBeforeLast = r.reports.reduce((n, x) => n + x.starved, 0);
      await until(r.clock.now() + 3000);
      expect(r.reports).toHaveLength(count);
      expect(r.stage.holding('speaker')).toBe(0);
      const sum = (xs: readonly ClipReport[], f: (x: ClipReport) => number) => xs.reduce((n, x) => n + f(x), 0);
      const after = r.reports.filter((x) => firstEntryMs !== undefined && x.arrivedAt > firstEntryMs);
      let gapS = 0;
      for (let i = 1; i < r.played.length; i++) gapS += Math.max(0, r.played[i].at - (r.played[i - 1].at + r.played[i - 1].pcm.length / RATE));
      return {
        at1xS: sum(after.filter((x) => x.rateMax === 1), (x) => x.trimmedS),
        rateMean: sum(r.reports, (x) => x.rateMean * x.trimmedS) / sum(r.reports, (x) => x.trimmedS),
        starvedBeforeLast,
        gapS,
        keys: r.keys('speaker'),
        count,
      };
    } finally {
      r.stage.dispose();
    }
  }

  it("keeps FIXED_STARVE_MARGIN_S above the queue's STARVED_S, so a flush has time to come back, and below its LEAD_S, which a stream arriving as fast as it plays keeps queued", () => {
    expect(FIXED_STARVE_MARGIN_S).toBeGreaterThan(STARVED_S);
    expect(FIXED_STARVE_MARGIN_S).toBeLessThan(LEAD_S);
  });

  // The rows of the final review's C1 table: speech that arrives at about the speed it plays at, in small pieces.
  const rows: Array<{ arrival: number; rate: number; chunkS: number; what: string }> = [
    { arrival: 1.0, rate: 0.8, chunkS: 0.04, what: 'a speech-to-speech service slowed to 0.8, 40 ms deltas' },
    { arrival: 1.0, rate: 0.8, chunkS: 0.1, what: 'a speech-to-speech service slowed to 0.8, 100 ms deltas' },
    { arrival: 1.25, rate: 1.6 / 1.3, chunkS: 0.1, what: 'Soniox at fixed 1.6 and above (engine 1.3)' },
    { arrival: 1.25, rate: 1.5 / 1.3, chunkS: 0.1, what: 'Soniox at fixed 1.5 (engine 1.3)' },
    { arrival: 1.6, rate: 1.5, chunkS: 0.1, what: 'a voice that ignores speed, generated at 1.6× real time, at fixed 1.5' },
  ];
  for (const row of rows) {
    it(`${row.what}: arriving at ${row.arrival}× real time in ${row.chunkS * 1000} ms chunks, nothing after the first entry plays at 1×, the rate is ${row.rate.toFixed(3)}, and the stream neither restarts nor stops`, async () => {
      const m = await stream(row);
      const said = `at1xS ${m.at1xS.toFixed(2)}, rateMean ${m.rateMean.toFixed(3)}, starved before the last chunk ${m.starvedBeforeLast}, gaps ${m.gapS.toFixed(3)} s`;
      expect(m.at1xS, said).toBeLessThan(0.02);
      expect(Math.abs(m.rateMean - row.rate) / row.rate, said).toBeLessThan(0.02);
      expect(m.starvedBeforeLast, said).toBe(0);
      expect(m.gapS, said).toBeLessThan(0.001);
      expect(m.keys).toEqual(Array.from({ length: m.count }, (_, i) => `speaker:1:${i}`));
    }, 120_000);
  }
});

describe('toFloat32 / toInt16', () => {
  it('returns every Int16 value unchanged through Float32 and back, the extremes included', () => {
    const all = new Int16Array(65536);
    for (let i = 0; i < all.length; i++) all[i] = i - 32768;
    const f = toFloat32(all);
    expect(f).toBeInstanceOf(Float32Array);
    expect([f[0], f[65535]]).toEqual([-1, 32767 / 32768]);
    const again = toInt16(f);
    expect(again).toBeInstanceOf(Int16Array);
    expect(again.length).toBe(all.length);
    expect(again.every((v, i) => v === all[i])).toBe(true);
    expect([again[0], again[65535]]).toEqual([-32768, 32767]);
  });

  it('toInt16 rounds and clamps', () => {
    expect(Array.from(toInt16(new Float32Array([1, 1.5, -1, -2, 0.5 / 32768, 0.4 / 32768])))).toEqual([32767, 32767, -32768, -32768, 1, 0]);
  });
});
