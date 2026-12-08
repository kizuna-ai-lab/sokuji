// src/components/SetupWizard/providerPaths.ts
//
// The wizard asks "what do you have" (spec §1.2 step 2) and resolves the answer
// to a provider. Every list reads the registry: the managed path returned with
// Kizuna Soniox, the own-key one with Soniox (Stage 2).
import { Provider } from '../../types/Provider';
import type { ProviderType } from '../../types/Provider';
import type { AnyProvider } from '../../lib/provider/types';
import { providerIdFromStored } from '../../lib/session/storedSettings';
import { presentProviders } from '../../providers/registry';
import { localInferenceRetiring } from '../../providers/nameKey';
import { nativeRunsHere } from '../../lib/lineup/toNative';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { capabilitiesAlone, runsAlone } from '../../lib/plan/wholeUnit';
import type { UnitCapabilities } from '../../lib/run/types';
import type { ProviderPath, ScenarioId } from '../../lib/setup/types';
import { getScenario, providerFitForScenario } from '../../lib/setup/scenarios';
import type { ProviderFit, ScenarioPreset } from '../../lib/setup/scenarios';
export { lineUpOf } from './lineUpOf';

export interface ProviderOption {
  id: ProviderType;
  fit: ProviderFit;
}

/** The registry's default managed provider — the first present, in its order; null in a build that offers none. */
export function managedProvider(): ProviderType | null {
  const p = presentProviders().find((candidate) => candidate.kind === 'managed');
  return p ? (p.id as ProviderType) : null;
}

/** A unit's speech as the old descriptor's `textOnlyCapability`: the word the scenario fit and the pair sentence read. */
export function textOnlyCapabilityOf(speaking: Pick<UnitCapabilities, 'speech'>): 'always' | 'optional' | 'never' {
  return speaking.speech === 'always' ? 'never' : speaking.speech === 'never' ? 'always' : 'optional';
}

/** A provider's fit for a scenario: what its units that speak and transcribe say in a run on it alone. */
function fitOf(p: AnyProvider, preset: ScenarioPreset): ProviderFit {
  return providerFitForScenario(textOnlyCapabilityOf(capabilitiesAlone(p, 'speech')), preset, capabilitiesAlone(p, 'transcription').faceToFace);
}

/**
 * The registered provider a draft names, or undefined: one that runs a session by itself. A provider that only
 * translates is no answer to the wizard, whatever a record of the retired OpenAI Compatible, whose id it has, says.
 */
export function wizardProvider(id: string | null | undefined): AnyProvider | undefined {
  const registryId = providerIdFromStored(id);
  return registryId === null ? undefined : presentProviders().find((p) => p.id === registryId && runsAlone(p));
}

/** The paths the wizard offers: managed first when one is present (Kizuna Soniox), own key once an own-key provider is (Soniox), and offline. */
export function availablePaths(): ProviderPath[] {
  const present = presentProviders();
  const paths: ProviderPath[] = [];
  if (present.some((p) => p.kind === 'managed')) paths.push('managed');
  if (present.some((p) => p.kind === 'own-key')) paths.push('own-key');
  paths.push('offline');
  return paths;
}

export function providerFits(provider: ProviderType, scenario: ScenarioId): boolean {
  const p = wizardProvider(provider);
  return p !== undefined && fitOf(p, getScenario(scenario)).ok;
}


/** The registry's own-key providers that can run a session alone, in its order, each with its fit for the scenario — unfit ones greyed with the reason, never hidden. */
export function ownKeyOptions(scenario: ScenarioId): ProviderOption[] {
  const preset = getScenario(scenario);
  return presentProviders()
    .filter((p) => p.kind === 'own-key' && runsAlone(p))
    .map((p) => ({ id: p.id as ProviderType, fit: fitOf(p, preset) }));
}

/** Every managed provider the build registers, in its order (Kizuna Soniox first, the recommended one), each with its fit for the scenario. */
export function managedOptions(scenario: ScenarioId): ProviderOption[] {
  const preset = getScenario(scenario);
  return presentProviders()
    .filter((p) => p.kind === 'managed')
    .map((p) => ({ id: p.id as ProviderType, fit: fitOf(p, preset) }));
}

/** The first managed option, the recommended one, or null in a build that registers none. */
export function managedOption(scenario: ScenarioId): ProviderOption | null {
  return managedOptions(scenario)[0] ?? null;
}

/** The wizard path a provider sits on, or null when the wizard does not offer it. */
export function pathOf(provider: string): ProviderPath | null {
  const p = presentProviders().find((candidate) => candidate.id === provider);
  if (!p) return null;
  if (p.kind === 'managed') return 'managed';
  if (p.kind === 'own-key') return 'own-key';
  return offlineOptions().includes(p.id as ProviderType) ? 'offline' : null;
}

/**
 * The engine the no-key path sets up. Where the native engine is offered (the desktop app) the WASM/WebGPU one is no
 * longer updated (owner, 2026-12-09): the native engine, on a computer it runs on, as the native model store knows
 * this machine (`bundleStatus`). The WASM/WebGPU engine on a computer it cannot run on, before the engine was asked,
 * and wherever the native engine is not offered (the extension, the web).
 */
export function offlineOptions(bundleStatus: string = useNativeModelStore.getState().bundleStatus): ProviderType[] {
  return [localInferenceRetiring() && nativeRunsHere(bundleStatus) ? Provider.LOCAL_NATIVE : Provider.LOCAL_INFERENCE];
}

/**
 * The provider a Help re-run starts from for a stored one. Where the no-key path sets up the native engine in place of
 * the WASM/WebGPU one (owner, 2026-12-09), a setup or line-up on the WASM/WebGPU engine re-runs as the no-key path:
 * the people still on it are the ones the native engine is for, and a re-run that started blank would lose their
 * scenario too. Every other provider is itself.
 */
export function rerunProvider(provider: string): string {
  return provider === Provider.LOCAL_INFERENCE ? offlineOptions()[0] : provider;
}

/** The offline path's fit: its engine (`offlineOptions`) offers no face-to-face. */
export function offlineFit(scenario: ScenarioId): ProviderFit {
  const p = wizardProvider(offlineOptions()[0]);
  return p ? fitOf(p, getScenario(scenario)) : { ok: true };
}

/** Whether a stored setup's path and provider are still on offer, so a Help
 *  re-run may pre-fill them (1e-3 ruling 15). A record whose card is gone —
 *  a managed or own-key provider this build no longer registers — starts
 *  the re-run blank: seeded, the wizard would advance on the old provider
 *  and Finish into one this build lacks. */
export function offersRecord(record: { scenario: ScenarioId | null; providerPath: ProviderPath | null; provider: string }): boolean {
  const { scenario, providerPath, provider } = record;
  if (!scenario || !providerPath || !availablePaths().includes(providerPath)) return false;
  switch (providerPath) {
    case 'offline': return offlineOptions().includes(provider as ProviderType);
    case 'managed': return managedOptions(scenario).some((option) => option.id === provider);
    case 'own-key': return ownKeyOptions(scenario).some((option) => option.id === provider);
  }
}
