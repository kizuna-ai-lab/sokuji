import { describe, it, expect, vi } from 'vitest';
import { AdapterStartError } from '../../lib/contract/adapter';
import { fakeSockets } from '../../lib/contract/testing/fakeSocket';
import { trackedClock } from '../../lib/contract/testing/trackedClock';
import { flush } from '../../lib/contract/testing/drive';
import { openLiveConnection, SETUP_TIMEOUT_MS, SetupClosedError, type LiveConnection } from './connection';

const KEY = 'AIza-secret-key';
const SETUP = '{"setup":{"model":"models/m"}}';
const SETUP_COMPLETE = JSON.stringify({ setupComplete: {} });

function rig(signal = new AbortController().signal) {
  const sockets = fakeSockets();
  const { clock, timers } = trackedClock();
  const frames: Array<{ direction: string; type: string; payload?: unknown }> = [];
  const messages: unknown[] = [];
  const closed: Array<[number, string]> = [];
  const open = () => openLiveConnection({
    openSocket: sockets.create as never,
    apiKey: KEY,
    setup: SETUP,
    clock,
    signal,
    frame: (direction, type, payload) => frames.push({ direction, type, payload }),
    handlers: { message: (m) => messages.push(m), closed: (c, r) => closed.push([c, r]) },
  });
  return { sockets, clock, timers, frames, messages, closed, open };
}

async function ready(r: ReturnType<typeof rig>): Promise<LiveConnection> {
  const p = r.open();
  r.sockets.last().open();
  r.sockets.last().receive(SETUP_COMPLETE);
  return p;
}

async function failure(p: Promise<unknown>): Promise<AdapterStartError> {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(AdapterStartError);
  return e as AdapterStartError;
}

describe('openLiveConnection', () => {
  it('sends the setup once open and resolves on setupComplete', async () => {
    const r = rig();
    const p = r.open();
    const s = r.sockets.last();
    expect(s.binaryType).toBe('arraybuffer');
    s.open();
    expect(s.sent).toEqual([SETUP]);
    s.receive(SETUP_COMPLETE);
    const conn = await p;
    expect(conn.live).toBe(true);
    expect(s.sent).toEqual([SETUP]);
    expect(r.frames.map((f) => f.type)).toContain('server.setup_complete');
    expect(r.timers()).toBe(0);
  });

  it('ignores a message before setupComplete and hands later ones on', async () => {
    const r = rig();
    const p = r.open();
    const s = r.sockets.last();
    s.open();
    s.receive(JSON.stringify({ serverContent: { inputTranscription: { text: 'early' } } }));
    expect(r.messages).toEqual([]);
    s.receive(SETUP_COMPLETE);
    await p;
    s.receive(JSON.stringify({ serverContent: { inputTranscription: { text: 'late' } } }));
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]).toMatchObject({ serverContent: { inputTranscription: { text: 'late' } } });
  });

  it('classifies a close before the setup was answered', async () => {
    const r = rig();
    let p = r.open();
    r.sockets.last().open();
    r.sockets.last().serverClose(1008, 'API key not valid. Please pass a valid API key.');
    let e = await failure(p);
    expect(e.code).toBe('auth');
    expect(e.message).toBe('[Gemini 1008] API key not valid. Please pass a valid API key.');
    expect(e.params).toEqual({ detail: e.message });
    // The close it came in, for a reconnect to judge as a live close.
    expect(e).toBeInstanceOf(SetupClosedError);
    expect((e as SetupClosedError).close).toEqual({ code: 1008, reason: 'API key not valid. Please pass a valid API key.' });

    p = r.open();
    r.sockets.last().open();
    r.sockets.last().serverClose(1007, 'bad frame');
    e = await failure(p);
    expect(e.code).toBe('client');

    p = r.open();
    r.sockets.last().open();
    r.sockets.last().serverClose(1011, '');
    e = await failure(p);
    expect(e.message).toBe('[Gemini 1011] the connection closed before the setup was answered');
    expect(r.timers()).toBe(0);
  });

  it('times out after 15 s: network before open, server after', async () => {
    expect(SETUP_TIMEOUT_MS).toBe(15_000);
    let r = rig();
    let p = r.open();
    r.clock.advance(SETUP_TIMEOUT_MS);
    let e = await failure(p);
    expect(e.code).toBe('network');
    expect(e.message).toBe('Gemini did not answer the setup within 15 s.');
    expect(r.sockets.last().closedByClient).not.toBeNull();

    r = rig();
    p = r.open();
    r.sockets.last().open();
    r.clock.advance(SETUP_TIMEOUT_MS);
    e = await failure(p);
    expect(e.code).toBe('server');
    expect(r.timers()).toBe(0);
  });

  it('hands the connection to ready() as the setup is answered, before the promise resolves; never on a refusal', async () => {
    const sockets = fakeSockets();
    const { clock } = trackedClock();
    const held: LiveConnection[] = [];
    const open = () => openLiveConnection({
      openSocket: sockets.create as never, apiKey: KEY, setup: SETUP, clock, signal: new AbortController().signal,
      frame: vi.fn(), handlers: { ready: (c) => held.push(c), message: vi.fn(), closed: vi.fn() },
    });
    const p = open();
    sockets.last().open();
    sockets.last().receive(SETUP_COMPLETE);
    expect(held).toHaveLength(1);
    expect(held[0].live).toBe(true);
    expect(await p).toBe(held[0]);

    const refused = open();
    sockets.last().open();
    sockets.last().serverClose(1007, 'bad frame');
    await refused.catch(() => {});
    expect(held).toHaveLength(1);
  });

  it('rejects with the reason on abort, closing the socket at once', async () => {
    const ac = new AbortController();
    const r = rig(ac.signal);
    const p = r.open();
    r.sockets.last().open();
    const reason = new Error('stopped');
    ac.abort(reason);
    expect(r.sockets.last().closedByClient).not.toBeNull();
    await expect(p).rejects.toBe(reason);
    expect(r.timers()).toBe(0);
  });

  it('opens no socket for an already-aborted signal', async () => {
    const ac = new AbortController();
    const reason = new Error('already');
    ac.abort(reason);
    const r = rig(ac.signal);
    await expect(r.open()).rejects.toBe(reason);
    expect(r.sockets.all).toHaveLength(0);
    expect(r.timers()).toBe(0);
  });

  it('close() sends 1000, is idempotent and silences the handlers', async () => {
    const r = rig();
    const conn = await ready(r);
    const s = r.sockets.last();
    conn.close();
    conn.close();
    expect(s.closedByClient).toEqual({ code: 1000, reason: undefined });
    expect(conn.live).toBe(false);
    expect(conn.send('x')).toBe(false);
    await flush();
    expect(r.closed).toEqual([]);
  });

  it('send() goes out while open', async () => {
    const r = rig();
    const conn = await ready(r);
    expect(conn.send('frame')).toBe(true);
    expect(r.sockets.last().sent).toContain('frame');
  });

  it('reports an unasked close after setup', async () => {
    const r = rig();
    const conn = await ready(r);
    r.sockets.last().serverClose(1011, 'x');
    await flush();
    expect(r.closed).toEqual([[1011, 'x']]);
    expect(conn.live).toBe(false);
  });

  it('frames an unreadable message once until a readable one', async () => {
    const r = rig();
    await ready(r);
    const s = r.sockets.last();
    s.receive('not json');
    s.receive('still not json');
    expect(r.frames.filter((f) => f.type === 'server.unreadable')).toHaveLength(1);
    s.receive(JSON.stringify({ serverContent: {} }));
    s.receive('bad again');
    expect(r.frames.filter((f) => f.type === 'server.unreadable')).toHaveLength(2);
  });

  it('carries neither the key nor the URL in any frame', async () => {
    const r = rig();
    await ready(r);
    r.sockets.last().receive('junk');
    const text = JSON.stringify(r.frames);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('wss://');
    expect(text).not.toContain('googleapis');
  });

  it('rejects a refused socket with no timer', async () => {
    const r = rig();
    const p = openLiveConnection({
      openSocket: () => { throw Object.assign(new Error('The browser would not open the socket (SecurityError).'), { name: 'SecurityError' }); },
      apiKey: KEY, setup: SETUP, clock: r.clock, signal: new AbortController().signal,
      frame: vi.fn(), handlers: { message: vi.fn(), closed: vi.fn() },
    });
    await expect(p).rejects.toThrow('SecurityError');
    expect(r.timers()).toBe(0);
  });
});
