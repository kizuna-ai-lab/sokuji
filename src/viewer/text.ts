// src/viewer/text.ts
/**
 * What a viewer reads of an entry (spec 2026-10-04 §5.2, decision 5): the
 * choice is a language, not a role, so "Chinese" is the translation of the
 * host's line and the original of the other side's.
 */
import { needsSpace } from '../lib/projection/join';
import type { ShareState, ViewerEntry, ViewerRow } from '../lib/share/types';

export interface Choice { code: string; both: boolean }
type Pair = ShareState['pair'];

/** Entering: the source language, both, the target language. */
export function choiceOptions(pair: Pair): Choice[] {
  return [{ code: pair.source, both: false }, { code: pair.target, both: true }, { code: pair.target, both: false }];
}

const base = (tag: string) => tag.toLowerCase().split('-')[0];

export function defaultChoice(pair: Pair, languages: readonly string[]): Choice {
  for (const lang of languages) {
    if (base(lang) === base(pair.target)) return { code: pair.target, both: false };
    if (base(lang) === base(pair.source)) return { code: pair.source, both: false };
  }
  return { code: pair.target, both: true };
}

export function validChoice(choice: Choice, pair: Pair): Choice {
  return choice.code === pair.source || choice.code === pair.target ? choice : { code: pair.target, both: true };
}

/** The entry's rows in the chosen language first. A target match reads the translation; anything else the source (an auto-detected source included). */
export function sidesFor(entry: ViewerEntry, code: string): { primary: ViewerRow[]; secondary: ViewerRow[] } {
  return entry.languages.target === code
    ? { primary: entry.translation, secondary: entry.source }
    : { primary: entry.source, secondary: entry.translation };
}

export interface Piece {
  text: string;
  final: boolean;
  space: boolean;
  /** Chars of `text` that are settled; absent when no row of the segment states one. */
  stable?: number;
}

/** Rows as display pieces: rows of a segment tile its text; between segments a space only where `needsSpace` says. */
export function piecesOf(rows: readonly ViewerRow[], completeOnly: boolean): Piece[] {
  const segments: Array<{ id: string; text: string; final: boolean; stable?: number; open: boolean }> = [];
  for (const row of rows) {
    if (completeOnly && !row.final) continue;
    const id = row.key.slice(0, row.key.lastIndexOf(':'));
    const last = segments[segments.length - 1];
    // A row settles its `stable` chars (all of it when final); counting stops at the first row not fully settled.
    const settled = row.stable ?? (row.final ? row.text.length : 0);
    const stated = row.stable !== undefined;
    if (last && last.id === id) {
      if (last.open) last.stable = (last.stable ?? 0) + settled;
      if (settled < row.text.length) last.open = false;
      if (stated && last.stable === undefined) last.stable = 0;
      last.text += row.text;
    } else {
      segments.push({ id, text: row.text, final: row.final, stable: stated ? settled : undefined, open: settled >= row.text.length });
    }
  }
  const pieces: Piece[] = [];
  let joined = '';
  for (const seg of segments) {
    const text = seg.text.trim();
    if (text === '') continue;
    const space = needsSpace(joined, text);
    joined += (space ? ' ' : '') + text;
    const lead = seg.text.length - seg.text.trimStart().length;
    const stable = seg.stable === undefined ? undefined : Math.min(Math.max(seg.stable - lead, 0), text.length);
    pieces.push({ text, final: seg.final, space, ...(stable !== undefined ? { stable } : {}) });
  }
  return pieces;
}

export function piecesText(pieces: readonly Piece[]): string {
  return pieces.map((p) => (p.space ? ' ' : '') + p.text).join('');
}
