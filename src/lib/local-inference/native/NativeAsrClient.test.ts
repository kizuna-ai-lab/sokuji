// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { NativeAsrClient } from './NativeAsrClient';
import { FakeSidecarConnection } from './SidecarConnection.fake';

describe('NativeAsrClient', () => {
  it('init() sends asr_init with device override and returns device + rtf', async () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const p = c.init('en', 'granite-speech-4.1-2b', 24000, 'cuda');
    const sent = conn.sent[0];
    expect(sent).toMatchObject({ type: 'asr_init', language: 'en', model: 'granite-speech-4.1-2b', device: 'cuda' });
    conn.emit({ type: 'ready', id: sent.id, loadTimeMs: 2, device: 'cuda', rtf: 0.5 });
    await expect(p).resolves.toMatchObject({ loadTimeMs: 2, device: 'cuda', rtf: 0.5 });
  });

  it('feedAudio() sends the sample view as a binary frame (subarray boundaries preserved)', async () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const samples = new Int16Array(24000);
    c.feedAudio(samples, 24000);
    expect(conn.binarySent).toHaveLength(1);
    expect(conn.binarySent[0]).toBe(samples);
  });

  it('feedAudio() forwards a subarray view without over-sending the backing buffer', async () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const backing = new Int16Array(24000);
    const view = backing.subarray(100, 200);   // byteOffset 200, length 100
    c.feedAudio(view, 24000);
    const sent = conn.binarySent[0] as Int16Array;
    expect(sent.byteOffset).toBe(200);
    expect(sent.length).toBe(100);
  });

  it('routes id-less push messages to their callbacks', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const partials: string[] = []; const finals: string[] = [];
    c.onPartialResult = (t) => partials.push(t);
    c.onResult = (r) => finals.push(r.text);
    conn.emit({ type: 'partial', text: 'he llo' });
    conn.emit({ type: 'result', text: 'hello world', durationMs: 1000, recognitionTimeMs: 50 });
    expect(partials).toEqual(['he llo']);
    expect(finals).toEqual(['hello world']);
  });

  it('sendVadMark() fires a vad_mark control message without an id', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    c.sendVadMark('start');
    c.sendVadMark('end');
    expect(conn.sent).toEqual([
      { type: 'vad_mark', event: 'start' },
      { type: 'vad_mark', event: 'end' },
    ]);
  });

  it('sendVadMark with back sends it; without, the message is unchanged', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    c.sendVadMark('end', 8000);
    c.sendVadMark('end');
    expect(conn.sent).toEqual([
      { type: 'vad_mark', event: 'end', back: 8000 },
      { type: 'vad_mark', event: 'end' },
    ]);
  });

  it('fires onError for an id-less feeder error but not for a late id-carrying one', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const errs: string[] = [];
    c.onError = (e) => errs.push(e);
    conn.emit({ type: 'error', message: 'feeder failed' });          // id-less push
    conn.emit({ type: 'error', id: 999, message: 'late init reply' }); // late reply to a timed-out request
    expect(errs).toEqual(['feeder failed']);
  });

  it('flush() resolves on the ok reply and rejects on an error reply', async () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const okP = c.flush();
    conn.emit({ type: 'ok', id: conn.sent[0].id });
    await expect(okP).resolves.toBeUndefined();
    const errP = c.flush();
    conn.emit({ type: 'error', id: conn.sent[1].id, message: 'flush-boom' });
    await expect(errP).rejects.toThrow('flush-boom');
  });

  it('dispose() rejects a pending flush', async () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const p = c.flush();
    c.dispose();
    await expect(p).rejects.toThrow('native host disconnected');
  });

  it("passes a partial's stable length, timing and segment to onPartialResult", () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const seen: Array<[string, unknown]> = [];
    c.onPartialResult = (t, live) => seen.push([t, live]);
    conn.emit({ type: 'partial', text: 'hello wor', stableLen: 5, durationMs: 900, recognitionTimeMs: 120, seg: 2 });
    expect(seen).toEqual([['hello wor', { stableLen: 5, durationMs: 900, recognitionTimeMs: 120, seg: 2 }]]);
  });

  it('a partial without stableLen passes no live part', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const calls: unknown[][] = [];
    c.onPartialResult = (...args) => calls.push(args);
    conn.emit({ type: 'partial', text: 'he llo' });
    expect(calls).toEqual([['he llo']]);
  });

  it('asr_init carries partials only when asked', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    void c.init('en', 'm', 24000, 'cuda', undefined, true);
    void c.init('en', 'm', 24000, 'cuda', undefined, false);
    void c.init('en', 'm', 24000, 'cuda');
    expect(conn.sent[0]).toMatchObject({ type: 'asr_init', partials: true });
    expect('partials' in conn.sent[1]).toBe(false);
    expect('partials' in conn.sent[2]).toBe(false);
  });

  it('asr_init carries a transcript style only when asked', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    void c.init('en', 'm', 24000, 'cpu', undefined, false, 'clean');
    void c.init('en', 'm', 24000, 'cpu');
    expect(conn.sent[0]).toMatchObject({ type: 'asr_init', transcriptStyle: 'clean' });
    expect('transcriptStyle' in conn.sent[1]).toBe(false);
  });

  it('sends a confirm mark', () => {
    const conn = new FakeSidecarConnection();
    new NativeAsrClient(conn).sendVadMark('confirm');
    expect(conn.sent).toEqual([{ type: 'vad_mark', event: 'confirm' }]);
  });

  it('onResult carries rerun', () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const rerun = { runs: 3, aborted: 1, failed: 0, p50Ms: 200, maxMs: 300, intervalMs: [500, 800] as [number, number], stopped: false, off: false };
    const got: unknown[] = [];
    c.onResult = (r) => got.push(r);
    conn.emit({ type: 'result', text: 'hi', durationMs: 1000, recognitionTimeMs: 50, rerun });
    expect(got[0]).toMatchObject({ text: 'hi', rerun });
  });

  it('init returns warmupMs', async () => {
    const conn = new FakeSidecarConnection();
    const c = new NativeAsrClient(conn);
    const p = c.init('en', 'm', 24000, 'cuda');
    conn.emit({ type: 'ready', id: conn.sent[0].id, loadTimeMs: 2, warmupMs: 1234 });
    await expect(p).resolves.toMatchObject({ warmupMs: 1234 });
  });
});
