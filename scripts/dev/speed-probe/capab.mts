/**
 * Round 3: speech-rate capability tests with real calls (keys from ~/.config/eval-keys only, never printed).
 *   npx tsx scripts/dev/speed-probe/capab.mts <openai-realtime|openai-live|openai-translate|gemini|qwen|ast2|palabra|soniox-tts>
 * Logs: .superpowers/wire-probes/capab/<test>.jsonl (every non-audio reply and every audio chunk's arrival and duration);
 * audio of each case: .superpowers/wire-probes/capab/<test>-<case>.wav (24 kHz mono).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { GEMINI_DEFAULTS, GEMINI_DEFAULT_VOICE, geminiActivityHandling } from '../../../src/providers/gemini/settings';
import { ACTIVITY_END, ACTIVITY_START, audioFrame as geminiAudio, base64ToPcm, decodeServerMessage, liveUrl, pcmRate, setupFrame, textFrame } from '../../../src/providers/gemini/wire';
import { data as astProto } from '../../../src/providers/volcengine_ast2/proto/ast2-proto.js';
import { EventType, ast2Url, audioFrame as ast2Audio, decodeResponse, finishSessionFrame } from '../../../src/providers/volcengine_ast2/wire';
import { buildAst2 } from '../../../src/providers/volcengine_ast2/config';
import { AST2_DEFAULTS } from '../../../src/providers/volcengine_ast2/settings';
import { palabraLanguages } from '../../../src/providers/palabraai/languages';
import { PALABRA_DEFAULTS } from '../../../src/providers/palabraai/settings';
import { GET_TASK, END_TASK, decodeMessage as palabraDecode, directUrl, inputAudio, outputAudioOf, setTask } from '../../../src/providers/palabraai/wire';
import { SONIOX_DEFAULT_VOICE, SONIOX_REDUCE_SILENCE, SONIOX_TTS_MODEL } from '../../../src/lib/soniox/ttsCatalog';
import { randomUUID } from 'node:crypto';
import { REPO, readWav, redact, secret, sleep, writeWav } from '../wire-probe/common.mts';

const OUT = path.join(REPO, '.superpowers/wire-probes/capab');
fs.mkdirSync(OUT, { recursive: true });
const RATE = 24_000;
const keyOf = (f: string) => secret(fs.readFileSync(path.join(os.homedir(), '.config/eval-keys', f), 'utf8'));
const which = process.argv[2] ?? '';
// The name is a file name below: a probe name, never a path.
if (!/^[a-z0-9-]+$/.test(which)) { console.error('usage: capab.mts <probe name>'); process.exit(2); }
const logFile = path.join(OUT, `${which}.jsonl`);
const T0 = Date.now();
/** A connection failed (a transport error, not an API refusal of a value): the probe exits 1, its partial reports kept. */
let transportFailed = false;
const log = (o: Record<string, unknown>) => fs.appendFileSync(logFile, `${redact(JSON.stringify({ t: Date.now() - T0, ...o }))}\n`);
const b64 = (p: Int16Array) => Buffer.from(p.buffer, p.byteOffset, p.byteLength).toString('base64');
const parse = (d: WebSocket.RawData) => { try { return JSON.parse(String(d)) as Record<string, any>; } catch { return {}; } };
const waitFor = async (pred: () => boolean, ms: number) => { const e = Date.now() + ms; while (!pred() && Date.now() < e) await sleep(40); return pred(); };
const short = (x: unknown) => redact(JSON.stringify(x) ?? '').slice(0, 260);

/**
 * The first 25 s of the round-1 Japanese source: three short utterances, the same content in every case. That recording is not
 * committed (probe.mts makes it), and only the cases that send speech read it, when they do.
 */
let srcJa: Int16Array | undefined;
const SRC_JA = (): Int16Array => (srcJa ??= readWav(path.join(OUT, '../playback-speed/source-ja.wav'), RATE).subarray(0, 25 * RATE));

class Case {
  chunks: Array<{ t: number; dur: number; rms: number }> = [];
  pcm: Buffer[] = [];
  replies: string[] = [];
  closed: { code: number; reason: string } | null = null;
  constructor(readonly name: string) {}
  audio(b: Buffer, rate = RATE): void {
    this.pcm.push(b);
    const n = b.length >> 1; let s = 0;
    for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2); s += v * v; }
    const rms = n ? Math.sqrt(s / n) / 32768 : 0;
    this.chunks.push({ t: Date.now(), dur: n / rate, rms });
    log({ case: this.name, type: 'audio', dur: n / rate, rms: Math.round(rms * 1e5) / 1e5 });
  }
  reply(type: string, detail?: unknown): void { const l = `${type}${detail === undefined ? '' : ' ' + short(detail)}`; this.replies.push(l); log({ case: this.name, type: 'reply', l }); }
  /** Seconds of voiced audio (chunks at or above the noise floor). */
  get voiced(): number { return this.chunks.filter((c) => c.rms >= 0.002).reduce((n, c) => n + c.dur, 0); }
  save(): void { const all = Buffer.concat(this.pcm); if (all.length) writeWav(path.join(OUT, `${which}-${this.name}.wav`), new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + all.length - (all.length % 2))), RATE); }
  summary(): string { return `${this.name}: voiced ${this.voiced.toFixed(2)} s; replies: ${this.replies.join(' | ') || '-'}`; }
}
const report = (cs: Case[]) => { for (const c of cs) { c.save(); const l = c.summary(); console.log(l); log({ type: 'summary', l }); } };

/** Streams `pcm` at real-time pace in 100 ms chunks, then `tailMs` of silence. */
async function feed(send: (c: Int16Array) => void, pcm: Int16Array, stop: () => boolean, tailMs = 9000, at?: Array<{ ms: number; fn: () => void }>): Promise<void> {
  const step = RATE / 10; const t0 = Date.now(); let n = 0; const total = pcm.length + (tailMs / 1000) * RATE;
  const pend = [...(at ?? [])];
  for (let off = 0; off < total && !stop(); off += step) {
    send(off < pcm.length ? pcm.subarray(off, off + step) : new Int16Array(step)); n++;
    while (pend.length && Date.now() - t0 >= pend[0].ms) pend.shift()!.fn();
    await sleep(Math.max(0, t0 + n * 100 - Date.now()));
  }
}

// ---------------------------------------------------------------- OpenAI Realtime
const READ_TEXT = 'The city council met on Tuesday evening to discuss a new plan for public transport. Several residents spoke in favour of adding more night buses, while others worried about the cost. After two hours of debate, the council agreed to run a six month trial on three routes and to review the results in the spring.';

async function openaiRealtime(model: string): Promise<void> {
  const key = keyOf('openai-key');
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${model}`, { headers: { Authorization: `Bearer ${key}` } });
  let cur: Case | null = null; let done = false; let deltas = 0; let onDelta: (() => void) | null = null; let ready = false; let updated = 0;
  ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 160) }); });
  ws.on('close', (c) => log({ type: 'ws_close', c }));
  ws.on('message', (d) => {
    const e = parse(d);
    if (e.type === 'session.created') ready = true;
    else if (e.type === 'session.updated') { updated++; cur?.reply('session.updated', { speed: e.session?.audio?.output?.speed }); log({ type: 'session.updated', speed: e.session?.audio?.output?.speed }); }
    else if (e.type === 'response.output_audio.delta' && cur) { cur.audio(Buffer.from(e.delta, 'base64')); deltas++; onDelta?.(); }
    else if (e.type === 'response.done') { cur?.reply('response.done', { status: e.response?.status }); done = true; }
    else if (e.type === 'error') cur?.reply('error', e.error);
  });
  await waitFor(() => ready, 20_000);
  const update = (speed: number | undefined, extra: Record<string, unknown> = {}) => ws.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', ...extra, ...(speed === undefined ? {} : { audio: { output: { speed } } }) } }));
  ws.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', output_modalities: ['audio'], instructions: 'You are a reader. Read the text the user gives you aloud, word for word, with no additions.', audio: { input: { turn_detection: null }, output: { voice: 'alloy', speed: 1.0 } } } }));
  await waitFor(() => updated >= 1, 10_000);
  const cases: Case[] = [];
  async function turn(name: string, o: { speed?: number; perResponse?: number; midSpeed?: number; midAfter?: number } = {}): Promise<Case> {
    const c = new Case(name); cases.push(c); cur = c; done = false; deltas = 0; onDelta = null;
    if (o.speed !== undefined) { const u = updated; update(o.speed); c.reply(`sent session.update speed=${o.speed}`); await waitFor(() => updated > u || c.replies.some((r) => r.startsWith('error')), 8000); }
    ws.send(JSON.stringify({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Read this aloud: ${READ_TEXT}` }] } }));
    await sleep(300);
    const t = Date.now();
    ws.send(JSON.stringify({ type: 'response.create', ...(o.perResponse !== undefined ? { response: { audio: { output: { speed: o.perResponse } } } } : {}) }));
    if (o.perResponse !== undefined) c.reply(`sent response.create with response.audio.output.speed=${o.perResponse}`);
    if (o.midSpeed !== undefined) {
      onDelta = () => { if (deltas === (o.midAfter ?? 10)) { onDelta = null; c.reply(`sent session.update speed=${o.midSpeed} after ${deltas} audio deltas (${((Date.now() - t) / 1000).toFixed(1)} s into the response)`); update(o.midSpeed); } };
    }
    if (!(await waitFor(() => done, 90_000))) {
      // Still streaming: ended here, so none of its audio or its response.done reaches the next case.
      ws.send(JSON.stringify({ type: 'response.cancel' }));
      c.reply('response.cancel sent after 90 s');
      await waitFor(() => done, 10_000);
    }
    onDelta = null;
    await sleep(400);
    c.reply(`wall ${((Date.now() - t) / 1000).toFixed(1)} s`);
    return c;
  }
  await turn('t1-speed1.0');
  await turn('t2-speed1.35', { speed: 1.35 });
  await turn('t3-speed1.5', { speed: 1.5 });
  await turn('t4-speed1.0-again', { speed: 1.0 });
  await turn('t5-mid-response-1.0-to-1.5', { midSpeed: 1.5, midAfter: 12 });
  await turn('t6-after-mid-no-new-update');
  await turn('t7-per-response-override-1.5', { speed: 1.0, perResponse: 1.5 });
  await turn('t8-speed-out-of-range-2.0', { speed: 2.0 });
  await turn('t9-speed-0.25', { speed: 0.25 });
  ws.close();
  report(cases);
}

// ---------------------------------------------------------------- OpenAI Live / Translate
async function openaiLive(): Promise<void> {
  const key = keyOf('openai-key');
  const variants: Array<{ name: string; audio?: Record<string, unknown>; session?: Record<string, unknown>; mid?: Record<string, unknown> }> = [
    { name: 'baseline' },
    { name: 'audio.output.speed=1.35', audio: { output: { voice: 'marin', speed: 1.35 } } },
    { name: 'session.speed=1.35', session: { speed: 1.35 } },
    { name: 'audio.speed=1.35', audio: { speed: 1.35 } },
    { name: 'mid-session update audio.output.speed=1.35 at 10 s', mid: { type: 'session.update', session: { audio: { output: { speed: 1.35 } } } } },
  ];
  const cases = await Promise.all(variants.map(async (v) => {
    const c = new Case(v.name.replace(/[^a-z0-9.=-]+/gi, '_'));
    const ws = new WebSocket('wss://api.openai.com/v1/live/sessions', { headers: { Authorization: `Bearer ${key}` } });
    let started = false; let dead = false;
    ws.on('close', (code, r) => { dead = true; c.closed = { code, reason: String(r) }; c.reply('ws_close', { code, reason: String(r).slice(0, 100) }); });
    ws.on('error', (e) => { transportFailed = true; c.reply('ws_error', String(e).slice(0, 100)); });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'session.start', event_id: 's1', session: { model: 'gpt-live-1', instructions: 'Translate Japanese speech into English speech.', audio: { format: { type: 'audio/pcm', rate: RATE }, output: { voice: 'marin' }, ...(v.audio ?? {}) }, delegation: { type: 'client' }, ...(v.session ?? {}) } })));
    ws.on('message', (d) => {
      const e = parse(d);
      if (e.type === 'session.started') { started = true; c.reply('session.started'); }
      else if (e.type === 'session.output_audio.delta' && typeof e.delta === 'string') c.audio(Buffer.from(e.delta, 'base64'));
      else if (e.type === 'error') c.reply('error', e.error);
      else if (e.type !== 'session.input_transcript.delta' && e.type !== 'session.output_transcript.delta' && e.type !== 'session.usage.updated') c.reply(String(e.type), e.type === 'session.closed' ? e : undefined);
    });
    if (!(await waitFor(() => started || dead, 20_000)) || !started) return c;
    await feed((ch) => ws.send(JSON.stringify({ type: 'session.input_audio.append', audio: b64(ch) })), SRC_JA(), () => dead, 9000,
      v.mid ? [{ ms: 10_000, fn: () => { ws.send(JSON.stringify(v.mid)); c.reply('sent mid-session ' + short(v.mid)); } }] : undefined);
    ws.close();
    return c;
  }));
  report(cases);
}

async function openaiTranslate(): Promise<void> {
  const key = keyOf('openai-key');
  const out = (o: Record<string, unknown>) => ({ audio: { output: { language: 'en', ...o }, input: { transcription: { model: 'gpt-live-transcribe' }, noise_reduction: null } } });
  const variants: Array<{ name: string; session: Record<string, unknown>; mid?: Record<string, unknown> }> = [
    { name: 'baseline', session: out({}) },
    { name: 'audio.output.speed=1.35', session: out({ speed: 1.35 }) },
    { name: 'session.speed=1.35', session: { ...out({}), speed: 1.35 } },
    { name: 'audio.speed=1.35', session: { audio: { ...out({}).audio, speed: 1.35 } } },
    { name: 'mid-session audio.output.speed=1.35 at 10 s', session: out({}), mid: { type: 'session.update', session: out({ speed: 1.35 }) } },
  ];
  const cases = await Promise.all(variants.map(async (v) => {
    const c = new Case(v.name.replace(/[^a-z0-9.=-]+/gi, '_'));
    const ws = new WebSocket('wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate', ['realtime', `openai-insecure-api-key.${key}`]);
    ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 100) }); });
    let ready = false; let dead = false;
    ws.on('close', (code, r) => { dead = true; c.reply('ws_close', { code, reason: String(r).slice(0, 100) }); });
    ws.on('message', (d) => {
      const e = parse(d);
      if (e.type === 'session.created') ws.send(JSON.stringify({ type: 'session.update', session: v.session }));
      else if (e.type === 'session.updated') { ready = true; c.reply('session.updated', e.session?.audio?.output); }
      else if (e.type === 'session.output_audio.delta' && typeof e.delta === 'string') c.audio(Buffer.from(e.delta, 'base64'));
      else if (e.type === 'error') c.reply('error', e.error);
    });
    if (!(await waitFor(() => ready || dead || c.replies.some((r) => r.startsWith('error')), 20_000))) return c;
    if (!ready) return c;
    await feed((ch) => ws.send(JSON.stringify({ type: 'session.input_audio_buffer.append', audio: b64(ch) })), SRC_JA(), () => dead, 9000,
      v.mid ? [{ ms: 10_000, fn: () => { ws.send(JSON.stringify(v.mid)); c.reply('sent mid-session update'); } }] : undefined);
    ws.close();
    return c;
  }));
  report(cases);
}

// ---------------------------------------------------------------- Gemini
async function gemini(): Promise<void> {
  const key = keyOf('gemini-key');
  const dlg = process.env.GEM_MODEL ?? 'gemini-2.5-flash-native-audio-preview-12-2025';
  const mk = (model: string, kind: 'dialogue' | 'translate', instr: string, mut?: (setup: any) => void) => {
    const cfg: any = kind === 'dialogue'
      ? { model, kind, instructions: instr, voice: GEMINI_DEFAULT_VOICE, temperature: GEMINI_DEFAULTS.temperature, activity: { manual: true }, activityHandling: geminiActivityHandling(model) }
      : { model, kind, instructions: instr, translationTargetCode: 'en', activity: { manual: false, start: 'low', end: 'high', silenceMs: 500, prefixMs: 300 }, activityHandling: 'NO_INTERRUPTION' };
    const f: any = setupFrame(cfg, null); mut?.(f.setup); return f;
  };
  const READ = 'Instruction: read the following text aloud, word for word. ' + READ_TEXT;
  async function dialogue(name: string, instr: string, mut?: (s: any) => void, secondSetup?: any): Promise<Case> {
    const c = new Case(name); const ws = new WebSocket(liveUrl(key)); let ok = false; let dead = false; let complete = false;
    ws.on('close', (code, r) => { dead = true; c.reply('ws_close', { code, reason: String(r).slice(0, 200) }); });
    ws.on('error', (e) => { transportFailed = true; c.reply('ws_error', String(e).slice(0, 100)); });
    ws.on('open', () => ws.send(JSON.stringify(mk(dlg, 'dialogue', instr, mut))));
    ws.on('message', (d, bin) => {
      let m: any; try { m = decodeServerMessage(bin ? new Uint8Array(d as Buffer).buffer.slice(0) : (d as Buffer).toString()); } catch { return; }
      if (m.setupComplete) ok = true;
      for (const p of m.serverContent?.modelTurn?.parts ?? []) { const i = p.inlineData; if (i?.data && i.mimeType?.startsWith('audio/')) { const pcm = base64ToPcm(i.data); c.audio(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), pcmRate(i.mimeType)); } }
      if (m.serverContent?.turnComplete) complete = true;
      if (m.error) c.reply('error', m.error);
    });
    await waitFor(() => ok || dead, 15_000); if (!ok) { c.reply('no setupComplete'); return c; }
    const turn = async (label: string) => { complete = false; const before = c.voiced; ws.send(ACTIVITY_START); ws.send(textFrame(READ)); ws.send(ACTIVITY_END); await waitFor(() => complete || dead, 60_000); await sleep(500); c.reply(`${label}: turn audio ${(c.voiced - before).toFixed(2)} s`); };
    await turn('turn 1');
    if (secondSetup && !dead) { ws.send(JSON.stringify(secondSetup)); c.reply('sent a second setup mid-session'); await sleep(2500); if (!dead) await turn('turn 2 after the second setup'); }
    ws.close(); return c;
  }
  const dc = await Promise.all([
    dialogue('dlg-baseline', 'You are a reader. Read the text aloud exactly.'),
    dialogue('dlg-instruction-fast', 'You are a reader. Read the text aloud exactly, speaking as fast as you possibly can, at roughly twice the normal pace.'),
    dialogue('dlg-instruction-slow', 'You are a reader. Read the text aloud exactly, speaking very slowly.'),
    dialogue('dlg-speechConfig.speakingRate=1.5', 'You are a reader. Read the text aloud exactly.', (s) => { s.generationConfig.speechConfig = { ...s.generationConfig.speechConfig, speakingRate: 1.5 }; }),
    dialogue('dlg-speechConfig.speechRate=1.5', 'You are a reader. Read the text aloud exactly.', (s) => { s.generationConfig.speechConfig = { ...s.generationConfig.speechConfig, speechRate: 1.5 }; }),
    dialogue('dlg-prebuiltVoiceConfig.speakingRate=1.5', 'You are a reader. Read the text aloud exactly.', (s) => { s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.speakingRate = 1.5; }),
    dialogue('dlg-second-setup-mid-session', 'You are a reader. Read the text aloud exactly.', undefined, mk(dlg, 'dialogue', 'You are a reader. Read the text aloud exactly, speaking as fast as you possibly can.')),
  ]);
  // Live Translate model, audio input: instruction and speechConfig variants.
  async function translate(name: string, instr: string, mut?: (s: any) => void): Promise<Case> {
    const c = new Case(name); const ws = new WebSocket(liveUrl(key)); let ok = false; let dead = false;
    ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 100) }); });
    ws.on('close', (code, r) => { dead = true; c.reply('ws_close', { code, reason: String(r).slice(0, 200) }); });
    ws.on('open', () => ws.send(JSON.stringify(mk('gemini-4-live-translate', 'translate', instr, mut))));
    ws.on('message', (d, bin) => {
      let m: any; try { m = decodeServerMessage(bin ? new Uint8Array(d as Buffer).buffer.slice(0) : (d as Buffer).toString()); } catch { return; }
      if (m.setupComplete) ok = true;
      for (const p of m.serverContent?.modelTurn?.parts ?? []) { const i = p.inlineData; if (i?.data && i.mimeType?.startsWith('audio/')) { const pcm = base64ToPcm(i.data); c.audio(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), pcmRate(i.mimeType)); } }
    });
    await waitFor(() => ok || dead, 15_000); if (!ok) { c.reply('no setupComplete'); return c; }
    await feed((ch) => ws.send(geminiAudio(ch)), SRC_JA(), () => dead, 9000);
    ws.close(); return c;
  }
  const base = 'Translate Japanese speech into English speech.';
  const tc = await Promise.all([
    translate('tr-baseline', base),
    translate('tr-instruction-fast', base + ' Speak very fast, about twice the normal pace.'),
    translate('tr-speechConfig.speakingRate=1.5', base, (s) => { s.generationConfig.speechConfig = { speakingRate: 1.5 }; }),
  ]);
  report([...dc, ...tc]);
}

// ---------------------------------------------------------------- Qwen
async function qwen(): Promise<void> {
  const key = keyOf('dashscope-intl-key');
  const baseSession = (): any => ({ output_modalities: ['text', 'audio'], translation: { language: 'en' }, audio: { input: { format: { type: 'pcm', sample_rate: RATE } }, output: { voice: 'Tina' } } });
  const variants: Array<{ name: string; mut?: (s: any) => void; mid?: any }> = [
    { name: 'baseline' },
    { name: 'session.speed=1.35', mut: (s) => { s.speed = 1.35; } },
    { name: 'audio.output.speed=1.35', mut: (s) => { s.audio.output.speed = 1.35; } },
    { name: 'audio.output.speech_rate=1.35', mut: (s) => { s.audio.output.speech_rate = 1.35; } },
    { name: 'session.speech_rate=1.35', mut: (s) => { s.speech_rate = 1.35; } },
    { name: 'mid-session second session.update audio.output.speed=1.35 at 10 s', mid: { type: 'session.update', session: { audio: { output: { speed: 1.35 } } } } },
  ];
  if (process.env.B2) variants.splice(0, variants.length,
    { name: 'baseline-b' }, { name: 'baseline-c' },
    { name: 'audio.output.speech_rate=1.35-b', mut: (s) => { s.audio.output.speech_rate = 1.35; } },
    { name: 'audio.output.speech_rate=1.35-c', mut: (s) => { s.audio.output.speech_rate = 1.35; } },
    { name: 'audio.output.speech_rate=2.0', mut: (s) => { s.audio.output.speech_rate = 2.0; } },
    { name: 'audio.output.speech_rate=0.6', mut: (s) => { s.audio.output.speech_rate = 0.6; } },
    { name: 'audio.output.speech_rate=abc(invalid)', mut: (s) => { s.audio.output.speech_rate = 'abc'; } });
  const cases: Case[] = [];
  await Promise.all(variants.map(async (v, i) => {
    await sleep(i * 7500); // QwenCloud: 10 dials a minute
    const c = new Case(v.name.replace(/[^a-z0-9.=-]+/gi, '_')); cases.push(c);
    const ws = new WebSocket('wss://maas.qwencloudapi.com/api-ws/v1/realtime?model=qwen3.8-livetranslate-flash-realtime', { headers: { Authorization: `Bearer ${key}` } });
    ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 100) }); });
    let ready = false; let dead = false;
    ws.on('close', (code, r) => { dead = true; c.reply('ws_close', { code, reason: String(r).slice(0, 100) }); });
    ws.on('message', (d) => {
      const e = parse(d);
      if (e.type === 'session.created') { const s = baseSession(); v.mut?.(s); ws.send(JSON.stringify({ type: 'session.update', session: s })); }
      else if (e.type === 'session.updated') { if (!ready) { ready = true; c.reply('session.updated', e.session?.audio?.output); } else c.reply('session.updated (second)', { out: e.session?.audio?.output }); }
      else if (e.type === 'response.audio.delta' && typeof e.delta === 'string') c.audio(Buffer.from(e.delta, 'base64'));
      else if (e.type === 'error') c.reply('error', e.error);
    });
    await waitFor(() => ready || dead || c.replies.some((r) => r.startsWith('error')), 15_000);
    if (!ready) return;
    await feed((ch) => ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64(ch) })), SRC_JA(), () => dead, 9000,
      v.mid ? [{ ms: 10_000, fn: () => { ws.send(JSON.stringify(v.mid)); c.reply('sent second session.update'); } }] : undefined);
    ws.send(JSON.stringify({ type: 'session.finish' })); await sleep(300); ws.close();
  }));
  report(cases);
}

// ---------------------------------------------------------------- Doubao AST 2.0
function oggSeconds(b: Buffer): number | null {
  let off = 0, granule = -1n, preSkip = 0;
  while (off + 27 <= b.length && b.toString('ascii', off, off + 4) === 'OggS') {
    const segs = b[off + 26]; let body = 0; for (let i = 0; i < segs; i++) body += b[off + 27 + i];
    const st = off + 27 + segs; if (b.toString('ascii', st, st + 8) === 'OpusHead') preSkip = b.readUInt16LE(st + 10);
    const g = b.readBigInt64LE(off + 6); if (g >= 0n) granule = g; off = st + body;
  }
  return granule < 0n ? null : Math.max(0, Number(granule) - preSkip) / 48000;
}
async function ast2(): Promise<void> {
  const apiKey = keyOf('volc-app-key');
  const shared = { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 }, models: [] } as never;
  const config: any = buildAst2({ direction: { source: 'ja', target: 'en' }, speech: true, turns: 'auto' }, AST2_DEFAULTS, shared);
  const { TranslateRequest } = (astProto as any).speech.ast;
  const src16 = readWav(path.join(OUT, '../playback-speed/source-ja.wav'), 16_000).subarray(0, 25 * 16_000);
  const variants: Array<{ name: string; rate?: number; midRate?: number; midVariant?: 'speechRate' }> = [
    { name: 'speech_rate=0(default)' }, { name: 'speech_rate=-50', rate: -50 }, { name: 'speech_rate=50', rate: 50 }, { name: 'speech_rate=100', rate: 100 },
    { name: 'speech_rate=150', rate: 150 }, { name: 'speech_rate=-100', rate: -100 },
    { name: 'mid-session UpdateConfig speech_rate=100 at 10 s', midRate: 100 },
  ];
  if (process.env.B3) variants.splice(0, variants.length, { name: 'sample-default' }, { name: 'sample--50', rate: -50 }, { name: 'sample-100', rate: 100 });
  else if (process.env.B2) variants.splice(0, variants.length, { name: 'b2-default' }, { name: 'b2-mid-UpdateConfig-speech_rate=-50-at-10s', midRate: -50 }, { name: 'b2-mid-UpdateConfig-speech_rate=100-at-10s', midRate: 100 });
  const cases = await Promise.all(variants.map(async (v) => {
    const c = new Case(v.name.replace(/[^a-z0-9.=_-]+/gi, '_'));
    const ids = { session: randomUUID(), connection: randomUUID() }; let seq = 0; let started = false; let dead = false; let chunks: Buffer[] = []; let sentences = 0; let total = 0;
    const ws = new WebSocket(ast2Url({ kind: 'apiKey', apiKey } as never)); ws.binaryType = 'arraybuffer';
    ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 100) }); });
    ws.on('close', (code, r) => { dead = true; c.reply('ws_close', { code, reason: String(r).slice(0, 100) }); });
    ws.on('message', (d) => {
      let r: any; try { r = decodeResponse(d as ArrayBuffer); } catch { return; }
      const st = r.responseMeta?.StatusCode ?? 0;
      if (r.event === EventType.SessionStarted) started = true;
      else if (r.event === EventType.TTSSentenceStart) chunks = [];
      else if (r.event === EventType.TTSResponse) { if (r.data?.length) chunks.push(Buffer.from(r.data)); }
      else if (r.event === EventType.TTSSentenceEnd) { const sec = oggSeconds(Buffer.concat(chunks)) ?? 0; sentences++; total += sec; c.chunks.push({ t: Date.now(), dur: sec, rms: 0.1 }); log({ case: c.name, type: 'audio', dur: sec }); if (process.env.SAVE_OGG && sentences <= 4) fs.writeFileSync(path.join(OUT, `ast2-${c.name}-s${sentences}.ogg`), Buffer.concat(chunks)); chunks = []; }
      else if (r.event === EventType.SessionFailed || (st && st !== 20000000 && st !== 0)) c.reply(`event ${r.event} status ${st}`, r.responseMeta?.Message);
      else if (r.event === 201 || r.event === 153) c.reply(`event ${r.event}`, r.responseMeta?.Message);
    });
    await waitFor(() => ws.readyState === WebSocket.OPEN, 15_000);
    const meta = (event: number, extra: any = {}) => ({ requestMeta: { Endpoint: 'volc.service_type.10053', ResourceID: 'volc.service_type.10053', ConnectionID: ids.connection, SessionID: ids.session, Sequence: seq++ }, event, ...extra });
    ws.send(TranslateRequest.encode(meta(EventType.StartSession, { user: { uid: 'sokuji-user', platform: 'web' }, sourceAudio: { format: 'pcm', rate: 16000, bits: 16, channel: 1 }, request: { mode: config.mode, sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage, ...(config.voice ? { speakerId: config.voice.speakerId, ttsResourceId: config.voice.ttsResourceId } : {}), ...(v.rate !== undefined ? { speechRate: v.rate } : {}) }, targetAudio: { format: 'ogg_opus', rate: 24000 } })).finish());
    await waitFor(() => started || dead, 15_000);
    if (!started) { c.reply('no SessionStarted'); return c; }
    const P = 1280; const t0 = Date.now(); let n = 0; const tail = 12_000; const tot = src16.length + (tail / 1000) * 16000;
    for (let off = 0; off < tot && !dead; off += P) {
      const pk = new Int16Array(P); if (off < src16.length) pk.set(src16.subarray(off, off + P));
      ws.send(ast2Audio(ids, seq++, pk)); n++;
      if (v.midRate !== undefined && Date.now() - t0 >= 10_000) { const mr = v.midRate; v.midRate = undefined as never; ws.send(TranslateRequest.encode(meta(201, { request: { speechRate: mr } })).finish()); c.reply(`sent UpdateConfig(201) with request.speech_rate=${mr} at ${(Date.now() - T0) / 1000}`); log({ type: 'mid_sent_at', t0: Date.now() - t0 }); }
      await sleep(Math.max(0, t0 + n * 80 - Date.now()));
    }
    if (!dead) ws.send(finishSessionFrame(ids, seq++));
    await sleep(1500); ws.close(); c.reply(`TTS sentences ${sentences}, total ${total.toFixed(2)} s`);
    return c;
  }));
  report(cases);
}

// ---------------------------------------------------------------- Palabra
async function palabra(): Promise<void> {
  const key = keyOf('palabra-key');
  const mkTask = (min: number, max: number) => {
    const cfg: any = { source: palabraLanguages.wire.toWire('ja'), target: palabraLanguages.wire.toWire('en'), speech: true, voiceId: PALABRA_DEFAULTS.voiceId, silenceThreshold: PALABRA_DEFAULTS.segmentConfirmationSilenceThreshold, sentenceSplitter: true, translatePartials: false, queue: { desiredMs: 3000, maxMs: 12000, autoTempo: true } };
    const t: any = setTask(cfg); Object.assign(t.data.pipeline.translation_queue_configs.global, { auto_tempo: true, min_tempo: min, max_tempo: max }); return t;
  };
  const c = new Case('palabra-set_task-updates'); const ws = new WebSocket(directUrl('capab', { kind: 'apiKey', apiKey: key } as never)); let dead = false; let running = false;
  ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 100) }); });
  const passAt: number[] = [];
  ws.on('close', (code, r) => { dead = true; c.reply('ws_close', { code, reason: String(r).slice(0, 100) }); });
  ws.on('message', (d) => {
    let m; try { m = palabraDecode(typeof d === 'string' ? d : Array.isArray(d) ? Buffer.concat(d).toString() : d instanceof ArrayBuffer ? d : (d as Buffer).toString()); } catch { return; }
    if (m.type === 'output_audio_data') { const o = outputAudioOf(m.data); if (typeof o.audio === 'string') c.audio(Buffer.from(o.audio, 'base64')); }
    else if (m.type === 'current_task') { running = true; log({ type: 'current_task', d: short(m.data).slice(0, 240) }); }
    else if (m.type === 'error' || m.type === 'warning') c.reply(m.type, m.data);
  });
  await waitFor(() => ws.readyState === WebSocket.OPEN, 15_000);
  ws.send(JSON.stringify(mkTask(1.0, 1.0))); c.reply('set_task #1 auto_tempo min=max=1.0');
  for (let i = 0; i < 20 && !running; i++) { await sleep(300); ws.send(JSON.stringify(GET_TASK)); }
  const send = (ch: Int16Array) => { if (ws.readyState === WebSocket.OPEN) ws.send(inputAudio(ch)); };
  const pass = async (label: string) => { passAt.push(Date.now()); c.reply(`pass ${label} starts`); await feed(send, SRC_JA(), () => dead, 14_000); };
  await pass('1 (tempo 1.0)');
  ws.send(JSON.stringify(mkTask(1.35, 1.35))); c.reply('sent set_task min=max=1.35 (between passes)'); await sleep(1500);
  await pass('2 (tempo 1.35)');
  ws.send(JSON.stringify(mkTask(1.0, 1.0))); c.reply('sent set_task min=max=1.0 (between passes)'); await sleep(1500);
  await pass('3 (tempo 1.0)');
  passAt.push(Date.now()); c.reply('pass 4 starts (tempo 1.0; set_task min=max=1.35 sent 8 s into it)');
  await feed(send, SRC_JA(), () => dead, 14_000, [{ ms: 8000, fn: () => { ws.send(JSON.stringify(mkTask(1.35, 1.35))); c.reply('sent set_task min=max=1.35 mid-pass'); } }]);
  await pass('5 (tempo 1.35 still)');
  try { ws.send(JSON.stringify(END_TASK)); } catch { /* */ }
  ws.close();
  // per-pass voiced seconds by arrival time
  const edges = [...passAt, Date.now() + 1e6];
  for (let i = 0; i < passAt.length; i++) { const sec = c.chunks.filter((x) => x.t >= edges[i] && x.t < edges[i + 1] && x.rms >= 0.002).reduce((n, x) => n + x.dur, 0); c.reply(`pass ${i + 1}: voiced audio ${sec.toFixed(2)} s`); }
  report([c]);
}

// ---------------------------------------------------------------- Soniox TTS alone
const SONIOX_TEXT = 'The city council met on Tuesday evening to discuss a new plan for public transport, and after two hours of debate the members agreed to run a six month trial on three routes and to review the results in the spring.';
async function sonioxTts(): Promise<void> {
  const key = keyOf('soniox-key');
  const ws = new WebSocket('wss://tts-rt.soniox.com/tts-websocket', ['soniox-api-key', key]);
  const cases = new Map<string, Case>(); let dead = false; const ended = new Set<string>();
  ws.on('close', (code, r) => { dead = true; log({ type: 'ws_close', code, reason: String(r).slice(0, 100) }); });
  ws.on('error', (e) => { transportFailed = true; log({ type: 'ws_error', m: String(e).slice(0, 100) }); });
  ws.on('message', (d) => {
    const e = parse(d); const id = String(e.stream_id ?? ''); const c = cases.get(id); if (!c) { log({ type: 'unrouted', e: short(e) }); return; }
    if (typeof e.audio === 'string' && e.audio) c.audio(Buffer.from(e.audio, 'base64'));
    if (e.error_code || e.error_message) c.reply('error', { code: e.error_code, msg: e.error_message });
    if (e.terminated) { c.reply('terminated'); ended.add(id); }
  });
  await waitFor(() => ws.readyState === WebSocket.OPEN, 15_000);
  const cfg = (id: string, speed?: number) => ({ stream_id: id, model: SONIOX_TTS_MODEL, voice: SONIOX_DEFAULT_VOICE, language: 'en', audio_format: 'pcm_s16le', sample_rate: RATE, reduce_silence: SONIOX_REDUCE_SILENCE, ...(speed !== undefined ? { speed } : {}) });
  async function stream(name: string, speed: number | undefined, mid?: number): Promise<void> {
    const c = new Case(name); cases.set(name, c); const t = Date.now();
    ws.send(JSON.stringify(cfg(name, speed))); c.reply(`config speed=${speed ?? 'default'}`);
    const half = Math.floor(SONIOX_TEXT.length / 2); const cut = SONIOX_TEXT.indexOf(' ', half);
    if (mid === undefined) ws.send(JSON.stringify({ stream_id: name, text: SONIOX_TEXT, text_end: false }));
    else { ws.send(JSON.stringify({ stream_id: name, text: SONIOX_TEXT.slice(0, cut), text_end: false })); await sleep(1500); ws.send(JSON.stringify(cfg(name, mid))); c.reply(`second config message on the same stream, speed=${mid}`); ws.send(JSON.stringify({ stream_id: name, text: SONIOX_TEXT.slice(cut), text_end: false })); }
    ws.send(JSON.stringify({ stream_id: name, text: '', text_end: true }));
    await waitFor(() => ended.has(name) || dead, 40_000); c.reply(`wall ${((Date.now() - t) / 1000).toFixed(1)} s`);
  }
  await stream('s1.0', undefined); await stream('s1.3', 1.3); await stream('s1.5', 1.5); await stream('s2.0', 2.0); await stream('s0.5', 0.5);
  await stream('mid-1.0-then-1.5', 1.0, 1.5);
  ws.close(); report([...cases.values()]);
}

const TESTS: Record<string, () => Promise<void>> = {
  'openai-realtime': async () => { await openaiRealtime('gpt-realtime'); },
  'openai-realtime-mini': async () => { await openaiRealtime('gpt-realtime-2.1-mini'); },
  'openai-live': openaiLive,
  'openai-translate': openaiTranslate,
  gemini, qwen, ast2, palabra, 'soniox-tts': sonioxTts,
};
const extra = (globalThis as any).__capab as Record<string, () => Promise<void>> | undefined;
let failed = false;
try {
  const run = TESTS[which] ?? extra?.[which];
  if (!run) throw new Error('unknown test');
  fs.writeFileSync(logFile, '');
  await run();
} catch (e) { failed = true; log({ type: 'fatal', m: redact(String(e)).slice(0, 300) }); console.error('fatal', redact(String(e)).slice(0, 200)); }
if (transportFailed) console.error('a connection failed: see ws_error in the log');
process.exit(failed || transportFailed ? 1 : 0);
