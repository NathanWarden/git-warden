import type { Conflict, FindOptions, Hunk } from './shared';

export type { FindOptions };
export interface Segment { id: string; text: string }
export type Range = [start: number, end: number];
export interface SegmentMatches { first: number; ranges: Range[] }
export interface FindResult { total: number; capped: boolean; error?: string; segments: Map<string, SegmentMatches> }

export const matchLimit = 10_000;
const empty: FindResult = { total: 0, capped: false, segments: new Map() };

export interface TextRow { index: number; side: 'added' | 'removed' | 'context' | 'note'; before?: number; after?: number; text: string }

export function hunkRows(hunk: Hunk): TextRow[] {
  const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header);
  let before = Number(range?.[1]);
  let after = Number(range?.[2]);
  return hunk.lines.map((value, index) => {
    const text = value.slice(1);
    if (value.startsWith('+')) return { index, side: 'added', after: after++, text };
    if (value.startsWith('-')) return { index, side: 'removed', before: before++, text };
    if (value.startsWith(' ')) return { index, side: 'context', before: before++, after: after++, text };
    return { index, side: 'note', text: value };
  });
}

const plain = /^[\x20-\x7e]*$/;
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f000}-\u{3ffff}]/u;

/** How many monospace columns a line takes, with tab stops every eight columns and wide characters taking two. */
export function textColumns(text: string): number {
  if (plain.test(text)) return text.length;
  let columns = 0;
  for (const character of text) columns += character === '\t' ? 8 - columns % 8 : wide.test(character) ? 2 : 1;
  return columns;
}

export interface TextSize { columns: number; digits: number }

/** The room that the longest line and the longest line number need. */
export function textSize(rows: TextRow[]): TextSize {
  let columns = 0, number = 0;
  for (const row of rows) {
    columns = Math.max(columns, textColumns(row.text));
    number = Math.max(number, row.before ?? 0, row.after ?? 0);
  }
  return { columns, digits: String(number).length };
}

export const headerId = (hunk: number) => hunk + ':h';
export const rowId = (hunk: number, row: number) => hunk + ':' + row;
export const conflictId = (side: string) => 'conflict:' + side;

/** Searchable text of a text diff, in display order. Unified and side-by-side views share these ids. */
export function diffSegments(hunks: Hunk[]): Segment[] {
  return hunks.flatMap((hunk, index) => [
    { id: headerId(index), text: hunk.header },
    ...hunkRows(hunk).map(row => ({ id: rowId(index, row.index), text: row.text })),
  ]);
}

export function conflictSegments(conflict: Conflict): Segment[] {
  return (['base', 'current', 'incoming'] as const).flatMap(side =>
    conflict[side].kind === 'text' ? [{ id: conflictId(side), text: conflict[side].text ?? '' }] : []);
}

export function compile(options: FindOptions): { pattern?: RegExp; error?: string } {
  if (!options.query) return {};
  const flags = options.caseSensitive ? 'g' : 'gi';
  if (!options.regex) return { pattern: new RegExp(options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags) };
  try { return { pattern: new RegExp(options.query, flags) }; }
  catch (failure) { return { error: failure instanceof Error ? failure.message.replace(/^Invalid regular expression: /, '') : String(failure) }; }
}

export function findMatches(segments: Segment[], options: FindOptions, limit = matchLimit): FindResult {
  const { pattern, error } = compile(options);
  if (error) return { ...empty, segments: new Map(), error };
  if (!pattern) return empty;
  const result: FindResult = { total: 0, capped: false, segments: new Map() };
  for (const segment of segments) {
    const ranges: Range[] = [];
    pattern.lastIndex = 0;
    for (let match = pattern.exec(segment.text); match; match = pattern.exec(segment.text)) {
      if (!match[0].length) { pattern.lastIndex++; continue; }
      if (result.total + ranges.length >= limit) { result.capped = true; break; }
      ranges.push([match.index, match.index + match[0].length]);
    }
    if (ranges.length) {
      result.segments.set(segment.id, { first: result.total, ranges });
      result.total += ranges.length;
    }
    if (result.capped) break;
  }
  return result;
}
