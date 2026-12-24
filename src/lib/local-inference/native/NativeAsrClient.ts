import type { AsrRerunStats, ServerMsg, SpeakersOff, VadMarkEvent } from './nativeProtocol';
import { SidecarConnection, INIT_REQUEST_TIMEOUT_MS, type ISidecarConnection } from './SidecarConnection';

/** Which stretch of which segment a text or a person belongs to (speaker labels only). */
export interface SpeakerPiece { seg: number; piece: number }

/** `queuedMs`: how long the segment waited for the model (behind the other side's call) before its recognition ran. */
export interface NativeAsrResult { text: string; startSample?: number; durationMs: number; recognitionTimeMs: number; queuedMs?: number; rerun?: AsrRerunStats; seg?: number; piece?: number; }

/** What an offline model's live partial adds to its text: how much of it is settled, and what the run cost. */
export interface LivePartial { stableLen: number; durationMs: number; recognitionTimeMs: number; seg?: number; piece?: number }

export class NativeAsrClient {
  onResult: ((r: NativeAsrResult) => void) | null = null;
  onPartialResult: ((text: string, live?: LivePartial) => void) | null = null;
  /** Who spoke most of a piece; may come after its result, and again when that changes. */
  onSpeaker: ((at: SpeakerPiece, person: number) => void) | null = null;
  /** No more labels this session; recognition goes on. */
  onSpeakersOff: ((reason: 'slow' | 'failed', message: string) => void) | null = null;
  onStatus: ((m: string) => void) | null = null;
  onError: ((e: string) => void) | null = null;
  private conn: ISidecarConnection;

  constructor(conn: ISidecarConnection = new SidecarConnection()) {
    this.conn = conn;
    this.conn.onMessage((msg) => this.onPush(msg));
  }

  private onPush(msg: ServerMsg): void {
    if (msg.type === 'partial') {
      if (msg.stableLen === undefined) { this.onPartialResult?.(msg.text); return; }
      this.onPartialResult?.(msg.text, {
        stableLen: msg.stableLen, durationMs: msg.durationMs ?? 0, recognitionTimeMs: msg.recognitionTimeMs ?? 0,
        ...(msg.seg === undefined ? {} : { seg: msg.seg }), ...(msg.piece === undefined ? {} : { piece: msg.piece }),
      });
      return;
    }
    // ASR results are pushed without an id — they are not replies to a request.
    if (msg.type === 'result') {
      this.onResult?.({ text: msg.text, startSample: msg.startSample, durationMs: msg.durationMs, recognitionTimeMs: msg.recognitionTimeMs, ...(msg.queuedMs ? { queuedMs: msg.queuedMs } : {}), ...(msg.rerun ? { rerun: msg.rerun } : {}), ...(msg.piece === undefined ? {} : { seg: msg.seg, piece: msg.piece }) });
      return;
    }
    if (msg.type === 'speaker') { this.onSpeaker?.({ seg: msg.seg, piece: msg.piece }, msg.person); return; }
    if (msg.type === 'speakers_off') { this.onSpeakersOff?.(msg.reason, msg.message); return; }
    // Feeder errors during streaming arrive id-less (see sidecar server.py on_binary).
    // An id-carrying error is a late reply to a timed-out asr_init/asr_flush whose
    // request() already rejected — don't surface it a second time via onError.
    if (msg.type === 'error' && (msg as { id?: number }).id === undefined) this.onError?.(msg.message);
  }

  /** `transcriptStyle` 'clean': fillers left out, on a model that can (the catalog's `cleanTranscript`); absent = its default. `speakers`: label who speaks (offline models); `textOnly`: and nothing translates or speaks the text. */
  async init(
    language = '', modelId?: string, sampleRate = 24000, device?: string, variant?: string, partials?: boolean, transcriptStyle?: 'clean', speakers?: boolean, textOnly?: boolean,
  ): Promise<{ loadTimeMs: number; backend?: string; device?: string; computeType?: string; rtf?: number; memoryBytes?: number; fallbackReason?: string; warmupMs?: number; speakersDevice?: string; speakersOff?: SpeakersOff }> {
    this.onStatus?.('[native-asr] init…');
    const msg = await this.conn.request({
      type: 'asr_init', language, model: modelId, sampleRate, device, variant, ...(partials ? { partials: true } : {}),
      ...(transcriptStyle ? { transcriptStyle } : {}), ...(speakers ? { speakers: true, ...(textOnly ? { textOnly: true } : {}) } : {}),
    }, { timeoutMs: INIT_REQUEST_TIMEOUT_MS });
    const r = msg as Extract<ServerMsg, { type: 'ready' }>;
    return { loadTimeMs: r.loadTimeMs, backend: r.backend, device: r.device, computeType: r.computeType, rtf: r.rtf, memoryBytes: r.memoryBytes, fallbackReason: r.fallbackReason, warmupMs: r.warmupMs, ...(r.speakersDevice ? { speakersDevice: r.speakersDevice } : {}), ...(r.speakersOff ? { speakersOff: r.speakersOff } : {}) };
  }

  feedAudio(samples: Int16Array, _sampleRate: number): void {
    this.conn.sendBinary(samples);   // server is in asr binary mode after init; pass the view so a subarray isn't over-sent
  }

  /** Forward a client-VAD edge to the sidecar (fire-and-forget; interleaves
   *  with the binary PCM in connection order). `back`: on a cap's `end`, how
   *  many 16 kHz samples before the mark the turn detector cut (at a pause). */
  sendVadMark(event: VadMarkEvent, back?: number): void {
    this.conn.send(typeof back === 'number' && back > 0 ? { type: 'vad_mark', event, back } : { type: 'vad_mark', event });
  }

  async flush(): Promise<void> { await this.conn.request({ type: 'asr_flush' }); }

  dispose(): void { this.conn.dispose(); }
}
