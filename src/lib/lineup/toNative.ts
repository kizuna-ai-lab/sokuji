// src/lib/lineup/toNative.ts
//
// Where the native engine is offered, the WASM/WebGPU engine is no longer updated and its users are led to the native
// one (owner, 2026-12-09): a notice on the line-up page with a button that moves their stages to it, and a reminder at
// launch. Which stages that button moves is this one rule, pure, read by both: nothing is said where it would move
// nothing, so a notice never stays up with a button that does nothing.
import type { LegName } from '../conversation/types';
import { hasNativeTts } from '../local-inference/native/nativeCatalog';
import type { NativeModelInfo } from '../local-inference/native/nativeProtocol';
import type { LanguagePair } from '../run/types';
import { RUN_STAGES, type LineUp, type RunStage } from './types';

export interface ToNativeFacts {
  /** The native engine is offered here: the desktop app (`localInferenceRetiring`). */
  offered: boolean;
  /** This machine's native engine as the native model store knows it (`bundleStatus`). */
  bundleStatus: string;
  lineUp: Pick<LineUp, RunStage> | null;
  /** The native engine's models, as its sidecar lists them: empty until the engine is installed and has started. */
  catalog: Readonly<Record<string, NativeModelInfo>>;
  /** The languages the session's speech speaks into (`spokenLanguages`). */
  spoken: readonly string[];
}

/**
 * Whether the native engine can run on this machine: an engine is built for it, whether it is installed yet or not.
 * Not before the engine was asked ('unknown'), and never where none is built for the machine ('unsupported').
 */
export function nativeRunsHere(bundleStatus: string): boolean {
  return bundleStatus !== 'unknown' && bundleStatus !== 'unsupported';
}

/**
 * The languages the speech stage speaks into, for the legs a session runs: my side's translation in the target
 * language, the other side's in the source language. None while no pair is picked.
 */
export function spokenLanguages(pair: LanguagePair | null | undefined, legs: readonly LegName[]): string[] {
  if (!pair?.source || !pair.target) return [];
  return [...new Set(legs.map((leg) => (leg === 'participant' ? pair.source : pair.target)))];
}

/**
 * The stages on the WASM/WebGPU engine that the switch moves to the native one, in the line-up's order: every one,
 * except speech while the native engine is not known to have a voice for each language the session speaks into
 * (its catalog empty, or a language it has no voice for). None where the native engine is not offered or cannot run
 * on this machine.
 */
export function stagesToNative(f: ToNativeFacts): RunStage[] {
  const { lineUp } = f;
  if (!f.offered || !lineUp || !nativeRunsHere(f.bundleStatus)) return [];
  const catalog = f.catalog as Record<string, NativeModelInfo>;
  const voiced = Object.keys(catalog).length > 0 && f.spoken.length > 0 && f.spoken.every((language) => hasNativeTts(language, catalog));
  return RUN_STAGES.filter((stage) => lineUp[stage] === 'local_inference' && (stage !== 'speech' || voiced));
}
