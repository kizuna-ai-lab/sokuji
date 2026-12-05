/** Module worker: one VoiceStretcher per voice, off the main thread. */
import { createStretchHandler, replyBuffers, type ToWorker } from './stretchHandler';

const handler = createStretchHandler();

self.addEventListener('message', (e: MessageEvent<ToWorker>) => {
  void handler(e.data).then((out) => {
    (self as unknown as Worker).postMessage(out, replyBuffers(out));
  });
});
