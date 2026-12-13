import type { JaToken } from './furigana';

/** The analyzer as the worker sees it: a row's surfaces and their readings. */
export interface JaEngine {
  tokenize(text: string): JaToken[];
}

/**
 * A token as Sokuji's Mecari build (vendor/mecari, built by scripts/mecari-wasm/)
 * returns it: the surface as written, the reading (hiragana; '' when Mecari has
 * none), whether its lexicon lacked the word (the reading is then pieced
 * together), and whether it is a number, date or symbol Mecari read out.
 */
export interface MecariToken {
  s: string;
  r: string;
  u: 0 | 1;
  m: 0 | 1;
}

/** The parts of the Emscripten module the engine uses. */
export interface MecariModule {
  HEAPU8: Uint8Array;
  SokujiMecari: {
    new (): MecariInstance;
    allocModel(size: number): number;
    freeModel(ptr: number): void;
  };
}

interface MecariInstance {
  /** '' once loaded, or the error. Owns the buffer either way. */
  loadModel(ptr: number, size: number): string;
  /** `{"tokens":[…]}` or `{"error":"…"}`. */
  analyze(text: string): string;
}

export function toKatakana(s: string): string {
  return s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

/**
 * Mecari's tokens as the app's: surface, reading in katakana, unknown flag. A
 * number Mecari read out (十一, 2026, 1,500) never comes from its lexicon, so it
 * carries the unknown mark, but its reading is read out, not pieced together:
 * it counts as known, or furigana.ts would leave 十一人 bare.
 */
export function toJaTokens(tokens: readonly MecariToken[]): JaToken[] {
  return tokens.map((t) => ({ surface: t.s, reading: t.r ? toKatakana(t.r) : null, unknown: t.u === 1 && t.m === 0 }));
}

/**
 * Builds the analyzer on the model's bytes (readingModel.ts), copied into the
 * wasm heap: the heap holds the one copy Mecari reads, and `model` is garbage
 * afterwards. The module must be instantiated first.
 */
export function startEngine(module: MecariModule, model: ArrayBuffer): JaEngine {
  const ptr = module.SokujiMecari.allocModel(model.byteLength);
  // Emscripten's malloc answers 0 when the heap cannot grow; writing there would overwrite the heap's start.
  if (!ptr) throw new Error('Mecari could not allocate memory for its model');
  // HEAPU8 is read after the allocation, which may have grown the heap (and replaced its buffer).
  module.HEAPU8.set(new Uint8Array(model), ptr);
  let instance: MecariInstance;
  try {
    instance = new module.SokujiMecari();
  } catch (err) {
    // loadModel takes the buffer over; until then it is ours to free.
    module.SokujiMecari.freeModel(ptr);
    throw err;
  }
  const error = instance.loadModel(ptr, model.byteLength);
  if (error) throw new Error(`Mecari could not load its model: ${error}`);
  return {
    tokenize: (text) => {
      const out = JSON.parse(instance.analyze(text)) as { tokens?: MecariToken[]; error?: string };
      if (out.error !== undefined || !out.tokens) throw new Error(out.error ?? 'Mecari returned no tokens');
      return toJaTokens(out.tokens);
    },
  };
}
