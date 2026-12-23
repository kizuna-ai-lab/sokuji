/**
 * The wire against the SDK's own converter: for each shape of config, the
 * setup frame `live.connect` sends equals `setupFrame`, and
 * `sendRealtimeInput({ audioStreamEnd: true })` sends `AUDIO_STREAM_END`.
 * The SDK's browser build opens a global `WebSocket`, stubbed here with
 * `FakeSocket`: it connects nowhere. Fields the SDK passes through or drops
 * are noted where they occur; whatever it drops is pinned by `wire.test.ts`.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { GoogleGenAI, Modality } from '@google/genai/web';
import { flush } from '../../lib/contract/testing/drive';
import { FakeSocket } from '../../lib/contract/testing/fakeSocket';
import type { GeminiTranscribeConfig } from './config';
import { AUDIO_STREAM_END, setupFrame } from './wire';

async function open(c: GeminiTranscribeConfig) {
  const opened: FakeSocket[] = [];
  vi.stubGlobal('WebSocket', class extends FakeSocket {
    constructor(url: string) {
      super(url, undefined);
      opened.push(this);
    }
  });
  const connecting = new GoogleGenAI({ apiKey: 'test-key' }).live.connect({
    model: c.model,
    config: {
      responseModalities: [Modality.TEXT],
      // `inputAudioTranscription` is passed through unchecked by the SDK, so `languageCodes` and `customVocabulary` reach the frame.
      inputAudioTranscription: { languageCodes: c.languageCodes, ...(c.vocabulary ? { customVocabulary: c.vocabulary } : {}) } as object,
      realtimeInputConfig: { automaticActivityDetection: { disabled: c.manual } },
    },
    callbacks: { onmessage: () => {} },
  });
  await flush();
  const socket = opened[0];
  socket.open();
  await flush();
  socket.receive(JSON.stringify({ setupComplete: {} }));
  return { socket, session: await connecting };
}

afterEach(() => vi.unstubAllGlobals());

const base: GeminiTranscribeConfig = { model: 'gemini-transcribe-live-1', manual: false, languageCodes: ['ja-JP'], detected: false };
const cases: Array<[string, GeminiTranscribeConfig]> = [
  ['auto, no words', base],
  ['auto, with words', { ...base, vocabulary: ['Sokuji', '同時通訳'] }],
  ['manual, no words, detecting', { ...base, manual: true, languageCodes: [], detected: true }],
  ['manual, with words', { ...base, manual: true, vocabulary: ['Sokuji'] }],
];

describe("the wire against the SDK's own converter", () => {
  it.each(cases)('%s: the setup frame', async (_name, c) => {
    const { socket, session } = await open(c);
    expect(JSON.parse(socket.sent[0] as string)).toEqual(JSON.parse(setupFrame(c)));
    session.close();
  });

  it('sends audioStreamEnd as AUDIO_STREAM_END', async () => {
    const { socket, session } = await open(base);
    session.sendRealtimeInput({ audioStreamEnd: true });
    session.close();
    expect(socket.sent[1]).toBe(AUDIO_STREAM_END);
  });
});
