// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import xz from 'xz-decompress';
import createSokujiMecari from './vendor/mecari/sokuji_mecari.js';
import { startEngine, type JaEngine, type MecariModule } from './engine';
import { furigana, type JaToken } from './furigana';
import {
  READING_MODEL_BYTES, READING_MODEL_FILE, READING_MODEL_SHA256, READING_MODEL_SOURCE_SHA256, READING_MODEL_SOURCE_URL,
} from './readingModel';
import type { RubyPiece } from '../types';

// The model is data, not a dependency: fetched once from Mecari's release (xz, as
// the backend fetches it), inflated, checked the way the app checks it, and kept
// in node_modules/.cache.
const CACHE = resolve(__dirname, '../../../../node_modules/.cache/sokuji-reading', READING_MODEL_FILE);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const toArrayBuffer = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

async function readingModel(): Promise<ArrayBuffer> {
  if (existsSync(CACHE)) {
    const cached = readFileSync(CACHE);
    if (cached.length === READING_MODEL_BYTES && sha256(cached) === READING_MODEL_SHA256) return toArrayBuffer(cached);
  }
  const res = await fetch(READING_MODEL_SOURCE_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${READING_MODEL_SOURCE_URL}`);
  const packed = new Uint8Array(await res.arrayBuffer());
  if (sha256(packed) !== READING_MODEL_SOURCE_SHA256) throw new Error(`${READING_MODEL_SOURCE_URL} is not the pinned release file`);
  const chunks: Uint8Array[] = [];
  for await (const chunk of new xz.XzReadableStream(new Blob([packed]).stream()) as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
  const model = Buffer.concat(chunks);
  if (model.length !== READING_MODEL_BYTES || sha256(model) !== READING_MODEL_SHA256) throw new Error('The inflated model is not the pinned one');
  mkdirSync(dirname(CACHE), { recursive: true });
  writeFileSync(`${CACHE}.${process.pid}.part`, model);
  renameSync(`${CACHE}.${process.pid}.part`, CACHE);
  return toArrayBuffer(model);
}

let engine: JaEngine;

beforeAll(async () => {
  const wasmBinary = readFileSync(resolve(__dirname, 'vendor/mecari/sokuji_mecari.wasm'));
  const module = (await createSokujiMecari({ wasmBinary })) as MecariModule;
  engine = startEngine(module, await readingModel());
}, 120_000);

// The worker's own engine (engine.ts), as mecari.worker.ts runs it.
const tokenize = (text: string): JaToken[] => engine.tokenize(text);
const show = (ps: RubyPiece[]) => ps.map((p) => (p.reading ? `${p.text}(${p.reading})` : p.text)).join('');
const read = (text: string) => show(furigana(text, tokenize(text)));

describe('furigana over Mecari', () => {
  it.each([
    ['この問題はまだ解決されていないので、もう一度考え直す必要があると思います。', 'この問題(もんだい)はまだ解決(かいけつ)されていないので、もう一(いち)度(ど)考(かんが)え直(なお)す必要(ひつよう)があると思(おも)います。'],
    ['明日の午後三時に銀行の前で会いましょうか？', '明日(あした)の午後(ごご)三(さん)時(じ)に銀行(ぎんこう)の前(まえ)で会(あ)いましょうか？'],
    ['今日は生憎の雨ですね', '今日(きょう)は生憎(あいにく)の雨(あめ)ですね'],
  ])('reads %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each([
    ['Hello world  これは テスト です。', 'Hello world  これは テスト です。'],
    ['今日は\n雨です', '今日(きょう)は\n雨(あめ)です'],
    ['AIが ２０２６年 に', 'AIが ２０２６年(ねん) に'],
  ])('keeps the whitespace of %j', (text, expected) => {
    const pieces = furigana(text, tokenize(text));
    expect(pieces.map((p) => p.text).join('')).toBe(text);
    expect(show(pieces)).toBe(expected);
  });

  // What IPADIC, the dictionary of earlier releases, read wrongly.
  it.each([
    ['令和', '令和(れいわ)'],
    ['それは酷い話だ', 'それは酷(ひど)い話(はなし)だ'],
    ['大谷翔平選手がホームランを打った', '大谷(おおたに)翔平(しょうへい)選手(せんしゅ)がホームランを打(う)った'],
    ['羽生結弦さんの演技は素晴らしい', '羽生(はにゅう)結弦(ゆずる)さんの演技(えんぎ)は素晴(すば)らしい'],
    ['秋葉原で鬼滅の刃のグッズを買った', '秋葉原(あきはばら)で鬼滅(きめつ)の刃(やいば)のグッズを買(か)った'],
    ['一日中寝ていた', '一(いち)日(にち)中(じゅう)寝(ね)ていた'],
  ])('reads %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  // A name its lexicon lacks is pieced together from its kanji, not left bare as
  // with IPADIC (#545): 蒼汰 そうた is right, 𠮷野家 よしのや is not.
  it('reads a name it does not know by its kanji', () => {
    expect(read('蒼汰くんが𠮷野家に行った')).toBe('蒼(そう)汰(た)くんが𠮷野(よしの)家(け)に行(い)った');
  });

  // Mecari reads a numeral with its counter: the digits stay bare and the counter
  // shows its part (6本 ぽん); readingRules.ts still joins the cases IPADIC needed
  // it for (3日, 4人, ２０歳), reading them over both.
  it.each([
    ['一人で行く', '一人(ひとり)で行(い)く'],
    ['二人で行く', '二人(ふたり)で行(い)く'],
    ['4人います', '4人(よにん)います'],
    ['一人一人', '一人一人(ひとりひとり)'],
    ['一人目', '一人(ひとり)目(め)'],
    ['十一人', '十一(じゅういち)人(にん)'],
    ['三人で', '三(さん)人(にん)で'],
    ['四月一日は休みです', '四月(しがつ)一日(ついたち)は休(やす)みです'],
    ['4月1日に会う', '4月(しがつ)1日(ついたち)に会(あ)う'],
    ['毎月1日', '毎月(まいつき)1日(ついたち)'],
    ['3日', '3日(みっか)'],
    ['二十日', '二十日(はつか)'],
    ['14日', '14日(じゅうよっか)'],
    ['十一日', '十(じゅう)一(いち)日(にち)'],
    ['三日間', '三日間(みっかかん)'],
    ['十四日間', '十四日間(じゅうよっかかん)'],
    ['一日間', '一(いち)日間(にちかん)'],
    ['9月', '9月(くがつ)'],
    ['二十歳になった', '二十歳(はたち)になった'],
    ['２０歳', '２０歳(はたち)'],
    ['3人で6本のビールを飲んだ', '3人(にん)で6本(ぽん)のビールを飲(の)んだ'],
    ['この商品は1,500円です', 'この商品(しょうひん)は1,500円(えん)です'],
    ['1 人', '1 人(り)'], // not merged across the space
  ])('reads the counter in %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each([
    ['お腹が空いた', 'お腹(なか)が空(す)いた'],
    ['お腹空いてない？', 'お腹(なか)空(す)いてない？'],
    ['お腹が空きました', 'お腹(なか)が空(す)きました'],
    ['腹が空いた', '腹(はら)が空(す)いた'],
    ['席が空いた', '席(せき)が空(あ)いた'],
    ['電車が空いている', '電車(でんしゃ)が空(あ)いている'],
  ])('reads 空く in %s by what is empty', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  // Where Mecari is wrong: kept so that a model update which changes them shows.
  it.each([
    ['その方がいい', 'その方(かた)がいい'], // ほう
    ['彼は上手にピアノを弾く', '彼(かれ)は上手(じょうず)にピアノを弾(はじ)く'], // ひく
    ['このカレーは辛い', 'このカレーは辛(つら)い'], // からい
  ])('reads %s as this model does', (text, expected) => {
    expect(read(text)).toBe(expected);
  });
});
