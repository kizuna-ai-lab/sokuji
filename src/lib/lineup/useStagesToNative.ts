// src/lib/lineup/useStagesToNative.ts
//
// The stages of the line-up the switch to the native engine would move (`stagesToNative`), read from the stores: the
// line-up page's notice and the launch reminder both show while there is one (owner, 2026-12-09).
import { useEffect, useMemo } from 'react';
import { localInferenceRetiring } from '../../providers/nameKey';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { useProviderStore } from '../../stores/providerStore';
import type { RunStage } from './types';
import { spokenLanguages, stagesToNative } from './toNative';

export function useStagesToNative(): RunStage[] {
  const offered = useMemo(() => localInferenceRetiring(), []);
  const bundleStatus = useNativeModelStore((s) => s.bundleStatus);
  const catalog = useNativeModelStore((s) => s.catalog);
  const lineUp = useLineUpStore((s) => s.lineUp);
  const intent = useProviderStore((s) => s.intent);
  const legs = useProviderStore((s) => s.legs);
  // Whether this machine can run the native engine is asked of the desktop app once, when nothing asked it yet: no
  // word about switching to an engine this machine has none of. Asking starts no engine and downloads nothing.
  useEffect(() => {
    if (offered && useNativeModelStore.getState().bundleStatus === 'unknown') void useNativeModelStore.getState().refreshBundle();
  }, [offered]);
  return useMemo(
    () => stagesToNative({ offered, bundleStatus, lineUp, catalog, spoken: spokenLanguages(intent, legs) }),
    [offered, bundleStatus, lineUp, catalog, intent, legs],
  );
}
