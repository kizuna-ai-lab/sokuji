// src/lib/plan/transcribesAlone.ts
//
// Whether a provider can transcribe and do nothing else: a unit of it that occupies exactly the transcription stage.
// The line-up's "transcription only" option (owner, 2026-12-08) composes the transcriber alone, so only such a
// provider can be chosen for it.
import { TR } from '../lineup/types';
import type { AnyProvider } from '../provider/types';
import type { UnitDefinition } from '../run/types';
import { sameStages } from './types';
import { unitsOf } from './wholeUnit';

/** The provider's first unit that occupies exactly the transcription stage under `settings`, if it has one. */
export function transcriptionAloneUnit(p: AnyProvider, settings: unknown): UnitDefinition | undefined {
  const want = new Set(TR);
  return unitsOf(p).find((unit) => {
    const got = unit.occupies(settings, want);
    return got !== null && sameStages(got, want);
  });
}

/** Whether the provider can transcribe alone under its default settings. */
export function transcribesAlone(p: AnyProvider): boolean {
  return transcriptionAloneUnit(p, p.settings.defaults) !== undefined;
}
