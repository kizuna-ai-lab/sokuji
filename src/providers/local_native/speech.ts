import { SAMPLE_RATE, type TextRange } from '../../lib/contract/adapter';
import type { Clock } from '../../lib/contract/clock';
import { tileSpan } from '../../lib/contract/ranges';
import { describeCause } from '../../lib/diagnostics/describeCause';
import { float32ToInt16, resampleFloat32 } from '../../utils/audio-conversion';
import { splitSentences } from '../../utils/splitSentences';
import { appliedSpeed } from '../../lib/local-inference/native/speechTiming';
import type { SpokenPieces } from '../../lib/local-inference/sessions/speech';
import type { NativeTtsLike } from './engines';
import { SpeechPacer } from './preBuffer';

/**
 * One translation, spoken sentence by sentence (the old client's `runJob`
 * TTS loop). One-shot families: one clip per sentence with its exact range.
 * Streaming families: each chunk through one SpeechPacer for the translation
 * (streaming design §5.4), which plays it at once or holds it until
 * generation can stay ahead, and never past the sentence's end; the played
 * chunks are unranged, and once the sentence ends its range is divided among
 * them by sample count — `speechRanges`, Soniox's method (#578 ruling 9). A
 * cancelled sentence's held chunks never play. A sentence that fails is
 * reported and skipped; `isEnded` is read between sentences and when one
 * settles, so a session that stopped meanwhile hears nothing more.
 */
export interface NativeSpeechEmit {
  /** Emits one audio entry; returns the index it got among its row's audio (#578 ruling 24). */
  audio(pcm: Int16Array, range?: TextRange): number;
  /** The ranges of this text's earlier audio entries, named by the indices `audio` returned. */
  ranges(entries: ReadonlyArray<{ index: number; range: TextRange }>): void;
  degraded(message: string, cause?: unknown): void;
  frame(direction: 'in' | 'out', type: string, payload: Record<string, unknown>): void;
}

/** The sentence's UTF-16 range in `text`, searching from where the last one ended; on a miss, no range, and the search still advances. */
export function locateSentence(text: string, sentence: string, searchFrom: number): { range?: TextRange; nextSearchFrom: number } {
  const pos = text.indexOf(sentence, searchFrom);
  if (pos >= 0) return { range: [pos, pos + sentence.length], nextSearchFrom: pos + sentence.length };
  return { range: undefined, nextSearchFrom: searchFrom + sentence.length };
}

export async function speakNative(
  tts: NativeTtsLike,
  text: string,
  lang: string,
  opts: { modelId: string; voice: string; speed: number; streaming: boolean; rtf: number; family?: string },
  emit: NativeSpeechEmit,
  isEnded: () => boolean,
  clock: Clock,
  pieces?: SpokenPieces,
): Promise<void> {
  const sentences = splitSentences(text, lang).filter((s) => s.trim());
  emit.frame('out', 'local.native.tts.start', { text, sentenceCount: sentences.length, modelId: opts.modelId, voice: opts.voice, speed: opts.speed });
  const ttsStart = clock.now();
  let searchFrom = 0;
  // The chunks the pacer played for the current sentence, in order.
  let chunks: Array<{ index: number; samples: number }> = [];
  const pacer = opts.streaming
    ? new SpeechPacer({
        rtf: opts.rtf, family: opts.family, speed: opts.speed, playbackRate: opts.speed / appliedSpeed(opts.family, opts.speed), now: () => clock.now(),
        release: (int16) => { pieces?.heard(); chunks.push({ index: emit.audio(int16), samples: int16.length }); },
      })
    : null;

  for (let i = 0; i < sentences.length; i++) {
    if (isEnded()) return;
    const sentence = sentences[i];
    const { range, nextSearchFrom } = locateSentence(text, sentence, searchFrom);
    searchFrom = nextSearchFrom;
    emit.frame('out', 'local.native.tts.sentence.start', { sentenceIndex: i, sentenceCount: sentences.length, text: sentence });
    const sentenceStart = clock.now();
    pieces?.begin(range);
    chunks = [];
    let samples = 0;
    let generationTimeMs: number;
    try {
      if (pacer) {
        pacer.begin(sentence);
        const done = await tts.generate(sentence, opts.speed, (pcm) => {
          if (isEnded()) { pacer.drop(); return; }
          // Streaming chunks arrive at the contract's 24 kHz already.
          const int16 = float32ToInt16(pcm);
          if (int16.length === 0) return;
          samples += int16.length;
          pacer.push(int16);
        });
        generationTimeMs = done.generationTimeMs;
      } else {
        const result = await tts.generate(sentence, opts.speed);
        if (isEnded()) return;
        const int16 = float32ToInt16(resampleFloat32(result.samples, result.sampleRate, SAMPLE_RATE));
        samples = int16.length;
        generationTimeMs = result.generationTimeMs;
        if (int16.length > 0) {
          pieces?.heard();
          emit.audio(int16, range);
        }
      }
    } catch (error) {
      if (isEnded()) { pacer?.drop(); return; }
      // The partial plays, as before: whatever the pacer still holds.
      if (pacer) emit.frame('in', 'local.native.tts.prebuffer', { sentenceIndex: i, ...pacer.end() });
      emit.frame('in', 'local.native.tts.error', { error: describeCause(error), sentenceIndex: i });
      emit.degraded(`a sentence could not be spoken: ${describeCause(error)}`, error);
      pieces?.end();
      continue;
    }
    if (isEnded()) { pacer?.drop(); return; }
    if (pacer) emit.frame('in', 'local.native.tts.prebuffer', { sentenceIndex: i, ...pacer.end() });
    if (range && chunks.length > 0) {
      const tiles = tileSpan(range, chunks.map((c) => c.samples), text);
      emit.ranges(chunks.map((c, k) => ({ index: c.index, range: tiles[k] })));
    }
    pieces?.end();
    const audioDurationMs = Math.round((samples / SAMPLE_RATE) * 1000);
    const generateMs = generationTimeMs ?? clock.now() - sentenceStart;
    emit.frame('in', 'local.native.tts.sentence.end', {
      sentenceIndex: i,
      sentenceCount: sentences.length,
      text: sentence,
      generateMs,
      audioDurationMs,
      ...(audioDurationMs > 0 ? { rtf: Math.round((generateMs / audioDurationMs) * 1000) / 1000 } : {}),
    });
  }
  emit.frame('in', 'local.native.tts.end', { sentenceCount: sentences.length, durationMs: clock.now() - ttsStart });
}
