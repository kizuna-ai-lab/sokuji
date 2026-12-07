// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import type { StretchClip, StretchReply } from '../stage';
import { STRETCH_SAMPLE_RATE, StreamingStretch } from './streamingStretch';
import { createStretchHandler, createStretchWorker } from './stretchWorker';
import { serveStretch, type FromWorker, type ToWorker } from './stretchHandler';
import { createInlineStretch } from './inlineStretch';

const SR = STRETCH_SAMPLE_RATE;
let nextClip = 1;
function tone(seconds: number): StretchClip {
  const samples = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < samples.length; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR);
  return { id: nextClip++, samples, hint: 0, engine: 1, cap: 1.5 };
}
/** Pushes until the voice's stream is entered or `max` pushes have gone. */
async function pushUntilStretching(h: ReturnType<typeof createStretchHandler>, voice: 'speaker' | 'participant', id0: number): Promise<StretchReply> {
  let last: StretchReply | undefined;
  for (let i = 0; i < 6; i++) {
    const r = await h({ id: id0 + i, voice, type: 'push', clips: [tone(0.5)], aheadS: 3, atS: 0 });
    if (!('reply' in r)) throw new Error('unexpected error reply');
    last = r.reply;
    if (last.stretching) break;
  }
  return last!;
}

describe('createStretchHandler', () => {
  it('keeps one stretcher per voice, and a reset touches one voice only', async () => {
    const h = createStretchHandler(() => StreamingStretch.create());
    const a = await pushUntilStretching(h, 'speaker', 1);
    const b = await pushUntilStretching(h, 'participant', 100);
    expect(a.stretching).toBe(true);
    expect(b.stretching).toBe(true);

    expect(await h({ id: 200, voice: 'speaker', type: 'reset' })).toMatchObject({ id: 200, reply: { stretching: false } });

    const after = await h({ id: 201, voice: 'participant', type: 'push', clips: [tone(0.1)], aheadS: 3, atS: 0 });
    expect(after).toMatchObject({ reply: { stretching: true } });
    const speaker = await h({ id: 202, voice: 'speaker', type: 'push', clips: [tone(0.1)], aheadS: 0, atS: 0 });
    expect(speaker).toMatchObject({ reply: { stretching: false } });
  });

  it('answers a reset of a voice never used with an empty reply', async () => {
    const h = createStretchHandler(() => StreamingStretch.create());
    expect(await h({ id: 1, voice: 'speaker', type: 'reset' })).toEqual({
      id: 1,
      reply: { clips: [], holding: false, stretching: false, entering: false, entries: 0, exits: 0, starved: 0 },
    });
  });

  it('answers unavailable for this message and every later one when the module cannot load', async () => {
    const make = vi.fn(async (): Promise<StreamingStretch> => { throw new Error('no wasm'); });
    const h = createStretchHandler(make);
    expect(await h({ id: 1, voice: 'speaker', type: 'push', clips: [tone(0.1)], aheadS: 0, atS: 0 })).toEqual({ id: 1, error: 'no wasm', unavailable: true });
    expect(await h({ id: 2, voice: 'participant', type: 'flush', atS: 0 })).toMatchObject({ id: 2, unavailable: true });
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('answers an error, not unavailable, when one request fails, and starts that voice afresh', async () => {
    const h = createStretchHandler(() => StreamingStretch.create());
    const bad = { id: 1, samples: undefined as unknown as Float32Array, hint: 0, engine: 1, cap: 1.5 };
    const r = await h({ id: 1, voice: 'speaker', type: 'push', clips: [bad], aheadS: 0, atS: 0 });
    expect(r).toMatchObject({ id: 1, error: expect.any(String) });
    expect('unavailable' in r).toBe(false);
    expect(await h({ id: 2, voice: 'speaker', type: 'push', clips: [tone(0.1)], aheadS: 0, atS: 0 })).toMatchObject({ id: 2, reply: expect.any(Object) });
  });

  it('disposes the stretcher a failed request drops, and the counts go on from where they were instead of back to 0', async () => {
    const made: StreamingStretch[] = [];
    const h = createStretchHandler(async () => {
      const s = await StreamingStretch.create();
      vi.spyOn(s, 'dispose');
      made.push(s);
      return s;
    });
    const before = await pushUntilStretching(h, 'speaker', 1);
    expect(before.entries).toBeGreaterThanOrEqual(1);
    const bad = { id: 1, samples: undefined as unknown as Float32Array, hint: 0, engine: 1, cap: 1.5 };
    expect(await h({ id: 50, voice: 'speaker', type: 'push', clips: [bad], aheadS: 0, atS: 0 })).toMatchObject({ error: expect.any(String) });
    expect(made).toHaveLength(1);
    expect(made[0].dispose).toHaveBeenCalledTimes(1);
    const after = await h({ id: 51, voice: 'speaker', type: 'push', clips: [tone(0.1)], aheadS: 0, atS: 0 });
    expect(made).toHaveLength(2);
    expect(after).toMatchObject({ reply: { entries: before.entries, exits: before.exits, starved: before.starved } });
  });

  it('still answers the error when disposing the dropped stretcher throws', async () => {
    const h = createStretchHandler(async () => {
      const s = await StreamingStretch.create();
      vi.spyOn(s, 'dispose').mockImplementation(() => { throw new Error('dispose failed'); });
      return s;
    });
    const bad = { id: 1, samples: undefined as unknown as Float32Array, hint: 0, engine: 1, cap: 1.5 };
    expect(await h({ id: 1, voice: 'speaker', type: 'push', clips: [bad], aheadS: 0, atS: 0 })).toMatchObject({ id: 1, error: expect.any(String) });
  });
});

describe('serveStretch', () => {
  const msg: ToWorker = { id: 7, voice: 'speaker', type: 'reset' };

  it('posts the handler\'s reply with its buffers', async () => {
    const posts: Array<[FromWorker, ArrayBuffer[]]> = [];
    const reply: FromWorker = { id: 7, reply: { ...{ clips: [], holding: false, stretching: false, entering: false, entries: 0, exits: 0, starved: 0 } } };
    await serveStretch(async () => reply, (out, transfer) => { posts.push([out, transfer]); })(msg);
    expect(posts).toEqual([[reply, []]]);
  });

  it('answers a rejected handler, or a reply that cannot be posted, with an error reply for that message', async () => {
    const posts: FromWorker[] = [];
    const post = (out: FromWorker) => { posts.push(out); };
    await serveStretch(async () => { throw new Error('boom'); }, post)(msg);
    expect(posts).toEqual([{ id: 7, error: 'boom' }]);

    posts.length = 0;
    let first = true;
    await serveStretch(async () => ({ id: 7, reply: { clips: [], holding: false, stretching: false, entering: false, entries: 0, exits: 0, starved: 0 } }), (out) => {
      if (first) { first = false; throw new Error('cannot clone'); }
      posts.push(out);
    })(msg);
    expect(posts).toEqual([{ id: 7, error: 'cannot clone' }]);
  });

  it('leaves nothing unhandled when even the error reply cannot be posted', async () => {
    await expect(serveStretch(async () => { throw new Error('boom'); }, () => { throw new Error('closed'); })(msg)).resolves.toBeUndefined();
  });
});

class FakeWorker {
  sent: { msg: any; transfer: Transferable[] }[] = [];
  terminated = false;
  private listeners: Record<string, ((e: any) => void)[]> = {};
  postMessage(msg: unknown, transfer: Transferable[] = []) { this.sent.push({ msg, transfer }); }
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  terminate() { this.terminated = true; }
  emit(type: string, e: unknown) { for (const fn of this.listeners[type] ?? []) fn(e); }
  reply(data: unknown) { this.emit('message', { data }); }
}
function virtualClock() {
  let now = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  return {
    setTimeout(fn: () => void, ms: number) {
      const t = { at: now + ms, fn, live: true };
      timers.push(t);
      return () => { t.live = false; };
    },
    advance(ms: number) {
      now += ms;
      for (const t of timers) if (t.live && t.at <= now) { t.live = false; t.fn(); }
    },
  };
}
const EMPTY: StretchReply = { clips: [], holding: false, stretching: false, entering: false, entries: 0, exits: 0, starved: 0 };
function setup(timeoutMs = 1000) {
  const worker = new FakeWorker();
  const create = vi.fn(() => worker as unknown as Worker);
  const clock = virtualClock();
  const port = createStretchWorker(create, timeoutMs, clock);
  return { worker, create, clock, port };
}

describe('createStretchWorker', () => {
  it('creates the worker on the first push, not before', async () => {
    const { create, port, worker } = setup();
    expect(create).not.toHaveBeenCalled();
    port.reset('speaker');
    await expect(port.flush('speaker', 0)).resolves.toEqual(EMPTY);
    expect(create).not.toHaveBeenCalled();
    void port.push('speaker', [tone(0.1)], 1, 0).catch(() => {});
    expect(create).toHaveBeenCalledTimes(1);
    expect(worker.sent).toHaveLength(1);
  });

  it('resolves each call by its id, whatever order the replies come in, and transfers the clips buffers', async () => {
    const { worker, port } = setup();
    const c1 = tone(0.1);
    const buf = c1.samples.buffer;
    const p1 = port.push('speaker', [c1], 1.5, 0);
    const p2 = port.push('participant', [tone(0.1)], 0, 0);
    const [m1, m2] = worker.sent;
    expect(m1.msg).toMatchObject({ type: 'push', voice: 'speaker', aheadS: 1.5, atS: 0 });
    expect(m1.transfer).toContain(buf);
    worker.reply({ id: m2.msg.id, reply: { ...EMPTY, entries: 2 } });
    worker.reply({ id: m1.msg.id, reply: { ...EMPTY, entries: 1 } });
    await expect(p1).resolves.toMatchObject({ entries: 1 });
    await expect(p2).resolves.toMatchObject({ entries: 2 });
  });

  it('sends flush and reset with the voice, reset without waiting for a reply', async () => {
    const { worker, port } = setup();
    void port.push('speaker', [tone(0.1)], 0, 0).catch(() => {});
    const f = port.flush('speaker', 0);
    port.reset('speaker');
    expect(worker.sent.map((s) => s.msg.type)).toEqual(['push', 'flush', 'reset']);
    worker.reply({ id: worker.sent[1].msg.id, reply: EMPTY });
    await expect(f).resolves.toEqual(EMPTY);
    worker.reply({ id: worker.sent[2].msg.id, reply: EMPTY });
  });

  it('rejects with the worker\'s error, and the port keeps working', async () => {
    const { worker, port } = setup();
    const p = port.push('speaker', [tone(0.1)], 0, 0);
    worker.reply({ id: worker.sent[0].msg.id, error: 'boom' });
    await expect(p).rejects.toThrow('boom');
    const q = port.push('speaker', [tone(0.1)], 0, 0);
    worker.reply({ id: worker.sent[1].msg.id, reply: EMPTY });
    await expect(q).resolves.toEqual(EMPTY);
  });

  it('rejects with unavailable when the worker says its module cannot load, and for every later call', async () => {
    const { worker, port } = setup();
    const p = port.push('speaker', [tone(0.1)], 0, 0);
    const q = port.push('participant', [tone(0.1)], 0, 0);
    worker.reply({ id: worker.sent[0].msg.id, error: 'no wasm', unavailable: true });
    await expect(p).rejects.toThrow('unavailable');
    await expect(q).rejects.toThrow('unavailable');
    await expect(port.push('speaker', [tone(0.1)], 0, 0)).rejects.toThrow('unavailable');
    await expect(port.flush('speaker', 0)).rejects.toThrow('unavailable');
  });

  it('rejects every pending and later call with unavailable on the worker\'s error event', async () => {
    const { worker, port } = setup();
    const p = port.push('speaker', [tone(0.1)], 0, 0);
    worker.emit('error', { message: 'script failed to load' });
    await expect(p).rejects.toThrow('unavailable');
    await expect(port.push('speaker', [tone(0.1)], 0, 0)).rejects.toThrow('unavailable');
  });

  it('keeps why the worker could not start on its unavailable rejections, for the warning the stage gives', async () => {
    const csp = new Error('CSP');
    const port = createStretchWorker(() => { throw csp; }, 1000, virtualClock());
    await expect(port.push('speaker', [tone(0.1)], 0, 0)).rejects.toMatchObject({ message: 'unavailable', cause: csp });
    const { worker, port: other } = setup();
    const p = other.push('speaker', [tone(0.1)], 0, 0);
    worker.reply({ id: worker.sent[0].msg.id, error: 'no wasm', unavailable: true });
    await expect(p).rejects.toMatchObject({ message: 'unavailable', cause: 'no wasm' });
    await expect(other.flush('speaker', 0)).rejects.toMatchObject({ message: 'unavailable', cause: 'no wasm' });
  });

  it('rejects with unavailable, without throwing, when the worker cannot be constructed', async () => {
    const create = vi.fn((): Worker => { throw new Error('CSP'); });
    const port = createStretchWorker(create, 1000, virtualClock());
    await expect(port.push('speaker', [tone(0.1)], 0, 0)).rejects.toThrow('unavailable');
    await expect(port.push('speaker', [tone(0.1)], 0, 0)).rejects.toThrow('unavailable');
    expect(create).toHaveBeenCalledTimes(1);
    expect(() => port.reset('speaker')).not.toThrow();
  });

  it('rejects after the timeout, and ignores a late reply, which never resolves a newer request', async () => {
    const { worker, port, clock } = setup(1000);
    const p = port.push('speaker', [tone(0.1)], 0, 0);
    const settled = vi.fn();
    p.catch(settled);
    clock.advance(999);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    clock.advance(1);
    await expect(p).rejects.toThrow('timeout');

    const q = port.push('speaker', [tone(0.1)], 0, 0);
    expect(() => worker.reply({ id: worker.sent[0].msg.id, reply: { ...EMPTY, entries: 99 } })).not.toThrow();
    worker.reply({ id: worker.sent[1].msg.id, reply: { ...EMPTY, entries: 7 } });
    await expect(q).resolves.toMatchObject({ entries: 7 });
  });

  it('cancels the timer when the reply arrives', async () => {
    const { worker, port, clock } = setup(1000);
    const p = port.push('speaker', [tone(0.1)], 0, 0);
    worker.reply({ id: worker.sent[0].msg.id, reply: EMPTY });
    await expect(p).resolves.toEqual(EMPTY);
    expect(() => clock.advance(5000)).not.toThrow();
  });

  it('terminates on dispose and rejects pending calls with a reason that is not unavailable', async () => {
    const { worker, port } = setup();
    const p = port.push('speaker', [tone(0.1)], 0, 0);
    port.dispose();
    expect(worker.terminated).toBe(true);
    await expect(p).rejects.toThrow('disposed');
    await expect(port.push('speaker', [tone(0.1)], 0, 0)).rejects.toThrow('disposed');
  });
});

describe('createInlineStretch', () => {
  it('gives the replies the handler gives', async () => {
    const port = createInlineStretch(() => StreamingStretch.create());
    const handler = createStretchHandler(() => StreamingStretch.create());
    const clips = () => [tone(0.5)];
    for (let i = 0; i < 4; i++) {
      const a = clips();
      const b = a.map((c) => ({ ...c, samples: c.samples.slice() }));
      const viaPort = await port.push('speaker', a, 3, 0);
      const viaHandler = await handler({ id: i, voice: 'speaker', type: 'push', clips: b, aheadS: 3, atS: 0 });
      expect(viaHandler).toEqual({ id: i, reply: viaPort });
    }
    expect(await port.flush('speaker', 0)).toEqual((await handler({ id: 9, voice: 'speaker', type: 'flush', atS: 0 }) as any).reply);
    port.reset('speaker');
    port.dispose();
  });

  it('releases every stretcher it made when it is disposed, those a pending call makes included', async () => {
    const made: StreamingStretch[] = [];
    const port = createInlineStretch(async () => {
      const s = await StreamingStretch.create();
      vi.spyOn(s, 'dispose');
      made.push(s);
      return s;
    });
    await port.push('speaker', [tone(0.1)], 0, 0);
    const pending = port.push('participant', [tone(0.1)], 0, 0).catch(() => undefined);
    port.dispose();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(made).toHaveLength(2);
    for (const s of made) expect(s.dispose).toHaveBeenCalledTimes(1);
  });
});
