/**
 * The export is an L3 surface over L2's groups. One block per group, each
 * segment's text whole (never its rows), one timestamp per group, a missing
 * side stated. Inferred pairs are written paired, like stated ones; the JSON
 * form keeps `pairing` so a consumer can tell them apart.
 */
import type { Languages, Leg, LegName, Segment, SegmentId } from '../conversation/types';
import type { Entry, Pairing, Row } from '../projection/types';
import { joinSegmentTexts } from '../projection/join';
import { entryPerson, people } from '../view/people';
import { showsSide, type LegFilters } from '../view/filter';

export interface TranscriptLabels {
  me: string;
  other: string;
  noTranslation: string;
  noSource: string;
  /** A labelled leg's person, by display number. */
  person(n: number): string;
}

/** Which sides of each leg an export writes: the display modes' union, per leg (today's four checkboxes). */
export type TranscriptScope = LegFilters;

export const FULL_SCOPE: TranscriptScope = { speaker: 'both', participant: 'both' };

/** The scope left something out. */
export function isNarrowed(scope: TranscriptScope): boolean {
  return scope.speaker !== 'both' || scope.participant !== 'both';
}

export interface TranscriptHeaderLabels {
  title: string;
  /** When the conversation's session started. */
  sessionStarted: string;
  /** When the file was written. */
  exported: string;
  provider: string;
  models: string;
  source: string;
  target: string;
  /** Written only when the scope left something out. */
  narrowed: string;
}

/** What a file says about itself: from the conversation's own run, never the current settings. */
export interface TranscriptMeta {
  /** When the conversation's session started; null when it is not known (no run yet). */
  sessionStartedAt: number | null;
  /** When the file is written. */
  exportedAt: number;
  appVersion: string | null;
  /** The provider the conversation ran on (the one that transcribed); null before any run. */
  provider: string | null;
  /**
   * Who served each stage, for a run on two services. Absent or null for a run on one: the file then says what
   * it always said, its provider alone.
   */
  stages?: Readonly<Record<'transcription' | 'translation' | 'speech', string | null>> | null;
  /** The sides a mixed run only transcribed while the other side translated (spec 2026-12-12 per-side Translate §8). */
  transcribedOnlySides?: readonly LegName[];
  models: Readonly<Record<string, string>>;
}

export interface TranscriptOptions {
  labels: TranscriptLabels;
  formatTime: (ms: number) => string;
  /** Default: everything. */
  scope?: TranscriptScope;
  /** A file's header; absent for the clipboard. */
  header?: { labels: TranscriptHeaderLabels; meta: TranscriptMeta; formatDateTime: (ms: number) => string };
}

export interface TranscriptSide { segmentIds: SegmentId[]; text: string }

export interface TranscriptGroup {
  id: string;
  leg: LegName;
  t: number;
  pairing: Pairing;
  /** The person's display number, on a labelled leg. */
  person?: number;
  /** absent: not in the export's scope; null: none was produced */
  source?: TranscriptSide | null;
  /** absent: not in the export's scope; null: none was produced */
  translation?: TranscriptSide | null;
}

/** A notice as the export writes it: the entry without its `kind`. */
export type TranscriptNotice = Omit<Extract<Entry, { kind: 'notice' }>, 'kind'>;

export interface TranscriptJson {
  groups: TranscriptGroup[];
  notices: TranscriptNotice[];
  sessionStartedAt?: string | null;
  exportedAt?: string;
  appVersion?: string | null;
  provider?: string | null;
  /** Present only for a run on two services: who served each stage. `provider` is still the one that transcribed. */
  stages?: Readonly<Record<'transcription' | 'translation' | 'speech', string | null>>;
  /** Present only for a mixed run: the sides only transcribed while the other side translated. */
  transcribedOnlySides?: LegName[];
  models?: Readonly<Record<string, string>>;
  languages?: Languages | null;
  /** Present only when the scope left something out. */
  scope?: TranscriptScope;
}

function segmentIndex(legs: readonly Leg[]): Map<SegmentId, Segment> {
  const index = new Map<SegmentId, Segment>();
  for (const leg of legs) for (const seg of leg.segments) index.set(seg.id, seg);
  return index;
}

/** The distinct segments behind a group's rows, in row order, text whole. */
function sideOf(rows: Row[], index: Map<SegmentId, Segment>): TranscriptSide | null {
  const ids = [...new Set(rows.map((row) => row.segmentId))];
  if (ids.length === 0) return null;
  const text = joinSegmentTexts(ids.map((id) => index.get(id)?.text ?? ''));
  return { segmentIds: ids, text };
}

const ARROW = '→';

/** The speaker's pair: the speaker leg's, or the participant's reversed when only it ran. */
function pairOf(legs: readonly Leg[]): Languages | null {
  const speaker = legs.find((leg) => leg.leg === 'speaker');
  if (speaker) return speaker.languages;
  const participant = legs.find((leg) => leg.leg === 'participant');
  return participant ? { source: participant.languages.target, target: participant.languages.source } : null;
}

/** A stage with nothing named is left out, in the JSON's `models` as in the text's line. */
function nonEmptyModels(models: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(models).filter(([, value]) => value));
}

function modelsLine(models: Readonly<Record<string, string>>): string {
  return Object.entries(nonEmptyModels(models)).map(([key, value]) => `${key}=${value}`).join(', ');
}

/** Who served each stage, written like the models: stage=id, in stage order. */
function stagesLine(stages: NonNullable<TranscriptMeta['stages']>): string {
  return (['transcription', 'translation', 'speech'] as const).filter((stage) => stages[stage] !== null).map((stage) => `${stage}=${stages[stage]}`).join(', ');
}

const isoOrNull = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function headerLines(header: NonNullable<TranscriptOptions['header']>, legs: readonly Leg[], narrowed: boolean): string[] {
  const { labels, meta } = header;
  const lines = [labels.title];
  if (meta.sessionStartedAt !== null) lines.push(`${labels.sessionStarted}: ${header.formatDateTime(meta.sessionStartedAt)}`);
  lines.push(`${labels.exported}: ${header.formatDateTime(meta.exportedAt)}`);
  // A run on two services names who served each stage, where a run on one names its provider.
  if (meta.stages) lines.push(`${labels.provider}: ${stagesLine(meta.stages)}`);
  else if (meta.provider) lines.push(`${labels.provider}: ${meta.provider}`);
  const models = modelsLine(meta.models);
  if (models) lines.push(`${labels.models}: ${models}`);
  const pair = pairOf(legs);
  if (pair) lines.push(`${labels.source}: ${pair.source} ${ARROW} ${labels.target}: ${pair.target}`);
  if (narrowed) lines.push(labels.narrowed);
  lines.push('');
  return lines;
}

export function renderTranscriptJson(
  entries: readonly Entry[],
  legs: readonly Leg[],
  o: { scope?: TranscriptScope; meta?: TranscriptMeta } = {},
): TranscriptJson {
  const scope = o.scope ?? FULL_SCOPE;
  const index = segmentIndex(legs);
  const groups: TranscriptGroup[] = [];
  const notices: TranscriptJson['notices'] = [];
  const who = people(entries);
  for (const e of entries) {
    if (e.kind === 'notice') {
      notices.push({ id: e.id, leg: e.leg, at: e.at, severity: e.severity, message: e.message, code: e.code, params: e.params });
      continue;
    }
    const filter = scope[e.leg];
    const person = who.numberOf(e.leg, entryPerson(e));
    const group: TranscriptGroup = { id: e.id, leg: e.leg, t: e.t, pairing: e.pairing, ...(person !== undefined ? { person } : {}) };
    if (showsSide(filter, 'source')) group.source = sideOf(e.source, index);
    if (showsSide(filter, 'translation')) group.translation = sideOf(e.translation, index);
    if (group.source == null && group.translation == null) continue;
    groups.push(group);
  }
  // A downloaded file must say what it is before thousands of groups: key
  // order here is meaningful (JSON.stringify follows insertion order), so
  // metadata is built first and groups/notices are spread in last.
  const meta: Partial<TranscriptJson> = {};
  if (o.meta) {
    meta.sessionStartedAt = isoOrNull(o.meta.sessionStartedAt);
    meta.exportedAt = new Date(o.meta.exportedAt).toISOString();
    meta.appVersion = o.meta.appVersion;
    meta.provider = o.meta.provider;
    if (o.meta.stages) meta.stages = o.meta.stages;
    if (o.meta.transcribedOnlySides?.length) meta.transcribedOnlySides = [...o.meta.transcribedOnlySides];
    meta.models = nonEmptyModels(o.meta.models);
    meta.languages = pairOf(legs);
  }
  if (isNarrowed(scope)) meta.scope = scope;
  return { ...meta, groups, notices };
}

export function renderTranscriptTxt(entries: readonly Entry[], legs: readonly Leg[], o: TranscriptOptions): string {
  const scope = o.scope ?? FULL_SCOPE;
  const { groups } = renderTranscriptJson(entries, legs, { scope });
  const lines: string[] = o.header ? headerLines(o.header, legs, isNarrowed(scope)) : [];
  for (const g of groups) {
    const who = g.person !== undefined ? o.labels.person(g.person) : g.leg === 'speaker' ? o.labels.me : o.labels.other;
    lines.push(`${o.formatTime(g.t)} ${who}`);
    if ('source' in g) lines.push(`  ${g.source ? g.source.text : o.labels.noSource}`);
    if ('translation' in g) lines.push(`  ${g.translation ? `${ARROW} ${g.translation.text}` : o.labels.noTranslation}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** A transcript's row as the record page shows it: a file transcript has no conversation behind it. */
export interface TranscriptRowText {
  leg: 'speaker' | 'participant';
  /** From the record's start. */
  startMs: number;
  speakerLabel: string;
  sentences: readonly { text: string }[];
  translation: string | null;
}

/** A row's sentences as one line: spaced, except after a full-width stop (CJK text has no spaces between sentences). */
export function rowText(row: TranscriptRowText): string {
  return row.sentences.map((x) => x.text.trim()).filter(Boolean).join(' ').replace(/([。！？；])\s+/g, '$1');
}

/** The groups a scope keeps of a file transcript's rows. */
export function rowGroups(rows: readonly TranscriptRowText[], scope: TranscriptScope, startedAt: number) {
  const groups: Array<{ leg: TranscriptRowText['leg']; at: number; speaker: string; source?: string; translation?: string }> = [];
  for (const r of rows) {
    const filter = scope[r.leg];
    const source = showsSide(filter, 'source') ? rowText(r) : '';
    const translation = showsSide(filter, 'translation') && r.translation ? r.translation : '';
    if (!source && !translation) continue;
    groups.push({ leg: r.leg, at: startedAt + r.startMs, speaker: r.speakerLabel, ...(source ? { source } : {}), ...(translation ? { translation } : {}) });
  }
  return groups;
}

/** A file transcript as text, in the conversation export's shape. */
export function renderRowsTxt(rows: readonly TranscriptRowText[], legs: readonly Leg[], o: Omit<TranscriptOptions, 'labels'> & { startedAt: number }): string {
  const scope = o.scope ?? FULL_SCOPE;
  const lines: string[] = o.header ? headerLines(o.header, legs, isNarrowed(scope)) : [];
  for (const g of rowGroups(rows, scope, o.startedAt)) {
    lines.push(`${o.formatTime(g.at)} ${g.speaker}`);
    if (g.source) lines.push(`  ${g.source}`);
    if (g.translation) lines.push(`  ${ARROW} ${g.translation}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** A file transcript as JSON, its metadata first. */
export function renderRowsJson(rows: readonly TranscriptRowText[], legs: readonly Leg[], o: { scope?: TranscriptScope; meta: TranscriptMeta; startedAt: number }) {
  const scope = o.scope ?? FULL_SCOPE;
  const groups = rowGroups(rows, scope, o.startedAt).map((g) => ({
    leg: g.leg, t: new Date(g.at).toISOString(), speaker: g.speaker,
    ...(g.source ? { source: { text: g.source } } : {}), ...(g.translation ? { translation: { text: g.translation } } : {}),
  }));
  return {
    sessionStartedAt: isoOrNull(o.meta.sessionStartedAt),
    exportedAt: new Date(o.meta.exportedAt).toISOString(), appVersion: o.meta.appVersion, provider: o.meta.provider,
    ...(o.meta.stages ? { stages: o.meta.stages } : {}),
    ...(o.meta.transcribedOnlySides?.length ? { transcribedOnlySides: [...o.meta.transcribedOnlySides] } : {}),
    models: nonEmptyModels(o.meta.models), languages: pairOf(legs), ...(isNarrowed(scope) ? { scope } : {}), groups,
  };
}

