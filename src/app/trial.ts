/**
 * The page's latency trial: the one trial session over the app's own ports, sharing with the page's session what may
 * exist once — the microphone, the account, the local models — and nothing else: a try reaches no device to play on,
 * no History, no notes and none of a session's analytics. It sends one event of its own, `latency_trial`.
 */
import { routesFor } from '../lib/audio/routes';
import { createAppRouting } from '../lib/audio/appAudio';
import { openAppSource } from '../lib/audio/appCapture';
import { createStretchWorker } from '../lib/audio/speed/stretch/stretchWorker';
import type { RoutingSource } from '../lib/audio/playback';
import type { AnalyticsEvents } from '../lib/analytics';
import type { LegName } from '../lib/conversation/types';
import { describeCause, reportWarning } from '../lib/diagnostics/report';
import { RUN_STAGES, type RunStage } from '../lib/lineup/types';
import { accountOf, capabilitiesOf, legTranslates, planForLeg, providersIn, transcriptionAccount, unitFor } from '../lib/plan/read';
import { planFromStores } from '../lib/plan/fromStores';
import { usePresetStore } from '../lib/presets/store';
import { appTrack } from './appTrack';
import { currentAuth } from './currentAuth';
import { closed } from './occupied';
import { memoizePunctuator } from './punctuation';
import { appParticipantSpeech, appSpeed, ensureReadyFromStores, faceToFaceFromStores, legsFor, persistIfUnchanged, planRefusalFromStores, readShapeFromStores, runPlanFromStores, translateSidesForStores } from '../lib/session/appShape';
import type { OpenSource } from '../lib/session/source';
import { legSpeaks, type Refusal } from '../lib/session/shape';
import type { RunShape } from '../lib/session/types';
import { baseLang } from '../lib/segmentation/sentenceEnd';
import { flat, LANGUAGES } from '../lib/trial/changes';
import { numbersOf } from '../lib/trial/numbers';
import { listedSettings, polishes, settingId, storedAt, tunableSettings, type TunableSetting } from '../lib/trial/sharedSettings';
import { createTrialSession, type TrialSession } from '../lib/trial/session';
import { buildTimeline } from '../lib/trial/timeline';
import type { Recording, Try, TryPlan } from '../lib/trial/types';
import { onThisComputer } from '../lib/textModel/address';
import useAudioStore from '../stores/audioStore';
import { localModels } from '../stores/localModels';
import { nativeModels } from '../stores/nativeModels';
import { useSettingsStore } from '../stores/settingsStore';
import { useTurnModeStore } from '../stores/turnModeStore';
import { getEnvironment } from '../utils/environment';
import { prepareSpeechOptimize } from './loadStores';
import { createBrowserNetwork } from './network';
import { getAppSession, walletStaleAfter, type AppSession } from './session';

/** What the sound of a recording depends on, in the order of its stamp. */
const RECORDING_FACTS = ['language', 'source', 'noise-suppression', 'echo-cancellation'] as const;
export type RecordingFact = (typeof RECORDING_FACTS)[number];

export type TrialRefusal =
  | { code: 'session' | 'muted' | 'transcribes-only' | 'face-to-face' | 'needs-presses' }
  /** `changed`: what is no longer as it was when the recording was made, the first of them. */
  | { code: 'stale-recording'; changed: RecordingFact }
  | { code: 'start'; notice: Refusal };

export interface AppTrial extends TrialSession {
  /** Why `side` cannot be tried now, or null; see `trialRefusal`. */
  refusal(side: LegName): TrialRefusal | null;
  /** A hint changed `setting`: the next try's event names it, if it still `stands` then. */
  hintApplied(setting: TunableSetting, stands: () => boolean): void;
}

/** Start is off with no reason of its own yet: a check under way, settings still loading, a preset half applied. */
const PENDING: Refusal = { code: 'readiness_pending', message: 'The services are still being checked.' };

const mutedOn = (side: LegName): boolean => {
  const { isMicMuted, isParticipantMuted } = useAudioStore.getState();
  return side === 'speaker' ? isMicMuted : isParticipantMuted;
};

/** `RECORDING_FACTS` as they are now: the language spoken, where the sound comes from, and how the microphone is cleaned. */
function stampOf(side: LegName): string {
  const audio = useAudioStore.getState();
  const found = planFromStores();
  const pair = found.state === 'ready' ? transcriptionAccount(found).pair : null;
  const language = side === 'speaker' ? pair?.source : pair?.target;
  return JSON.stringify([
    language ? baseLang(language) : null,
    ...(side === 'speaker'
      ? [audio.selectedInputDevice?.deviceId ?? null, audio.noiseSuppressionMode, audio.echoCancellationMode]
      : [audio.selectedParticipantSource?.deviceId ?? null]),
  ]);
}

/** The first fact in which two stamps differ; null: none. */
function changedFact(before: string, now: string): RecordingFact | null {
  const [was, is] = [before, now].map((stamp) => JSON.parse(stamp) as unknown[]);
  return RECORDING_FACTS.find((_, i) => (was[i] ?? null) !== (is[i] ?? null)) ?? null;
}

/** 'provider:unit' for each stage this side runs, '' for one it does not. */
function stagesIn(shape: RunShape, side: LegName): TryPlan['stages'] {
  const plan = planForLeg(shape, side);
  return Object.fromEntries(RUN_STAGES.map((stage): [RunStage, string] => {
    const planned = unitFor(plan, stage);
    return [stage, planned ? `${planned.provider.id}:${planned.unit.id}` : ''];
  })) as Record<RunStage, string>;
}

/** What is stored now of everything a try of this side runs with, and what the latency settings in it are called; see `TryPlan.stored`. */
function storedIn(shape: RunShape, side: LegName): Required<Pick<TryPlan, 'stored' | 'described'>> {
  const stored: Record<string, Record<string, string | number | boolean>> = { [LANGUAGES]: flat(shape.pair) };
  for (const provider of providersIn(planForLeg(shape, side))) stored[provider.id] = flat(accountOf(shape, provider).settings);
  const described: Record<string, Pick<TunableSetting, 'labelKey' | 'values'>> = {};
  for (const { setting } of listedSettings(shape, side)) {
    const { owner, key } = storedAt(setting);
    if (setting.owner.kind === 'turn-detection') stored[owner] ??= flat(shape.shared.turnDetection);
    (stored[owner] ??= {})[key] = setting.value;
    described[`${owner}.${key}`] = { labelKey: setting.labelKey, values: setting.values };
  }
  const { optimizeModel: model } = shape;
  // By its service, so that another one, which is named, is not another model too. Never the whole target: it holds the key.
  if (model && polishes(shape, side)) stored[`polish:${useSettingsStore.getState().optimizeSpeechProvider}`] = flat({ prompt: shape.optimizePrompt, ...('model' in model ? { model: model.model, reasoning: model.reasoning } : {}) });
  return { stored, described };
}

function describeWith(routing: RoutingSource): (shape: RunShape, side: LegName) => TryPlan {
  return (shape, side) => {
    const plan = planForLeg(shape, side);
    const transcriber = capabilitiesOf(shape, 'transcription', side);
    const translates = legTranslates(shape, side);
    const here = Object.fromEntries(RUN_STAGES.map((stage) => [stage, unitFor(plan, stage)?.provider.kind === 'local'])) as Record<RunStage, boolean>;
    const tunable = tunableSettings(shape, side);
    const settings: Record<string, string | number | boolean> = { playbackSpeedMode: appSpeed.read().mode };
    for (const setting of tunable) settings[settingId(setting)] = setting.value;
    return {
      stages: stagesIn(shape, side),
      here,
      tunes: [...new Set(tunable.map((t) => t.governs))],
      tunesRelease: tunable.some((t) => t.whileHeld === 'release'),
      streams: transcriber.streams ?? transcriber.boundaries === 'silence',
      // A voice that no route carries is made and never heard: waiting for it would only make the try longer.
      speaks: translates && legSpeaks(capabilitiesOf(shape, 'speech', side), side, shape) && routesFor(routing.get(), false).some((edge) => edge.from === side && edge.gain > 0),
      polish: polishes(shape, side),
      turnMode: shape.turnMode,
      settings,
      ...storedIn(shape, side),
    };
  };
}

/** What the analytics learn of a finished try. Every value is named here, so that nothing said in it can come along. */
function eventOf(t: Try, recording: Recording, replay: boolean, hintApplied: string | null): AnalyticsEvents['latency_trial'] {
  const timeline = buildTimeline(t, recording);
  const { firstMs, averageMs, afterStopMs, cuts } = numbersOf(timeline);
  const whole = (ms: number | null) => (ms === null ? null : Math.round(ms));
  return {
    providers: Object.fromEntries(RUN_STAGES.map((stage) => [stage, t.plan.stages[stage].split(':')[0]])) as Record<RunStage, string>,
    side: t.side,
    turn_mode: t.plan.turnMode,
    kind: timeline.kind,
    recording: replay ? 'repeat' : 'new',
    first_ms: whole(firstMs),
    average_ms: whole(averageMs),
    after_stop_ms: whole(afterStopMs),
    cuts,
    end: t.end,
    ...(hintApplied !== null ? { hint_applied: hintApplied } : {}),
  };
}

/** Builds the trial over a session's ports, and joins it: from then on each keeps the other from starting. */
export function createAppTrial(session: AppSession): AppTrial {
  const { occupancy, shared } = session;
  const platform = getEnvironment();
  const routing = createAppRouting(platform);
  const { runtime } = session.punctuation;
  /**
   * Its own memo over the app's one model, and a new one for every try: an answer kept from the try before would come
   * at once and make the same line-up look faster. Nothing here counts as the session's.
   */
  const freshPunctuator = () => memoizePunctuator((lang, text) => runtime.punctuate(lang, text).then((r) => r?.text ?? null));
  let punctuate = freshPunctuator();
  const source: OpenSource = (leg, signal) => openAppSource(leg, signal, platform);

  const trial = createTrialSession({
    clock: shared.clock,
    platform,
    network: createBrowserNetwork(),
    prepareShape: (clock, signal) => prepareSpeechOptimize(session.auth(), clock, signal),
    readShape: () => (shared.refused() ? null : readShapeFromStores(session.auth())),
    planRefusal: () => (shared.refused() ? null : planRefusalFromStores()),
    ensureReady: ensureReadyFromStores,
    persistIfUnchanged,
    participantSpeech: appParticipantSpeech,
    speed: appSpeed,
    openSource: shared.capture(source),
    punctuate: (lang, text) => punctuate(lang, text),
    // Not `punctuation.ready()`: that answer is the one the session's own start reports.
    punctuationReady: () => runtime.enabled,
    localModels,
    nativeModels,
    newSessionId: shared.newSessionId,
    routing,
    stretcher: () => createStretchWorker(),
    stamp: stampOf,
    describe: describeWith(routing),
  });
  // A muted source delivers nothing, and the recording would be shorter than the time that passed: muting ends it.
  let recorded: LegName = 'speaker';
  const endWhenMuted = () => {
    if (trial.state.getState().phase === 'recording' && mutedOn(recorded)) trial.finishRecording();
  };
  useAudioStore.subscribe(endWhenMuted);
  trial.state.subscribe((now, before) => { if (now.phase !== before.phase) endWhenMuted(); });

  // A try spends the account's balance as a session does: read it again once the run has closed and its lease is
  // back, an abandoned one's too.
  let wentLive = false;
  trial.runner.state.subscribe((now, before) => {
    if (now.phase === 'running') wentLive = true;
    if (now.phase !== 'idle' || before.phase === 'idle') return;
    const spent = wentLive;
    wentLive = false;
    if (spent || walletStaleAfter(now.lastEnd)) void closed(trial.runner).then(shared.refetchQuota);
  });

  // Each finished try once, as soon as it is kept. What is kept may change later without a new try.
  let applied: { id: string; stands(): boolean } | null = null;
  let sentId = 0;
  trial.state.subscribe(({ tries, recordings }, before) => {
    const t = tries[tries.length - 1];
    if (tries === before.tries || !t || t.id <= sentId) return;
    sentId = t.id;
    const made = applied;
    applied = null;
    const recording = recordings.find((r) => r.id === t.recordingId);
    if (!recording) return;
    try {
      const hint = made?.stands() ? made.id : null;
      appTrack('latency_trial', eventOf(t, recording, trial.attempt()?.replay === true, hint));
    } catch (error) {
      reportWarning('Trial', `A try could not be counted: ${describeCause(error)}`, { cause: error, dedupeKey: 'trial:analytics' });
    }
  });

  const startRefusal = (): Refusal | null => {
    if (usePresetStore.getState().busy) return PENDING;
    const { canStart, idle } = session.subtitle.get();
    if (canStart) return null;
    if (idle.kind !== 'unready') return PENDING;
    return { code: idle.code ?? 'not_ready', message: idle.message, ...(idle.params ? { params: idle.params } : {}) };
  };

  /** What keeps `side` from being recorded. */
  const recordRefusal = (side: LegName): TrialRefusal | null => {
    if (occupancy.sessionHolds()) return { code: 'session' };
    if (occupancy.get() === 'trial' && !occupancy.trialCloses()) return null;
    if (faceToFaceFromStores()) return { code: 'face-to-face' };
    const found = runPlanFromStores();
    if (found && !legsFor(useAudioStore.getState().mode).includes(side)) return { code: 'start', notice: { code: 'no_legs', message: 'The audio mode does not run this side.' } };
    if (found && !legTranslates({ ...found, translateSides: translateSidesForStores() }, side)) return { code: 'transcribes-only' };
    if (mutedOn(side)) return { code: 'muted' };
    const notice = startRefusal();
    return notice ? { code: 'start', notice } : null;
  };

  const refusal = (side: LegName): TrialRefusal | null => {
    const why = recordRefusal(side);
    if (why || occupancy.get() === 'trial') return why;
    const { recording } = trial.state.getState();
    if (recording?.side !== side) return null;
    if (side === 'speaker' && useTurnModeStore.getState().turnMode !== 'auto' && recording.presses.length === 0) return { code: 'needs-presses' };
    const changed = changedFact(recording.stamp, stampOf(side));
    return changed ? { code: 'stale-recording', changed } : null;
  };

  const app: AppTrial = {
    ...trial,
    async record(side) {
      if (occupancy.get() === 'trial' || recordRefusal(side)) return;
      recorded = side;
      punctuate = freshPunctuator();
      await trial.record(side);
    },
    async again() {
      const { recording } = trial.state.getState();
      if (!recording || occupancy.get() === 'trial' || refusal(recording.side)) return;
      punctuate = freshPunctuator();
      await trial.again();
    },
    abandon() {
      trial.abandon();
      occupancy.recheck();
    },
    clear() {
      trial.clear();
      applied = null;
      occupancy.recheck();
    },
    refusal,
    hintApplied(setting, stands) {
      applied = { id: settingId(setting), stands };
    },
  };
  occupancy.join(app);
  return app;
}

let trial: AppTrial | null = null;

/** The page's one trial, built on the first call over the page's session. */
export function getAppTrial(): AppTrial {
  trial ??= createAppTrial(getAppSession());
  return trial;
}

/**
 * Why `side` cannot be tried now; null when it can, and while a try runs. `needs-presses` and `stale-recording` are
 * about the kept recording alone: it cannot be replayed, while a new one can be made.
 */
export function trialRefusal(side: LegName): TrialRefusal | null {
  return getAppTrial().refusal(side);
}

/** The sides a trial can choose from now: those the audio mode runs and the line-up translates; while the plan is not known, those the mode runs. */
export function trialSides(): readonly LegName[] {
  const legs = legsFor(useAudioStore.getState().mode);
  const found = runPlanFromStores();
  if (!found) return legs;
  const shape = { ...found, translateSides: translateSidesForStores() };
  return legs.filter((side) => legTranslates(shape, side));
}

/** What a try of one side would run with now. */
export interface TrialNow extends Required<Pick<TryPlan, 'stages' | 'turnMode' | 'stored' | 'described'>> {
  settings: readonly TunableSetting[];
  /** 'twice': both sides are open, each on a connection of its own. */
  billed: 'no' | 'once' | 'twice';
}

/** Whether a side's run is paid for: a service of the user's own account or ours, or a text model that polishes away from here. */
function legBilled(shape: RunShape, leg: LegName): boolean {
  if (providersIn(planForLeg(shape, leg)).some(({ kind }) => kind === 'own-key' || kind === 'managed')) return true;
  const { optimizeModel } = shape;
  return polishes(shape, leg) && optimizeModel !== undefined && !('baseUrl' in optimizeModel && optimizeModel.baseUrl !== undefined && onThisComputer(optimizeModel.baseUrl));
}

/**
 * Whether both sides go over one connection: chosen, in a service that offers it, where it also translates what it
 * hears and the two sides ask for the same. Otherwise each side opens its own, whatever the setting says.
 */
function oneConnection(shape: RunShape): boolean {
  // The services that can carry both sides at once name the choice so.
  const { bothModeSharedSession: chosen } = (transcriptionAccount(shape).settings ?? {}) as { bothModeSharedSession?: unknown };
  const { transcription, translation } = shape.plan.byStage;
  return (chosen === true || (chosen !== undefined && shape.faceToFace === true))
    && translation?.provider.id === transcription.provider.id
    && legTranslates(shape, 'speaker') === legTranslates(shape, 'participant');
}

/** Null while the plan is not known, or for a side it does not run. */
export function trialNow(side: LegName): TrialNow | null {
  const shape = readShapeFromStores(currentAuth() ?? { signedIn: false, getToken: async () => null });
  if (!shape?.legs.includes(side)) return null;
  const paid = shape.legs.filter((leg) => legBilled(shape, leg)).length;
  return {
    stages: stagesIn(shape, side),
    turnMode: shape.turnMode,
    settings: tunableSettings(shape, side),
    ...storedIn(shape, side),
    billed: paid === 0 ? 'no' : paid === 1 || oneConnection(shape) ? 'once' : 'twice',
  };
}
