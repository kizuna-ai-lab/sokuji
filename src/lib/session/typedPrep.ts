// src/lib/session/typedPrep.ts
//
// The speaker's typed text at a run's start: where it goes (`typedRoute`), and the typed units it needs, made ready
// and built for the speaker leg alone, softly. Nothing here refuses the start: a typed unit that cannot be had turns
// typing off, or its voice, and says so once. The run (`run.ts`) hands it what it has read so far.
import type { SessionContext } from '../contract/adapter';
import { describeCause, reportWarning } from '../diagnostics/report';
import { typedProvidersIn } from '../plan/read';
import { typedRoute, type TypedRoute } from '../plan/typed';
import type { PlannedUnit } from '../plan/types';
import { isMissing, readCredentials } from '../provider/credentials';
import type { AnyProvider, Readiness } from '../provider/types';
import type { ModelOption, RunNotice, SharedSettings } from '../run/types';
import type { RunNoticeCode } from './codes';
import type { RunShape } from './types';

/** The speaker's typed text as the start prepared it. */
export interface TypedPrepared {
  /** Where typed text goes; null: nowhere, so the speaker takes none. */
  route: TypedRoute | null;
  /** The typed units' configs for the speaker leg, beside the plan's. */
  configs: ReadonlyMap<PlannedUnit, unknown>;
  /** The credentials of the typed units' providers that the plan's stages do not use, by provider id. */
  keys: ReadonlyMap<string, unknown>;
  /** Why typing is off, or typed text goes unspoken: said once on the speaker's conversation. */
  notice?: RunNotice;
}

/** What the run hands over. */
export interface TypedPrepInput {
  shape: RunShape;
  /** The speaker leg's context. */
  context: SessionContext;
  /** Each provider's models by id: the plan's are in already; a typed provider's are added once its check answers. */
  models: Map<string, readonly ModelOption[]>;
  /** What a unit's builders are handed, less which leg each builds (the run's `sharedOf`). */
  sharedOf(unit: PlannedUnit): Omit<SharedSettings, 'reversed'>;
  /** A provider's readiness check, as the run makes one: it rejects on the run's abort. */
  check(provider: AnyProvider): Promise<Readiness>;
  /** The run's: a check that rejects once it has aborted ends the start, and is no typed unit's failure. */
  signal: AbortSignal;
}

/**
 * Where the speaker's typed text goes, and the typed units it needs, built for the speaker leg alone. The route is
 * read on the shape's own accounts, as the typed-text box reads it. Each typed unit's provider that the plan's stages
 * do not use (`typedProvidersIn`) is made ready here (`readyTyped`); one of the plan's is ready already. A translator
 * that cannot be had turns typing off; a voice that cannot leaves typed text translated and not spoken; either is
 * said once (`notice`). Never refuses the start: only the run's own abort is thrown.
 */
export async function prepareTyped(input: TypedPrepInput): Promise<TypedPrepared> {
  const { shape: { plan, accounts }, context, sharedOf } = input;
  const configs = new Map<PlannedUnit, unknown>();
  const keys = new Map<string, unknown>();
  const route = typedRoute(plan, (p) => accounts[p.id]?.settings);
  if (route?.via !== 'own') return { route, configs, keys };
  const softly = new Set(typedProvidersIn(plan).map((p) => p.id));
  const { source, target } = context.direction;
  /** `planned` built for the speaker into `configs`, its provider's key into `keys`; or why it cannot be had. */
  const prepare = async (planned: PlannedUnit, stage: 'translation' | 'speech'): Promise<string | null> => {
    const { provider, unit } = planned;
    if (softly.has(provider.id) && !keys.has(provider.id)) {
      const ready = await readyTyped(provider, input);
      if (typeof ready === 'string') return ready;
      keys.set(provider.id, ready.key);
    }
    // The settings the shape froze: a typed provider has no `prepare` of the run's.
    const settings = accounts[provider.id]?.settings;
    try {
      // Asked on the capabilities themselves: a unit may read them through `this`.
      const can = unit.capabilities(settings);
      if (stage === 'translation' && can.translates?.(source, target) === false) return `it does not translate ${source} into ${target}`;
      if (stage === 'speech' && can.speaks?.(target) === false) return `it has no voice for ${target}`;
      // The translator speaks nothing; the voice speaks as the leg does. The speaker's direction is never reversed.
      const built = unit.build(stage === 'translation' ? { ...context, speech: false } : context, settings, { ...sharedOf(planned), reversed: () => false });
      if (typeof built?.refused === 'string') return built.refused;
      configs.set(planned, built);
      return null;
    } catch (error) {
      // A throw, not a refusal: the notice says it, and diagnostics keep it.
      reportWarning('SessionRunner', `The typed ${stage} unit of ${provider.id} could not be built: ${describeCause(error)}`, { cause: error, dedupeKey: `typed:build:${provider.id}:${stage}` });
      return describeCause(error);
    }
  };
  const untranslated = await prepare(route.translation, 'translation');
  if (untranslated !== null) {
    // Typing is off: the code says so, the message which unit and why.
    const notice: RunNotice = { code: 'typed_text_unavailable' satisfies RunNoticeCode, message: `${route.translation.provider.id} cannot translate typed text: ${untranslated}` };
    return { route: null, configs: new Map(), keys: new Map(), notice };
  }
  const voice = route.speech;
  if (voice === 'leg' || voice === null) return { route, configs, keys };
  // A speaker leg that does not speak opens no voice: none is prepared, and none is lost.
  if (!context.speech) return { route: { ...route, speech: null }, configs, keys };
  const unspoken = await prepare(voice, 'speech');
  if (unspoken === null) return { route, configs, keys };
  // Typed text is still translated, and shown; only its voice is off, a notice of its own.
  const notice: RunNotice = { code: 'typed_speech_unavailable' satisfies RunNoticeCode, message: `${voice.provider.id} cannot speak typed text: ${unspoken}` };
  return { route: { ...route, speech: null }, configs, keys, notice };
}

/**
 * A typed unit's provider that the plan's stages do not use, made ready for the run: its key, read from its own
 * account as the shape froze it, and its models, from its check; or why it cannot be. Only such a provider reaches
 * this (a typed unit of one of the plan's providers is ready with the plan), so the guard below covers those alone:
 * one that is managed, leased, or starts both legs is never made ready for typed text.
 */
async function readyTyped(p: AnyProvider, { shape, models, check, signal }: TypedPrepInput): Promise<{ key: unknown } | string> {
  if (p.kind === 'managed' || p.session?.acquire || p.session?.startBoth) return `${p.id} cannot be prepared for typed text`;
  // Not `accountOf`, which throws: a typed provider whose entry had not loaded has no account.
  const account = shape.accounts[p.id];
  if (!account) return `${p.id}'s settings had not loaded`;
  let key: unknown;
  try {
    key = readCredentials(p, account.settings, account.credentials, shape.auth);
  } catch (error) {
    reportWarning('SessionRunner', `The credentials of ${p.id}, a typed unit's provider, could not be read: ${describeCause(error)}`, { cause: error, dedupeKey: `typed:credentials:${p.id}` });
    return describeCause(error);
  }
  if (isMissing(key)) return key.missing;
  let readiness: Readiness;
  try {
    readiness = await check(p);
  } catch (error) {
    // The run's own abort ends the start as ever; any other failure of the check is the typed unit's alone.
    if (signal.aborted) throw error;
    reportWarning('SessionRunner', `The readiness check of ${p.id}, a typed unit's provider, failed: ${describeCause(error)}`, { cause: error, dedupeKey: `typed:check:${p.id}` });
    return describeCause(error);
  }
  if (readiness.state !== 'ready') return readiness.state === 'not-ready' ? readiness.reason : `readiness is ${readiness.state}`;
  models.set(p.id, readiness.models);
  return { key };
}
