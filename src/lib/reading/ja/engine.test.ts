import { describe, it, expect, vi } from 'vitest';
import { startEngine, toJaTokens, toKatakana, type MecariModule } from './engine';

describe('toJaTokens', () => {
  it('keeps the surface and gives the reading in katakana', () => {
    expect(toJaTokens([{ s: '令和', r: 'れいわ', u: 0, m: 0 }])).toEqual([{ surface: '令和', reading: 'レイワ', unknown: false }]);
  });

  it('gives a token Mecari has no reading for none', () => {
    expect(toJaTokens([{ s: '、', r: '', u: 0, m: 0 }])).toEqual([{ surface: '、', reading: null, unknown: false }]);
  });

  it('marks a word the lexicon lacks unknown, but not a number Mecari read out', () => {
    expect(toJaTokens([
      { s: '蒼汰', r: 'そうた', u: 1, m: 0 },
      { s: '十一', r: 'じゅういち', u: 1, m: 1 },
    ]).map((t) => t.unknown)).toEqual([true, false]);
  });
});

describe('toKatakana', () => {
  it('turns hiragana to katakana and leaves katakana, long marks and other script alone', () => {
    expect(toKatakana('びーるとiPhoneとアイ')).toBe('ビールトiPhoneトアイ');
  });
});

/** A module whose heap is replaced by the allocation, as a growing wasm memory is. */
function fakeModule(loadError = '') {
  const module = {
    HEAPU8: new Uint8Array(4),
    loaded: null as Uint8Array | null,
    SokujiMecari: Object.assign(
      class {
        loadModel(ptr: number, size: number) {
          module.loaded = module.HEAPU8.slice(ptr, ptr + size);
          return loadError;
        }
        analyze(text: string) {
          return text === 'bad' ? '{"error":"no"}' : JSON.stringify({ tokens: [{ s: text, r: 'あめ', u: 0, m: 0 }] });
        }
      },
      {
        allocModel: vi.fn((size: number) => {
          module.HEAPU8 = new Uint8Array(size + 16);
          return 16;
        }),
        freeModel: vi.fn(),
      },
    ),
  };
  return module;
}

describe('startEngine', () => {
  it('copies the model into the heap the allocation left, and tokenizes', () => {
    const module = fakeModule();
    const engine = startEngine(module as unknown as MecariModule, new Uint8Array([1, 2, 3]).buffer);
    expect(module.SokujiMecari.allocModel).toHaveBeenCalledWith(3);
    expect([...module.loaded!]).toEqual([1, 2, 3]);
    expect(engine.tokenize('雨')).toEqual([{ surface: '雨', reading: 'アメ', unknown: false }]);
  });

  it('fails when Mecari refuses the model, and when it cannot analyze a line', () => {
    expect(() => startEngine(fakeModule('bad magic') as unknown as MecariModule, new ArrayBuffer(2))).toThrow(/bad magic/);
    const engine = startEngine(fakeModule() as unknown as MecariModule, new ArrayBuffer(2));
    expect(() => engine.tokenize('bad')).toThrow('no');
  });

  it('fails without writing to the heap when the model cannot be allocated', () => {
    const module = fakeModule();
    module.SokujiMecari.allocModel.mockReturnValue(0);
    expect(() => startEngine(module as unknown as MecariModule, new ArrayBuffer(2))).toThrow(/allocate/);
    expect(module.loaded).toBeNull();
  });

  it('frees the allocated model when the analyzer cannot be built', () => {
    const module = fakeModule();
    const Throwing = Object.assign(class { constructor() { throw new Error('no ICU'); } }, module.SokujiMecari);
    module.SokujiMecari = Throwing as unknown as typeof module.SokujiMecari;
    expect(() => startEngine(module as unknown as MecariModule, new ArrayBuffer(2))).toThrow('no ICU');
    expect(module.SokujiMecari.freeModel).toHaveBeenCalledWith(16);
  });
});
