import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SonioxSttStream, SonioxSttMessage } from './sttStream';
import type { SonioxSttConfig } from './sttStream';
import { SONIOX_REGIONS, sonioxHosts } from '../../lib/soniox/regions';

const last = <T,>(xs: readonly T[]): T => xs[xs.length - 1];

/** Minimal scripted WebSocket double. Instances register on MockWebSocket.instances. */
class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  url: string;
  protocols: string[] | undefined;
  readyState = 0;
  sent: Array<string | Int16Array> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  constructor(url: string, protocols?: string[]) { this.url = url; this.protocols = protocols; MockWebSocket.instances.push(this); }
  send(data: string | Int16Array) { this.sent.push(data); }
  close() { this.readyState = MockWebSocket.CLOSED; this.onclose?.({ code: 1000 }); }
  // test helpers
  open() { this.readyState = MockWebSocket.OPEN; this.onopen?.(); }
  message(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}

beforeEach(() => {
  MockWebSocket.instances = [];
  vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const CONFIG: SonioxSttConfig = {
  apiKey: 'k', model: 'stt-rt-v6', sampleRate: 24000, region: 'us',
  translation: { type: 'one_way', target_language: 'en' },
};

async function openStream(config: SonioxSttConfig = CONFIG) {
  const s = new SonioxSttStream();
  const p = s.connect(config);
  MockWebSocket.instances[0].open();
  await p;
  return { s, ws: MockWebSocket.instances[0] };
}

describe('SonioxSttStream', () => {
  it('rejects connect() when the socket closes before it opens (fail fast, not on timeout)', async () => {
    const s = new SonioxSttStream();
    const p = s.connect(CONFIG);
    MockWebSocket.instances[0].close(); // closed before open()
    await expect(p).rejects.toThrow(/closed before opening/);
  });

  it('sends explicit raw-PCM config as the first frame', async () => {
    const { ws } = await openStream({ ...CONFIG, languageHints: ['zh'] });
    const first = JSON.parse(ws.sent[0] as string);
    expect(first).toMatchObject({
      model: 'stt-rt-v6',
      audio_format: 'pcm_s16le', sample_rate: 24000, num_channels: 1,
      enable_endpoint_detection: true,
      enable_language_identification: true,
      language_hints: ['zh'],
      translation: { type: 'one_way', target_language: 'en' },
    });
    // Unset max delay defers to the Soniox server default (issue #464).
    expect('max_endpoint_delay_ms' in first).toBe(false);
  });

  it('carries the key in the handshake, as the soniox-api-key subprotocol, and never in a frame', async () => {
    // Soniox refuses a key sent only in the start frame from 2027-01-15
    // (soniox.com/docs/guides/websocket-authentication).
    const { s, ws } = await openStream();
    s.sendAudio(new Int16Array([1]));
    s.end();
    expect(ws.protocols).toEqual(['soniox-api-key', 'k']);
    const texts = ws.sent.filter((d): d is string => typeof d === 'string' && d !== '');
    expect(texts.map((d) => JSON.parse(d))).toEqual([expect.not.objectContaining({ api_key: expect.anything() })]);
  });

  it('rejects connect() in fixed words when the browser will not open the socket, never quoting the key', async () => {
    // Chromium refuses an invalid subprotocol with a SyntaxError that quotes the subprotocols, the key among them.
    vi.stubGlobal('WebSocket', class {
      constructor(_url: string, protocols?: string[]) {
        throw new DOMException(`Failed to construct 'WebSocket': The subprotocol '${(protocols ?? []).join(', ')}' is invalid.`, 'SyntaxError');
      }
    });
    const error = await new SonioxSttStream().connect({ ...CONFIG, apiKey: 'snx_temp_secret' }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain('snx_temp_secret');
    expect((error as Error).name).toBe('SyntaxError');
  });

  it('omits language_hints when not provided and supports two_way', async () => {
    const { ws } = await openStream({
      ...CONFIG, translation: { type: 'two_way', language_a: 'zh', language_b: 'en' },
    });
    const first = JSON.parse(ws.sent[0] as string);
    expect(first.language_hints).toBeUndefined();
    expect(first.translation).toEqual({ type: 'two_way', language_a: 'zh', language_b: 'en' });
  });

  it('transcribes alone when no translation is configured: the frame names none, and is otherwise the same frame', async () => {
    const { translation: _translation, ...alone } = CONFIG;
    const context = { terms: ['Sokuji'], text: 'Agenda' };
    const { ws } = await openStream({ ...alone, languageHints: ['zh'], context });
    const first = JSON.parse(ws.sent[0] as string);
    expect('translation' in first).toBe(false);
    expect(first).toEqual({
      model: 'stt-rt-v6',
      audio_format: 'pcm_s16le', sample_rate: 24000, num_channels: 1,
      enable_endpoint_detection: true,
      context,
      enable_language_identification: true,
      language_hints: ['zh'],
    });
    // With a translation, the same config sends the same members in the same order, the translation after the hints.
    MockWebSocket.instances = [];
    const { ws: both } = await openStream({ ...CONFIG, languageHints: ['zh'], context });
    expect(Object.keys(JSON.parse(both.sent[0] as string))).toEqual([...Object.keys(first), 'translation']);
  });

  it('forwards audio frames as binary and end() as an empty TEXT frame', async () => {
    const { s, ws } = await openStream();
    const pcm = new Int16Array([1, 2, 3]);
    s.sendAudio(pcm);
    expect(ws.sent[1]).toBe(pcm);
    s.end();
    expect(ws.sent[2]).toBe('');
  });

  it('sends finalize and keepalive control messages', async () => {
    const { s, ws } = await openStream();
    s.finalize();
    expect(JSON.parse(ws.sent[1] as string)).toEqual({ type: 'finalize' });
    // keepalive fires automatically after 5 s of no audio, not before
    vi.advanceTimersByTime(4_000);
    expect(ws.sent).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    expect(ws.sent).toHaveLength(3);
    expect(JSON.parse(ws.sent[2] as string)).toEqual({ type: 'keepalive' });
  });

  it('sends the first keepalive within 6 s of the last audio, wherever it lands between checks', async () => {
    const { s, ws } = await openStream();
    vi.advanceTimersByTime(4_300); // the audio lands between two checks
    s.sendAudio(new Int16Array([0]));
    const before = ws.sent.length;
    vi.advanceTimersByTime(6_000);
    const keepalives = ws.sent.slice(before).filter(
      (m) => typeof m === 'string' && m.includes('keepalive'));
    expect(keepalives.length).toBeGreaterThan(0);
  });

  it('keeps every gap without audio under 10 s when the clock jitters by a few ms (Soniox drops at ~20 s)', async () => {
    // Real timers fire a few ms early or late; a now() that wobbles around the
    // fake timers reproduces that. With a 15 s threshold checked every 5 s, a
    // check that reads 14 999 ms is skipped and the keepalive slips to 20 s.
    let calls = 0;
    const jitter = [4, 0, 2, 0, 3, 1];
    const clock = {
      now: () => Date.now() + jitter[calls++ % jitter.length],
      setTimeout: (fn: () => void, ms: number) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      },
    };
    const s = new SonioxSttStream({ clock });
    const p = s.connect(CONFIG);
    MockWebSocket.instances[0].open();
    await p;
    const ws = MockWebSocket.instances[0];
    const sentAt: number[] = [];
    const send = ws.send.bind(ws);
    ws.send = (data) => {
      if (typeof data === 'string' && data.includes('keepalive')) sentAt.push(Date.now());
      send(data);
    };
    s.sendAudio(new Int16Array([0]));
    const lastAudio = Date.now();
    vi.advanceTimersByTime(180_000);
    const gaps = [sentAt[0] - lastAudio, ...sentAt.slice(1).map((t, i) => t - sentAt[i])];
    expect(sentAt.length).toBeGreaterThan(0);
    expect(Math.max(...gaps)).toBeLessThan(10_000);
  });

  it('does not send keepalive while audio is flowing', async () => {
    const { s, ws } = await openStream();
    // Audio arrives every 20-100 ms in a session; 1 s apart is still well inside the 5 s idle threshold.
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(1_000);
      s.sendAudio(new Int16Array([0]));
    }
    const keepalives = ws.sent.filter(
      (m) => typeof m === 'string' && m.includes('keepalive'));
    expect(keepalives).toHaveLength(0);
  });

  it('routes messages, errors and finished to handlers', async () => {
    const { s, ws } = await openStream();
    const got: SonioxSttMessage[] = [];
    const errors: string[] = [];
    let finished = false;
    s.setHandlers({
      onMessage: (m) => got.push(m),
      onError: (code) => errors.push(code),
      onFinished: () => { finished = true; },
    });
    ws.message({ tokens: [{ text: 'Hi', is_final: true }] });
    ws.message({ error_code: 408, error_message: 'Request timeout.' });
    ws.message({ tokens: [], finished: true });
    expect(got).toHaveLength(2);           // error message NOT passed to onMessage
    expect(errors).toEqual(['408']);
    expect(finished).toBe(true);
  });

  it('close() stops the keepalive timer', async () => {
    const { s, ws } = await openStream();
    s.close();
    vi.advanceTimersByTime(60_000);
    const keepalives = ws.sent.filter(
      (m) => typeof m === 'string' && m.includes('keepalive'));
    expect(keepalives).toHaveLength(0);
  });

  it('connect() rejects when the socket never opens within the timeout', async () => {
    const s = new SonioxSttStream();
    const p = s.connect(CONFIG);
    const rejection = expect(p).rejects.toThrow(/timeout/i);
    vi.advanceTimersByTime(15_000);
    await rejection;
  });

  it('connect() rejects on a pre-open socket error', async () => {
    const s = new SonioxSttStream();
    const p = s.connect(CONFIG);
    const rejection = expect(p).rejects.toThrow();
    MockWebSocket.instances[0].onerror?.(new Error('refused'));
    await rejection;
  });

  it('post-open socket errors route to onError, not a rejection', async () => {
    const { s, ws } = await openStream();
    const errors: string[] = [];
    s.setHandlers({ onError: (code) => errors.push(code) });
    ws.onerror?.(new Error('boom'));
    expect(errors).toEqual(['socket_error']);
  });

  it('remote close routes to onClose with the close code', async () => {
    const { s, ws } = await openStream();
    const closes: Array<{ code?: number; reason?: string }> = [];
    s.setHandlers({ onClose: (e) => closes.push(e) });
    ws.close();
    expect(closes).toEqual([{ code: 1000, reason: undefined }]);
  });

  it('includes context and endpoint tuning in the first frame when configured', async () => {
    const { ws } = await openStream({
      ...CONFIG,
      context: {
        terms: ['Sokuji'],
        translation_terms: [{ source: 'Kizuna AI', target: '絆愛' }],
        text: 'Quarterly sync',
      },
      endpointSensitivity: -0.5,
      endpointLatencyAdjustmentLevel: 2,
      endpointMaxDelayMs: 3000,
    });
    const first = JSON.parse(ws.sent[0] as string);
    expect(first.context).toEqual({
      terms: ['Sokuji'],
      translation_terms: [{ source: 'Kizuna AI', target: '絆愛' }],
      text: 'Quarterly sync',
    });
    expect(first.context.text).toBe('Quarterly sync');
    expect(first.endpoint_sensitivity).toBe(-0.5);
    expect(first.endpoint_latency_adjustment_level).toBe(2);
    expect(first.max_endpoint_delay_ms).toBe(3000);
  });

  it('omits context and endpoint-tuning keys at their defaults (wire unchanged for existing users)', async () => {
    const { ws } = await openStream({
      ...CONFIG,
      endpointSensitivity: 0,
      endpointLatencyAdjustmentLevel: 0,
      endpointMaxDelayMs: 2000,
    });
    const first = JSON.parse(ws.sent[0] as string);
    expect('context' in first).toBe(false);
    expect('endpoint_sensitivity' in first).toBe(false);
    expect('endpoint_latency_adjustment_level' in first).toBe(false);
    expect('max_endpoint_delay_ms' in first).toBe(false);
  });

  it('endpoint detection off sends no tuning, which only shapes detection', async () => {
    const { ws } = await openStream({ ...CONFIG, endpointDetection: false, endpointSensitivity: 0.4, endpointLatencyAdjustmentLevel: 2, endpointMaxDelayMs: 500 });
    const first = JSON.parse(ws.sent[0] as string);
    expect(first.enable_endpoint_detection).toBe(false);
    expect(Object.keys(first).filter((k) => k !== 'enable_endpoint_detection' && k.includes('endpoint'))).toEqual([]);
  });

  it('includes enable_speaker_diarization when configured', async () => {
    const { ws } = await openStream({ ...CONFIG, enableSpeakerDiarization: true });
    const first = JSON.parse(ws.sent[0] as string);
    expect(first.enable_speaker_diarization).toBe(true);
  });

  it('omits enable_speaker_diarization when absent or false (wire unchanged)', async () => {
    for (const enableSpeakerDiarization of [undefined, false]) {
      const s = new SonioxSttStream();
      const p = s.connect({ ...CONFIG, enableSpeakerDiarization });
      const ws = last(MockWebSocket.instances);
      ws.open();
      await p;
      const first = JSON.parse(ws.sent[0] as string);
      expect('enable_speaker_diarization' in first).toBe(false);
    }
  });

  describe('agent text input', () => {
    it('asks for agent text in the config frame only when configured (wire unchanged otherwise)', async () => {
      const on = await openStream({ ...CONFIG, enableAgentTextInput: true });
      expect(JSON.parse(on.ws.sent[0] as string).enable_agent_text_input).toBe(true);
      for (const enableAgentTextInput of [undefined, false]) {
        const s = new SonioxSttStream();
        const p = s.connect({ ...CONFIG, enableAgentTextInput });
        const ws = last(MockWebSocket.instances);
        ws.open();
        await p;
        expect('enable_agent_text_input' in JSON.parse(ws.sent[0] as string)).toBe(false);
      }
    });

    it('sends an agent_text frame, the text as given and the segment end, while open', async () => {
      const { s, ws } = await openStream({ ...CONFIG, enableAgentTextInput: true });
      expect(s.sendAgentText('There are ', false)).toBe(true);
      expect(s.sendAgentText('', true)).toBe(true);
      expect(ws.sent.slice(1).map((d) => JSON.parse(d as string))).toEqual([
        { type: 'agent_text', text: 'There are ', end_of_segment: false },
        { type: 'agent_text', text: '', end_of_segment: true },
      ]);
    });

    it('sends nothing while the socket is not open: before it opens and after it closes', async () => {
      const s = new SonioxSttStream();
      const p = s.connect({ ...CONFIG, enableAgentTextInput: true });
      const ws = last(MockWebSocket.instances);
      expect(s.sendAgentText('early', false)).toBe(false);
      ws.open();
      await p;
      s.close();
      expect(s.sendAgentText('late', true)).toBe(false);
      expect(ws.sent.filter((d) => typeof d === 'string' && d.includes('"type":"agent_text"'))).toEqual([]);
      expect(ws.sent).toHaveLength(1);
    });

    it('sends nothing on a stream configured without agent text: Soniox would end it', async () => {
      const { s, ws } = await openStream();
      expect(s.sendAgentText('hello', false)).toBe(false);
      expect(ws.sent).toHaveLength(1);
    });
  });
});

describe('SonioxSttStream regional endpoints', () => {
  it.each(SONIOX_REGIONS)('opens the %s transcribe socket', async (region) => {
    const { ws } = await openStream({ ...CONFIG, region });
    expect(ws.url).toBe(`wss://${sonioxHosts(region).sttRt}/transcribe-websocket`);
  });
});
