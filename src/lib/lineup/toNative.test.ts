// Which stages of the line-up the one-click switch moves from the WASM/WebGPU engine to the native one, and so whether
// the line-up page's notice and the launch reminder say anything at all (owner, 2026-12-09).
import { describe, it, expect } from 'vitest';
import type { NativeModelInfo } from '../local-inference/native/nativeProtocol';
import { nativeRunsHere, spokenLanguages, stagesToNative, type ToNativeFacts } from './toNative';

const voice = (id: string, languages: string[]): NativeModelInfo => ({
  id, name: id, languages, recommended: false, tiers: [], order: 0, repo: `org/${id}`, kind: 'tts',
});
const recogniser: NativeModelInfo = { id: 'asr', name: 'asr', languages: ['multi'], recommended: true, tiers: [], order: 0, repo: 'org/asr', kind: 'asr' };
/** The engine's catalog once it runs: a voice for English and Chinese, none for Japanese. */
const CATALOG = { asr: recogniser, 'tts-en-zh': voice('tts-en-zh', ['en', 'zh']) };
const ALL_WASM = { transcription: 'local_inference', translation: 'local_inference', speech: 'local_inference' };

const facts = (o: Partial<ToNativeFacts> = {}): ToNativeFacts => ({
  offered: true, bundleStatus: 'ready', lineUp: ALL_WASM, catalog: CATALOG, spoken: ['en'], ...o,
});

describe('the stages the switch to the native engine moves', () => {
  it('moves every stage on the WASM/WebGPU engine, speech too when the native engine has a voice for what it speaks', () => {
    expect(stagesToNative(facts())).toEqual(['transcription', 'translation', 'speech']);
  });

  it('moves only the stages on the WASM/WebGPU engine: the others stay where they are', () => {
    expect(stagesToNative(facts({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge' } }))).toEqual(['transcription']);
    expect(stagesToNative(facts({ lineUp: { transcription: 'soniox', translation: 'local_inference', speech: 'edge' } }))).toEqual(['translation']);
    expect(stagesToNative(facts({ lineUp: { transcription: 'local_native', translation: 'bing', speech: 'edge' } }))).toEqual([]);
  });

  it('leaves speech where it is unless the native engine has a voice for every language the session speaks into', () => {
    expect(stagesToNative(facts({ spoken: ['en', 'zh'] }))).toEqual(['transcription', 'translation', 'speech']);
    expect(stagesToNative(facts({ spoken: ['en', 'ja'] }))).toEqual(['transcription', 'translation']);
    expect(stagesToNative(facts({ spoken: ['ja'] }))).toEqual(['transcription', 'translation']);
    // No language known (no pair picked yet): no voice is known to speak it.
    expect(stagesToNative(facts({ spoken: [] }))).toEqual(['transcription', 'translation']);
  });

  it('leaves speech where it is while the catalog is empty: the engine is not installed or not started yet', () => {
    expect(stagesToNative(facts({ catalog: {} }))).toEqual(['transcription', 'translation']);
  });

  it('moves nothing when only speech is on the WASM/WebGPU engine and no native voice is known: no notice with a button that does nothing', () => {
    expect(stagesToNative(facts({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'local_inference' }, catalog: {} }))).toEqual([]);
    expect(stagesToNative(facts({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'local_inference' } }))).toEqual(['speech']);
  });

  it('moves nothing where the native engine is not offered: the extension and the web', () => {
    expect(stagesToNative(facts({ offered: false }))).toEqual([]);
  });

  it('moves nothing on a machine the native engine cannot run on, nor before the engine was asked whether it can', () => {
    expect(stagesToNative(facts({ bundleStatus: 'unsupported' }))).toEqual([]);
    expect(stagesToNative(facts({ bundleStatus: 'unknown' }))).toEqual([]);
  });

  it('moves nothing with no line-up loaded', () => {
    expect(stagesToNative(facts({ lineUp: null }))).toEqual([]);
  });
});

describe('whether the native engine can run on this machine', () => {
  it('can wherever an engine is built for it, installed or not', () => {
    for (const status of ['absent', 'paused', 'installing', 'mismatch', 'ready', 'error']) expect(nativeRunsHere(status), status).toBe(true);
  });
  it('cannot where none is built for it; and is not known before the engine was asked', () => {
    expect(nativeRunsHere('unsupported')).toBe(false);
    expect(nativeRunsHere('unknown')).toBe(false);
  });
});

describe('the languages the session speaks into', () => {
  const pair = { source: 'ja', target: 'en' };
  it('is the target for my side, the source for the other side’s, each once', () => {
    expect(spokenLanguages(pair, ['speaker'])).toEqual(['en']);
    expect(spokenLanguages(pair, ['participant'])).toEqual(['ja']);
    expect(spokenLanguages(pair, ['speaker', 'participant'])).toEqual(['en', 'ja']);
    expect(spokenLanguages({ source: 'en', target: 'en' }, ['speaker', 'participant'])).toEqual(['en']);
  });
  it('is none while no pair is picked', () => {
    expect(spokenLanguages(null, ['speaker'])).toEqual([]);
    expect(spokenLanguages(undefined, ['speaker'])).toEqual([]);
    expect(spokenLanguages({ source: '', target: 'en' }, ['speaker'])).toEqual([]);
  });
});
