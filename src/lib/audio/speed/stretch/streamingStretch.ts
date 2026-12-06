import createModule, { type SignalsmithStretchModule } from './signalsmithStretch.mjs';
import { STRETCH_SAMPLE_RATE, type Stretch } from './stretch';

export { STRETCH_SAMPLE_RATE };

let modulePromise: Promise<SignalsmithStretchModule> | null = null;

/** One WASM instantiation per realm, shared by every voice's stretcher. */
function loadModule(): Promise<SignalsmithStretchModule> {
  if (!modulePromise) {
    modulePromise = createModule().catch((e) => {
      modulePromise = null;
      throw e;
    });
  }
  return modulePromise;
}

/** One Signalsmith Stretch instance (mono, 24 kHz, default preset) for one voice. */
export class StreamingStretch implements Stretch {
  readonly inputLatency: number;
  readonly outputLatency: number;
  private handle: number;

  private constructor(private readonly m: SignalsmithStretchModule) {
    this.handle = m._sk_new(STRETCH_SAMPLE_RATE);
    this.inputLatency = m._sk_input_latency(this.handle);
    this.outputLatency = m._sk_output_latency(this.handle);
  }

  /** Loads the module once per realm; one instance per voice. */
  static async create(): Promise<StreamingStretch> {
    return new StreamingStretch(await loadModule());
  }

  outputSeekLength(rate: number): number {
    return this.m._sk_output_seek_length(this.alive(), rate);
  }

  reset(): void {
    this.m._sk_reset(this.alive());
  }

  outputSeek(input: Float32Array): void {
    this.putInput(input);
    this.m._sk_output_seek(this.handle, input.length);
  }

  /** Consumes all of `input`, returns exactly `outputLength` samples. */
  process(input: Float32Array, outputLength: number): Float32Array {
    this.putInput(input);
    this.m._sk_out(this.handle, outputLength); // may grow the heap; the view is taken after
    this.m._sk_process(this.handle, input.length, outputLength);
    return this.takeOutput(outputLength);
  }

  flush(outputLength: number, rate: number): Float32Array {
    this.alive();
    this.m._sk_out(this.handle, outputLength);
    this.m._sk_flush(this.handle, outputLength, rate);
    return this.takeOutput(outputLength);
  }

  dispose(): void {
    if (this.handle) {
      this.m._sk_delete(this.handle);
      this.handle = 0;
    }
  }

  private alive(): number {
    if (!this.handle) throw new Error('StreamingStretch is disposed');
    return this.handle;
  }

  private putInput(input: Float32Array): void {
    const ptr = this.m._sk_in(this.alive(), input.length);
    this.m.HEAPF32.set(input, ptr >> 2); // heap view read after the call that may have grown it
  }

  private takeOutput(n: number): Float32Array {
    const ptr = this.m._sk_out(this.handle, n);
    return this.m.HEAPF32.slice(ptr >> 2, (ptr >> 2) + n);
  }
}
