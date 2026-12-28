import { useToast } from "../../../host/ui";
import { type Area, LAST_COL, LAST_ROW, MAX_COLS, MAX_ROWS, type RowFilter } from "../shared";
import { MAX_RANGE_CELLS, rangeCells } from "./clipboard";
import type { Copying } from "./copying";
import type { Edits } from "./edits";
import type { Filters } from "./filters";
import type { Formats } from "./formats";
import { meet, numberOf } from "./looks";
import { keyOf, nearestShown, rangeName } from "./model";
import type { Rows } from "./rows";
import type { Typed } from "./saving";
import { type Picked, selectionAt } from "./selection";
import type { Sheets } from "./sheets";
import { picks, type Work } from "./versions";
import { t } from "../../../core/shared/words";

/** Rows or columns, from the first to the last. */
const lines = (rows: boolean, first: number, last: number): Area => rows ? [first, 0, last, 0] : [0, first, 0, last];
/** A filter by the time so many rows or columns were put in before `at`, or taken out from there on for a `count` below 0. */
export function moved(filter: RowFilter | undefined, rows: boolean, at: number, count: number): RowFilter | undefined {
  // One that is taken out leaves its place to the one behind it.
  const to = (line: number) => line < at ? line : Math.max(at, line + count);
  if (!filter) return undefined;
  if (rows) return { ...filter, from: to(filter.from), ...(filter.to !== undefined && { to: count > 0 ? to(filter.to) : to(filter.to + 1) - 1 }) };
  return { ...filter, columns: filter.columns.filter(({ col }) => col < at || col >= at - Math.min(0, count)).map(({ col, values }) => ({ col: to(col), values })) };
}
export type Sum = "SUM" | "AVERAGE" | "COUNT" | "MAX" | "MIN";
/** More would leave no room for the rest of the table. */
const MOST_FROZEN = { rows: 40, cols: 15 };

/** What is done to a sheet besides typing and looks: rows and columns, filling, sums, order, and the sheets themselves. Most of it the PC's Excel does, by `work`. */
export function useWorking({ book, sheetIndex, dataOf }: Sheets, { fileSheet, sheet, filter, filtering, wait }: Filters, { inputAt, waiting, setCells, change }: Edits, { ensureRows }: Rows, { selection: { active }, rangeRef, setSelection }: Picked,
  { target }: Formats, { carry }: Copying, held: () => boolean, commit: () => void, work: (...what: Parameters<Work>) => unknown) {
  const toast = useToast(), name = book.sheets[sheetIndex], data = dataOf(sheetIndex), { r, c } = active;
  /** Takes over what is typed, and says whether anything can be done now. What moves rows is not for a table of which only some show. */
  const ready = (whole = false) => {
    commit();
    const why = wait ?? (whole && filtering ? t("Clear the filter first") : null);
    if (why) toast.show(why);
    return !why && !held();
  };
  /** The first and the last row or column that is picked, or nothing where all of them are. */
  const picked = (rows: boolean): [first: number, last: number] | undefined => {
    const { r1, c1, r2, c2 } = rangeRef.current;
    if (!(rows ? r1 === 0 && r2 >= sheet.rows - 1 : c1 === 0 && c2 >= sheet.cols - 1)) return rows ? [r1, r2] : [c1, c2];
    toast.show(rows ? t("All rows are selected. Select only the rows you need.") : t("All columns are selected. Select only the columns you need."));
  };
  /** Rows or columns with the others of what is picked: those stay picked. */
  const across = (rows: boolean, first: number, last: number): Area => { const { r1, c1, r2, c2 } = rangeRef.current; return rows ? [first, c1, last, c2] : [r1, first, r2, last]; };

  const insert = (rows: boolean, behind: boolean) => {
    const at = ready(rows) && picked(rows);
    if (!at) return;
    const count = at[1] - at[0] + 1, first = behind ? at[1] + 1 : at[0];
    work([{ do: "insert", sheet: name, areas: [lines(rows, first, first + count - 1)], rows }], { filter: moved(filter, rows, first, count), pick: across(rows, first, first + count - 1) });
  };
  const remove = (rows: boolean) => {
    const at = ready() && picked(rows), areas = !at ? [] : rows ? target().map(([first, , last]) => lines(true, first, last)) : [lines(false, ...at)];
    if (areas.length) work([{ do: "remove", sheet: name, areas, rows }], { filter: areas.reduceRight<RowFilter | undefined>((left, area) => moved(left, rows, area[rows ? 0 : 1], area[rows ? 0 : 1] - area[rows ? 2 : 3] - 1), filter) });
  };
  /** Gives rows this height or columns this width, in pixels at 100%. */
  const resize = (rows: boolean, px: number) => {
    const { c1, c2 } = rangeRef.current, areas = target();
    if (areas.length) change([{ do: "size", sheet: name, areas: rows ? areas : [lines(false, c1, c1 === 0 && c2 >= sheet.cols - 1 ? LAST_COL : c2)], rows, px }]);
  };
  const hide = (rows: boolean) => {
    const at = ready() && picked(rows), sizes = rows ? sheet.rowHeights : sheet.colWidths;
    if (!at) return;
    if (!sizes.some((size, i) => size && (i < at[0] || i > at[1]))) return toast.show(rows ? t("At least one row must remain visible") : t("At least one column must remain visible"));
    resize(rows, 0);
    const next = nearestShown(sizes.map((size, i) => i < at[0] || i > at[1] ? size : 0), at[1] + 1, 1);
    setSelection(selectionAt(rows ? { r: next, c } : { r, c: next }));
  };
  /** Also those right beside what is picked, as nobody can pick a hidden one. */
  const show = (rows: boolean) => {
    if (!ready()) return;
    const sizes = rows ? fileSheet.openHeights ?? fileSheet.rowHeights : fileSheet.colWidths, { r1, c1, r2, c2 } = rangeRef.current;
    let first = rows ? r1 : c1, last = rows ? r2 : c2;
    while (first > 0 && !sizes[first - 1]) first--;
    while (last < sizes.length - 1 && !sizes[last + 1]) last++;
    if (!sizes.slice(first, last + 1).includes(0)) return toast.show(rows ? t("No hidden rows in selection. Select cells above and below the hidden rows.") : t("No hidden columns in selection. Select cells next to the hidden columns."));
    work([{ do: "show", sheet: name, areas: [lines(rows, first, last)], rows }], { pick: across(rows, first, last) });
  };
  const fit = (rows: boolean) => {
    const { r1, c1, r2, c2 } = rangeRef.current;
    if (ready()) work([{ do: "fit", sheet: name, areas: [rows ? lines(true, r1, r2) : lines(false, c1, c2)], rows }]);
  };
  const freeze = (r: number, c: number) => {
    if (!ready()) return;
    if (r > MOST_FROZEN.rows || c > MOST_FROZEN.cols) return toast.show(t("Frozen area is too large for the screen. Select the cell just below the rows and right of the columns to freeze."));
    change([{ do: "freeze", sheet: name, areas: [[r, c, r, c]] }]);
  };

  /** Fills what is picked with its first row or column, or with the one before it where that is all there is of them. */
  const fill = (down: boolean) => {
    // Of a whole column it is what the table has, and not the million rows of the sheet.
    const { c1, r2, c2 } = rangeRef.current, areas = target().flatMap(([first, left, last, right]): Area[] => first > r2 ? [] : [[first, left, Math.min(last, r2), right]]);
    if (!areas.length) return;
    if (rangeCells(rangeRef.current) > MAX_RANGE_CELLS) return toast.error(t("Selection is too large to fill."));
    const [[top]] = areas, sizes = down ? sheet.rowHeights : sheet.colWidths, one = down ? top === r2 : c1 === c2, first = down ? top : c1, from = one ? nearestShown(sizes, first - 1, -1) : first;
    if (one && (first === 0 || from >= first)) return toast.show(down ? t("No value above to fill") : t("No value to the left to fill"));
    // Rows that a filter hides stay as they are.
    void carry(areas.flatMap(([r1, , r2]): [Area, Area][] => down ? r2 > from ? [[[from, c1, from, c2], [Math.max(r1, from + 1), c1, r2, c2]]] : [] : [[[r1, from, r2, from], [r1, from + 1, r2, c2]]]));
  };
  /** Goes on from what stands in the first cells. */
  const series = () => {
    const { r1, c1, r2, c2 } = rangeRef.current;
    if (!ready(true)) return;
    if (r1 === r2 && c1 === c2) return toast.show(t("Select from the first cell with a value through the cells to fill"));
    if (rangeCells(rangeRef.current) > MAX_RANGE_CELLS) return toast.error(t("Selection is too large to fill."));
    work([{ do: "series", sheet: name, areas: [[r1, c1, r2, c2]], down: r2 > r1 }]);
  };

  /** The cells to put in order: those that are picked, or a cell of the table that one column stands in, as the other columns belong to it. */
  const table = (): Area => {
    const { r1, c1, r2, c2 } = rangeRef.current;
    if (c1 !== c2 && !(c1 === 0 && c2 >= sheet.cols - 1)) return [r1, c1, r2, c2];
    // Above the table may be a title.
    let at = r1;
    while (at < r2 && !(inputAt(at, c) && inputAt(at + 1, c))) at++;
    return at < r2 ? [at, c, at, c] : [r, c, r, c];
  };
  const sort = (down: boolean) => { if (ready(true)) work([{ do: "sort", sheet: name, areas: [table()], by: c, down }], { pick: area => picks(area, { r: area[0], c }), said: () => t("Sorted") }); };
  /** Leaves out the rows that are there already, going by all of their cells or by those in this column. */
  const unique = (one: boolean) => {
    if (ready(true)) work([{ do: "unique", sheet: name, areas: [table()], ...(one && { by: c }) }], { pick: area => picks(area, { r: area[0], c }), vain: t("No duplicate rows found"), said: gone => t("Removed {0} duplicate {0|row|rows}", gone) });
  };
  const replace = (find: string, text: string) => {
    if (ready(true)) work([{ do: "replace", sheet: name, areas: [[0, 0, LAST_ROW, LAST_COL]], find, with: text }], { vain: t("No matching cells on this sheet"), said: gone => t("Replaced {0} {0|cell|cells}", gone!.toLocaleString()) });
  };

  /** How far up cells go on like that, which may be further than what is here. */
  const climb = async (at: number, like: (r: number) => boolean) => {
    while (at > 0 && (data.chunks.has(at - 1, at) || await ensureRows(sheetIndex, at - 500, at)) && like(at - 1)) at--;
    return at;
  };
  const counts = (r: number, c: number) => r >= 0 && c >= 0 && numberOf(data.cells.get(keyOf(r, c)), data.pending.get(keyOf(r, c))) !== undefined;
  /** Sums up what stands above a cell, or else to the left of it. Of several cells it is their columns, into the empty ones at their end or right below. */
  const sum = async (how: Sum) => {
    if (!ready()) return;
    const picked = rangeRef.current, { r1, c1, r2, c2 } = picked, some = (first: number, last: number, is: (at: number) => boolean) => { while (first <= last && !is(first)) first++; return first <= last; }, typed: Typed[] = [], put = (r: number, c: number, r1: number, c1: number, r2: number, c2: number) => typed.push([r, c, `=${how}(${rangeName({ r1, c1, r2, c2 })})`]);
    const empty = (r1: number, c1: number, r2: number, c2: number) => !some(r1, r2, r => some(c1, c2, c => !!inputAt(r, c)));
    if (rangeCells(picked) > MAX_RANGE_CELLS) return toast.error(t("Selection is too large to sum. Select only cells with numbers."));
    if (!await ensureRows(sheetIndex, r1, r2 + 2)) return;
    if (r1 === r2 && c1 === c2 || data.info.merges.some(([top, left, bottom, right]) => top === r1 && left === c1 && bottom === r2 && right === c2)) {
      // The numbers may begin a little further up, or else to the left.
      const above = await climb(r1, r => !inputAt(r, c1)), top = await climb(above, r => counts(r, c1));
      let before = c1;
      while (before > 0 && !inputAt(r1, before - 1)) before--;
      let first = before;
      while (counts(r1, first - 1)) first--;
      if (top < above && (above === r1 || first === before || before !== c1)) put(r1, c1, top, c1, r1 - 1, c1);
      else if (first < before) put(r1, c1, r1, first, r1, c1 - 1);
      else return toast.show(t("Select a cell with numbers above or to the left"));
    } else {
      let last = r2, end = c2;
      while (last > r1 && empty(last, c1, last, c2)) last--;
      while (end > c1 && empty(r1, end, last, end)) end--;
      const right = end < c2 || r1 === r2, below = r1 < r2 && (last < r2 || end === c2);
      if (right) for (let r = r1; r <= last; r++) { const row = r; if (some(c1, end, c => counts(row, c))) put(r, end + 1, r, c1, r, end); }
      if (below) for (let c = c1; c <= end; c++) { const column = c; if (some(r1, last, r => counts(r, column))) put(last + 1, c, r1, c, last, c); }
      if (!typed.length) return toast.show(t("Select cells with numbers"));
      // A mean of means is none of all.
      if (right && below) put(last + 1, end + 1, r1, c1, last, end);
    }
    // Another result may take the place of one, but nothing else is lost for it. What is hidden, by a merged cell too, or lies behind all that is read here nobody sees.
    if (typed.some(([r, c]) => !/^(?:=(?:SUM|AVERAGE|COUNT|MAX|MIN)\([^()]*\))?$/i.test(inputAt(r, c)) || r >= MAX_ROWS || c >= MAX_COLS || sheet.rowHeights[r] === 0 || sheet.colWidths[c] === 0
      || data.info.merges.some(merge => meet(merge, [r, c, r, c]) && (merge[0] !== r || merge[1] !== c))))
      return toast.show(t("No empty cell for the result. Select an empty cell or insert a blank row or column first."));
    if (held() || rangeRef.current !== picked) return;
    const at = typed[typed.length - 1];
    work([], { typed, pick: [Math.min(...typed.map(([r]) => r)), Math.min(...typed.map(([, c]) => c)), at[0], at[1]] });
  };
  /** Works out what follows from what was typed. */
  const calculate = () => { if (!ready()) return; if (waiting()) work([]); else toast.show(t("Everything is up to date")); };
  const today = () => {
    const now = new Date(), two = (n: number) => String(n).padStart(2, "0");
    if (ready() && data.chunks.has(r, r + 1)) setCells([[r, c, `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`]]);
  };

  /** What can be done with one of the sheets, by its place. */
  const names = book.sheets, sheetsAt = (index: number) => ({
    add: () => work([{ do: "add", sheet: names[index] }], { sheet: index + 1 }),
    double: () => work([{ do: "double", sheet: names[index] }], { sheet: index + 1 }),
    rename: (to: string) => work([{ do: "name", sheet: names[index], name: to }], { sheet: index, renamed: [names[index], to] }),
    move: (by: 1 | -1) => work([{ do: "move", sheet: names[index], behind: (by > 0 ? names[index + 1] : names[index - 2]) ?? null }], { sheet: index + by }),
    drop: () => work([{ do: "drop", sheet: names[index] }], { sheet: Math.min(index, names.length - 2) }),
  });
  return { insert, remove, resize, hide, show, fit, freeze, fill, series, sort, unique, replace, sum, calculate, today, sheetsAt, frozen: fileSheet.frozenRows > 0 || fileSheet.frozenCols > 0, height: fileSheet.rowHeights[r], width: fileSheet.colWidths[c], at: active };
}
export type Working = ReturnType<typeof useWorking>;
