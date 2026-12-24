// @vitest-environment node
/** The speaker-label model: where it runs, why a session has none, one load for both sides, and its card's files. */
import '../test/env';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { machine, type DeviceProfile, type Machine } from '../accel/machine';
import { SPEAKER_MODEL_ID, speakerModel } from '../catalog';
import { deleteModel } from '../models/remove';
import { downloadSpecs, modelSize } from '../models/specs';
import { modelStatus } from '../models/status';
import { useNative, type NativeModule } from '../native';
import { createState } from '../server';
import { cacheArtifact, freshHfHome } from '../test/hfFixture';
import { NativeDiarBackend, openSpeakers, placeSpeakers, restoreSpeakerSeams, speakerDevice, speakerSeams, type OpenedSpeakers } from './speakerModel';

const GIB = 2 ** 30;
const gpu = (kind: string, features: string[], known = true): DeviceProfile => ({
  index: 0, kind, name: `${kind}0`, description: kind, memTotal: 8 * GIB, known, features: new Set(features), driverName: '', driverVersion: '', deviceUuid: '', cpuFeatures: '',
});
const box = (device: DeviceProfile | null): Machine => machine({
  os: device?.kind === 'metal' ? 'Darwin' : 'Linux', arch: device?.kind === 'metal' ? 'arm64' : 'x86_64', cpuCores: 8, appleSilicon: device?.kind === 'metal',
  installed: new Set(['native_asr', 'native_diar']), fingerprint: 't', tcKinds: device ? ['cpu', device.kind] : ['cpu'],
  gpus: device ? [[device.kind, device.description, device.memTotal]] : [], devices: device ? [device] : [],
});
const CARD = box(gpu('vulkan', []));
const INTEGRATED = box(gpu('vulkan', ['uma']));
const APPLE = box(gpu('metal', ['uma', 'mtl_simdgroup_reduction']));
const NO_GPU = box(null);

describe('where the speaker model runs', () => {
  it('a graphics card, Apple\'s GPU, the CPU beside an integrated GPU, and nowhere without a GPU', () => {
    expect(placeSpeakers(CARD, 'vulkan')).toBe('vulkan');
    expect(placeSpeakers(CARD, 'cpu')).toBe('vulkan');
    expect(placeSpeakers(APPLE, 'metal')).toBe('metal');
    expect(placeSpeakers(INTEGRATED, 'vulkan')).toBe('cpu');
    expect(placeSpeakers(INTEGRATED, 'cpu')).toBeNull();
    expect(placeSpeakers(NO_GPU, 'cpu')).toBeNull();
  });
  it('a GPU the addon has no profile of is taken for an integrated one', () => {
    expect(placeSpeakers(box(gpu('vulkan', [], false)), 'vulkan')).toBe('cpu');
  });
  it('the catalog tells it for the best recognizer device', () => {
    expect([CARD, INTEGRATED, APPLE, NO_GPU].map(speakerDevice)).toEqual(['vulkan', 'cpu', 'metal', null]);
  });
});

describe('warming up the speaker model', () => {
  let fed: number[];
  const load = async (device: string) => {
    fed = [];
    const { artifact } = speakerModel()!.deployments[0];
    cacheArtifact(artifact);
    const stream = { feed: async (pcm: Float32Array) => { fed.push(pcm.length / 16000); return { processedMs: 0, turns: [] }; }, close() {} };
    useNative({ init() {}, devices: () => [{ index: 0, kind: device }], diarLoad: async () => ({ openStream: async () => stream, unload: async () => {} }) } as unknown as NativeModule, '');
    const backend = new NativeDiarBackend();
    await backend.load(artifact, device, 'q8_0');
    await backend.unload();
  };
  let restoreHome: () => void;
  beforeEach(() => { restoreHome = freshHfHome(); });
  afterEach(() => restoreHome());

  it('fills the 21 s speaker cache on a GPU, so no pipeline is left to compile in a session', async () => {
    await load('vulkan');
    expect(fed.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(30);
    expect(Math.max(...fed)).toBeLessThanOrEqual(3);   // each call has a deadline of its own
  });
  it('the CPU compiles nothing', async () => {
    await load('cpu');
    expect(fed).toEqual([]);
  });
});

describe('opening a speaker stream', () => {
  let loads: string[];
  let unloads: number;
  const backend = () => ({
    async openStream() { return { feed: async () => ({ processedMs: 0, turns: [] }), close() {} }; },
    async unload() { unloads += 1; },
  });
  beforeEach(() => {
    loads = [];
    unloads = 0;
    speakerSeams.probe = () => CARD;
    speakerSeams.cached = () => true;
    speakerSeams.loadMeasured = (async (plans: Array<{ device: string }>) => {
      loads.push(plans[0].device);
      return [backend(), plans[0], null, null];
    }) as unknown as typeof speakerSeams.loadMeasured;
  });
  afterEach(() => restoreSpeakerSeams());

  it('loads once for two sessions and unloads after the last', async () => {
    const state = createState();
    const a = await openSpeakers(state, 'vulkan') as OpenedSpeakers;
    const b = await openSpeakers(state, 'vulkan') as OpenedSpeakers;
    expect([a.device, b.device, loads]).toEqual(['vulkan', 'vulkan', ['vulkan']]);
    expect(a.stream).not.toBe(b.stream);
    await a.release();
    expect(unloads).toBe(0);
    await b.release();
    expect(unloads).toBe(1);
  });

  it('says why there are none, and never throws', async () => {
    const state = createState();
    speakerSeams.cached = () => false;
    expect(await openSpeakers(state, 'vulkan')).toMatchObject({ reason: 'missing' });
    speakerSeams.cached = () => true;
    speakerSeams.probe = () => NO_GPU;
    expect(await openSpeakers(state, 'cpu')).toMatchObject({ reason: 'unavailable' });
    speakerSeams.probe = () => CARD;
    speakerSeams.loadMeasured = async () => { throw new Error('out of memory'); };
    expect(await openSpeakers(state, 'vulkan')).toEqual({ reason: 'failed', message: 'out of memory' });
  });

  it('a stream that does not open gives the model back', async () => {
    speakerSeams.loadMeasured = (async (plans: unknown[]) => [{ ...backend(), openStream: async () => { throw new Error('no room'); } }, plans[0], null, null]) as unknown as typeof speakerSeams.loadMeasured;
    expect(await openSpeakers(createState(), 'vulkan')).toEqual({ reason: 'failed', message: 'no room' });
    await new Promise((r) => setTimeout(r, 0));
    expect(unloads).toBe(1);
  });
});

describe('the speaker model\'s files', () => {
  let cleanup: () => void;
  beforeEach(() => { cleanup = freshHfHome(); });
  afterEach(() => cleanup());

  it('downloads one file at its pinned commit, and is found and deleted like any card', async () => {
    const [{ artifact, revision }] = speakerModel()!.deployments;
    const file = 'Nemotron-3-Diarization-Q8_0.gguf';
    expect(downloadSpecs(SPEAKER_MODEL_ID).files).toEqual([['handy-computer/Nemotron-3-Diarization-gguf', file, revision]]);
    expect(modelSize(SPEAKER_MODEL_ID)).toBe(108_664_384);
    expect(modelStatus(SPEAKER_MODEL_ID)).toBe('absent');
    const { link } = cacheArtifact(artifact, 42);
    expect(await deleteModel(SPEAKER_MODEL_ID)).toBe(42);
    expect(fs.existsSync(link)).toBe(false);
  });
});
