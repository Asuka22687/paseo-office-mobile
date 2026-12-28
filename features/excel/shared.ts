import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { repeatable } from "../../core/shared/repeat";

const num = z.number();
const text = z.string();
const flag = z.boolean();

const optionalNumber = num.optional();
const optionalText = text.optional();
const optionalFlag = flag.optional();

/** One border side: width in px at 100% and a `#rrggbb` color. */
type Border = [width: number, color: string];
/** How a cell looks. Sizes are in points as Excel stores them. */
export interface CellStyle {
  bg?: string; color?: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; size?: number; font?: string;
  h?: "left" | "center" | "right"; v?: "top" | "middle" | "bottom"; wrap?: boolean; indent?: number;
  /** The text stands in the middle of this cell and the empty ones behind it that are like it. */
  across?: boolean;
  bt?: Border; bb?: Border; bl?: Border; br?: Border;
  /** Of a conditional format: a bar from one part of the width to another, with a line around it or without. */
  bar?: [from: number, to: number, color: string, line?: string];
  /** An icon at the left: a sign and how far it is turned clockwise, or ○ and □ and how much of them is full, in percent. */
  icon?: [sign: string, color: string, amount: number];
  /** How a number is written, in Excel's own letters, where that is not General. */
  format?: string;
}

/** A drawing's corner: zero-based row, pixels down into it, zero-based column, pixels across. */
const fourNumbers = z.tuple([num, num, num, num]);

/**
 * A picture or connector line floating over the cells, placed by the cells it is anchored to so it
 * stays on them however the grid sizes its columns. Sizes are pixels at 100%.
 */
const drawingSchema = z.object({
  kind: z.enum(["image", "line"]),
  from: fourNumbers,
  /** The opposite corner; absent when only a size is known. */
  to: fourNumbers.optional(),
  /** Width and height, for drawings anchored by one corner only. */
  ext: z.tuple([num, num]).optional(),
  /** Clockwise degrees. At 45-135 and 225-315 the anchor box is the turned shape's outline. */
  rot: optionalNumber,
  flipH: optionalFlag,
  flipV: optionalFlag,
  /** Picture to fetch with `excel.image`. */
  image: optionalText,
  /** Fractions cut off the picture's left, top, right and bottom. */
  crop: fourNumbers.optional(),
  /** The line goes around the box, as a rectangle or an oval, instead of across. */
  around: z.enum(["rect", "oval"]).optional(),
  /** Line color, width in pixels, arrowheads at the start and end, and an elbow for bent connectors. */
  color: optionalText,
  width: optionalNumber,
  headArrow: optionalFlag,
  tailArrow: optionalFlag,
  elbow: optionalFlag,
});
export type Drawing = z.infer<typeof drawingSchema>;

/**
 * Sizes as runs: [size, count, size, count, ...]. A sheet repeats one row height thousands of
 * times, so the runs are a few numbers where the plain list is hundreds of kilobytes.
 */
const runsSchema = z.array(num);

function packRuns(sizes: number[]): number[] {
  const runs: number[] = [];
  for (const size of sizes) {
    if (runs.length > 0 && runs[runs.length - 2] === size) runs[runs.length - 1] += 1;
    else runs.push(size, 1);
  }
  return runs;
}

export function unpackRuns(runs: number[]): number[] {
  const sizes: number[] = [];
  for (let i = 0; i + 1 < runs.length; i += 2) {
    for (let n = 0; n < runs[i + 1]; n++) sizes.push(runs[i]);
  }
  return sizes;
}

/** 0 is A and 27 is AB. */
export const columnName = (index: number): string => (index > 25 ? columnName(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + index % 26);
export const columnIndex = (letters: string) => [...letters.toUpperCase()].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** About how wide a letter is, in the size of its font. */
export const letterWidth = (letter: string) => letter >= "0" && letter <= "9" ? 0.56 : letter > "\u2e7f" ? 0.92 : " ,.:-/()'!|il".includes(letter) ? 0.28 : letter >= "a" && letter <= "z" ? 0.55 : 0.65;

/** A block of cells as zero-based [top, left, bottom, right], inclusive. */
const areaSchema = fourNumbers;
export type Area = z.infer<typeof areaSchema>;

/** The last row and column that Excel has. An area that goes there from the first one is whole columns, or whole rows. */
export const LAST_ROW = 1_048_575, LAST_COL = 16_383;
/** A line as it is in a cell's look. Null takes away the one that is there. */
const lineSchema = z.tuple([num, text]).nullable().optional();
/** What is changed about how cells look. All that is not named stays as it is, and null is what a cell has that nobody chose anything for. */
const lookSchema = z.object({
  bold: optionalFlag, italic: optionalFlag, underline: optionalFlag, strike: optionalFlag, size: optionalNumber,
  color: text.nullable().optional(), bg: text.nullable().optional(),
  h: z.enum(["left", "center", "right"]).nullable().optional(), v: z.enum(["top", "middle", "bottom"]).optional(), wrap: optionalFlag,
  format: optionalText,
  /** The lines around each area, and those between its cells. */
  top: lineSchema, bottom: lineSchema, left: lineSchema, right: lineSchema, across: lineSchema, down: lineSchema,
});
export type Look = z.infer<typeof lookSchema>;
/** On these cells of a sheet. */
const onCells = { sheet: text, areas: z.array(areaSchema).min(1) };
/** On the whole rows of these cells, or else on their columns. */
const onLines = { ...onCells, rows: flag };
/** Taken from these, over and over where there is more room. They may be on another sheet. */
const fromCells = { from: areaSchema, on: optionalText };
/**
 * Something done to a workbook besides typing. What the first ones make of a sheet the app shows by itself. The others move cells, or work out
 * anew what is in them: the PC's Excel tries those at once, which `excel.change` is for.
 */
const changeSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("look"), ...onCells, look: lookSchema }),
  /** Takes all looks off. */
  z.object({ do: z.literal("plain"), ...onCells }),
  z.object({ do: z.literal("merge"), ...onCells }),
  z.object({ do: z.literal("split"), ...onCells }),
  /** Gives rows this height or columns this width, in pixels at 100%. With 0 they are hidden, until they are to `show` again. */
  z.object({ do: z.literal("size"), ...onLines, px: num }),
  /** What is above and to the left of the cell stays in sight. */
  z.object({ do: z.literal("freeze"), ...onCells }),

  /** Cells with all that is in them. Their formulas go along. */
  z.object({ do: z.literal("copy"), ...onCells, ...fromCells }),
  /** Only how the cells look. */
  z.object({ do: z.literal("dress"), ...onCells, ...fromCells }),
  z.object({ do: z.literal("show"), ...onLines }),
  z.object({ do: z.literal("insert"), ...onLines }),
  z.object({ do: z.literal("remove"), ...onLines }),
  /** As high or wide as what is in them. */
  z.object({ do: z.literal("fit"), ...onLines }),
  /** Goes on from the first cells downwards, or else to the right. */
  z.object({ do: z.literal("series"), ...onCells, down: flag }),
  /** By one of the columns. A single cell stands for all of the table around it. */
  z.object({ do: z.literal("sort"), ...onCells, by: num, down: flag }),
  /** Only the first one of rows stays that have the same in these columns, or in all. */
  z.object({ do: z.literal("unique"), ...onCells, by: num.optional() }),
  z.object({ do: z.literal("replace"), ...onCells, find: text.min(1), with: text }),
  /** The sheet itself: a new one behind it, or the same once more. */
  z.object({ do: z.literal("add"), sheet: text }),
  z.object({ do: z.literal("double"), sheet: text }),
  z.object({ do: z.literal("name"), sheet: text, name: text.min(1).max(31) }),
  /** Behind that one, or to the front. */
  z.object({ do: z.literal("move"), sheet: text, behind: text.nullable() }),
  z.object({ do: z.literal("drop"), sheet: text }),
]);
export type Change = z.infer<typeof changeSchema>;
/** Those that the app shows by itself. */
export type Painted = Extract<Change, { do: "look" | "plain" | "merge" | "split" | "size" | "freeze" }>;

/** A sheet as `excel.open` sends it. */
const sheetWireSchema = z.object({
  name: text,
  /** Rows and columns the grid shows, past the last used cell. */
  rows: num,
  cols: num,
  /** Pixel sizes at 100% as runs; 0 for hidden rows and columns. */
  colRuns: runsSchema,
  rowRuns: runsSchema,
  frozenRows: num,
  frozenCols: num,
  gridLines: flag,
  /** Excel's zoom for the sheet, in percent. */
  zoom: num,
  /** Merged areas as zero-based [top, left, bottom, right], inclusive. */
  merges: z.array(areaSchema),
  /** Pictures and lines over the cells, in drawing order. */
  drawings: z.array(drawingSchema),
  /** Cells that take their value from a list: their areas, written as merges are, and the choices. */
  lists: z.array(z.object({ ranges: z.array(areaSchema), options: z.array(text) })),
  /** Whether what is typed into a cell can change how others look. */
  conditional: flag,
  /** The table Excel's filter buttons are on, its heading row first, when the sheet has one. */
  autoFilter: areaSchema.nullable(),
  /** The row that names the columns, as far as the first ones tell. A PC with an older version does not say so. */
  heading: optionalNumber,
  /** The heights without the filters the workbook was saved with, where those hide rows. */
  openRuns: runsSchema.optional(),
  /** The rows, from the first to the last of some, whose height somebody chose: larger letters do not make them higher. */
  fixed: z.array(z.tuple([num, num])).optional(),
  /** There is something behind the last row or column shown. A PC with an older version does not say so. */
  moreRows: optionalFlag,
  moreCols: optionalFlag,
});
type SheetWire = z.infer<typeof sheetWireSchema>;

/** A sheet as both sides work with it: one pixel size per column and row. */
export type SheetInfo = Omit<SheetWire, "colRuns" | "rowRuns" | "openRuns"> & {
  colWidths: number[];
  rowHeights: number[];
  openHeights?: number[];
};

export function packSheet({ colWidths, rowHeights, openHeights, ...rest }: SheetInfo): SheetWire {
  return { ...rest, colRuns: packRuns(colWidths), rowRuns: packRuns(rowHeights), ...(openHeights && { openRuns: packRuns(openHeights) }) };
}

export function unpackSheet({ colRuns, rowRuns, openRuns, ...rest }: SheetWire): SheetInfo {
  return { ...rest, colWidths: unpackRuns(colRuns), rowHeights: unpackRuns(rowRuns), ...(openRuns && { openHeights: unpackRuns(openRuns) }) };
}

const path = text.min(1);
const fileRef = { path, mtime: num };
const sheetRef = { ...fileRef, sheet: num };

/** As much of a sheet as is shown. */
export const MAX_ROWS = 200_000, MAX_COLS = 1_000;
/** Rows the app asks for at a time. The first ones come with the sheet. */
export const CHUNK_ROWS = 100;
/**
 * Rows of cells, and the looks they use by the number the cells have for them. Checked as lists only: both ends
 * are this plugin, and checking every cell of every chunk costs a phone more time than drawing them.
 */
const cellsWire = {
  rows: z.custom<CellRow[]>(Array.isArray),
  styles: z.custom<[id: number, style: CellStyle][]>(Array.isArray),
  /** Some looks take longer to work out, as they depend on all of a big sheet. Asking for these rows again gets them. */
  more: optionalFlag,
  /** How many conditional formats took too long and were given up. Rows from before there were as many still have their looks. */
  lost: optionalNumber,
};
/** Unsaved inputs as [row, col, input]; they stand in for the file's values. */
const editsSchema = z.array(z.tuple([num, num, text]));
const openSheet = z.object({ info: sheetWireSchema, ...cellsWire });
const openBook = z.object({
  path: text,
  name: text,
  /** The version this data was read from; other requests must send it back. Below 0 it is one that `excel.change` made. */
  mtime: num,
  /** Why Excel would not save the file, null when it does. */
  saveBlocked: text.nullable(),
  /** More can be saved than what is typed. A PC with an older version does not say so. */
  changes: optionalFlag,
  /** So can what moves cells, and it knows `excel.change`. */
  moves: optionalFlag,
  /** The names of all sheets that are not hidden. Only one of them is read, which `excel.sheet` does for the others. */
  sheets: z.array(text),
  sheet: num,
  first: openSheet,
});

export const excelOpenRpc = repeatable(defineRpc({
  name: "excel.open",
  /** The password of a workbook locked with one. The PC keeps it in memory only, to read more cells and to save. */
  input: z.object({ path, password: text.max(255).optional(), /** The sheet to show first. */ sheet: optionalNumber }),
  output: openBook,
}));
export const excelSheetRpc = repeatable(defineRpc({ name: "excel.sheet", input: z.object(sheetRef), output: openSheet }));

/**
 * One cell of a row: zero-based column, style index and the text Excel displays, then what the
 * formula bar shows (a formula with `=`) and the plain value copy uses. To keep responses small,
 * the formula bar text is null or left off when it equals the displayed text, and the plain value
 * is left off when it equals the formula bar text.
 */
export type CellEntry = [c: number, s: number, text: string, input?: string | null, raw?: string];
/** A style index counts the file's looks in these steps. The rest says what the contents add: how they stand, and the color a format gives them. */
export const LOOK_STEP = 16;
export const Holds = { TEXT: 0, NUMBER: 1, WORD: 2, GENERAL: 3, /** A time with a part of a second that is lost where what stands for it is typed. */ FINE: 4, COLOR: 5 } as const;
/** From here on a look is not one of the file's: what conditional formats and table styles make of those is numbered anew in every answer. */
export const OWN_LOOKS = 65_536;
/** The cells of one row in column order: the zero-based row, then its cells. */
export type CellRow = [r: number, cells: CellEntry[]];

export function packCell(c: number, s: number, text: string, input: string, raw: string): CellEntry {
  if (raw !== input) return [c, s, text, input === text ? null : input, raw];
  return input === text ? [c, s, text] : [c, s, text, input];
}

export const excelCellsRpc = repeatable(defineRpc({
  name: "excel.cells",
  input: z.object({
    ...sheetRef,
    /** Zero-based row range, end exclusive. */
    start: num,
    end: num,
    /** Waits for the looks that take longer. */
    whole: optionalFlag,
    /** What conditional formats go by instead of the values in the file. The cells themselves are sent as they are there. */
    edits: editsSchema.optional(),
  }),
  output: z.object(cellsWire),
}));

export const excelImageRpc = repeatable(defineRpc({
  name: "excel.image",
  input: z.object({ ...fileRef, image: text }),
  /** The picture as base64, scaled down to at most 1600 pixels on its longest edge. */
  output: z.object({ data: text, mime: text }),
}));

export const excelFindRpc = repeatable(defineRpc({
  name: "excel.find",
  input: z.object({ ...fileRef, query: text.min(1) }),
  output: z.object({
    /** [sheet index, zero-based row, zero-based column], in sheet then row then column order. */
    matches: z.array(z.tuple([num, num, num])),
    truncated: flag,
  }),
}));

/** One column of a filter: a row passes when the text its cell shows is one of `values`. */
const columnFilterSchema = z.object({ col: num, values: z.array(text) });
/**
 * The rows a filter looks at: `from` to `to` inclusive, or to the last row with data. The
 * heading rows above and anything below, such as a totals row, always show.
 */
const rowFilterSchema = z.object({ from: num, to: optionalNumber, columns: z.array(columnFilterSchema) });
export type RowFilter = z.infer<typeof rowFilterSchema>;

/** Sum, count and range of the numbers in an area, as Excel's status bar shows for a selection. */
export const excelSummaryRpc = repeatable(defineRpc({
  name: "excel.summary",
  input: z.object({
    ...sheetRef,
    area: areaSchema,
    /** Leaves out the rows a filter hides. */
    filter: rowFilterSchema.optional(),
    edits: editsSchema.optional(),
  }),
  output: z.object({
    /** Cells holding a number, and cells holding anything. */
    numbers: num,
    filled: num,
    sum: num,
    min: num.nullable(),
    max: num.nullable(),
    /** True when an unsaved formula is in the area: its value is not known until it is saved. */
    partial: flag,
  }),
}));

/** The different texts a column shows in rows `from` to `to`, each with how many rows show it. */
export const excelColumnValuesRpc = repeatable(defineRpc({
  name: "excel.column-values",
  input: z.object({
    ...sheetRef,
    col: num,
    from: num,
    to: optionalNumber,
    /** Filters on other columns: only rows passing them count, as in Excel's filter list. */
    others: z.array(columnFilterSchema).optional(),
  }),
  output: z.object({ values: z.array(z.tuple([text, num])), truncated: flag }),
}));

/** Which rows pass a filter. */
export const excelFilterRpc = repeatable(defineRpc({
  name: "excel.filter",
  input: z.object({ ...sheetRef, filter: rowFilterSchema }),
  output: z.object({
    /** The rows the filter looks at, from `filter.from`, as runs of [1 to show or 0 to hide, count]. */
    shown: z.array(num),
    /** How many rows with data pass. */
    kept: num,
  }),
}));

/** Somebody has begun to type. Excel, which saves it, takes longer to start than to save. */
export const excelReadyRpc = repeatable(defineRpc({ name: "excel.ready", input: z.object({}), output: z.null() }));

/** All that was done to a file and is not saved. */
const doneSchema = {
  /** Cells typed into, as entered: `=` starts a formula, `'` keeps text. One-based rows and columns. `after` is how many of the changes came before. */
  edits: z.array(
    z.object({ sheet: text, row: num, col: num, input: text, after: optionalNumber }),
  ),
  /** What else was done, in this order. */
  changes: z.array(changeSchema).optional(),
};
const doneObject = z.object(doneSchema);
export type Done = z.infer<typeof doneObject>;
export const excelSaveRpc = repeatable(defineRpc({
  name: "excel.save",
  input: z.object({
    path,
    /** The version the edits were made on. Saving is refused when the file changed since. */
    mtime: optionalNumber,
    /** Names this one save: asking again with it waits for the same save instead of starting another. */
    request: text.optional(),
    ...doneSchema,
  }),
  output: z.object({ mtime: num, backup: text }),
}));
/** The workbook as it is with all of this done to the file, which itself stays as it is. The PC keeps it in memory, and everything else can be asked of it as of a file. */
export const excelChangeRpc = repeatable(defineRpc({
  name: "excel.change",
  input: z.object({ ...fileRef, ...doneSchema, /** To show first, among the sheets there are then. */ sheet: num }),
  output: openBook.extend({ /** The cells that were sorted, or that doubles were looked for in, and how many rows went. */ did: z.object({ area: areaSchema, gone: optionalNumber }).optional() }),
}));
