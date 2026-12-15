import { describe, expect, it, vi } from 'vitest';
import {
  buildExternalDataEntries,
  cohereV2GreedyDecode,
  decoderPreferredOutputLocation,
  detectTokenRepetition,
  hasPendingRepetition,
  joinChunks,
  resolvePromptTokens,
  stripTrailingIncompleteChars,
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

  it('strips trailing replacement characters from partials at multi-byte token boundaries', () => {
    expect(stripTrailingIncompleteChars('今日は雨が降りそうなので、\uFFFD')).toBe('今日は雨が降りそうなので、');
    expect(stripTrailingIncompleteChars('abc\uFFFD\uFFFD')).toBe('abc');
    expect(stripTrailingIncompleteChars('abc \uFFFD')).toBe('abc');
    expect(stripTrailingIncompleteChars('\uFFFD')).toBe('');
    // Interior replacement characters and complete text are untouched.
    expect(stripTrailingIncompleteChars('a\uFFFDb')).toBe('a\uFFFDb');
    expect(stripTrailingIncompleteChars('今日はいい天気です')).toBe('今日はいい天気です');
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

  it('streams normal non-repeating speech token-by-token, including short benign repeats like "00"', async () => {
    // Includes a doubled token [0, 0] ("00") and a 2-token pair repeated twice [4, 6, 4, 6] ("no, no,").
    const tokens = [1, 0, 0, 5, 4, 6, 4, 6, 7, 8, 9];
    const { deps } = makeDecodeFixture([...tokens, DEC_CFG.eos_token_id], 'float32');
    const encHidden = makeTensor('float32', new Float32Array(8), [1, 2, 4]);
    const partials: number[][] = [];

    const result = await cohereV2GreedyDecode(deps, encHidden, [0, 1, 2], DEC_CFG, 'float32', 64, (ids) => {
      partials.push([...ids]);
    });

    expect(result.ids).toEqual(tokens);
    expect(partials).toEqual(tokens.map((_, i) => tokens.slice(0, i + 1)));
  });

  it('holds back repeating partials on a looping sentence ("Hello world. " x 5) and returns a single clean copy', async () => {
    // Token map: 4="Hello", 5=" world", 6=".", 7=" "
    const vocab: Record<number, string> = { 4: 'Hello', 5: ' world', 6: '.', 7: ' ' };
    const decodeText = (ids: readonly number[]) => ids.map((id) => vocab[id] ?? '').join('');
    const sentence = [4, 5, 6, 7];
    const loop = Array.from({ length: 5 }, () => sentence).flat();

    const { deps } = makeDecodeFixture([...loop, DEC_CFG.eos_token_id], 'float32');
    const encHidden = makeTensor('float32', new Float32Array(8), [1, 2, 4]);
    const partialTexts: string[] = [];

    const result = await cohereV2GreedyDecode(deps, encHidden, [0, 1, 2], DEC_CFG, 'float32', 64, (ids) => {
      partialTexts.push(decodeText(ids));
    });

    expect(result.ids).toEqual(sentence);
    expect(decodeText(result.ids)).toBe('Hello world. ');
    expect(partialTexts.length).toBeGreaterThan(0);
    // No partial may ever contain a second copy of "Hello world." that SentenceCut could seal twice.
    for (const text of partialTexts) {
      const occurrences = text.match(/Hello world\./g)?.length ?? 0;
      expect(occurrences).toBeLessThanOrEqual(1);
    }
  });

  it('holds back repeating partials on a looping multi-sentence block and resumes if non-repeating tokens follow', async () => {
    // 2-sentence period-6 loop: 4="Hello", 5=" world", 6=". ", 7="How", 8=" are", 9=" you. "
    const vocab: Record<number, string> = { 4: 'Hello', 5: ' world', 6: '. ', 7: 'How', 8: ' are', 9: ' you. ' };
    const decodeText = (ids: readonly number[]) => ids.map((id) => vocab[id] ?? '').join('');
    const block = [4, 5, 6, 7, 8, 9];
    const loop = Array.from({ length: 4 }, () => block).flat();

    const { deps: loopDeps } = makeDecodeFixture([...loop, DEC_CFG.eos_token_id], 'float32');
    const encHidden = makeTensor('float32', new Float32Array(8), [1, 2, 4]);
    const loopPartials: string[] = [];

    const loopResult = await cohereV2GreedyDecode(loopDeps, encHidden, [0, 1, 2], DEC_CFG, 'float32', 64, (ids) => {
      loopPartials.push(decodeText(ids));
    });

    expect(loopResult.ids).toEqual(block);
    for (const text of loopPartials) {
      expect(text.match(/Hello world\./g)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(text.match(/How are you\./g)?.length ?? 0).toBeLessThanOrEqual(1);
    }

    // Transient 3-token repeat that then diverges resumes partial streaming on the next new token.
    const transient = [4, 5, 6, 7, 4, 5, 6, 8, 9];
    const { deps: resumeDeps } = makeDecodeFixture([...transient, DEC_CFG.eos_token_id], 'float32');
    const resumePartials: number[][] = [];

    const resumeResult = await cohereV2GreedyDecode(resumeDeps, encHidden, [0, 1, 2], DEC_CFG, 'float32', 64, (ids) => {
      resumePartials.push([...ids]);
    });

    expect(resumeResult.ids).toEqual(transient);
    // Step 7 ([4,5,6,7,4,5,6]) is held back; step 8 ([...,8]) and step 9 ([...,9]) resume normally.
    expect(resumePartials).not.toContainEqual(transient.slice(0, 7));
    expect(resumePartials[resumePartials.length - 2]).toEqual(transient.slice(0, 8));
    expect(resumePartials[resumePartials.length - 1]).toEqual(transient);
  });

  it('evaluates hasPendingRepetition thresholds cleanly', () => {
    expect(hasPendingRepetition([0, 0])).toBe(false);
    expect(hasPendingRepetition([0, 0, 0])).toBe(true);
    expect(hasPendingRepetition([4, 6, 4, 6])).toBe(false);
    expect(hasPendingRepetition([4, 6, 4, 6, 4])).toBe(true);
    expect(hasPendingRepetition([4, 5, 6, 4, 5])).toBe(false);
    expect(hasPendingRepetition([4, 5, 6, 4, 5, 6])).toBe(true);
    // Respects startIndex so prefix tokens before startIndex are ignored.
    expect(hasPendingRepetition([4, 5, 6, 4, 5, 6], 1)).toBe(false);
  });
});
