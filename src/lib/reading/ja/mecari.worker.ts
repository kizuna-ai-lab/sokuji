/// <reference lib="webworker" />
import createSokujiMecari from './vendor/mecari/sokuji_mecari.js';
import { startEngine, type JaEngine, type MecariModule } from './engine';
import type { JaToken } from './furigana';
import type { FromReadingWorker, ToReadingWorker } from './protocol';

// Mecari's wasm ships in the app: the Emscripten glue names it
// `new URL('sokuji_mecari.wasm', import.meta.url)`, which Vite emits beside this
// worker. The readings model is data (readingModel.ts), handed over by `init`.
let engine: JaEngine | null = null;
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: FromReadingWorker) => scope.postMessage(msg);

scope.onmessage = async (e: MessageEvent<ToReadingWorker>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      const module = (await createSokujiMecari()) as MecariModule;
      engine = startEngine(module, msg.model);
      post({ type: 'ready' });
    } catch (err) {
      post({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (!engine) {
    post({ type: 'tokens', id: msg.id, tokens: null });
    return;
  }
  let tokens: JaToken[] | null;
  try {
    tokens = engine.tokenize(msg.text);
  } catch {
    tokens = null;
  }
  post({ type: 'tokens', id: msg.id, tokens });
};
