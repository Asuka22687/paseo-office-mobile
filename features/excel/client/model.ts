import { itemAt, upperBound } from "../../../kit/offsets";
import type { RpcOutput } from "../../../host/contract";
import { HIGHEST, lettersOf, linesOf, roomIn } from "../lines";
import { formatOf } from "../format";
import { numberIn } from "../numbers";
import { type Area as Merge, type CellStyle, CHUNK_ROWS, columnIndex, columnName, type excelCellsRpc, type excelSheetRpc, LOOK_STEP, OWN_LOOKS, type Painted, type SheetInfo, unpackSheet } from "../shared";
import { RowChunks } from "./chunks";
import { atRight, changed, meet, written } from "./looks";

/** Rows and columns per render block; a block re-renders only when its data changes. */
export const BLOCK_ROWS = 20;
export const BLOCK_COLS = 10;

export const EXCEL_GREEN = "#217346";
export const GRID_COLOR = "#E1E1E1";
export const HEADER_BG = "#F5F5F5";
export const HEADER_BORDER = "#D4D4D4";

interface Cell {
  s: number;
  text: string;
  input: string;
  raw: string;
}

/** Cells by `keyOf(row, col)`. Columns stay under KEY_COLS, as the daemon caps them. */
export type CellMap = Map<number, Cell>;

/** How an unsaved input looks in its cell: the apostrophe that keeps text as text is not shown. */
export function shownInput(input: string): string {
  return input.startsWith("'") ? input.slice(1) : input;
}

const KEY_COLS = 1024;

export function keyOf(row: number, col: number): number {
  return row * KEY_COLS + col;
}

export function rowOfKey(key: number): number {
  return Math.floor(key / KEY_COLS);
}

export function colOfKey(key: number): number {
  return key % KEY_COLS;
}

/** Unsaved inputs from here on are too many to send along each time their looks are asked for. Then those wait for the save. */
const MOST_EDITS = 1000;

/** The look of a cell that has none. */
const BARE: CellStyle = {};
/** Whether a change moves what is on the sheet, and does not only paint it. */
const moves = (change: Painted) => change.do !== "look" || change.look.size !== undefined || change.look.wrap !== undefined;
const same = (a: number[] = [], b: number[] = []) => a.length === b.length && a.every((size, i) => size === b[i]);
/** Rows or columns with those of the areas as large as was chosen. */
function resized(sizes: number[], { areas, rows, px }: Extract<Painted, { do: "size" }>) {
  const all = sizes.slice(), side = rows ? 0 : 1;
  for (const area of areas) all.fill(px, area[side], area[side + 2] + 1);
  return all;
}
/** A sheet with what was typed and done to its cells: some of them are one now, and rows are as high as larger letters and wrapped text need, or as somebody chose. */
function arranged(own: SheetInfo, changes: readonly Painted[], { cells, styles, pending }: Pick<SheetData, "cells" | "styles" | "pending">): SheetInfo {
  let { merges, colWidths, frozenRows, frozenCols } = own;
  const chosen: Extract<Painted, { do: "size" }>[] = [];
  for (const change of changes) {
    if (change.do === "look") continue;
    if (change.do === "freeze") { [[frozenRows, frozenCols]] = change.areas; continue; }
    if (change.do === "size") { if (change.rows) chosen.push(change); else colWidths = resized(colWidths, change); continue; }
    merges = merges.filter(merge => !change.areas.some(area => meet(area, merge)));
    if (change.do === "merge") merges = [...merges, ...change.areas];
  }
  const { rows, cols } = own, need = new Map<number, number>(), across = new Map(merges.map(([top, left, bottom]) => [keyOf(top, left), bottom > top]));
  /** Makes room for a cell, or for an empty one in each row before `end`. */
  const look = (r: number, c: number, end?: number) => {
    const key = keyOf(r, c), cell = end ? undefined : cells.get(key), typed = end ? undefined : pending.get(key), text = typed === undefined ? cell?.text : shownInput(typed), before = cell && styles.get(cell.s) || BARE, style = changed(changes, r, c, before, cell?.s), larger = (style.size ?? 11) > (before.size ?? 11), tall = across.get(key);
    // Excel gives the cells of several rows no more room, and those merged with the ones beside them only that for larger letters.
    if (tall || !larger && !style.wrap) return;
    const { size, line } = lettersOf(style), room = roomIn(colWidths[c], style), lines = style.wrap && tall === undefined && text && room > 0 ? linesOf(text, room / size) : 1, height = Math.min(HIGHEST, Math.round(line * lines));
    if (larger || lines > 1) for (const last = end ?? r + 1; r < last; r++) need.set(r, Math.max(need.get(r) ?? 0, height));
  };
  const areas = [...changes.flatMap(change => change.areas), ...own.merges], moving = changes.flatMap(change => change.do === "look" && moves(change) ? change.areas : []);
  /** Where something else begins between two rows or columns. */
  const cuts = (from: number, to: number, side: 0 | 1) => [from, ...new Set(areas.flatMap(area => [area[side], area[side + 2] + 1]).filter(at => at > from && at <= to))].sort((a, b) => a - b);
  // Where nothing is written one cell stands for all of those that the same was done to.
  for (const [top, left, bottom, right] of moving) {
    const last = Math.min(bottom, rows - 1), columns = cuts(left, Math.min(right, cols - 1), 1);
    cuts(top, last, 0).forEach((r, i, all) => columns.forEach(c => look(r, c, all[i + 1] ?? last + 1)));
  }
  for (const key of new Set([...moving.length ? cells.keys() : [], ...pending.keys()])) { const r = rowOfKey(key), c = colOfKey(key); if (pending.has(key) || moving.some(([top, left, bottom, right]) => r >= top && r <= bottom && c >= left && c <= right)) look(r, c); }
  for (const [first, last] of own.fixed ?? []) for (let r = first; need.size && r <= last; r++) need.delete(r);
  const higher = (heights: number[]) => { const all = heights.slice(); for (const [r, height] of need) if (all[r]) all[r] = Math.max(all[r], height); return chosen.reduce(resized, all); };
  return { ...own, merges, colWidths, frozenRows, frozenCols, rowHeights: higher(own.rowHeights), ...(own.openHeights && { openHeights: higher(own.openHeights) }) };
}

/** What is here of a sheet that was looked at. */
export class SheetData {
  /** The sheet that shows, and the one that is in the file: they are the same until something is done that moves it. */
  info: SheetInfo;
  private file: SheetInfo;
  readonly cells: CellMap = new Map();
  /** By the number the cells have for each look. */
  readonly styles = new Map<number, CellStyle>();
  readonly chunks: RowChunks;
  readonly versions = new Map<number, number>();
  readonly pending = new Map<number, string>();
  /** What was done to it besides typing and is not saved yet. What is drawn looks into this, which stays the same object. */
  readonly worn: { changes: readonly Painted[] } = { changes: [] };
  /** How many of those there were when a cell was typed into. */
  readonly typedAfter = new Map<number, number>();
  /** The cells that are not in the file as they are here, after a save whose answer was lost: what was typed into them then, and after how many changes. */
  readonly filed = new Map<number, string>();
  /** How often what is typed has changed. */
  private changes = 0;
  /** What the looks in each chunk go by, as a number of changes. Those that are not all in yet are not here. */
  private readonly looked = new Map<number, number>();
  private readonly asked = new Map<number, number>();
  private lost = 0;
  /** The looks that answers have numbered themselves, by what they are, and the cells that are only here for one. */
  private readonly own = new Map<string, number>();
  private readonly bare = new Map<number, number[]>();

  constructor({ info, ...first }: RpcOutput<typeof excelSheetRpc>, parallel: number) {
    this.info = this.file = unpackSheet(info);
    this.chunks = new RowChunks(CHUNK_ROWS, parallel);
    this.add(0, first);
  }

  add(chunk: number, { rows, styles, more, lost = 0 }: RpcOutput<typeof excelCellsRpc>, changes = 0) {
    // An answer from before the last ones were typed may come after theirs.
    if (changes < (this.looked.get(chunk) ?? 0)) return;
    const { cells, own } = this, numbers = new Map<number, number>(), bare: number[] = [];
    for (const [id, style] of styles) {
      let number = id;
      if (id >= OWN_LOOKS * LOOK_STEP) {
        const name = id % LOOK_STEP + JSON.stringify(style);
        number = own.get(name) ?? (OWN_LOOKS + own.size) * LOOK_STEP + id % LOOK_STEP;
        own.set(name, number);
        numbers.set(id, number);
      }
      // A look that is known stays the same object, as the styles of texts are kept by it.
      if (!this.styles.has(number)) this.styles.set(number, style);
    }
    for (const key of this.bare.get(chunk) ?? []) cells.delete(key);
    for (const [r, row] of rows) for (const [c, s, text, packedInput, packedRaw] of row) {
      const input = packedInput ?? text, key = keyOf(r, c), number = numbers.get(s);
      cells.set(key, { s: number ?? s, text, input, raw: packedRaw ?? input });
      if (number !== undefined && !input) bare.push(key);
    }
    this.bare.set(chunk, bare);
    if (lost > this.lost) { this.lost = lost; this.looked.clear(); this.asked.clear(); }
    if (more || lost < this.lost && !changes) this.looked.delete(chunk); else this.looked.set(chunk, changes);
    for (let block = chunk * CHUNK_ROWS / BLOCK_ROWS; block * BLOCK_ROWS < (chunk + 1) * CHUNK_ROWS; block++) this.bump(block);
    // Its rows may need more room for what was done to whole columns before they were here.
    if (this.worn.changes.some(moves)) this.arrange();
  }

  /** The number format a cell had when it was typed into. */
  private typedIn(r: number, c: number, own: CellStyle) { return changed(this.worn.changes.slice(0, this.typedAfter.get(keyOf(r, c)) ?? 0), r, c, own).format; }
  /** What was typed into a cell, for a PC that only knows the formats in the file: 30 is 30% where that was chosen before. */
  told(r: number, c: number, input: string): string {
    const own = this.styles.get(this.cells.get(keyOf(r, c))?.s ?? 0) ?? BARE, format = this.typedIn(r, c, own), { percent } = formatOf(format), value = numberIn(input);
    if (format === own.format || /^['=]/.test(input)) return input;
    if (format === "@") return "'" + input;
    return percent === formatOf(own.format).percent || value === undefined || Math.abs(value) < 1 || input.includes("%") ? input : percent ? input + "%" : value * 100 + "%";
  }

  /** What a cell shows and how, with what was typed into it and done to it. `changes` are those that may reach it, null for none. */
  look(r: number, c: number, changes: readonly Painted[] | null = this.worn.changes): { style: CellStyle; text: string; s: number } {
    const { cells, styles, pending } = this, key = keyOf(r, c), cell = cells.get(key), edit = pending.get(key), own = cell && styles.get(cell.s) || BARE;
    const text = edit === undefined ? cell?.text ?? "" : shownInput(edit), s = edit === undefined ? cell?.s ?? 0 : 0;
    if (!changes?.length) return { style: own, text, s };
    const style = changed(changes, r, c, own, s), typedIn = edit === undefined ? own.format : this.typedIn(r, c, own);
    if (style.format === own.format && typedIn === own.format) return { style, text, s };
    const shown = written(style.format, cell, edit, typedIn);
    return shown ? { style: style.h ? style : atRight(style), ...shown } : { style, text, s };
  }
  /** Puts these changes in the place of those before. */
  wear(changes: readonly Painted[]) {
    const before = this.worn.changes, last = this.info.rows - 1;
    let kept = 0;
    while (kept < changes.length && changes[kept] === before[kept]) kept++;
    this.worn.changes = changes;
    const others = [...before.slice(kept), ...changes.slice(kept)];
    // The lines around an area are drawn on the rows beside it too. What is not here yet is drawn once it is.
    for (const { areas } of others) for (const [top, , bottom] of areas) for (let block = Math.floor(Math.max(0, top - 1) / BLOCK_ROWS); block * BLOCK_ROWS <= Math.min(bottom + 1, last); block++) if (this.versions.has(block)) this.bump(block);
    if (others.some(moves)) this.arrange();
  }
  private arrange() {
    const { file, info, pending, worn: { changes } } = this, next = pending.size || changes.some(moves) ? arranged(file, changes, this) : file;
    // Another sheet is laid out and drawn anew, which takes a phone long.
    if (next === file || next.rows !== info.rows || next.cols !== info.cols || next.frozenRows !== info.frozenRows || next.frozenCols !== info.frozenCols || !same(next.colWidths, info.colWidths) || !same(next.rowHeights, info.rowHeights) || !same(next.openHeights, info.openHeights) || next.merges.length !== info.merges.length || next.merges.some((merge, i) => !same(merge, info.merges[i]))) this.info = next;
  }

  /** Makes room for what is pasted beyond the last row and column. */
  reach({ r2, c2 }: Range) {
    const { file: info } = this, rows = Math.max(info.rows, r2 + 1), cols = Math.max(info.cols, c2 + 1);
    if (rows === info.rows && cols === info.cols) return;
    const longer = (sizes: number[], count: number, usual: number) => [...sizes, ...Array<number>(count - sizes.length).fill(sizes.at(-1) || usual)];
    this.file = { ...info, rows, cols, rowHeights: longer(info.rowHeights, rows, 20), colWidths: longer(info.colWidths, cols, 64), ...(info.openHeights && { openHeights: longer(info.openHeights, rows, 20) }) };
    this.arrange();
  }

  bump(block: number) {
    this.versions.set(block, (this.versions.get(block) ?? 0) + 1);
  }
  /** Something else is typed, which conditional formats go by, and the height of rows. */
  changed() { if (this.info.conditional) this.changes++; this.arrange(); }

  /** What a request for cells says about what is typed. */
  typed() {
    const { changes, pending } = this;
    return { changes, edits: changes && pending.size && pending.size < MOST_EDITS ? [...pending].map(([key, input]): [number, number, string] => [rowOfKey(key), colOfKey(key), input]) : undefined };
  }
  /** The chunks between two rows that look like something older, or not all there yet. Each is only named once. */
  outdated(first: number, end: number): number[] {
    const found: number[] = [];
    for (let chunk = Math.floor(first / CHUNK_ROWS); chunk * CHUNK_ROWS < Math.min(end, this.info.rows); chunk++) {
      if (!this.chunks.has(chunk * CHUNK_ROWS, chunk * CHUNK_ROWS + 1) || this.looked.get(chunk) === this.changes || this.asked.get(chunk) === this.changes) continue;
      this.asked.set(chunk, this.changes);
      found.push(chunk);
    }
    return found;
  }
  /** They can be asked for again. */
  failed(chunk: number) { this.asked.delete(chunk); }
}

export interface Layout {
  zoom: number;
  /** Left edge of each column, plus the right edge of the last: length cols + 1. */
  colX: number[];
  rowY: number[];
  width: number;
  height: number;
}

export function buildLayout(sheet: SheetInfo, zoom: number): Layout {
  const colX = [0];
  for (const width of sheet.colWidths) colX.push(colX[colX.length - 1] + Math.round(width * zoom));
  const rowY = [0];
  for (const height of sheet.rowHeights) rowY.push(rowY[rowY.length - 1] + Math.round(height * zoom));
  return { zoom, colX, rowY, width: colX[colX.length - 1], height: rowY[rowY.length - 1] };
}

/** The row or column at `position`: the last index whose leading edge is at or before it. */
export function indexAt(edges: number[], position: number): number {
  return position <= 0 ? 0 : itemAt(edges, position);
}

/** Whether anything shows of a block of `size` rows or columns. */
export const showsBlock = (edges: number[], size: number, block: number) => edges[Math.min((block + 1) * size, edges.length - 1)] > edges[block * size];

/** The blocks from `first` to `last` and so many around them that show something: next to them a filter may have left nothing. */
export function blocksAround(edges: number[], size: number, first: number, last: number, before: number, after: number): [first: number, last: number] {
  for (; before > 0 && first > 0; before--) first = Math.floor(indexAt(edges, edges[first * size] - 1) / size);
  for (; after > 0 && (last + 1) * size < edges.length - 1; after--) last = Math.floor(itemAt(edges, edges[(last + 1) * size]) / size);
  return [first, last];
}

/** The row or column that shows nearest to `at`: on in the direction of `step`, or back from the edge where none follows. */
export function nearestShown(sizes: number[], at: number, step: number): number {
  const from = Math.max(0, Math.min(at, sizes.length - 1));
  for (const way of [Math.sign(step), -Math.sign(step)]) for (let i = from; i >= 0 && i < sizes.length; i += way) if (sizes[i]) return i;
  return from;
}

function cellName(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`;
}

export interface Range { r1: number; c1: number; r2: number; c2: number }

export interface MergeIndex {
  list: Merge[];
  ends: number[];
  /** Merges by the key of every cell they cover, for merges of reasonable size. */
  byCell: Map<number, Merge>;
  /** Merges too large to index cell by cell. */
  large: Merge[];
}

export function indexMerges(merges: Merge[]): MergeIndex {
  const byCell = new Map<number, Merge>();
  const large: Merge[] = [];
  for (const merge of merges) {
    const [r1, c1, r2, c2] = merge;
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 4000) {
      large.push(merge);
      continue;
    }
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) byCell.set(keyOf(r, c), merge);
  }
  const list = merges.slice().sort((a, b) => a[0] - b[0]);
  let end = -1;
  const ends = list.map(m => end = Math.max(end, m[2]));
  return { list, ends, byCell, large };
}

// Prefix maxima keep tall merges visible even when they begin far above the viewport.
export function firstMerge({ ends }: MergeIndex, row: number) {
  return upperBound(ends, row - 1);
}

export function mergeAt(index: MergeIndex, row: number, col: number): Merge | undefined {
  const found = index.byCell.get(keyOf(row, col));
  if (found || !index.large.length) return found;
  return index.large.find(([r1, c1, r2, c2]) => row >= r1 && row <= r2 && col >= c1 && col <= c2);
}

/** Whether a merge hides this cell behind its first one. Excel drops whatever is written there. */
export function isCovered(index: MergeIndex, row: number, col: number): boolean {
  const merge = mergeAt(index, row, col);
  return !!merge && (merge[0] !== row || merge[1] !== col);
}

/** Grows a range until no merge straddles its edge, as Excel's selection does. */
export function expandRange(range: Range, index: MergeIndex): Range {
  let { r1, c1, r2, c2 } = range;
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = firstMerge(index, r1); i < index.list.length; i++) {
      const [mr1, mc1, mr2, mc2] = index.list[i];
      if (mr1 > r2) break;
      if (mr2 < r1 || mc2 < c1 || mc1 > c2) continue;
      if (mr1 < r1 || mc1 < c1 || mr2 > r2 || mc2 > c2) {
        r1 = Math.min(r1, mr1);
        c1 = Math.min(c1, mc1);
        r2 = Math.max(r2, mr2);
        c2 = Math.max(c2, mc2);
        changed = true;
      }
    }
  }
  return { r1, c1, r2, c2 };
}

export function rangeOf(a: { r: number; c: number }, b: { r: number; c: number }): Range {
  return { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
}

export function rangeName(range: Range): string {
  const start = cellName(range.r1, range.c1);
  return range.r1 === range.r2 && range.c1 === range.c2 ? start : `${start}:${cellName(range.r2, range.c2)}`;
}

/** `B12`, `b2:d9` or `$B$2` typed into the name box, within the sheet; null for anything else. */
export function parseRangeName(text: string, rows: number, cols: number): Range | null {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})(?:\s*:\s*\$?([A-Za-z]{1,3})\$?(\d{1,7}))?$/.exec(text.trim());
  if (!match) return null;
  const start = { r: Number(match[2]) - 1, c: columnIndex(match[1]) };
  const end = match[3] ? { r: Number(match[4]) - 1, c: columnIndex(match[3]) } : start;
  const range = rangeOf(start, end);
  if (range.r1 < 0 || range.r1 >= rows || range.c1 >= cols) return null;
  return { ...range, r2: Math.min(range.r2, rows - 1), c2: Math.min(range.c2, cols - 1) };
}

/** The choices of the list the cell picks its value from, when it has one. */
export function listAt(lists: SheetInfo["lists"], row: number, col: number): string[] | null {
  for (const list of lists) {
    for (const [r1, c1, r2, c2] of list.ranges) {
      if (row >= r1 && row <= r2 && col >= c1 && col <= c2) return list.options;
    }
  }
  return null;
}

/**
 * What a filter box stands for: the values to show, null for all of them, and undefined where nothing would be
 * left to show. `found` are the values its search matches, null without one. No `checked` set means everything is.
 */
export function filterChoice(all: string[], found: string[] | null, checked: Set<string> | null): string[] | null | undefined {
  const values = (found ?? all).filter((value) => checked === null || checked.has(value));
  if (values.length === 0) return undefined;
  return !found && values.length === all.length ? null : values;
}

/** A number for the status line: digits grouped in threes, all 15 that Excel has, and no more decimals than matter. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toPrecision(15));
  if (Math.abs(rounded) >= 1e15 || (rounded !== 0 && Math.abs(rounded) < 1e-6)) return String(rounded);
  const [whole, fraction] = String(Number(rounded.toFixed(6))).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${grouped}.${fraction}` : grouped;
}
