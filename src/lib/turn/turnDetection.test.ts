import { describe, it, expect } from 'vitest';
import { getManifestEntry, type ModelManifestEntry } from '../local-inference/modelManifest';
import { TURN_DETECTION_DEFAULTS } from './turnDetectionSettings';
import { DETECTOR_WORKER_TYPES, detectorDeliveryOf, nativeTurnDetectionScope, turnDetectionOf, turnDetectionScope, type TurnDetectionLeg } from './turnDetection';

/** Compile-time: every detector worker type is a worker type the manifest has. */
const _typesExist: readonly NonNullable<ModelManifestEntry['asrWorkerType']>[] = DETECTOR_WORKER_TYPES;
void _typesExist;

const leg = (id: string, turns: 'auto' | 'manual'): TurnDetectionLeg => ({ entry: getManifestEntry(id), turns, task: 'transcribe', language: 'en' });

describe('turnDetectionOf', () => {
  it.each(['whisper-base-webgpu', 'cohere-transcribe-webgpu', 'cohere-transcribe-2-nano-webgpu', 'cohere-transcribe-2-webgpu', 'granite-speech', 'qwen3-asr-0.6b-webgpu', 'voxtral-mini-3b-webgpu', 'sensevoice-int8', 'moonshine-tiny-ja-quant', 'voxtral-mini-4b-webgpu'])('%s is shared', (id) => {
    expect(turnDetectionOf(getManifestEntry(id))).toBe('shared');
  });

  it('Voxtral 4B takes the audio with marks; every other shared model takes segments', () => {
    expect(detectorDeliveryOf(getManifestEntry('voxtral-mini-4b-webgpu'))).toBe('marks');
    for (const id of ['whisper-base-webgpu', 'sensevoice-int8', 'voxtral-mini-3b-webgpu']) {
      expect(detectorDeliveryOf(getManifestEntry(id))).toBe('segments');
    }
  });

  it('a streaming sherpa model is own and takes none', () => {
    expect(turnDetectionOf(getManifestEntry('stream-en-kroko'))).toBe('own');
  });

  it('an unknown model is own and takes none', () => {
    expect(turnDetectionOf(undefined)).toBe('own');
  });
});

describe('turnDetectionScope', () => {
  const td = TURN_DETECTION_DEFAULTS;

  it('shows the settings when any leg takes them, and offers Smart only through an automatic leg on a shared model', () => {
    expect(turnDetectionScope([leg('stream-en-kroko', 'auto'), leg('sensevoice-int8', 'auto')], td)).toMatchObject({ shown: true, smartOffered: true });
    expect(turnDetectionScope([leg('voxtral-mini-4b-webgpu', 'manual')], td)).toMatchObject({ shown: true, smartOffered: false });
    expect(turnDetectionScope([leg('stream-en-kroko', 'auto')], td)).toMatchObject({ shown: false, smartOffered: false });
    expect(turnDetectionScope([], td)).toMatchObject({ shown: false, smartOffered: false });
  });

  it('a manual speaker on Whisper offers Smart only through an automatic participant on Whisper', () => {
    expect(turnDetectionScope([leg('whisper-base-webgpu', 'manual'), leg('stream-en-kroko', 'auto')], td).smartOffered).toBe(false);
    expect(turnDetectionScope([leg('whisper-base-webgpu', 'manual'), leg('whisper-base-webgpu', 'auto')], td).smartOffered).toBe(true);
  });

  it('the Max speech note: 28.2 s for Whisper at 30 s with a 0.8 s pad, none at 20 s', () => {
    const whisper = leg('whisper-base-webgpu', 'auto');
    expect(turnDetectionScope([whisper], td).limitSeconds).toBe(28.2);
    expect(turnDetectionScope([whisper], { ...td, maxSpeech: 20 })).not.toHaveProperty('limitSeconds');
  });

  it('takes the smallest limit over the legs shown', () => {
    expect(turnDetectionScope([leg('whisper-base-webgpu', 'auto'), leg('moonshine-tiny-ja-quant', 'auto')], td).limitSeconds).toBe(8.2); // 9 s of segment less the 0.8 s pad
  });

  it('a model with no limit sets none', () => {
    expect(turnDetectionScope([leg('cohere-transcribe-webgpu', 'auto')], td)).not.toHaveProperty('limitSeconds');
    expect(turnDetectionScope([leg('cohere-transcribe-2-nano-webgpu', 'auto')], td)).not.toHaveProperty('limitSeconds');
    expect(turnDetectionScope([leg('cohere-transcribe-2-webgpu', 'auto')], td)).not.toHaveProperty('limitSeconds');
  });
});

describe('nativeTurnDetectionScope', () => {
  const td = TURN_DETECTION_DEFAULTS;

  it('is shown while a leg runs, offers Smart through an automatic one, and does not offer the pad (the sidecar keeps its own pre-roll)', () => {
    expect(nativeTurnDetectionScope(['auto'], td, 19)).toEqual({ shown: true, smartOffered: true, prePadApplies: false, limitSeconds: 19 });
    expect(nativeTurnDetectionScope(['manual'], td, 19)).toMatchObject({ shown: true, smartOffered: false, prePadApplies: false });
    expect(nativeTurnDetectionScope([], td, 19)).toMatchObject({ shown: false });
  });

  it('notes the cap only below the Max speech setting', () => {
    expect(nativeTurnDetectionScope(['auto'], { ...td, maxSpeech: 15 }, 19)).not.toHaveProperty('limitSeconds');
  });

  it('the shared panel of a model on the detector offers the pad', () => {
    expect(turnDetectionScope([leg('whisper-base-webgpu', 'auto')], td).prePadApplies).toBeUndefined();
  });
});
