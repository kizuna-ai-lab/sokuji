/** The generated emscripten module (scripts/stretch-wasm/build.sh): the C ABI of scripts/stretch-wasm/main.cpp. */
export interface SignalsmithStretchModule {
  /** Reallocated when memory grows: read it afresh after every call into WASM. */
  HEAPF32: Float32Array;
  _sk_new(sampleRate: number): number;
  _sk_delete(s: number): void;
  _sk_reset(s: number): void;
  _sk_input_latency(s: number): number;
  _sk_output_latency(s: number): number;
  _sk_output_seek_length(s: number, rate: number): number;
  _sk_in(s: number, n: number): number;
  _sk_out(s: number, n: number): number;
  _sk_output_seek(s: number, inLen: number): void;
  _sk_process(s: number, inLen: number, outLen: number): void;
  _sk_flush(s: number, outLen: number, rate: number): void;
}

declare const createSignalsmithStretchModule: () => Promise<SignalsmithStretchModule>;
export default createSignalsmithStretchModule;
