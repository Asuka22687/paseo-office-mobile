import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { CHUNK_ROWS, type excelCellsRpc, type excelChangeRpc, type excelColumnValuesRpc, type excelFilterRpc, type excelFindRpc, type excelImageRpc, type excelOpenRpc, type excelSheetRpc, type excelSummaryRpc, packSheet, type RowFilter } from "../shared";
import type { Handler } from "../../../core/server/reads";
import { draftOf, loadBook, type OpenBook, sheetIn } from "./book";
import { cellAt, headingOf, NOTHING, NUMBER, type Sheet, STRETCH, TEXT } from "./cells";
import { drawCharts, preparePictures } from "./drawings";
import { breathe, dresserOf, keyOf } from "./dresser";
import type { Look } from "./looks";
import { pack, shown, typedNumber, typedValue } from "./show";
import { labelsRequired } from "../../../core/server/office/labels";
import { t } from "../../../core/shared/words";

export { clearBooks } from "./book";
export { excelSave } from "./save";

async function sheetOf(path: string, mtime: number, index: number) {
  const book = await loadBook(path, mtime, undefined, index);
  return { book, sheet: await sheetIn(book, index) };
}
/** How long the cells wait for looks that depend on all of a sheet, in milliseconds. */
const LOOKS_MS = 100, LATE = Symbol("late");
/** The rows as they look with their conditional formats, as far as those are known in time. */
async function rowsOf(sheet: Sheet, start: number, end: number, whole = false, inputs: [row: number, col: number, input: string][] = []) {
  const until = whole ? Infinity : performance.now() + LOOKS_MS, soon = async <T>(work: Promise<T>) => whole ? work : Promise.race([work, wait(Math.max(0, until - performance.now()), LATE)]), edits = new Map(inputs.map(([row, col, input]) => [keyOf(row, col), valueIn(sheet, row, col, input)]));
  // Trouble with the looks only costs those, never the cells.
  const found = await soon(dresserOf(sheet, edits).catch(() => undefined)), dresser = found === LATE ? undefined : found, all = found !== LATE && await soon(dresser?.ready(start, end) ?? Promise.resolve()) !== LATE;
  for (;;) {
    const lost = dresser?.lost(), packed = await pack(sheet, start, end, dresser, until);
    if (!packed) return { ...(await pack(sheet, start, end))!, more: true };
    // Half of the cells with a color and half without would say something wrong. The app asks again for the rows it had before.
    if (lost === dresser?.lost()) return { ...packed, ...(!all && { more: true }), ...(lost && !edits.size && { lost }) };
  }
}
const opened = async (book: OpenBook, index: number) => {
  const sheet = await sheetIn(book, index, true), info = { ...packSheet(sheet.info), heading: headingOf(sheet) };
  return { info, ...sheet.working ? { ...(await pack(sheet, 0, CHUNK_ROWS))!, more: true } : await rowsOf(sheet, 0, CHUNK_ROWS) };
};

const about = async (book: OpenBook, wanted: number) => {
  const sheet = book.names[wanted] ? wanted : 0;
  return {
    path: book.path, name: basename(book.path), mtime: book.version.mtimeMs, sheets: book.names, sheet, changes: true, moves: true, first: await opened(book, sheet),
    saveBlocked: !book.mayEdit ? t("This file's sensitivity label only allows viewing, not editing.") : book.labelled || !await labelsRequired() ? null
      : t("Can't save without a sensitivity label. Set one in Excel on this PC."),
  };
};
export const excelOpen: Handler<typeof excelOpenRpc> = async ({ path, password, sheet = 0 }) => about(await loadBook(path, undefined, password, sheet), sheet);
export const excelChange: Handler<typeof excelChangeRpc> = async ({ path, mtime, edits, changes, sheet }) => {
  const book = await loadBook(path, draftOf(path, mtime, { edits, changes }), undefined, sheet);
  return { ...await about(book, sheet), ...(book.did && { did: book.did }) };
};
export const excelSheet: Handler<typeof excelSheetRpc> = async ({ path, mtime, sheet: index }) => {
  return opened(await loadBook(path, mtime, undefined, index), index);
};
export const excelCells: Handler<typeof excelCellsRpc> = async ({ path, mtime, sheet: index, start, end, whole, edits }) => {
  return rowsOf((await sheetOf(path, mtime, index)).sheet, start, end, whole, edits);
};

export const excelImage: Handler<typeof excelImageRpc> = async ({ path, mtime, image }) => {
  const chart = image.startsWith("chart-"), index = Number(/\d+/.exec(image)), key = (chart ? "chart" : "") + index, { book } = await sheetOf(path, mtime, index), { pictures } = book, drawn = book.media.get(image);
  // One run for all charts and shapes, or for all pictures of the sheet.
  const ready = typeof drawn === "function" ? drawn : pictures.get(key) ?? (chart ? drawCharts : preparePictures)(book, index);
  if (typeof ready !== "function") pictures.set(key, ready);
  const picture = await (typeof ready === "function" ? ready() : ready.then(find => find(image))).catch((error: unknown) => {
    // The next request tries again.
    if (pictures.get(key) === ready) pictures.delete(key);
    throw error;
  });
  if (!picture) throw new Error(chart ? t("Couldn't render this chart or shape as an image.") : t("Can't display this image."));
  return { data: (typeof picture.data === "string" ? await readFile(picture.data) : picture.data).toString("base64"), mime: picture.mime };
};

// ---- Work over whole sheets, which the app only has the rows of that it has scrolled to

function textAt(sheet: Sheet, row: number, column: number): string {
  if (row >= sheet.end) return "";
  const cells = sheet.cells(row), i = cellAt(cells, row, column);
  return i < 0 ? "" : shown(sheet, cells, i);
}
/** What an unsaved input will be in its cell, where that is known: one for text keeps all as it is, and 30 in one for percents is 30%, as MayBePercent in workers/office.cs has it. */
function valueIn(sheet: Sheet, row: number, column: number, input: string) {
  const cells = row < sheet.end ? sheet.cells(row) : null, i = cells ? cellAt(cells, row, column) : -1;
  const look = i < 0 ? sheet.rowLooks.get(row) ?? sheet.columnLooks[column] : cells!.look[i];
  const { text, format } = look === undefined ? {} as Partial<Look> : sheet.look(look), value = text ? (input.startsWith("'") ? input.slice(1) : input || null) : typedValue(input);
  return typeof value === "number" && format?.percent && Math.abs(value) >= 1 && /^ *[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)? *$/.test(input) ? value / 100 : value;
}
/** Whether a row passes. One that is not in the file is a row of empty cells. */
function passes(sheet: Sheet, { columns }: Pick<RowFilter, "columns">) {
  const wanted = columns.map(({ col, values }) => ({ col, values: new Set(values) }));
  return (row: number) => wanted.every(({ col, values }) => values.has(textAt(sheet, row, col)));
}
/** One past the last row a filter looks at. */
const lastOf = (sheet: Sheet, to = Infinity) => Math.min(sheet.end, sheet.info.rows, to + 1);

const FIND_LIMIT = 2000;
/** Finds the cells whose text, number or formula has `query` in it, in small or capital letters, in every sheet: 12,345 is found as 12345 too. */
export const excelFind: Handler<typeof excelFindRpc> = async ({ path, mtime, query }) => {
  const book = await loadBook(path, mtime), needle = query.toLowerCase(), matches: [number, number, number][] = [], has = (text: string) => text.toLowerCase().includes(needle);
  /** Most searches are for words, which no number shows. */
  const about = ({ format }: Look) => ({ plain: format.show("a") === "a", possible: [...needle].every(letter => format.letters.includes(letter)) });
  let known: Sheet | undefined, texts = new Map<number, boolean>(), looks: ReturnType<typeof about>[] = [];
  for (const index of book.names.keys()) {
    const sheet = await sheetIn(book, index);
    // The sheets of most workbooks share these.
    if (known?.text !== sheet.text) { texts = new Map(); looks = []; }
    known = sheet;
    for (let first = 0; first < lastOf(sheet); first += STRETCH) {
      await breathe();
      const cells = sheet.cells(first), { start, col, kind, value, look, formula } = cells;
      for (let row = 0; row < STRETCH; row++) for (let i = start[row]; i < start[row + 1]; i++) {
        if (kind[i] === NOTHING || col[i] >= sheet.info.cols) continue;
        const { possible, plain } = looks[look[i]] ??= about(sheet.look(look[i]));
        let found: boolean | undefined;
        if (kind[i] === NUMBER) found = possible && (has(shown(sheet, cells, i)) || has(typedNumber(value[i], sheet.look(look[i]))));
        else if (kind[i] !== TEXT || !plain) found = has(shown(sheet, cells, i));
        else if ((found = texts.get(value[i])) === undefined) texts.set(value[i], found = has(sheet.text(value[i])));
        if (!found && !(formula[i] && has(sheet.formula(formula[i], first + row, col[i])))) continue;
        if (matches.length >= FIND_LIMIT) return { matches, truncated: true };
        matches.push([index, first + row, col[i]]);
      }
    }
  }
  return { matches, truncated: false };
};

/** What Excel says about the selected cells below the sheet. */
export const excelSummary: Handler<typeof excelSummaryRpc> = async ({ path, mtime, sheet: index, area: [top, left, bottom, right], filter, edits = [] }) => {
  const { sheet } = await sheetOf(path, mtime, index), pass = filter && passes(sheet, filter), heights = filter && sheet.info.openHeights || sheet.info.rowHeights, visible = (row: number) => heights[row] !== 0 && (!pass || row < filter.from || row >= lastOf(sheet, filter.to) || pass(row));
  const edited = new Set<number>(), summary = { numbers: 0, filled: 0, sum: 0, min: null as number | null, max: null as number | null, partial: false };
  let maxAbs = 0;
  const add = (value: number) => {
    summary.numbers++; summary.filled++; summary.sum += value; maxAbs = Math.max(maxAbs, Math.abs(value));
    summary.min = Math.min(summary.min ?? value, value); summary.max = Math.max(summary.max ?? value, value);
  };
  for (const [row, col, input] of edits) {
    if (row < top || row > bottom || col < left || col > right) continue;
    edited.add(keyOf(row, col));
    if (!input || !visible(row)) continue;
    const value = valueIn(sheet, row, col, input);
    if (typeof value === "number") { add(value); continue; }
    summary.filled++;
    if (value === undefined) summary.partial = true;
  }
  for (let row = Math.max(0, top); row < Math.min(bottom + 1, lastOf(sheet)); row++) {
    if (row % STRETCH === 0) await breathe();
    if (!visible(row)) continue;
    const { start, col, kind, value } = sheet.cells(row);
    for (let i = start[row % STRETCH]; i < start[row % STRETCH + 1]; i++) {
      if (kind[i] === NOTHING || col[i] < left || col[i] > right || edited.size && edited.has(keyOf(row, col[i]))) continue;
      if (kind[i] === NUMBER) add(value[i]);
      else if (kind[i] !== TEXT || sheet.text(value[i])) summary.filled++;
    }
  }
  // What adding 100.1, 200.2 and -300.3 leaves is dust to Excel, too. A cent between two trillions is not.
  if (Math.abs(summary.sum) <= maxAbs * 2 ** -50) summary.sum = 0;
  return summary;
};

/** As many as Excel lists. */
const COLUMN_VALUES = 10_000;
/** Not "ko", which puts Hangul before the Latin letters: Excel has it behind them. */
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export const excelColumnValues: Handler<typeof excelColumnValuesRpc> = async ({ path, mtime, sheet: index, col, from, to, others = [] }) => {
  const { sheet } = await sheetOf(path, mtime, index), pass = passes(sheet, { columns: others }), counts = new Map<string, number>();
  let truncated = false;
  for (let row = Math.max(0, from); row < lastOf(sheet, to); row++) {
    if (row % STRETCH === 0) await breathe();
    if (!pass(row)) continue;
    const text = textAt(sheet, row, col), count = counts.get(text);
    if (count === undefined && counts.size >= COLUMN_VALUES) truncated = true;
    else counts.set(text, (count ?? 0) + 1);
  }
  // In reading order, numbers by size, with the empty value last as Excel lists it.
  return { values: [...counts].sort(([a], [b]) => a === "" ? 1 : b === "" ? -1 : collator.compare(a, b)), truncated };
};

export const excelFilter: Handler<typeof excelFilterRpc> = async ({ path, mtime, sheet: index, filter }) => {
  const { sheet } = await sheetOf(path, mtime, index), pass = passes(sheet, filter), runs: number[] = [];
  let kept = 0;
  for (let row = Math.max(0, filter.from); row < lastOf(sheet, filter.to); row++) {
    if (row % STRETCH === 0) await breathe();
    const value = pass(row) ? 1 : 0;
    kept += value;
    if (runs.length && runs[runs.length - 2] === value) runs[runs.length - 1]++;
    else runs.push(value, 1);
  }
  return { shown: runs, kept };
};
