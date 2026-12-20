/**
 * Gemini Transcribe's wire: the setup frame and the end-of-stream marker,
 * over Gemini Live's own pure helpers (URL, audio frame, activity markers,
 * server-message decoding), which are re-exported unchanged.
 */
import type { GeminiTranscribeConfig } from './config';

export { liveUrl, audioFrame, ACTIVITY_START, ACTIVITY_END, decodeServerMessage, closeFailureCode, type GeminiServerMessage } from '../gemini/wire';

/** The one `setup` frame, as JSON. An empty `languageCodes` asks Gemini to detect the language. */
export function setupFrame(c: GeminiTranscribeConfig): string {
  return JSON.stringify({
    setup: {
      model: `models/${c.model}`,
      generationConfig: { responseModalities: ['TEXT'] },
      inputAudioTranscription: {
        languageCodes: c.languageCodes,
        ...(c.vocabulary ? { customVocabulary: c.vocabulary } : {}),
      },
      realtimeInputConfig: { automaticActivityDetection: { disabled: c.manual } },
    },
  });
}

/** Tells the server the audio stream is over, so it flushes what it holds. */
export const AUDIO_STREAM_END = JSON.stringify({ realtimeInput: { audioStreamEnd: true } });
