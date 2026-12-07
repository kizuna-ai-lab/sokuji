/** Module worker: one VoiceStretcher per voice, off the main thread. */
import { StreamingStretch } from './streamingStretch';
import { createStretchHandler, serveStretch, type ToWorker } from './stretchHandler';

const serve = serveStretch(createStretchHandler(() => StreamingStretch.create()), (out, transfer) => (self as unknown as Worker).postMessage(out, transfer));

self.addEventListener('message', (e: MessageEvent<ToWorker>) => {
  void serve(e.data);
});
