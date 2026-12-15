import { describe, expect, it, vi } from 'vitest';
import {
  buildExternalDataEntries,
  cohereV2GreedyDecode,
  decoderPreferredOutputLocation,
  detectTokenRepetition,
  joinChunks,
  resolvePromptTokens,
  usesNoSpaces,
  type CohereAsrV2DecoderConfig,
  type CohereAsrV2ProcessorConfig,
  type CohereV2DecodeDeps,
} from './cohere-asr-v2-decode';
import { f32ToF16, type RunnableTensor } from './qwen3-asr-decode';

const PROCESSOR_CFG: CohereAsrV2ProcessorConfig = {
  prompt_template: [
    '▁',
    '<|startofcontext|>',
    '<|startoftranscript|>',
    '<|pnc|>',
    '<|{transcript_mode}|>',
    '<|{language}|>',
  ],
  prompt_slots: {
    language: {
      values: ['ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi', 'zh'],
      default: null,
      auto: 'unklang',
    },
    transcript_mode: {
      values: ['verbatim', 'clean'],
      default: 'verbatim',
    },
  },
};

const DEC_CFG: CohereAsrV2DecoderConfig = {
  vocab_size: 10,
  num_hidden_layers: 2,
  num_attention_heads: 4,
  num_key_value_heads: 2,
  head_dim: 4,
  eos_token_id: 3,
};

function makeTensor(
  type: string,
  data: Float32Array | Uint16Array | BigInt64Array,
  dims: number[],
): RunnableTensor & { dispose: ReturnType<typeof vi.fn<() => void>> } {
  return { type, data, dims, dispose: vi.fn<() => void>() };
}

function makeDecodeFixture(sequence: number[], kvDtype: 'float16' | 'float32' = 'float32') {
  let step = 0;
  const createdEncOutputs: Array<ReturnType<typeof makeTensor>> = [];
  const createdDecOutputs: Array<ReturnType<typeof makeTensor>> = [];

  const decoderRun = vi.fn(async (feeds: Record<string, RunnableTensor>) => {
    const seqLen = feeds.input_ids.dims[1];
    const token = sequence[step] ?? DEC_CFG.eos_token_id;
    step++;

    const logitsF32 = new Float32Array(seqLen * DEC_CFG.vocab_size);
    logitsF32[(seqLen - 1) * DEC_CFG.vocab_size + token] = 10;
    const logitsData = kvDtype === 'float16' ? f32ToF16(logitsF32) : logitsF32;

    const out: Record<string, RunnableTensor> = {
      logits: makeTensor(kvDtype, logitsData, [1, seqLen, DEC_CFG.vocab_size]),
    };
    const empty = kvDtype === 'float16' ? new Uint16Array(0) : new Float32Array(0);
    for (let i = 0; i < DEC_CFG.num_hidden_layers; i++) {
      for (const kind of ['key', 'value'] as const) {
        const d = makeTensor(kvDtype, empty, [1, DEC_CFG.num_key_value_heads, step, DEC_CFG.head_dim]);
        const e = makeTensor(kvDtype, empty, [1, DEC_CFG.num_attention_heads, 5, DEC_CFG.head_dim]);
        createdDecOutputs.push(d);
        createdEncOutputs.push(e);
        out[`present.${i}.decoder.${kind}`] = d;
        out[`present.${i}.encoder.${kind}`] = e;
      }
    }
    return out;
  });

  const deps: CohereV2DecodeDeps = {
    decoder: { run: decoderRun, inputTypes: {} },
    makeTensor,
  };
  return { deps, decoderRun, createdEncOutputs, createdDecOutputs };
}

describe('Cohere Transcribe 2 prompt & chunk helpers', () => {
  it('resolves prompt tokens with BCP-47 normalization, clean default, and auto-detect fallback', () => {
    expect(resolvePromptTokens(PROCESSOR_CFG, 'vi-VN')).toEqual([
      '▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>', '<|clean|>', '<|vi|>',
    ]);
    expect(resolvePromptTokens(PROCESSOR_CFG, 'ja_JP', 'verbatim')).toEqual([
      '▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>', '<|verbatim|>', '<|ja|>',
    ]);
    expect(resolvePromptTokens(PROCESSOR_CFG, null)).toEqual([
      '▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>', '<|clean|>', '<|unklang|>',
    ]);
    expect(resolvePromptTokens(PROCESSOR_CFG, 'auto')).toEqual([
      '▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>', '<|clean|>', '<|unklang|>',
    ]);
  });

  it('joins chunks without spaces for ja/zh and with spaces for space-delimited languages', () => {
    expect(usesNoSpaces('こんにちは世界', null)).toBe(true);
    expect(usesNoSpaces('hello world', null)).toBe(false);
    expect(joinChunks(['今日は', 'いい天気です'], 'ja')).toBe('今日はいい天気です');
    expect(joinChunks(['Xin chào', 'mọi người'], 'vi')).toBe('Xin chào mọi người');
  });

  it('builds single-shard and multi-shard externalData entries and preferred GPU cache locations', () => {
    const urls = {
      'onnx/encoder_model_q4f16.onnx_data': 'blob:shard0',
      'onnx/encoder_model_q4f16.onnx_data_1': 'blob:shard1',
    };
    expect(buildExternalDataEntries(urls, 'onnx/encoder_model_q4f16.onnx', 2)).toEqual([
      { path: 'encoder_model_q4f16.onnx_data', data: 'blob:shard0' },
      { path: 'encoder_model_q4f16.onnx_data_1', data: 'blob:shard1' },
    ]);
    expect(() => buildExternalDataEntries({}, 'onnx/encoder_model_q4f16.onnx', 1)).toThrow(/missing/);
    expect(Object.keys(decoderPreferredOutputLocation(2))).toHaveLength(8);
  });
});

describe('cohereV2GreedyDecode', () => {
  it('prefills prompt, decodes until EOS, emits partial callbacks, reuses encoder KV, and disposes all caches', async () => {
    const { deps, decoderRun, createdEncOutputs, createdDecOutputs } = makeDecodeFixture([5, 7, 9, DEC_CFG.eos_token_id], 'float16');
    const encHidden = makeTensor('float16', new Uint16Array(8), [1, 2, 4]);
    const partials: number[][] = [];

    const result = await cohereV2GreedyDecode(deps, encHidden, [1, 2, 4, 5, 6, 8], DEC_CFG, 'float16', 32, (ids) => {
      partials.push([...ids]);
    });

    expect(result.ids).toEqual([5, 7, 9]);
    expect(result.steps).toBe(3);
    expect(partials).toEqual([[5], [5, 7], [5, 7, 9]]);
    expect(decoderRun).toHaveBeenCalledTimes(4);

    // Every encoder output tensor created across all 4 steps is disposed (step 0 in finally, steps 1..3 immediately).
    for (const t of createdEncOutputs) expect(t.dispose).toHaveBeenCalledTimes(1);
    // Every decoder output tensor is disposed (previous steps on swap, final step in finally).
    for (const t of createdDecOutputs) expect(t.dispose).toHaveBeenCalledTimes(1);
  });

  it('aborts degenerate repetition loops early and keeps a single copy', async () => {
    const loop = [1, ...Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 4 : 6))];
    const { deps, decoderRun } = makeDecodeFixture(loop, 'float32');
    const encHidden = makeTensor('float32', new Float32Array(8), [1, 2, 4]);

    const result = await cohereV2GreedyDecode(deps, encHidden, [0, 1, 2], DEC_CFG, 'float32', 64);

    expect(result.ids).toEqual([1, 4, 6]);
    expect(decoderRun.mock.calls.length).toBeLessThan(15);
  });

  it('never cuts a digit-split number as a one-token loop', () => {
    // "100000000" decodes as "1" and eight "0" tokens; neither the one-token rule nor "00" x 5 may cut it.
    expect(detectTokenRepetition([1, ...Array<number>(15).fill(0)])).toBeNull();
    expect(detectTokenRepetition([1, ...Array<number>(16).fill(0)])).toBe(2);
  });
});
