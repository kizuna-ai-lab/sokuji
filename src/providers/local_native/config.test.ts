import { beforeEach, describe, expect, it } from 'vitest';
import type { SessionContext } from '../../lib/contract/adapter';
import type { NativeModelInfo } from '../../lib/local-inference/native/nativeProtocol';
import { buildDefaultLocalPrompt } from '../../lib/local-inference/prompts';
import { directionKey, emptyDirection } from '../../lib/local-inference/selection/types';
import type { SharedSettings } from '../../lib/run/types';
import { fakeNativeModels } from '../../lib/local-inference/native/nativeModels.testing';
import type { NativeModels } from '../../lib/local-inference/native/nativeModels';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { admitLocalNative, asrLoadsFirst, buildLocalNative, describeLocalNative, nativeModelsOf, speakersBlocked, type LocalNativeConfig } from './config';
import { LOCAL_NATIVE_DEFAULTS, type LocalNativeSettings } from './settings';

const cpu = [{ tier: 'cpu', backend: 'ct2', available: true }];
const CATALOG = {
  // `variants` lists the quant an explicit pick pins: the resolver drops a pin the card does not list.
  'asr-a': {
    id: 'asr-a', name: 'ASR A', kind: 'asr', languages: ['ja', 'en'], recommended: true, tiers: cpu, order: 1, repo: 'r-asr',
    variants: [{ id: 'q8_0', repo: 'r-asr-q8', recommended: true, supported: true, downloaded: true }],
  },
  'mt-a': { id: 'mt-a', name: 'MT A', kind: 'translate', languages: ['multi'], recommended: true, tiers: cpu, order: 1, repo: 'r-mt' },
  'tts-a': { id: 'tts-a', name: 'TTS A', kind: 'tts', languages: ['ja', 'en'], recommended: true, tiers: cpu, order: 1, repo: 'r-tts', voice: { builtin: 'named', custom: 'clip' } },
} as unknown as Record<string, NativeModelInfo>;
const READY = { 'asr-a': 'ready', 'mt-a': 'ready', 'tts-a': 'ready' } as const;

const forward: SessionContext = { direction: { source: 'ja', target: 'en' }, speech: true, turns: 'auto' };
const reverse: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: false, turns: 'auto' };
const SIZES = { 'asr-a': 100, 'mt-a': 50, 'tts-a': 10 };
// This device's native facts as a run hands them: the native model store's resolver over the fixture catalog.
let facts: NativeModels;
const shared = (over: Partial<SharedSettings> = {}): SharedSettings => ({
  pauses: { sourceSeconds: 1.5, translationSeconds: 1.5 },
  reversed: (d) => d.source === 'en',
  segmentation: { mode: 'off', sentencesPerRow: 0 },
  models: [],
  nativeModels: facts,
  ...over,
});
const s = (over: Partial<LocalNativeSettings> = {}): LocalNativeSettings => ({ ...LOCAL_NATIVE_DEFAULTS, ...over });
const built = (r: ReturnType<typeof buildLocalNative>): LocalNativeConfig => {
  if ('refused' in r && typeof r.refused === 'string') throw new Error(`refused: ${r.refused}`);
  return r as LocalNativeConfig;
};

beforeEach(() => {
  useNativeModelStore.setState({ catalog: CATALOG, statuses: { ...READY }, sizes: SIZES });
  facts = fakeNativeModels({
    resolve: (source, target, selections) => useNativeModelStore.getState().resolve(source, target, selections),
    catalog: () => CATALOG,
    sizes: () => SIZES,
  });
});

describe('buildLocalNative', () => {
  it('names the voice another unit loads beside it, for the engine to count, only where the speech is apart and the leg speaks', () => {
    const text = { ...forward, speech: false };
    const apart = built(buildLocalNative(text, s(), shared({ speechApart: { legSpeaks: true } })));
    expect(apart.tts).toBeUndefined();
    expect(apart.coLoadedTts).toBe('tts-a');
    expect(apart.ttsUnavailable).toBeUndefined();
    for (const over of [{}, { speechApart: { legSpeaks: false } }]) expect(built(buildLocalNative(text, s(), shared(over)))).not.toHaveProperty('coLoadedTts');
    expect(built(buildLocalNative(forward, s(), shared()))).not.toHaveProperty('coLoadedTts');
  });

  it('resolves the three stages for the leg, with the devices the settings pin', () => {
    const c = built(buildLocalNative(forward, s({ asrDevice: 'gpu', translationDevice: 'cpu', ttsDevice: 'auto', ttsVoice: 'builtin:Bella' }), shared({ speed: { mode: 'fixed', max: 1.5, fixed: 1.2 } })));
    expect(c.asr).toEqual({ modelId: 'asr-a', device: 'gpu', partials: true });
    expect(c.translation).toMatchObject({ modelId: 'mt-a', device: 'cpu' });
    expect(c.tts).toEqual({ modelId: 'tts-a', device: 'auto', speed: 1.2, voice: 'builtin:Bella', capability: { builtin: 'named', custom: 'clip' }, leg: 'speaker' });
    // The app's turn detection (`settings.turnDetection.*`), as the detector reads it, and the sidecar's cap below its backstops.
    expect(c.vad).toEqual({ threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4, maxSpeechDuration: 30, preSpeechPadDuration: 0.8 });
    expect(c.limit).toEqual({ maxSpeechSeconds: 19 });
  });

  it('asks the engine for the unified fixed speed, 1 in auto mode, and ignores a stored ttsSpeed', () => {
    const speedOf = (speed: SharedSettings['speed'], settings = s()) => built(buildLocalNative(forward, settings, shared({ speed }))).tts?.speed;
    expect(speedOf({ mode: 'fixed', max: 1.5, fixed: 1.7 })).toBe(1.7);
    expect(speedOf({ mode: 'auto', max: 1.5, fixed: 1.7 })).toBe(1);
    expect(speedOf(undefined)).toBe(1);
    expect(speedOf({ mode: 'fixed', max: 1.5, fixed: 0.2 })).toBe(0.5);
    expect(speedOf({ mode: 'auto', max: 1.5, fixed: 1 }, { ...s(), ttsSpeed: 0.6 } as never)).toBe(1);
  });

  it('resolves through the native models the run hands it, and hands its session their host', () => {
    const c = built(buildLocalNative(forward, s(), shared()));
    expect(c.asr.modelId).toBe('asr-a');
    expect(c.host).toBe(facts);
  });

  it('throws when the run hands it no native models', () => {
    expect(() => buildLocalNative(forward, s(), shared({ nativeModels: undefined }))).toThrow(/without this device's native models/);
    expect(() => nativeModelsOf({})).toThrow(/SharedSettings\.nativeModels/);
  });

  it("carries an explicit pick's variant pin", () => {
    const selections = { [directionKey('ja', 'en')]: { ...emptyDirection(), asr: { modelId: 'asr-a', variant: 'q8_0' } } };
    expect(built(buildLocalNative(forward, s({ selections }), shared())).asr).toEqual({ modelId: 'asr-a', variant: 'q8_0', device: 'auto', partials: true });
  });

  it('says when the recognition card streams, from the catalog, and says nothing for an offline one', () => {
    expect(built(buildLocalNative(forward, s(), shared())).asr.streaming).toBeUndefined();
    const streaming = { ...CATALOG, 'asr-a': { ...CATALOG['asr-a'], streaming: true } } as Record<string, NativeModelInfo>;
    useNativeModelStore.setState({ catalog: streaming });
    facts = fakeNativeModels({
      resolve: (source, target, selections) => useNativeModelStore.getState().resolve(source, target, selections),
      catalog: () => streaming,
      sizes: () => SIZES,
    });
    expect(built(buildLocalNative(forward, s(), shared())).asr.streaming).toBe(true);
  });

  it('an offline model with liveText asks for partials', () => {
    expect(built(buildLocalNative(forward, s({ liveText: true }), shared())).asr.partials).toBe(true);
  });

  it('a streaming model never does', () => {
    const streaming = { ...CATALOG, 'asr-a': { ...CATALOG['asr-a'], streaming: true } } as Record<string, NativeModelInfo>;
    useNativeModelStore.setState({ catalog: streaming });
    facts = fakeNativeModels({
      resolve: (source, target, selections) => useNativeModelStore.getState().resolve(source, target, selections),
      catalog: () => streaming,
      sizes: () => SIZES,
    });
    expect(built(buildLocalNative(forward, s({ liveText: true }), shared())).asr.partials).toBeUndefined();
  });

  it('liveText off asks for none', () => {
    expect(built(buildLocalNative(forward, s({ liveText: false }), shared())).asr.partials).toBeUndefined();
  });

  it('removeFillers asks for a clean transcript only from a model that can write one', () => {
    expect(built(buildLocalNative(forward, s({ removeFillers: true }), shared())).asr.transcriptStyle).toBeUndefined();
    const clean = { ...CATALOG, 'asr-a': { ...CATALOG['asr-a'], cleanTranscript: true } } as Record<string, NativeModelInfo>;
    useNativeModelStore.setState({ catalog: clean });
    facts = fakeNativeModels({
      resolve: (source, target, selections) => useNativeModelStore.getState().resolve(source, target, selections),
      catalog: () => clean,
      sizes: () => SIZES,
    });
    expect(built(buildLocalNative(forward, s({ removeFillers: true }), shared())).asr.transcriptStyle).toBe('clean');
    expect(built(buildLocalNative(forward, s({ removeFillers: false }), shared())).asr.transcriptStyle).toBeUndefined();
  });

  it('a leg that speaks with no voice for its target is built silent, and says which side has none', () => {
    useNativeModelStore.setState({ statuses: { ...READY, 'tts-a': 'absent' } });
    const speaker = built(buildLocalNative(forward, s(), shared()));
    expect(speaker.tts).toBeUndefined();
    expect(speaker.ttsUnavailable).toBe('speaker_tts_missing');
    const participant = built(buildLocalNative({ ...reverse, speech: true }, s(), shared()));
    expect(participant.ttsUnavailable).toBe('participant_tts_missing');
    // A leg that does not speak has nothing to say.
    expect(built(buildLocalNative(reverse, s(), shared())).ttsUnavailable).toBeUndefined();
  });

  it('refuses a leg with no speech recognition model', () => {
    useNativeModelStore.setState({ statuses: { ...READY, 'asr-a': 'absent' } });
    expect(buildLocalNative(forward, s(), shared())).toEqual({ refused: 'No speech recognition model for ja.', code: 'no_asr', params: { source: 'ja', provider: 'local_native' } });
  });

  it('runs transcription only when no translation model resolves', () => {
    useNativeModelStore.setState({ statuses: { ...READY, 'mt-a': 'absent' } });
    expect(built(buildLocalNative(forward, s(), shared())).translation).toBeNull();
  });

  it('loads TTS only where the leg speaks', () => {
    expect(built(buildLocalNative({ ...forward, speech: false }, s(), shared())).tts).toBeUndefined();
  });

  it('template mode: the default prompt, wrapped', () => {
    expect(built(buildLocalNative(forward, s(), shared())).translation).toMatchObject({
      instructions: buildDefaultLocalPrompt('ja', 'en'), wrapTranscript: true,
    });
  });

  it("advanced mode: the speaker's prompt, and the reverse direction's own prompt, falling back to the speaker's", () => {
    const adv = s({ useTemplateMode: false, systemPrompt: '  Speaker rules  ', participantSystemPrompt: '' });
    expect(built(buildLocalNative(forward, adv, shared())).translation).toMatchObject({ instructions: 'Speaker rules', wrapTranscript: false });
    expect(built(buildLocalNative(reverse, adv, shared())).translation).toMatchObject({ instructions: 'Speaker rules' });
    expect(built(buildLocalNative(reverse, { ...adv, participantSystemPrompt: 'Other rules' }, shared())).translation).toMatchObject({ instructions: 'Other rules' });
  });

  it('cuts jobs by sentences only under a sentences display', () => {
    expect(built(buildLocalNative(forward, s(), shared())).jobSentences).toBeUndefined();
    expect(built(buildLocalNative(forward, s(), shared({ segmentation: { mode: 'sentences', sentencesPerRow: 2 } }))).jobSentences).toBe(2);
  });

  it('decides the load order from the catalog (#578 ruling 15)', () => {
    expect(built(buildLocalNative(forward, s(), shared())).asrFirst).toBe(true);
  });
});

describe('asrLoadsFirst', () => {
  const gpuOnly = { ...CATALOG['mt-a'], tiers: [{ tier: 'vulkan', backend: 'llama', available: true }] } as NativeModelInfo;
  it('a GPU-only stage loads first', () => {
    expect(asrLoadsFirst('asr-a', 'mt-a', { ...CATALOG, 'mt-a': gpuOnly }, {})).toBe(false);
  });
  it('else the larger loads first', () => {
    expect(asrLoadsFirst('asr-a', 'mt-a', CATALOG, { 'asr-a': 10, 'mt-a': 50 })).toBe(false);
    expect(asrLoadsFirst('asr-a', 'mt-a', CATALOG, { 'asr-a': 50, 'mt-a': 10 })).toBe(true);
  });
  it('with no translation, or no catalog, ASR first', () => {
    expect(asrLoadsFirst('asr-a', undefined, CATALOG, {})).toBe(true);
    expect(asrLoadsFirst('asr-a', 'mt-a', {}, {})).toBe(true);
  });
});

describe('the leg a speech config names', () => {
  it("the participant leg's speech config says leg participant", () => {
    const participant = built(buildLocalNative({ ...reverse, speech: true }, s(), shared()));
    expect(participant.tts?.leg).toBe('participant');
    expect(built(buildLocalNative(forward, s(), shared())).tts?.leg).toBe('speaker');
  });

  it('the participant leg speaks with the default voice only while the speaker leg runs too (Both); alone (Other) it keeps the stored voice', () => {
    const participant = { ...reverse, speech: true };
    const both = built(buildLocalNative(participant, s({ ttsVoice: 'custom:3' }), shared({ bothLegs: true })));
    expect(both.tts).toMatchObject({ leg: 'participant', voice: 'custom:3', defaultVoice: true });
    const other = built(buildLocalNative(participant, s({ ttsVoice: 'custom:3' }), shared()));
    expect(other.tts).toMatchObject({ leg: 'participant', voice: 'custom:3' });
    expect(other.tts).not.toHaveProperty('defaultVoice');
    // The user's own leg always keeps the stored voice.
    expect(built(buildLocalNative(forward, s(), shared({ bothLegs: true }))).tts).not.toHaveProperty('defaultVoice');
  });
});

describe('describeLocalNative and admitLocalNative', () => {
  // Built after the outer `beforeEach` fills the store: at collection time the catalog is empty.
  let one: LocalNativeConfig;
  beforeEach(() => {
    one = built(buildLocalNative(forward, s(), shared()));
  });
  it('names the models a config uses', () => {
    expect(describeLocalNative(one)).toEqual({ asrModel: 'asr-a', translationModel: 'mt-a', ttsModel: 'tts-a' });
  });
  it('admits both legs', () => {
    expect(admitLocalNative({ speaker: one })).toBe(true);
    expect(admitLocalNative({ participant: one })).toBe(true);
    expect(admitLocalNative({ speaker: one, participant: one })).toBe(true);
  });
});

describe('speaker labels', () => {
  const card = (over: Partial<NativeModelInfo> = {}) => ({
    id: 'diar', name: 'Diar', kind: 'speakers', languages: [], recommended: true, tiers: [], order: 0, repo: 'r-diar', device: 'gpu', ...over,
  }) as unknown as NativeModelInfo;
  const factsWith = (catalog: Record<string, NativeModelInfo>, downloaded = true) => fakeNativeModels({
    resolve: (source, target, selections) => useNativeModelStore.getState().resolve(source, target, selections),
    catalog: () => catalog,
    sizes: () => SIZES,
    downloaded: (id) => downloaded && id === 'diar',
  });
  const speakers = (context: SessionContext, over: Partial<LocalNativeSettings> = {}, nativeModels = factsWith({ ...CATALOG, diar: card() })) =>
    built(buildLocalNative(context, s(over), shared({ nativeModels }))).asr.speakers;

  it("each side's switch decides its own leg: the other side's is on by default, the user's own is not", () => {
    expect([speakers(forward), speakers(reverse)]).toEqual([undefined, true]);
    expect([speakers(forward, { speakerLabelsMine: true }), speakers(reverse, { speakerLabelsMine: true })]).toEqual([true, true]);
    expect([speakers(forward, { speakerLabelsOther: false }), speakers(reverse, { speakerLabelsOther: false })]).toEqual([undefined, undefined]);
  });

  it('asks for none without the model: not in the catalog, or not downloaded', () => {
    expect(speakers(reverse, {}, factsWith(CATALOG))).toBeUndefined();
    expect(speakers(reverse, {}, factsWith({ ...CATALOG, diar: card() }, false))).toBeUndefined();
  });

  it('asks for none where they cannot run, whatever the switch says', () => {
    expect(speakers(reverse, {}, factsWith({ ...CATALOG, diar: card({ device: undefined }) }))).toBeUndefined();
    const onCpu = factsWith({ ...CATALOG, diar: card({ device: 'cpu' }) });
    expect([speakers(reverse, {}, onCpu), speakers(reverse, { asrDevice: 'cpu' }, onCpu)]).toEqual([true, undefined]);
    expect(speakers(reverse, {}, factsWith({ ...CATALOG, 'asr-a': { ...CATALOG['asr-a'], streaming: true }, diar: card() }))).toBeUndefined();
  });

  it("on the CPU, numbers one side of a session of both: the other side's, unless it cannot be", () => {
    const at = (device: string, over: Partial<LocalNativeSettings> = {}, run: Partial<SharedSettings> = {}) => [forward, reverse].map((context) =>
      built(buildLocalNative(context, s({ speakerLabelsMine: true, ...over }), shared({ nativeModels: factsWith({ ...CATALOG, diar: card({ device }) }), bothLegs: true, ...run }))).asr.speakers);
    expect(at('cpu')).toEqual([undefined, true]);
    expect(at('gpu')).toEqual([true, true]);
    expect(at('cpu', {}, { bothLegs: false })[0]).toBe(true);
    expect(at('cpu', { speakerLabelsOther: false })).toEqual([true, undefined]);
    // The other side is recognised by a streaming model, which cannot be numbered.
    const catalog = { ...CATALOG, 'asr-s': { ...CATALOG['asr-a'], id: 'asr-s', streaming: true }, diar: card({ device: 'cpu' }) };
    const nativeModels = { ...factsWith(catalog), resolve: (source: string) => ({ asr: { modelId: source === 'en' ? 'asr-s' : 'asr-a' }, translation: null, tts: null }) } as unknown as NativeModels;
    expect(at('cpu', {}, { nativeModels })).toEqual([true, undefined]);
  });

  it('says why a leg cannot have them, the machine first', () => {
    const streaming = { streaming: true };
    expect(speakersBlocked(card({ device: undefined }), 'cpu', streaming)).toBe('gpu');
    expect(speakersBlocked(card({ device: 'cpu' }), 'cpu', streaming)).toBe('asr_device');
    expect(speakersBlocked(card({ device: 'gpu' }), 'cpu', streaming)).toBe('streaming');
    expect(speakersBlocked(card({ device: 'gpu' }), 'cpu', undefined)).toBeNull();
  });
});
