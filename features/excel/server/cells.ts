import { type Area, columnIndex, MAX_COLS, MAX_ROWS, type SheetInfo } from "../shared";
import type { Rule } from "./conditions";
import { anchorDrawings, drawingExtent, type RawDrawing } from "./drawings";
import type { Look } from "./looks";
import type { Table } from "./tables";

/** What a cell holds; one with a formula, its last result. */
export const NOTHING = 0, NUMBER = 1, TEXT = 2, BOOL = 3, ERROR = 4;

export { MAX_COLS, MAX_ROWS };
/** Rows are read this many at a time, when something asks for one of them. */
export const STRETCH = 256;

/** The cells of STRETCH rows in flat arrays: a million cells take 20 MB, and 400 as an object each. */
export class Cells {
  /** Where each row's cells begin, and behind them where the last ones end. */
  readonly start = new Uint32Array(STRETCH + 1);
  col; look; kind;
  /** The number, 1 for TRUE, or which text it is. */
  value;
  /** Where to find the formula, 0 for none. */
  formula;
  constructor(room: number, { col, look, kind, value, formula }: Partial<Cells> = {}) {
    this.col = new Uint16Array(room); this.look = new Uint16Array(room); this.kind = new Uint8Array(room); this.value = new Float64Array(room); this.formula = new Uint32Array(room);
    if (col) for (const [to, from] of [[this.col, col], [this.look, look], [this.kind, kind], [this.value, value], [this.formula, formula]]) to!.set(from!.subarray(0, room));
  }
}
/** Takes the cells of a stretch one after another. */
export class Draft {
  private cells = new Cells(STRETCH * 16);
  private rows = 0;
  private count = 0;
  add(col: number, look: number, kind: number, value: number, formula: number) {
    if (this.count === this.cells.col.length) this.cells = Object.assign(new Cells(this.count * 2, this.cells), { start: this.cells.start });
    const { count, cells } = this;
    cells.col[count] = col; cells.look[count] = look; cells.kind[count] = kind; cells.value[count] = value; cells.formula[count] = formula;
    this.count++;
  }
  /** The next cells are in `row` of the stretch. */
  begin(row: number) { while (this.rows <= row) this.cells.start[this.rows++] = this.count; }
  finish(): Cells {
    this.begin(STRETCH);
    const { cells, count } = this;
    return Object.assign(new Cells(count, cells), { start: cells.start });
  }
}

export interface Sheet {
  info: SheetInfo;
  /** One past the last row the file has. */
  end: number;
  /** The cells of the stretch that `row` is in: those of the row itself begin at `start[row % STRETCH]`. */
  cells(row: number): Cells;
  /** What the numbers in the cells stand for. A look keeps its number however often the sheet is read, as the app knows it by that. */
  look(index: number): Look;
  text(index: number): string;
  formula(at: number, row: number, col: number): string;
  /** The looks of whole rows and columns. A cell the file does not have takes its row's, or else its column's. */
  rowLooks: Map<number, number>;
  columnLooks: number[];
  /** What dresses the cells beyond their looks, where there is something. */
  over?(): Promise<Over>;
  /** While Excel works the formulas out. Until then their cells hold nothing, or what some other program put there. */
  working?: Promise<void>;
}
/** Conditional formats and tables, with what the formulas of the former may ask for: a name, and the cells of another sheet, hidden ones too. */
export interface Over { rules: Rule[]; tables: Table[]; late: boolean; name(name: string): string | undefined; other(sheet: string): Promise<Pick<Sheet, "cells" | "text" | "end"> | undefined> }

/** What a reader found out about a sheet, with sizes in pixels at 100%. */
export interface Found {
  name: string;
  /** How far the cells with something in them reach, beyond what is shown too. */
  rows: number; cols: number;
  /** Undefined where the default holds. */
  widths: (number | undefined)[]; heights: (number | undefined)[]; width: number; height: number;
  /** How high the hidden rows are once they show, and where filters hide some. */
  hidden: Map<number, number | undefined>; filtered: Area[];
  /** The rows whose height somebody chose, in their order. */
  chosen: number[];
  frozenRows: number; frozenCols: number; gridLines: boolean; zoom: number;
  merges: Area[]; drawings: RawDrawing[]; filter: Area | null; lists: SheetInfo["lists"]; conditional: boolean;
}
/** The grid the app shows: what is there, with some room to add to it. */
export function describe({ name, widths, heights, width, height, merges, drawings, filter, lists, gridLines, zoom, conditional, hidden, filtered, chosen, ...found }: Found): SheetInfo {
  let { rows, cols } = found;
  const inside = merges.filter(([top, left]) => top < MAX_ROWS && left < MAX_COLS);
  const reaches = [...inside.map(([, , bottom, right]) => [bottom + 1, right + 1]), ...drawings.map(drawing => drawingExtent(drawing, width, height))];
  const more = { ...(rows > MAX_ROWS && { moreRows: true }), ...(cols > MAX_COLS && { moreCols: true }) };
  for (const [row, col] of reaches) { rows = Math.max(rows, row); cols = Math.max(cols, col); }
  rows = Math.min(MAX_ROWS, Math.max(rows + 30, 60));
  cols = Math.min(MAX_COLS, Math.max(cols + 3, 15));
  const colWidths = Array.from({ length: cols }, (_, c) => widths[c] ?? width), rowHeights = Array.from({ length: rows }, (_, r) => heights[r] ?? height);
  const cut = ([top, left, bottom, right]: Area): Area => [top, left, Math.min(bottom, rows - 1), Math.min(right, cols - 1)], fits = ([top, left]: Area) => top < rows && left < cols;
  const openHeights = rowHeights.slice(), fixed: [number, number][] = [];
  for (const row of chosen) if (row < rows) { const last = fixed.at(-1); if (last?.[1] === row - 1) last[1] = row; else fixed.push([row, row]); }
  for (const [top, , bottom] of filtered) for (const [row, own] of hidden) if (row > top && row <= bottom && row < rows) openHeights[row] = own ?? height;
  return {
    name, rows, cols, ...more, colWidths, rowHeights, gridLines, zoom, conditional, frozenRows: Math.min(found.frozenRows, rows - 1), frozenCols: Math.min(found.frozenCols, cols - 1),
    merges: inside.map(cut), drawings: anchorDrawings(drawings, colWidths, rowHeights), autoFilter: filter && fits(filter) ? cut(filter) : null, ...(filtered.length && { openHeights }), ...(fixed.length && { fixed }),
    lists: lists.map(({ ranges, options }) => ({ options, ranges: ranges.filter(fits).map(cut) })).filter(({ ranges, options }) => ranges.length && options.length),
  };
}

/** The row that names the columns. Above it may be a title and a few words, which fill fewer cells than a table does. */
export function headingOf({ end, cells }: Sheet): number {
  const { start, kind } = cells(0), filled = Array.from({ length: Math.min(end, 30) }, (_, row) => kind.subarray(start[row], start[row + 1]).filter(each => each !== NOTHING).length);
  return Math.max(0, filled.findIndex(count => count >= Math.max(...filled) * 2 / 3));
}

/** Which of the cells is the one in this column of a row, or -1. */
export function cellAt({ start, col }: Cells, row: number, column: number): number {
  const from = start[row % STRETCH];
  let i = Math.min(from + column, start[row % STRETCH + 1] - 1);
  while (i >= from && col[i] > column) i--;
  return i >= from && col[i] === column ? i : -1;
}

/** The cells of a sheet with what its formulas come to in `other`, the same sheet as Excel has read it. */
export function withResults(cells: Sheet["cells"], other: Sheet, add: (text: string) => number): Sheet["cells"] {
  const known: Cells[] = [];
  return row => known[Math.floor(row / STRETCH)] ??= (() => {
    const own = cells(row), results = other.cells(row), made = Object.assign(new Cells(own.col.length, own), { start: own.start });
    for (let r = 0; r < STRETCH; r++) for (let i = own.start[r]; i < own.start[r + 1]; i++) if (own.formula[i]) {
      const at = cellAt(results, r, own.col[i]), kind = at < 0 ? NOTHING : results.kind[at];
      made.kind[i] = kind || TEXT;
      made.value[i] = kind === NUMBER || kind === BOOL ? results.value[at] : add(kind ? other.text(results.value[at]) : "");
    }
    return made;
  })();
}

/** Those in a list with spaces or commas in between. */
export const areasIn = (references: string) => references.trim().split(/[\s,]+/).map(parseArea).filter(area => area !== null);
/** `B4:D9`, `$B$4` or whole columns such as `B:D`. */
export function parseArea(reference: string): Area | null {
  const [, left, top, right = left, bottom = top] = /^\$?([A-Z]{1,3})\$?(\d+)?(?::\$?([A-Z]{1,3})\$?(\d+)?)?$/i.exec(reference.trim()) ?? [];
  if (!left || !top && !reference.includes(":")) return null;
  const rows = [Number(top ?? 1) - 1, Number(bottom ?? 1_048_576) - 1], cols = [columnIndex(left), columnIndex(right)];
  return [Math.min(...rows), Math.min(...cols), Math.max(...rows), Math.max(...cols)];
}
