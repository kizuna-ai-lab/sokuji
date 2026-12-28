// src/lib/textModel/listedModels.ts
//
// The text models each service last listed, by key: what "Automatic" polishing resolves from, at Start and in the hint
// that names the model. `textModelList` puts every list that comes here, whoever asked for it, so the two never differ.
// By a digest of the key, never the key: another key's list says nothing of this one's.

import { fingerprint } from './fingerprint';
import type { TextModelService } from './service';

const NONE: readonly string[] = [];
const listed = new Map<string, readonly string[]>();
const keyOf = (service: TextModelService, apiKey: string | undefined) => `${service}:${fingerprint([apiKey?.trim() ?? ''])}`;
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

export function listedModelIds(service: TextModelService, apiKey: string | undefined): readonly string[] {
  return listed.get(keyOf(service, apiKey)) ?? NONE;
}

export function rememberListedModels(service: TextModelService, apiKey: string | undefined, ids: readonly string[]): void {
  listed.set(keyOf(service, apiKey), ids);
  changed();
}

export function subscribeListedModels(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Grows with every list, for `useSyncExternalStore`. */
export function listedModelsVersion(): number {
  return version;
}

/** Forgets every list: a test starts from none. */
export function forgetListedModels(): void {
  listed.clear();
  changed();
}
