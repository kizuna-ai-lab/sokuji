/**
 * Cohere Transcribe 2 / 2 Nano WebGPU ASR Worker (direct onnxruntime-web WebGPU)
 *
 * The turn detector's segments (16 kHz Float32 speech) → Cohere Transcribe 2 (WebGPU)
 *
 * Uses `@huggingface/transformers`'s `CohereAsrFeatureExtractor` and `PreTrainedTokenizer`
 * initialized purely from IndexedDB blob URLs (zero network calls after download) together
 * with direct `onnxruntime-web` WebGPU encoder + merged-decoder sessions so both
 * `onnx-community/cohere-transcribe-2.0-nano-ONNX` (456M) and
 * `onnx-community/cohere-transcribe-2.0-ONNX` (2.1B) run natively in the browser/extension
 * with:
 * - Explicit language OR automatic language detection (`<|unklang|>`)
 * - Clean transcript mode (`<|clean|>`, removes filler words/disfluencies) by default
 * - Real-time token-by-token partial streaming (`{ type: 'partial', text }`)
 * - Energy-based long-segment chunking via `CohereAsrFeatureExtractor.split_audio`
 *
 * This worker runs no VAD and takes no audio. Turn detection lives in turn-detector.worker.ts, which
 * cuts the turns and sends each segment here on `segmentPort`; SegmentInbox decodes them one at a
 * time, in arrival order, and answers the detector's drain marks.
 *
 * Input messages:  CohereTranscribeV2AsrInitMessage | AsrStopMessage | AsrDisposeMessage
 * Output messages: StreamingAsrWorkerOutMessage (ready, status, partial, result, drained, error, disposed)
 */

import { CohereAsrFeatureExtractor, PreTrainedTokenizer } from './_shared/transformers-all';
import { InferenceSession, Tensor, env as ortEnv } from './_shared/onnxruntime-webgpu';
import { VAD_SAMPLE_RATE } from './_shared/max-speech-frames';
import { SegmentInbox, type DecodeTag } from './_shared/segment-inbox';
import { shouldKeepAsrPartial, shouldKeepAsrText } from './_shared/asr-hallucination-guard';
import {
  buildExternalDataEntries,
  cohereV2GreedyDecode,
  decoderPreferredOutputLocation,
  joinChunks,
  resolvePromptTokens,
  stripTrailingIncompleteChars,
  type CohereAsrV2Config,
  type CohereAsrV2ProcessorConfig,
  type CohereV2KvDtype,
  type CohereV2TranscriptMode,
} from './_shared/cohere-asr-v2-decode';
import type { RunnableSession, RunnableTensor } from './_shared/qwen3-asr-decode';
import { acquireWebGpuAdapter, bindCheckedWebGpuAdapter } from './shaderF16Gate';

import type {
  CohereTranscribeV2AsrInitMessage,
  AsrStopMessage,
  AsrDisposeMessage,
  StreamingAsrWorkerOutMessage,
} from '../types';

// ─── Types & Helpers ─────────────────────────────────────────────────────────

type WorkerMessage = CohereTranscribeV2AsrInitMessage | AsrStopMessage | AsrDisposeMessage;

function post(msg: StreamingAsrWorkerOutMessage) {
  self.postMessage(msg);
}

const MAX_NEW_TOKENS = 448;

/**
 * Least time between two partials of one segment. A partial decodes every token generated so far, so posting one per
 * token costs a full detokenization per step (quadratic in the chunk's length) and floods the main thread; a few a
 * second is all a reader can follow.
 */
const PARTIAL_INTERVAL_MS = 150;

// No engine limit: CohereAsrFeatureExtractor.split_audio() splits long segments at their
// quietest energy point, matching cohere-transcribe-webgpu.worker.ts. So the detector has
// no asrLimit for these models in modelManifest.ts either.

// ─── Cohere Transcribe 2 Model State ────────────────────────────────────────

interface LoadedModel {
  cfg: CohereAsrV2Config;
  featureExtractor: CohereAsrFeatureExtractor;
  tokenizer: PreTrainedTokenizer;
  encoder: InferenceSession;
  decoder: InferenceSession;
  promptIds: number[];
  kvDtype: CohereV2KvDtype;
  language: string | undefined;
  hopLength: number;
  featureSize: number;
}

let model: LoadedModel | null = null;
let filterHallucinations = true;
/** The detector's segments, decoded one at a time in arrival order; exists once the model is ready. */
let inbox: SegmentInbox | null = null;

async function hasWebGPU(): Promise<boolean> {
  return !!(await acquireWebGpuAdapter(ortEnv));
}

// ─── Speech Segment Processing ──────────────────────────────────────────────

/**
 * Decode one speech segment the detector cut. Called by the inbox, one segment at a time, so decodes
 * never overlap on the shared sessions and KV buffers. `tag` is null for the warm-up, which posts
 * nothing and rethrows failures so `handleInit` releases sessions and rejects `init()`. Normal
 * segments report their own errors.
 */
async function transcribeSegment(
  audio: Float32Array,
  startSample: number,
  tag: DecodeTag | null,
  warmup = false,
): Promise<void> {
  const m = model;
  if (!m) return;

  const durationMs = Math.round((audio.length / VAD_SAMPLE_RATE) * 1000);
  const startTime = performance.now();

  try {
    const audioChunks = m.featureExtractor.split_audio(audio);
    const chunkTexts: string[] = [];
    let lastPartialAt = 0;

    for (const chunk of audioChunks) {
      if (chunk.length < m.hopLength) continue;

      const { input_features, attention_mask } = await m.featureExtractor(chunk);
      const validFrames = Number(attention_mask.sum().item());
      if (validFrames <= 0) continue;

      const rawData = input_features.data as Float32Array;
      const melSlice = rawData.slice(0, validFrames * m.featureSize);
      const inputFeaturesTensor = new Tensor('float32', melSlice, [1, validFrames, m.featureSize]);

      const encOut = await m.encoder.run({ input_features: inputFeaturesTensor });
      const lastHiddenState = encOut.last_hidden_state as unknown as RunnableTensor;
      // Release unused timing head outputs immediately so GPU/host memory never accumulates.
      for (const [key, tensor] of Object.entries(encOut)) {
        if (key !== 'last_hidden_state') (tensor as unknown as RunnableTensor).dispose?.();
      }

      try {
        const prefixText = chunkTexts.length > 0 ? joinChunks(chunkTexts, m.language) : '';
        const gen = await cohereV2GreedyDecode(
          {
            decoder: m.decoder as unknown as RunnableSession,
            makeTensor: (type, data, dims) => new Tensor(type as never, data as never, dims) as unknown as RunnableTensor,
          },
          lastHiddenState,
          m.promptIds,
          m.cfg.decoder_config,
          m.kvDtype,
          warmup ? 4 : MAX_NEW_TOKENS,
          warmup
            ? undefined
            : (generatedIds) => {
                const now = performance.now();
                if (now - lastPartialAt < PARTIAL_INTERVAL_MS) return;
                lastPartialAt = now;
                const partialChunk = stripTrailingIncompleteChars(m.tokenizer.decode(generatedIds as number[], { skip_special_tokens: true }).trim());
                const partial = prefixText ? joinChunks([prefixText, partialChunk], m.language) : partialChunk;
                if (shouldKeepAsrPartial(partial, filterHallucinations)) {
                  post({ type: 'partial', text: partial, press: tag?.press, epoch: tag?.epoch });
                }
              },
        );
        const decoded = m.tokenizer.decode(gen.ids, { skip_special_tokens: true }).trim();
        if (decoded) chunkTexts.push(decoded);
      } finally {
        lastHiddenState.dispose?.();
      }
    }

    const text = joinChunks(chunkTexts, m.language);
    const recognitionTimeMs = Math.round(performance.now() - startTime);

    if (!warmup && shouldKeepAsrText(text, filterHallucinations)) {
      post({
        type: 'result',
        text,
        startSample,
        durationMs,
        recognitionTimeMs,
        ...tag,
      });
    }
  } catch (err) {
    if (warmup) {
      throw err;
    }
    post({ type: 'error', error: `Cohere Transcribe 2 inference failed: ${(err as Error)?.message || err}` });
  }
}

/** A decode threw outside its own reporting (the inbox calls this; the segment was already acknowledged). */
function reportDecodeError(err: unknown): void {
  post({ type: 'error', error: `Cohere Transcribe 2 inference failed: ${(err as Error)?.message || err}` });
}

// ─── Message Handlers ───────────────────────────────────────────────────────

async function handleInit(msg: CohereTranscribeV2AsrInitMessage): Promise<void> {
  // Sessions created so far: an init that fails after the encoder loaded (the decoder's create, the warm-up) releases
  // them, or the encoder's GPU memory stays held until the worker is terminated.
  let encoder: InferenceSession | null = null;
  let decoder: InferenceSession | null = null;
  try {
    const startTime = performance.now();

    // wasmPaths must be set before the model's first session.
    if (msg.ortWasmBaseUrl && ortEnv?.wasm) {
      ortEnv.wasm.wasmPaths = msg.ortWasmBaseUrl;
    }

    const webgpuAvailable = await hasWebGPU();
    if (!webgpuAvailable) {
      post({ type: 'error', error: 'WebGPU is not available. Cohere Transcribe 2 requires WebGPU.' });
      return;
    }

    const fileUrl = (name: string) => {
      const url = msg.fileUrls[name];
      if (!url) throw new Error(`Cohere Transcribe 2: model file "${name}" is missing from the download`);
      return url;
    };
    const readJson = async <T>(name: string): Promise<T> => JSON.parse(await (await fetch(fileUrl(name))).text()) as T;

    post({ type: 'status', message: 'Reading Cohere Transcribe 2 configuration...' });
    const [cfg, preCfg, procCfg, tokJson, tokCfg] = await Promise.all([
      readJson<CohereAsrV2Config>('config.json'),
      readJson<Record<string, unknown>>('preprocessor_config.json'),
      readJson<CohereAsrV2ProcessorConfig>('processor_config.json'),
      readJson<Record<string, unknown>>('tokenizer.json'),
      readJson<Record<string, unknown>>('tokenizer_config.json'),
    ]);

    const variant = typeof msg.dtype === 'string' && (msg.dtype === 'q4f16' || msg.dtype === 'q4') ? msg.dtype : 'q4';
    await bindCheckedWebGpuAdapter(ortEnv, variant, 'Cohere Transcribe 2');

    const featureExtractor = new CohereAsrFeatureExtractor(preCfg as never);
    const tokenizer = new PreTrainedTokenizer(tokJson as never, tokCfg as never);
    const transcriptMode: CohereV2TranscriptMode = msg.transcriptMode ?? 'clean';
    const promptTokens = resolvePromptTokens(procCfg, msg.language, transcriptMode);
    const promptIds = tokenizer.convert_tokens_to_ids(promptTokens);
    const kvDtype: CohereV2KvDtype =
      cfg['transformers.js_config']?.kv_cache_dtype?.[variant] === 'float16' || variant === 'q4f16'
        ? 'float16'
        : 'float32';

    const encoderRel = `onnx/encoder_model_${variant}.onnx`;
    const decoderRel = `onnx/decoder_model_merged_${variant}.onnx`;
    const extMap = cfg['transformers.js_config']?.use_external_data_format ?? {};
    const encShards = extMap[`encoder_model_${variant}.onnx`] ?? 1;
    const decShards = extMap[`decoder_model_merged_${variant}.onnx`] ?? 1;

    post({ type: 'status', message: `Loading Cohere Transcribe 2 model (WebGPU, ${variant})...` });
    encoder = await InferenceSession.create(fileUrl(encoderRel), {
      executionProviders: ['webgpu'],
      graphOptimizationLevel: 'all',
      externalData: buildExternalDataEntries(msg.fileUrls, encoderRel, encShards),
      preferredOutputLocation: { last_hidden_state: 'gpu-buffer' },
    });
    decoder = await InferenceSession.create(fileUrl(decoderRel), {
      executionProviders: ['webgpu'],
      graphOptimizationLevel: 'all',
      externalData: buildExternalDataEntries(msg.fileUrls, decoderRel, decShards),
      preferredOutputLocation: decoderPreferredOutputLocation(cfg.decoder_config.num_hidden_layers),
    });

    model = {
      cfg,
      featureExtractor,
      tokenizer,
      encoder,
      decoder,
      promptIds,
      kvDtype,
      language: msg.language,
      hopLength: procCfg.feature_extractor?.hop_length ?? 160,
      featureSize: procCfg.feature_extractor?.feature_size ?? 128,
    };

    filterHallucinations = msg.filterHallucinations !== false;

    // WebGPU warmup: compile shaders on 1 s of silence before listening to the detector.
    post({ type: 'status', message: 'Warming up WebGPU shaders...' });
    await transcribeSegment(new Float32Array(VAD_SAMPLE_RATE), 0, null, true);

    // Listen to the detector only now the model is ready: nothing it sends is lost, and
    // nothing is decoded before there is a model to decode on.
    inbox = new SegmentInbox(msg.segmentPort, transcribeSegment, post, reportDecodeError, { filterSilence: filterHallucinations });

    const loadTimeMs = Math.round(performance.now() - startTime);
    post({ type: 'ready', loadTimeMs });
  } catch (err) {
    model = null;
    filterHallucinations = true;
    await Promise.all([encoder?.release(), decoder?.release()]).catch(() => undefined);
    post({ type: 'error', error: (err as Error)?.message || String(err) });
  }
}

async function handleDispose(): Promise<void> {
  // Stop listening and wait for the decode in flight; what still waits is dropped. Nothing can
  // then run against the sessions released below or dispose their GPU buffers afterwards.
  await inbox?.close();
  inbox = null;

  const loaded = model;
  model = null;
  filterHallucinations = true;

  if (loaded) {
    await Promise.all([loaded.encoder.release(), loaded.decoder.release()]).catch(() => undefined);
  }

  post({ type: 'disposed' });
}

// ─── Message Router ─────────────────────────────────────────────────────────

self.onmessage = async (event: MessageEvent<WorkerMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      await handleInit(msg);
      break;
    case 'stop':
      inbox?.stop(msg.epoch);
      break;
    case 'dispose':
      await handleDispose();
      break;
  }
};
