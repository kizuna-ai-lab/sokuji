/** What differs between what two tries ran with, or between a try and the settings now. */
import type { TryPlan } from './types';

type Value = string | number | boolean;
type Ran = Pick<TryPlan, 'stages' | 'stored' | 'described'>;

export interface Changes {
  /** The settings that have a name of their own, with what they were changed to. */
  named: readonly { id: string; to: Value; described: NonNullable<TryPlan['described']>[string] }[];
  /** Something else was changed: another setting of a service, or a language. */
  other: boolean;
}

/** Only of what both had: the settings of another service come and go with it, and no one changed them. */
export function changesBetween(was: Ran, now: Ran): Changes {
  const changed = new Map<string, Value | undefined>();
  for (const [owner, values] of Object.entries(now.stored ?? {})) {
    const before = was.stored?.[owner];
    // Each service keeps languages of its own.
    if (!before || (owner === LANGUAGES && now.stages.transcription !== was.stages.transcription)) continue;
    for (const key of new Set([...Object.keys(before), ...Object.keys(values)])) {
      if (before[key] !== values[key]) changed.set(`${owner}.${key}`, before[key] === undefined ? undefined : values[key]);
    }
  }
  const names = { ...was.described, ...now.described };
  const named = Object.keys(names).flatMap((id) => {
    const to = changed.get(id);
    return to === undefined ? [] : [{ id, to, described: names[id] }];
  });
  return { named, other: changed.size > named.length };
}

/** The owner of the pair in `TryPlan.stored`. */
export const LANGUAGES = 'languages';

/** Settings as `TryPlan.stored` has them: the members of one stored as an object each by itself, a list as one text. */
export function flat(settings: unknown): Record<string, Value> {
  const out: Record<string, Value> = {};
  const add = (key: string, value: unknown) => {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (value !== undefined) out[key] = JSON.stringify(value);
  };
  for (const [key, value] of Object.entries((settings ?? {}) as object)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) add(key, value);
    else for (const [member, its] of Object.entries(value)) add(`${key}.${member}`, its);
  }
  return out;
}
