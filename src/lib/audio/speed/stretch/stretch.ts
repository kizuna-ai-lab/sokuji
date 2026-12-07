/**
 * What the speed code needs of a streaming time-stretcher, apart from how one is built: the desktop's is Signalsmith
 * Stretch compiled to WASM (`streamingStretch.ts`), another platform may build the same C++ natively. Nothing here
 * imports an implementation, so `voiceStretcher.ts`, `stretchHandler.ts` and `inlineStretch.ts` load without the WASM.
 */

/** The sample rate every stretcher runs at, Hz (the contract's 24 kHz mono). */
export const STRETCH_SAMPLE_RATE = 24000;

/** One Signalsmith Stretch instance (mono, `STRETCH_SAMPLE_RATE`, default preset) for one voice: its streaming calls. */
export interface Stretch {
  /** Input samples the stretcher holds back, at rate 1. */
  readonly inputLatency: number;
  /** Output samples it holds back. */
  readonly outputLatency: number;
  /** Input samples `outputSeek` takes so the next output sample stands for the next input sample, at `rate`. */
  outputSeekLength(rate: number): number;
  reset(): void;
  /** Takes `input` (`outputSeekLength(rate)` samples) as pre-roll and produces no output. */
  outputSeek(input: Float32Array): void;
  /** Consumes all of `input`, returns exactly `outputLength` samples: the call's rate is `input.length ÷ outputLength`. */
  process(input: Float32Array, outputLength: number): Float32Array;
  /** Returns the `outputLength` samples still in the pipeline, played at `rate`. */
  flush(outputLength: number, rate: number): Float32Array;
  /** Releases the instance; no call may follow. */
  dispose(): void;
}
