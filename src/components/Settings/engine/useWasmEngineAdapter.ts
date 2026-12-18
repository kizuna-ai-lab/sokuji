import { useMemo } from 'react';
import { ALL_LOCAL_STAGES, unservedStages, type LocalStages } from '../../../lib/lineup/localStages';
import { useStoredLocalStages, useTranslateSide } from '../../../stores/lineUpStore';
import {
  useModelStore, useModelStatuses, useWebGPUAvailable, useDeviceFeatures,
} from '../../../stores/modelStore';
import { wasmCandidates } from '../../../lib/local-inference/selection/candidates.wasm';
import { directionKey, emptyDirection, type Stage } from '../../../lib/local-inference/selection/types';
import { getManifestEntry, getModelSizeMb } from '../../../lib/local-inference/modelManifest';
import { shortenModelName } from '../../../lib/local-inference/modelName';
import { languageNameFor } from './languageName';
import type { EngineAdapter } from './EngineTypes';
import type { LanguagePair } from '../../../lib/run/types';
import type { LocalInferenceSettings } from '../../../providers/localInference/settings';

/**
 * LocalInference's own `S`/`update`/pair (the new provider contract). Every
 * mount (`LocalInferenceEngine`, wired from both `SimpleSettings` and
 * `AdvancedSettings`) passes it; the old slice it once fell back to went with
 * the old descriptor (Stage 2 deletion, ruling 3).
 */
export interface WasmEngineAdapterOverride {
  settings: LocalInferenceSettings;
  update: (patch: Partial<LocalInferenceSettings>) => void;
  pair: LanguagePair;
  /** The participant leg would speak (#619): its direction shows a TTS slot too. */
  participantSpeaks?: boolean;
  /** My leg would speak; absent, it does. False: my direction shows no TTS slot either (owner, 2026-11-18). */
  speakerSpeaks?: boolean;
}

/** LOCAL_INFERENCE's EngineAdapter — resolve() for display, selections for writes. */
export function useWasmEngineAdapter(isSessionActive: boolean, override: WasmEngineAdapterOverride): EngineAdapter {
  const modelStatuses = useModelStatuses();
  const webgpuAvailable = useWebGPUAvailable();
  const deviceFeatures = useDeviceFeatures();

  const sourceLanguage = override.pair.source;
  const targetLanguage = override.pair.target;
  const selections = override.settings.selections;
  // Bing and Edge are providers of their own: the local list and its automatic picks never hold them. The line-up that
  // runs says which stages this machine serves; where none does (another provider runs alone), all of them (`null`
  // would let the resolver answer with Bing or Edge, a value the list does not offer).
  const storedStages = useStoredLocalStages();
  const stages: Readonly<LocalStages> = storedStages ?? ALL_LOCAL_STAGES;
  // A side that only transcribes runs its recognition model alone (spec 2026-12-12 per-side Translate §7.3).
  const mineTranslates = useTranslateSide('speaker');
  const theirsTranslates = useTranslateSide('participant');

  return useMemo<EngineAdapter>(() => {
    const speaker = directionKey(sourceLanguage, targetLanguage);
    const participant = directionKey(targetLanguage, sourceLanguage);
    const source = wasmCandidates({ modelStatuses, webgpuAvailable, deviceFeatures, withCloud: false });
    const split = (dir: string): [string, string] => {
      const i = dir.indexOf('→');
      return [dir.slice(0, i), dir.slice(i + 1)];
    };
    return {
      directions: [
        { dir: speaker, src: sourceLanguage, tgt: targetLanguage },
        { dir: participant, src: targetLanguage, tgt: sourceLanguage },
      ],
      resolved: (slot) => {
        const [src, tgt] = split(slot.dir);
        return useModelStore.getState().resolve(src, tgt, selections, stages)[slot.stage];
      },
      autoPick: (slot) => {
        const [src, tgt] = split(slot.dir);
        // Mask THIS slot's explicit pick so the resolver answers "what would
        // auto do" — with no explicit pick the mask is a no-op, so the auto
        // answer and the resolved answer agree by construction.
        const masked = {
          ...selections,
          [slot.dir]: { ...(selections[slot.dir] ?? emptyDirection()), [slot.stage]: { modelId: '' } },
        };
        return useModelStore.getState().resolve(src, tgt, masked, stages)[slot.stage]?.modelId ?? null;
      },
      // Short names on the engine surface (2026-08-23): full names stay in
      // the Library/Storage cards.
      displayName: (id) => {
        const entry = getManifestEntry(id);
        return entry ? shortenModelName(entry.name, entry.shortName) : id;
      },
      languageName: languageNameFor,
      readyCandidates: (slot) => {
        const [src, tgt] = split(slot.dir);
        // Filtered on `autoEligible` too (not just ready && hardwareOk):
        // dropping it would put every downloaded AST-capable ASR entry into
        // the translation slot's quick picker. Picking one whose id != the
        // currently-resolved ASR is immediately masked by guardAstCrossStage
        // (resolves back to auto + a note) — a click that visibly does the
        // opposite of what it says. That trap is exactly what the AST guard
        // exists to contain. AST stays reachable through the Library (the
        // full card flow), not this quick picker.
        return source.pool(slot.stage, src, tgt)
          .filter((c) => c.ready && c.hardwareOk && c.autoEligible)
          .map((c) => {
            const entry = getManifestEntry(c.id);
            return {
              id: c.id,
              name: entry ? shortenModelName(entry.name, entry.shortName) : c.id,
              sizeLabel: entry && !entry.isCloudModel ? `${getModelSizeMb(entry, deviceFeatures)} MB` : undefined,
            };
          });
      },
      select: async (slot, modelId) => {
        const current = selections[slot.dir] ?? emptyDirection();
        const nextDir = { ...current, [slot.stage]: { modelId } };
        const next = { ...selections, [slot.dir]: nextDir };
        if (!nextDir.asr.modelId && !nextDir.translation.modelId && !nextDir.tts.modelId) {
          delete next[slot.dir]; // all-auto directions carry no information
        }
        await override.update({ selections: next });
      },
      // A direction's TTS slot shows only while that leg speaks: the participant's (#619), and mine (owner, 2026-11-18).
      stagesFor: (_dir, isSpeaker): Stage[] => {
        const translates = isSpeaker ? mineTranslates : theirsTranslates;
        const speaks = isSpeaker ? override.speakerSpeaks !== false : Boolean(override.participantSpeaks);
        const shown: Stage[] = !translates ? ['asr'] : speaks ? ['asr', 'translation', 'tts'] : ['asr', 'translation'];
        // A stage another provider serves has no slot here: no model of this machine runs for it.
        const elsewhere = unservedStages(stages);
        return shown.filter((stage) => !elsewhere.includes(stage));
      },
      disabled: isSessionActive,
    };
  }, [sourceLanguage, targetLanguage, selections, modelStatuses, webgpuAvailable, deviceFeatures, override, isSessionActive, stages, mineTranslates, theirsTranslates]);
}
