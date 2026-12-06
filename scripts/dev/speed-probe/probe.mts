/**
 * Playback-speed measurement probe: plays the one Japanese source clip at real-time pace into a provider
 * and logs every translated audio chunk's arrival (ms since the first source sample was sent) and duration.
 *   npx tsx scripts/dev/speed-probe/probe.mts <provider> [--run n] [--extra]
 * Output: .superpowers/wire-probes/playback-speed/<provider>-<run>.jsonl (+ .wav of the received audio).
 * Credentials: files under ~/.config/eval-keys, read here only; never printed or written.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { INSTRUCTIONS_DEFAULTS, resolveInstructions } from '../../../src/lib/provider/instructions';
import { createSonioxAdapter } from '../../../src/providers/soniox/adapter';
import { sonioxSttUnitFor } from '../../../src/providers/soniox/units';
import { createSonioxTtsUnit } from '../../../src/providers/soniox/ttsUnit';
import { SONIOX_DEFAULTS } from '../../../src/providers/soniox/settings';
import { buildPlan, startComposite } from '../../../src/lib/plan/composite';
import { wholePlan } from '../../../src/lib/plan/wholeUnit';
import { eventsFrom } from '../../../src/lib/contract/events';
import { realClock } from '../../../src/lib/contract/clock';
import { GEMINI_DEFAULTS } from '../../../src/providers/gemini/settings';
import { audioFrame as geminiAudio, base64ToPcm, decodeServerMessage, liveUrl, pcmRate, setupFrame } from '../../../src/providers/gemini/wire';
import { DEFAULT_MAX_SPEED } from '../../../src/lib/audio/speed/constants';
import { normalizeSpeed } from '../../../src/lib/audio/speed/setting';
import { palabraLanguages } from '../../../src/providers/palabraai/languages';
import { PALABRA_DEFAULTS } from '../../../src/providers/palabraai/settings';
import { GET_TASK, END_TASK, decodeMessage as palabraDecode, transcriptionOf, directUrl, inputAudio, outputAudioOf, setTask } from '../../../src/providers/palabraai/wire';
import { buildAst2 } from '../../../src/providers/volcengine_ast2/config';
import { AST2_DEFAULTS } from '../../../src/providers/volcengine_ast2/settings';
import { EventType, ast2Url, audioFrame as ast2Audio, decodeResponse, finishSessionFrame, startSessionFrame } from '../../../src/providers/volcengine_ast2/wire';
import { randomUUID } from 'node:crypto';
import { REPO, readWav, redact, secret, sleep, writeWav } from '../wire-probe/common.mts';

const OUT = path.join(REPO, '.superpowers/wire-probes', process.env.CU_DIR ?? 'playback-speed');
/** Source and target language codes (round 2: CU_SRC=en CU_DST=ja); default ja -> en. */
const SL = process.env.CU_SRC ?? 'ja';
const DL = process.env.CU_DST ?? 'en';
const NAMES: Record<string, string> = { ja: 'Japanese', en: 'English' };
const RATE = 24_000;
const provider = process.argv[2] ?? '';
const runName = process.argv.includes('--run') ? process.argv[process.argv.indexOf('--run') + 1] : '1';
const flag = (f: string) => process.argv.includes(f);
const keyOf = (f: string) => secret(fs.readFileSync(path.join(os.homedir(), '.config/eval-keys', f), 'utf8'));
const src = readWav(path.join(OUT, `source-${SL}.wav`), RATE);
const instructions = resolveInstructions(INSTRUCTIONS_DEFAULTS, { participant: false, source: NAMES[SL], target: NAMES[DL] });

const file = path.join(OUT, `${provider}-${runName}`);
fs.writeFileSync(`${file}.jsonl`, '');
let t0 = 0;
const nowMs = () => (t0 ? Date.now() - t0 : -1);
const log = (o: Record<string, unknown>) => fs.appendFileSync(`${file}.jsonl`, `${redact(JSON.stringify({ t: nowMs(), ...o }))}\n`);
const got: Buffer[] = [];
/** One translated audio chunk of `bytes` PCM16 mono at `rate`. */
let voicedChunks = 0;
function audio(b: Buffer, rate = RATE): void {
  got.push(b);
  const n = b.length >> 1; let s = 0;
  for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2); s += v * v; }
  const rms = n ? Math.sqrt(s / n) / 32768 : 0;
  if (rms >= 0.002) voicedChunks++;
  log({ type: 'audio', dur: b.length / 2 / rate, bytes: b.length, rate, rms: Math.round(rms * 1e5) / 1e5 });
}

/** Source at real-time pace in 100 ms chunks, then silence until `quietMs` passes with no audio (cap `capMs`). */
async function stream(send: (chunk: Int16Array) => void, closed: () => boolean, tailMs = 5000): Promise<void> {
  const step = RATE / 10;
  t0 = Date.now();
  log({ type: 'start', srcSec: src.length / RATE });
  let n = 0;
  for (let off = 0; off < src.length && !closed(); off += step) {
    send(src.subarray(off, off + step)); n++;
    await sleep(Math.max(0, t0 + n * 100 - Date.now()));
  }
  log({ type: 'source_end' });
  // keep feeding silence while waiting for the tail: stop after 12 s with no new audio (cap 90 s)
  const z = new Int16Array(step);
  let lastAudio = Date.now(); let seen = voicedChunks;
  const end = Date.now() + 90_000;
  while (!closed() && Date.now() < end) {
    send(z); n++;
    await sleep(Math.max(0, t0 + n * 100 - Date.now()));
    if (voicedChunks !== seen) { seen = voicedChunks; lastAudio = Date.now(); }
    if (Date.now() - lastAudio > 12_000 + tailMs - 5000) break;
  }
}
const b64 = (p: Int16Array) => Buffer.from(p.buffer, p.byteOffset, p.byteLength).toString('base64');
const parse = (d: WebSocket.RawData) => { try { return JSON.parse(String(d)) as Record<string, any>; } catch { return {}; } };
function open(url: string, o: WebSocket.ClientOptions & { protocols?: string[] } = {}): { ws: WebSocket; closed: () => boolean } {
  const ws = new WebSocket(url, o.protocols ?? [], o);
  let c = false;
  ws.on('close', (code) => { c = true; log({ type: 'ws_close', code }); });
  ws.on('error', (e) => log({ type: 'ws_error', message: String(e).slice(0, 200) }));
  return { ws, closed: () => c };
}
const waitFor = async (pred: () => boolean, ms: number) => { const e = Date.now() + ms; while (!pred() && Date.now() < e) await sleep(50); return pred(); };
const mono = (rate: number) => rate;

async function openaiTranslate(): Promise<void> {
  const key = keyOf('openai-key');
  const { ws, closed } = open('wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate', { protocols: ['realtime', `openai-insecure-api-key.${key}`] });
  let ready = false;
  ws.on('message', (d) => {
    const e = parse(d);
    if (e.type === 'session.created') ws.send(JSON.stringify({ type: 'session.update', session: { audio: { output: { language: DL }, input: { transcription: { model: 'gpt-live-transcribe' }, noise_reduction: null } } } }));
    else if (e.type === 'session.updated') ready = true;
    else if (e.type === 'session.output_audio.delta' && typeof e.delta === 'string') audio(Buffer.from(e.delta, 'base64'));
    else if (e.type === 'error') log({ type: 'error', e: e.error });
  });
  if (!(await waitFor(() => ready, 30_000))) throw new Error('not ready');
  await stream((c) => ws.send(JSON.stringify({ type: 'session.input_audio_buffer.append', audio: b64(c) })), closed);
  ws.close();
}

async function openaiLive(): Promise<void> {
  const key = keyOf('openai-key');
  const { ws, closed } = open('wss://api.openai.com/v1/live/sessions', { headers: { Authorization: `Bearer ${key}` } });
  let ready = false;
  ws.on('open', () => ws.send(JSON.stringify({ type: 'session.start', event_id: 'start_1', session: { model: 'gpt-live-1', instructions, audio: { format: { type: 'audio/pcm', rate: RATE }, output: { voice: 'marin' } }, delegation: { type: 'client' } } })));
  ws.on('message', (d) => {
    const e = parse(d);
    if (e.type === 'session.started') ready = true;
    else if (e.type === 'session.output_audio.delta' && typeof e.delta === 'string') audio(Buffer.from(e.delta, 'base64'));
    else if (e.type === 'error') log({ type: 'error', e: e.error });
  });
  if (!(await waitFor(() => ready, 30_000))) throw new Error('not started');
  await stream((c) => ws.send(JSON.stringify({ type: 'session.input_audio.append', audio: b64(c) })), closed);
  try { ws.send(JSON.stringify({ type: 'session.close' })); } catch { /* */ }
  ws.close();
}

async function openaiRealtime(): Promise<void> {
  const key = keyOf('openai-key');
  const model = 'gpt-realtime-2.1-mini';
  const { ws, closed } = open(`wss://api.openai.com/v1/realtime?model=${model}`, { headers: { Authorization: `Bearer ${key}` } });
  let ready = false;
  ws.on('message', (d) => {
    const e = parse(d);
    if (e.type === 'session.created') ws.send(JSON.stringify({ type: 'session.update', session: {
      type: 'realtime', output_modalities: ['audio'], instructions, max_output_tokens: 'inf', tool_choice: 'none', tools: [],
      audio: { input: { turn_detection: { type: 'server_vad', create_response: true, interrupt_response: false, threshold: 0.49, prefix_padding_ms: 500, silence_duration_ms: 500 }, transcription: { model: 'gpt-4o-mini-transcribe' }, noise_reduction: null }, output: { voice: 'alloy', ...(process.env.CU_RT_SPEED ? { speed: Number(process.env.CU_RT_SPEED) } : {}) } },
      reasoning: { effort: 'low' } } }));
    else if (e.type === 'session.updated') ready = true;
    else if ((e.type === 'response.output_audio.delta' || e.type === 'response.audio.delta') && typeof e.delta === 'string') audio(Buffer.from(e.delta, 'base64'));
    else if (e.type === 'response.created') log({ type: 'response.created' });
    else if (e.type === 'response.done') log({ type: 'response.done' });
    else if (e.type === 'error') log({ type: 'error', e: e.error });
  });
  if (!(await waitFor(() => ready, 30_000))) throw new Error('not ready');
  await stream((c) => ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64(c) })), closed);
  ws.close();
}


async function gemini(): Promise<void> {
  const key = keyOf('gemini-key');
  const model = 'gemini-4-live-translate';
  const config = { model, kind: 'translate' as const, instructions, translationTargetCode: DL, activity: { manual: false as const, start: GEMINI_DEFAULTS.vadStartSensitivity, end: GEMINI_DEFAULTS.vadEndSensitivity, silenceMs: GEMINI_DEFAULTS.vadSilenceDurationMs, prefixMs: GEMINI_DEFAULTS.vadPrefixPaddingMs }, activityHandling: 'NO_INTERRUPTION' as const };
  const { ws, closed } = open(liveUrl(key));
  let ready = false;
  ws.on('open', () => ws.send(JSON.stringify(setupFrame(config as never, null))));
  ws.on('message', (d, bin) => {
    let m: any;
    try { m = decodeServerMessage(bin ? new Uint8Array(d as Buffer).buffer.slice(0) : (d as Buffer).toString()); } catch { return; }
    if (m.setupComplete) ready = true;
    for (const part of m.serverContent?.modelTurn?.parts ?? []) {
      const inl = part.inlineData;
      if (inl?.data && inl.mimeType?.startsWith('audio/')) { const pcm = base64ToPcm(inl.data); audio(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), pcmRate(inl.mimeType)); }
    }
    if (m.error || m.goAway) log({ type: 'note', m: JSON.stringify(m).slice(0, 200) });
  });
  if (!(await waitFor(() => ready, 20_000))) throw new Error('no setupComplete');
  log({ type: 'model', model });
  await stream((c) => ws.send(geminiAudio(c)), closed);
  ws.close();
}

async function qwen(): Promise<void> {
  const key = keyOf('dashscope-intl-key');
  const { ws, closed } = open('wss://maas.qwencloudapi.com/api-ws/v1/realtime?model=qwen3.8-livetranslate-flash-realtime', { headers: { Authorization: `Bearer ${key}` } });
  let ready = false;
  ws.on('message', (d) => {
    const e = parse(d);
    if (e.type === 'session.created') ws.send(JSON.stringify({ type: 'session.update', session: { output_modalities: ['text', 'audio'], translation: { language: DL }, audio: { input: { format: { type: 'pcm', sample_rate: RATE } }, output: { voice: 'Tina' } } } }));
    else if (e.type === 'session.updated') ready = true;
    else if (e.type === 'response.audio.delta' && typeof e.delta === 'string') audio(Buffer.from(e.delta, 'base64'));
    else if (e.type === 'error') log({ type: 'error', e: JSON.stringify(e.error).slice(0, 300) });
  });
  if (!(await waitFor(() => ready, 20_000))) throw new Error('not ready');
  await stream((c) => ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64(c) })), closed);
  ws.send(JSON.stringify({ type: 'session.finish' }));
  await sleep(500);
  ws.close();
}

async function palabra(autoTempo: boolean): Promise<void> {
  const key = keyOf('palabra-key');
  const cfg = { source: palabraLanguages.wire.toWire(SL), target: palabraLanguages.wire.toWire(DL), speech: true, voiceId: PALABRA_DEFAULTS.voiceId, silenceThreshold: PALABRA_DEFAULTS.segmentConfirmationSilenceThreshold, sentenceSplitter: PALABRA_DEFAULTS.sentenceSplitterEnabled, translatePartials: PALABRA_DEFAULTS.translatePartialTranscriptions, queue: { desiredMs: Number(process.env.CU_DESIRED_MS ?? PALABRA_DEFAULTS.desiredQueueLevelMs), maxMs: Number(process.env.CU_MAX_QUEUE_MS ?? PALABRA_DEFAULTS.maxQueueLevelMs), autoTempo } };
  const task: any = setTask(cfg as never);
  if (autoTempo) Object.assign(task.data.pipeline.translation_queue_configs.global, { auto_tempo: true, min_tempo: 1.0, max_tempo: Number(process.env.CU_MAX_TEMPO ?? DEFAULT_MAX_SPEED) });
  log({ type: 'task_queue', q: task.data.pipeline.translation_queue_configs.global });
  const { ws, closed } = open(directUrl('speed', { kind: 'apiKey', apiKey: key } as never));
  let running = false;
  ws.on('message', (d) => {
    let m; try { m = palabraDecode(typeof d === 'string' ? d : Array.isArray(d) ? Buffer.concat(d).toString() : d instanceof ArrayBuffer ? d : (d as Buffer).toString()); } catch { return; }
    if (m.type === 'output_audio_data') { const o = outputAudioOf(m.data); if (typeof o.audio === 'string') audio(Buffer.from(o.audio, 'base64')); }
    else if (m.type === 'translated_transcription') { const tr = transcriptionOf(m.data as Record<string, unknown>); log({ type: 'translated_text', id: tr.id, part: tr.part, text: tr.text }); }
    else if (m.type === 'current_task') running = true;
    else if (m.type === 'error' || m.type === 'warning') log({ type: m.type, e: JSON.stringify(m.data).slice(0, 300) });
  });
  if (!(await waitFor(() => ws.readyState === WebSocket.OPEN, 15_000))) throw new Error('not open');
  ws.send(JSON.stringify(task));
  for (let i = 0; i < 30 && !running && !closed(); i++) { await sleep(300); ws.send(JSON.stringify(GET_TASK)); }
  if (!running) throw new Error('task not running');
  await stream((c) => ws.send(inputAudio(c)), closed);
  try { ws.send(JSON.stringify(END_TASK)); } catch { /* */ }
  ws.close();
}

function oggSeconds(b: Buffer): number | null {
  let off = 0, granule = -1n, preSkip = 0;
  while (off + 27 <= b.length && b.toString('ascii', off, off + 4) === 'OggS') {
    const segs = b[off + 26]; let body = 0;
    for (let i = 0; i < segs; i++) body += b[off + 27 + i];
    const st = off + 27 + segs;
    if (b.toString('ascii', st, st + 8) === 'OpusHead') preSkip = b.readUInt16LE(st + 10);
    const g = b.readBigInt64LE(off + 6); if (g >= 0n) granule = g;
    off = st + body;
  }
  return granule < 0n ? null : Math.max(0, Number(granule) - preSkip) / 48000;
}

async function ast2(): Promise<void> {
  const apiKey = keyOf('volc-app-key');
  const cred = { kind: 'apiKey' as const, apiKey };
  const shared = { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 }, models: [] } as never;
  const config: any = buildAst2({ direction: { source: SL, target: DL }, speech: true, turns: 'auto' }, AST2_DEFAULTS, shared);
  if ('refused' in config) throw new Error(config.refused);
  const ids = { session: randomUUID(), connection: randomUUID() };
  let seq = 0; let started = false;
  const ws = new WebSocket(ast2Url(cred)); ws.binaryType = 'arraybuffer';
  let c = false; ws.on('close', (code) => { c = true; log({ type: 'ws_close', code }); }); ws.on('error', (e) => log({ type: 'ws_error', message: String(e).slice(0, 200) }));
  let chunks: Buffer[] = []; let firstT = -1; let oggN = 0;
  ws.on('message', (d) => {
    let r: any; try { r = decodeResponse(d as ArrayBuffer); } catch { return; }
    if (r.event !== EventType.TTSResponse && r.event !== EventType.SourceSubtitleResponse && r.event !== EventType.TranslationSubtitleResponse) log({ type: 'ev', event: r.event, bytes: r.data?.length ?? 0 });
    if (r.event === EventType.SessionStarted) started = true;
    else if (r.event === EventType.TTSSentenceStart) { chunks = []; firstT = nowMs(); }
    else if (r.event === EventType.TTSResponse) { if (r.data?.length) { chunks.push(Buffer.from(r.data)); if (firstT < 0) firstT = nowMs(); log({ type: 'tts_chunk', bytes: r.data.length }); } }
    else if (r.event === EventType.TTSSentenceEnd) {
      const ogg = Buffer.concat(chunks); const sec = oggSeconds(ogg); oggN++; if (ogg.length) fs.writeFileSync(`${file}-s${oggN}.ogg`, ogg);
      log({ type: 'audio', dur: sec ?? 0, bytes: ogg.length, firstChunkT: firstT, rms: sec ? 0.1 : 0, codec: 'ogg-opus' });
      chunks = []; firstT = -1;
    } else if (r.event === EventType.SessionFailed) log({ type: 'session_failed', m: JSON.stringify(r.responseMeta ?? {}).slice(0, 200) });
  });
  if (!(await waitFor(() => ws.readyState === WebSocket.OPEN, 15_000))) throw new Error('not open');
  ws.send(startSessionFrame({ ids, sequence: seq++, mode: config.mode, source: config.sourceLanguage, target: config.targetLanguage, ...(config.voice ? { voice: config.voice } : {}) }));
  if (!(await waitFor(() => started, 15_000))) throw new Error('no SessionStarted');
  const r16 = readWav(path.join(OUT, `source-${SL}.wav`), 16_000);
  const P = 1280; // 80 ms at 16 kHz
  t0 = Date.now(); log({ type: 'start', srcSec: r16.length / 16000 });
  let n = 0;
  for (let off = 0; off < r16.length && !c; off += P) {
    const pk = new Int16Array(P); pk.set(r16.subarray(off, off + P)); ws.send(ast2Audio(ids, seq++, pk)); n++;
    await sleep(Math.max(0, t0 + n * 80 - Date.now()));
  }
  log({ type: 'source_end' });
  const z = new Int16Array(P); let lastN = -1; let lastT = Date.now(); const end = Date.now() + 60_000;
  while (!c && Date.now() < end) {
    ws.send(ast2Audio(ids, seq++, z)); n++;
    await sleep(Math.max(0, t0 + n * 80 - Date.now()));
    const cnt = fs.readFileSync(`${file}.jsonl`, 'utf8').split('\n').filter((l) => l.includes('"tts_chunk"')).length;
    if (cnt !== lastN) { lastN = cnt; lastT = Date.now(); }
    if (Date.now() - lastT > 12_000) break;
  }
  if (!c) ws.send(finishSessionFrame(ids, seq++));
  await sleep(1500); ws.close(1000);
}

/** A speed from the environment: absent when unset or empty; a value that is not a number stops the probe rather than run at a default. */
function envSpeed(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, not ${JSON.stringify(raw)}`);
  return value;
}

async function soniox(): Promise<void> {
  const key = keyOf('soniox-key');
  const region = (process.env.SONIOX_REGION ?? 'us') as never;
  // The playback speed setting the run starts with: auto, or, with CU_FIXED_SPEED, fixed at that speed. Auto's maximum
  // changes nothing here: the engine speaks at 1x in auto and this probe records the raw audio, with no playback stage;
  // compare maximums with replay's --max on a capture. Normalized as the app's store normalizes it, so the probe asks
  // the engine only for what the app could.
  const fixed = envSpeed('CU_FIXED_SPEED');
  const speed = normalizeSpeed(fixed !== undefined ? { mode: 'fixed', fixed } : { mode: 'auto' });
  const SHARED = { speed, pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 }, models: [], speaks: true } as never;
  const events = eventsFrom((e: any) => {
    if (e.kind === 'audio') { const pcm: Int16Array = e.payload.pcm; audio(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)); }
    else if (e.kind === 'failed' || e.kind === 'degraded' || e.kind === 'closed') log({ type: e.kind, e: JSON.stringify(e.payload, (_k, v) => (v instanceof Error ? String(v) : v))?.slice(0, 300) });
  });
  const adapter = createSonioxAdapter({});
  const provider = { id: 'soniox', settings: { key: 'soniox', defaults: SONIOX_DEFAULTS }, units: [sonioxSttUnitFor({ start: adapter.start }), createSonioxTtsUnit({})], session: { startBoth: adapter.startBoth } } as never;
  const plan = wholePlan(provider);
  const context = { direction: { source: SL, target: DL }, speech: true, turns: 'auto' as const };
  const configs = buildPlan(plan, context, { accounts: { [plan.units[0].provider.id]: { settings: { ...SONIOX_DEFAULTS }, credentials: {} } } } as never, SHARED);
  if ('refused' in configs) throw new Error(`plan refused: ${String(configs.refused)}`);
  const session = await startComposite(plan, { context, config: configs, credentials: () => ({ region, stt: key, tts: key }), clock: realClock, signal: new AbortController().signal } as never, events, 'speaker');
  t0 = Date.now(); log({ type: 'start', srcSec: src.length / RATE });
  const step = RATE / 10; let n = 0;
  for (let off = 0; off < src.length; off += step) { session.appendAudio(src.subarray(off, off + step)); n++; await sleep(Math.max(0, t0 + n * 100 - Date.now())); }
  log({ type: 'source_end' });
  let lastAudio = Date.now(); let seen = got.length; const end = Date.now() + 90_000;
  while (Date.now() < end) {
    session.appendAudio(new Int16Array(step)); n++;
    await sleep(Math.max(0, t0 + n * 100 - Date.now()));
    if (got.length !== seen) { seen = got.length; lastAudio = Date.now(); }
    if (Date.now() - lastAudio > 12_000) break;
  }
  await session.stop();
}

const PROVIDERS: Record<string, () => Promise<void>> = { gemini, qwen, 'palabra': () => palabra(false), 'palabra-autotempo': () => palabra(true), ast2, soniox, 'openai-translate': openaiTranslate, 'openai-live': openaiLive, 'openai-realtime': openaiRealtime };
void mono;
const extra = (globalThis as any).__extra as Record<string, () => Promise<void>> | undefined;
let failed = false;
try {
  const fn = PROVIDERS[provider] ?? extra?.[provider];
  if (!fn) throw new Error(`unknown provider ${provider}`);
  await fn();
} catch (e) { failed = true; log({ type: 'fatal', message: redact(String(e)).slice(0, 300) }); console.error('fatal:', redact(String(e)).slice(0, 200)); }
const all = Buffer.concat(got);
if (all.length) writeWav(`${file}.wav`, new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + all.length - (all.length % 2))), RATE);
console.log(`${provider}-${runName}: ${got.length} chunks, ${(all.length / 2 / RATE).toFixed(1)} s audio`);
// The partial audio is saved either way; a probe that failed says so to its caller.
process.exit(failed ? 1 : 0);
void flag;
