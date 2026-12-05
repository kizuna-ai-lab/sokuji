/**
 * Edge's own settings: the voice each direction speaks in. The voices were the local provider's
 * (`voices[dir].edge`); `migrate` carries them over while Edge has stored nothing of its own. The speed is the
 * shared playback speed; a stored speed of either provider is never read.
 */
import type { MigrationInputs } from '../../lib/provider/types';

export interface EdgeSettings {
  /** An Edge voice (`ShortName`) by direction, keyed `directionKey(src, tgt)`. */
  voices: Record<string, string>;
}

export const EDGE_DEFAULTS: EdgeSettings = { voices: {} };

/** The local provider's storage keys Edge's values were kept under. */
export const LOCAL_VOICES_KEY = 'settings.localInference.voices';

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The table's entries that are a non-empty voice name; anything else is dropped. Undefined when none is left. */
function ownVoices(value: unknown): Record<string, string> | undefined {
  if (!isTable(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [dir, voice] of Object.entries(value)) if (typeof voice === 'string' && voice !== '') out[dir] = voice;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Each direction's `.edge` of the local provider's voice table. */
function localVoices(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isTable(value)) return out;
  for (const [dir, entry] of Object.entries(value)) {
    const edge = isTable(entry) ? entry.edge : undefined;
    if (typeof edge === 'string' && edge !== '') out[dir] = edge;
  }
  return out;
}

/**
 * Edge's own stored voices win. Where it has stored none, the voices are the local table's Edge voices. Whatever is
 * not a voice name is dropped.
 */
export function migrateEdgeSettings(_stored: Readonly<Record<string, unknown>>, inputs: MigrationInputs): EdgeSettings {
  const { legacy } = inputs;
  return {
    voices: ownVoices(legacy.voices) ?? localVoices(legacy[LOCAL_VOICES_KEY]),
  };
}
