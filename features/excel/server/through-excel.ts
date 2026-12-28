import { stat } from "node:fs/promises";
import { setImmediate as breathe } from "node:timers/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { EXCEL_EXTENSIONS } from "../../../core/shared/file-types";
import type { Area, CellStyle, Done } from "../shared";
import { ANY_LOCK, assertPlainOfficeFile, checkVersion, type FileVersion } from "../../../core/server/office/files";
import { runOffice } from "../../../core/server/office/runner";
import type { Book } from "./book";
import { areasIn, BOOL, type Cells, describe, Draft, ERROR, MAX_COLS, MAX_ROWS, NOTHING, NUMBER, type Over, parseArea, type Sheet, STRETCH, TEXT } from "./cells";
import { pictureFrom, type RawDrawing } from "./drawings";
import { formatOf } from "../format";
import type { Rule } from "./conditions";
import { colorsOf, type Dress, type Look, mixed } from "./looks";
import { whyNot } from "./refused";
import { Texts } from "./rows";
import { presetOf, type Table } from "./tables";
import { serialOf } from "../numbers";
import { attributes, elements, NONE, unescapeXml } from "./xml";
import { korean, t } from "../../../core/shared/words";

// Workbooks the plugin cannot read by itself: the old and the less usual formats, and those a sensitivity label
// encrypted. The PC's Excel opens them, hidden and read-only, with the rights of whoever is signed in, and tells
// what is in them (workers/office.cs). Here that becomes the same as any other workbook, so that viewing, searching,
// editing and saving need not know where it came from. Nothing of it is written to the disk.

export const NO_RIGHT = () => t("This document's sensitivity label doesn't allow reading its contents."), OUTDATED = () => t("File changed elsewhere. Refresh to see the latest.");

/** What Excel tells of a sheet, by its number among those that are not hidden. */
interface ToldSheet {
  /** Excel's own XML for the cells, packed. */
  cells: string;
  /** Where the used cells begin, and where the first one with something in it is (0 for none), counted from 1. */
  firstRow: number; firstFilled: number;
  /** Every formula as [row, column, text], packed. Null when there is none. */
  formulas: string | null;
  /** How many there are of each. More about them comes after the sheet, as `Dressed`. */
  conditions: number; tables: number;
  frozenRows: number; frozenColumns: number; gridLines: boolean; zoom: number;
  /** Whether there is something behind the rows and columns that were asked for. */
  moreRows?: boolean; moreColumns?: boolean;
  filter: string | null;
  /** The cells with filters that hide rows. */
  filtered?: string;
  lists: { cells: string; options: string[] }[];
  /** The number of each, and its place in points from the sheet's corner. */
  drawings: [id: number, x: number, y: number, width: number, height: number][];
}
/** Excel did not open the workbook. For one with a password this is all it says about a wrong one. */
export class NotOpened extends Error {}

const unpack = async (packed: string) => (await promisify(gunzip)(Buffer.from(packed, "base64"))).toString("utf8");
/** Pixels in a point. */
const PX = 4 / 3;

/** Resolves as soon as Excel has the workbook open. The sheets follow, the one at `first` before the others, and then the pictures. With `done` it is as it would be with that done to it, which Excel only does in its memory. */
export async function readThroughExcel(path: string, version: FileVersion, password?: string, first = 0, done?: Done): Promise<Book> {
  if (process.platform !== "win32") throw new Error(done ? t("This action requires Excel on a Windows PC.") : t("This file format requires Excel on a Windows PC."));
  const known: Promise<Sheet>[] = [], excel = runOffice(done ? "change" : "read", { path, password, rows: MAX_ROWS, columns: MAX_COLS, first, ...(done && { ...done, mtime: version.mtimeMs, size: version.size }) }, {
    lane: "excel", before: () => assertPlainOfficeFile(path, EXCEL_EXTENSIONS, t("Excel"), version, ANY_LOCK), heard: (name, length) => { book.size += length * (typeof name === "number" ? 8 : 1); },
  });
  const told = <T>(name: string | number, last = false) => excel.told<T>(name, last).catch((error: Error) => {
    const [, reason] = /^OPEN:([\s\S]*)$/.exec(error.message) ?? [];
    const why = whyNot(error.message);
    throw why ? new Error(why) : error.message === "NO_RIGHT" ? new Error(NO_RIGHT()) : error.message === "TOO_BIG" ? new Error(t("This file has too much content to open here.")) : error.message === "CHANGED" ? new Error(OUTDATED())
      : reason === undefined ? error : new NotOpened(t("Excel on this PC couldn't open the file: {0}", reason));
  });
  let reading = true;
  excel.done.catch(() => {}).finally(() => { reading = false; });
  const book: Book = {
    names: [], labelled: false, mayEdit: false, media: new Map(), charts: new Map(), size: 0,
    part: async () => null, close: () => { excel.stop(); return reading; },
    sheet: index => known[index] ??= told<ToldSheet>(index, true).then(sheet => read(index, sheet)),
  };
  if (done) book.did = await told<Book["did"]>("did", true) ?? undefined;
  const { late = false, ...about } = await told<Pick<Book, "names" | "labelled" | "mayEdit"> & { /** It counts days from 1904. */ late?: boolean }>("book");
  Object.assign(book, about);
  // It is this version that Excel has open, whatever becomes of the file.
  try { checkVersion(await stat(path), version); } catch (error) { excel.stop(); throw error; }
  return book;

  async function read(index: number, { cells, firstRow, firstFilled, formulas, lists, drawings, conditions, tables, frozenRows, frozenColumns, gridLines, zoom, moreRows, moreColumns, filter, filtered = "" }: ToldSheet): Promise<Sheet> {
    const table = await readTable(await unpack(cells), firstRow, firstFilled, formulas ? JSON.parse(await unpack(formulas)) : [], late);
    return {
      ...table, ...(conditions + tables > 0 && { over: async () => {
        const more = await told<Dressed | null>(index + "+");
        if (!more) return { rules: [], tables: [], late, name: () => undefined, other: async () => undefined };
        const others = new Map(Object.entries(more.others).map(([name, sheet]) => [name.toLowerCase(), sheet])), names = new Map(Object.entries(more.names).map(([name, meant]) => [name.toLowerCase(), bare(meant)]));
        return {
          ...undressed(more), late, name: name => names.get(name.toLowerCase()),
          async other(name) {
            const hidden = others.get(name), shown = book.names.findIndex(each => each.toLowerCase() === name);
            return hidden ? readTable(await unpack(hidden.cells), hidden.firstRow, hidden.firstFilled, [], late) : shown < 0 ? undefined : book.sheet(shown);
          },
        } satisfies Over;
      } }), info: describe({
        ...table, ...(moreRows && { rows: MAX_ROWS + 1 }), ...(moreColumns && { cols: MAX_COLS + 1 }), name: book.names[index], conditional: conditions > 0, frozenRows, frozenCols: frozenColumns, gridLines, zoom, filter: parseArea(filter ?? ""), filtered: areasIn(filtered), lists: lists.map(({ cells, options }) => ({ options, ranges: areasIn(cells) })),
        drawings: drawings.map(([id, x, y, width, height]): RawDrawing => {
          const image = `${index}-${id}`;
          book.media.set(image, async () => {
            excel.ask(image);
            const drawn = await told<string | null>(image).catch(() => null);
            return drawn ? pictureFrom(drawn) : undefined;
          });
          return { kind: "image", from: [0, 0, 0, 0], at: [x * PX, y * PX], ext: [width * PX, height * PX], image };
        }),
      }),
    };
  }
}

// ---- What dresses the cells beyond their looks

/** What changes about a cell, null for what stays: a fill as Excel's number for its pattern, its color and that of the pattern, and lines as their style, weight and color. */
interface ToldDress { fill: [pattern: number | null, color: string, other: string | null] | null; color: string | null; bold: boolean | null; italic: boolean | null; strike: boolean | null; underline: boolean | null; lines: ([style: number, weight: number, color: string] | null)[] }
type ToldPoint<More = null> = [type: number, value: string | null, more: More];
type ToldRule = { cells: string } & (
  | { type: 3; points: ToldPoint<string>[] }
  | { type: 4; points: ToldPoint[]; alone: boolean; bar: { color: string; minus: string | null; gradient: boolean; line: string | null; least: number; most: number; back: boolean; axis: number } }
  | { type: 6; points: ToldPoint<[icon: number, operator: number]>[]; alone: boolean }
  | { type: 1 | 2 | 5 | 8 | 9 | 10 | 11 | 12 | 13 | 16 | 17; stop: boolean; dress: ToldDress; code: string | null; way?: number; formulas?: string[]; rank?: number; percent?: boolean; deviations?: number }
);
interface ToldTable { cells: string; style: string; head: boolean; totals: boolean; first: boolean; last: boolean; rows: boolean; columns: boolean }
interface Dressed {
  rules: ToldRule[]; names: Record<string, string>;
  /** The sheets that formulas look at, those that show without their cells. */
  others: Record<string, Pick<ToldSheet, "cells" | "firstRow" | "firstFilled"> | null>;
  tables: ToldTable[]; styles: Record<string, Record<string, { size: number; dress: ToldDress }>>; theme: string[] | null;
}
const bare = (formula: string) => formula.replace(/^=/, "");
const OPERATORS = ["between", "notBetween", "equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"], POINTS = ["num", "min", "max", "percent", "formula", "percentile", "autoMax", "autoMin"];
/** How much of a pattern is its own color, by Excel's number for it. Of those that are not here a quarter. */
const SHARES: Record<number, number> = { [-4126]: 0.75, [-4125]: 0.5, [-4124]: 0.25, 17: 0.125, 18: 0.0625 };

function dressFrom({ fill, lines, ...letters }: ToldDress, code?: string | null): Dress {
  const [top, bottom, left, right, horizontal, vertical] = lines.map(line => line ? [line[0] === -4119 || line[1] === 4 ? 3 : line[1] === -4138 ? 2 : 1, line[2]] as [number, string] : undefined);
  const chosen = <T extends object>(of: T) => Object.fromEntries(Object.entries(of).filter(([, value]) => value != null)) as { [K in keyof T]?: NonNullable<T[K]> }, [pattern, color, other] = fill ?? [];
  // A plain fill with only the color of its pattern changes nothing.
  const ground = !fill || pattern === 1 && color === "#000000" && other || pattern === 4000 ? {} : { bg: pattern === -4142 ? undefined : pattern === 1 || !pattern ? color : mixed(other ?? undefined, color, SHARES[pattern] ?? 0.25) };
  return { style: { ...chosen(letters), ...chosen({ bt: top, bb: bottom, bl: left, br: right }), ...ground }, inside: chosen({ horizontal, vertical }), code: code ?? undefined };
}
/** Conditional formats and tables as they are read from other workbooks. */
function undressed({ rules, tables, styles, theme }: Dressed) {
  const color = colorsOf((theme ?? []).map(ink => ink?.slice(1))), own = Object.fromEntries(Object.entries(styles).map(([name, parts]) => [name, Object.fromEntries(Object.entries(parts).map(([part, { size, dress }]) => [part, { ...dressFrom(dress), size }]))]));
  return {
    rules: rules.map((told, priority): Rule => {
      const rule = { cells: told.cells, priority, formulas: [] }, points = "points" in told ? told.points.map(([type, value]) => ({ type: POINTS[type], value: bare(value ?? "") })) : [];
      switch (told.type) {
        case 3: return { ...rule, type: "colorScale", points, colors: told.points.map(([, , ink]) => ink) };
        case 4: { const { color, minus, line, least, most, axis, ...bar } = told.bar; return { ...rule, type: "dataBar", points, colors: [color, minus ?? color], alone: told.alone, bar: { ...bar, line: line ?? undefined, least: least / 100, most: most / 100, axis: (["automatic", "middle", "none"] as const)[axis] ?? "automatic" } }; }
        case 6: return { ...rule, type: "iconSet", points: points.map((point, i) => ({ ...point, beyond: told.points[i][2][1] === 5 })), icons: told.points.map(([, , [icon]]) => icon), alone: told.alone };
      }
      const { type, way = 0, stop, rank, percent } = told, plain = { ...rule, stop, dress: dressFrom(told.dress, told.code) };
      return type === 5 ? { ...plain, type: "top10", rank, percent, below: way === 0 } : type === 8 ? { ...plain, type: way ? "duplicateValues" : "uniqueValues" }
        : type === 12 ? { ...plain, type: "aboveAverage", below: way % 2 === 1, equal: way === 2 || way === 3, deviations: way > 3 ? told.deviations : 0 }
        : { ...plain, type: type === 1 ? "cellIs" : type === 13 ? "notContainsBlanks" : "expression", operator: OPERATORS[way - 1], formulas: (told.formulas ?? []).map(bare) };
    }),
    tables: tables.flatMap(({ cells, style, head, totals, ...shows }): Table[] => { const area = parseArea(cells), parts = own[style] ?? presetOf(style, color); return area && parts ? [{ ...shows, area, parts, head: Number(head), totals: Number(totals) }] : []; }),
  };
}

// ---- Excel's XML for a range ("XML Spreadsheet 2003")

/** The formats Excel's XML has names for, as it writes them on a Korean PC and on an English one. */
const NAMED_FORMATS = (): Record<string, string> => ({
  Fixed: "0.00", Standard: "#,##0.00", Percent: "0.00%", Scientific: "0.00E+00", Currency: '"₩"#,##0.00;[Red]\\-"₩"#,##0.00', "Euro Currency": '"€"#,##0.00',
  "General Date": "yyyy-mm-dd h:mm", "Short Date": "yyyy-mm-dd", "Medium Date": "dd-mmm-yy", "Long Date": 'yyyy"년" m"월" d"일"',
  "Short Time": "h:mm", "Medium Time": "h:mm AM/PM", "Long Time": "h:mm:ss AM/PM",
  "Yes/No": '"Yes";"Yes";"No"', "True/False": '"True";"True";"False"', "On/Off": '"On";"On";"Off"',
  ...!korean() && { Currency: '"$"#,##0.00;[Red]\\("$"#,##0.00\\)', "General Date": "m/d/yyyy h:mm", "Short Date": "m/d/yyyy", "Medium Date": "d-mmm-yy", "Long Date": "dddd, mmmm d, yyyy" },
});
/** Excel marks the formats that name days in English. In the others `ddd` stands for `aaa`, the short name in Korean, and a single `y` for `e`. */
const written = (format: string) => format.startsWith("[ENG]") ? format.slice(5)
  : format.replace(/^\[HIJ\]/, "").replace(/"[^"]*"|\\.|ddd+|y+/g, part => part === "y" ? "e" : part.startsWith("ddd") ? "a".repeat(part.length) : part);
/** How much of a pattern is its own color. Those of thin lines are not here, nor those of thick ones, a half. */
const DENSITY: Record<string, number> = { Gray75: 0.75, Gray50: 0.5, Gray125: 0.125, Gray0625: 0.0625, HorzStripe: 0.5, VertStripe: 0.5, ReverseDiagStripe: 0.5, DiagStripe: 0.5, DiagCross: 0.5, ThickDiagCross: 0.5 };
const VERTICAL: Record<string, CellStyle["v"]> = { Top: "top", Center: "middle", Justify: "middle", Distributed: "middle" };
const HORIZONTAL: Record<string, CellStyle["h"]> = { Left: "left", Fill: "left", Justify: "left", Center: "center", Distributed: "center", CenterAcrossSelection: "center", Right: "right" };
const SIDES: Record<string, "bt" | "bb" | "bl" | "br"> = { Top: "bt", Bottom: "bb", Left: "bl", Right: "br" };
const color = (value: string | undefined) => /^#[0-9a-f]{6}$/i.test(value ?? "") ? value!.toUpperCase() : undefined;

/** Adds the looks in `<Styles>` to `looks`, and tells which one a style's name stands for. Each says only how it differs from its parent, and all from the one called Default. */
function readStyles(xml: string, looks: Look[], late: boolean): (id: string) => number {
  const own = new Map([...elements(xml, "Style")].map(style => [style.ID, style])), known = new Map<string, number>(), parts = new Map<string, Record<string, CellStyle & { code?: string }>>();
  const partsOf = (id: string): Record<string, CellStyle & { code?: string }> => {
    const found = parts.get(id);
    if (found) return found;
    const { Parent, inner = "" } = own.get(id) ?? NONE, all = id === "Default" ? {} : { ...partsOf(Parent && own.has(Parent) ? Parent : "Default") };
    for (const { Horizontal = "", Vertical = "", WrapText, Indent } of elements(inner, "Alignment")) all.align = { h: HORIZONTAL[Horizontal], across: Horizontal === "CenterAcrossSelection" || undefined, v: VERTICAL[Vertical], wrap: WrapText === "1" || undefined, indent: Number(Indent ?? 0) || undefined };
    for (const { FontName, Size = "10", Color, Bold, Italic, StrikeThrough, Underline = "None" } of elements(inner, "Font")) all.font = { // Excel leaves a size of 10 out.
      font: FontName, size: Size === "11" ? undefined : Number(Size), color: Color === "#000000" ? undefined : color(Color), bold: Bold === "1" || undefined, italic: Italic === "1" || undefined, strike: StrikeThrough === "1" || undefined, underline: Underline !== "None" || undefined,
    };
    for (const { Pattern = "None", Color, PatternColor } of elements(inner, "Interior")) all.fill = { bg: Pattern === "None" ? undefined : Pattern === "Solid" ? color(Color) : mixed(color(PatternColor), color(Color), DENSITY[Pattern] ?? 0.25) };
    for (const { Format } of elements(inner, "NumberFormat")) all.format = { code: Format && (NAMED_FORMATS()[Format] ?? written(Format)) };
    for (const { inner: lines } of elements(inner, "Borders")) {
      all.border = {};
      for (const { Position = "", LineStyle = "None", Weight, Color } of elements(lines, "Border")) if (SIDES[Position] && LineStyle !== "None") all.border[SIDES[Position]] = [LineStyle === "Double" ? 3 : Math.max(1, Number(Weight ?? 0)), color(Color) ?? "#000000"];
    }
    parts.set(id, all);
    return all;
  };
  return id => {
    let index = known.get(id);
    if (index === undefined) {
      const { code = "General", ...style } = Object.assign({}, ...Object.values(partsOf(id))) as CellStyle & { code?: string };
      known.set(id, index = looks.push({ format: formatOf(code, late), text: code === "@", style }) - 1);
    }
    return index;
  };
}

/** No row is higher, in points. For one of the usual height in an old workbook Excel may write 1535.8125. */
const HIGHEST = 409.5;
const TAG = /<(\/?)(?:\w+:)?(\w+)((?:"[^"]*"|[^">])*?)(\/?)>|([^<]+)/g;

/** The cells of a sheet from Excel's XML. Empty rows and cells are left out, and what follows them says where it is. */
export async function readTable(xml: string, firstRow = 1, firstFilled = 0, formulas: [row: number, column: number, text: string][] = [], late = false) {
  const looks: Look[] = [], texts = new Texts(Buffer.alloc(0)), table = xml.indexOf("<Table"), lookOf = readStyles(xml.slice(0, Math.max(0, table)), looks, late), merges: Area[] = [], columnLooks: number[] = [], rowLooks = new Map<number, number>(), widths: number[] = [], heights: number[] = [], hidden = new Map<number, number | undefined>(), chosen: number[] = [];
  const size = (points: string | undefined) => Math.round(Number(points ?? 0) * PX), found = { rows: 0, cols: 0, width: 64, height: 20 }, blocks: Cells[] = [], formulaAt = new Map(formulas.map(([row, column], i) => [row * 20_000 + column, i + 1]));
  // Only the first row never says where it is, even below empty ones.
  const first = firstFilled > firstRow ? /<Row\b(?:[^>]*\/>|[\s\S]*?<\/Row>)/.exec(xml.slice(table))?.[0] : undefined;
  let r = (first && /<Data\b/.test(first.replace(/<Comment\b[\s\S]*?<\/Comment>/g, "")) ? firstFilled : firstRow) - 1, c = 0, col = 0, seen = 0, whole: number | undefined, cell = {} as ReturnType<typeof attributes>, type = "", text = "", inData = false, inComment = false, draft = new Draft();
  const finish = () => {
    // Text may begin with an equals sign too.
    const at = formulaAt.get(r * 20_000 + c), formula = at && (cell.Formula || text !== formulas[at - 1][2]) ? at : 0, look = cell.StyleID ? lookOf(cell.StyleID) : whole ?? columnLooks[c - 1] ?? lookOf("Default");
    if (type === "Number" || type === "DateTime") {
      draft.add(c - 1, look, NUMBER, type === "Number" ? Number(text) : serialOf(text, late), formula);
    }
    else if (type === "Boolean") draft.add(c - 1, look, BOOL, Number(text), formula);
    else draft.add(c - 1, look, type === "Error" ? ERROR : type || formula ? TEXT : NOTHING, type || formula ? texts.add(text) : 0, formula);
    const across = Number(cell.MergeAcross ?? 0), down = Number(cell.MergeDown ?? 0);
    if (across || down) merges.push([r - 1, c - 1, r + down - 1, c + across - 1]);
    if (type || formula) { found.rows = Math.max(found.rows, r); found.cols = Math.max(found.cols, c); }
    c += across;
  };
  const next = () => { blocks.push(draft.finish()); draft = new Draft(); };
  TAG.lastIndex = Math.max(0, table);
  for (let match = table < 0 ? null : TAG.exec(xml); match; match = TAG.exec(xml)) {
    const [, closing, tag, rest, empty, words] = match;
    if (words !== undefined) { if (inData && !inComment) text += words; continue; }
    if (tag === "Comment") inComment = !closing && !empty;
    else if (inComment) continue;
    else if (tag === "Cell") {
      if (!closing) {
        cell = attributes(rest); type = ""; text = "";
        c = cell.Index ? Number(cell.Index) : c + 1;
      }
      if (closing || empty) finish();
    } else if (tag === "Data") {
      inData = !closing && !empty;
      if (!closing) type = attributes(rest).Type ?? "String";
      else text = unescapeXml(text);
    } else if (tag === "Row" && !closing) {
      const has = attributes(rest);
      r = has.Index ? Number(has.Index) : r + 1;
      c = 0;
      whole = has.StyleID ? lookOf(has.StyleID) : undefined;
      for (let last = r + Number(has.Span ?? 0); ; r++) {
        const height = Number(has.Height) <= HIGHEST ? size(has.Height) : undefined;
        if (has.Hidden === "1") { heights[r - 1] = 0; hidden.set(r - 1, height || undefined); } else if (height !== undefined) heights[r - 1] = height;
        if (whole !== undefined) rowLooks.set(r - 1, whole);
        if (has.AutoFitHeight === "0") chosen.push(r - 1);
        if (r >= last) break;
      }
      while (blocks.length < Math.floor((r - 1) / STRETCH)) next();
      draft.begin((r - 1) % STRETCH);
      // Lets other work in while a big sheet is read.
      if (++seen % 500 === 0) { const here = TAG.lastIndex; await breathe(); TAG.lastIndex = here; }
    } else if (tag === "Column" && !closing) {
      const has = attributes(rest);
      col = has.Index ? Number(has.Index) : col + 1;
      for (let last = col + Number(has.Span ?? 0); ; col++) {
        if (has.Hidden === "1") widths[col - 1] = 0; else if (has.Width) widths[col - 1] = size(has.Width);
        if (has.StyleID) columnLooks[col - 1] = lookOf(has.StyleID);
        if (col >= last) break;
      }
    } else if (tag === "Table" && !closing) {
      const { DefaultColumnWidth, DefaultRowHeight } = attributes(rest);
      if (DefaultColumnWidth) found.width = size(DefaultColumnWidth);
      if (DefaultRowHeight) found.height = size(DefaultRowHeight);
    } else if (tag === "Table") break;
  }
  next();
  return { ...found, merges, widths, heights, hidden, chosen, end: blocks.length * STRETCH, cells: (row: number) => blocks[Math.floor(row / STRETCH)], look: (index: number) => looks[index], text: (index: number) => texts.get(index), formula: (at: number) => formulas[at - 1][2], rowLooks, columnLooks };
}
