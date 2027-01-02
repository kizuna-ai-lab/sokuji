/**
 * One change worth making after a try, from its timeline: the longest wait the user can shorten, and how; with none,
 * the longest that another service might. Nothing here knows a service by name; what a setting does is what its unit
 * says it governs. The same tries give the same hint.
 */
import { RUN_STAGES, type RunStage } from '../lineup/types';
import type { LatencyGoverns, LatencySetting } from '../run/types';
import { settingId, type TunableSetting } from './sharedSettings';
import type { Block, LaneId, Timeline } from './timeline';
import type { Try } from './types';

export type Hint =
  | { kind: 'setting'; purpose: 'sooner' | 'whole-sentences'; lane: LaneId; meanMs: number; setting: TunableSetting; to: string | number | boolean }
  | { kind: 'speak'; why: 'shorter-sentences' | 'let-go-sooner'; meanMs: number | null }
  | { kind: 'other-service'; stage: RunStage | 'all'; meanMs: number };

interface Tried { try: Try; timeline: Timeline; hint: Hint | null }

/** A shorter wait, on average, is not worth a change. */
const WORTH_MS = 300;
/** A lane that shrank by less did not shrink. */
const SHRANK_MS = 200;

// ---- The waits of a timeline ----

/** What one hint can shorten: what a kind of setting governs, the user's own hold, the queue, or the work of a stage. */
type WaitId = Exclude<LatencyGoverns, 'translate' | 'speed'> | 'release' | 'queue' | RunStage | 'all';
/** The order of waits that are equally long. */
const WAITS: readonly WaitId[] = ['release', 'cut', 'wait', 'queue', 'polish', 'transcription', 'translation', 'speech', 'all'];

interface Wait { id: WaitId; lane: LaneId; sumMs: number; meanMs: number }
const longestFirst = (a: Wait, b: Wait) => b.sumMs - a.sumMs || WAITS.indexOf(a.id) - WAITS.indexOf(b.id);
interface Waits {
  /** Longest first. */
  waits: readonly Wait[];
  /** How long a finished translation waited to be played: the part of the queue a faster voice shortens. */
  playing: Wait | null;
}

/** Whose work a lane is. */
const WORK: Readonly<Partial<Record<LaneId, RunStage | 'all'>>> = { recognise: 'transcription', understand: 'translation', translate: 'translation', voice: 'speech', wait: 'speech', service: 'all' };

function waitIdOf({ lane, part, governs }: Block): WaitId | null {
  if (part === 'cut-wait' && governs === 'cut') return 'cut';
  if (lane === 'wait' && governs === 'wait') return 'wait';
  if (lane === 'queue' || lane === 'polish') return lane;
  return WORK[lane] ?? null;
}

/** The rows that were understood: what a mean is over. */
const rowsOf = (t: Timeline): number => t.rows.filter((row) => row.source.trim() !== '' || row.spokenToMs !== null).length;

function waitsOf(t: Timeline): Waits {
  const sums = new Map<WaitId, { lane: LaneId; sumMs: number }>();
  const add = (id: WaitId, lane: LaneId, ms: number) => {
    const at = sums.get(id) ?? { lane, sumMs: 0 };
    at.sumMs += Math.max(0, ms);
    sums.set(id, at);
  };
  const releases = new Map(t.cuts.filter((c) => c.kind === 'release').map((c) => [c.row, c.atMs]));
  for (const { ref, spokenToMs } of t.rows) {
    const atMs = releases.get(ref);
    if (atMs !== undefined && spokenToMs !== null) add('release', 'speech', atMs - spokenToMs);
  }
  let playing = 0;
  for (const block of t.blocks) {
    const id = waitIdOf(block);
    if (id === null) continue;
    const releasedAt = block.part === 'cut-wait' && block.row !== undefined ? releases.get(block.row) : undefined;
    // Until the release it was the user's wait, counted above.
    const fromMs = releasedAt === undefined ? block.fromMs : Math.max(block.fromMs, releasedAt);
    add(id, block.lane, block.toMs - fromMs);
    if (block.part === 'before-playing') playing += block.toMs - block.fromMs;
  }
  const rows = Math.max(1, rowsOf(t));
  const waits = [...sums].map(([id, { lane, sumMs }]): Wait => ({ id, lane, sumMs, meanMs: sumMs / (id === 'release' ? Math.max(1, releases.size) : rows) }));
  return { waits: waits.sort(longestFirst), playing: playing > 0 ? { id: 'queue', lane: 'queue', sumMs: playing, meanMs: playing / rows } : null };
}

const cutsInside = (t: Timeline): number => t.cuts.filter((c) => c.kind === 'service' && c.midSentence).length;

// ---- How far to move a setting ----

/** Half the way from `value` to `end`, on the step and at least one of them; null at the end. */
function halfway(value: number, end: number, { min, max, step }: { min: number; max: number; step: number }): number | null {
  const from = Math.min(max, Math.max(min, value));
  const toward = Math.sign(end - from);
  const onStep = (index: number) => Number(Math.min(max, Math.max(min, min + index * step)).toFixed(6));
  const indexOf = (x: number) => (x - min) / step;
  // The small part keeps a half a half: 0.1 is not exact.
  let to = onStep(Math.floor(indexOf((from + end) / 2) + 0.5 + 1e-6));
  if ((to - from) * toward < step / 2) to = onStep(toward > 0 ? Math.floor(indexOf(from) + 1e-6) + 1 : Math.ceil(indexOf(from) - 1e-6) - 1);
  return (to - from) * toward > 1e-6 ? to : null;
}

/** The next value of a setting toward its fast end, or its slow one; null when it is there, or holds a value it does not list. */
function nextValue({ values, faster, value }: Pick<LatencySetting, 'values' | 'faster'> & Pick<TunableSetting, 'value'>, toward: 'fast' | 'slow'): string | number | boolean | null {
  if (values.kind === 'choice') {
    const at = values.slowToFast.indexOf(value);
    return at < 0 ? null : values.slowToFast[at + (toward === 'fast' ? 1 : -1)] ?? null;
  }
  if (typeof value !== 'number') return null;
  const to = halfway(value, (faster === 'higher') === (toward === 'fast') ? values.max : values.min, values);
  return to === value ? null : to;
}

// ---- What was hinted before ----

/** What a hint is, whatever value it asked for: one that did not help is not given again. */
function hintKey(hint: Hint): string {
  if (hint.kind === 'setting') return `${hint.purpose}:${settingId(hint.setting)}`;
  return hint.kind === 'speak' ? hint.why : hint.stage;
}

/** What a hint was meant to shorten; null: nothing in particular. */
function aimOf(hint: Hint): WaitId | null {
  if (hint.kind === 'other-service') return hint.stage;
  if (hint.kind === 'speak') return hint.why === 'let-go-sooner' ? 'release' : hint.meanMs === null ? null : 'queue';
  const { governs } = hint.setting;
  return governs === 'speed' ? 'queue' : governs === 'translate' ? 'translation' : governs;
}

/** Whether a setting was moved from `s.value` the way a hint asked: as far or not, but never the other way. */
function movedToward(s: TunableSetting, to: TunableSetting['value'], then: TunableSetting['value'] | undefined): boolean {
  if (then === to) return true;
  const { values } = s;
  const placeOf = (v: TunableSetting['value'] | undefined) => (values.kind === 'choice' ? values.slowToFast.indexOf(v as string) : typeof v === 'number' ? v : NaN);
  const [from, asked, ran] = [s.value, to, then].map(placeOf);
  if (values.kind === 'choice' && ran < 0) return false;
  return (asked - from) * (ran - from) > 0;
}

/** Whether `then` ran as the hint after `t` asked. */
function took(hint: Hint, t: Try, then: Try): boolean {
  // The same recording says the same words and holds the key as long: only a new one speaks otherwise.
  if (hint.kind === 'speak') return then.recordingId !== t.recordingId;
  if (then.recordingId !== t.recordingId) return false;
  // Another line-up records no value for it.
  if (hint.kind === 'setting') return movedToward(hint.setting, hint.to, then.plan.settings[settingId(hint.setting)]);
  const stages = hint.stage === 'all' ? RUN_STAGES : [hint.stage];
  return stages.some((stage) => then.plan.stages[stage] !== t.plan.stages[stage]);
}

/** The hints that were taken and did not help the recording of the last try, and whether one of them asked it for whole sentences. */
function learned(tried: readonly Tried[]): { spent: ReadonlySet<string>; wholeSentences: boolean } {
  const { recordingId } = tried[tried.length - 1].try;
  const spent = new Set<string>();
  let wholeSentences = false;
  tried.forEach(({ try: t, timeline, hint }, i) => {
    const after = tried.slice(i + 1).filter((e) => e.try.recordingId === recordingId);
    // A hint on how to speak is for the next recording, any other for the same one.
    if (!hint || after.length === 0 || (hint.kind === 'speak' ? tried[i + 1] !== after[0] : t.recordingId !== recordingId)) return;
    const whole = hint.kind === 'setting' && hint.purpose === 'whole-sentences';
    // It may have been taken only some tries later.
    if (whole && after.some((e) => took(hint, t, e.try))) wholeSentences = true;
    const judge = after.find(({ try: then, timeline: its }) => took(hint, t, then) && !then.disturbed && then.end !== 'failed' && rowsOf(its) > 0);
    const aim = aimOf(hint);
    if (!judge || aim === null) return;
    const speed = hint.kind === 'setting' && hint.setting.governs === 'speed';
    const meanMs = (its: Timeline) => {
      const { waits, playing } = waitsOf(its);
      return (speed ? playing : waits.find((w) => w.id === aim))?.meanMs ?? 0;
    };
    const helped = whole ? cutsInside(judge.timeline) < cutsInside(timeline) : meanMs(timeline) - meanMs(judge.timeline) >= SHRANK_MS;
    if (!helped) spent.add(hintKey(hint));
  });
  return { spent, wholeSentences };
}

// ---- The hint ----

/** Whether `settings`, those in effect now, are what `t` ran with: none has moved, and each kind it was tuned by is still there. */
export function ranWith({ plan }: Try, settings: readonly TunableSetting[]): boolean {
  return settings.every((s) => plan.settings[settingId(s)] === s.value) && plan.tunes.every((kind) => settings.some((s) => s.governs === kind));
}

/**
 * What to change after `current`. `earlier`: the tries before it, oldest first, each with the hint that followed it.
 * `settings`: those in effect now (`tunableSettings`). Null: the try says nothing of them, for its times are doubtful,
 * nothing was understood, or a setting has changed since. Whether the line-up has is the caller's to see: it has the plan.
 */
export function suggest({ current, timeline, earlier, settings }: {
  current: Try; timeline: Timeline; earlier: readonly Tried[]; settings: readonly TunableSetting[];
}): Hint | null {
  if (current.disturbed || current.end === 'failed' || rowsOf(timeline) === 0) return null;
  if (!ranWith(current, settings)) return null;

  const { spent, wholeSentences } = learned([...earlier, { try: current, timeline, hint: null }]);
  const unspent = (hint: Hint): Hint | null => (spent.has(hintKey(hint)) ? null : hint);
  const { waits, playing } = waitsOf(timeline);

  /** The first setting of a kind, in the order its unit lists them, that can still move. */
  const change = (governs: LatencyGoverns, lane: LaneId, meanMs: number, purpose: 'sooner' | 'whole-sentences' = 'sooner'): Hint | null => {
    for (const setting of settings) {
      if (setting.governs !== governs || !setting.suggest) continue;
      const to = nextValue(setting, purpose === 'sooner' ? 'fast' : 'slow');
      const hint = to === null ? null : unspent({ kind: 'setting', purpose, lane, meanMs, setting, to });
      if (hint) return hint;
    }
    return null;
  };

  const broken = cutsInside(timeline) > 0;
  if (broken) {
    const cut = waits.find((w) => w.id === 'cut');
    const lane = cut?.lane ?? (['service', 'understand', 'recognise'] as const).find((l) => timeline.lanes.includes(l)) ?? 'speech';
    const hint = change('cut', lane, cut?.meanMs ?? 0, 'whole-sentences');
    if (hint) return hint;
  }

  /** What the user can do about a wait: a setting still to try, or the key let go sooner. */
  const own = ({ id, lane, meanMs }: Wait): Hint | null => {
    switch (id) {
      case 'release': return unspent({ kind: 'speak', why: 'let-go-sooner', meanMs });
      // Sooner would break sentences again.
      case 'cut': return broken || wholeSentences ? null : change('cut', lane, meanMs);
      case 'wait': case 'polish': return change(id, lane, meanMs);
      case 'queue': return change('speed', lane, meanMs);
      default: return null;
    }
  };
  /** What is left for a wait no setting shortens. */
  const rest = ({ id, meanMs }: Wait): Hint | null => {
    switch (id) {
      case 'release': case 'cut': case 'wait': case 'polish': return null;
      case 'queue': return unspent({ kind: 'speak', why: 'shorter-sentences', meanMs });
      default: return unspent({ kind: 'other-service', stage: id, meanMs });
    }
  };

  // Of the queue the user can shorten what waited to be played, not what waited for the voice to be made.
  const ownWaits = [...waits.filter((w) => w.id !== 'queue'), ...(playing ? [playing] : [])].sort(longestFirst);
  // A longer wait that only another service would shorten comes after every one the user can change here.
  for (const [hintFor, of] of [[own, ownWaits], [rest, waits]] as const) {
    for (const wait of of) {
      const hint = wait.meanMs > WORTH_MS ? hintFor(wait) : null;
      if (hint) return hint;
    }
  }
  return { kind: 'speak', why: 'shorter-sentences', meanMs: null };
}
