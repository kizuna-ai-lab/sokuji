// src/components/SetupWizard/lineUpOf.ts
//
// The line-up the wizard writes for a provider: its host's defaults (Plan 6,
// ruling 1). Its own module, reading only the catalog, so Finish's writer
// stays testable without the providers' import graph.
import { caps, freeLineUp, hostDefaults } from '../../lib/lineup/catalog';
import type { LineUp, RunStage } from '../../lib/lineup/types';

export function lineUpOf(provider: string): Pick<LineUp, RunStage> {
  // The no-key path's native engine keeps the free line-up's shape: its recognition, Bing and Edge (owner, 2026-12-09).
  if (provider === 'local_native') return freeLineUp('local_native');
  return hostDefaults(caps(provider)?.host ?? provider);
}
