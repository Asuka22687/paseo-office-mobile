import { type Area, MAX_COLS, MAX_ROWS, type SheetInfo } from "../shared";
import type { Range } from "./model";
import { t } from "../../../core/shared/words";

/** The most cells one copy, paste or clear touches. */
export const MAX_RANGE_CELLS = 50_000;

/** With the `heights` of the rows, only those that show count: the others stay as they are. */
export function rangeCells({ r1, r2, c1, c2 }: Range, heights?: number[]) {
  return (heights ? heights.slice(r1, r2 + 1).filter(Boolean).length : r2 - r1 + 1) * (c2 - c1 + 1);
}

type CellChange = [row: number, column: number, input: string];

export interface CellCopy {
  tsv: string;
  raws: string[][];
  cut: CellChange[];
  /** What was typed into the cells that were cut. On the sheet they are from, by all the names it has had since, they go on as they are, formulas too. */
  moved?: { names: string[]; inputs: string[][] };
  /** Those of the rows and columns that showed, counted from the first that was picked. The empty ones at the end, which `raws` leaves out, are among them. */
  rows: number[]; columns: number[];
  /** Where they stand, as long as that is known. */
  source?: { sheet: string; area: Area };
}
/** Whether a text of the clipboard is what was copied here. A clipboard may add a line break at its end. */
export function isOwn(own: CellCopy, text: string) {
  const [copied, now] = [own.tsv, text].map(each => each.replace(/\r\n/g, "\n"));
  return now === copied || now === copied + "\n";
}

/** Tab-separated text as Excel puts on the clipboard. The quote in 1/2" needs no others around it. */
function quoteField(value: string): string {
  return /^"|[\t\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

type CellReader = (row: number, column: number) => string;
/** What these cells show, as it goes on the clipboard, and its rows: always the first, but not thousands of empty ones at the end. */
export function written(rows: number[], columns: number[], textAt: CellReader, rawAt: CellReader) {
  let end = rows.length;
  while (end > 1 && columns.every(c => textAt(rows[end - 1], c) === "" && rawAt(rows[end - 1], c) === "")) end--;
  const shown = rows.slice(0, end);
  return { shown, tsv: shown.map(r => columns.map(c => quoteField(textAt(r, c))).join("\t")).join("\r\n") };
}

/** Only cells actually put on the clipboard may be removed by a cut. */
export function copyCells(
  sheet: Pick<SheetInfo, "name" | "rowHeights" | "colWidths">, target: Range,
  textAt: CellReader, rawAt: CellReader, cutInput?: CellReader,
): CellCopy | null {
  const between = (from: number, to: number, sizes: number[]) => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter(i => sizes[i] !== 0);
  const { r1, c1, r2, c2 } = target, columns = between(c1, c2, sheet.colWidths), all = between(r1, r2, sheet.rowHeights);
  if (!columns.length || !all.length) return null;
  const { shown: rows, tsv } = written(all, columns, textAt, rawAt);
  const cut: CellChange[] = [], raws = rows.map(r => columns.map(c => rawAt(r, c)));
  // A formula with no cached result contributes nothing to the clipboard.
  if (cutInput) for (const r of rows) for (const c of columns) if (textAt(r, c) || rawAt(r, c)) cut.push([r, c, cutInput(r, c)]);
  const from = cutInput ? { moved: { names: [sheet.name], inputs: rows.map(r => columns.map(c => cutInput(r, c))) } } : { source: { sheet: sheet.name, area: [r1, c1, r2, c2] as Area } };
  return { ...from, tsv, raws, cut, rows: all.map(r => r - r1), columns: columns.map(c => c - c1) };
}

/** The lines that `count` others go to: those that show among the picked ones where these are `whole` times as many, or else the next ones that show. */
export function linesFor(first: number, last: number, count: number, whole: number, sizes: number[], most: number): number[] {
  const until = (over: (at: number, lines: number[]) => boolean) => { const lines: number[] = []; for (let at = first; !over(at, lines); at++) if (sizes[at] !== 0) lines.push(at); return lines; };
  const picked = until(at => at > last);
  return picked.length && picked.length % whole === 0 ? picked : until((at, { length }) => length === count || at >= most);
}
/** Lines that go to others, over and over, in runs that stand together on both sides. Excel itself repeats what it copies as a whole. */
function runsOf(from: number[], to: number[]) {
  const runs: { from: number; high: number; to: number; many: number }[] = [], together = (lines: number[]) => lines[lines.length - 1] - lines[0] === lines.length - 1;
  if (together(from) && together(to)) return [{ from: from[0], high: from.length, to: to[0], many: to.length }];
  to.forEach((line, i) => {
    const last = runs[runs.length - 1], at = from[i % from.length], next = !!last && line === last.to + last.many;
    if (next && from.length === 1) last.many++;
    else if (next && i % from.length && at === last.from + last.high) { last.high++; last.many++; }
    else runs.push({ from: at, high: 1, to: line, many: 1 });
  });
  return runs;
}
/** Which cells go to which others, as areas. */
export const partsOf = (fromRows: number[], fromColumns: number[], rows: number[], columns: number[]) => {
  const across = runsOf(fromColumns, columns);
  return runsOf(fromRows, rows).flatMap(down => across.map((side): [from: Area, to: Area] =>
    [[down.from, side.from, down.from + down.high - 1, side.from + side.high - 1], [down.to, side.to, down.to + down.many - 1, side.to + side.many - 1]]));
};

/** A field in quotes, up to where it ends. A quote that only begins a text belongs to it. */
const QUOTED = /"((?:[^"]|"")*)"(?=[\t\r\n]|$)/y;
function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", fresh = true;
  const close = () => { row.push(field); field = ""; fresh = true; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    QUOTED.lastIndex = i;
    const quoted = char === '"' && fresh && QUOTED.exec(text);
    if (quoted) { field = quoted[1].replace(/""/g, '"'); fresh = false; i += quoted[0].length - 1; }
    else if (char === "\t") close();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      close();
      rows.push(row);
      row = [];
    } else { field += char; fresh = false; }
  }
  if (!fresh || row.length) { close(); rows.push(row); }
  return rows;
}

/** Resolve the clipboard into a bounded edit before changing any cells. It may reach beyond the sheet, which then has to grow. */
export function planPaste(
  sheet: Pick<SheetInfo, "name" | "rows" | "cols" | "rowHeights" | "colWidths">,
  target: Range,
  text: string,
  own: CellCopy | null,
  filtered: boolean,
): { area: Range; changes: CellChange[]; /** One value for all of the cells. */ fill: boolean } | { error: string } | null {
  const normalized = text.replace(/\r\n/g, "\n");
  // A last row formatted to show nothing still has a raw value. Check for
  // an exact copy before stripping a newline added by the system clipboard.
  const mine = own && isOwn(own, text) ? own : null, typed = mine?.moved?.names.includes(sheet.name) ? mine.moved.inputs : undefined, matrix = typed ?? mine?.raws ?? parseTsv(normalized === "\n" ? "" : normalized);
  if (!matrix.length) return null;
  // One that was just typed has no result yet, and as it is it would mean other cells there.
  if (mine && !typed && matrix.some(row => row.some(value => value.startsWith("=")))) return { error: t("Some formulas aren't calculated yet. Tap Calculate now, then copy again.") };
  const { r1, c1 } = target, [whole, side] = mine ? [mine.rows.length, mine.columns.length] : [matrix.length, matrix.reduce((width, row) => Math.max(width, row.length), 0)], one = whole === 1 && side === 1;
  let high = whole, wide = side;
  // For what is empty the sheet need not grow.
  while (r1 + high > sheet.rows && high > 1 && !matrix[high - 1]?.some(Boolean)) high--;
  while (c1 + wide > sheet.cols && wide > 1 && matrix.every(row => !row[wide - 1])) wide--;
  // What is copied here is what shows, so it goes where it shows, and over and over where there is room. One value goes into all that is picked, and nowhere else.
  const again = one || !!mine && !mine.moved, count = one ? 0 : 1;
  const rows = linesFor(r1, again ? target.r2 : r1, high * count, whole, mine || filtered ? sheet.rowHeights : [], MAX_ROWS), columns = linesFor(c1, again ? target.c2 : c1, wide * count, side, mine ? sheet.colWidths : [], MAX_COLS);
  if (one && !(rows.length && columns.length)) return null;
  if (rows.length < high || columns.length < wide || rows.length * columns.length > MAX_RANGE_CELLS) return { error: t("Paste range is too large.") };
  const changes = rows.flatMap((r, i) => columns.map((c, j): CellChange => [r, c, matrix[i % whole]?.[j % side] ?? ""]));
  return { area: { r1: rows[0], c1: columns[0], r2: rows[rows.length - 1], c2: columns[columns.length - 1] }, changes, fill: one };
}
