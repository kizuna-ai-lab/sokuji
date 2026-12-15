// Pure decode, prompt, chunking, and external-data helpers for Cohere Transcribe 2 / 2 Nano (cohere_asr_v2).
// Kept free of WebGPU / onnxruntime-web imports so unit tests drive every branch with lightweight fakes.

import { argmax, logitsAsF32, type RunnableSession, type RunnableTensor } from './qwen3-asr-decode';

export interface CohereAsrV2DecoderConfig {
  vocab_size: number;
  num_hidden_layers: number;
  num_attention_heads: number;
  num_key_value_heads: number;
  head_dim: number;
  eos_token_id: number;
}

export interface CohereAsrV2Config {
  model_type: string;
  eos_token_id?: number;
  decoder_config: CohereAsrV2DecoderConfig;
  'transformers.js_config'?: {
    use_external_data_format?: Record<string, number>;
    kv_cache_dtype?: Record<string, string>;
  };
}

export interface CohereAsrV2PromptSlot {
  values: string[];
  default: string | null;
  auto?: string;
}

export interface CohereAsrV2ProcessorConfig {
  prompt_template: string[];
  prompt_slots: Record<string, CohereAsrV2PromptSlot>;
  feature_extractor?: {
    hop_length?: number;
    feature_size?: number;
  };
}

export type CohereV2TranscriptMode = 'clean' | 'verbatim';
export type CohereV2KvDtype = 'float16' | 'float32';

export interface CohereV2DecodeDeps {
  decoder: RunnableSession;
  makeTensor: (
    type: string,
    data: Float32Array | Uint16Array | BigInt64Array,
    dims: number[],
  ) => RunnableTensor;
}

export interface CohereV2DecodeResult {
  /** Generated token IDs (excluding the prompt prefix and trailing EOS). */
  ids: number[];
  steps: number;
  prefillMs: number;
  decodeMs: number;
}

/** Longest token n-gram period inspected for degenerate ASR decoder repetition loops. */
const MAX_REPEAT_PERIOD = 12;

/** Minimum trailing suffix length matching an earlier window before partial callbacks are held back. */
const PENDING_REPEAT_MATCH_LEN = 3;

/**
 * Repeats a single token must reach before it counts as a loop. Tokenizers that split numbers into single digits
 * (Qwen's does) emit legitimate runs of the same token: "100000000" is one "1" and eight "0" tokens. Sixteen identical
 * tokens is past any number a meeting says, and a real one-token loop costs only a few extra decode steps to reach it.
 */
const MIN_SINGLE_TOKEN_REPEATS = 16;

/** True when every token of `ids[start, start + period)` is the same: a single-token run, not a phrase. */
function isUniformUnit(ids: readonly number[], start: number, period: number): boolean {
  for (let i = 1; i < period; i++) if (ids[start + i] !== ids[start]) return false;
  return true;
}

/**
 * Detects a consecutive repeating token n-gram at the tail of `ids` (starting at `startIndex`
 * so any fixed prefix tokens can be excluded). Returns the truncated length keeping a single
 * copy of the repeated pattern, or `null` when no loop is present. A multi-token unit made of one
 * repeated token is left to the single-token rule, so a long digit run never passes as "00" × 5.
 */
export function detectTokenRepetition(ids: readonly number[], startIndex = 0): number | null {
  const len = ids.length - startIndex;
  for (let period = 1; period <= MAX_REPEAT_PERIOD; period++) {
    const minRepeats = period === 1 ? MIN_SINGLE_TOKEN_REPEATS : period <= 4 ? 5 : 4;
    if (len < period * minRepeats) continue;
    const tailStart = ids.length - period;
    if (period > 1 && isUniformUnit(ids, tailStart, period)) continue;
    let repeated = true;
    for (let r = 1; r < minRepeats; r++) {
      const base = tailStart - r * period;
      for (let i = 0; i < period; i++) {
        if (ids[base + i] !== ids[tailStart + i]) {
          repeated = false;
          break;
        }
      }
      if (!repeated) break;
    }
    if (repeated) return ids.length - period * (minRepeats - 1);
  }
  return null;
}

/**
 * Returns true while the tail of `ids` (from `startIndex`) looks like the start of a repeating loop:
 * - 3+ consecutive copies of a single token (`period === 1`, so a 2-token repeat like `"00"` still streams), or
 * - a 3-token suffix matching the tokens `period` steps earlier for any `period` in `2..MAX_REPEAT_PERIOD`
 *   (catches 2-copy repeats for `period >= 3`, 2.5+-copy repeats for `period === 2`, and partial prefixes of
 *   longer repeating sentences before a duplicate sentence boundary can be streamed).
 *
 * Used to hold back `onToken` partials until either a non-repeating token breaks the pattern (resuming normal
 * streaming) or `detectTokenRepetition` aborts and truncates the loop cleanly.
 */
export function hasPendingRepetition(ids: readonly number[], startIndex = 0): boolean {
  const len = ids.length - startIndex;
  if (len < PENDING_REPEAT_MATCH_LEN) return false;

  // period === 1: 3+ consecutive identical tokens (leaves 2-token runs like "00" streaming).
  const last = ids[ids.length - 1];
  if (ids[ids.length - 2] === last && ids[ids.length - 3] === last) {
    return true;
  }

  // period 2..MAX_REPEAT_PERIOD: trailing 3-token suffix matches the 3 tokens `period` steps earlier.
  const suffixStart = ids.length - PENDING_REPEAT_MATCH_LEN;
  for (let period = 2; period <= MAX_REPEAT_PERIOD; period++) {
    if (len < period + PENDING_REPEAT_MATCH_LEN) break;
    const prevStart = suffixStart - period;
    if (
      ids[prevStart] === ids[suffixStart] &&
      ids[prevStart + 1] === ids[suffixStart + 1] &&
      ids[prevStart + 2] === ids[suffixStart + 2]
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves `processor_config.json`'s `prompt_template` and `prompt_slots` into the exact 6 special-token strings
 * fed to the Cohere Transcribe 2 decoder. Normalizes BCP-47 tags (`ja-JP` → `ja`, `vi-VN` → `vi`), and falls back
 * to the slot's auto-detect token (`unklang`) when `language` is unset, `'auto'`, or unsupported.
 */
export function resolvePromptTokens(
  processorCfg: CohereAsrV2ProcessorConfig,
  language?: string | null,
  transcriptMode: CohereV2TranscriptMode = 'clean',
): string[] {
  const baseLang = language && language !== 'auto' ? language.toLowerCase().split(/[-_]/)[0] : null;
  const langSlot = processorCfg.prompt_slots.language;
  const resolvedLang = baseLang && langSlot?.values.includes(baseLang) ? baseLang : null;
  const values: Record<string, string | null> = {
    language: resolvedLang,
    transcript_mode: transcriptMode,
  };
  return processorCfg.prompt_template.map((tpl) =>
    tpl.replace(/\{(\w+)\}/g, (_, name: string) => {
      const slot = processorCfg.prompt_slots[name];
      if (!slot) throw new Error(`Cohere Transcribe 2: unknown prompt slot "${name}"`);
      const value = values[name] ?? slot.default;
      if (value == null && slot.auto) return slot.auto;
      if (value == null || !slot.values.includes(value)) {
        throw new Error(`Cohere Transcribe 2: unsupported ${name} "${String(value)}"`);
      }
      return value;
    }),
  );
}

/** Whether chunks in this language/text should be joined without inserting ASCII spaces (CJK). */
export function usesNoSpaces(text: string, language?: string | null): boolean {
  const base = language && language !== 'auto' ? language.toLowerCase().split(/[-_]/)[0] : null;
  if (base) return base === 'ja' || base === 'zh';
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const cjk = letters.filter((c) =>
    /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]/u.test(c),
  );
  return 2 * cjk.length > letters.length;
}

/** Joins energy-split chunk transcripts cleanly using language-appropriate spacing. */
export function joinChunks(texts: readonly string[], language?: string | null): string {
  const separator = usesNoSpaces(texts.join(''), language) ? '' : ' ';
  return texts.map((t) => t.trim()).filter(Boolean).join(separator);
}

/**
 * Removes trailing U+FFFD replacement characters from a streaming partial, then trailing whitespace.
 * Detokenizing a token prefix that ends inside a multi-byte UTF-8 character leaves U+FFFD at the end until
 * the next token completes it; interior replacement characters are preserved.
 */
export function stripTrailingIncompleteChars(text: string): string {
  return text.replace(/[\uFFFD\s]+$/u, '');
}

/**
 * Builds the `onnxruntime-web` `externalData` list for an ONNX graph with `shardCount` external data files
 * (e.g. `onnx/encoder_model_q4f16.onnx` with 2 shards → `encoder_model_q4f16.onnx_data` and `..._data_1`).
 */
export function buildExternalDataEntries(
  fileUrls: Record<string, string>,
  onnxRelPath: string,
  shardCount: number,
): Array<{ path: string; data: string }> {
  const entries: Array<{ path: string; data: string }> = [];
  const baseName = onnxRelPath.split('/').pop() ?? onnxRelPath;
  for (let i = 0; i < shardCount; i++) {
    const suffix = i === 0 ? '_data' : `_data_${i}`;
    const relKey = `${onnxRelPath}${suffix}`;
    const url = fileUrls[relKey];
    if (!url) throw new Error(`Cohere Transcribe 2: model file "${relKey}" is missing from the download`);
    entries.push({ path: `${baseName}${suffix}`, data: url });
  }
  return entries;
}

/**
 * Resolves the preferred GPU output locations for every `present.{i}.{decoder,encoder}.{key,value}` tensor
 * while keeping `logits` on CPU for fast synchronous argmax without extra GPU readback roundtrips.
 */
export function decoderPreferredOutputLocation(numLayers: number): Record<string, 'gpu-buffer'> {
  const loc: Record<string, 'gpu-buffer'> = {};
  for (let i = 0; i < numLayers; i++) {
    loc[`present.${i}.decoder.key`] = 'gpu-buffer';
    loc[`present.${i}.decoder.value`] = 'gpu-buffer';
    loc[`present.${i}.encoder.key`] = 'gpu-buffer';
    loc[`present.${i}.encoder.value`] = 'gpu-buffer';
  }
  return loc;
}

function emptyKvTensor(deps: CohereV2DecodeDeps, dtype: CohereV2KvDtype, heads: number, headDim: number): RunnableTensor {
  const data = dtype === 'float16' ? new Uint16Array(0) : new Float32Array(0);
  return deps.makeTensor(dtype, data, [1, heads, 0, headDim]);
}

function disposeTensorMap(map: Record<string, RunnableTensor>): void {
  for (const t of Object.values(map)) t.dispose?.();
}

/**
 * Greedy encoder-decoder loop for Cohere Transcribe 2 (`cohere_asr_v2`).
 * - Step 0 prefills `promptIds` and materializes both decoder self-attention KV and encoder cross-attention KV.
 * - Steps 1..N reuse the constant encoder KV tensors from step 0 (disposing any duplicate encoder tensors returned
 *   by the decoder) and roll the decoder KV tensors forward, disposing superseded buffers immediately.
 * - Aborts early on EOS or degenerate token repetition (`detectTokenRepetition`).
 */
export async function cohereV2GreedyDecode(
  deps: CohereV2DecodeDeps,
  encoderHiddenStates: RunnableTensor,
  promptIds: readonly number[],
  cfg: CohereAsrV2DecoderConfig,
  kvDtype: CohereV2KvDtype,
  maxNewTokens: number,
  onToken?: (generatedIds: readonly number[]) => void,
): Promise<CohereV2DecodeResult> {
  const numLayers = cfg.num_hidden_layers;
  const eosId = cfg.eos_token_id;
  const vocabSize = cfg.vocab_size;

  const decoderKv: Record<string, RunnableTensor> = {};
  const encoderKv: Record<string, RunnableTensor> = {};
  for (let i = 0; i < numLayers; i++) {
    decoderKv[`past_key_values.${i}.decoder.key`] = emptyKvTensor(deps, kvDtype, cfg.num_key_value_heads, cfg.head_dim);
    decoderKv[`past_key_values.${i}.decoder.value`] = emptyKvTensor(deps, kvDtype, cfg.num_key_value_heads, cfg.head_dim);
    encoderKv[`past_key_values.${i}.encoder.key`] = emptyKvTensor(deps, kvDtype, cfg.num_attention_heads, cfg.head_dim);
    encoderKv[`past_key_values.${i}.encoder.value`] = emptyKvTensor(deps, kvDtype, cfg.num_attention_heads, cfg.head_dim);
  }

  const ids: number[] = [];
  let steps = 0;
  let prefillMs = 0;
  let decodeMs = 0;

  try {
    // Step 0: prefill prompt tokens.
    const t0 = performance.now();
    const prefillFeeds: Record<string, RunnableTensor> = {
      input_ids: deps.makeTensor('int64', BigInt64Array.from(promptIds, BigInt), [1, promptIds.length]),
      encoder_hidden_states: encoderHiddenStates,
      ...decoderKv,
      ...encoderKv,
    };
    const prefillOut = await deps.decoder.run(prefillFeeds);
    prefillMs = performance.now() - t0;

    // Dispose initial empty placeholders and capture populated step-0 caches.
    disposeTensorMap(decoderKv);
    disposeTensorMap(encoderKv);
    for (let i = 0; i < numLayers; i++) {
      decoderKv[`past_key_values.${i}.decoder.key`] = prefillOut[`present.${i}.decoder.key`];
      decoderKv[`past_key_values.${i}.decoder.value`] = prefillOut[`present.${i}.decoder.value`];
      encoderKv[`past_key_values.${i}.encoder.key`] = prefillOut[`present.${i}.encoder.key`];
      encoderKv[`past_key_values.${i}.encoder.value`] = prefillOut[`present.${i}.encoder.value`];
    }

    const prefillLogits = prefillOut.logits;
    const prefillSeqLen = prefillLogits.dims[1] ?? promptIds.length;
    const prefillVocab = prefillLogits.dims[2] ?? vocabSize;
    const prefillF32 = logitsAsF32(prefillLogits);
    let next = argmax(prefillF32.subarray((prefillSeqLen - 1) * prefillVocab, prefillSeqLen * prefillVocab));
    prefillLogits.dispose?.();

    const tDec = performance.now();
    while (next !== eosId && ids.length < maxNewTokens) {
      ids.push(next);

      const cutLen = detectTokenRepetition(ids, 0);
      if (cutLen !== null) {
        ids.length = cutLen;
        break;
      }
      if (onToken && !hasPendingRepetition(ids, 0)) {
        onToken(ids);
      }
      if (ids.length >= maxNewTokens) break;

      const stepFeeds: Record<string, RunnableTensor> = {
        input_ids: deps.makeTensor('int64', BigInt64Array.from([BigInt(next)]), [1, 1]),
        encoder_hidden_states: encoderHiddenStates,
        ...decoderKv,
        ...encoderKv,
      };
      const stepOut = await deps.decoder.run(stepFeeds);
      steps++;

      // Swap decoder KV (disposing old) and keep step-0 encoder KV (disposing fresh duplicate encoder outputs).
      for (let i = 0; i < numLayers; i++) {
        for (const kind of ['key', 'value'] as const) {
          const decPastKey = `past_key_values.${i}.decoder.${kind}`;
          const decPresentKey = `present.${i}.decoder.${kind}`;
          const prevDec = decoderKv[decPastKey];
          const nextDec = stepOut[decPresentKey];
          if (prevDec !== nextDec) prevDec?.dispose?.();
          decoderKv[decPastKey] = nextDec;

          const encPastKey = `past_key_values.${i}.encoder.${kind}`;
          const encPresentKey = `present.${i}.encoder.${kind}`;
          const freshEnc = stepOut[encPresentKey];
          if (freshEnc && freshEnc !== encoderKv[encPastKey]) {
            freshEnc.dispose?.();
          }
        }
      }

      const stepLogits = stepOut.logits;
      const stepVocab = stepLogits.dims[2] ?? vocabSize;
      const stepF32 = logitsAsF32(stepLogits);
      next = argmax(stepF32.subarray(0, stepVocab));
      stepLogits.dispose?.();
    }
    decodeMs = performance.now() - tDec;
  } finally {
    disposeTensorMap(decoderKv);
    disposeTensorMap(encoderKv);
  }

  return { ids, steps, prefillMs, decodeMs };
}
