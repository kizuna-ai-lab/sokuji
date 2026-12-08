// src/lib/lineup/useStagesToNative.ts
//
// The WASM/WebGPU engine no longer updated where the native one is offered (owner, 2026-12-09), read from the stores:
// whether the surfaces that lead to the native engine may say so on this machine, and the stages of the line-up the
// switch would move (`stagesToNative`), which the line-up page's notice and the launch reminder both show while there
// is one.
import { useEffect, useMemo, useState } from 'react';
import { localInferenceRetiring } from '../../providers/nameKey';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { useProviderStore } from '../../stores/providerStore';
import type { RunStage } from './types';
import { nativeRunsHere, spokenLanguages, stagesToNative } from './toNative';

/**
 * Whether the native engine is offered here, and this machine's engine as the native model store knows it. Where it
 * is offered and nothing has asked yet, the desktop app is asked once whether this machine has an engine built for
 * it: no word about switching to an engine it has none of. Asking starts no engine and downloads nothing. `answered`
 * once that is known, or once the asking ended without an answer (the status then stays unknown, and nothing is said).
 */
function useNativeOffered(): { offered: boolean; bundleStatus: string; answered: boolean } {
  const offered = useMemo(() => localInferenceRetiring(), []);
  const bundleStatus = useNativeModelStore((s) => s.bundleStatus);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!offered || useNativeModelStore.getState().bundleStatus !== 'unknown') return;
    let current = true;
    // `refreshBundle` settles either way: a failed asking leaves the status unknown.
    void useNativeModelStore.getState().refreshBundle().then(() => { if (current) setAsked(true); });
    return () => { current = false; };
  }, [offered]);
  return { offered, bundleStatus, answered: !offered || bundleStatus !== 'unknown' || asked };
}

/** Whether the native engine is offered and runs on this machine: where pointing from the older engine to it helps. */
export function useNativeRunsHere(): boolean {
  const { offered, bundleStatus } = useNativeOffered();
  return offered && nativeRunsHere(bundleStatus);
}

/**
 * The stages the switch to the native engine would move (`stagesToNative`), and whether the desktop app has said yet
 * whether the native engine runs on this computer: until it has, there are none, and the launch reminder waits.
 */
export function useLocalEngineFacts(): { stages: RunStage[]; answered: boolean } {
  const { offered, bundleStatus, answered } = useNativeOffered();
  const catalog = useNativeModelStore((s) => s.catalog);
  const lineUp = useLineUpStore((s) => s.lineUp);
  const intent = useProviderStore((s) => s.intent);
  const legs = useProviderStore((s) => s.legs);
  const stages = useMemo(
    () => stagesToNative({ offered, bundleStatus, lineUp, catalog, spoken: spokenLanguages(intent, legs) }),
    [offered, bundleStatus, lineUp, catalog, intent, legs],
  );
  return { stages, answered };
}

/** The stages the switch to the native engine would move: the line-up page's notice shows while there is one. */
export function useStagesToNative(): RunStage[] {
  return useLocalEngineFacts().stages;
}
