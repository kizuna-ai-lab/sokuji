export interface NativeError extends Error { name: 'NativeError'; status: number }
export type DeviceKind = 'cpu' | 'vulkan' | 'metal' | 'other';
export interface Device { index: number; kind: DeviceKind; name: string; description: string; memTotal: number; memFree: number }
export interface DeviceProfile { index: number; kind: DeviceKind; name: string; description: string; memTotal: number;
  known: boolean; features: string[]; driverName: string; driverVersion: string; deviceUuid: string; cpuFeatures: string }
export interface OpCoverage { allSupported: boolean; unsupported: string[]; checked: string[] }
export interface InitOptions { moduleDir: string; threads?: number; onLog?: (level: 0 | 1 | 2 | 3, message: string) => void }
export interface RunOptions { signal?: AbortSignal }

export function abi(): number;                                   // sk_abi_version()
export function version(): string;                               // sk_version()
export function engineVersions(): Record<string, string>;        // parsed "k=v;k=v"
export function contract(dir: string): { abi: number; version: string; lane: string; [k: string]: unknown };
export function init(opts: InitOptions): { threads: number };    // idempotent; first call wins
export function devices(): Device[];
export function deviceFreeMem(index: number): number;
export function deviceProfiles(): DeviceProfile[];
export function deviceSupportsOps(index: number, stage: 'asr' | 'translate' | 'tts', family: string, weightDtypes: string[]): Promise<OpCoverage>;
export function audioFamilies(): string[];
export function resample(pcm: Float32Array, channels: number, fromRate: number, toRate: number): Float32Array;
/** resample() for a stream that arrives in pieces: one speexdsp state (quality 10) for the whole stream, so the
 *  pieces come out as the whole would. process() returns what the filter has ready (fewer frames than the ratio at
 *  first: its delay); flush() returns the tail, making the total round(frames * to / from) per channel. After
 *  flush() both throw "Resampler: flushed". At the same rate process() copies and flush() is empty. */
export class Resampler {
  constructor(channels: number, fromRate: number, toRate: number);
  process(pcm: Float32Array): Float32Array;
  flush(): Float32Array;
}

// Lifetimes, the same for AsrModel, DiarModel, Translator and Tts:
//  - unload() resolves once the model is freed, on the handle's own thread. Calls still queued
//    reject with status -5 ("cancelled before it started"); the call running stops at its next
//    native callback and rejects with -5 as well. One that cannot be interrupted (an ASR encoder
//    pass, an offline synth) runs to its end first. Every unload() returns the same promise.
//  - A call made once unload() has been called rejects with status -2, "<fn>: model is unloaded".
//  - Call unload(). A handle garbage-collected without it is unloaded by its finalizer (on its
//    own thread, not the JS thread), and a warning naming it goes to onLog and to stderr.
//  - process.exit() stops every handle's thread before the process ends, so it waits for a call
//    that cannot be interrupted. The same holds when a worker_threads Worker is terminated.
export interface AsrCaps { languages: string[]; supportsStreaming: boolean; supportsLanguageDetect: boolean; nativeSampleRate: number; arch: string; supportsTranscriptStyle: boolean }
// cohere_v2 (caps.supportsTranscriptStyle): 'clean' leaves out fillers, repetitions and false starts; 'default' is the
// model's own (verbatim). Elsewhere the model decodes its default whatever this says.
export type TranscriptStyle = 'default' | 'verbatim' | 'clean';
export interface StreamText { committed: string; tentative: string }
export interface AsrStream {
  feed(pcm: Float32Array): Promise<StreamText>;
  finalize(opts?: RunOptions): Promise<string>;   // closes the stream
  close(): void;                                  // idempotent
}
export interface AsrModel {
  readonly capabilities: AsrCaps;
  run(pcm: Float32Array, language: string | null, opts?: RunOptions & { onProgress?: () => void; transcriptStyle?: TranscriptStyle }): Promise<string>;
  openStream(language: string | null, opts?: { transcriptStyle?: TranscriptStyle }): AsrStream;
  unload(): Promise<void>;                        // idempotent
}
export function asrLoad(path: string, deviceIndex: number | null): Promise<AsrModel>;

// Who spoke when (ABI 5). Times are ms since the stream opened; speakers are numbered from 1 in
// order of first appearance, per stream. Everything before processedMs is final (it trails the
// audio by about 1 s); a turn with t1Ms === processedMs may still be going on.
export interface DiarTurn { t0Ms: number; t1Ms: number; speaker: number }
export interface DiarUpdate { processedMs: number; turns: DiarTurn[] }
export interface DiarStream {
  feed(pcm: Float32Array, sinceMs?: number): Promise<DiarUpdate>;   // 16 kHz mono; the turns ending after sinceMs
  close(): void;                                                    // idempotent
}
export interface DiarModel {
  readonly maxSpeakers: number;
  openStream(): Promise<DiarStream>;   // any number at once; the model computes one feed at a time
  unload(): Promise<void>;             // idempotent
}
export function diarLoad(path: string, deviceIndex: number | null): Promise<DiarModel>;

export interface ChatMessage { role: string; content: string }
export interface GenOptions { maxTokens?: number; assistantPrefill?: string }
export interface Translator {
  chat(messages: ChatMessage[], gen: GenOptions, opts: RunOptions & { onToken: (bytes: Uint8Array) => void }): Promise<void>;
  complete(prompt: string, gen: Omit<GenOptions, 'assistantPrefill'>, opts: RunOptions & { onToken: (bytes: Uint8Array) => void }): Promise<void>;
  unload(): Promise<void>;
}
export function translateLoad(path: string, deviceIndex: number | null, opts?: { nCtx?: number; flashAttn?: 0 | 1 | 2 }): Promise<Translator>;

export interface TtsCaps { streaming: boolean; clones: boolean; transcriptRequired: boolean; sampleRate: number }
export interface Tts {
  readonly capabilities: TtsCaps;
  presets(): Promise<string[]>;
  setVoice(pcm: Float32Array, sampleRate: number, refText: string | null): Promise<void>;
  setPreset(name: string): Promise<void>;
  synth(text: string, language: string | null, speed: number,
        opts: RunOptions & { onAudio: (pcm: Float32Array, sampleRate: number, channels: number) => void }): Promise<void>;
  unload(): Promise<void>;
}
/** opts.mode (ABI 3): 0 the family's default, 1 offline, 2 streaming (a family without streaming rejects 2). */
export function ttsLoad(path: string, deviceIndex: number | null, opts: { family: string; language?: string | null; mode?: 0 | 1 | 2 }): Promise<Tts>;
